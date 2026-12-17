package protocol

import "strings"

const (
	CodeReviewExecutionModeInPlace  = "in_place"
	CodeReviewExecutionModeWorktree = "worktree"

	CodeReviewAttributionIsolatedWorktree     = "isolated_worktree"
	CodeReviewAttributionInPlaceWindowNetDiff = "in_place_window_net_diff"

	CodeReviewFileStatusAdded    = "added"
	CodeReviewFileStatusModified = "modified"
	CodeReviewFileStatusDeleted  = "deleted"
	CodeReviewFileStatusRenamed  = "renamed"
	CodeReviewFileStatusCopied   = "copied"
)

// TaskCodeReviewRepoSummary describes one Git repository observed under a
// task's local_directory workspace (single-repo or multi-repo parent folder).
type TaskCodeReviewRepoSummary struct {
	RepoPath               string `json:"repo_path"`
	GitBranch              string `json:"git_branch"`
	BaseTreeOID            string `json:"base_tree_oid,omitempty"`
	CurrentTreeOID         string `json:"current_tree_oid,omitempty"`
	TotalFiles             int    `json:"total_files"`
	TotalAdditions         int    `json:"total_additions"`
	TotalDeletions         int    `json:"total_deletions"`
	ConcurrentEditDetected bool   `json:"concurrent_edit_detected,omitempty"`
}

// TaskCodeReviewFileReport carries one changed file's summary and optional
// unified diff patch from the daemon to the server.
type TaskCodeReviewFileReport struct {
	RepoPath  string `json:"repo_path,omitempty"`
	GitBranch string `json:"git_branch,omitempty"`
	Path      string `json:"path"`
	OldPath   string `json:"old_path,omitempty"`
	Status    string `json:"status"`
	Additions int    `json:"additions"`
	Deletions int    `json:"deletions"`
	IsBinary  bool   `json:"is_binary"`
	Truncated bool   `json:"truncated"`
	Patch     string `json:"patch,omitempty"`
}

// TaskCodeReviewReport is the daemon -> server payload for both live and
// terminal execution code review snapshots.
type TaskCodeReviewReport struct {
	ExecutionMode          string                      `json:"execution_mode"`
	GitBranch              string                      `json:"git_branch"`
	RelativeWorkDir        string                      `json:"relative_work_dir"`
	BaseTreeOID            string                      `json:"base_tree_oid"`
	CurrentTreeOID         string                      `json:"current_tree_oid"`
	AttributionMode        string                      `json:"attribution_mode"`
	ConcurrentEditDetected bool                        `json:"concurrent_edit_detected"`
	IsFinal                bool                        `json:"is_final"`
	UnavailableReason      string                      `json:"unavailable_reason,omitempty"`
	TotalFiles             int                         `json:"total_files"`
	TotalAdditions         int                         `json:"total_additions"`
	TotalDeletions         int                         `json:"total_deletions"`
	Truncated              bool                        `json:"truncated"`
	SnapshotSeq            int                         `json:"snapshot_seq"`
	CapturedAt             string                      `json:"captured_at,omitempty"`
	Repos                  []TaskCodeReviewRepoSummary `json:"repos,omitempty"`
	Files                  []TaskCodeReviewFileReport  `json:"files"`
}

// TaskCodeReviewFileSummary is the user-facing per-file entry without patch text.
type TaskCodeReviewFileSummary struct {
	ID        string `json:"id"`
	RepoPath  string `json:"repo_path,omitempty"`
	GitBranch string `json:"git_branch,omitempty"`
	Path      string `json:"path"`
	OldPath   string `json:"old_path,omitempty"`
	Status    string `json:"status"`
	Additions int    `json:"additions"`
	Deletions int    `json:"deletions"`
	IsBinary  bool   `json:"is_binary"`
	Truncated bool   `json:"truncated"`
}

// TaskCodeReviewSummaryResponse is returned by GET /api/tasks/{taskId}/code-review.
type TaskCodeReviewSummaryResponse struct {
	Available              bool                        `json:"available"`
	TaskID                 string                      `json:"task_id"`
	IssueID                string                      `json:"issue_id,omitempty"`
	ExecutionMode          string                      `json:"execution_mode,omitempty"`
	GitBranch              string                      `json:"git_branch,omitempty"`
	RelativeWorkDir        string                      `json:"relative_work_dir,omitempty"`
	BaseTreeOID            string                      `json:"base_tree_oid,omitempty"`
	CurrentTreeOID         string                      `json:"current_tree_oid,omitempty"`
	AttributionMode        string                      `json:"attribution_mode,omitempty"`
	ConcurrentEditDetected bool                        `json:"concurrent_edit_detected"`
	IsFinal                bool                        `json:"is_final"`
	UnavailableReason      string                      `json:"unavailable_reason,omitempty"`
	TotalFiles             int                         `json:"total_files"`
	TotalAdditions         int                         `json:"total_additions"`
	TotalDeletions         int                         `json:"total_deletions"`
	Truncated              bool                        `json:"truncated"`
	SnapshotSeq            int                         `json:"snapshot_seq"`
	CapturedAt             string                      `json:"captured_at,omitempty"`
	Repos                  []TaskCodeReviewRepoSummary `json:"repos"`
	Files                  []TaskCodeReviewFileSummary `json:"files"`
}

// TaskCodeReviewFileDiffResponse is returned by GET /api/tasks/{taskId}/code-review/files/{fileId}.
type TaskCodeReviewFileDiffResponse struct {
	ID        string `json:"id"`
	RepoPath  string `json:"repo_path,omitempty"`
	GitBranch string `json:"git_branch,omitempty"`
	Path      string `json:"path"`
	OldPath   string `json:"old_path,omitempty"`
	Status    string `json:"status"`
	Additions int    `json:"additions"`
	Deletions int    `json:"deletions"`
	IsBinary  bool   `json:"is_binary"`
	Truncated bool   `json:"truncated"`
	Patch     string `json:"patch"`
}

// ValidCodeReviewExecutionMode checks the supported local_directory execution modes.
func ValidCodeReviewExecutionMode(mode string) bool {
	return mode == CodeReviewExecutionModeInPlace || mode == CodeReviewExecutionModeWorktree
}

// ValidCodeReviewAttributionMode checks the attribution mode enum.
func ValidCodeReviewAttributionMode(mode string) bool {
	return mode == CodeReviewAttributionIsolatedWorktree || mode == CodeReviewAttributionInPlaceWindowNetDiff
}

// NormalizeCodeReviewFileStatus maps arbitrary status strings to a valid DB status.
func NormalizeCodeReviewFileStatus(status string) string {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case CodeReviewFileStatusAdded:
		return CodeReviewFileStatusAdded
	case CodeReviewFileStatusDeleted:
		return CodeReviewFileStatusDeleted
	case CodeReviewFileStatusRenamed:
		return CodeReviewFileStatusRenamed
	case CodeReviewFileStatusCopied:
		return CodeReviewFileStatusCopied
	default:
		return CodeReviewFileStatusModified
	}
}
