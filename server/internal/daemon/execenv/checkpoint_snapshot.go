package execenv

import (
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	// Dedicated private index filename for hidden checkpoint snapshots so it
	// never collides with local_worktree.go's snapshotIndexFileName or
	// code_review_snapshot.go's codeReviewIndexFileName.
	checkpointIndexFileName = ".multica-checkpoint-index"

	// CheckpointRefPrefix namespaces all hidden in-task Git checkpoints so they
	// stay completely outside visible branches/tags and can be pruned cleanly.
	CheckpointRefPrefix = "refs/multica/checkpoints/"
)

// HiddenGitCheckpoint represents one immutable hidden Git commit captured from
// a running local_directory worktree at a specific task message sequence.
type HiddenGitCheckpoint struct {
	SnapshotSHA       string
	GitRef            string
	TreeOID           string
	BaseTreeOID       string
	ChangedFilesCount int
}

// CaptureHiddenGitCheckpoint snapshots a running worktree's current file tree
// into a hidden Git commit under `refs/multica/checkpoints/<taskID>/<seq>`.
//
// It strictly follows local-directory-snapshots.md:
//   - Reads/stages exclusively through a private GIT_INDEX_FILE inside envRoot
//     (preserving fd/mtime when seeded, stripping managed sidecars and runtime
//     brief markers) and never touches the real .git/index or branch HEAD.
//   - Acquires lockGitRoot only for the short `commit-tree` + `update-ref`
//     critical section.
//   - Deduplicates when skipIfTreeEquals matches the captured treeOID (returns
//     nil, nil so callers skip redundant checkpoints cleanly).
func CaptureHiddenGitCheckpoint(
	wt *LocalWorktree,
	envRoot, provider, taskID string,
	seq int,
	parentSHA, baseTreeOID, skipIfTreeEquals string,
	logger *slog.Logger,
) (*HiddenGitCheckpoint, error) {
	if wt == nil || wt.Path == "" || wt.GitRoot == "" {
		return nil, errors.New("execenv: checkpoint requires an active local worktree")
	}
	if envRoot == "" {
		return nil, errors.New("execenv: checkpoint requires an env root")
	}
	if taskID == "" || strings.ContainsAny(taskID, "/ \t\n\r") || strings.HasPrefix(taskID, "-") {
		return nil, fmt.Errorf("execenv: invalid task id for checkpoint ref: %q", taskID)
	}
	if seq < 0 {
		return nil, fmt.Errorf("execenv: checkpoint seq must be non-negative: %d", seq)
	}

	headSHA := parentSHA
	if headSHA == "" {
		var err error
		headSHA, err = runGitTrimmedTimeout(wt.Path, nil, "rev-parse", "--verify", "HEAD")
		if err != nil {
			return nil, fmt.Errorf("execenv: resolve worktree HEAD for checkpoint: %w", err)
		}
	}

	relSubdir := ""
	if wt.WorkDir != "" && wt.WorkDir != wt.Path {
		if rel, relErr := filepath.Rel(wt.Path, wt.WorkDir); relErr == nil && rel != "." && filepath.IsLocal(rel) {
			relSubdir = filepath.ToSlash(rel)
		}
	}
	sidecars, err := managedSidecarRelPaths(wt.Path, wt.WorkDir, relSubdir, envRoot)
	if err != nil {
		return nil, fmt.Errorf("execenv: load sidecar manifest for checkpoint: %w", err)
	}
	runtimeBrief := ""
	if provider != "" {
		runtimeBrief = filepath.ToSlash(runtimeConfigPath(relSubdir, provider))
	}

	treeOID, err := captureWorkingTreeOIDWithIndex(
		wt.Path,
		envRoot,
		checkpointIndexFileName,
		headSHA,
		sidecars,
		runtimeBrief,
		logger,
	)
	if err != nil {
		return nil, err
	}
	if skipIfTreeEquals != "" && treeOID == skipIfTreeEquals {
		return nil, nil
	}

	resolvedBaseTree := baseTreeOID
	if resolvedBaseTree == "" {
		if bt, berr := runGitTrimmedTimeout(wt.Path, nil, "rev-parse", "--verify", wt.BaseCommit+"^{tree}"); berr == nil {
			resolvedBaseTree = bt
		}
	}

	changedFiles := 0
	if resolvedBaseTree != "" && resolvedBaseTree != treeOID {
		if diffOut, derr := runGitTimeout(wt.Path, nil, "diff-tree", "--no-commit-id", "--name-only", "-r", resolvedBaseTree, treeOID); derr == nil {
			for _, line := range strings.Split(strings.TrimSpace(diffOut), "\n") {
				if strings.TrimSpace(line) != "" {
					changedFiles++
				}
			}
		}
	}

	gitRef := fmt.Sprintf("%s%s/%d", CheckpointRefPrefix, taskID, seq)
	commitMsg := fmt.Sprintf("multica checkpoint %s seq %d", taskID, seq)

	unlock, err := lockGitRoot(wt.GitRoot, logger)
	if err != nil {
		return nil, err
	}
	defer unlock()

	commitEnv := []string{
		"GIT_AUTHOR_NAME=Multica Checkpoint",
		"GIT_AUTHOR_EMAIL=checkpoint@multica.local",
		"GIT_COMMITTER_NAME=Multica Checkpoint",
		"GIT_COMMITTER_EMAIL=checkpoint@multica.local",
	}
	args := []string{"commit-tree", treeOID, "-m", commitMsg}
	if headSHA != "" {
		args = []string{"commit-tree", treeOID, "-p", headSHA, "-m", commitMsg}
	}
	snapshotSHA, err := runGitTrimmedTimeout(wt.GitRoot, commitEnv, args...)
	if err != nil {
		return nil, fmt.Errorf("execenv: git commit-tree for checkpoint failed: %w", err)
	}

	if out, uerr := runGitTimeout(wt.GitRoot, nil, "update-ref", "--", gitRef, snapshotSHA); uerr != nil {
		return nil, fmt.Errorf("execenv: git update-ref %q failed: %s: %w", gitRef, strings.TrimSpace(out), uerr)
	}

	return &HiddenGitCheckpoint{
		SnapshotSHA:       snapshotSHA,
		GitRef:            gitRef,
		TreeOID:           treeOID,
		BaseTreeOID:       resolvedBaseTree,
		ChangedFilesCount: changedFiles,
	}, nil
}

// PruneExpiredCheckpointRefs removes hidden refs under refs/multica/checkpoints/*
// whose committer timestamp is older than maxAge, skipping any task IDs listed
// in keepTaskIDs (e.g. currently active runs or non-archived fork candidates).
func PruneExpiredCheckpointRefs(
	gitRoot string,
	maxAge time.Duration,
	keepTaskIDs map[string]struct{},
	logger *slog.Logger,
) int {
	if gitRoot == "" || maxAge <= 0 {
		return 0
	}
	out, err := runGitTimeout(gitRoot, nil, "for-each-ref", "--format=%(refname) %(committerdate:unix)", CheckpointRefPrefix)
	if err != nil || strings.TrimSpace(out) == "" {
		return 0
	}

	cutoff := time.Now().Add(-maxAge).Unix()
	var expired []string
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) != 2 {
			continue
		}
		refName := fields[0]
		if !strings.HasPrefix(refName, CheckpointRefPrefix) {
			continue
		}
		rest := strings.TrimPrefix(refName, CheckpointRefPrefix)
		slashIdx := strings.IndexByte(rest, '/')
		if slashIdx <= 0 {
			continue
		}
		taskID := rest[:slashIdx]
		if _, keep := keepTaskIDs[taskID]; keep {
			continue
		}
		ts, parseErr := strconv.ParseInt(fields[1], 10, 64)
		if parseErr != nil {
			continue
		}
		if ts < cutoff {
			expired = append(expired, refName)
		}
	}
	if len(expired) == 0 {
		return 0
	}

	unlock, lockErr := lockGitRoot(gitRoot, logger)
	if lockErr != nil {
		if logger != nil {
			logger.Warn("execenv: prune checkpoint refs skipped (lock failed)", "git_root", gitRoot, "error", lockErr)
		}
		return 0
	}
	defer unlock()

	pruned := 0
	for _, refName := range expired {
		if _, derr := runGitTimeout(gitRoot, nil, "update-ref", "-d", "--", refName); derr == nil {
			pruned++
		}
	}
	return pruned
}

// managedSidecarRelPaths returns sidecar paths written by Prepare inside
// worktreePath so checkpoint snapshots exclude them cleanly.
func managedSidecarRelPaths(worktreePath, workDir, relSubdir, envRoot string) ([]string, error) {
	manifest, err := readSidecarManifest(filepath.Join(envRoot, sidecarManifestFile))
	if err != nil || manifest == nil || len(manifest.Files) == 0 {
		return nil, err
	}
	baseDir := workDir
	if baseDir == "" {
		baseDir = worktreePath
	}
	out := make([]string, 0, len(manifest.Files))
	for _, p := range manifest.Files {
		if rel, relErr := filepath.Rel(baseDir, p); relErr == nil && filepath.IsLocal(rel) {
			out = append(out, filepath.ToSlash(filepath.Join(relSubdir, rel)))
		}
	}
	return out, nil
}
