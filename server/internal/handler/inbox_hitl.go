package handler

import (
	"context"
	"encoding/json"
	"log/slog"
	"strconv"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/inboxstate"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
)

// Fixed namespace UUID for deterministic issue-less agent approval inbox item IDs
// so repeated deliveries share a stable (group_kind="item", group_id) key and
// deduplicate cleanly via inbox_critical_source.
var agentApprovalInboxItemNamespace = uuid.MustParse("9b2d3b1e-4b3a-4b1e-8c9a-1f4e5d6c7b8a")

// ResolveTaskDecisionRecipients returns deduplicated active workspace members
// responsible for making HITL decisions (code review, fork branch adoption)
// on a task, ordered from task accountability down to issue human owner/creator.
func ResolveTaskDecisionRecipients(
	ctx context.Context,
	q *db.Queries,
	wsID pgtype.UUID,
	task db.AgentTaskQueue,
	issue *db.Issue,
) []pgtype.UUID {
	members, err := q.ListMembers(ctx, wsID)
	if err != nil {
		slog.Warn("hitl inbox: list workspace members failed", "workspace_id", util.UUIDToString(wsID), "error", err)
		return nil
	}
	activeMembers := make(map[pgtype.UUID]bool, len(members))
	for _, m := range members {
		activeMembers[m.UserID] = true
	}

	seen := make(map[pgtype.UUID]bool)
	recipients := make([]pgtype.UUID, 0, 4)
	add := func(id pgtype.UUID) {
		if !id.Valid || !activeMembers[id] || seen[id] {
			return
		}
		seen[id] = true
		recipients = append(recipients, id)
	}

	add(task.AccountableUserID)
	add(task.OriginatorUserID)
	if issue != nil {
		if issue.AssigneeType.Valid && issue.AssigneeType.String == "member" {
			add(issue.AssigneeID)
		}
		if issue.CreatorType == "member" {
			add(issue.CreatorID)
		}
	}
	return recipients
}

// ResolveApprovalRecipients returns deduplicated active workspace members who
// are authorized to approve or reject the request (matching canManageAgent:
// the agent owner plus workspace owners/admins), excluding excludeUserID.
func ResolveApprovalRecipients(
	ctx context.Context,
	q *db.Queries,
	wsID pgtype.UUID,
	approval db.AgentApprovalRequest,
	_ *db.Issue,
	excludeUserID string,
) []pgtype.UUID {
	members, err := q.ListMembers(ctx, wsID)
	if err != nil {
		slog.Warn("approval inbox: list workspace members failed", "workspace_id", util.UUIDToString(wsID), "error", err)
		return nil
	}
	activeMembers := make(map[pgtype.UUID]bool, len(members))
	for _, m := range members {
		activeMembers[m.UserID] = true
	}

	var excludeUUID pgtype.UUID
	if excludeUserID != "" {
		if parsed, parseErr := util.ParseUUID(excludeUserID); parseErr == nil {
			excludeUUID = parsed
		}
	}

	seen := make(map[pgtype.UUID]bool)
	recipients := make([]pgtype.UUID, 0, len(members))
	add := func(id pgtype.UUID) {
		if !id.Valid || !activeMembers[id] || seen[id] {
			return
		}
		if excludeUUID.Valid && id == excludeUUID {
			return
		}
		seen[id] = true
		recipients = append(recipients, id)
	}

	if approval.AgentID.Valid {
		if agent, agentErr := q.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{
			ID:          approval.AgentID,
			WorkspaceID: wsID,
		}); agentErr == nil && agent.OwnerID.Valid {
			add(agent.OwnerID)
		}
	}
	for _, m := range members {
		if m.Role == "owner" || m.Role == "admin" {
			add(m.UserID)
		}
	}
	return recipients
}

func (h *Handler) deliverCodeReviewInbox(
	ctx context.Context,
	wsID pgtype.UUID,
	task db.AgentTaskQueue,
	review db.TaskCodeReview,
) {
	if h.TxStarter == nil {
		return
	}
	var issuePtr *db.Issue
	title := "Code review ready"
	if task.IssueID.Valid {
		if issue, err := h.Queries.GetIssue(ctx, task.IssueID); err == nil {
			issuePtr = &issue
			title = issue.Title
		}
	}
	recipients := ResolveTaskDecisionRecipients(ctx, h.Queries, wsID, task, issuePtr)
	if len(recipients) == 0 {
		return
	}
	details, err := json.Marshal(map[string]string{
		"task_id":     uuidToString(task.ID),
		"review_id":   uuidToString(review.ID),
		"total_files": strconv.Itoa(int(review.TotalFiles)),
	})
	if err != nil {
		return
	}
	actorID := uuidToString(task.AgentID)
	for _, recipientID := range recipients {
		delivery, deliverErr := inboxstate.Deliver(ctx, h.TxStarter, db.CreateInboxItemParams{
			ID:            dbid.NewV7(),
			WorkspaceID:   wsID,
			RecipientType: "member",
			RecipientID:   recipientID,
			Type:          "review_requested",
			Severity:      "action_required",
			IssueID:       task.IssueID,
			Title:         title,
			ActorType:     pgtype.Text{String: "agent", Valid: true},
			ActorID:       task.AgentID,
			Details:       details,
		})
		if deliverErr != nil {
			slog.Warn("deliver code review inbox failed", "task_id", uuidToString(task.ID), "recipient_id", uuidToString(recipientID), "error", deliverErr)
			continue
		}
		h.publishInboxDelivery(delivery, "agent", actorID)
	}
}

func (h *Handler) deliverAgentApprovalInbox(
	ctx context.Context,
	wsID pgtype.UUID,
	approval db.AgentApprovalRequest,
	issue *db.Issue,
	actorType, actorID string,
) {
	if h.TxStarter == nil {
		return
	}
	excludeHumanID := ""
	if actorType == "member" {
		excludeHumanID = actorID
	}
	recipients := ResolveApprovalRecipients(ctx, h.Queries, wsID, approval, issue, excludeHumanID)
	if len(recipients) == 0 {
		return
	}
	details, err := json.Marshal(map[string]string{
		"approval_id": uuidToString(approval.ID),
		"risk_class":  approval.RiskClass,
		"agent_id":    uuidToString(approval.AgentID),
	})
	if err != nil {
		return
	}
	title := approval.Summary
	if issue != nil && issue.Title != "" {
		title = issue.Title
	}
	body := pgtype.Text{String: approval.Summary, Valid: true}
	notifActorType := pgtype.Text{String: "agent", Valid: true}
	notifActorID := approval.AgentID
	if actorType == "member" {
		if parsed, parseErr := util.ParseUUID(actorID); parseErr == nil {
			notifActorType = pgtype.Text{String: "member", Valid: true}
			notifActorID = parsed
		}
	}
	for _, recipientID := range recipients {
		itemID := dbid.NewV7()
		if !approval.IssueID.Valid {
			deterministic := uuid.NewSHA1(agentApprovalInboxItemNamespace, []byte(uuidToString(approval.ID)+":"+uuidToString(recipientID)))
			itemID = pgtype.UUID{Bytes: deterministic, Valid: true}
		}
		delivery, deliverErr := inboxstate.Deliver(ctx, h.TxStarter, db.CreateInboxItemParams{
			ID:            itemID,
			WorkspaceID:   wsID,
			RecipientType: "member",
			RecipientID:   recipientID,
			Type:          "agent_approval_required",
			Severity:      "action_required",
			IssueID:       approval.IssueID,
			Title:         title,
			Body:          body,
			ActorType:     notifActorType,
			ActorID:       notifActorID,
			Details:       details,
		})
		if deliverErr != nil {
			slog.Warn("deliver agent approval inbox failed", "approval_id", uuidToString(approval.ID), "recipient_id", uuidToString(recipientID), "error", deliverErr)
			continue
		}
		h.publishInboxDelivery(delivery, actorType, actorID)
	}
}
