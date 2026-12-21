package execenv

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCaptureHiddenGitCheckpoint_PreservesUserIndexAndRestoresViaFork(t *testing.T) {
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_TERMINAL_PROMPT", "0")

	repo := forkTestInitRepo(t)
	forkTestWriteFile(t, filepath.Join(repo, "pay.go"), "package pay\n// base\n")
	forkTestCommitAll(t, repo, "initial")

	// Record user's primary repo index bytes + mtime before any checkpoint runs.
	indexPath := filepath.Join(repo, ".git", "index")
	indexBytesBefore, err := os.ReadFile(indexPath)
	if err != nil {
		t.Fatalf("read repo index: %v", err)
	}
	indexStatBefore, err := os.Stat(indexPath)
	if err != nil {
		t.Fatalf("stat repo index: %v", err)
	}

	envRoot := t.TempDir()
	taskID := "11112222-3333-4444-5555-666677778888"
	wt, err := PrepareLocalWorktree(LocalWorktreeParams{
		LocalPath: repo,
		EnvRoot:   envRoot,
		AgentName: "Backend Coder",
		TaskID:    taskID,
	}, nil)
	if err != nil {
		t.Fatalf("PrepareLocalWorktree: %v", err)
	}
	defer wt.Discard(nil)

	branchHeadBefore := forkTestGitTrimmed(t, wt.Path, "rev-parse", "HEAD")

	// Stage 1 (explore): edit file to good intermediate state and capture checkpoint seq #14.
	forkTestWriteFile(t, filepath.Join(wt.WorkDir, "pay.go"), "package pay\n// step 14: good redislock design\n")
	cp1, err := CaptureHiddenGitCheckpoint(wt, envRoot, "claude", taskID, 14, "", "", "", nil)
	if err != nil {
		t.Fatalf("CaptureHiddenGitCheckpoint cp1: %v", err)
	}
	if cp1 == nil {
		t.Fatal("expected non-nil cp1")
	}
	wantRef := CheckpointRefPrefix + taskID + "/14"
	if cp1.GitRef != wantRef {
		t.Fatalf("GitRef = %q, want %q", cp1.GitRef, wantRef)
	}
	if cp1.ChangedFilesCount != 1 {
		t.Fatalf("ChangedFilesCount = %d, want 1", cp1.ChangedFilesCount)
	}

	// No-op check: unchanged tree with skipIfTreeEquals must return nil, nil.
	deduped, err := CaptureHiddenGitCheckpoint(wt, envRoot, "claude", taskID, 15, cp1.SnapshotSHA, cp1.BaseTreeOID, cp1.TreeOID, nil)
	if err != nil || deduped != nil {
		t.Fatalf("expected deduplicated nil checkpoint, got (%+v, %v)", deduped, err)
	}

	// Visible branch HEAD must NOT have moved (hidden ref only!).
	branchHeadAfter := forkTestGitTrimmed(t, wt.Path, "rev-parse", "HEAD")
	if branchHeadAfter != branchHeadBefore {
		t.Fatalf("visible worktree HEAD mutated: %s -> %s", branchHeadBefore, branchHeadAfter)
	}

	// User's primary .git/index must be untouched byte-for-byte & mtime unchanged.
	indexBytesAfter, _ := os.ReadFile(indexPath)
	indexStatAfter, _ := os.Stat(indexPath)
	if !bytes.Equal(indexBytesBefore, indexBytesAfter) || !indexStatBefore.ModTime().Equal(indexStatAfter.ModTime()) {
		t.Fatal("primary repo .git/index bytes or mtime changed during checkpoint capture")
	}

	// Stage 2 (drifted implement): agent overwrites pay.go with bad sync.Map code.
	forkTestWriteFile(t, filepath.Join(wt.WorkDir, "pay.go"), "package pay\n// step 29: drifted sync.Map lock\n")
	cp2, err := CaptureHiddenGitCheckpoint(wt, envRoot, "claude", taskID, 29, cp1.SnapshotSHA, cp1.BaseTreeOID, cp1.TreeOID, nil)
	if err != nil || cp2 == nil {
		t.Fatalf("CaptureHiddenGitCheckpoint cp2: (%+v, %v)", cp2, err)
	}

	// Fork from cp1.SnapshotSHA: MUST restore exact step 14 content, NOT drifted step 29!
	forkEnv := t.TempDir()
	forkWt, err := PrepareLocalWorktree(LocalWorktreeParams{
		LocalPath:      repo,
		EnvRoot:        forkEnv,
		AgentName:      "Backend Coder",
		TaskID:         "99998888-7777-6666-5555-444433332222",
		ForkBaseCommit: cp1.SnapshotSHA,
	}, nil)
	if err != nil {
		t.Fatalf("PrepareLocalWorktree from hidden checkpoint: %v", err)
	}
	defer forkWt.Discard(nil)

	gotForked, err := os.ReadFile(filepath.Join(forkWt.WorkDir, "pay.go"))
	if err != nil {
		t.Fatalf("read forked pay.go: %v", err)
	}
	if !strings.Contains(string(gotForked), "step 14: good redislock design") {
		t.Fatalf("forked file content = %q, want step 14 checkpoint content", string(gotForked))
	}
}

func TestPruneExpiredCheckpointRefs_KeepsActiveAndPrunesExpired(t *testing.T) {
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_TERMINAL_PROMPT", "0")

	repo := forkTestInitRepo(t)
	forkTestWriteFile(t, filepath.Join(repo, "a.txt"), "hello\n")
	forkTestCommitAll(t, repo, "init")
	treeOID := forkTestGitTrimmed(t, repo, "rev-parse", "HEAD^{tree}")

	// Create one old commit (10 days ago) and pin under two task IDs: one active, one inactive.
	oldTime := time.Now().Add(-10 * 24 * time.Hour).UTC().Format(time.RFC3339)
	oldSHA, err := runGitTrimmedTimeout(repo, []string{
		"GIT_AUTHOR_NAME=Test", "GIT_AUTHOR_EMAIL=test@multica.local", "GIT_AUTHOR_DATE=" + oldTime,
		"GIT_COMMITTER_NAME=Test", "GIT_COMMITTER_EMAIL=test@multica.local", "GIT_COMMITTER_DATE=" + oldTime,
	}, "commit-tree", treeOID, "-m", "old checkpoint")
	if err != nil {
		t.Fatalf("commit-tree old: %v", err)
	}

	activeRef := CheckpointRefPrefix + "task-active/10"
	staleRef := CheckpointRefPrefix + "task-stale/10"
	forkTestGit(t, repo, "update-ref", "--", activeRef, oldSHA)
	forkTestGit(t, repo, "update-ref", "--", staleRef, oldSHA)

	pruned := PruneExpiredCheckpointRefs(repo, 7*24*time.Hour, map[string]struct{}{"task-active": {}}, nil)
	if pruned != 1 {
		t.Fatalf("pruned = %d, want 1", pruned)
	}

	if _, err := runGit(repo, "rev-parse", "--verify", "--quiet", activeRef); err != nil {
		t.Fatalf("expected active ref %q to survive GC", activeRef)
	}
	if _, err := runGit(repo, "rev-parse", "--verify", "--quiet", staleRef); err == nil {
		t.Fatalf("expected stale ref %q to be pruned", staleRef)
	}
}
