package handler

import (
	"bytes"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

const maxTaskCheckpointBodyBytes = 256 * 1024

func checkpointToResponse(row db.TaskCheckpoint) protocol.TaskCheckpointResponse {
	return protocol.TaskCheckpointResponse{
		ID:                uuidToString(row.ID),
		WorkspaceID:       uuidToString(row.WorkspaceID),
		TaskID:            uuidToString(row.TaskID),
		IssueID:           uuidToString(row.IssueID),
		Seq:               int(row.Seq),
		StageKind:         row.StageKind,
		Label:             row.Label,
		GitSnapshotSHA:    row.GitSnapshotSha,
		GitRef:            row.GitRef,
		TreeOID:           row.TreeOid,
		BaseTreeOID:       row.BaseTreeOid,
		ChangedFilesCount: int(row.ChangedFilesCount),
		SummaryJSON:       row.SummaryJson,
		Status:            row.Status,
		CreatedAt:         timestampToString(row.CreatedAt),
	}
}

// ReportTaskCheckpoint ingests a daemon-captured intermediate stage or step
// checkpoint for a task. Idempotent on (task_id, seq).
func (h *Handler) ReportTaskCheckpoint(w http.ResponseWriter, r *http.Request) {
	taskID := chi.URLParam(r, "taskId")
	task, wsID, ok := h.requireDaemonTaskAccessWithWorkspace(w, r, taskID)
	if !ok {
		return
	}
	wsUUID, ok := parseUUIDOrBadRequest(w, wsID, "workspace_id")
	if !ok {
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxTaskCheckpointBodyBytes)
	var req protocol.TaskCheckpointReport
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		var maxBytesErr *http.MaxBytesError
		if errors.As(err, &maxBytesErr) {
			writeError(w, http.StatusRequestEntityTooLarge, "checkpoint payload too large")
			return
		}
		writeError(w, http.StatusBadRequest, "invalid checkpoint payload")
		return
	}

	if req.Seq < 0 || req.Seq > math.MaxInt32 {
		writeError(w, http.StatusBadRequest, "seq must be between 0 and 2147483647")
		return
	}
	if !protocol.ValidCheckpointStageKind(req.StageKind) {
		writeError(w, http.StatusBadRequest, "invalid stage_kind")
		return
	}

	snapshotSHA := strings.TrimSpace(req.GitSnapshotSHA)
	if snapshotSHA != "" && !isValidCheckpointOID(snapshotSHA) {
		writeError(w, http.StatusBadRequest, "invalid git_snapshot_sha")
		return
	}

	status := strings.TrimSpace(req.Status)
	if status == "" {
		if snapshotSHA != "" {
			status = protocol.CheckpointStatusAvailable
		} else {
			status = protocol.CheckpointStatusContextOnly
		}
	}
	if !protocol.ValidCheckpointStatus(status) {
		writeError(w, http.StatusBadRequest, "invalid status")
		return
	}
	if status == protocol.CheckpointStatusAvailable && snapshotSHA == "" {
		writeError(w, http.StatusBadRequest, "git_snapshot_sha is required when status is available")
		return
	}

	treeOID := strings.TrimSpace(req.TreeOID)
	if treeOID != "" && !isValidCheckpointOID(treeOID) {
		writeError(w, http.StatusBadRequest, "invalid tree_oid")
		return
	}
	baseTreeOID := strings.TrimSpace(req.BaseTreeOID)
	if baseTreeOID != "" && !isValidCheckpointOID(baseTreeOID) {
		writeError(w, http.StatusBadRequest, "invalid base_tree_oid")
		return
	}
	gitRef := strings.TrimSpace(stripNUL(req.GitRef))
	if gitRef != "" && (!strings.HasPrefix(gitRef, "refs/multica/checkpoints/") || strings.Contains(gitRef, "..") || strings.ContainsAny(gitRef, " \t\n\r")) {
		writeError(w, http.StatusBadRequest, "invalid git_ref")
		return
	}
	changedCount := req.ChangedFilesCount
	if changedCount < 0 {
		changedCount = 0
	} else if changedCount > math.MaxInt32 {
		changedCount = math.MaxInt32
	}

	summaryBytes := bytes.TrimSpace(req.SummaryJSON)
	if len(summaryBytes) == 0 || summaryBytes[0] != '{' || !json.Valid(summaryBytes) {
		summaryBytes = json.RawMessage(`{}`)
	}

	label := strings.TrimSpace(stripNUL(req.Label))
	if labelRunes := []rune(label); len(labelRunes) > 200 {
		label = string(labelRunes[:200])
	}

	saved, err := h.Queries.UpsertTaskCheckpoint(r.Context(), db.UpsertTaskCheckpointParams{
		ID:                dbid.NewV7(),
		WorkspaceID:       wsUUID,
		TaskID:            task.ID,
		IssueID:           task.IssueID,
		Seq:               int32(req.Seq),
		StageKind:         req.StageKind,
		Label:             label,
		GitSnapshotSha:    snapshotSHA,
		GitRef:            gitRef,
		TreeOid:           treeOID,
		BaseTreeOid:       baseTreeOID,
		ChangedFilesCount: int32(changedCount),
		SummaryJson:       summaryBytes,
		Status:            status,
	})
	if err != nil {
		slog.Error("upsert task checkpoint failed", "task_id", taskID, "seq", req.Seq, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to save task checkpoint")
		return
	}

	writeJSON(w, http.StatusOK, checkpointToResponse(saved))
}

// ListTaskCheckpoints returns ordered checkpoints captured during a task run.
func (h *Handler) ListTaskCheckpoints(w http.ResponseWriter, r *http.Request) {
	taskID := chi.URLParam(r, "taskId")
	task, wsID, ok := h.requireTaskReadAccess(w, r, taskID)
	if !ok {
		return
	}
	wsUUID, ok := parseUUIDOrBadRequest(w, wsID, "workspace_id")
	if !ok {
		return
	}

	rows, err := h.Queries.ListTaskCheckpointsByTask(r.Context(), db.ListTaskCheckpointsByTaskParams{
		TaskID:      task.ID,
		WorkspaceID: wsUUID,
	})
	if err != nil {
		slog.Error("list task checkpoints failed", "task_id", taskID, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to list task checkpoints")
		return
	}

	out := make([]protocol.TaskCheckpointResponse, 0, len(rows))
	for _, row := range rows {
		out = append(out, checkpointToResponse(row))
	}
	writeJSON(w, http.StatusOK, out)
}

func isValidCheckpointOID(s string) bool {
	if len(s) != 40 && len(s) != 64 {
		return false
	}
	nonZero := false
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
		if c != '0' {
			nonZero = true
		}
	}
	return nonZero
}
