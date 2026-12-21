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

	CodeReviewDiffScopeRound      = "round"
	CodeReviewDiffScopeInterdiff  = "interdiff"
	CodeReviewDiffScopeCumulative = "cumulative"

	CodeReviewInterdiffExactAdjacent   = "exact_adjacent"
	CodeReviewInterdiffExactMultiRound = "exact_multi_round"
	CodeReviewInterdiffNonContiguous   = "non_contiguous"
	CodeReviewInterdiffUnavailable     = "unavailable"
)

// TaskCodeReviewContext is delivered by the server in ClaimTaskResponse so the
// daemon can compute multi-round interdiff (since the last reviewed round) and
// cumulative branch diff against the local Git object database.
type TaskCodeReviewContext struct {
	PreviousReviewedTaskID    string            `json:"previous_reviewed_task_id,omitempty"`
	PreviousReviewedTreeOID   string            `json:"previous_reviewed_tree_oid,omitempty"`
	PreviousReviewedRepoTrees map[string]string `json:"previous_reviewed_repo_trees,omitempty"`
	BranchBaseTreeOID         string            `json:"branch_base_tree_oid,omitempty"`
	BranchBaseRepoTrees       map[string]string `json:"branch_base_repo_trees,omitempty"`
}

// TaskCodeReviewRepoSummary describes one Git repository observed under a
// task's local_directory workspace (single-repo or multi-repo parent folder).
type TaskCodeReviewRepoSummary struct {
	RepoPath               string `json:"repo_path"`
	GitBranch              string `json:"git_branch"`
	RemoteURL              string `json:"remote_url,omitempty"`
	BaseBranch             string `json:"base_branch,omitempty"`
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
	ExecutionMode            string                      `json:"execution_mode"`
	GitBranch                string                      `json:"git_branch"`
	RemoteURL                string                      `json:"remote_url,omitempty"`
	BaseBranch               string                      `json:"base_branch,omitempty"`
	RelativeWorkDir          string                      `json:"relative_work_dir"`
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
	SnapshotSeq               int                         `json:"snapshot_seq"`
	CapturedAt                string                      `json:"captured_at,omitempty"`
	Repos                     []TaskCodeReviewRepoSummary `json:"repos,omitempty"`
	Files                     []TaskCodeReviewFileReport  `json:"files"`
	PreviousReviewedTaskID    string                      `json:"previous_reviewed_task_id,omitempty"`
	PreviousReviewedTreeOID   string                      `json:"previous_reviewed_tree_oid,omitempty"`
	BranchBaseTreeOID         string                      `json:"branch_base_tree_oid,omitempty"`
	InterdiffAvailable        bool                        `json:"interdiff_available,omitempty"`
	InterdiffTotalFiles       int                         `json:"interdiff_total_files,omitempty"`
	InterdiffTotalAdditions   int                         `json:"interdiff_total_additions,omitempty"`
	InterdiffTotalDeletions   int                         `json:"interdiff_total_deletions,omitempty"`
	InterdiffTruncated        bool                        `json:"interdiff_truncated,omitempty"`
	InterdiffFiles            []TaskCodeReviewFileReport  `json:"interdiff_files,omitempty"`
	CumulativeAvailable       bool                        `json:"cumulative_available,omitempty"`
	CumulativeTotalFiles      int                         `json:"cumulative_total_files,omitempty"`
	CumulativeTotalAdditions  int                         `json:"cumulative_total_additions,omitempty"`
	CumulativeTotalDeletions  int                         `json:"cumulative_total_deletions,omitempty"`
	CumulativeTruncated       bool                        `json:"cumulative_truncated,omitempty"`
	CumulativeFiles           []TaskCodeReviewFileReport  `json:"cumulative_files,omitempty"`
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
	Available                bool                               `json:"available"`
	TaskID                   string                             `json:"task_id"`
	IssueID                  string                             `json:"issue_id,omitempty"`
	ExecutionMode            string                             `json:"execution_mode,omitempty"`
	GitBranch                string                             `json:"git_branch,omitempty"`
	RemoteURL                string                             `json:"remote_url,omitempty"`
	BaseBranch               string                             `json:"base_branch,omitempty"`
	RelativeWorkDir          string                             `json:"relative_work_dir,omitempty"`
	BaseTreeOID            string                             `json:"base_tree_oid,omitempty"`
	CurrentTreeOID         string                             `json:"current_tree_oid,omitempty"`
	AttributionMode        string                             `json:"attribution_mode,omitempty"`
	ConcurrentEditDetected bool                               `json:"concurrent_edit_detected"`
	IsFinal                bool                               `json:"is_final"`
	UnavailableReason      string                             `json:"unavailable_reason,omitempty"`
	TotalFiles               int                                `json:"total_files"`
	TotalAdditions           int                                `json:"total_additions"`
	TotalDeletions           int                                `json:"total_deletions"`
	Truncated                bool                               `json:"truncated"`
	DiffScope                string                             `json:"diff_scope,omitempty"`
	RoundTotalFiles          int                                `json:"round_total_files"`
	RoundTotalAdditions      int                                `json:"round_total_additions"`
	RoundTotalDeletions      int                                `json:"round_total_deletions"`
	PreviousReviewedTaskID   string                             `json:"previous_reviewed_task_id,omitempty"`
	PreviousReviewedTreeOID  string                             `json:"previous_reviewed_tree_oid,omitempty"`
	BranchBaseTreeOID        string                             `json:"branch_base_tree_oid,omitempty"`
	InterdiffContinuity      string                             `json:"interdiff_continuity,omitempty"`
	InterdiffAvailable       bool                               `json:"interdiff_available"`
	InterdiffTotalFiles      int                                `json:"interdiff_total_files"`
	InterdiffTotalAdditions  int                                `json:"interdiff_total_additions"`
	InterdiffTotalDeletions  int                                `json:"interdiff_total_deletions"`
	InterdiffTruncated       bool                               `json:"interdiff_truncated"`
	CumulativeAvailable      bool                               `json:"cumulative_available"`
	CumulativeTotalFiles     int                                `json:"cumulative_total_files"`
	CumulativeTotalAdditions int                                `json:"cumulative_total_additions"`
	CumulativeTotalDeletions int                                `json:"cumulative_total_deletions"`
	CumulativeTruncated      bool                               `json:"cumulative_truncated"`
	SnapshotSeq              int                                `json:"snapshot_seq"`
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

// TaskCodeReviewRoundSummary describes one chronological review round on an issue.
type TaskCodeReviewRoundSummary struct {
	RoundNumber              int                                `json:"round_number"`
	TaskID                   string                             `json:"task_id"`
	TaskStatus               string                             `json:"task_status,omitempty"`
	Available                bool                               `json:"available"`
	ExecutionMode            string                             `json:"execution_mode,omitempty"`
	GitBranch                string                             `json:"git_branch,omitempty"`
	IsFinal                  bool                               `json:"is_final"`
	ReviewStatus             string                             `json:"review_status"`
	ReviewedAt               string                             `json:"reviewed_at,omitempty"`
	CapturedAt               string                             `json:"captured_at,omitempty"`
	BaseTreeOID              string                             `json:"base_tree_oid,omitempty"`
	CurrentTreeOID           string                             `json:"current_tree_oid,omitempty"`
	TotalFiles               int                                `json:"total_files"`
	TotalAdditions           int                                `json:"total_additions"`
	TotalDeletions           int                                `json:"total_deletions"`
	InterdiffAvailable       bool                               `json:"interdiff_available"`
	InterdiffContinuity      string                             `json:"interdiff_continuity,omitempty"`
	InterdiffTotalFiles      int                                `json:"interdiff_total_files"`
	InterdiffTotalAdditions  int                                `json:"interdiff_total_additions"`
	InterdiffTotalDeletions  int                                `json:"interdiff_total_deletions"`
	CumulativeAvailable      bool                               `json:"cumulative_available"`
	CumulativeTotalFiles     int                                `json:"cumulative_total_files"`
	CumulativeTotalAdditions int                                `json:"cumulative_total_additions"`
	CumulativeTotalDeletions int                                `json:"cumulative_total_deletions"`
	PreviousReviewedTaskID   string                             `json:"previous_reviewed_task_id,omitempty"`
	TriggeredByReviewTaskID  string                             `json:"triggered_by_review_task_id,omitempty"`
	OpenCommentCount         int                                `json:"open_comment_count"`
	TotalCommentCount        int                                `json:"total_comment_count"`
	Submissions              []TaskCodeReviewSubmissionResponse `json:"submissions"`
}

// TaskCodeReviewRoundsResponse is returned by GET /api/issues/{id}/code-review-rounds.
type TaskCodeReviewRoundsResponse struct {
	IssueID      string                          `json:"issue_id"`
	Rounds       []TaskCodeReviewRoundSummary    `json:"rounds"`
	OpenComments []TaskCodeReviewCommentResponse `json:"open_comments"`
}

// TaskCodeReviewExistingPR summarizes an existing remote or linked PR/MR.
type TaskCodeReviewExistingPR struct {
	Provider   string `json:"provider"` // "github" | "gitlab"
	Number     int    `json:"number"`
	Title      string `json:"title"`
	Body       string `json:"body,omitempty"`
	State      string `json:"state"`
	Draft      bool   `json:"draft"`
	HTMLURL    string `json:"html_url"`
	BaseBranch string `json:"base_branch,omitempty"`
	HeadBranch string `json:"head_branch,omitempty"`
}

// TaskCodeReviewPRContextResponse is returned by GET /api/tasks/{taskId}/code-review/pr-context.
type TaskCodeReviewPRContextResponse struct {
	Provider              string                    `json:"provider"` // "github" | "gitlab" | "unsupported"
	RemoteURL             string                    `json:"remote_url,omitempty"`
	RepoLabel             string                    `json:"repo_label,omitempty"`
	RepoPath              string                    `json:"repo_path,omitempty"`
	BranchName            string                    `json:"branch_name,omitempty"`
	BaseBranch            string                    `json:"base_branch,omitempty"`
	DefaultBranch         string                    `json:"default_branch,omitempty"`
	Branches              []string                  `json:"branches"`
	BranchPushed          bool                      `json:"branch_pushed"`
	CanPushFromDaemon     bool                      `json:"can_push_from_daemon"`
	PushUnavailableReason string                    `json:"push_unavailable_reason,omitempty"`
	CredentialsConfigured bool                      `json:"credentials_configured"`
	UnavailableReason     string                    `json:"unavailable_reason,omitempty"`
	ExistingPR            *TaskCodeReviewExistingPR `json:"existing_pr,omitempty"`
	SuggestedTitle        string                    `json:"suggested_title,omitempty"`
	SuggestedBody         string                    `json:"suggested_body,omitempty"`
	ReviewSummarySnippet  string                    `json:"review_summary_snippet,omitempty"`
}

// CreateOrUpdateTaskCodeReviewPRRequest is accepted by POST /api/tasks/{taskId}/code-review/pull-request.
type CreateOrUpdateTaskCodeReviewPRRequest struct {
	RepoPath       string `json:"repo_path,omitempty"`
	RepoURL        string `json:"repo_url,omitempty"`
	BaseBranch     string `json:"base_branch"`
	Title          string `json:"title"`
	Body           string `json:"body"`
	Draft          bool   `json:"draft"`
	PushBranch     bool   `json:"push_branch"`
	UpdateExisting bool   `json:"update_existing"`
}

// CreateOrUpdateTaskCodeReviewPRResponse is returned by POST /api/tasks/{taskId}/code-review/pull-request.
type CreateOrUpdateTaskCodeReviewPRResponse struct {
	Action      string                   `json:"action"` // "created" | "updated"
	Pushed      bool                     `json:"pushed"`
	HeadSHA     string                   `json:"head_sha,omitempty"`
	PullRequest TaskCodeReviewExistingPR `json:"pull_request"`
}

// ValidCodeReviewDiffScope checks the supported diff scope query parameter values.
func ValidCodeReviewDiffScope(scope string) bool {
	return scope == CodeReviewDiffScopeRound ||
		scope == CodeReviewDiffScopeInterdiff ||
		scope == CodeReviewDiffScopeCumulative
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
