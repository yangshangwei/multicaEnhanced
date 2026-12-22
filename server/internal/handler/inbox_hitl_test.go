package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func listTestInboxItems(t *testing.T) []InboxItemResponse {
	t.Helper()
	var items []InboxItemResponse
	testutil.Call(t, inboxWorkspaceHandler(testHandler.ListInbox), inboxRequest(http.MethodGet, "/api/inbox", testWorkspaceID)).Want(http.StatusOK).JSON(&items)
	return items
}

func TestReportTaskCodeReviewDeliversInboxAndProjectsLiveGate(t *testing.T) {
	f := newTaskCodeReviewFixture(t)
	ctx := context.Background()

	// Make testUserID the accountable human for the task.
	dbfx.Exec(t, `UPDATE agent_task_queue SET accountable_user_id = $1 WHERE id = $2`, testUserID, f.taskID)
	t.Cleanup(func() {
		_, _ = testPool.Exec(ctx, `DELETE FROM inbox_critical_source WHERE workspace_id = $1 AND group_id = $2`, testWorkspaceID, f.issueID)
		_, _ = testPool.Exec(ctx, `DELETE FROM inbox_snooze WHERE workspace_id = $1 AND group_id = $2`, testWorkspaceID, f.issueID)
		_, _ = testPool.Exec(ctx, `DELETE FROM inbox_item WHERE workspace_id = $1 AND issue_id = $2`, testWorkspaceID, f.issueID)
	})

	// Seed an inbox item and snooze the issue group so we verify wake-up.
	seedID := dbfx.Insert(t, "inbox_item", testutil.Cols{
		"workspace_id":   testWorkspaceID,
		"recipient_type": "member",
		"recipient_id":   testUserID,
		"type":           "new_comment",
		"severity":       "info",
		"issue_id":       f.issueID,
		"title":          "Seed comment",
	})
	var snoozeReceipt InboxSnoozeReceipt
	snoozeReq := testutil.WithURLParams(
		newRequest(http.MethodPost, "/api/inbox/"+seedID+"/snooze", map[string]any{
			"snoozed_until":     time.Now().UTC().Add(time.Hour).Format(time.RFC3339Nano),
			"expected_revision": 0,
		}),
		"id", seedID,
	)
	testutil.Call(t, testHandler.SnoozeInboxItem, snoozeReq).Want(http.StatusOK).JSON(&snoozeReceipt)

	// Report final code review with pending changes.
	reportBody := protocol.TaskCodeReviewReport{
		ExecutionMode:   "worktree",
		AttributionMode: "isolated_worktree",
		IsFinal:         true,
		SnapshotSeq:     1,
		TotalFiles:      2,
		TotalAdditions:  15,
		TotalDeletions:  4,
		Files: []protocol.TaskCodeReviewFileReport{
			{Path: "a.go", Status: "modified", Additions: 10, Deletions: 2, Patch: "@@ -1 +1 @@"},
			{Path: "b.go", Status: "added", Additions: 5, Deletions: 2, Patch: "@@ -0,0 +1 @@"},
		},
	}
	f.report(t, reportBody).Want(http.StatusOK)

	// Verify review_requested inbox item was created and woke the snoozed group.
	items := listTestInboxItems(t)
	var found *InboxItemResponse
	for i := range items {
		if items[i].IssueID != nil && *items[i].IssueID == f.issueID && items[i].Type == "review_requested" {
			found = &items[i]
			break
		}
	}
	if found == nil {
		t.Fatalf("expected review_requested inbox item for issue %s, got %d items", f.issueID, len(items))
	}
	if found.Severity != "action_required" {
		t.Fatalf("severity = %q, want action_required", found.Severity)
	}
	if found.SnoozedUntil != nil {
		t.Fatalf("expected snooze to be cleared, got snoozed_until=%v", *found.SnoozedUntil)
	}
	if found.PendingCodeReviewTaskID == nil || *found.PendingCodeReviewTaskID != f.taskID {
		t.Fatalf("pending_code_review_task_id = %v, want %s", found.PendingCodeReviewTaskID, f.taskID)
	}
	if found.PendingCodeReviewFiles != 2 || found.PendingCodeReviewAdditions != 15 || found.PendingCodeReviewDeletions != 4 {
		t.Fatalf("unexpected code review stats: files=%d +%d -%d", found.PendingCodeReviewFiles, found.PendingCodeReviewAdditions, found.PendingCodeReviewDeletions)
	}
	// Verify every value in details JSON is a string (mobile Record<string, string> contract).
	var rawDetails []byte
	dbfx.QueryRow(t, `SELECT details FROM inbox_item WHERE id = $1`, found.ID).Scan(&rawDetails)
	var detailsMap map[string]any
	if err := json.Unmarshal(rawDetails, &detailsMap); err != nil {
		t.Fatalf("unmarshal review_requested details: %v", err)
	}
	if gotFiles, ok := detailsMap["total_files"].(string); !ok || gotFiles != "2" {
		t.Fatalf("details.total_files = %#v (%T), want string \"2\"", detailsMap["total_files"], detailsMap["total_files"])
	}
	for k, v := range detailsMap {
		if _, ok := v.(string); !ok {
			t.Fatalf("details[%q] = %#v (%T), want string", k, v, v)
		}
	}

	// Idempotent re-report must not create duplicate review_requested rows.
	f.report(t, reportBody).Want(http.StatusOK)
	if count := dbfx.Count(t,
		`SELECT COUNT(*) FROM inbox_item WHERE workspace_id = $1 AND issue_id = $2 AND type = 'review_requested'`,
		testWorkspaceID, f.issueID); count != 1 {
		t.Fatalf("expected 1 review_requested inbox item after re-report, got %d", count)
	}

	// Approving the code review clears the live projection immediately.
	dbfx.Exec(t, `UPDATE task_code_review SET review_status = 'approved' WHERE task_id = $1`, f.taskID)
	afterApprove := listTestInboxItems(t)
	for _, item := range afterApprove {
		if item.ID == found.ID {
			if item.PendingCodeReviewTaskID != nil || item.PendingCodeReviewFiles != 0 {
				t.Fatalf("expected pending code review projection to clear after approval, got task=%v files=%d", item.PendingCodeReviewTaskID, item.PendingCodeReviewFiles)
			}
		}
	}
}

func TestAgentApprovalDeliversInboxBroadcastsAndAutoClears(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database test environment not initialized")
	}
	ctx := context.Background()
	agentID, taskID := approvalTestAgent(t, "HITL Approval Agent", "operator")
	issueID := dbfx.Issue(t, "Approval linked issue", testutil.Cols{
		"assignee_type": "agent",
		"assignee_id":   agentID,
	})
	t.Cleanup(func() {
		_, _ = testPool.Exec(ctx, `DELETE FROM inbox_critical_source WHERE workspace_id = $1 AND notification_type = 'agent_approval_required'`, testWorkspaceID)
		_, _ = testPool.Exec(ctx, `DELETE FROM inbox_snooze WHERE workspace_id = $1 AND group_id = $2`, testWorkspaceID, issueID)
		_, _ = testPool.Exec(ctx, `DELETE FROM inbox_item WHERE workspace_id = $1 AND type = 'agent_approval_required'`, testWorkspaceID)
	})

	var mu sync.Mutex
	var approvalEvents []events.Event
	var inboxUpdatedEvents []events.Event
	testHandler.Bus.Subscribe(protocol.EventApprovalUpdated, func(e events.Event) {
		payload, ok := e.Payload.(map[string]any)
		if !ok || payload["agent_id"] != agentID {
			return
		}
		mu.Lock()
		approvalEvents = append(approvalEvents, e)
		mu.Unlock()
	})
	testHandler.Bus.Subscribe(protocol.EventInboxUpdated, func(e events.Event) {
		payload, ok := e.Payload.(map[string]any)
		if !ok || payload["reason"] != "approval_resolved" {
			return
		}
		mu.Lock()
		inboxUpdatedEvents = append(inboxUpdatedEvents, e)
		mu.Unlock()
	})

	// 1. Issue-linked approval: creates inbox item, projects pending_approval_id, clears on decide.
	var linked AgentApprovalResponse
	createReq := asAgent(newRequest(http.MethodPost, "/api/agent-approvals", map[string]any{
		"issue_id":   issueID,
		"risk_class": "production_release",
		"summary":    "Release v2.0",
		"plan":       "Run deploy",
	}), agentID, taskID)
	testutil.Call(t, testHandler.CreateAgentApproval, createReq).Want(http.StatusCreated).JSON(&linked)
	t.Cleanup(func() {
		_, _ = testPool.Exec(ctx, `DELETE FROM agent_approval_request WHERE id = $1`, linked.ID)
	})

	items := listTestInboxItems(t)
	var linkedItem *InboxItemResponse
	for i := range items {
		if items[i].Type == "agent_approval_required" && items[i].IssueID != nil && *items[i].IssueID == issueID {
			linkedItem = &items[i]
			break
		}
	}
	if linkedItem == nil {
		t.Fatalf("expected agent_approval_required inbox item for issue %s", issueID)
	}
	if linkedItem.PendingApprovalID == nil || *linkedItem.PendingApprovalID != linked.ID {
		t.Fatalf("pending_approval_id = %v, want %s", linkedItem.PendingApprovalID, linked.ID)
	}
	if linkedItem.PendingApprovalRiskClass == nil || *linkedItem.PendingApprovalRiskClass != "production_release" {
		t.Fatalf("pending_approval_risk_class = %v, want production_release", linkedItem.PendingApprovalRiskClass)
	}
	if linkedItem.PendingApprovalSummary == nil || *linkedItem.PendingApprovalSummary != "Release v2.0" {
		t.Fatalf("pending_approval_summary = %v, want Release v2.0", linkedItem.PendingApprovalSummary)
	}

	// Decide approval -> clears live projection and emits approval:updated.
	decideReq := testutil.WithURLParams(
		newRequest(http.MethodPost, "/api/agent-approvals/"+linked.ID+"/decide", map[string]any{
			"decision": "approve",
			"note":     "LGTM",
		}),
		"approvalId", linked.ID,
	)
	testutil.Call(t, testHandler.DecideAgentApproval, decideReq).Want(http.StatusOK)

	for _, item := range listTestInboxItems(t) {
		if item.ID == linkedItem.ID && item.PendingApprovalID != nil {
			t.Fatalf("expected pending_approval_id to clear after decision, got %s", *item.PendingApprovalID)
		}
	}

	// 2. Issue-less approval: projects via details->>'approval_id' and clears on cancel.
	var issueless AgentApprovalResponse
	createIssuelessReq := asAgent(newRequest(http.MethodPost, "/api/agent-approvals", map[string]any{
		"risk_class": "secret_access",
		"summary":    "Rotate staging key",
	}), agentID, taskID)
	testutil.Call(t, testHandler.CreateAgentApproval, createIssuelessReq).Want(http.StatusCreated).JSON(&issueless)
	t.Cleanup(func() {
		_, _ = testPool.Exec(ctx, `DELETE FROM agent_approval_request WHERE id = $1`, issueless.ID)
	})

	var issuelessItem *InboxItemResponse
	for i, item := range listTestInboxItems(t) {
		if item.Type == "agent_approval_required" && item.IssueID == nil && item.PendingApprovalID != nil && *item.PendingApprovalID == issueless.ID {
			copyItem := item
			issuelessItem = &copyItem
			_ = i
			break
		}
	}
	if issuelessItem == nil {
		t.Fatalf("expected issue-less agent_approval_required item with pending_approval_id=%s", issueless.ID)
	}

	cancelReq := testutil.WithURLParams(
		newRequest(http.MethodPost, "/api/agent-approvals/"+issueless.ID+"/cancel", nil),
		"approvalId", issueless.ID,
	)
	testutil.Call(t, testHandler.CancelAgentApproval, cancelReq).Want(http.StatusOK)

	for _, item := range listTestInboxItems(t) {
		if item.ID == issuelessItem.ID && item.PendingApprovalID != nil {
			t.Fatalf("expected issue-less pending_approval_id to clear after cancel, got %s", *item.PendingApprovalID)
		}
	}

	mu.Lock()
	eventCount := len(approvalEvents)
	for _, ev := range approvalEvents {
		payload, _ := ev.Payload.(map[string]any)
		if payload["workspace_id"] != testWorkspaceID {
			mu.Unlock()
			t.Fatalf("approval:updated missing workspace_id=%s, got %v", testWorkspaceID, payload["workspace_id"])
		}
	}
	resolvedNotifications := len(inboxUpdatedEvents)
	for _, ev := range inboxUpdatedEvents {
		payload, _ := ev.Payload.(map[string]any)
		if payload["workspace_id"] != testWorkspaceID || payload["recipient_id"] == "" {
			mu.Unlock()
			t.Fatalf("inbox:updated missing workspace_id or recipient_id: %v", payload)
		}
	}
	mu.Unlock()
	if eventCount < 4 {
		t.Fatalf("expected at least 4 approval:updated events (2 create + decide + cancel), got %d", eventCount)
	}
	if resolvedNotifications < 2 {
		t.Fatalf("expected at least 2 user-scoped inbox:updated events for decide + cancel, got %d", resolvedNotifications)
	}
}

func TestInboxLiveProjectionsForkAndTriage(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database test environment not initialized")
	}
	ctx := context.Background()
	runtimeID := handlerTestRuntimeID(t)
	agentID := createHandlerTestAgent(t, "Fork Triage Agent", nil)
	issueID := dbfx.Issue(t, "Fork and triage projection issue", testutil.Cols{
		"assignee_type":    "agent",
		"assignee_id":      agentID,
		"admission_status": "pending",
	})
	t.Cleanup(func() {
		_, _ = testPool.Exec(ctx, `DELETE FROM issue_triage WHERE issue_id = $1`, issueID)
		_, _ = testPool.Exec(ctx, `DELETE FROM inbox_item WHERE workspace_id = $1 AND issue_id = $2`, testWorkspaceID, issueID)
	})

	inboxID := dbfx.Insert(t, "inbox_item", testutil.Cols{
		"workspace_id":   testWorkspaceID,
		"recipient_type": "member",
		"recipient_id":   testUserID,
		"type":           "triage",
		"severity":       "info",
		"issue_id":       issueID,
		"title":          "Triage and fork target",
	})
	dbfx.Exec(t, `INSERT INTO issue_triage (issue_id, workspace_id, reviewer_id) VALUES ($1, $2, $3)`, issueID, testWorkspaceID, testUserID)

	rootTaskID := dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id":            runtimeID,
		"issue_id":              issueID,
		"status":                "completed",
		"branch_adoption_state": "candidate",
	})
	dbfx.Exec(t, `UPDATE agent_task_queue SET fork_root_task_id = $1 WHERE id = $1`, rootTaskID)
	forkTaskID := dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id":            runtimeID,
		"issue_id":              issueID,
		"status":                "completed",
		"fork_root_task_id":     rootTaskID,
		"branch_adoption_state": "candidate",
	})
	// Failed and cancelled fork candidates must never inflate pending_fork_candidate_count.
	dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id":            runtimeID,
		"issue_id":              issueID,
		"status":                "failed",
		"fork_root_task_id":     rootTaskID,
		"branch_adoption_state": "candidate",
	})
	dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id":            runtimeID,
		"issue_id":              issueID,
		"status":                "cancelled",
		"fork_root_task_id":     rootTaskID,
		"branch_adoption_state": "candidate",
	})

	var row *InboxItemResponse
	for _, item := range listTestInboxItems(t) {
		if item.ID == inboxID {
			copyItem := item
			row = &copyItem
			break
		}
	}
	if row == nil {
		t.Fatalf("expected inbox item %s in list", inboxID)
	}
	if row.PendingForkCandidateCount != 2 {
		t.Fatalf("pending_fork_candidate_count = %d, want 2", row.PendingForkCandidateCount)
	}
	if row.PendingForkRootTaskID == nil || *row.PendingForkRootTaskID != rootTaskID {
		t.Fatalf("pending_fork_root_task_id = %v, want %s", row.PendingForkRootTaskID, rootTaskID)
	}
	if !row.TriagePendingForMe {
		t.Fatalf("expected triage_pending_for_me = true")
	}

	// Adopting a branch and accepting triage immediately clears both projections.
	dbfx.Exec(t, `UPDATE agent_task_queue SET branch_adoption_state = 'adopted' WHERE id = $1`, forkTaskID)
	dbfx.Exec(t, `UPDATE agent_task_queue SET branch_adoption_state = 'archived' WHERE id = $1`, rootTaskID)
	dbfx.Exec(t, `UPDATE issue SET admission_status = 'accepted' WHERE id = $1`, issueID)

	for _, item := range listTestInboxItems(t) {
		if item.ID == inboxID {
			if item.PendingForkCandidateCount != 0 || item.PendingForkRootTaskID != nil {
				t.Fatalf("expected fork projection cleared after adoption, got count=%d root=%v", item.PendingForkCandidateCount, item.PendingForkRootTaskID)
			}
			if item.TriagePendingForMe {
				t.Fatalf("expected triage_pending_for_me = false after acceptance")
			}
		}
	}
}

func TestAgentApprovalInboxPermissionAndIssuelessDedup(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database test environment not initialized")
	}
	ctx := context.Background()

	// Create a non-admin workspace member who does NOT own the agent.
	regularMember := dbfx.User(t, "Regular Member", "regular-member-"+uuid.NewString()+"@example.test")
	dbfx.Member(t, testWorkspaceID, regularMember, "member")

	agentID, taskID := approvalTestAgent(t, "Scoped Approval Agent", "operator")
	issueID := dbfx.Issue(t, "Member created issue needing approval", testutil.Cols{
		"creator_type":  "member",
		"creator_id":    regularMember,
		"assignee_type": "member",
		"assignee_id":   regularMember,
	})
	dbfx.Exec(t, `UPDATE agent_task_queue SET originator_user_id = $1, accountable_user_id = $1 WHERE id = $2`, regularMember, taskID)

	// Give regularMember an ordinary inbox row on the same issue to verify live projection filtering.
	memberInboxID := dbfx.Insert(t, "inbox_item", testutil.Cols{
		"workspace_id":   testWorkspaceID,
		"recipient_type": "member",
		"recipient_id":   regularMember,
		"type":           "new_comment",
		"severity":       "info",
		"issue_id":       issueID,
		"title":          "Comment on issue",
	})
	t.Cleanup(func() {
		_, _ = testPool.Exec(ctx, `DELETE FROM inbox_critical_source WHERE workspace_id = $1 AND notification_type = 'agent_approval_required'`, testWorkspaceID)
		_, _ = testPool.Exec(ctx, `DELETE FROM inbox_snooze WHERE workspace_id = $1 AND recipient_id IN ($2, $3)`, testWorkspaceID, testUserID, regularMember)
		_, _ = testPool.Exec(ctx, `DELETE FROM inbox_item WHERE workspace_id = $1 AND recipient_id IN ($2, $3) AND type = 'agent_approval_required'`, testWorkspaceID, testUserID, regularMember)
	})

	// Create issue-linked approval as the agent.
	var linked AgentApprovalResponse
	createReq := asAgent(newRequest(http.MethodPost, "/api/agent-approvals", map[string]any{
		"issue_id":   issueID,
		"risk_class": "production_release",
		"summary":    "Deploy prod release",
		"plan":       "Roll out",
	}), agentID, taskID)
	testutil.Call(t, testHandler.CreateAgentApproval, createReq).Want(http.StatusCreated).JSON(&linked)
	t.Cleanup(func() {
		_, _ = testPool.Exec(ctx, `DELETE FROM agent_approval_request WHERE id = $1`, linked.ID)
	})

	// Regular member (not owner/admin/agent-owner) must NOT receive an approval notification.
	if count := dbfx.Count(t,
		`SELECT COUNT(*) FROM inbox_item WHERE workspace_id = $1 AND recipient_id = $2 AND type = 'agent_approval_required'`,
		testWorkspaceID, regularMember); count != 0 {
		t.Fatalf("non-approver member must not receive agent_approval_required notification, got count=%d", count)
	}

	// Regular member's existing inbox item on the same issue must NOT project pending_approval_id.
	var memberItems []InboxItemResponse
	memberReq := inboxRequest(http.MethodGet, "/api/inbox", testWorkspaceID)
	memberReq.Header.Set("X-User-ID", regularMember)
	testutil.Call(t, inboxWorkspaceHandler(testHandler.ListInbox), memberReq).Want(http.StatusOK).JSON(&memberItems)
	for _, item := range memberItems {
		if item.ID == memberInboxID && item.PendingApprovalID != nil {
			t.Fatalf("non-approver member must not see pending_approval_id projection, got %s", *item.PendingApprovalID)
		}
	}

	// Regular member's unified actionable inbox must NOT count the approval they cannot decide.
	var memberActionable unifiedActionableInboxHTTPResponse
	testutil.Call(t, testHandler.GetUnifiedActionableInbox, inboxAccountRequest(regularMember, "/api/me/inbox/actionable")).Want(http.StatusOK).JSON(&memberActionable)
	for _, item := range memberActionable.Items {
		if item.AttentionReason == "approval" {
			t.Fatalf("non-approver member must not receive actionable approval item: %+v", item)
		}
	}

	// Authorized approver (workspace owner / agent owner) receives and sees pending_approval_id.
	var ownerSawApproval bool
	for _, item := range listTestInboxItems(t) {
		if item.Type == "agent_approval_required" && item.PendingApprovalID != nil && *item.PendingApprovalID == linked.ID {
			ownerSawApproval = true
			break
		}
	}
	if !ownerSawApproval {
		t.Fatalf("expected authorized owner to receive pending_approval_id=%s", linked.ID)
	}

	// Issue-less approval repeated delivery must deduplicate to exactly 1 inbox row per recipient.
	var issueless AgentApprovalResponse
	createIssuelessReq := asAgent(newRequest(http.MethodPost, "/api/agent-approvals", map[string]any{
		"risk_class": "secret_access",
		"summary":    "Rotate key twice test",
	}), agentID, taskID)
	testutil.Call(t, testHandler.CreateAgentApproval, createIssuelessReq).Want(http.StatusCreated).JSON(&issueless)
	t.Cleanup(func() {
		_, _ = testPool.Exec(ctx, `DELETE FROM agent_approval_request WHERE id = $1`, issueless.ID)
	})

	approvalRow, err := testHandler.Queries.GetAgentApprovalRequest(ctx, parseUUID(issueless.ID))
	if err != nil {
		t.Fatalf("load issueless approval: %v", err)
	}
	// Replay delivery twice to ensure deterministic UUIDv5 + inbox_critical_source deduplicates cleanly.
	testHandler.deliverAgentApprovalInbox(ctx, parseUUID(testWorkspaceID), approvalRow, nil, "agent", agentID)
	testHandler.deliverAgentApprovalInbox(ctx, parseUUID(testWorkspaceID), approvalRow, nil, "agent", agentID)

	if count := dbfx.Count(t,
		`SELECT COUNT(*) FROM inbox_item WHERE workspace_id = $1 AND recipient_id = $2 AND type = 'agent_approval_required' AND details->>'approval_id' = $3`,
		testWorkspaceID, testUserID, issueless.ID); count != 1 {
		t.Fatalf("expected exactly 1 deduplicated issue-less approval inbox item, got %d", count)
	}
}
