package execenv

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestSanitizeGitRemoteURL(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"https://oauth2:ghp_secret@github.com/acme/app.git", "https://github.com/acme/app.git"},
		{"http://user:pass@gitlab.internal:8080/team/svc.git?foo=1", "http://gitlab.internal:8080/team/svc.git"},
		{"ssh://git:secret@github.com/acme/app.git", "ssh://git@github.com/acme/app.git"},
		{"git@github.com:acme/app.git", "git@github.com:acme/app.git"},
		{"git:token@gitlab.example.com:group/sub/app.git", "git@gitlab.example.com:group/sub/app.git"},
		{"", ""},
	}
	for _, tc := range cases {
		if got := SanitizeGitRemoteURL(tc.in); got != tc.want {
			t.Errorf("SanitizeGitRemoteURL(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestPushLocalBranch_SuccessAndSafetyGuards(t *testing.T) {
	bare := t.TempDir()
	if out, err := runGit(bare, "init", "--bare"); err != nil {
		t.Fatalf("init bare: %s: %v", out, err)
	}

	repo := initTestGitRepo(t)
	if out, err := runGit(repo, "remote", "add", "origin", bare); err != nil {
		t.Fatalf("remote add: %s: %v", out, err)
	}
	if out, err := runGit(repo, "push", "-u", "origin", "main"); err != nil {
		t.Fatalf("initial push main: %s: %v", out, err)
	}

	// Guard 1: refusing to push default branch "main".
	blocked := PushLocalBranch(context.Background(), repo, "", "main", "origin")
	if blocked.ErrorCode != "default_branch_blocked" {
		t.Fatalf("expected default_branch_blocked for main, got %+v", blocked)
	}

	// Guard 2: path traversal rejected.
	trav := PushLocalBranch(context.Background(), repo, "../escape", "feat/x", "origin")
	if trav.ErrorCode != "invalid_path" {
		t.Fatalf("expected invalid_path for repo traversal, got %+v", trav)
	}

	// Guard 3: invalid branch name rejected.
	badBranch := PushLocalBranch(context.Background(), repo, "", "--delete", "origin")
	if badBranch.ErrorCode != "invalid_branch" {
		t.Fatalf("expected invalid_branch for flag-like branch, got %+v", badBranch)
	}

	// Guard 4: missing local branch fails cleanly.
	missing := PushLocalBranch(context.Background(), repo, "", "feat/does-not-exist", "origin")
	if missing.ErrorCode != "branch_not_found" {
		t.Fatalf("expected branch_not_found, got %+v", missing)
	}

	// Create a feature branch with one commit and push it cleanly.
	if out, err := runGit(repo, "checkout", "-b", "feat/push-test"); err != nil {
		t.Fatalf("checkout -b: %s: %v", out, err)
	}
	if err := os.WriteFile(filepath.Join(repo, "pushed.txt"), []byte("hello push\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := runGit(repo, "add", "pushed.txt"); err != nil {
		t.Fatalf("add: %s: %v", out, err)
	}
	if out, err := runGit(repo, "commit", "-m", "feat commit"); err != nil {
		t.Fatalf("commit: %s: %v", out, err)
	}

	res := PushLocalBranch(context.Background(), repo, "", "feat/push-test", "origin")
	if res.ErrorCode != "" || res.HeadSHA == "" {
		t.Fatalf("expected successful push, got %+v", res)
	}

	// Verify bare remote now holds refs/heads/feat/push-test at res.HeadSHA.
	remoteSHA, err := runGitTrimmedTimeout(bare, nil, "rev-parse", "refs/heads/feat/push-test")
	if err != nil || remoteSHA != res.HeadSHA {
		t.Fatalf("remote ref mismatch: got %q err=%v, want %q", remoteSHA, err, res.HeadSHA)
	}

	// Guard 5: non-fast-forward divergence must NEVER force-push.
	if out, err := runGit(repo, "reset", "--hard", "HEAD~1"); err != nil {
		t.Fatalf("reset: %s: %v", out, err)
	}
	if err := os.WriteFile(filepath.Join(repo, "diverged.txt"), []byte("diverged\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := runGit(repo, "add", "diverged.txt"); err != nil {
		t.Fatalf("add diverged: %s: %v", out, err)
	}
	if out, err := runGit(repo, "commit", "-m", "diverged commit"); err != nil {
		t.Fatalf("commit diverged: %s: %v", out, err)
	}
	nff := PushLocalBranch(context.Background(), repo, "", "feat/push-test", "origin")
	if nff.ErrorCode != "non_fast_forward" {
		t.Fatalf("expected non_fast_forward rejection, got %+v", nff)
	}
}
