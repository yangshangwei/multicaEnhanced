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

	CodeReviewStatusPending          = "pending"
	CodeReviewStatusApproved         = "approved"
	CodeReviewStatusChangesRequested = "changes_requested"

	CodeReviewCommentSideOld = "old"
	CodeReviewCommentSideNew = "new"

	CodeReviewCommentStatusOpen     = "open"
	CodeReviewCommentStatusResolved = "resolved"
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

// TaskCodeReviewCommentResponse represents one persisted line-level inline
// review comment anchored to a durable (repo_path, file_path, side, line_number).
type TaskCodeReviewCommentResponse struct {
	ID                       string `json:"id"`
	ReviewID                 string `json:"review_id"`
	TaskID                   string `json:"task_id"`
	IssueID                  string `json:"issue_id,omitempty"`
	RepoPath                 string `json:"repo_path,omitempty"`
	FilePath                 string `json:"file_path"`
	Side                     string `json:"side"`
	LineNumber               int    `json:"line_number"`
	HunkHeader               string `json:"hunk_header,omitempty"`
	CodeExcerpt              string `json:"code_excerpt,omitempty"`
	AuthorID                 string `json:"author_id"`
	AuthorName               string `json:"author_name,omitempty"`
	AuthorAvatarURL          string `json:"author_avatar_url,omitempty"`
	Content                  string `json:"content"`
	Status                   string `json:"status"`
	ResolvedBy               string `json:"resolved_by,omitempty"`
	ResolvedAt               string `json:"resolved_at,omitempty"`
	DispatchedAt             string `json:"dispatched_at,omitempty"`
	DispatchedIssueCommentID string `json:"dispatched_issue_comment_id,omitempty"`
	CreatedAt                string `json:"created_at"`
	UpdatedAt                string `json:"updated_at"`
}

// TaskCodeReviewSubmissionResponse represents one recorded review verdict event.
type TaskCodeReviewSubmissionResponse struct {
	ID                string `json:"id"`
	ReviewID          string `json:"review_id"`
	TaskID            string `json:"task_id"`
	IssueID           string `json:"issue_id,omitempty"`
	ReviewerID        string `json:"reviewer_id"`
	ReviewerName      string `json:"reviewer_name,omitempty"`
	ReviewerAvatarURL string `json:"reviewer_avatar_url,omitempty"`
	Verdict           string `json:"verdict"`
	Summary           string `json:"summary,omitempty"`
	CommentCount      int    `json:"comment_count"`
	IssueCommentID    string `json:"issue_comment_id,omitempty"`
	DispatchRequested bool   `json:"dispatch_requested"`
	CreatedAt         string `json:"created_at"`
}

// TaskCodeReviewSummaryResponse is returned by GET /api/tasks/{taskId}/code-review.
type TaskCodeReviewSummaryResponse struct {
	Available              bool                               `json:"available"`
	TaskID                 string                             `json:"task_id"`
	IssueID                string                             `json:"issue_id,omitempty"`
	ExecutionMode          string                             `json:"execution_mode,omitempty"`
	GitBranch              string                             `json:"git_branch,omitempty"`
	RelativeWorkDir        string                             `json:"relative_work_dir,omitempty"`
	BaseTreeOID            string                             `json:"base_tree_oid,omitempty"`
	CurrentTreeOID         string                             `json:"current_tree_oid,omitempty"`
	AttributionMode        string                             `json:"attribution_mode,omitempty"`
	ConcurrentEditDetected bool                               `json:"concurrent_edit_detected"`
	IsFinal                bool                               `json:"is_final"`
	UnavailableReason      string                             `json:"unavailable_reason,omitempty"`
	TotalFiles             int                                `json:"total_files"`
	TotalAdditions         int                                `json:"total_additions"`
	TotalDeletions         int                                `json:"total_deletions"`
	Truncated              bool                               `json:"truncated"`
	SnapshotSeq            int                                `json:"snapshot_seq"`
	CapturedAt             string                             `json:"captured_at,omitempty"`
	ReviewStatus           string                             `json:"review_status,omitempty"`
	ReviewedBy             string                             `json:"reviewed_by,omitempty"`
	ReviewedByName         string                             `json:"reviewed_by_name,omitempty"`
	ReviewedAt             string                             `json:"reviewed_at,omitempty"`
	ReviewSummary          string                             `json:"review_summary,omitempty"`
	ReviewIssueCommentID   string                             `json:"review_issue_comment_id,omitempty"`
	OpenCommentCount       int                                `json:"open_comment_count"`
	TotalCommentCount      int                                `json:"total_comment_count"`
	Repos                  []TaskCodeReviewRepoSummary        `json:"repos"`
	Files                  []TaskCodeReviewFileSummary        `json:"files"`
	Comments               []TaskCodeReviewCommentResponse    `json:"comments"`
	Submissions            []TaskCodeReviewSubmissionResponse `json:"submissions"`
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
