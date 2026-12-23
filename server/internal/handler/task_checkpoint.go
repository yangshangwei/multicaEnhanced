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
	"github.com/jackc/pgx/v5/pgtype"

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

const maxBatchCheckpointTaskIDs = 100

type discardResponseWriter struct {
	header http.Header
}

func (d *discardResponseWriter) Header() http.Header {
	if d.header == nil {
		d.header = make(http.Header)
	}
	return d.header
}
func (d *discardResponseWriter) Write(p []byte) (int, error) { return len(p), nil }
func (d *discardResponseWriter) WriteHeader(int)             {}

// ListTaskCheckpointsBatch returns checkpoints for up to 100 tasks in a single
// request, keyed by task_id. Only tasks readable by the caller are included.
func (h *Handler) ListTaskCheckpointsBatch(w http.ResponseWriter, r *http.Request) {
	if isMachineCredentialActor(r) {
		writeError(w, http.StatusForbidden, "task not accessible")
		return
	}
	if _, ok := requireUserID(w, r); !ok {
		return
	}
	wsID := h.resolveWorkspaceID(r)
	wsUUID, ok := parseUUIDOrBadRequest(w, wsID, "workspace_id")
	if !ok {
		return
	}

	raw := strings.TrimSpace(r.URL.Query().Get("task_ids"))
	if raw == "" {
		writeJSON(w, http.StatusOK, map[string][]protocol.TaskCheckpointResponse{})
		return
	}

	parts := strings.Split(raw, ",")
	seen := make(map[string]struct{}, len(parts))
	taskUUIDs := make([]pgtype.UUID, 0, len(parts))
	for _, part := range parts {
		id := strings.TrimSpace(part)
		if id == "" {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		if len(taskUUIDs) >= maxBatchCheckpointTaskIDs {
			writeError(w, http.StatusBadRequest, "too many task_ids (max 100)")
			return
		}
		uid, valid := parseUUIDOrBadRequest(w, id, "task_ids")
		if !valid {
			return
		}
		seen[id] = struct{}{}
		taskUUIDs = append(taskUUIDs, uid)
	}

	if len(taskUUIDs) == 0 {
		writeJSON(w, http.StatusOK, map[string][]protocol.TaskCheckpointResponse{})
		return
	}

	rows, err := h.Queries.ListTaskCheckpointsByTaskIDs(r.Context(), db.ListTaskCheckpointsByTaskIDsParams{
		WorkspaceID: wsUUID,
		Column2:     taskUUIDs,
	})
	if err != nil {
		slog.Error("batch list task checkpoints failed", "workspace_id", wsID, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to list task checkpoints")
		return
	}

	// Enforce the exact same per-task read access rules as ListTaskCheckpoints
	// for every task that has checkpoint rows, preventing any permission drift.
	allowedCache := make(map[string]bool)
	out := make(map[string][]protocol.TaskCheckpointResponse)
	for _, row := range rows {
		tid := uuidToString(row.TaskID)
		allowed, checked := allowedCache[tid]
		if !checked {
			_, _, allowed = h.requireTaskReadAccess(&discardResponseWriter{}, r, tid)
			allowedCache[tid] = allowed
		}
		if !allowed {
			continue
		}
		out[tid] = append(out[tid], checkpointToResponse(row))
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
