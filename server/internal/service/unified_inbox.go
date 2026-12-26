package service

import (
	"context"
	"errors"
	"net/http"
	"sort"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const maxAccountActionableItems = 200

type AccountInboxEntrySummary struct {
	ActionRequiredCount              int64 `json:"action_required_count"`
	UnreadCount                      int64 `json:"unread_count"`
	AllWorkspacesUnreadCount         int64 `json:"all_workspaces_unread_count"`
	AllWorkspacesActionRequiredCount int64 `json:"all_workspaces_action_required_count"`
}

type WorkspaceInboxEntryCandidate struct {
	ID             pgtype.UUID             `json:"id"`
	AttentionAt    string                  `json:"attention_at"`
	AttentionOrder string                  `json:"attention_order"`
	WorkspaceID    pgtype.UUID             `json:"workspace_id"`
	GroupKind      string                  `json:"group_kind"`
	GroupID        pgtype.UUID             `json:"group_id"`
	Item           db.GetInboxEntryItemRow `json:"-"`
}

type CollaborationInboxEntryCandidate struct {
	ID             pgtype.UUID                   `json:"id"`
	AttentionAt    string                        `json:"attention_at"`
	AttentionOrder string                        `json:"attention_order"`
	Notification   CollaborationNotificationView `json:"notification"`
}

type InboxEntrySource[T any] struct {
	Status              string `json:"status"`
	UnreadCount         int64  `json:"unread_count"`
	ActiveCount         int64  `json:"active_count"`
	ActionRequiredCount int64  `json:"action_required_count"`
	OldestUnread        *T     `json:"oldest_unread"`
	NewestActive        *T     `json:"newest_active"`
}

type WorkspaceInboxEntrySource struct {
	InboxEntrySource[WorkspaceInboxEntryCandidate]
	WorkspaceID *string `json:"workspace_id"`
}

type UnifiedInboxEntry struct {
	EntryVersion  int                                                `json:"entry_version"`
	EvaluatedAt   string                                             `json:"evaluated_at"`
	Account       AccountInboxEntrySummary                           `json:"account"`
	Workspace     WorkspaceInboxEntrySource                          `json:"workspace"`
	Collaboration InboxEntrySource[CollaborationInboxEntryCandidate] `json:"collaboration"`
}

type UnifiedActionableItem struct {
	ID                string                                     `json:"id"`
	Source            string                                     `json:"source"`
	WorkspaceID       *string                                    `json:"workspace_id"`
	WorkspaceName     *string                                    `json:"workspace_name"`
	WorkspaceSlug     *string                                    `json:"workspace_slug,omitempty"`
	AttentionKind     string                                     `json:"attention_kind"`
	AttentionReason   string                                     `json:"attention_reason"`
	AttentionAt       string                                     `json:"attention_at"`
	PinnedAt          *string                                    `json:"pinned_at"`
	WorkspaceRow      *db.ListAccountActionableWorkspaceInboxRow `json:"-"`
	Notification      *CollaborationNotificationView             `json:"notification,omitempty"`
	UnreadCount       *int64                                     `json:"unread_count,omitempty"`
	NotificationCount *int64                                     `json:"notification_count,omitempty"`

	attentionAtTime time.Time
	pinnedAtTime    *time.Time
}

type UnifiedActionableInbox struct {
	EvaluatedAt         string                  `json:"evaluated_at"`
	TotalActionRequired int64                   `json:"total_action_required"`
	Items               []UnifiedActionableItem `json:"items"`
}

func inboxEntryTimestamp(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05.000000Z")
}

func inboxEntryOrder(t time.Time) string {
	return strconv.FormatInt(t.UnixMicro(), 10)
}

func (s *CollaborationService) UnifiedInboxEntry(ctx context.Context, workspaceID pgtype.UUID) (UnifiedInboxEntry, error) {
	out := UnifiedInboxEntry{EntryVersion: 1}
	ctx, cancel := context.WithTimeout(ctx, informationReadTimeout)
	defer cancel()
	tx, err := s.TxStarter.Begin(ctx)
	if err != nil {
		return out, err
	}
	defer rollbackCollaborationQueue(ctx, tx)
	if _, err = tx.Exec(ctx, "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"); err != nil {
		return out, err
	}
	q := s.Queries.WithTx(tx)
	viewer, err := collaborationNotificationViewer(ctx, q)
	if err != nil {
		return out, err
	}
	clock, err := q.InboxEntryClock(ctx)
	if err != nil {
		return out, err
	}
	out.EvaluatedAt = inboxEntryTimestamp(clock.Time)
	out.Workspace = WorkspaceInboxEntrySource{InboxEntrySource: InboxEntrySource[WorkspaceInboxEntryCandidate]{Status: "not_applicable"}}
	if workspaceID.Valid {
		_, err = q.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{UserID: viewer, WorkspaceID: workspaceID})
		if errors.Is(err, pgx.ErrNoRows) {
			return out, collaborationError(http.StatusForbidden, "workspace_unavailable")
		}
		if err != nil {
			return out, err
		}
		summary, err := q.GetInboxEntrySummary(ctx, db.GetInboxEntrySummaryParams{WorkspaceID: workspaceID, ViewerID: viewer})
		if err != nil {
			return out, err
		}
		out.Workspace = WorkspaceInboxEntrySource{WorkspaceID: util.UUIDToPtr(workspaceID), InboxEntrySource: InboxEntrySource[WorkspaceInboxEntryCandidate]{Status: "ready", UnreadCount: summary.UnreadCount, ActiveCount: summary.ActiveCount}}
		candidate := func(id pgtype.UUID) (*WorkspaceInboxEntryCandidate, error) {
			if !id.Valid {
				return nil, nil
			}
			row, err := q.GetInboxEntryItem(ctx, db.GetInboxEntryItemParams{ItemID: id, WorkspaceID: workspaceID, ViewerID: viewer})
			if err != nil {
				return nil, err
			}
			attention := row.CreatedAt.Time
			if row.RemindedAt.Valid && row.RemindedAt.Time.After(attention) {
				attention = row.RemindedAt.Time
			}
			kind, group := "item", row.ID
			if row.IssueID.Valid {
				kind, group = "issue", row.IssueID
			}
			return &WorkspaceInboxEntryCandidate{ID: row.ID, AttentionAt: inboxEntryTimestamp(attention), AttentionOrder: inboxEntryOrder(attention), WorkspaceID: workspaceID, GroupKind: kind, GroupID: group, Item: row}, nil
		}
		out.Workspace.OldestUnread, err = candidate(summary.OldestUnreadID)
		if err != nil {
			return out, err
		}
		out.Workspace.NewestActive, err = candidate(summary.NewestActiveID)
		if err != nil {
			return out, err
		}
	}
	active, err := q.CountActiveCollaborationNotifications(ctx, viewer)
	if err != nil {
		return out, err
	}
	unread, err := q.CountUnreadCollaborationNotifications(ctx, viewer)
	if err != nil {
		return out, err
	}
	wsAccountSummary, err := q.CountAccountWorkspaceInboxSummary(ctx, db.CountAccountWorkspaceInboxSummaryParams{
		WorkspaceID: workspaceID,
		ViewerID:    viewer,
	})
	if err != nil {
		return out, err
	}
	collabActionRequired, err := q.CountActionRequiredCollaborationNotifications(ctx, db.CountActionRequiredCollaborationNotificationsParams{
		RecipientID:     viewer,
		ExcludeIssueIds: wsAccountSummary.ActionRequiredIssueIds,
	})
	if err != nil {
		return out, err
	}
	out.Workspace.ActionRequiredCount = wsAccountSummary.CurrentWorkspaceActionRequiredCount
	out.Account = AccountInboxEntrySummary{
		ActionRequiredCount:              wsAccountSummary.AllWorkspacesActionRequiredCount + collabActionRequired.ExclusiveCount,
		UnreadCount:                      wsAccountSummary.AllWorkspacesUnreadCount + unread,
		AllWorkspacesUnreadCount:         wsAccountSummary.AllWorkspacesUnreadCount,
		AllWorkspacesActionRequiredCount: wsAccountSummary.AllWorkspacesActionRequiredCount,
	}
	fences := make(map[pgtype.UUID]*informationState)
	collab := InboxEntrySource[CollaborationInboxEntryCandidate]{
		Status:              "ready",
		UnreadCount:         unread,
		ActiveCount:         active,
		ActionRequiredCount: collabActionRequired.TotalCount,
	}
	oldest, err := q.GetOldestUnreadCollaborationNotification(ctx, viewer)
	if err == nil {
		item, projectErr := s.projectNotification(ctx, q, oldest.CollaborationNotification, oldest.IssueTitle, oldest.IssueStatus, oldest.WorkspaceName, oldest.CanOpen, collaborationNotificationState{
			workspaceID: oldest.WorkspaceID, pinnedAt: oldest.PinnedAt, pinRevision: oldest.PinRevision,
			snoozedUntil: oldest.SnoozedUntil, snoozeRevision: oldest.SnoozeRevision, snoozeNote: oldest.SnoozeNote,
		}, fences)
		if projectErr != nil {
			return out, projectErr
		}
		t := oldest.CollaborationNotification.CreatedAt.Time
		collab.OldestUnread = &CollaborationInboxEntryCandidate{ID: oldest.CollaborationNotification.ID, AttentionAt: inboxEntryTimestamp(t), AttentionOrder: inboxEntryOrder(t), Notification: item}
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return out, err
	}
	newest, err := q.GetNewestActiveCollaborationNotification(ctx, viewer)
	if err == nil {
		item, projectErr := s.projectNotification(ctx, q, newest.CollaborationNotification, newest.IssueTitle, newest.IssueStatus, newest.WorkspaceName, newest.CanOpen, collaborationNotificationState{
			workspaceID: newest.WorkspaceID, pinnedAt: newest.PinnedAt, pinRevision: newest.PinRevision,
			snoozedUntil: newest.SnoozedUntil, snoozeRevision: newest.SnoozeRevision, snoozeNote: newest.SnoozeNote,
		}, fences)
		if projectErr != nil {
			return out, projectErr
		}
		t := newest.CollaborationNotification.CreatedAt.Time
		collab.NewestActive = &CollaborationInboxEntryCandidate{ID: newest.CollaborationNotification.ID, AttentionAt: inboxEntryTimestamp(t), AttentionOrder: inboxEntryOrder(t), Notification: item}
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return out, err
	}
	if err = tx.Commit(ctx); err != nil {
		return UnifiedInboxEntry{}, err
	}
	for _, fence := range fences {
		if err = s.informationReadFence(ctx, fence); err != nil {
			return UnifiedInboxEntry{}, err
		}
	}
	out.Collaboration = collab
	return out, nil
}

func (s *CollaborationService) UnifiedActionableInbox(ctx context.Context) (UnifiedActionableInbox, error) {
	out := UnifiedActionableInbox{Items: make([]UnifiedActionableItem, 0)}
	ctx, cancel := context.WithTimeout(ctx, informationReadTimeout)
	defer cancel()
	tx, err := s.TxStarter.Begin(ctx)
	if err != nil {
		return out, err
	}
	defer rollbackCollaborationQueue(ctx, tx)
	if _, err = tx.Exec(ctx, "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"); err != nil {
		return out, err
	}
	q := s.Queries.WithTx(tx)
	viewer, err := collaborationNotificationViewer(ctx, q)
	if err != nil {
		return out, err
	}
	clock, err := q.InboxEntryClock(ctx)
	if err != nil {
		return out, err
	}
	out.EvaluatedAt = inboxEntryTimestamp(clock.Time)

	wsSummary, err := q.CountAccountWorkspaceInboxSummary(ctx, db.CountAccountWorkspaceInboxSummaryParams{
		ViewerID: viewer,
	})
	if err != nil {
		return out, err
	}
	collabActionRequired, err := q.CountActionRequiredCollaborationNotifications(ctx, db.CountActionRequiredCollaborationNotificationsParams{
		RecipientID:     viewer,
		ExcludeIssueIds: wsSummary.ActionRequiredIssueIds,
	})
	if err != nil {
		return out, err
	}
	out.TotalActionRequired = wsSummary.AllWorkspacesActionRequiredCount + collabActionRequired.ExclusiveCount

	wsRows, err := q.ListAccountActionableWorkspaceInbox(ctx, viewer)
	if err != nil {
		return out, err
	}

	seenWorkspaceIssues := make(map[pgtype.UUID]struct{}, len(wsSummary.ActionRequiredIssueIds)+len(wsRows))
	excludeIssueIDs := make([]pgtype.UUID, 0, len(wsSummary.ActionRequiredIssueIds)+len(wsRows))
	addExcludedIssue := func(issueID pgtype.UUID) {
		if !issueID.Valid {
			return
		}
		if _, dup := seenWorkspaceIssues[issueID]; dup {
			return
		}
		seenWorkspaceIssues[issueID] = struct{}{}
		excludeIssueIDs = append(excludeIssueIDs, issueID)
	}
	for _, issueID := range wsSummary.ActionRequiredIssueIds {
		addExcludedIssue(issueID)
	}
	for i := range wsRows {
		addExcludedIssue(wsRows[i].IssueID)
	}

	collabRows, err := q.ListAccountActionableCollaborationNotifications(ctx, db.ListAccountActionableCollaborationNotificationsParams{
		RecipientID:     viewer,
		ExcludeIssueIds: excludeIssueIDs,
	})
	if err != nil {
		return out, err
	}

	items := make([]UnifiedActionableItem, 0, len(wsRows)+len(collabRows))
	for i := range wsRows {
		row := wsRows[i]
		wsID := util.UUIDToString(row.WorkspaceID)
		wsName := row.WorkspaceName
		wsSlug := row.WorkspaceSlug
		var pinnedAt *string
		var pinnedTime *time.Time
		if row.PinnedAt.Valid {
			ts := inboxEntryTimestamp(row.PinnedAt.Time)
			pinnedAt = &ts
			t := row.PinnedAt.Time
			pinnedTime = &t
		}
		rowCopy := row
		items = append(items, UnifiedActionableItem{
			ID:              "workspace:" + wsID + ":" + row.GroupKind + ":" + util.UUIDToString(row.GroupID),
			Source:          "workspace",
			WorkspaceID:     &wsID,
			WorkspaceName:   &wsName,
			WorkspaceSlug:   &wsSlug,
			AttentionKind:   row.AttentionKind,
			AttentionReason: row.AttentionReason,
			AttentionAt:     inboxEntryTimestamp(row.AttentionAt.Time),
			PinnedAt:        pinnedAt,
			WorkspaceRow:    &rowCopy,
			attentionAtTime: row.AttentionAt.Time,
			pinnedAtTime:    pinnedTime,
		})
	}

	collabNotifs := make([]db.CollaborationNotification, 0, len(collabRows))
	for i := range collabRows {
		if _, dup := seenWorkspaceIssues[collabRows[i].CollaborationNotification.IssueID]; dup {
			continue
		}
		collabNotifs = append(collabNotifs, collabRows[i].CollaborationNotification)
	}
	infoBatch, err := s.preloadInformationNotificationBatch(ctx, q, collabNotifs)
	if err != nil {
		return UnifiedActionableInbox{}, err
	}

	fences := make(map[pgtype.UUID]*informationState)
	for i := range collabRows {
		row := collabRows[i]
		if _, dup := seenWorkspaceIssues[row.CollaborationNotification.IssueID]; dup {
			continue
		}
		projected, projectErr := s.projectNotificationWithBatch(ctx, q, row.CollaborationNotification, row.IssueTitle, row.IssueStatus, row.WorkspaceName, true, collaborationNotificationState{
			workspaceID:    row.WorkspaceID,
			pinnedAt:       row.PinnedAt,
			pinRevision:    row.PinRevision,
			snoozedUntil:   row.SnoozedUntil,
			snoozeRevision: row.SnoozeRevision,
			snoozeNote:     row.SnoozeNote,
		}, fences, infoBatch)
		if projectErr != nil {
			return UnifiedActionableInbox{}, projectErr
		}
		var wsName *string
		if row.WorkspaceName != "" {
			nameCopy := row.WorkspaceName
			wsName = &nameCopy
		}
		var pinnedAt *string
		var pinnedTime *time.Time
		if row.PinnedAt.Valid {
			ts := inboxEntryTimestamp(row.PinnedAt.Time)
			pinnedAt = &ts
			t := row.PinnedAt.Time
			pinnedTime = &t
		}
		unreadCount := row.UnreadCount
		notifCount := row.NotificationCount
		items = append(items, UnifiedActionableItem{
			ID:                "collaboration:issue:" + util.UUIDToString(row.CollaborationNotification.IssueID),
			Source:            "collaboration",
			WorkspaceID:       util.UUIDToPtr(row.WorkspaceID),
			WorkspaceName:     wsName,
			AttentionKind:     row.AttentionKind,
			AttentionReason:   row.AttentionReason,
			AttentionAt:       inboxEntryTimestamp(row.CollaborationNotification.CreatedAt.Time),
			PinnedAt:          pinnedAt,
			Notification:      &projected,
			UnreadCount:       &unreadCount,
			NotificationCount: &notifCount,
			attentionAtTime:   row.CollaborationNotification.CreatedAt.Time,
			pinnedAtTime:      pinnedTime,
		})
	}

	if err = tx.Commit(ctx); err != nil {
		return UnifiedActionableInbox{}, err
	}
	for _, fence := range fences {
		if err = s.informationReadFence(ctx, fence); err != nil {
			return UnifiedActionableInbox{}, err
		}
	}

	sort.Slice(items, func(i, j int) bool {
		a, b := items[i], items[j]
		aPinned := a.pinnedAtTime != nil
		bPinned := b.pinnedAtTime != nil
		if aPinned != bPinned {
			return aPinned
		}
		if aPinned && !a.pinnedAtTime.Equal(*b.pinnedAtTime) {
			return a.pinnedAtTime.After(*b.pinnedAtTime)
		}
		aBlocking := a.AttentionKind == "blocking"
		bBlocking := b.AttentionKind == "blocking"
		if aBlocking != bBlocking {
			return aBlocking
		}
		if !a.attentionAtTime.Equal(b.attentionAtTime) {
			return a.attentionAtTime.After(b.attentionAtTime)
		}
		return a.ID > b.ID
	})
	if len(items) > maxAccountActionableItems {
		items = items[:maxAccountActionableItems]
	}
	out.Items = items
	return out, nil
}

func (s *CollaborationService) projectNotification(ctx context.Context, q *db.Queries, notification db.CollaborationNotification, title, issueStatus, workspaceName string, canOpen bool, state collaborationNotificationState, fences map[pgtype.UUID]*informationState) (CollaborationNotificationView, error) {
	return s.projectNotificationWithBatch(ctx, q, notification, title, issueStatus, workspaceName, canOpen, state, fences, nil)
}

func (s *CollaborationService) projectNotificationWithBatch(ctx context.Context, q *db.Queries, notification db.CollaborationNotification, title, issueStatus, workspaceName string, canOpen bool, state collaborationNotificationState, fences map[pgtype.UUID]*informationState, infoBatch *informationNotificationBatch) (CollaborationNotificationView, error) {
	item := CollaborationNotificationView{ID: notification.ID, EventSeq: notification.EventSeq, Kind: notification.Kind, IsMention: notification.IsMention,
		SourceKind: "issue", CreatedAt: notification.CreatedAt.Time, ReadAt: collaborationContentTime(notification.ReadAt), ArchivedAt: collaborationContentTime(notification.ArchivedAt)}
	if canOpen && notification.Kind != "removed" {
		item.CanOpen, item.IssueID, item.IssueTitle, item.SourceKind, item.SourceID = true, notification.IssueID, &title, notification.SourceKind, notification.SourceID
		item.WorkspaceID = util.UUIDToPtr(state.workspaceID)
		item.PinnedAt = collaborationContentTime(state.pinnedAt)
		pinRevision := state.pinRevision
		item.PinRevision = &pinRevision
		item.SnoozedUntil = collaborationContentTime(state.snoozedUntil)
		snoozeRevision := state.snoozeRevision
		item.SnoozeRevision = &snoozeRevision
		if state.snoozedUntil.Valid && state.snoozeNote != "" {
			note := state.snoozeNote
			item.SnoozeNote = &note
		}
		if issueStatus != "" {
			statusCopy := issueStatus
			item.IssueStatus = &statusCopy
		}
		if workspaceName != "" {
			workspaceCopy := workspaceName
			item.WorkspaceName = &workspaceCopy
		}
		if notification.RunID.Valid && (notification.Kind == "ai_completed" || notification.Kind == "ai_failed" || notification.Kind == "ai_stopped") {
			item.RunID = util.UUIDToPtr(notification.RunID)
		}
		if err := s.projectInformationNotificationWithBatch(ctx, q, notification, &item, fences, infoBatch); err != nil {
			return CollaborationNotificationView{}, err
		}
	}
	return item, nil
}

func (s *CollaborationService) listPinnedNotifications(ctx context.Context, q *db.Queries, viewer pgtype.UUID, view string, fences map[pgtype.UUID]*informationState) ([]CollaborationNotificationView, error) {
	rows, err := q.ListPinnedCollaborationNotifications(ctx, db.ListPinnedCollaborationNotificationsParams{RecipientID: viewer, UnreadOnly: view == "unread"})
	if err != nil {
		return nil, err
	}
	notifs := make([]db.CollaborationNotification, len(rows))
	for i := range rows {
		notifs[i] = rows[i].CollaborationNotification
	}
	infoBatch, err := s.preloadInformationNotificationBatch(ctx, q, notifs)
	if err != nil {
		return nil, err
	}
	items := make([]CollaborationNotificationView, 0, len(rows))
	for _, row := range rows {
		item, err := s.projectNotificationWithBatch(ctx, q, row.CollaborationNotification, row.IssueTitle, row.IssueStatus, row.WorkspaceName, true, collaborationNotificationState{
			workspaceID: row.WorkspaceID, pinnedAt: row.PinnedAt, pinRevision: row.PinRevision, snoozeRevision: row.SnoozeRevision,
		}, fences, infoBatch)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, nil
}
