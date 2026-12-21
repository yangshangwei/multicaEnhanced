package handler

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/inboxstate"
	"github.com/multica-ai/multica/server/internal/logger"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

type InboxItemResponse struct {
	FailureDiagnosticSummary *protocol.FailureDiagnosticSummary `json:"failure_diagnostic_summary,omitempty"`
	ID                       string                             `json:"id"`
	WorkspaceID              string                             `json:"workspace_id"`
	RecipientType            string                             `json:"recipient_type"`
	RecipientID              string                             `json:"recipient_id"`
	Type                     string                             `json:"type"`
	Severity                 string                             `json:"severity"`
	IssueID                  *string                            `json:"issue_id"`
	Title                    string                             `json:"title"`
	Body                     *string                            `json:"body"`
	Read                     bool                               `json:"read"`
	Archived                 bool                               `json:"archived"`
	CreatedAt                string                             `json:"created_at"`
	IssueStatus              *string                            `json:"issue_status"`
	IssuePriority            *string                            `json:"issue_priority"`
	IssueCreatorType         *string                            `json:"issue_creator_type,omitempty"`
	IssueCreatorID           *string                            `json:"issue_creator_id,omitempty"`
	IssueAssigneeType        *string                            `json:"issue_assignee_type,omitempty"`
	IssueAssigneeID          *string                            `json:"issue_assignee_id,omitempty"`
	IssueLatestTaskStatus    *string                            `json:"issue_latest_task_status,omitempty"`
	ActorType                *string                            `json:"actor_type"`
	ActorID                  *string                            `json:"actor_id"`
	Details                  json.RawMessage                    `json:"details"`
	SnoozedUntil             *string                            `json:"snoozed_until"`
	SnoozeRevision           int64                              `json:"snooze_revision"`
	RemindedAt               *string                            `json:"reminded_at"`
	ReminderReason           *string                            `json:"reminder_reason"`
	SnoozeNote                 *string                            `json:"snooze_note,omitempty"`
	PinnedAt                   *string                            `json:"pinned_at"`
	PinRevision                int64                              `json:"pin_revision"`
	PendingCodeReviewTaskID    *string                            `json:"pending_code_review_task_id"`
	PendingCodeReviewFiles     int32                              `json:"pending_code_review_files,omitempty"`
	PendingCodeReviewAdditions int32                              `json:"pending_code_review_additions,omitempty"`
	PendingCodeReviewDeletions int32                              `json:"pending_code_review_deletions,omitempty"`
	PendingForkCandidateCount  int32                              `json:"pending_fork_candidate_count,omitempty"`
	PendingForkRootTaskID      *string                            `json:"pending_fork_root_task_id"`
	PendingApprovalID          *string                            `json:"pending_approval_id"`
	PendingApprovalRiskClass   *string                            `json:"pending_approval_risk_class,omitempty"`
	PendingApprovalSummary     *string                            `json:"pending_approval_summary,omitempty"`
	TriagePendingForMe         bool                               `json:"triage_pending_for_me,omitempty"`
}

func inboxToResponse(i db.InboxItem) InboxItemResponse {
	return InboxItemResponse{
		ID:            uuidToString(i.ID),
		WorkspaceID:   uuidToString(i.WorkspaceID),
		RecipientType: i.RecipientType,
		RecipientID:   uuidToString(i.RecipientID),
		Type:          i.Type,
		Severity:      i.Severity,
		IssueID:       uuidToPtr(i.IssueID),
		Title:         i.Title,
		Body:          textToPtr(i.Body),
		Read:          i.Read,
		Archived:      i.Archived,
		CreatedAt:     i.CreatedAt.Time.Format(time.RFC3339Nano),
		ActorType:     textToPtr(i.ActorType),
		ActorID:       uuidToPtr(i.ActorID),
		Details:       json.RawMessage(i.Details),
	}
}

// inboxListBodyPreviewLimit caps, in characters, the body a comment
// notification carries in the inbox LIST responses. The ellipsis counts
// toward it.
//
// A comment notification stores the full comment it was raised for, and the
// list shipped that verbatim — a several-thousand-character agent reply went
// over the wire, through JSON parsing and into the client cache, only for
// every client to render it as a single truncated line. 200 leaves ample room
// for that one line at any width or script, while bounding what each row can
// cost.
const inboxListBodyPreviewLimit = 200

// inboxListBody returns the body a notification carries in the inbox list:
// comment notifications on an issue get a bounded preview, everything else is
// returned as stored. The database keeps the full text.
//
// Scoped to exactly the rows whose full body no client ever reads from the
// list. Opening an issue-backed notification renders the issue itself, and the
// comment it points at is found through `details.comment_id`, which is left
// intact — on every client already installed, so none needs to change. Other
// notification types are NOT shortened: issue-less notifications render their
// body in the detail pane straight from the list cache, and Quick Create
// failures refill the composer from `details` — cutting those would lose
// content, not just bytes.
//
// Truncation is by code point, so a multi-byte character is never split into
// invalid UTF-8. A grapheme cluster (an emoji sequence, a letter with a
// combining mark) can still be cut at the boundary; that lands ~200 characters
// in, far past the single line any client shows.
//
// One pass that stops at the limit, rather than counting or converting the
// whole string: the work per row stays bounded by the preview, not by however
// long the comment happens to be.
func inboxListBody(notifType string, issueID pgtype.UUID, body pgtype.Text) *string {
	full := textToPtr(body)
	if full == nil || notifType != "new_comment" || !issueID.Valid {
		return full
	}
	// `range` yields the byte offset where each character starts. `cut` ends
	// up where the ellipsis goes: after limit-1 characters.
	cut, seen := 0, 0
	for offset := range *full {
		if seen == inboxListBodyPreviewLimit-1 {
			cut = offset
		}
		if seen++; seen > inboxListBodyPreviewLimit {
			preview := (*full)[:cut] + "…"
			return &preview
		}
	}
	return full
}

func inboxTaskStatusPtr(status string) *string {
	if status == "" {
		return nil
	}
	return &status
}

// inboxRowToResponse maps a LIST row — the main inbox and, through
// archivedInboxRowToResponse, the archived view. Single-item responses go
// through inboxToResponse and keep the full body.
func inboxRowToResponse(r db.ListInboxItemsRow) InboxItemResponse {
	return InboxItemResponse{
		ID:                    uuidToString(r.ID),
		WorkspaceID:           uuidToString(r.WorkspaceID),
		RecipientType:         r.RecipientType,
		RecipientID:           uuidToString(r.RecipientID),
		Type:                  r.Type,
		Severity:              r.Severity,
		IssueID:               uuidToPtr(r.IssueID),
		Title:                 r.Title,
		Body:                  inboxListBody(r.Type, r.IssueID, r.Body),
		Read:                  r.EffectiveRead,
		Archived:              r.Archived,
		CreatedAt:             r.CreatedAt.Time.Format(time.RFC3339Nano),
		IssueStatus:           textToPtr(r.IssueStatus),
		IssuePriority:         textToPtr(r.IssuePriority),
		IssueCreatorType:      textToPtr(r.IssueCreatorType),
		IssueCreatorID:        uuidToPtr(r.IssueCreatorID),
		IssueAssigneeType:     textToPtr(r.IssueAssigneeType),
		IssueAssigneeID:       uuidToPtr(r.IssueAssigneeID),
		IssueLatestTaskStatus: inboxTaskStatusPtr(r.IssueLatestTaskStatus),
		ActorType:             textToPtr(r.ActorType),
		ActorID:               uuidToPtr(r.ActorID),
		Details:               json.RawMessage(r.Details),
		SnoozedUntil:          inboxTimePtr(r.SnoozedUntil),
		SnoozeRevision:        r.SnoozeRevision,
		RemindedAt:            inboxTimePtr(r.RemindedAt),
		ReminderReason:        inboxReasonPtr(r.ReminderReason),
		SnoozeNote:                 inboxReasonPtr(r.SnoozeNote),
		PinnedAt:                   inboxTimePtr(r.PinnedAt),
		PinRevision:                r.PinRevision,
		PendingCodeReviewTaskID:    uuidToPtr(r.PendingCodeReviewTaskID),
		PendingCodeReviewFiles:     r.PendingCodeReviewFiles,
		PendingCodeReviewAdditions: r.PendingCodeReviewAdditions,
		PendingCodeReviewDeletions: r.PendingCodeReviewDeletions,
		PendingForkCandidateCount:  r.PendingForkCandidateCount,
		PendingForkRootTaskID:      uuidToPtr(r.PendingForkRootTaskID),
		PendingApprovalID:          uuidToPtr(r.PendingApprovalID),
		PendingApprovalRiskClass:   inboxReasonPtr(r.PendingApprovalRiskClass),
		PendingApprovalSummary:     inboxReasonPtr(r.PendingApprovalSummary),
		TriagePendingForMe:         r.TriagePendingForMe,
	}
}

// ListArchivedInboxItemsRow carries the same columns as ListInboxItemsRow (both
// queries select `inbox_item.*` plus the joined issue projections), so the archived
// row converts to the active one and reuses its mapper. If either query's
// column list drifts, this conversion stops compiling — which is the point.
func archivedInboxRowToResponse(r db.ListArchivedInboxItemsRow) InboxItemResponse {
	return inboxRowToResponse(db.ListInboxItemsRow(r))
}

func (h *Handler) enrichInboxResponse(ctx context.Context, resp InboxItemResponse, issueID pgtype.UUID) InboxItemResponse {
	group := inboxstate.Group{WorkspaceID: parseUUID(resp.WorkspaceID), RecipientType: resp.RecipientType, RecipientID: parseUUID(resp.RecipientID), Kind: "item", ID: parseUUID(resp.ID)}
	if issueID.Valid {
		group.Kind, group.ID = "issue", issueID
	}
	state, stateErr := h.Queries.GetInboxSnooze(ctx, db.GetInboxSnoozeParams{WorkspaceID: group.WorkspaceID, RecipientType: group.RecipientType, RecipientID: group.RecipientID, GroupKind: group.Kind, GroupID: group.ID})
	if stateErr == nil {
		resp.SnoozedUntil = inboxTimePtr(state.SnoozedUntil)
		resp.SnoozeRevision = state.Revision
		resp.RemindedAt = inboxTimePtr(state.RemindedAt)
		resp.ReminderReason = textToPtr(state.ReminderReason)
		resp.SnoozeNote = inboxReasonPtr(state.Note)
		resp.PinnedAt = inboxTimePtr(state.PinnedAt)
		resp.PinRevision = state.PinRevision
	}
	if !issueID.Valid {
		return resp
	}
	issue, err := h.Queries.GetIssue(ctx, issueID)
	if err == nil {
		s := issue.Status
		resp.IssueStatus = &s
		p := issue.Priority
		resp.IssuePriority = &p
	}
	if status, statusErr := h.Queries.GetLatestIssueTaskStatus(ctx, issueID); statusErr == nil {
		resp.IssueLatestTaskStatus = inboxTaskStatusPtr(status)
	}
	return resp
}

func (h *Handler) ListInbox(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	workspaceID := ctxWorkspaceID(r.Context())
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}

	items, err := h.Queries.ListInboxItems(r.Context(), db.ListInboxItemsParams{
		WorkspaceID:   wsUUID,
		RecipientType: "member",
		RecipientID:   parseUUID(userID),
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list inbox")
		return
	}

	resp := make([]InboxItemResponse, len(items))
	for i, item := range items {
		resp[i] = inboxRowToResponse(item)
	}

	if !h.hydrateInboxDiagnostics(w, r, resp) {
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

// ListArchivedInbox returns the recipient's archived notifications, backing the
// inbox's "Archived" sub-view. Kept as its own endpoint rather than a flag on
// ListInbox so installed clients keep their current contract, and so the
// unbounded archive never rides along with the main list.
//
// The query drops any issue that also has an active row, keeping this list and
// the main inbox mutually exclusive per issue group. It selects at most 200
// groups and returns only each group's newest row plus its optional comment
// anchor — see the query comment for both the bound and the grouping contract.
func (h *Handler) ListArchivedInbox(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	workspaceID := ctxWorkspaceID(r.Context())
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}

	items, err := h.Queries.ListArchivedInboxItems(r.Context(), db.ListArchivedInboxItemsParams{
		WorkspaceID:   wsUUID,
		RecipientType: "member",
		RecipientID:   parseUUID(userID),
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list archived inbox")
		return
	}

	resp := make([]InboxItemResponse, len(items))
	for i, item := range items {
		resp[i] = archivedInboxRowToResponse(item)
	}

	if !h.hydrateInboxDiagnostics(w, r, resp) {
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) MarkInboxRead(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	prev, ok := h.loadInboxItemForUser(w, r, id)
	if !ok {
		return
	}
	item, state, err := h.changeInboxItemState(r.Context(), prev, "read")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to mark read")
		return
	}

	userID := requestUserID(r)
	workspaceID := uuidToString(item.WorkspaceID)
	h.publish(protocol.EventInboxRead, workspaceID, "member", userID, map[string]any{
		"item_id":      uuidToString(item.ID),
		"recipient_id": uuidToString(item.RecipientID),
		"workspace_id": workspaceID,
	})

	if state.Revision > 0 {
		h.publishInboxState(state)
	}
	resp := h.enrichInboxResponse(r.Context(), inboxToResponse(item), item.IssueID)
	writeJSON(w, http.StatusOK, resp)
}

// MarkInboxUnread flips a notification back to unread, the inverse of
// MarkInboxRead. It exists so a user can park something they opened but did not
// act on: the inbox auto-marks an item read the moment it is selected, which
// otherwise makes "opened" and "handled" the same signal.
//
// Scope is the single item, matching MarkInboxRead — see the query comment.
func (h *Handler) MarkInboxUnread(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	prev, ok := h.loadInboxItemForUser(w, r, id)
	if !ok {
		return
	}
	item, state, err := h.changeInboxItemState(r.Context(), prev, "unread")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to mark unread")
		return
	}

	userID := requestUserID(r)
	workspaceID := uuidToString(item.WorkspaceID)
	h.publish(protocol.EventInboxUnread, workspaceID, "member", userID, map[string]any{
		"item_id":      uuidToString(item.ID),
		"recipient_id": uuidToString(item.RecipientID),
		"workspace_id": workspaceID,
	})

	if state.Revision > 0 {
		h.publishInboxState(state)
	}
	resp := h.enrichInboxResponse(r.Context(), inboxToResponse(item), item.IssueID)
	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) ArchiveInboxItem(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	prev, ok := h.loadInboxItemForUser(w, r, id)
	if !ok {
		return
	}
	item, state, err := h.changeInboxItemState(r.Context(), prev, "archive")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to archive")
		return
	}

	userID := requestUserID(r)
	workspaceID := uuidToString(item.WorkspaceID)
	h.publish(protocol.EventInboxArchived, workspaceID, "member", userID, map[string]any{
		"item_id":      uuidToString(item.ID),
		"issue_id":     uuidToPtr(item.IssueID),
		"recipient_id": uuidToString(item.RecipientID),
		"workspace_id": workspaceID,
	})

	if state.Revision > 0 {
		h.publishInboxState(state)
	}
	resp := h.enrichInboxResponse(r.Context(), inboxToResponse(item), item.IssueID)
	writeJSON(w, http.StatusOK, resp)
}

// UnarchiveInboxItem restores an archived notification to the main inbox. It is
// the inverse of ArchiveInboxItem and mirrors its issue-level scope: archiving
// one item archives every sibling for the same issue, so restoring brings the
// whole group back.
//
// `read` is untouched on purpose. An item archived while unread comes back
// unread, which raises the unread badge again — the badge only ever counted
// non-archived items, so restoring one is a real addition, not a bug.
func (h *Handler) UnarchiveInboxItem(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	prev, ok := h.loadInboxItemForUser(w, r, id)
	if !ok {
		return
	}
	item, state, err := h.changeInboxItemState(r.Context(), prev, "unarchive")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to unarchive")
		return
	}

	userID := requestUserID(r)
	workspaceID := uuidToString(item.WorkspaceID)
	h.publish(protocol.EventInboxUnarchived, workspaceID, "member", userID, map[string]any{
		"item_id":      uuidToString(item.ID),
		"issue_id":     uuidToPtr(item.IssueID),
		"recipient_id": uuidToString(item.RecipientID),
		"workspace_id": workspaceID,
	})

	if state.Revision > 0 {
		h.publishInboxState(state)
	}
	resp := h.enrichInboxResponse(r.Context(), inboxToResponse(item), item.IssueID)
	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) CountUnreadInbox(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	workspaceID := ctxWorkspaceID(r.Context())
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}

	count, err := h.Queries.CountUnreadInbox(r.Context(), db.CountUnreadInboxParams{
		WorkspaceID:   wsUUID,
		RecipientType: "member",
		RecipientID:   parseUUID(userID),
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to count unread inbox")
		return
	}

	writeJSON(w, http.StatusOK, map[string]int64{"count": count})
}

// InboxWorkspaceUnreadResponse is one workspace's unread inbox count in the
// cross-workspace summary.
type InboxWorkspaceUnreadResponse struct {
	WorkspaceID string `json:"workspace_id"`
	Count       int64  `json:"count"`
}

// UnreadInboxSummary returns per-workspace unread inbox counts across every
// workspace the user belongs to. The sidebar uses it to light a dot on the
// workspace switcher when a workspace OTHER than the active one has unread
// items, without fetching each workspace's full inbox list. It is
// account-level by nature: it ignores the active workspace and keys only on
// the authenticated user.
func (h *Handler) UnreadInboxSummary(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}

	rows, err := h.Queries.CountUnreadInboxByWorkspace(r.Context(), parseUUID(userID))
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to summarize unread inbox")
		return
	}

	resp := make([]InboxWorkspaceUnreadResponse, len(rows))
	for i, row := range rows {
		resp[i] = InboxWorkspaceUnreadResponse{
			WorkspaceID: uuidToString(row.WorkspaceID),
			Count:       row.Count,
		}
	}

	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) MarkAllInboxRead(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	workspaceID := ctxWorkspaceID(r.Context())
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}

	count, err := h.runInboxBulk(r.Context(), wsUUID, parseUUID(userID), func(q *db.Queries) (int64, error) {
		return q.MarkAllInboxRead(r.Context(), db.MarkAllInboxReadParams{
			WorkspaceID: wsUUID,
			RecipientID: parseUUID(userID),
		})
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to mark all inbox read")
		return
	}

	slog.Info("inbox: mark all read", append(logger.RequestAttrs(r), "user_id", userID, "count", count)...)
	h.publish(protocol.EventInboxBatchRead, workspaceID, "member", userID, map[string]any{
		"recipient_id": userID,
		"workspace_id": workspaceID,
		"count":        count,
	})

	writeJSON(w, http.StatusOK, map[string]any{"count": count})
}

func (h *Handler) ArchiveAllInbox(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	workspaceID := ctxWorkspaceID(r.Context())
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}

	batchID := uuidToPG(uuid.New())
	count, err := h.runInboxBulk(r.Context(), wsUUID, parseUUID(userID), func(q *db.Queries) (int64, error) {
		return q.ArchiveAllInbox(r.Context(), db.ArchiveAllInboxParams{
			WorkspaceID:    wsUUID,
			ArchiveBatchID: batchID,
			RecipientID:    parseUUID(userID),
		})
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to archive all inbox")
		return
	}

	slog.Info("inbox: archive all", append(logger.RequestAttrs(r), "user_id", userID, "count", count)...)
	h.publish(protocol.EventInboxBatchArchived, workspaceID, "member", userID, map[string]any{
		"recipient_id": userID,
		"workspace_id": workspaceID,
		"count":        count,
	})

	writeJSON(w, http.StatusOK, map[string]any{"count": count, "undo_token": uuidToString(batchID)})
}

func (h *Handler) ArchiveAllReadInbox(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	workspaceID := ctxWorkspaceID(r.Context())
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}

	batchID := uuidToPG(uuid.New())
	count, err := h.runInboxBulk(r.Context(), wsUUID, parseUUID(userID), func(q *db.Queries) (int64, error) {
		return q.ArchiveAllReadInbox(r.Context(), db.ArchiveAllReadInboxParams{
			WorkspaceID:    wsUUID,
			ArchiveBatchID: batchID,
			RecipientID:    parseUUID(userID),
		})
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to archive all read inbox")
		return
	}

	slog.Info("inbox: archive all read", append(logger.RequestAttrs(r), "user_id", userID, "count", count)...)
	h.publish(protocol.EventInboxBatchArchived, workspaceID, "member", userID, map[string]any{
		"recipient_id": userID,
		"workspace_id": workspaceID,
		"count":        count,
	})

	writeJSON(w, http.StatusOK, map[string]any{"count": count, "undo_token": uuidToString(batchID)})
}

func (h *Handler) ArchiveCompletedInbox(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	workspaceID := ctxWorkspaceID(r.Context())
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}

	terminalStatusKeys, err := h.terminalIssueStatusKeys(r.Context(), wsUUID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to resolve status categories")
		return
	}
	batchID := uuidToPG(uuid.New())
	count, err := h.runInboxBulk(r.Context(), wsUUID, parseUUID(userID), func(q *db.Queries) (int64, error) {
		return q.ArchiveCompletedInbox(r.Context(), db.ArchiveCompletedInboxParams{
			WorkspaceID:        wsUUID,
			ArchiveBatchID:     batchID,
			RecipientID:        parseUUID(userID),
			TerminalStatusKeys: terminalStatusKeys,
		})
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to archive completed inbox")
		return
	}

	slog.Info("inbox: archive completed", append(logger.RequestAttrs(r), "user_id", userID, "count", count)...)
	h.publish(protocol.EventInboxBatchArchived, workspaceID, "member", userID, map[string]any{
		"recipient_id": userID,
		"workspace_id": workspaceID,
		"count":        count,
	})

	writeJSON(w, http.StatusOK, map[string]any{"count": count, "undo_token": uuidToString(batchID)})
}

// UndoInboxBatchArchive only restores rows still owned by the original batch.
// A newer archive operation gets its own token, even for the same issue.
func (h *Handler) UndoInboxBatchArchive(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	workspaceID := ctxWorkspaceID(r.Context())
	ws, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}
	batch, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "batch"), "archive batch")
	if !ok {
		return
	}
	recipient := parseUUID(userID)
	count, err := h.runInboxBulk(r.Context(), ws, recipient, func(q *db.Queries) (int64, error) {
		return q.UndoInboxBatchArchive(r.Context(), db.UndoInboxBatchArchiveParams{
			WorkspaceID: ws, RecipientID: recipient, ArchiveBatchID: batch,
		})
	})
	if err != nil {
		writeError(w, 500, "failed to restore archived notifications")
		return
	}
	if count == 0 {
		writeError(w, 409, "archive batch no longer available")
		return
	}
	h.publish(protocol.EventInboxBatchUnarchived, workspaceID, "member", userID, map[string]any{"workspace_id": workspaceID, "recipient_id": userID, "count": count})
	writeJSON(w, 200, map[string]any{"count": count})
}
