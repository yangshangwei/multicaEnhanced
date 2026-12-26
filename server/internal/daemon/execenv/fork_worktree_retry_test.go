package execenv

import (
	"os"
	"path/filepath"
	"testing"
)

// Item 15: prepareForkWorktree must recover when a crashed previous attempt left
// the deterministic fork branch ref behind.
func TestPrepareForkWorktree_RecoversWhenBranchAlreadyExists(t *testing.T) {
	repoDir := t.TempDir()
	if out, err := runGit(repoDir, "init", "-b", "main"); err != nil {
		t.Fatalf("git init: %v (%s)", err, out)
	}
	if out, err := runGit(repoDir, "config", "user.email", "test@example.com"); err != nil {
		t.Fatalf("git config email: %v (%s)", err, out)
	}
	if out, err := runGit(repoDir, "config", "user.name", "Test"); err != nil {
		t.Fatalf("git config name: %v (%s)", err, out)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "README.md"), []byte("hello\n"), 0o644); err != nil {
		t.Fatalf("write file: %v", err)
	}
	if out, err := runGit(repoDir, "add", "."); err != nil {
		t.Fatalf("git add: %v (%s)", err, out)
	}
	if out, err := runGit(repoDir, "commit", "-m", "init"); err != nil {
		t.Fatalf("git commit: %v (%s)", err, out)
	}
	baseSHA, err := runGitTrimmed(repoDir, "rev-parse", "HEAD")
	if err != nil {
		t.Fatalf("rev-parse HEAD: %v", err)
	}

	params := LocalWorktreeParams{
		AgentName:      "coder",
		TaskID:         "11111111-2222-3333-4444-555555555555",
		ForkBaseCommit: baseSHA,
		ForkBaseBranch: "main",
	}

	wt1Path := filepath.Join(t.TempDir(), "wt1")
	wt1, err := prepareForkWorktree(repoDir, wt1Path, "", params, nil)
	if err != nil {
		t.Fatalf("first prepareForkWorktree: %v", err)
	}

	// Simulate a retry after a crash where wt1's branch ref already exists.
	wt2Path := filepath.Join(t.TempDir(), "wt2")
	wt2, err := prepareForkWorktree(repoDir, wt2Path, "", params, nil)
	if err != nil {
		t.Fatalf("retry prepareForkWorktree should succeed with suffixed branch, got error: %v", err)
	}
	if wt2.Branch == wt1.Branch {
		t.Fatalf("expected distinct retry fork branch name, both were %q", wt2.Branch)
	}
}
