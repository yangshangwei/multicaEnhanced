package handler

import (
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type workspaceInboxEntryCandidateResponse struct {
	service.WorkspaceInboxEntryCandidate
	Item InboxItemResponse `json:"item"`
}

type workspaceInboxEntryResponse struct {
	service.InboxEntrySource[workspaceInboxEntryCandidateResponse]
	WorkspaceID *string `json:"workspace_id"`
}

func (h *Handler) GetUnifiedInboxEntry(w http.ResponseWriter, r *http.Request) {
	prepareCollaborationContentRequest(w, r)
	query := r.URL.Query()
	for key, values := range query {
		if key != "workspace_id" || len(values) != 1 || values[0] == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"code": "invalid_inbox_entry_query", "error": "Invalid inbox entry query"})
			return
		}
	}
	var workspace pgtype.UUID
	if query.Has("workspace_id") {
		var ok bool
		workspace, ok = parseUUIDOrBadRequest(w, query.Get("workspace_id"), "workspace_id")
		if !ok {
			return
		}
	}
	svc := service.NewCollaborationService(h.Queries, h.TxStarter, h.IssueService)
	entry, err := svc.UnifiedInboxEntry(r.Context(), workspace)
	if err != nil {
		writeCollaborationError(w, err)
		return
	}
	candidate := func(value *service.WorkspaceInboxEntryCandidate) *workspaceInboxEntryCandidateResponse {
		if value == nil {
			return nil
		}
		return &workspaceInboxEntryCandidateResponse{WorkspaceInboxEntryCandidate: *value, Item: inboxRowToResponse(db.ListInboxItemsRow(value.Item))}
	}
	workspaceResponse := workspaceInboxEntryResponse{
		WorkspaceID: entry.Workspace.WorkspaceID,
		InboxEntrySource: service.InboxEntrySource[workspaceInboxEntryCandidateResponse]{
			Status:              entry.Workspace.Status,
			UnreadCount:         entry.Workspace.UnreadCount,
			ActiveCount:         entry.Workspace.ActiveCount,
			ActionRequiredCount: entry.Workspace.ActionRequiredCount,
			OldestUnread:        candidate(entry.Workspace.OldestUnread),
			NewestActive:        candidate(entry.Workspace.NewestActive),
		},
	}
	writeJSON(w, http.StatusOK, struct {
		EntryVersion  int                                                                `json:"entry_version"`
		EvaluatedAt   string                                                             `json:"evaluated_at"`
		Account       service.AccountInboxEntrySummary                                   `json:"account"`
		Workspace     workspaceInboxEntryResponse                                        `json:"workspace"`
		Collaboration service.InboxEntrySource[service.CollaborationInboxEntryCandidate] `json:"collaboration"`
	}{entry.EntryVersion, entry.EvaluatedAt, entry.Account, workspaceResponse, entry.Collaboration})
}

type unifiedActionableItemResponse struct {
	service.UnifiedActionableItem
	Item *InboxItemResponse `json:"item,omitempty"`
}

func actionableWorkspaceRowToInboxResponse(r db.ListAccountActionableWorkspaceInboxRow) InboxItemResponse {
	return inboxRowToResponse(db.ListInboxItemsRow{
		ID:                         r.ID,
		WorkspaceID:                r.WorkspaceID,
		RecipientType:              r.RecipientType,
		RecipientID:                r.RecipientID,
		Type:                       r.Type,
		Severity:                   r.Severity,
		IssueID:                    r.IssueID,
		Title:                      r.Title,
		Body:                       r.Body,
		Read:                       r.Read,
		Archived:                   r.Archived,
		CreatedAt:                  r.CreatedAt,
		ActorType:                  r.ActorType,
		ActorID:                    r.ActorID,
		Details:                    r.Details,
		ArchiveBatchID:             r.ArchiveBatchID,
		IssueStatus:                r.IssueStatus,
		IssuePriority:              r.IssuePriority,
		IssueCreatorType:           r.IssueCreatorType,
		IssueCreatorID:             r.IssueCreatorID,
		IssueAssigneeType:          r.IssueAssigneeType,
		IssueAssigneeID:            r.IssueAssigneeID,
		IssueLatestTaskStatus:      r.IssueLatestTaskStatus,
		EffectiveRead:              r.EffectiveRead,
		SnoozedUntil:               r.SnoozedUntil,
		SnoozeRevision:             r.SnoozeRevision,
		RemindedAt:                 r.RemindedAt,
		ReminderReason:             r.ReminderReason,
		PinnedAt:                   r.PinnedAt,
		PinRevision:                r.PinRevision,
		SnoozeNote:                 r.SnoozeNote,
		PendingCodeReviewTaskID:    r.PendingCodeReviewTaskID,
		PendingCodeReviewFiles:     r.PendingCodeReviewFiles,
		PendingCodeReviewAdditions: r.PendingCodeReviewAdditions,
		PendingCodeReviewDeletions: r.PendingCodeReviewDeletions,
		PendingForkCandidateCount:  r.PendingForkCandidateCount,
		PendingForkRootTaskID:      r.PendingForkRootTaskID,
		PendingApprovalID:          r.PendingApprovalID,
		PendingApprovalRiskClass:   r.PendingApprovalRiskClass,
		PendingApprovalSummary:     r.PendingApprovalSummary,
		TriagePendingForMe:         r.TriagePendingForMe,
	})
}

func (h *Handler) GetUnifiedActionableInbox(w http.ResponseWriter, r *http.Request) {
	prepareCollaborationContentRequest(w, r)
	if len(r.URL.Query()) > 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"code": "invalid_actionable_inbox_query", "error": "Invalid actionable inbox query"})
		return
	}
	svc := service.NewCollaborationService(h.Queries, h.TxStarter, h.IssueService)
	result, err := svc.UnifiedActionableInbox(r.Context())
	if err != nil {
		writeCollaborationError(w, err)
		return
	}
	items := make([]unifiedActionableItemResponse, 0, len(result.Items))
	for i := range result.Items {
		item := result.Items[i]
		resp := unifiedActionableItemResponse{UnifiedActionableItem: item}
		if item.WorkspaceRow != nil {
			mapped := actionableWorkspaceRowToInboxResponse(*item.WorkspaceRow)
			resp.Item = &mapped
		}
		items = append(items, resp)
	}
	writeJSON(w, http.StatusOK, struct {
		EvaluatedAt         string                          `json:"evaluated_at"`
		TotalActionRequired int64                           `json:"total_action_required"`
		Items               []unifiedActionableItemResponse `json:"items"`
	}{
		EvaluatedAt:         result.EvaluatedAt,
		TotalActionRequired: result.TotalActionRequired,
		Items:               items,
	})
}
