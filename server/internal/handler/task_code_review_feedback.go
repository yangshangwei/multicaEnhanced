package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

const (
	maxCodeReviewCommentBytes  = 8000
	maxCodeReviewSummaryBytes  = 8000
	maxCodeReviewExcerptBytes  = 500
	maxCodeReviewHunkHeaderLen = 256
	maxCodeReviewPathLen       = 1024
)

// truncateUTF8 shortens s to at most maxBytes without splitting a multi-byte UTF-8 rune.
func truncateUTF8(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	cut := maxBytes
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut]
}

func formatReviewTimestamp(ts pgtype.Timestamptz) string {
	if !ts.Valid {
		return ""
	}
	return ts.Time.UTC().Format(time.RFC3339Nano)
}

func taskCodeReviewCommentRowToResponse(row db.ListTaskCodeReviewCommentsByTaskRow) protocol.TaskCodeReviewCommentResponse {
	return protocol.TaskCodeReviewCommentResponse{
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
	}
}

func taskCodeReviewCommentToResponse(c db.TaskCodeReviewComment, authorName, authorAvatar string) protocol.TaskCodeReviewCommentResponse {
	return protocol.TaskCodeReviewCommentResponse{
		ID:                       uuidToString(c.ID),
		ReviewID:                 uuidToString(c.ReviewID),
		TaskID:                   uuidToString(c.TaskID),
		IssueID:                  uuidToString(c.IssueID),
		RepoPath:                 c.RepoPath,
		FilePath:                 c.FilePath,
		Side:                     c.Side,
		LineNumber:               int(c.LineNumber),
		HunkHeader:               c.HunkHeader,
		CodeExcerpt:              c.CodeExcerpt,
		AuthorID:                 uuidToString(c.AuthorID),
		AuthorName:               authorName,
		AuthorAvatarURL:          authorAvatar,
		Content:                  c.Content,
		Status:                   c.Status,
		ResolvedBy:               uuidToString(c.ResolvedBy),
		ResolvedAt:               formatReviewTimestamp(c.ResolvedAt),
		DispatchedAt:             formatReviewTimestamp(c.DispatchedAt),
		DispatchedIssueCommentID: uuidToString(c.DispatchedIssueCommentID),
		CreatedAt:                formatReviewTimestamp(c.CreatedAt),
		UpdatedAt:                formatReviewTimestamp(c.UpdatedAt),
	}
}

func taskCodeReviewSubmissionRowToResponse(row db.ListTaskCodeReviewSubmissionsByTaskRow) protocol.TaskCodeReviewSubmissionResponse {
	return protocol.TaskCodeReviewSubmissionResponse{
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
}

func taskCodeReviewSubmissionToResponse(s db.TaskCodeReviewSubmission, reviewerName, reviewerAvatar string) protocol.TaskCodeReviewSubmissionResponse {
	return protocol.TaskCodeReviewSubmissionResponse{
		ID:                uuidToString(s.ID),
		ReviewID:          uuidToString(s.ReviewID),
		TaskID:            uuidToString(s.TaskID),
		IssueID:           uuidToString(s.IssueID),
		ReviewerID:        uuidToString(s.ReviewerID),
		ReviewerName:      reviewerName,
		ReviewerAvatarURL: reviewerAvatar,
		Verdict:           s.Verdict,
		Summary:           s.Summary,
		CommentCount:      int(s.CommentCount),
		IssueCommentID:    uuidToString(s.IssueCommentID),
		DispatchRequested: s.DispatchRequested,
		CreatedAt:         formatReviewTimestamp(s.CreatedAt),
	}
}

func (h *Handler) requireHumanTaskCodeReviewActor(
	w http.ResponseWriter,
	r *http.Request,
	taskID string,
) (db.AgentTaskQueue, db.Member, pgtype.UUID, string, bool) {
	if isMachineCredentialActor(r) || r.Header.Get("X-Agent-ID") != "" {
		writeError(w, http.StatusForbidden, "code review actions require a human user")
		return db.AgentTaskQueue{}, db.Member{}, pgtype.UUID{}, "", false
	}
	task, wsID, ok := h.requireTaskReadAccess(w, r, taskID)
	if !ok {
		return db.AgentTaskQueue{}, db.Member{}, pgtype.UUID{}, "", false
	}
	member, ok := h.workspaceMember(w, r, wsID)
	if !ok {
		return db.AgentTaskQueue{}, db.Member{}, pgtype.UUID{}, "", false
	}
	wsUUID, ok := parseUUIDOrBadRequest(w, wsID, "workspace_id")
	if !ok {
		return db.AgentTaskQueue{}, db.Member{}, pgtype.UUID{}, "", false
	}
	return task, member, wsUUID, wsID, true
}

func (h *Handler) lookupUserProfile(ctx context.Context, userID pgtype.UUID) (name, avatar string) {
	if !userID.Valid {
		return "", ""
	}
	u, err := h.Queries.GetUser(ctx, userID)
	if err != nil {
		return "", ""
	}
	return u.Name, u.AvatarUrl.String
}

func (h *Handler) publishCodeReviewUpdated(wsID, actorType, actorID string, review db.TaskCodeReview) {
	taskID := uuidToString(review.TaskID)
	h.publishTask(protocol.EventTaskCodeReviewUpdated, wsID, actorType, actorID, taskID, map[string]any{
		"workspace_id":    wsID,
		"task_id":         taskID,
		"issue_id":        uuidToString(review.IssueID),
		"is_final":        review.IsFinal,
		"snapshot_seq":    review.SnapshotSeq,
		"total_files":     review.TotalFiles,
		"total_additions": review.TotalAdditions,
		"total_deletions": review.TotalDeletions,
		"review_status":   review.ReviewStatus,
	})
}

type createTaskCodeReviewCommentRequest struct {
	RepoPath    string `json:"repo_path"`
	FilePath    string `json:"file_path"`
	Side        string `json:"side"`
	LineNumber  int    `json:"line_number"`
	HunkHeader  string `json:"hunk_header"`
	CodeExcerpt string `json:"code_excerpt"`
	Content     string `json:"content"`
}

// CreateTaskCodeReviewComment persists a durable line-anchored inline comment
// on an execution code review snapshot.
func (h *Handler) CreateTaskCodeReviewComment(w http.ResponseWriter, r *http.Request) {
	taskID := chi.URLParam(r, "taskId")
	task, member, wsUUID, wsID, ok := h.requireHumanTaskCodeReviewActor(w, r, taskID)
	if !ok {
		return
	}

	var req createTaskCodeReviewCommentRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	filePath := util.SanitizeTextForPostgres(strings.TrimSpace(req.FilePath))
	repoPath := util.SanitizeTextForPostgres(strings.TrimSpace(req.RepoPath))
	content := util.SanitizeTextForPostgres(strings.TrimSpace(req.Content))
	if filePath == "" || len(filePath) > maxCodeReviewPathLen || len(repoPath) > maxCodeReviewPathLen {
		writeError(w, http.StatusBadRequest, "file_path is required")
		return
	}
	if req.Side != protocol.CodeReviewCommentSideOld && req.Side != protocol.CodeReviewCommentSideNew {
		writeError(w, http.StatusBadRequest, "side must be old or new")
		return
	}
	if req.LineNumber <= 0 {
		writeError(w, http.StatusBadRequest, "line_number must be positive")
		return
	}
	if content == "" || len(content) > maxCodeReviewCommentBytes {
		writeError(w, http.StatusBadRequest, "content is required and must be within limit")
		return
	}
	hunkHeader := truncateUTF8(util.SanitizeTextForPostgres(strings.TrimSpace(req.HunkHeader)), maxCodeReviewHunkHeaderLen)
	codeExcerpt := truncateUTF8(util.SanitizeTextForPostgres(req.CodeExcerpt), maxCodeReviewExcerptBytes)

	review, err := h.Queries.GetTaskCodeReviewByTaskAndWorkspace(r.Context(), db.GetTaskCodeReviewByTaskAndWorkspaceParams{
		TaskID:      task.ID,
		WorkspaceID: wsUUID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "code review snapshot not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load code review snapshot")
		return
	}
	if review.UnavailableReason != "" {
		writeError(w, http.StatusUnprocessableEntity, "code review snapshot is unavailable")
		return
	}

	created, err := h.Queries.CreateTaskCodeReviewComment(r.Context(), db.CreateTaskCodeReviewCommentParams{
		ID:          pgtype.UUID{Bytes: uuid.New(), Valid: true},
		ReviewID:    review.ID,
		WorkspaceID: wsUUID,
		TaskID:      task.ID,
		IssueID:     review.IssueID,
		RepoPath:    repoPath,
		FilePath:    filePath,
		Side:        req.Side,
		LineNumber:  int32(req.LineNumber),
		HunkHeader:  hunkHeader,
		CodeExcerpt: codeExcerpt,
		AuthorID:    member.UserID,
		Content:     content,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save code review comment")
		return
	}

	name, avatar := h.lookupUserProfile(r.Context(), member.UserID)
	h.publishCodeReviewUpdated(wsID, "member", uuidToString(member.UserID), review)
	writeJSON(w, http.StatusCreated, taskCodeReviewCommentToResponse(created, name, avatar))
}

type updateTaskCodeReviewCommentRequest struct {
	Content *string `json:"content"`
	Status  *string `json:"status"`
}

// UpdateTaskCodeReviewComment edits a comment's content (author only) and/or
// toggles its open/resolved status (any workspace member with task access).
func (h *Handler) UpdateTaskCodeReviewComment(w http.ResponseWriter, r *http.Request) {
	taskID := chi.URLParam(r, "taskId")
	task, member, wsUUID, wsID, ok := h.requireHumanTaskCodeReviewActor(w, r, taskID)
	if !ok {
		return
	}
	commentUUID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "commentId"), "commentId")
	if !ok {
		return
	}

	var req updateTaskCodeReviewCommentRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.Content == nil && req.Status == nil {
		writeError(w, http.StatusBadRequest, "content or status is required")
		return
	}

	existing, err := h.Queries.GetTaskCodeReviewCommentByID(r.Context(), db.GetTaskCodeReviewCommentByIDParams{
		ID:          commentUUID,
		TaskID:      task.ID,
		WorkspaceID: wsUUID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "code review comment not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load code review comment")
		return
	}

	// Validate all requested fields before performing any write so an invalid
	// status cannot leave a partial content mutation committed.
	var sanitizedContent string
	if req.Content != nil {
		if existing.AuthorID != member.UserID {
			writeError(w, http.StatusForbidden, "only the comment author can edit content")
			return
		}
		sanitizedContent = util.SanitizeTextForPostgres(strings.TrimSpace(*req.Content))
		if sanitizedContent == "" || len(sanitizedContent) > maxCodeReviewCommentBytes {
			writeError(w, http.StatusBadRequest, "content is required and must be within limit")
			return
		}
	}

	var nextStatus string
	if req.Status != nil {
		nextStatus = strings.TrimSpace(*req.Status)
		if nextStatus != protocol.CodeReviewCommentStatusOpen && nextStatus != protocol.CodeReviewCommentStatusResolved {
			writeError(w, http.StatusBadRequest, "status must be open or resolved")
			return
		}
	}

	updated := existing
	if req.Content != nil {
		updated, err = h.Queries.UpdateTaskCodeReviewCommentContent(r.Context(), db.UpdateTaskCodeReviewCommentContentParams{
			ID:          commentUUID,
			TaskID:      task.ID,
			WorkspaceID: wsUUID,
			Content:     sanitizedContent,
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to update comment content")
			return
		}
	}

	if req.Status != nil {
		var resolvedBy pgtype.UUID
		var resolvedAt pgtype.Timestamptz
		if nextStatus == protocol.CodeReviewCommentStatusResolved {
			resolvedBy = member.UserID
			resolvedAt = pgtype.Timestamptz{Time: time.Now().UTC(), Valid: true}
		}
		updated, err = h.Queries.UpdateTaskCodeReviewCommentStatus(r.Context(), db.UpdateTaskCodeReviewCommentStatusParams{
			ID:          commentUUID,
			TaskID:      task.ID,
			WorkspaceID: wsUUID,
			Status:      nextStatus,
			ResolvedBy:  resolvedBy,
			ResolvedAt:  resolvedAt,
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to update comment status")
			return
		}
	}

	if review, err := h.Queries.GetTaskCodeReviewByTaskAndWorkspace(r.Context(), db.GetTaskCodeReviewByTaskAndWorkspaceParams{
		TaskID:      task.ID,
		WorkspaceID: wsUUID,
	}); err == nil {
		h.publishCodeReviewUpdated(wsID, "member", uuidToString(member.UserID), review)
	}

	name, avatar := h.lookupUserProfile(r.Context(), updated.AuthorID)
	writeJSON(w, http.StatusOK, taskCodeReviewCommentToResponse(updated, name, avatar))
}

// DeleteTaskCodeReviewComment removes an inline review comment. Only the author
// or a workspace owner/admin may delete it.
func (h *Handler) DeleteTaskCodeReviewComment(w http.ResponseWriter, r *http.Request) {
	taskID := chi.URLParam(r, "taskId")
	task, member, wsUUID, wsID, ok := h.requireHumanTaskCodeReviewActor(w, r, taskID)
	if !ok {
		return
	}
	commentUUID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "commentId"), "commentId")
	if !ok {
		return
	}

	existing, err := h.Queries.GetTaskCodeReviewCommentByID(r.Context(), db.GetTaskCodeReviewCommentByIDParams{
		ID:          commentUUID,
		TaskID:      task.ID,
		WorkspaceID: wsUUID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "code review comment not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load code review comment")
		return
	}

	if existing.AuthorID != member.UserID && !roleAllowed(member.Role, "owner", "admin") {
		writeError(w, http.StatusForbidden, "only the comment author or workspace admin can delete this comment")
		return
	}

	rowsAffected, err := h.Queries.DeleteTaskCodeReviewComment(r.Context(), db.DeleteTaskCodeReviewCommentParams{
		ID:          commentUUID,
		TaskID:      task.ID,
		WorkspaceID: wsUUID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete code review comment")
		return
	}
	if rowsAffected == 0 {
		writeError(w, http.StatusNotFound, "code review comment not found")
		return
	}

	if review, err := h.Queries.GetTaskCodeReviewByTaskAndWorkspace(r.Context(), db.GetTaskCodeReviewByTaskAndWorkspaceParams{
		TaskID:      task.ID,
		WorkspaceID: wsUUID,
	}); err == nil {
		h.publishCodeReviewUpdated(wsID, "member", uuidToString(member.UserID), review)
	}
	w.WriteHeader(http.StatusNoContent)
}

type submitTaskCodeReviewRequest struct {
	Verdict         string   `json:"verdict"`
	Summary         string   `json:"summary"`
	DispatchToAgent *bool    `json:"dispatch_to_agent"`
	CommentIDs      []string `json:"comment_ids"`
}

type submitTaskCodeReviewResponse struct {
	Submission           protocol.TaskCodeReviewSubmissionResponse `json:"submission"`
	ReviewStatus         string                                    `json:"review_status"`
	IssueCommentID       string                                    `json:"issue_comment_id,omitempty"`
	DispatchedCommentIDs []string                                  `json:"dispatched_comment_ids"`
	TriggerOutcomes      []CommentTriggerOutcome                   `json:"trigger_outcomes,omitempty"`
}

// SubmitTaskCodeReview records a review verdict (approved / changes_requested),
// updates the task_code_review summary state, and optionally posts a structured
// Markdown feedback comment onto the parent Issue mentioning the executing Agent
// so the standard comment-dispatch pipeline schedules a revision run.
func (h *Handler) SubmitTaskCodeReview(w http.ResponseWriter, r *http.Request) {
	taskID := chi.URLParam(r, "taskId")
	task, member, wsUUID, wsID, ok := h.requireHumanTaskCodeReviewActor(w, r, taskID)
	if !ok {
		return
	}

	var req submitTaskCodeReviewRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	verdict := strings.TrimSpace(req.Verdict)
	if verdict != protocol.CodeReviewStatusApproved && verdict != protocol.CodeReviewStatusChangesRequested {
		writeError(w, http.StatusBadRequest, "verdict must be approved or changes_requested")
		return
	}
	summary := util.SanitizeTextForPostgres(strings.TrimSpace(req.Summary))
	if len(summary) > maxCodeReviewSummaryBytes {
		writeError(w, http.StatusBadRequest, "summary exceeds maximum length")
		return
	}

	dispatchToAgent := verdict == protocol.CodeReviewStatusChangesRequested
	if req.DispatchToAgent != nil {
		dispatchToAgent = *req.DispatchToAgent
	}

	ctx := r.Context()
	review, err := h.Queries.GetTaskCodeReviewByTaskAndWorkspace(ctx, db.GetTaskCodeReviewByTaskAndWorkspaceParams{
		TaskID:      task.ID,
		WorkspaceID: wsUUID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "code review snapshot not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to load code review snapshot")
		return
	}
	if review.UnavailableReason != "" {
		writeError(w, http.StatusUnprocessableEntity, "code review snapshot is unavailable")
		return
	}

	now := time.Now().UTC()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to begin transaction")
		return
	}
	defer tx.Rollback(ctx)

	qtx := h.Queries.WithTx(tx)
	lockedReview, err := qtx.GetTaskCodeReviewForUpdate(ctx, task.ID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "code review snapshot not found")
		} else {
			writeError(w, http.StatusInternalServerError, "failed to lock code review")
		}
		return
	}
	if lockedReview.WorkspaceID != wsUUID {
		writeError(w, http.StatusNotFound, "code review snapshot not found")
		return
	}

	// Only changes_requested submissions bundle and dispatch inline comments;
	// approval submissions never consume open inline comments. Selection runs
	// under the row lock so concurrent submits cannot double-dispatch comments.
	var selectedComments []db.ListTaskCodeReviewCommentsByTaskRow
	if verdict == protocol.CodeReviewStatusChangesRequested {
		allComments, err := qtx.ListTaskCodeReviewCommentsByTask(ctx, db.ListTaskCodeReviewCommentsByTaskParams{
			WorkspaceID: wsUUID,
			TaskID:      task.ID,
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to load code review comments")
			return
		}
		selectedComments, err = selectReviewCommentsForSubmit(allComments, req.CommentIDs)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}

	if verdict == protocol.CodeReviewStatusChangesRequested && summary == "" && len(selectedComments) == 0 {
		writeError(w, http.StatusBadRequest, "requesting changes requires a summary or at least one open inline comment")
		return
	}

	updatedReview, err := qtx.UpdateTaskCodeReviewVerdict(ctx, db.UpdateTaskCodeReviewVerdictParams{
		TaskID:        task.ID,
		WorkspaceID:   wsUUID,
		ReviewStatus:  verdict,
		ReviewedBy:    member.UserID,
		ReviewedAt:    pgtype.Timestamptz{Time: now, Valid: true},
		ReviewSummary: summary,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update code review verdict")
		return
	}

	submissionID := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	submission, err := qtx.CreateTaskCodeReviewSubmission(ctx, db.CreateTaskCodeReviewSubmissionParams{
		ID:                submissionID,
		ReviewID:          lockedReview.ID,
		WorkspaceID:       wsUUID,
		TaskID:            task.ID,
		IssueID:           lockedReview.IssueID,
		ReviewerID:        member.UserID,
		Verdict:           verdict,
		Summary:           summary,
		CommentCount:      int32(len(selectedComments)),
		IssueCommentID:    pgtype.UUID{},
		DispatchRequested: dispatchToAgent,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to record code review submission")
		return
	}

	var (
		issueCommentID       string
		postedIssue          db.Issue
		postedComment        db.CreateCommentRow
		hasPostedComment     bool
		triggerOutcomes      []CommentTriggerOutcome
		dispatchedCommentIDs = make([]string, 0, len(selectedComments))
		callerID             = uuidToString(member.UserID)
	)

	if dispatchToAgent && task.IssueID.Valid {
		issue, err := qtx.GetIssue(ctx, task.IssueID)
		if err == nil && issue.WorkspaceID == wsUUID {
			agentName := ""
			agentIDStr := uuidToString(task.AgentID)
			if task.AgentID.Valid {
				if ag, err := qtx.GetAgent(ctx, task.AgentID); err == nil && ag.WorkspaceID == wsUUID {
					agentName = ag.Name
				}
			}

			markdown := formatCodeReviewFeedbackMarkdown(verdict, agentIDStr, agentName, summary, selectedComments)
			createdComment, err := qtx.CreateComment(ctx, db.CreateCommentParams{
				ID:          dbid.NewV7(),
				IssueID:     issue.ID,
				WorkspaceID: issue.WorkspaceID,
				AuthorType:  "member",
				AuthorID:    member.UserID,
				Content:     markdown,
				Type:        "comment",
			})
			if err != nil {
				writeError(w, http.StatusInternalServerError, "failed to post code review comment")
				return
			}
			comment := createdComment.Comment()
			issueCommentID = uuidToString(comment.ID)
			postedIssue = issue
			postedComment = createdComment
			hasPostedComment = true

			if err := qtx.SetTaskCodeReviewIssueCommentID(ctx, db.SetTaskCodeReviewIssueCommentIDParams{
				TaskID:               task.ID,
				WorkspaceID:          wsUUID,
				ReviewIssueCommentID: comment.ID,
			}); err != nil {
				writeError(w, http.StatusInternalServerError, "failed to link review issue comment")
				return
			}
			if err := qtx.SetTaskCodeReviewSubmissionIssueCommentID(ctx, db.SetTaskCodeReviewSubmissionIssueCommentIDParams{
				ID:             submission.ID,
				WorkspaceID:    wsUUID,
				IssueCommentID: comment.ID,
			}); err != nil {
				writeError(w, http.StatusInternalServerError, "failed to link submission issue comment")
				return
			}
			submission.IssueCommentID = comment.ID

			if len(selectedComments) > 0 {
				ids := make([]pgtype.UUID, 0, len(selectedComments))
				for _, c := range selectedComments {
					ids = append(ids, c.ID)
					dispatchedCommentIDs = append(dispatchedCommentIDs, uuidToString(c.ID))
				}
				claimed, err := qtx.ClaimTaskCodeReviewCommentsForDispatch(ctx, db.ClaimTaskCodeReviewCommentsForDispatchParams{
					DispatchedIssueCommentID: comment.ID,
					WorkspaceID:              wsUUID,
					TaskID:                   task.ID,
					Column4:                  ids,
				})
				if err != nil {
					writeError(w, http.StatusInternalServerError, "failed to claim code review comments for dispatch")
					return
				}
				if len(claimed) != len(ids) {
					writeError(w, http.StatusConflict, "one or more review comments were already dispatched")
					return
				}
			}
		}
	}

	if err := tx.Commit(ctx); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to commit code review submission")
		return
	}

	if hasPostedComment {
		comment := postedComment.Comment()
		commentResp := commentToResponse(comment, nil, nil)
		commentResp.IssueRevision = postedComment.IssueRevision
		h.publish(protocol.EventCommentCreated, wsID, "member", callerID, map[string]any{
			"comment":             commentResp,
			"issue_title":         postedIssue.Title,
			"issue_assignee_type": textToPtr(postedIssue.AssigneeType),
			"issue_assignee_id":   uuidToPtr(postedIssue.AssigneeID),
			"issue_status":        postedIssue.Status,
			"issue_revision":      postedComment.IssueRevision,
			"suppress_execution":  !postedComment.DispatchEligible,
		})

		if verdict == protocol.CodeReviewStatusChangesRequested {
			triggerOutcomes = h.triggerTasksForComment(ctx, postedIssue, comment, nil, "member", callerID, callerID, nil)
		}
	}

	h.publishCodeReviewUpdated(wsID, "member", uuidToString(member.UserID), updatedReview)
	h.notifyTaskDecisionGateResolved(ctx, wsUUID, task, nil, "member", uuidToString(member.UserID), "code_review_submitted")
	h.maybeEnqueuePersonalKnowledgeForCodeReview(member.UserID, wsUUID, task.ID)

	reviewerName, reviewerAvatar := h.lookupUserProfile(ctx, member.UserID)
	writeJSON(w, http.StatusCreated, submitTaskCodeReviewResponse{
		Submission:           taskCodeReviewSubmissionToResponse(submission, reviewerName, reviewerAvatar),
		ReviewStatus:         updatedReview.ReviewStatus,
		IssueCommentID:       issueCommentID,
		DispatchedCommentIDs: dispatchedCommentIDs,
		TriggerOutcomes:      triggerOutcomes,
	})
}

func selectReviewCommentsForSubmit(
	all []db.ListTaskCodeReviewCommentsByTaskRow,
	requestedIDs []string,
) ([]db.ListTaskCodeReviewCommentsByTaskRow, error) {
	if len(requestedIDs) == 0 {
		out := make([]db.ListTaskCodeReviewCommentsByTaskRow, 0)
		for _, c := range all {
			if c.Status == protocol.CodeReviewCommentStatusOpen && !c.DispatchedAt.Valid {
				out = append(out, c)
			}
		}
		return out, nil
	}

	byID := make(map[string]db.ListTaskCodeReviewCommentsByTaskRow, len(all))
	for _, c := range all {
		byID[uuidToString(c.ID)] = c
	}
	seen := make(map[string]struct{}, len(requestedIDs))
	out := make([]db.ListTaskCodeReviewCommentsByTaskRow, 0, len(requestedIDs))
	for _, rawID := range requestedIDs {
		id := strings.TrimSpace(rawID)
		if _, dup := seen[id]; dup {
			continue
		}
		c, ok := byID[id]
		if !ok {
			return nil, fmt.Errorf("comment %q not found on this task review", id)
		}
		if c.Status != protocol.CodeReviewCommentStatusOpen {
			return nil, fmt.Errorf("comment %q is already resolved", id)
		}
		seen[id] = struct{}{}
		out = append(out, c)
	}
	return out, nil
}

func formatCodeReviewFeedbackMarkdown(
	verdict string,
	agentID string,
	agentName string,
	summary string,
	comments []db.ListTaskCodeReviewCommentsByTaskRow,
) string {
	var b strings.Builder
	if verdict == protocol.CodeReviewStatusApproved {
		b.WriteString("/note **Code Review Approved**")
		if summary != "" {
			b.WriteString("\n\n")
			b.WriteString(summary)
		}
		return b.String()
	}

	if agentID != "" {
		label := agentName
		if label == "" {
			label = "Agent"
		}
		fmt.Fprintf(&b, "[@%s](mention://agent/%s) **Code Review: Changes Requested**\n", label, agentID)
	} else {
		b.WriteString("**Code Review: Changes Requested**\n")
	}

	if summary != "" {
		b.WriteString("\n")
		b.WriteString(summary)
		b.WriteString("\n")
	}

	if len(comments) > 0 {
		type fileGroup struct {
			key      string
			comments []db.ListTaskCodeReviewCommentsByTaskRow
		}
		groupOrder := make([]string, 0)
		groups := make(map[string]*fileGroup)
		for _, c := range comments {
			displayPath := c.FilePath
			if c.RepoPath != "" {
				displayPath = c.RepoPath + "/" + c.FilePath
			}
			g, ok := groups[displayPath]
			if !ok {
				g = &fileGroup{key: displayPath}
				groups[displayPath] = g
				groupOrder = append(groupOrder, displayPath)
			}
			g.comments = append(g.comments, c)
		}
		slices.Sort(groupOrder)

		b.WriteString("\n### Review Comments\n")
		for _, key := range groupOrder {
			g := groups[key]
			fmt.Fprintf(&b, "\n- **`%s`**\n", key)
			for _, c := range g.comments {
				lineTag := fmt.Sprintf("L%d", c.LineNumber)
				if c.Side == protocol.CodeReviewCommentSideOld {
					lineTag = fmt.Sprintf("old L%d", c.LineNumber)
				}
				fmt.Fprintf(&b, "  - `%s`: %s\n", lineTag, strings.ReplaceAll(c.Content, "\n", "\n    "))
				excerpt := strings.TrimSpace(c.CodeExcerpt)
				if excerpt != "" {
					fmt.Fprintf(&b, "    > `%s`\n", strings.ReplaceAll(excerpt, "`", "'"))
				}
			}
		}
	}

	return strings.TrimRight(b.String(), "\n")
}
