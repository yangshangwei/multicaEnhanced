package execenv

import (
	"fmt"
	"log/slog"
	"path/filepath"
	"strings"
	"time"
)

// prepareForkWorktree creates an isolated git worktree rooted at a forked task's
// historical commit or branch on a brand-new `multica/fork/...` branch. The
// source branch ref is never modified, and unrelated dirty working-tree files in
// the user's primary checkout are deliberately not replayed onto the fork point.
// Caller must already hold lockGitRoot(gitRoot).
func prepareForkWorktree(
	gitRoot, worktreePath, rel string,
	params LocalWorktreeParams,
	logger *slog.Logger,
) (*LocalWorktree, error) {
	baseSHA, err := resolveForkBaseCommit(gitRoot, params.ForkBaseCommit, params.ForkBaseBranch)
	if err != nil {
		return nil, err
	}

	agentSegment := sanitizeName(params.AgentName)
	branchName := fmt.Sprintf("multica/fork/%s/%s", agentSegment, taskKey(params.TaskID))

	out, addErr := runGit(gitRoot, "worktree", "add", "-b", branchName, worktreePath, baseSHA)
	if addErr != nil && branchUnavailable(out) {
		for attempt := 1; attempt <= 5; attempt++ {
			altBranch := fmt.Sprintf("%s-r%d-%d", branchName, attempt, time.Now().UnixNano()%100000)
			out, addErr = runGit(gitRoot, "worktree", "add", "-b", altBranch, worktreePath, baseSHA)
			if addErr == nil {
				branchName = altBranch
				break
			}
			if !branchUnavailable(out) {
				break
			}
		}
	}
	if addErr != nil {
		return nil, fmt.Errorf("execenv: git worktree add for fork branch %q at %s failed: %w (%s)",
			branchName, baseSHA, addErr, strings.TrimSpace(out))
	}

	if logger != nil {
		logger.Info("execenv: prepared forked local worktree",
			"git_root", gitRoot,
			"branch", branchName,
			"base_commit", baseSHA,
			"source_branch", params.ForkBaseBranch,
		)
	}

	return &LocalWorktree{
		GitRoot:           gitRoot,
		Path:              worktreePath,
		WorkDir:           filepath.Join(worktreePath, rel),
		Branch:            branchName,
		BaseCommit:        baseSHA,
		Continued:         false,
		createdBranch:     true,
		tracksState:       false,
		owner:             params.owner(),
		candidateRequired: params.CandidateRequired,
	}, nil
}

func resolveForkBaseCommit(gitRoot, commitSHA, branchName string) (string, error) {
	if c := strings.TrimSpace(commitSHA); c != "" && !strings.HasPrefix(c, "-") {
		if sha, err := runGitTrimmed(gitRoot, "rev-parse", "--verify", "--quiet", "--end-of-options", c+"^{commit}"); err == nil && sha != "" {
			return sha, nil
		}
	}
	if b := strings.TrimSpace(branchName); b != "" && !strings.HasPrefix(b, "-") {
		if sha, err := runGitTrimmed(gitRoot, "rev-parse", "--verify", "--quiet", "--end-of-options", "refs/heads/"+b+"^{commit}"); err == nil && sha != "" {
			return sha, nil
		}
		if sha, err := runGitTrimmed(gitRoot, "rev-parse", "--verify", "--quiet", "--end-of-options", b+"^{commit}"); err == nil && sha != "" {
			return sha, nil
		}
	}
	return "", fmt.Errorf("%w (commit=%q branch=%q)", ErrForkBaselineMissing, commitSHA, branchName)
}
