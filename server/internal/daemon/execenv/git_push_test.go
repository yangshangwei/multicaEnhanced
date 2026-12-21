package execenv

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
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

func TestPushLocalBranch_RejectsParentGitRepoEscape(t *testing.T) {
	parentRepo := initTestGitRepo(t)
	if out, err := runGit(parentRepo, "checkout", "-b", "feat/parent-branch"); err != nil {
		t.Fatalf("checkout -b: %s: %v", out, err)
	}
	subDir := filepath.Join(parentRepo, "nested", "subdir")
	if err := os.MkdirAll(subDir, 0o755); err != nil {
		t.Fatal(err)
	}

	res := PushLocalBranch(context.Background(), subDir, "", "feat/parent-branch", "origin")
	if res.ErrorCode != "invalid_path" {
		t.Fatalf("expected invalid_path when git root escapes local_path, got %+v", res)
	}
}

func TestPushLocalBranch_BlocksNonOriginRemoteDefaultBranch(t *testing.T) {
	bare := t.TempDir()
	if out, err := runGit(bare, "init", "--bare"); err != nil {
		t.Fatalf("init bare: %s: %v", out, err)
	}

	repo := initTestGitRepo(t)
	if out, err := runGit(repo, "checkout", "-b", "develop"); err != nil {
		t.Fatalf("checkout develop: %s: %v", out, err)
	}
	if out, err := runGit(repo, "remote", "add", "upstream", bare); err != nil {
		t.Fatalf("remote add upstream: %s: %v", out, err)
	}
	if out, err := runGit(repo, "push", "-u", "upstream", "develop"); err != nil {
		t.Fatalf("push develop: %s: %v", out, err)
	}
	if out, err := runGit(repo, "symbolic-ref", "refs/remotes/upstream/HEAD", "refs/remotes/upstream/develop"); err != nil {
		t.Fatalf("set upstream HEAD: %s: %v", out, err)
	}

	res := PushLocalBranch(context.Background(), repo, "", "develop", "upstream")
	if res.ErrorCode != "default_branch_blocked" {
		t.Fatalf("expected default_branch_blocked for non-origin default branch develop, got %+v", res)
	}
}

func TestNonInteractiveGitEnv(t *testing.T) {
	findVal := func(env []string, key string) (string, int) {
		var val string
		count := 0
		prefix := key + "="
		for _, e := range env {
			if strings.HasPrefix(e, prefix) {
				val = strings.TrimPrefix(e, prefix)
				count++
			}
		}
		return val, count
	}

	env1 := nonInteractiveGitEnv([]string{"PATH=/usr/bin", "GIT_TERMINAL_PROMPT=1"})
	if v, c := findVal(env1, "GIT_TERMINAL_PROMPT"); v != "0" || c != 1 {
		t.Fatalf("unexpected GIT_TERMINAL_PROMPT: val=%q count=%d", v, c)
	}
	if v, c := findVal(env1, "GCM_INTERACTIVE"); v != "never" || c != 1 {
		t.Fatalf("unexpected GCM_INTERACTIVE: val=%q count=%d", v, c)
	}
	if v, c := findVal(env1, "SSH_ASKPASS_REQUIRE"); v != "never" || c != 1 {
		t.Fatalf("unexpected SSH_ASKPASS_REQUIRE: val=%q count=%d", v, c)
	}
	if v, c := findVal(env1, "GIT_SSH_COMMAND"); v != "ssh -o BatchMode=yes" || c != 1 {
		t.Fatalf("unexpected default GIT_SSH_COMMAND: val=%q count=%d", v, c)
	}

	env2 := nonInteractiveGitEnv([]string{"GIT_SSH_COMMAND=ssh -i /tmp/id_ed25519"})
	if v, c := findVal(env2, "GIT_SSH_COMMAND"); v != "ssh -i /tmp/id_ed25519 -o BatchMode=yes" || c != 1 {
		t.Fatalf("expected BatchMode appended to custom GIT_SSH_COMMAND, got val=%q count=%d", v, c)
	}

	env3 := nonInteractiveGitEnv([]string{"GIT_SSH_COMMAND=ssh -o BatchMode=yes -i /tmp/id"})
	if v, c := findVal(env3, "GIT_SSH_COMMAND"); v != "ssh -o BatchMode=yes -i /tmp/id" || c != 1 {
		t.Fatalf("expected existing BatchMode preserved without duplicate, got val=%q count=%d", v, c)
	}
}

func TestClassifyGitPushError_RedactsSecretsAndTruncatesUTF8(t *testing.T) {
	secret := "ghp_1234567890abcdefghijklmnop1234567890"
	raw := "remote: error pushing to https://oauth2:" + secret + "@github.com/acme/repo.git " +
		"and git:topsecretpass@gitlab.example.com:team/svc.git " +
		strings.Repeat("中文错误信息", 60)

	code, msg := classifyGitPushError(raw)
	if code != "push_failed" {
		t.Fatalf("expected push_failed, got %q (%q)", code, msg)
	}
	if strings.Contains(msg, secret) || strings.Contains(msg, "topsecretpass") || strings.Contains(msg, "oauth2:") {
		t.Fatalf("expected credentials to be redacted, got %q", msg)
	}
	if !utf8.ValidString(msg) {
		t.Fatalf("expected valid UTF-8 after truncation, got invalid bytes in %q", msg)
	}
	if utf8.RuneCountInString(msg) > gitPushErrorMaxRunes {
		t.Fatalf("expected at most %d runes, got %d", gitPushErrorMaxRunes, utf8.RuneCountInString(msg))
	}
}

func TestPushLocalBranch_RespectsGitRootLock(t *testing.T) {
	bare := t.TempDir()
	if out, err := runGit(bare, "init", "--bare"); err != nil {
		t.Fatalf("init bare: %s: %v", out, err)
	}

	repo := initTestGitRepo(t)
	if out, err := runGit(repo, "remote", "add", "origin", bare); err != nil {
		t.Fatalf("remote add: %s: %v", out, err)
	}
	if out, err := runGit(repo, "checkout", "-b", "feat/locked-push"); err != nil {
		t.Fatalf("checkout -b: %s: %v", out, err)
	}
	if err := os.WriteFile(filepath.Join(repo, "locked.txt"), []byte("lock test\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := runGit(repo, "add", "locked.txt"); err != nil {
		t.Fatalf("add: %s: %v", out, err)
	}
	if out, err := runGit(repo, "commit", "-m", "lock test commit"); err != nil {
		t.Fatalf("commit: %s: %v", out, err)
	}

	realRepo, err := filepath.EvalSymlinks(repo)
	if err != nil {
		t.Fatal(err)
	}
	unlock, err := lockGitRoot(realRepo, nil)
	if err != nil {
		t.Fatalf("lockGitRoot: %v", err)
	}

	done := make(chan GitPushResult, 1)
	go func() {
		done <- PushLocalBranch(context.Background(), repo, "", "feat/locked-push", "origin")
	}()

	select {
	case res := <-done:
		unlock()
		t.Fatalf("expected PushLocalBranch to wait for gitRoot lock, but finished early: %+v", res)
	case <-time.After(150 * time.Millisecond):
	}

	unlock()
	select {
	case res := <-done:
		if res.ErrorCode != "" || res.HeadSHA == "" {
			t.Fatalf("expected push to succeed after releasing lock, got %+v", res)
		}
	case <-time.After(10 * time.Second):
		t.Fatalf("timed out waiting for PushLocalBranch after releasing lock")
	}
}
