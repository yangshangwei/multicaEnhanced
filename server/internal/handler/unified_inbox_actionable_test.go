package handler

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
)

type unifiedActionableInboxHTTPResponse struct {
	EvaluatedAt         string                          `json:"evaluated_at"`
	TotalActionRequired int64                           `json:"total_action_required"`
	Items               []unifiedActionableItemResponse `json:"items"`
}

func TestUnifiedActionableInboxMultiWorkspaceAndCollaborationAggregation(t *testing.T) {
	reader := dbfx.User(t, "Actionable reader", "actionable-"+uuid.NewString()+"@example.test")
	dbfx.Member(t, testWorkspaceID, reader, "member")

	ws2Slug := "act-ws2-" + uuid.NewString()[:8]
	workspace2 := dbfx.Workspace(t, "Actionable Workspace Two", ws2Slug)
	dbfx.Member(t, workspace2, reader, "member")

	revokedWorkspace := dbfx.Workspace(t, "Revoked Workspace", "act-revoked-"+uuid.NewString()[:8])

	base := time.Now().UTC().Truncate(time.Second).Add(-2 * time.Hour)

	// 1. Workspace A: pinned quick_create_failed (blocking, pinned -> must sort first).
	pinnedQuickCreate := dbfx.Insert(t, "inbox_item", testutil.Cols{
		"workspace_id":   testWorkspaceID,
		"recipient_type": "member",
		"recipient_id":   reader,
		"type":           "quick_create_failed",
		"title":          "Quick create failed",
		"created_at":     base.Add(1 * time.Minute),
	})
	dbfx.InsertNoID(t, "inbox_snooze", testutil.Cols{
		"workspace_id":   testWorkspaceID,
		"recipient_type": "member",
		"recipient_id":   reader,
		"group_kind":     "item",
		"group_id":       pinnedQuickCreate,
		"pinned_at":      base.Add(2 * time.Hour),
		"pin_revision":   1,
	}, "workspace_id=$1 AND recipient_id=$2 AND group_id=$3", testWorkspaceID, reader, pinnedQuickCreate)

	// 2. Workspace A: blocked issue assigned to reader (blocking, unpinned).
	blockedIssue := dbfx.Issue(t, "Blocked issue in WS1", testutil.Cols{
		"workspace_id":  testWorkspaceID,
		"status":        "blocked",
		"assignee_type": "member",
		"assignee_id":   reader,
	})
	dbfx.Insert(t, "inbox_item", testutil.Cols{
		"workspace_id":   testWorkspaceID,
		"recipient_type": "member",
		"recipient_id":   reader,
		"type":           "status_changed",
		"issue_id":       blockedIssue,
		"title":          "Blocked issue in WS1",
		"created_at":     base.Add(20 * time.Minute),
	})

	// 3. Workspace A: terminal done issue with pending code review (must be excluded).
	doneIssue := dbfx.Issue(t, "Done issue with stale review", testutil.Cols{
		"workspace_id": testWorkspaceID,
		"status":       "done",
		"creator_type": "member",
		"creator_id":   reader,
	})
	ws1Agent := dbfx.Agent(t, "WS1 Agent", "", testutil.Cols{"workspace_id": testWorkspaceID})
	doneTask := dbfx.Task(t, ws1Agent, testutil.Cols{"issue_id": doneIssue, "status": "completed", "completed_at": base.Add(24 * time.Minute)})
	dbfx.Insert(t, "task_code_review", testutil.Cols{
		"workspace_id":       testWorkspaceID,
		"issue_id":           doneIssue,
		"task_id":            doneTask,
		"execution_mode":     "worktree",
		"attribution_mode":   "isolated_worktree",
		"is_final":           true,
		"total_files":        2,
		"total_additions":    10,
		"total_deletions":    3,
		"unavailable_reason": "",
		"review_status":      "pending",
	})
	dbfx.Insert(t, "inbox_item", testutil.Cols{
		"workspace_id":   testWorkspaceID,
		"recipient_type": "member",
		"recipient_id":   reader,
		"type":           "review_requested",
		"issue_id":       doneIssue,
		"title":          "Done issue with stale review",
		"created_at":     base.Add(25 * time.Minute),
	})

	// 4. Workspace A: ordinary unread comment (not actionable, counts toward unread only).
	ordinaryIssue := dbfx.Issue(t, "Ordinary unread issue", testutil.Cols{
		"workspace_id": testWorkspaceID,
		"status":       "in_progress",
		"creator_type": "member",
		"creator_id":   reader,
	})
	dbfx.Insert(t, "inbox_item", testutil.Cols{
		"workspace_id":   testWorkspaceID,
		"recipient_type": "member",
		"recipient_id":   reader,
		"type":           "new_comment",
		"issue_id":       ordinaryIssue,
		"title":          "Ordinary unread issue",
		"created_at":     base.Add(30 * time.Minute),
	})

	// 5. Workspace B: pending code review (decision) and resolved code review (excluded).
	ws2Agent := dbfx.Agent(t, "WS2 Agent", "", testutil.Cols{"workspace_id": workspace2})
	reviewIssue := dbfx.Issue(t, "Pending review in WS2", testutil.Cols{
		"workspace_id": workspace2,
		"status":       "in_review",
		"creator_type": "member",
		"creator_id":   reader,
	})
	reviewTask := dbfx.Task(t, ws2Agent, testutil.Cols{"issue_id": reviewIssue, "status": "completed", "completed_at": base.Add(39 * time.Minute)})
	dbfx.Insert(t, "task_code_review", testutil.Cols{
		"workspace_id":       workspace2,
		"issue_id":           reviewIssue,
		"task_id":            reviewTask,
		"execution_mode":     "worktree",
		"attribution_mode":   "isolated_worktree",
		"is_final":           true,
		"total_files":        3,
		"total_additions":    42,
		"total_deletions":    7,
		"unavailable_reason": "",
		"review_status":      "pending",
	})
	dbfx.Insert(t, "inbox_item", testutil.Cols{
		"workspace_id":   workspace2,
		"recipient_type": "member",
		"recipient_id":   reader,
		"type":           "review_requested",
		"issue_id":       reviewIssue,
		"title":          "Pending review in WS2",
		"created_at":     base.Add(40 * time.Minute),
	})

	resolvedReviewIssue := dbfx.Issue(t, "Resolved review in WS2", testutil.Cols{
		"workspace_id": workspace2,
		"status":       "in_review",
		"creator_type": "member",
		"creator_id":   reader,
	})
	resolvedTask := dbfx.Task(t, ws2Agent, testutil.Cols{"issue_id": resolvedReviewIssue, "status": "completed", "completed_at": base.Add(44 * time.Minute)})
	dbfx.Insert(t, "task_code_review", testutil.Cols{
		"workspace_id":       workspace2,
		"issue_id":           resolvedReviewIssue,
		"task_id":            resolvedTask,
		"execution_mode":     "worktree",
		"attribution_mode":   "isolated_worktree",
		"is_final":           true,
		"total_files":        1,
		"total_additions":    5,
		"total_deletions":    1,
		"unavailable_reason": "",
		"review_status":      "approved",
	})
	dbfx.Insert(t, "inbox_item", testutil.Cols{
		"workspace_id":   workspace2,
		"recipient_type": "member",
		"recipient_id":   reader,
		"type":           "review_requested",
		"issue_id":       resolvedReviewIssue,
		"title":          "Resolved review in WS2",
		"read":           true,
		"created_at":     base.Add(45 * time.Minute),
	})

	// 6. Revoked workspace: blocked issue for reader (must be excluded because viewer is not a member).
	revokedIssue := dbfx.Issue(t, "Blocked in revoked WS", testutil.Cols{
		"workspace_id":  revokedWorkspace,
		"status":        "blocked",
		"assignee_type": "member",
		"assignee_id":   reader,
	})
	dbfx.Insert(t, "inbox_item", testutil.Cols{
		"workspace_id":   revokedWorkspace,
		"recipient_type": "member",
		"recipient_id":   reader,
		"type":           "status_changed",
		"issue_id":       revokedIssue,
		"title":          "Blocked in revoked WS",
		"created_at":     base.Add(50 * time.Minute),
	})

	// 7. Collaboration: readable issue with ai_failed + newer comment_created -> grouped as 1 blocking item.
	collabWorkspace := dbfx.Workspace(t, "External Collab WS", "ext-collab-"+uuid.NewString()[:8])
	collabIssue := dbfx.Issue(t, "Readable collab issue", testutil.Cols{
		"workspace_id": collabWorkspace,
		"status":       "in_progress",
	})
	dbfx.InsertNoID(t, "issue_participant", testutil.Cols{
		"issue_id": collabIssue,
		"user_id":  reader,
	}, "issue_id=$1 AND user_id=$2", collabIssue, reader)
	dbfx.Insert(t, "collaboration_notification", testutil.Cols{
		"recipient_user_id": reader,
		"issue_id":          collabIssue,
		"event_seq":         1,
		"kind":              "ai_failed",
		"source_kind":       "issue",
		"created_at":        base.Add(15 * time.Minute),
	})
	dbfx.Insert(t, "collaboration_notification", testutil.Cols{
		"recipient_user_id": reader,
		"issue_id":          collabIssue,
		"event_seq":         2,
		"kind":              "comment_created",
		"source_kind":       "issue",
		"created_at":        base.Add(35 * time.Minute),
	})

	// 8. Collaboration: denied issue (revoked participant, not workspace member) -> must never appear.
	deniedCollabIssue := dbfx.Issue(t, "Denied collab issue", testutil.Cols{
		"workspace_id": collabWorkspace,
		"status":       "in_progress",
	})
	dbfx.InsertNoID(t, "issue_participant", testutil.Cols{
		"issue_id":   deniedCollabIssue,
		"user_id":    reader,
		"revoked_at": base,
	}, "issue_id=$1 AND user_id=$2", deniedCollabIssue, reader)
	dbfx.Insert(t, "collaboration_notification", testutil.Cols{
		"recipient_user_id": reader,
		"issue_id":          deniedCollabIssue,
		"event_seq":         1,
		"kind":              "ai_failed",
		"source_kind":       "issue",
		"created_at":        base.Add(55 * time.Minute),
	})

	// 9. Collaboration: terminal done issue -> must be excluded.
	doneCollabIssue := dbfx.Issue(t, "Done collab issue", testutil.Cols{
		"workspace_id": collabWorkspace,
		"status":       "done",
	})
	dbfx.InsertNoID(t, "issue_participant", testutil.Cols{
		"issue_id": doneCollabIssue,
		"user_id":  reader,
	}, "issue_id=$1 AND user_id=$2", doneCollabIssue, reader)
	dbfx.Insert(t, "collaboration_notification", testutil.Cols{
		"recipient_user_id": reader,
		"issue_id":          doneCollabIssue,
		"event_seq":         1,
		"kind":              "acceptance_submitted",
		"source_kind":       "issue",
		"created_at":        base.Add(56 * time.Minute),
	})

	// Call GET /api/me/inbox/actionable.
	var resp unifiedActionableInboxHTTPResponse
	raw := testutil.Call(t, testHandler.GetUnifiedActionableInbox, inboxAccountRequest(reader, "/api/me/inbox/actionable")).Want(200)
	raw.JSON(&resp)

	if raw.Header().Get("Cache-Control") != "no-store" || raw.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("missing private-response headers: %v", raw.Header())
	}
	if _, err := time.Parse(time.RFC3339Nano, resp.EvaluatedAt); err != nil {
		t.Fatalf("invalid evaluated_at: %q (%v)", resp.EvaluatedAt, err)
	}
	if resp.TotalActionRequired != 4 {
		t.Fatalf("expected total_action_required=4, got %d (items=%+v)", resp.TotalActionRequired, resp.Items)
	}
	if len(resp.Items) != 4 {
		t.Fatalf("expected 4 items, got %d", len(resp.Items))
	}

	// Verify exact sort order:
	// [0] pinned quick_create_failed (pinned first)
	// [1] collaboration:issue:<collabIssue> (blocking, attention_at = base+35m)
	// [2] workspace:<WS1>:issue:<blockedIssue> (blocking, attention_at = base+20m)
	// [3] workspace:<WS2>:issue:<reviewIssue> (decision, attention_at = base+40m)
	wantOrder := []struct {
		id     string
		source string
		kind   string
		reason string
	}{
		{"workspace:" + testWorkspaceID + ":item:" + pinnedQuickCreate, "workspace", "blocking", "quick_create"},
		{"collaboration:issue:" + collabIssue, "collaboration", "blocking", "ai_failed"},
		{"workspace:" + testWorkspaceID + ":issue:" + blockedIssue, "workspace", "blocking", "blocked"},
		{"workspace:" + workspace2 + ":issue:" + reviewIssue, "workspace", "decision", "code_review"},
	}
	for idx, want := range wantOrder {
		got := resp.Items[idx]
		if got.ID != want.id || got.Source != want.source || got.AttentionKind != want.kind || got.AttentionReason != want.reason {
			t.Fatalf("item[%d] mismatch: got (%s, %s, %s, %s), want (%s, %s, %s, %s)",
				idx, got.ID, got.Source, got.AttentionKind, got.AttentionReason,
				want.id, want.source, want.kind, want.reason)
		}
	}

	// Verify collaboration group counts and access projection.
	collabItem := resp.Items[1]
	if collabItem.UnreadCount == nil || *collabItem.UnreadCount != 2 || collabItem.NotificationCount == nil || *collabItem.NotificationCount != 2 {
		t.Fatalf("unexpected collaboration group counts: unread=%v total=%v", collabItem.UnreadCount, collabItem.NotificationCount)
	}
	if collabItem.Notification == nil || !collabItem.Notification.CanOpen || collabItem.WorkspaceName == nil || *collabItem.WorkspaceName != "External Collab WS" {
		t.Fatalf("unexpected collaboration notification projection: %+v", collabItem)
	}

	// Verify workspace B item metadata & explicit null pending_*_id JSON keys.
	ws2Item := resp.Items[3]
	if ws2Item.WorkspaceName == nil || *ws2Item.WorkspaceName != "Actionable Workspace Two" || ws2Item.WorkspaceSlug == nil || *ws2Item.WorkspaceSlug != ws2Slug {
		t.Fatalf("unexpected workspace B metadata: name=%v slug=%v", ws2Item.WorkspaceName, ws2Item.WorkspaceSlug)
	}
	if ws2Item.Item == nil || ws2Item.Item.PendingCodeReviewTaskID == nil || *ws2Item.Item.PendingCodeReviewTaskID != reviewTask || ws2Item.Item.PendingCodeReviewFiles != 3 {
		t.Fatalf("unexpected workspace B code review projection: %+v", ws2Item.Item)
	}
	var rawBody struct {
		Items []map[string]any `json:"items"`
	}
	if err := json.Unmarshal(raw.Body.Bytes(), &rawBody); err != nil {
		t.Fatalf("unmarshal raw body: %v", err)
	}
	ws2RawItem, ok := rawBody.Items[3]["item"].(map[string]any)
	if !ok {
		t.Fatalf("missing raw item object on workspace row: %+v", rawBody.Items[3])
	}
	for _, key := range []string{"pending_code_review_task_id", "pending_fork_root_task_id", "pending_approval_id"} {
		if _, exists := ws2RawItem[key]; !exists {
			t.Fatalf("expected explicit JSON key %q on actionable workspace item, got keys %v", key, ws2RawItem)
		}
	}

	// Verify query validation rejects unexpected query parameters.
	testutil.Call(t, testHandler.GetUnifiedActionableInbox, inboxAccountRequest(reader, "/api/me/inbox/actionable?unexpected=1")).Want(400)

	// Verify GET /api/me/inbox-entry preserves entry_version=1 and returns accurate account + source counts.
	var entry struct {
		EntryVersion  int                                                                `json:"entry_version"`
		EvaluatedAt   string                                                             `json:"evaluated_at"`
		Account       service.AccountInboxEntrySummary                                   `json:"account"`
		Workspace     workspaceInboxEntryResponse                                        `json:"workspace"`
		Collaboration service.InboxEntrySource[service.CollaborationInboxEntryCandidate] `json:"collaboration"`
	}
	testutil.Call(t, testHandler.GetUnifiedInboxEntry, inboxAccountRequest(reader, "/api/me/inbox-entry?workspace_id="+testWorkspaceID)).Want(200).JSON(&entry)
	if entry.EntryVersion != 1 {
		t.Fatalf("expected entry_version=1, got %d", entry.EntryVersion)
	}
	if entry.Workspace.ActionRequiredCount != 2 {
		t.Fatalf("expected workspace1 action_required_count=2, got %d", entry.Workspace.ActionRequiredCount)
	}
	if entry.Collaboration.ActionRequiredCount != 1 {
		t.Fatalf("expected collaboration action_required_count=1, got %d", entry.Collaboration.ActionRequiredCount)
	}
	if entry.Account.AllWorkspacesActionRequiredCount != 3 || entry.Account.ActionRequiredCount != 4 {
		t.Fatalf("unexpected account action_required counts: %+v", entry.Account)
	}
	// Unread across all accessible workspaces:
	// WS1: pinnedQuickCreate, blockedIssue, doneIssue, ordinaryIssue (4)
	// WS2: reviewIssue (1; resolvedReviewIssue is read=true)
	// Revoked WS excluded! Total workspace unread = 5.
	// Collaboration unread: collabIssue(2) + deniedCollabIssue(1) + doneCollabIssue(1) = 4.
	if entry.Account.AllWorkspacesUnreadCount != 5 || entry.Account.UnreadCount != 5+entry.Collaboration.UnreadCount {
		t.Fatalf("unexpected account unread counts: account=%+v collabUnread=%d", entry.Account, entry.Collaboration.UnreadCount)
	}

	// Account-only /api/me/inbox-entry (no workspace_id) reports workspace.action_required_count=0 while preserving account totals.
	var accountOnly struct {
		EntryVersion  int                                                                `json:"entry_version"`
		Account       service.AccountInboxEntrySummary                                   `json:"account"`
		Workspace     workspaceInboxEntryResponse                                        `json:"workspace"`
		Collaboration service.InboxEntrySource[service.CollaborationInboxEntryCandidate] `json:"collaboration"`
	}
	testutil.Call(t, testHandler.GetUnifiedInboxEntry, inboxAccountRequest(reader, "/api/me/inbox-entry")).Want(200).JSON(&accountOnly)
	if accountOnly.EntryVersion != 1 || accountOnly.Workspace.Status != "not_applicable" || accountOnly.Workspace.ActionRequiredCount != 0 {
		t.Fatalf("unexpected account-only workspace block: %+v", accountOnly.Workspace)
	}
	if accountOnly.Account.ActionRequiredCount != 4 || accountOnly.Account.AllWorkspacesActionRequiredCount != 3 || accountOnly.Account.AllWorkspacesUnreadCount != 5 {
		t.Fatalf("unexpected account-only summary: %+v", accountOnly.Account)
	}
}

func TestUnifiedActionableInboxDeduplicatesCrossSourceIssue(t *testing.T) {
	reader := dbfx.User(t, "Cross-source reader", "cross-source-"+uuid.NewString()+"@example.test")
	dbfx.Member(t, testWorkspaceID, reader, "member")

	base := time.Now().UTC().Truncate(time.Second).Add(-30 * time.Minute)
	sharedIssue := dbfx.Issue(t, "Dual-source actionable issue", testutil.Cols{
		"workspace_id":  testWorkspaceID,
		"status":        "blocked",
		"assignee_type": "member",
		"assignee_id":   reader,
	})
	// 1. Actionable in workspace inbox_item.
	dbfx.Insert(t, "inbox_item", testutil.Cols{
		"workspace_id":   testWorkspaceID,
		"recipient_type": "member",
		"recipient_id":   reader,
		"type":           "status_changed",
		"issue_id":       sharedIssue,
		"title":          "Dual-source actionable issue",
		"created_at":     base,
	})
	// 2. Also actionable in collaboration_notification for the exact same issue_id.
	dbfx.InsertNoID(t, "issue_participant", testutil.Cols{
		"issue_id": sharedIssue,
		"user_id":  reader,
	}, "issue_id=$1 AND user_id=$2", sharedIssue, reader)
	dbfx.Insert(t, "collaboration_notification", testutil.Cols{
		"recipient_user_id": reader,
		"issue_id":          sharedIssue,
		"event_seq":         1,
		"kind":              "ai_failed",
		"source_kind":       "issue",
		"created_at":        base.Add(5 * time.Minute),
	})

	var actionable unifiedActionableInboxHTTPResponse
	testutil.Call(t, testHandler.GetUnifiedActionableInbox, inboxAccountRequest(reader, "/api/me/inbox/actionable")).Want(200).JSON(&actionable)
	if actionable.TotalActionRequired != 1 {
		t.Fatalf("expected deduplicated total_action_required=1, got %d (items=%+v)", actionable.TotalActionRequired, actionable.Items)
	}
	if len(actionable.Items) != 1 {
		t.Fatalf("expected 1 deduplicated item, got %d (%+v)", len(actionable.Items), actionable.Items)
	}
	if actionable.Items[0].Source != "workspace" {
		t.Fatalf("expected workspace item to take precedence over collaboration duplicate, got source=%q", actionable.Items[0].Source)
	}

	var entry struct {
		Account       service.AccountInboxEntrySummary                                   `json:"account"`
		Workspace     workspaceInboxEntryResponse                                        `json:"workspace"`
		Collaboration service.InboxEntrySource[service.CollaborationInboxEntryCandidate] `json:"collaboration"`
	}
	testutil.Call(t, testHandler.GetUnifiedInboxEntry, inboxAccountRequest(reader, "/api/me/inbox-entry?workspace_id="+testWorkspaceID)).Want(200).JSON(&entry)
	if entry.Workspace.ActionRequiredCount != 1 {
		t.Fatalf("expected workspace action_required_count=1, got %d", entry.Workspace.ActionRequiredCount)
	}
	if entry.Collaboration.ActionRequiredCount != 1 {
		t.Fatalf("expected collaboration source action_required_count=1, got %d", entry.Collaboration.ActionRequiredCount)
	}
	if entry.Account.ActionRequiredCount != 1 {
		t.Fatalf("expected deduplicated account action_required_count=1, got %d", entry.Account.ActionRequiredCount)
	}
}
