package handler

import (
	"context"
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
	maxCodeReviewReportBodyBytes = 12 * 1024 * 1024 // 12 MB safety cap for multi-scope daemon report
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
	if len(req.InterdiffFiles) > maxCodeReviewFilesPerReport {
		req.InterdiffFiles = req.InterdiffFiles[:maxCodeReviewFilesPerReport]
		req.InterdiffTruncated = true
	}
	if len(req.CumulativeFiles) > maxCodeReviewFilesPerReport {
		req.CumulativeFiles = req.CumulativeFiles[:maxCodeReviewFilesPerReport]
		req.CumulativeTruncated = true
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
			RemoteURL:              stripNUL(strings.TrimSpace(repo.RemoteURL)),
			BaseBranch:             stripNUL(strings.TrimSpace(repo.BaseBranch)),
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

	var prevReviewedTaskUUID pgtype.UUID
	if trimmedPrev := strings.TrimSpace(req.PreviousReviewedTaskID); trimmedPrev != "" {
		if parsed, parseErr := uuid.Parse(trimmedPrev); parseErr == nil {
			prevReviewedTaskUUID = pgtype.UUID{Bytes: parsed, Valid: true}
		}
	}

	interdiffTotalFiles := req.InterdiffTotalFiles
	if interdiffTotalFiles < len(req.InterdiffFiles) {
		interdiffTotalFiles = len(req.InterdiffFiles)
	}
	cumulativeTotalFiles := req.CumulativeTotalFiles
	if cumulativeTotalFiles < len(req.CumulativeFiles) {
		cumulativeTotalFiles = len(req.CumulativeFiles)
	}

	saved, err := qtx.UpsertTaskCodeReview(ctx, db.UpsertTaskCodeReviewParams{
		ID:                       reviewID,
		WorkspaceID:              wsUUID,
		TaskID:                   task.ID,
		IssueID:                  task.IssueID,
		ExecutionMode:            req.ExecutionMode,
		GitBranch:                stripNUL(req.GitBranch),
		RelativeWorkDir:          stripNUL(req.RelativeWorkDir),
		BaseTreeOid:              stripNUL(req.BaseTreeOID),
		CurrentTreeOid:           stripNUL(req.CurrentTreeOID),
		AttributionMode:          req.AttributionMode,
		ConcurrentEditDetected:   req.ConcurrentEditDetected,
		IsFinal:                  req.IsFinal,
		UnavailableReason:        stripNUL(req.UnavailableReason),
		TotalFiles:               int32(totalFiles),
		TotalAdditions:           int32(req.TotalAdditions),
		TotalDeletions:           int32(req.TotalDeletions),
		Truncated:                req.Truncated,
		SnapshotSeq:              int32(req.SnapshotSeq),
		CapturedAt:               pgtype.Timestamptz{Time: capturedAt, Valid: true},
		Repos:                    reposJSON,
		PreviousReviewedTaskID:   prevReviewedTaskUUID,
		PreviousReviewedTreeOid:  stripNUL(strings.TrimSpace(req.PreviousReviewedTreeOID)),
		BranchBaseTreeOid:        stripNUL(strings.TrimSpace(req.BranchBaseTreeOID)),
		InterdiffAvailable:       req.InterdiffAvailable,
		InterdiffTotalFiles:      int32(interdiffTotalFiles),
		InterdiffTotalAdditions:  int32(req.InterdiffTotalAdditions),
		InterdiffTotalDeletions:  int32(req.InterdiffTotalDeletions),
		InterdiffTruncated:       req.InterdiffTruncated,
		CumulativeAvailable:      req.CumulativeAvailable,
		CumulativeTotalFiles:     int32(cumulativeTotalFiles),
		CumulativeTotalAdditions: int32(req.CumulativeTotalAdditions),
		CumulativeTotalDeletions: int32(req.CumulativeTotalDeletions),
		CumulativeTruncated:      req.CumulativeTruncated,
		RemoteUrl:                stripNUL(strings.TrimSpace(req.RemoteURL)),
		BaseBranch:               stripNUL(strings.TrimSpace(req.BaseBranch)),
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save task code review")
		return
	}

	if err := qtx.DeleteTaskCodeReviewFilesByReviewID(ctx, saved.ID); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to replace task code review files")
		return
	}

	if err := insertTaskCodeReviewFiles(ctx, qtx, saved.ID, wsUUID, task.ID, protocol.CodeReviewDiffScopeRound, req.Files); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save task code review file")
		return
	}
	if req.InterdiffAvailable && len(req.InterdiffFiles) > 0 {
		if err := insertTaskCodeReviewFiles(ctx, qtx, saved.ID, wsUUID, task.ID, protocol.CodeReviewDiffScopeInterdiff, req.InterdiffFiles); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to save task code review interdiff file")
			return
		}
	}
	if req.CumulativeAvailable && len(req.CumulativeFiles) > 0 {
		if err := insertTaskCodeReviewFiles(ctx, qtx, saved.ID, wsUUID, task.ID, protocol.CodeReviewDiffScopeCumulative, req.CumulativeFiles); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to save task code review cumulative file")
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
		"workspace_id":    wsID,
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
// Accepts optional ?scope=round|interdiff|cumulative (defaults to round).
func (h *Handler) GetTaskCodeReview(w http.ResponseWriter, r *http.Request) {
	taskID := chi.URLParam(r, "taskId")
	task, wsID, ok := h.requireTaskReadAccess(w, r, taskID)
	if !ok {
		return
	}

	requestedScope := strings.TrimSpace(r.URL.Query().Get("scope"))
	if requestedScope == "" {
		requestedScope = protocol.CodeReviewDiffScopeRound
	}
	if !protocol.ValidCodeReviewDiffScope(requestedScope) {
		writeError(w, http.StatusBadRequest, "invalid scope; expected round, interdiff, or cumulative")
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
				Available:           false,
				TaskID:              uuidToString(task.ID),
				IssueID:             uuidToString(task.IssueID),
				DiffScope:           protocol.CodeReviewDiffScopeRound,
				InterdiffContinuity: protocol.CodeReviewInterdiffUnavailable,
				ReviewStatus:        protocol.CodeReviewStatusPending,
				Repos:               []protocol.TaskCodeReviewRepoSummary{},
				Files:               []protocol.TaskCodeReviewFileSummary{},
				Comments:            []protocol.TaskCodeReviewCommentResponse{},
				Submissions:         []protocol.TaskCodeReviewSubmissionResponse{},
			})
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load task code review")
		return
	}

	scopeMeta := h.resolveTaskCodeReviewScopeMeta(r.Context(), review)

	effectiveScope := protocol.CodeReviewDiffScopeRound
	queryFileScope := protocol.CodeReviewDiffScopeRound
	activeTotalFiles := int(review.TotalFiles)
	activeTotalAdditions := int(review.TotalAdditions)
	activeTotalDeletions := int(review.TotalDeletions)
	activeTruncated := review.Truncated

	switch requestedScope {
	case protocol.CodeReviewDiffScopeInterdiff:
		if scopeMeta.interdiffAvailable {
			effectiveScope = protocol.CodeReviewDiffScopeInterdiff
			activeTotalFiles = scopeMeta.interdiffTotalFiles
			activeTotalAdditions = scopeMeta.interdiffTotalAdditions
			activeTotalDeletions = scopeMeta.interdiffTotalDeletions
			activeTruncated = scopeMeta.interdiffTruncated
			if !scopeMeta.interdiffUsesRoundFiles {
				queryFileScope = protocol.CodeReviewDiffScopeInterdiff
			}
		}
	case protocol.CodeReviewDiffScopeCumulative:
		if scopeMeta.cumulativeAvailable {
			effectiveScope = protocol.CodeReviewDiffScopeCumulative
			activeTotalFiles = scopeMeta.cumulativeTotalFiles
			activeTotalAdditions = scopeMeta.cumulativeTotalAdditions
			activeTotalDeletions = scopeMeta.cumulativeTotalDeletions
			activeTruncated = scopeMeta.cumulativeTruncated
			if !scopeMeta.cumulativeUsesRoundFiles {
				queryFileScope = protocol.CodeReviewDiffScopeCumulative
			}
		}
	}

	rows, err := h.Queries.ListTaskCodeReviewFileSummariesByScope(r.Context(), db.ListTaskCodeReviewFileSummariesByScopeParams{
		ReviewID:  review.ID,
		DiffScope: queryFileScope,
	})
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
		Available:                review.UnavailableReason == "",
		TaskID:                   uuidToString(review.TaskID),
		IssueID:                  uuidToString(review.IssueID),
		ExecutionMode:            review.ExecutionMode,
		GitBranch:                review.GitBranch,
		RemoteURL:                review.RemoteUrl,
		BaseBranch:               review.BaseBranch,
		RelativeWorkDir:          review.RelativeWorkDir,
		BaseTreeOID:              review.BaseTreeOid,
		CurrentTreeOID:           review.CurrentTreeOid,
		AttributionMode:          review.AttributionMode,
		ConcurrentEditDetected:   review.ConcurrentEditDetected,
		IsFinal:                  review.IsFinal,
		UnavailableReason:        review.UnavailableReason,
		TotalFiles:               activeTotalFiles,
		TotalAdditions:           activeTotalAdditions,
		TotalDeletions:           activeTotalDeletions,
		Truncated:                activeTruncated,
		DiffScope:                effectiveScope,
		RoundTotalFiles:          int(review.TotalFiles),
		RoundTotalAdditions:      int(review.TotalAdditions),
		RoundTotalDeletions:      int(review.TotalDeletions),
		PreviousReviewedTaskID:   scopeMeta.previousReviewedTaskID,
		PreviousReviewedTreeOID:  scopeMeta.previousReviewedTreeOID,
		BranchBaseTreeOID:        review.BranchBaseTreeOid,
		InterdiffContinuity:      scopeMeta.interdiffContinuity,
		InterdiffAvailable:       scopeMeta.interdiffAvailable,
		InterdiffTotalFiles:      scopeMeta.interdiffTotalFiles,
		InterdiffTotalAdditions:  scopeMeta.interdiffTotalAdditions,
		InterdiffTotalDeletions:  scopeMeta.interdiffTotalDeletions,
		InterdiffTruncated:       scopeMeta.interdiffTruncated,
		CumulativeAvailable:      scopeMeta.cumulativeAvailable,
		CumulativeTotalFiles:     scopeMeta.cumulativeTotalFiles,
		CumulativeTotalAdditions: scopeMeta.cumulativeTotalAdditions,
		CumulativeTotalDeletions: scopeMeta.cumulativeTotalDeletions,
		CumulativeTruncated:      scopeMeta.cumulativeTruncated,
		SnapshotSeq:              int(review.SnapshotSeq),
		CapturedAt:               capturedAt,
		ReviewStatus:             reviewStatus,
		ReviewedBy:               reviewedByID,
		ReviewedByName:           reviewedByName,
		ReviewedAt:               reviewedAt,
		ReviewSummary:            review.ReviewSummary,
		ReviewIssueCommentID:     uuidToString(review.ReviewIssueCommentID),
		OpenCommentCount:         openCommentCount,
		TotalCommentCount:        len(comments),
		Repos:                    repos,
		Files:                    files,
		Comments:                 comments,
		Submissions:              submissions,
	})
}

// ListIssueCodeReviewRounds returns all chronological code review snapshots for
// an issue, along with interdiff/cumulative availability, review-trigger
// lineage, and currently open inline comments across rounds.
func (h *Handler) ListIssueCodeReviewRounds(w http.ResponseWriter, r *http.Request) {
	issue, ok := h.loadIssueForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}

	ctx := r.Context()
	roundRows, err := h.Queries.ListTaskCodeReviewsByIssue(ctx, db.ListTaskCodeReviewsByIssueParams{
		WorkspaceID: issue.WorkspaceID,
		IssueID:     issue.ID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list code review rounds")
		return
	}

	submissionRows, err := h.Queries.ListTaskCodeReviewSubmissionsByIssue(ctx, db.ListTaskCodeReviewSubmissionsByIssueParams{
		WorkspaceID: issue.WorkspaceID,
		IssueID:     issue.ID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list code review submissions")
		return
	}

	openCommentRows, err := h.Queries.ListOpenTaskCodeReviewCommentsByIssue(ctx, db.ListOpenTaskCodeReviewCommentsByIssueParams{
		WorkspaceID: issue.WorkspaceID,
		IssueID:     issue.ID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list open code review comments")
		return
	}

	submissionsByTask := make(map[string][]protocol.TaskCodeReviewSubmissionResponse)
	commentToReviewTask := make(map[string]string)
	for _, row := range submissionRows {
		item := protocol.TaskCodeReviewSubmissionResponse{
			ID:                uuidToString(row.ID),
			ReviewID:          uuidToString(row.ReviewID),
			TaskID:            uuidToString(row.TaskID),
			IssueID:           uuidToString(row.IssueID),
			ReviewerID:        uuidToString(row.ReviewerID),
			ReviewerName:      row.ReviewerName,
			ReviewerAvatarURL: row.ReviewerAvatarUrl,
			Verdict:           row.Verdict,
			Summary:           row.Summary,
			CommentCount:      int(row.CommentCount),
			IssueCommentID:    uuidToString(row.IssueCommentID),
			DispatchRequested: row.DispatchRequested,
			CreatedAt:         formatReviewTimestamp(row.CreatedAt),
		}
		submissionsByTask[item.TaskID] = append(submissionsByTask[item.TaskID], item)
		if item.IssueCommentID != "" {
			commentToReviewTask[item.IssueCommentID] = item.TaskID
		}
	}

	rounds := make([]protocol.TaskCodeReviewRoundSummary, 0, len(roundRows))
	var latestReviewed *db.ListTaskCodeReviewsByIssueRow

	for idx := range roundRows {
		row := &roundRows[idx]
		taskIDStr := uuidToString(row.TaskID)
		reviewStatus := row.ReviewStatus
		if reviewStatus == "" {
			reviewStatus = protocol.CodeReviewStatusPending
		}

		meta := computeRoundScopeMeta(row, latestReviewed)
		triggeredByTaskID := resolveTriggeredByReviewTaskID(row, commentToReviewTask)

		subs := submissionsByTask[taskIDStr]
		if subs == nil {
			subs = []protocol.TaskCodeReviewSubmissionResponse{}
		}

		rounds = append(rounds, protocol.TaskCodeReviewRoundSummary{
			RoundNumber:              idx + 1,
			TaskID:                   taskIDStr,
			TaskStatus:               row.TaskStatus,
			Available:                row.UnavailableReason == "",
			ExecutionMode:            row.ExecutionMode,
			GitBranch:                row.GitBranch,
			IsFinal:                  row.IsFinal,
			ReviewStatus:             reviewStatus,
			ReviewedAt:               formatReviewTimestamp(row.ReviewedAt),
			CapturedAt:               formatReviewTimestamp(row.CapturedAt),
			BaseTreeOID:              row.BaseTreeOid,
			CurrentTreeOID:           row.CurrentTreeOid,
			TotalFiles:               int(row.TotalFiles),
			TotalAdditions:           int(row.TotalAdditions),
			TotalDeletions:           int(row.TotalDeletions),
			InterdiffAvailable:       meta.interdiffAvailable,
			InterdiffContinuity:      meta.interdiffContinuity,
			InterdiffTotalFiles:      meta.interdiffTotalFiles,
			InterdiffTotalAdditions:  meta.interdiffTotalAdditions,
			InterdiffTotalDeletions:  meta.interdiffTotalDeletions,
			CumulativeAvailable:      meta.cumulativeAvailable,
			CumulativeTotalFiles:     meta.cumulativeTotalFiles,
			CumulativeTotalAdditions: meta.cumulativeTotalAdditions,
			CumulativeTotalDeletions: meta.cumulativeTotalDeletions,
			PreviousReviewedTaskID:   meta.previousReviewedTaskID,
			TriggeredByReviewTaskID:  triggeredByTaskID,
			OpenCommentCount:         int(row.OpenCommentCount),
			TotalCommentCount:        int(row.TotalCommentCount),
			Submissions:              subs,
		})

		if row.UnavailableReason == "" && row.CurrentTreeOid != "" &&
			(reviewStatus == protocol.CodeReviewStatusApproved || reviewStatus == protocol.CodeReviewStatusChangesRequested || row.ReviewedAt.Valid) {
			latestReviewed = row
		}
	}

	openComments := make([]protocol.TaskCodeReviewCommentResponse, 0, len(openCommentRows))
	for _, row := range openCommentRows {
		openComments = append(openComments, protocol.TaskCodeReviewCommentResponse{
			ID:                       uuidToString(row.ID),
			ReviewID:                 uuidToString(row.ReviewID),
			TaskID:                   uuidToString(row.TaskID),
			IssueID:                  uuidToString(row.IssueID),
			RepoPath:                 row.RepoPath,
			FilePath:                 row.FilePath,
			Side:                     row.Side,
			LineNumber:               int(row.LineNumber),
			HunkHeader:               row.HunkHeader,
			CodeExcerpt:              row.CodeExcerpt,
			AuthorID:                 uuidToString(row.AuthorID),
			AuthorName:               row.AuthorName,
			AuthorAvatarURL:          row.AuthorAvatarUrl,
			Content:                  row.Content,
			Status:                   row.Status,
			ResolvedBy:               uuidToString(row.ResolvedBy),
			ResolvedAt:               formatReviewTimestamp(row.ResolvedAt),
			DispatchedAt:             formatReviewTimestamp(row.DispatchedAt),
			DispatchedIssueCommentID: uuidToString(row.DispatchedIssueCommentID),
			CreatedAt:                formatReviewTimestamp(row.CreatedAt),
			UpdatedAt:                formatReviewTimestamp(row.UpdatedAt),
		})
	}

	writeJSON(w, http.StatusOK, protocol.TaskCodeReviewRoundsResponse{
		IssueID:      uuidToString(issue.ID),
		Rounds:       rounds,
		OpenComments: openComments,
	})
}

type resolvedCodeReviewScopeMeta struct {
	previousReviewedTaskID   string
	previousReviewedTreeOID  string
	interdiffAvailable       bool
	interdiffContinuity      string
	interdiffTotalFiles      int
	interdiffTotalAdditions  int
	interdiffTotalDeletions  int
	interdiffTruncated       bool
	interdiffUsesRoundFiles  bool
	cumulativeAvailable      bool
	cumulativeTotalFiles     int
	cumulativeTotalAdditions int
	cumulativeTotalDeletions int
	cumulativeTruncated      bool
	cumulativeUsesRoundFiles bool
}

func (h *Handler) resolveTaskCodeReviewScopeMeta(ctx context.Context, review db.TaskCodeReview) resolvedCodeReviewScopeMeta {
	meta := resolvedCodeReviewScopeMeta{
		previousReviewedTaskID:   uuidToString(review.PreviousReviewedTaskID),
		previousReviewedTreeOID:  review.PreviousReviewedTreeOid,
		interdiffAvailable:       review.InterdiffAvailable,
		interdiffContinuity:      protocol.CodeReviewInterdiffUnavailable,
		interdiffTotalFiles:      int(review.InterdiffTotalFiles),
		interdiffTotalAdditions:  int(review.InterdiffTotalAdditions),
		interdiffTotalDeletions:  int(review.InterdiffTotalDeletions),
		interdiffTruncated:       review.InterdiffTruncated,
		cumulativeAvailable:      review.CumulativeAvailable,
		cumulativeTotalFiles:     int(review.CumulativeTotalFiles),
		cumulativeTotalAdditions: int(review.CumulativeTotalAdditions),
		cumulativeTotalDeletions: int(review.CumulativeTotalDeletions),
		cumulativeTruncated:      review.CumulativeTruncated,
	}

	if review.CumulativeAvailable {
		meta.cumulativeUsesRoundFiles = review.BranchBaseTreeOid != "" && review.BranchBaseTreeOid == review.BaseTreeOid
	}

	if review.InterdiffAvailable {
		if review.PreviousReviewedTreeOid != "" && review.PreviousReviewedTreeOid == review.BaseTreeOid {
			meta.interdiffContinuity = protocol.CodeReviewInterdiffExactAdjacent
			meta.interdiffUsesRoundFiles = true
		} else {
			meta.interdiffContinuity = protocol.CodeReviewInterdiffExactMultiRound
		}
		return meta
	}

	if review.PreviousReviewedTaskID.Valid {
		if review.PreviousReviewedTreeOid != "" && review.BaseTreeOid != "" && review.PreviousReviewedTreeOid != review.BaseTreeOid {
			meta.interdiffContinuity = protocol.CodeReviewInterdiffNonContiguous
		}
		return meta
	}

	// Legacy fallback: snapshots captured before multi-round scope persistence can
	// still detect exact-adjacent interdiff dynamically when the prior reviewed
	// tree OID matches this round's base tree OID.
	if review.IssueID.Valid && review.CapturedAt.Valid {
		prev, err := h.Queries.GetLatestReviewedTaskCodeReviewBeforeForIssue(ctx, db.GetLatestReviewedTaskCodeReviewBeforeForIssueParams{
			WorkspaceID: review.WorkspaceID,
			IssueID:     review.IssueID,
			TaskID:      review.TaskID,
			CapturedAt:  review.CapturedAt,
		})
		if err == nil {
			meta.previousReviewedTaskID = uuidToString(prev.TaskID)
			meta.previousReviewedTreeOID = prev.CurrentTreeOid
			if prev.CurrentTreeOid != "" && review.BaseTreeOid != "" && prev.CurrentTreeOid == review.BaseTreeOid {
				meta.interdiffAvailable = true
				meta.interdiffContinuity = protocol.CodeReviewInterdiffExactAdjacent
				meta.interdiffUsesRoundFiles = true
				meta.interdiffTotalFiles = int(review.TotalFiles)
				meta.interdiffTotalAdditions = int(review.TotalAdditions)
				meta.interdiffTotalDeletions = int(review.TotalDeletions)
				meta.interdiffTruncated = review.Truncated
			} else {
				meta.interdiffContinuity = protocol.CodeReviewInterdiffNonContiguous
			}
		}
	}

	return meta
}

func computeRoundScopeMeta(
	row *db.ListTaskCodeReviewsByIssueRow,
	latestReviewed *db.ListTaskCodeReviewsByIssueRow,
) resolvedCodeReviewScopeMeta {
	meta := resolvedCodeReviewScopeMeta{
		previousReviewedTaskID:   uuidToString(row.PreviousReviewedTaskID),
		previousReviewedTreeOID:  row.PreviousReviewedTreeOid,
		interdiffAvailable:       row.InterdiffAvailable,
		interdiffContinuity:      protocol.CodeReviewInterdiffUnavailable,
		interdiffTotalFiles:      int(row.InterdiffTotalFiles),
		interdiffTotalAdditions:  int(row.InterdiffTotalAdditions),
		interdiffTotalDeletions:  int(row.InterdiffTotalDeletions),
		interdiffTruncated:       row.InterdiffTruncated,
		cumulativeAvailable:      row.CumulativeAvailable,
		cumulativeTotalFiles:     int(row.CumulativeTotalFiles),
		cumulativeTotalAdditions: int(row.CumulativeTotalAdditions),
		cumulativeTotalDeletions: int(row.CumulativeTotalDeletions),
		cumulativeTruncated:      row.CumulativeTruncated,
	}

	if row.InterdiffAvailable {
		if row.PreviousReviewedTreeOid != "" && row.PreviousReviewedTreeOid == row.BaseTreeOid {
			meta.interdiffContinuity = protocol.CodeReviewInterdiffExactAdjacent
		} else {
			meta.interdiffContinuity = protocol.CodeReviewInterdiffExactMultiRound
		}
		return meta
	}

	if row.PreviousReviewedTaskID.Valid {
		if row.PreviousReviewedTreeOid != "" && row.BaseTreeOid != "" && row.PreviousReviewedTreeOid != row.BaseTreeOid {
			meta.interdiffContinuity = protocol.CodeReviewInterdiffNonContiguous
		}
		return meta
	}

	if latestReviewed != nil && latestReviewed.TaskID != row.TaskID {
		meta.previousReviewedTaskID = uuidToString(latestReviewed.TaskID)
		meta.previousReviewedTreeOID = latestReviewed.CurrentTreeOid
		if latestReviewed.CurrentTreeOid != "" && row.BaseTreeOid != "" && latestReviewed.CurrentTreeOid == row.BaseTreeOid {
			meta.interdiffAvailable = true
			meta.interdiffContinuity = protocol.CodeReviewInterdiffExactAdjacent
			meta.interdiffTotalFiles = int(row.TotalFiles)
			meta.interdiffTotalAdditions = int(row.TotalAdditions)
			meta.interdiffTotalDeletions = int(row.TotalDeletions)
			meta.interdiffTruncated = row.Truncated
		} else {
			meta.interdiffContinuity = protocol.CodeReviewInterdiffNonContiguous
		}
	}

	return meta
}

func resolveTriggeredByReviewTaskID(row *db.ListTaskCodeReviewsByIssueRow, commentToReviewTask map[string]string) string {
	if row.TriggerCommentID.Valid {
		if taskID, ok := commentToReviewTask[uuidToString(row.TriggerCommentID)]; ok {
			return taskID
		}
	}
	for _, cid := range row.CoalescedCommentIds {
		if taskID, ok := commentToReviewTask[uuidToString(cid)]; ok {
			return taskID
		}
	}
	for _, cid := range row.DeliveredCommentIds {
		if taskID, ok := commentToReviewTask[uuidToString(cid)]; ok {
			return taskID
		}
	}
	return ""
}

func insertTaskCodeReviewFiles(
	ctx context.Context,
	qtx *db.Queries,
	reviewID pgtype.UUID,
	wsUUID pgtype.UUID,
	taskID pgtype.UUID,
	diffScope string,
	files []protocol.TaskCodeReviewFileReport,
) error {
	for i, f := range files {
		filePath := stripNUL(strings.TrimSpace(f.Path))
		if filePath == "" {
			continue
		}
		_, err := qtx.CreateTaskCodeReviewFile(ctx, db.CreateTaskCodeReviewFileParams{
			ID:          pgtype.UUID{Bytes: uuid.New(), Valid: true},
			ReviewID:    reviewID,
			WorkspaceID: wsUUID,
			TaskID:      taskID,
			DiffScope:   diffScope,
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
			return err
		}
	}
	return nil
}

// buildTaskCodeReviewContext resolves the latest reviewed tree and earliest
// branch base tree for an issue so a newly claimed follow-up task can compute
// exact interdiff and cumulative diffs locally against its Git object database.
func (h *Handler) buildTaskCodeReviewContext(
	ctx context.Context,
	workspaceID pgtype.UUID,
	issueID pgtype.UUID,
	currentTaskID pgtype.UUID,
) *protocol.TaskCodeReviewContext {
	var result protocol.TaskCodeReviewContext
	hasAny := false

	if prev, err := h.Queries.GetLatestReviewedTaskCodeReviewForIssue(ctx, db.GetLatestReviewedTaskCodeReviewForIssueParams{
		WorkspaceID: workspaceID,
		IssueID:     issueID,
		TaskID:      currentTaskID,
	}); err == nil && prev.CurrentTreeOid != "" {
		result.PreviousReviewedTaskID = uuidToString(prev.TaskID)
		result.PreviousReviewedTreeOID = prev.CurrentTreeOid
		result.PreviousReviewedRepoTrees = extractReviewRepoTrees(prev.Repos, prev.CurrentTreeOid, true)
		hasAny = true
	}

	if first, err := h.Queries.GetFirstTaskCodeReviewForIssue(ctx, db.GetFirstTaskCodeReviewForIssueParams{
		WorkspaceID: workspaceID,
		IssueID:     issueID,
		TaskID:      currentTaskID,
	}); err == nil && first.BaseTreeOid != "" {
		result.BranchBaseTreeOID = first.BaseTreeOid
		result.BranchBaseRepoTrees = extractReviewRepoTrees(first.Repos, first.BaseTreeOid, false)
		hasAny = true
	}

	if !hasAny {
		return nil
	}
	return &result
}

func extractReviewRepoTrees(reposJSON []byte, topOID string, useCurrent bool) map[string]string {
	out := make(map[string]string)
	if len(reposJSON) > 0 {
		var repos []protocol.TaskCodeReviewRepoSummary
		if err := json.Unmarshal(reposJSON, &repos); err == nil && len(repos) > 0 {
			for _, repo := range repos {
				oid := repo.BaseTreeOID
				if useCurrent {
					oid = repo.CurrentTreeOID
				}
				if trimmed := strings.TrimSpace(oid); trimmed != "" {
					out[strings.TrimSpace(repo.RepoPath)] = trimmed
				}
			}
			if len(out) > 0 {
				return out
			}
		}
	}
	if trimmed := strings.TrimSpace(topOID); trimmed != "" {
		out[""] = trimmed
	}
	return out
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
