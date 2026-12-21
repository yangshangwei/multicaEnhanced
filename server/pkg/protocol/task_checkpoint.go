package protocol

import "encoding/json"

const (
	CheckpointStagePlan      = "plan"
	CheckpointStageExplore   = "explore"
	CheckpointStageImplement = "implement"
	CheckpointStageVerify    = "verify"
	CheckpointStageDeliver   = "deliver"
	CheckpointStageStep      = "step"

	CheckpointStatusAvailable   = "available"
	CheckpointStatusExpired     = "expired"
	CheckpointStatusContextOnly = "context_only"
)

func ValidCheckpointStageKind(kind string) bool {
	switch kind {
	case CheckpointStagePlan,
		CheckpointStageExplore,
		CheckpointStageImplement,
		CheckpointStageVerify,
		CheckpointStageDeliver,
		CheckpointStageStep:
		return true
	default:
		return false
	}
}

func ValidCheckpointStatus(status string) bool {
	switch status {
	case CheckpointStatusAvailable, CheckpointStatusExpired, CheckpointStatusContextOnly:
		return true
	default:
		return false
	}
}

// TaskCheckpointReport is sent by the daemon to persist one intermediate
// stage or write-batch checkpoint during task execution.
type TaskCheckpointReport struct {
	Seq               int             `json:"seq"`
	StageKind         string          `json:"stage_kind"`
	Label             string          `json:"label,omitempty"`
	GitSnapshotSHA    string          `json:"git_snapshot_sha,omitempty"`
	GitRef            string          `json:"git_ref,omitempty"`
	TreeOID           string          `json:"tree_oid,omitempty"`
	BaseTreeOID       string          `json:"base_tree_oid,omitempty"`
	ChangedFilesCount int             `json:"changed_files_count,omitempty"`
	SummaryJSON       json.RawMessage `json:"summary_json,omitempty"`
	Status            string          `json:"status,omitempty"`
}

// TaskCheckpointResponse is the user-facing JSON shape returned by
// GET /api/tasks/{taskId}/checkpoints.
type TaskCheckpointResponse struct {
	ID                string          `json:"id"`
	WorkspaceID       string          `json:"workspace_id"`
	TaskID            string          `json:"task_id"`
	IssueID           string          `json:"issue_id,omitempty"`
	Seq               int             `json:"seq"`
	StageKind         string          `json:"stage_kind"`
	Label             string          `json:"label"`
	GitSnapshotSHA    string          `json:"git_snapshot_sha,omitempty"`
	GitRef            string          `json:"git_ref,omitempty"`
	TreeOID           string          `json:"tree_oid,omitempty"`
	BaseTreeOID       string          `json:"base_tree_oid,omitempty"`
	ChangedFilesCount int             `json:"changed_files_count"`
	SummaryJSON       json.RawMessage `json:"summary_json,omitempty"`
	Status            string          `json:"status"`
	CreatedAt         string          `json:"created_at"`
}
