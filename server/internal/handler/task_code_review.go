package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

const (
	maxCodeReviewReportBodyBytes = 6 * 1024 * 1024 // 6 MB safety cap for daemon report
	maxCodeReviewFilesPerReport  = 250
)

// stripNUL removes NUL bytes rejected by PostgreSQL UTF-8 text columns.
func stripNUL(s string) string {
	if !strings.ContainsRune(s, 0) {
		return s
	}
	return strings.ReplaceAll(s, "\x00", "")
}

// ReportTaskCodeReview receives a live or terminal code review snapshot for a
// local_directory task from the owning daemon. Once a review is marked
// is_final=true, subsequent writes are ignored idempotently so historical
// review snapshots cannot be overwritten by later executions or local edits.
func (h *Handler) ReportTaskCodeReview(w http.ResponseWriter, r *http.Request) {
	taskID := chi.URLParam(r, "taskId")
	task, wsID, ok := h.requireDaemonTaskAccessWithWorkspace(w, r, taskID)
	if !ok {
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxCodeReviewReportBodyBytes)
	var req protocol.TaskCodeReviewReport
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid code review payload")
		return
	}

	if !protocol.ValidCodeReviewExecutionMode(req.ExecutionMode) {
		writeError(w, http.StatusBadRequest, "invalid execution_mode")
		return
	}
	if !protocol.ValidCodeReviewAttributionMode(req.AttributionMode) {
		writeError(w, http.StatusBadRequest, "invalid attribution_mode")
		return
	}
	if req.SnapshotSeq < 0 {
		writeError(w, http.StatusBadRequest, "snapshot_seq must be non-negative")
		return
	}
	if len(req.Files) > maxCodeReviewFilesPerReport {
		req.Files = req.Files[:maxCodeReviewFilesPerReport]
		req.Truncated = true
	}

	capturedAt := time.Now().UTC()
	if strings.TrimSpace(req.CapturedAt) != "" {
		if parsed, err := time.Parse(time.RFC3339Nano, req.CapturedAt); err == nil {
			capturedAt = parsed.UTC()
		}
	}

	wsUUID, ok := parseUUIDOrBadRequest(w, wsID, "workspace_id")
	if !ok {
		return
	}

	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to begin transaction")
		return
	}
	defer tx.Rollback(ctx)

	qtx := h.Queries.WithTx(tx)

	existing, err := qtx.GetTaskCodeReviewForUpdate(ctx, task.ID)
	hasExisting := err == nil
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusInternalServerError, "failed to lock task code review")
		return
	}

	if hasExisting {
		// Immutability guarantee: once frozen, never overwrite historical review data.
		if existing.IsFinal {
			if commitErr := tx.Commit(ctx); commitErr != nil {
				writeError(w, http.StatusInternalServerError, "failed to commit transaction")
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"status":   "frozen",
				"is_final": true,
			})
			return
		}
		// Reject out-of-order stale live reports while still allowing a terminal snapshot.
		if !req.IsFinal && int32(req.SnapshotSeq) < existing.SnapshotSeq {
			if commitErr := tx.Commit(ctx); commitErr != nil {
				writeError(w, http.StatusInternalServerError, "failed to commit transaction")
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"status":   "stale_ignored",
				"is_final": false,
			})
			return
		}
	}

	reviewID := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	if hasExisting {
		reviewID = existing.ID
	}

	totalFiles := req.TotalFiles
	if totalFiles < len(req.Files) {
		totalFiles = len(req.Files)
	}

	sanitizedRepos := make([]protocol.TaskCodeReviewRepoSummary, 0, len(req.Repos))
	for _, repo := range req.Repos {
		sanitizedRepos = append(sanitizedRepos, protocol.TaskCodeReviewRepoSummary{
			RepoPath:               stripNUL(strings.TrimSpace(repo.RepoPath)),
			GitBranch:              stripNUL(strings.TrimSpace(repo.GitBranch)),
			BaseTreeOID:            stripNUL(repo.BaseTreeOID),
			CurrentTreeOID:         stripNUL(repo.CurrentTreeOID),
			TotalFiles:             repo.TotalFiles,
			TotalAdditions:         repo.TotalAdditions,
			TotalDeletions:         repo.TotalDeletions,
			ConcurrentEditDetected: repo.ConcurrentEditDetected,
		})
	}
	reposJSON, err := json.Marshal(sanitizedRepos)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to encode repos")
		return
	}

	saved, err := qtx.UpsertTaskCodeReview(ctx, db.UpsertTaskCodeReviewParams{
		ID:                     reviewID,
		WorkspaceID:            wsUUID,
		TaskID:                 task.ID,
		IssueID:                task.IssueID,
		ExecutionMode:          req.ExecutionMode,
		GitBranch:              stripNUL(req.GitBranch),
		RelativeWorkDir:        stripNUL(req.RelativeWorkDir),
		BaseTreeOid:            stripNUL(req.BaseTreeOID),
		CurrentTreeOid:         stripNUL(req.CurrentTreeOID),
		AttributionMode:        req.AttributionMode,
		ConcurrentEditDetected: req.ConcurrentEditDetected,
		IsFinal:                req.IsFinal,
		UnavailableReason:      stripNUL(req.UnavailableReason),
		TotalFiles:             int32(totalFiles),
		TotalAdditions:         int32(req.TotalAdditions),
		TotalDeletions:         int32(req.TotalDeletions),
		Truncated:              req.Truncated,
		SnapshotSeq:            int32(req.SnapshotSeq),
		CapturedAt:             pgtype.Timestamptz{Time: capturedAt, Valid: true},
		Repos:                  reposJSON,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save task code review")
		return
	}

	if err := qtx.DeleteTaskCodeReviewFilesByReviewID(ctx, saved.ID); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to replace task code review files")
		return
	}

	for i, f := range req.Files {
		filePath := stripNUL(strings.TrimSpace(f.Path))
		if filePath == "" {
			continue
		}
		_, err := qtx.CreateTaskCodeReviewFile(ctx, db.CreateTaskCodeReviewFileParams{
			ID:          pgtype.UUID{Bytes: uuid.New(), Valid: true},
			ReviewID:    saved.ID,
			WorkspaceID: wsUUID,
			TaskID:      task.ID,
			RepoPath:    stripNUL(strings.TrimSpace(f.RepoPath)),
			GitBranch:   stripNUL(strings.TrimSpace(f.GitBranch)),
			Path:        filePath,
			OldPath:     stripNUL(strings.TrimSpace(f.OldPath)),
			Status:      protocol.NormalizeCodeReviewFileStatus(f.Status),
			Additions:   int32(f.Additions),
			Deletions:   int32(f.Deletions),
			IsBinary:    f.IsBinary,
			Truncated:   f.Truncated,
			Patch:       stripNUL(f.Patch),
			SortOrder:   int32(i),
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to save task code review file")
			return
		}
	}

	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to commit task code review")
		return
	}

	if saved.IsFinal && saved.TotalFiles > 0 && saved.UnavailableReason == "" && saved.ReviewStatus == "pending" {
		h.deliverCodeReviewInbox(ctx, wsUUID, task, saved)
	}

	issueID := uuidToString(task.IssueID)
	h.publishTask(protocol.EventTaskCodeReviewUpdated, wsID, "system", "", taskID, map[string]any{
		"task_id":         taskID,
		"issue_id":        issueID,
		"is_final":        saved.IsFinal,
		"snapshot_seq":    saved.SnapshotSeq,
		"total_files":     saved.TotalFiles,
		"total_additions": saved.TotalAdditions,
		"total_deletions": saved.TotalDeletions,
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"status":       "ok",
		"is_final":     saved.IsFinal,
		"snapshot_seq": saved.SnapshotSeq,
	})
}

// GetTaskCodeReview returns execution code review metadata and changed file
// summaries (without patch bodies) for a task in the caller's workspace.
func (h *Handler) GetTaskCodeReview(w http.ResponseWriter, r *http.Request) {
	taskID := chi.URLParam(r, "taskId")
	task, wsID, ok := h.requireTaskReadAccess(w, r, taskID)
	if !ok {
		return
	}

	wsUUID, ok := parseUUIDOrBadRequest(w, wsID, "workspace_id")
	if !ok {
		return
	}

	review, err := h.Queries.GetTaskCodeReviewByTaskAndWorkspace(r.Context(), db.GetTaskCodeReviewByTaskAndWorkspaceParams{
		TaskID:      task.ID,
		WorkspaceID: wsUUID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeJSON(w, http.StatusOK, protocol.TaskCodeReviewSummaryResponse{
				Available:    false,
				TaskID:       uuidToString(task.ID),
				IssueID:      uuidToString(task.IssueID),
				ReviewStatus: protocol.CodeReviewStatusPending,
				Repos:        []protocol.TaskCodeReviewRepoSummary{},
				Files:        []protocol.TaskCodeReviewFileSummary{},
				Comments:     []protocol.TaskCodeReviewCommentResponse{},
				Submissions:  []protocol.TaskCodeReviewSubmissionResponse{},
			})
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load task code review")
		return
	}

	rows, err := h.Queries.ListTaskCodeReviewFileSummaries(r.Context(), review.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list task code review files")
		return
	}

	commentRows, err := h.Queries.ListTaskCodeReviewCommentsByTask(r.Context(), db.ListTaskCodeReviewCommentsByTaskParams{
		WorkspaceID: wsUUID,
		TaskID:      task.ID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list task code review comments")
		return
	}

	submissionRows, err := h.Queries.ListTaskCodeReviewSubmissionsByTask(r.Context(), db.ListTaskCodeReviewSubmissionsByTaskParams{
		WorkspaceID: wsUUID,
		TaskID:      task.ID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list task code review submissions")
		return
	}

	files := make([]protocol.TaskCodeReviewFileSummary, 0, len(rows))
	for _, row := range rows {
		files = append(files, protocol.TaskCodeReviewFileSummary{
			ID:        uuidToString(row.ID),
			RepoPath:  row.RepoPath,
			GitBranch: row.GitBranch,
			Path:      row.Path,
			OldPath:   row.OldPath,
			Status:    row.Status,
			Additions: int(row.Additions),
			Deletions: int(row.Deletions),
			IsBinary:  row.IsBinary,
			Truncated: row.Truncated,
		})
	}

	comments := make([]protocol.TaskCodeReviewCommentResponse, 0, len(commentRows))
	openCommentCount := 0
	for _, row := range commentRows {
		if row.Status == protocol.CodeReviewCommentStatusOpen {
			openCommentCount++
		}
		comments = append(comments, taskCodeReviewCommentRowToResponse(row))
	}

	submissions := make([]protocol.TaskCodeReviewSubmissionResponse, 0, len(submissionRows))
	reviewedByName := ""
	reviewedByID := uuidToString(review.ReviewedBy)
	for _, row := range submissionRows {
		item := taskCodeReviewSubmissionRowToResponse(row)
		if reviewedByName == "" && reviewedByID != "" && item.ReviewerID == reviewedByID {
			reviewedByName = item.ReviewerName
		}
		submissions = append(submissions, item)
	}
	if reviewedByName == "" && review.ReviewedBy.Valid {
		if u, err := h.Queries.GetUser(r.Context(), review.ReviewedBy); err == nil {
			reviewedByName = u.Name
		}
	}

	repos := []protocol.TaskCodeReviewRepoSummary{}
	if len(review.Repos) > 0 {
		_ = json.Unmarshal(review.Repos, &repos)
	}

	capturedAt := ""
	if review.CapturedAt.Valid {
		capturedAt = review.CapturedAt.Time.UTC().Format(time.RFC3339Nano)
	}
	reviewedAt := ""
	if review.ReviewedAt.Valid {
		reviewedAt = review.ReviewedAt.Time.UTC().Format(time.RFC3339Nano)
	}
	reviewStatus := review.ReviewStatus
	if reviewStatus == "" {
		reviewStatus = protocol.CodeReviewStatusPending
	}

	writeJSON(w, http.StatusOK, protocol.TaskCodeReviewSummaryResponse{
		Available:              review.UnavailableReason == "",
		TaskID:                 uuidToString(review.TaskID),
		IssueID:                uuidToString(review.IssueID),
		ExecutionMode:          review.ExecutionMode,
		GitBranch:              review.GitBranch,
		RelativeWorkDir:        review.RelativeWorkDir,
		BaseTreeOID:            review.BaseTreeOid,
		CurrentTreeOID:         review.CurrentTreeOid,
		AttributionMode:        review.AttributionMode,
		ConcurrentEditDetected: review.ConcurrentEditDetected,
		IsFinal:                review.IsFinal,
		UnavailableReason:      review.UnavailableReason,
		TotalFiles:             int(review.TotalFiles),
		TotalAdditions:         int(review.TotalAdditions),
		TotalDeletions:         int(review.TotalDeletions),
		Truncated:              review.Truncated,
		SnapshotSeq:            int(review.SnapshotSeq),
		CapturedAt:             capturedAt,
		ReviewStatus:           reviewStatus,
		ReviewedBy:             reviewedByID,
		ReviewedByName:         reviewedByName,
		ReviewedAt:             reviewedAt,
		ReviewSummary:          review.ReviewSummary,
		ReviewIssueCommentID:   uuidToString(review.ReviewIssueCommentID),
		OpenCommentCount:       openCommentCount,
		TotalCommentCount:      len(comments),
		Repos:                  repos,
		Files:                  files,
		Comments:               comments,
		Submissions:            submissions,
	})
}

// GetTaskCodeReviewFileDiff returns the unified diff patch for a single file in
// a task's code review snapshot, verifying workspace and task ownership.
func (h *Handler) GetTaskCodeReviewFileDiff(w http.ResponseWriter, r *http.Request) {
	taskID := chi.URLParam(r, "taskId")
	task, wsID, ok := h.requireTaskReadAccess(w, r, taskID)
	if !ok {
		return
	}

	fileUUID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "fileId"), "fileId")
	if !ok {
		return
	}
	wsUUID, ok := parseUUIDOrBadRequest(w, wsID, "workspace_id")
	if !ok {
		return
	}

	file, err := h.Queries.GetTaskCodeReviewFileByID(r.Context(), db.GetTaskCodeReviewFileByIDParams{
		ID:          fileUUID,
		TaskID:      task.ID,
		WorkspaceID: wsUUID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "code review file not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load code review file")
		return
	}

	writeJSON(w, http.StatusOK, protocol.TaskCodeReviewFileDiffResponse{
		ID:        uuidToString(file.ID),
		RepoPath:  file.RepoPath,
		GitBranch: file.GitBranch,
		Path:      file.Path,
		OldPath:   file.OldPath,
		Status:    file.Status,
		Additions: int(file.Additions),
		Deletions: int(file.Deletions),
		IsBinary:  file.IsBinary,
		Truncated: file.Truncated,
		Patch:     file.Patch,
	})
}
