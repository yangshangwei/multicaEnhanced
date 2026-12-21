package execenv

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPrepareLocalWorktree_ForkFromCommitAndBranchLeavesSourceUntouched(t *testing.T) {
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_TERMINAL_PROMPT", "0")

	repo := forkTestInitRepo(t)
	forkTestWriteFile(t, filepath.Join(repo, "app.go"), "package app\n// v1 baseline\n")
	forkTestCommitAll(t, repo, "v1 baseline")

	// Create a source task branch with two commits: cp1 (good) and cp2 (drifted).
	forkTestGit(t, repo, "checkout", "-b", "agent/coder/mul-412")
	forkTestWriteFile(t, filepath.Join(repo, "app.go"), "package app\n// cp1 good exploration\n")
	forkTestCommitAll(t, repo, "cp1 good")
	cp1SHA := forkTestGitTrimmed(t, repo, "rev-parse", "HEAD")

	forkTestWriteFile(t, filepath.Join(repo, "app.go"), "package app\n// cp2 drifted sync.Map lock\n")
	forkTestCommitAll(t, repo, "cp2 drifted")
	cp2SHA := forkTestGitTrimmed(t, repo, "rev-parse", "HEAD")

	// Return main checkout to default branch and leave dirty WIP that must NOT leak into fork.
	forkTestGit(t, repo, "checkout", "-")
	forkTestWriteFile(t, filepath.Join(repo, "wip_untracked.txt"), "local wip should not leak")

	// 1. Fork directly from cp1SHA: must check out cp1 contents on a fresh multica/fork/... branch.
	envRoot := t.TempDir()
	wt, err := PrepareLocalWorktree(LocalWorktreeParams{
		LocalPath:      repo,
		EnvRoot:        envRoot,
		AgentName:      "Backend Coder",
		TaskID:         "11112222-3333-4444-5555-666677778888",
		ForkBaseCommit: cp1SHA,
		ForkBaseBranch: "agent/coder/mul-412",
	}, nil)
	if err != nil {
		t.Fatalf("PrepareLocalWorktree fork from commit: %v", err)
	}
	defer wt.Discard(nil)

	if !strings.HasPrefix(wt.Branch, "multica/fork/") {
		t.Fatalf("wt.Branch = %q, want prefix multica/fork/", wt.Branch)
	}
	if wt.BaseCommit != cp1SHA {
		t.Fatalf("wt.BaseCommit = %q, want %q", wt.BaseCommit, cp1SHA)
	}
	gotContent, err := os.ReadFile(filepath.Join(wt.WorkDir, "app.go"))
	if err != nil {
		t.Fatalf("read forked app.go: %v", err)
	}
	if !strings.Contains(string(gotContent), "cp1 good exploration") {
		t.Fatalf("forked worktree app.go = %q, want cp1 content", string(gotContent))
	}
	if _, statErr := os.Stat(filepath.Join(wt.WorkDir, "wip_untracked.txt")); !os.IsNotExist(statErr) {
		t.Fatalf("expected user dirty WIP not to leak into forked worktree, statErr=%v", statErr)
	}

	// Verify source branch HEAD stayed strictly at cp2SHA.
	sourceHead := forkTestGitTrimmed(t, repo, "rev-parse", "refs/heads/agent/coder/mul-412")
	if sourceHead != cp2SHA {
		t.Fatalf("source branch HEAD mutated: got %q, want %q", sourceHead, cp2SHA)
	}

	// 2. Fork from branch name alone when ForkBaseCommit is empty.
	envRoot2 := t.TempDir()
	wt2, err := PrepareLocalWorktree(LocalWorktreeParams{
		LocalPath:      repo,
		EnvRoot:        envRoot2,
		AgentName:      "Codex Reviewer",
		TaskID:         "22223333-4444-5555-6666-777788889999",
		ForkBaseBranch: "agent/coder/mul-412",
	}, nil)
	if err != nil {
		t.Fatalf("PrepareLocalWorktree fork from branch: %v", err)
	}
	defer wt2.Discard(nil)

	if wt2.BaseCommit != cp2SHA {
		t.Fatalf("wt2.BaseCommit = %q, want %q", wt2.BaseCommit, cp2SHA)
	}

	// 3. Missing commit & branch fails closed with ErrForkBaselineMissing.
	_, err = PrepareLocalWorktree(LocalWorktreeParams{
		LocalPath:      repo,
		EnvRoot:        t.TempDir(),
		AgentName:      "Coder",
		TaskID:         "33334444-5555-6666-7777-888899990000",
		ForkBaseCommit: strings.Repeat("a", 40),
		ForkBaseBranch: "nonexistent/branch",
	}, nil)
	if !errors.Is(err, ErrForkBaselineMissing) {
		t.Fatalf("expected ErrForkBaselineMissing, got %v", err)
	}

	// 4. Flag-like ref input is rejected safely as ErrForkBaselineMissing.
	_, err = PrepareLocalWorktree(LocalWorktreeParams{
		LocalPath:      repo,
		EnvRoot:        t.TempDir(),
		AgentName:      "Coder",
		TaskID:         "33334444-5555-6666-7777-888899990001",
		ForkBaseBranch: "--all",
	}, nil)
	if !errors.Is(err, ErrForkBaselineMissing) {
		t.Fatalf("expected ErrForkBaselineMissing for flag-like branch, got %v", err)
	}

	// 5. ErrForkBaselineMissing survives the isolated preparation helper wire contract.
	kind := preparationErrorKind(err)
	if kind != preparationErrorKindForkBaselineMissing {
		t.Fatalf("preparationErrorKind = %q, want %q", kind, preparationErrorKindForkBaselineMissing)
	}
	rehydrated := rehydratePreparationError(err.Error(), kind)
	if !errors.Is(rehydrated, ErrForkBaselineMissing) {
		t.Fatalf("rehydrated error lost ErrForkBaselineMissing sentinel: %v", rehydrated)
	}
}

func TestPrepareLocalWorktree_AdoptedBranchContinuationAnchor(t *testing.T) {
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_TERMINAL_PROMPT", "0")

	repo := forkTestInitRepo(t)
	forkTestWriteFile(t, filepath.Join(repo, "service.go"), "package svc\n// main\n")
	forkTestCommitAll(t, repo, "main base")

	// Create an adopted fork branch with winning implementation.
	adoptedBranch := "multica/fork/coder/adopted1"
	forkTestGit(t, repo, "checkout", "-b", adoptedBranch)
	forkTestWriteFile(t, filepath.Join(repo, "service.go"), "package svc\n// redis distributed lock\n")
	forkTestCommitAll(t, repo, "adopted implementation")
	forkTestGit(t, repo, "checkout", "-")

	// Ordinary follow-up turn specifying AdoptedBranchName must continue directly on adoptedBranch.
	wt, err := PrepareLocalWorktree(LocalWorktreeParams{
		LocalPath:         repo,
		EnvRoot:           t.TempDir(),
		AgentName:         "Coder",
		TaskID:            "44445555-6666-7777-8888-999900001111",
		ConversationKey:   "MUL-412",
		WorkspaceID:       "ws-1",
		AgentID:           "ag-1",
		ConversationID:    "issue-412",
		AdoptedBranchName: adoptedBranch,
	}, nil)
	if err != nil {
		t.Fatalf("PrepareLocalWorktree adopted continuation: %v", err)
	}
	defer wt.Discard(nil)

	if !wt.Continued || wt.Branch != adoptedBranch {
		t.Fatalf("got Continued=%v Branch=%q, want Continued=true Branch=%q", wt.Continued, wt.Branch, adoptedBranch)
	}
	got, err := os.ReadFile(filepath.Join(wt.WorkDir, "service.go"))
	if err != nil {
		t.Fatalf("read adopted worktree file: %v", err)
	}
	if !strings.Contains(string(got), "redis distributed lock") {
		t.Fatalf("expected adopted branch code, got %q", string(got))
	}
}

func forkTestInitRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	forkTestGit(t, dir, "init", "-b", "main")
	forkTestGit(t, dir, "config", "user.email", "test@multica.ai")
	forkTestGit(t, dir, "config", "user.name", "Test")
	return dir
}

func forkTestWriteFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func forkTestCommitAll(t *testing.T, repo, msg string) {
	t.Helper()
	forkTestGit(t, repo, "add", "-A")
	forkTestGit(t, repo, "commit", "-m", msg)
}

func forkTestGit(t *testing.T, repo string, args ...string) string {
	t.Helper()
	out, err := runGit(repo, args...)
	if err != nil {
		t.Fatalf("git %v failed: %v (%s)", args, err, out)
	}
	return out
}

func forkTestGitTrimmed(t *testing.T, repo string, args ...string) string {
	t.Helper()
	return strings.TrimSpace(forkTestGit(t, repo, args...))
}
