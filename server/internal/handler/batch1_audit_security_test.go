package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/daemonws"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// Item 1: Cross-tenant & unscoped WS task:stream_delta injection must be rejected.
func TestHandleDaemonWSTaskStreamDelta_RejectsCrossTenantAndUnscoped(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database not available")
	}

	rtID := handlerTestRuntimeID(t)
	agentID := dbfx.Agent(t, "Stream Guard Agent", rtID)
	issueID := dbfx.Issue(t, "Stream Guard Issue")
	taskID := dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id": rtID,
		"issue_id":   issueID,
	})

	var mu sync.Mutex
	var published []events.Event
	testHandler.Bus.Subscribe(protocol.EventTaskStreamDelta, func(e events.Event) {
		if e.TaskID != taskID {
			return
		}
		mu.Lock()
		published = append(published, e)
		mu.Unlock()
	})

	payload := protocol.TaskStreamDeltaPayload{
		TaskID:  taskID,
		Seq:     1,
		Type:    "text",
		Content: "forged output",
	}

	// 1. Empty workspace + empty runtime_ids (unscoped JWT/PAT WS connection)
	testHandler.HandleDaemonWSTaskStreamDelta(context.Background(), daemonws.ClientIdentity{
		UserID: testUserID,
	}, payload)

	// 2. Wrong workspace
	testHandler.HandleDaemonWSTaskStreamDelta(context.Background(), daemonws.ClientIdentity{
		UserID:      testUserID,
		WorkspaceID: uuid.NewString(),
		RuntimeIDs:  []string{rtID},
	}, payload)

	// 3. Matching workspace, empty RuntimeIDs
	testHandler.HandleDaemonWSTaskStreamDelta(context.Background(), daemonws.ClientIdentity{
		UserID:      testUserID,
		WorkspaceID: testWorkspaceID,
	}, payload)

	// 4. Matching workspace, wrong RuntimeIDs
	testHandler.HandleDaemonWSTaskStreamDelta(context.Background(), daemonws.ClientIdentity{
		UserID:      testUserID,
		WorkspaceID: testWorkspaceID,
		RuntimeIDs:  []string{uuid.NewString()},
	}, payload)

	mu.Lock()
	if len(published) != 0 {
		t.Fatalf("expected 0 broadcasted deltas for unauthorized identities, got %d", len(published))
	}
	mu.Unlock()

	// 5. Authorized workspace + matching runtime succeeds
	testHandler.HandleDaemonWSTaskStreamDelta(context.Background(), daemonws.ClientIdentity{
		UserID:       testUserID,
		WorkspaceID:  testWorkspaceID,
		WorkspaceIDs: []string{testWorkspaceID},
		RuntimeIDs:   []string{rtID},
	}, payload)

	mu.Lock()
	defer mu.Unlock()
	if len(published) != 1 {
		t.Fatalf("expected 1 broadcasted delta for authorized identity, got %d", len(published))
	}
}

// Item 2: RetryPersonalKnowledgeDistillationJob must re-run authorizeDistillSource
// so demoted/privatized sources cannot be retried into distillation.
func TestRetryPersonalKnowledgeDistillationJob_ReauthorizesSource(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()

	ownerID := testUserID
	memberID := dbfx.User(t, "Distill Member", "distill-member-"+uuid.NewString()[:8]+"@test.local")
	dbfx.Member(t, testWorkspaceID, memberID, "member")

	// Create a private agent owned by ownerID (not shared with memberID) and a chat session.
	rtID := handlerTestRuntimeID(t)
	privateAgentID := dbfx.Agent(t, "Private Distill Agent", rtID, testutil.Cols{
		"owner_id":        ownerID,
		"visibility":      "private",
		"permission_mode": "private",
	})
	sessionID := dbfx.Insert(t, "chat_session", testutil.Cols{
		"workspace_id": testWorkspaceID,
		"agent_id":     privateAgentID,
		"creator_id":   memberID,
		"title":        "Old Chat Before Privatization",
	})
	dbfx.Insert(t, "chat_message", testutil.Cols{
		"chat_session_id": sessionID,
		"role":            "user",
		"content":         "Discuss deployment steps in detail so there is enough content.",
	})

	// Seed a failed distillation job belonging to memberID referencing that session.
	jobID := dbfx.Insert(t, "knowledge_distillation_job", testutil.Cols{
		"owner_user_id":       memberID,
		"source_type":         service.KnowledgeSourceChat,
		"source_workspace_id": testWorkspaceID,
		"source_ref_id":       sessionID,
		"source_fingerprint":  "fp-" + uuid.NewString()[:8],
		"trigger_mode":        "auto",
		"status":              "failed",
	})

	req := knowledgeRequest(http.MethodPost, "/api/me/knowledge/distillation-jobs/"+jobID+"/retry", memberID, nil)
	req = withURLParam(req, "id", jobID)
	testutil.Call(t, testHandler.RetryPersonalKnowledgeDistillationJob, req).Want(http.StatusForbidden)

	// Confirm job status remains failed (was NOT re-queued).
	var status string
	if err := testPool.QueryRow(ctx, `SELECT status FROM knowledge_distillation_job WHERE id = $1`, jobID).Scan(&status); err != nil {
		t.Fatalf("query job status: %v", err)
	}
	if status != "failed" {
		t.Fatalf("job status = %q, want failed", status)
	}
}

// Item 3: Agent approvals enforce private agent visibility on List/Get/Create
// and R53 collaboration isolation on issue-linked approvals.
func TestAgentApprovals_EnforcePrivateAgentVisibilityAndCreatePermission(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database not available")
	}

	rtID := handlerTestRuntimeID(t)
	aliceID := dbfx.User(t, "Approval Alice", "approval-alice-"+uuid.NewString()[:8]+"@test.local")
	bobID := dbfx.User(t, "Approval Bob", "approval-bob-"+uuid.NewString()[:8]+"@test.local")
	dbfx.Member(t, testWorkspaceID, aliceID, "member")
	dbfx.Member(t, testWorkspaceID, bobID, "member")

	privateAgentID := dbfx.Agent(t, "Alice Private Agent", rtID, testutil.Cols{
		"owner_id":        aliceID,
		"visibility":      "private",
		"permission_mode": "private",
		"autonomy_level":  "operator",
	})
	taskID := createHandlerTestTaskForAgent(t, privateAgentID)
	approval := fileApproval(t, privateAgentID, taskID, "production_release")

	asMemberReq := func(method, path, uid string, body any) *http.Request {
		req := testutil.JSONRequest(method, path, body)
		req.Header.Set("X-User-ID", uid)
		req.Header.Set("X-Workspace-ID", testWorkspaceID)
		req = req.WithContext(auth.WithAuthenticatedPrincipal(req.Context(), auth.AuthenticatedPrincipal{
			UserID: uid,
			Kind:   auth.CredentialJWT,
		}))
		return req
	}

	// Bob (ordinary member) cannot Get Alice's private agent approval.
	testutil.Call(t, testHandler.GetAgentApproval,
		withURLParam(asMemberReq(http.MethodGet, "/api/agent-approvals/"+approval.ID, bobID, nil), "approvalId", approval.ID),
	).Want(http.StatusForbidden)

	// Bob's ListAgentApprovals excludes Alice's private agent approval.
	var bobList struct {
		Approvals []AgentApprovalResponse `json:"approvals"`
	}
	testutil.Call(t, testHandler.ListAgentApprovals,
		asMemberReq(http.MethodGet, "/api/agent-approvals?status=pending", bobID, nil),
	).Want(http.StatusOK).JSON(&bobList)
	for _, item := range bobList.Approvals {
		if item.ID == approval.ID {
			t.Fatalf("Bob listed Alice's private agent approval %s", approval.ID)
		}
	}

	// Alice (agent owner) CAN Get and List her own private agent approval.
	testutil.Call(t, testHandler.GetAgentApproval,
		withURLParam(asMemberReq(http.MethodGet, "/api/agent-approvals/"+approval.ID, aliceID, nil), "approvalId", approval.ID),
	).Want(http.StatusOK)

	// Bob cannot file a spoofed approval request against Alice's private agent.
	testutil.Call(t, testHandler.CreateAgentApproval,
		asMemberReq(http.MethodPost, "/api/agent-approvals", bobID, map[string]any{
			"agent_id":   privateAgentID,
			"risk_class": "production_release",
			"summary":    "Spoofed approval from Bob",
		}),
	).Want(http.StatusForbidden)
}

// Item 4: Another member editing Alice's issue description must not expand
// Alice's private mention://knowledge/<uuid> when Alice triggers a task.
func TestIssueDescriptionSpoofedKnowledgeMentionNotExpanded(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()

	aliceID := dbfx.User(t, "KB Alice", "kb-alice-"+uuid.NewString()[:8]+"@test.local")
	bobID := dbfx.User(t, "KB Bob", "kb-bob-"+uuid.NewString()[:8]+"@test.local")
	dbfx.Member(t, testWorkspaceID, aliceID, "member")
	dbfx.Member(t, testWorkspaceID, bobID, "member")

	// Alice creates a private active knowledge document.
	doc, err := testHandler.PersonalKnowledgeService.CreateDocument(ctx, service.CreateDocumentInput{
		OwnerUserID: parseUUID(aliceID),
		Kind:        service.KnowledgeKindNote,
		Title:       "Alice Secret Note",
		Content:     "Top secret runbook content only for Alice.",
		Status:      service.KnowledgeStatusActive,
	})
	if err != nil {
		t.Fatalf("CreateDocument: %v", err)
	}
	docID := uuidToString(doc.ID)

	asUser := func(method, path, uid string, body any) *http.Request {
		req := testutil.JSONRequest(method, path, body)
		req.Header.Set("X-User-ID", uid)
		req.Header.Set("X-Workspace-ID", testWorkspaceID)
		req = req.WithContext(auth.WithAuthenticatedPrincipal(req.Context(), auth.AuthenticatedPrincipal{
			UserID: uid,
			Kind:   auth.CredentialJWT,
		}))
		return req
	}

	// Alice creates an issue (creator = Alice, description_updated_by = Alice).
	var created IssueResponse
	testutil.Call(t, testHandler.CreateIssue, asUser(http.MethodPost, "/api/issues", aliceID, map[string]any{
		"title":       "Alice Issue",
		"description": "Original safe description",
	})).Want(http.StatusCreated).JSON(&created)
	t.Cleanup(func() {
		_, _ = testPool.Exec(ctx, `DELETE FROM issue WHERE id = $1`, created.ID)
	})

	// Bob edits Alice's issue description to plant Alice's knowledge UUID.
	spoofedDesc := "Look at [Secret](mention://knowledge/" + docID + ")"
	testutil.Call(t, testHandler.UpdateIssue,
		withURLParam(asUser(http.MethodPut, "/api/issues/"+created.ID, bobID, map[string]any{
			"description": spoofedDesc,
		}), "id", created.ID),
	).Want(http.StatusOK)

	// Alice triggers a task on that issue.
	rtID := handlerTestRuntimeID(t)
	agentID := dbfx.Agent(t, "KB Mention Agent", rtID)
	taskID := dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id":          rtID,
		"issue_id":            created.ID,
		"initiator_user_id":   aliceID,
		"originator_user_id":  aliceID,
		"accountable_user_id": aliceID,
		"originator_source":   "direct_human",
	})
	task, err := testHandler.Queries.GetAgentTask(ctx, parseUUID(taskID))
	if err != nil {
		t.Fatalf("GetAgentTask: %v", err)
	}

	ids := testHandler.collectInitiatorReferencedKnowledgeIDs(ctx, &task, parseUUID(testWorkspaceID), parseUUID(aliceID))
	if len(ids) != 0 {
		t.Fatalf("expected 0 expanded knowledge IDs after Bob edited Alice's issue description, got %d", len(ids))
	}

	// Once Alice herself edits the description, her own mention IS expanded.
	testutil.Call(t, testHandler.UpdateIssue,
		withURLParam(asUser(http.MethodPut, "/api/issues/"+created.ID, aliceID, map[string]any{
			"description": "Alice verified: [Secret](mention://knowledge/" + docID + ")",
		}), "id", created.ID),
	).Want(http.StatusOK)

	ids = testHandler.collectInitiatorReferencedKnowledgeIDs(ctx, &task, parseUUID(testWorkspaceID), parseUUID(aliceID))
	if len(ids) != 1 || uuidToString(ids[0]) != docID {
		t.Fatalf("expected Alice's own knowledge doc %s to expand, got %v", docID, ids)
	}
}

// Item 5: A subsequent new_comment inbox item after review_requested must not
// drop a non-creator/non-assignee member's active HITL gate from actionable inbox.
func TestActionableInbox_PreservesResponsibilityAfterNewComment(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()

	creatorID := dbfx.User(t, "Creator", "inbox-creator-"+uuid.NewString()[:8]+"@test.local")
	reviewerID := dbfx.User(t, "Reviewer", "inbox-reviewer-"+uuid.NewString()[:8]+"@test.local")
	dbfx.Member(t, testWorkspaceID, creatorID, "member")
	dbfx.Member(t, testWorkspaceID, reviewerID, "member")

	rtID := handlerTestRuntimeID(t)
	agentID := dbfx.Agent(t, "Review Inbox Agent", rtID)
	issueID := dbfx.Issue(t, "HITL Responsibility Issue", testutil.Cols{
		"creator_type": "member",
		"creator_id":   creatorID,
		"status":       "in_progress",
	})
	taskID := dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id": rtID,
		"issue_id":   issueID,
		"status":     "completed",
	})

	// Create a pending final code review with files.
	dbfx.Insert(t, "task_code_review", testutil.Cols{
		"workspace_id":       testWorkspaceID,
		"task_id":            taskID,
		"issue_id":           issueID,
		"execution_mode":     "worktree",
		"attribution_mode":   "isolated_worktree",
		"is_final":           true,
		"total_files":        2,
		"unavailable_reason": "",
		"review_status":      "pending",
		"captured_at":        time.Now().UTC(),
	})

	// Reviewer (neither creator nor assignee) receives review_requested first,
	// then a newer new_comment from the agent's completion message.
	t1 := time.Now().UTC().Add(-2 * time.Minute)
	t2 := time.Now().UTC().Add(-1 * time.Minute)
	dbfx.Insert(t, "inbox_item", testutil.Cols{
		"workspace_id":   testWorkspaceID,
		"recipient_type": "member",
		"recipient_id":   reviewerID,
		"type":           "review_requested",
		"severity":       "action_required",
		"issue_id":       issueID,
		"title":          "Review requested",
		"created_at":     t1,
	})
	dbfx.Insert(t, "inbox_item", testutil.Cols{
		"workspace_id":   testWorkspaceID,
		"recipient_type": "member",
		"recipient_id":   reviewerID,
		"type":           "new_comment",
		"severity":       "info",
		"issue_id":       issueID,
		"title":          "Agent completion comment",
		"created_at":     t2,
	})

	summary, err := testHandler.Queries.CountAccountWorkspaceInboxSummary(ctx, db.CountAccountWorkspaceInboxSummaryParams{
		ViewerID:    parseUUID(reviewerID),
		WorkspaceID: parseUUID(testWorkspaceID),
	})
	if err != nil {
		t.Fatalf("CountAccountWorkspaceInboxSummary: %v", err)
	}
	if summary.AllWorkspacesActionRequiredCount != 1 {
		t.Fatalf("AllWorkspacesActionRequiredCount = %d, want 1", summary.AllWorkspacesActionRequiredCount)
	}

	rows, err := testHandler.Queries.ListAccountActionableWorkspaceInbox(ctx, parseUUID(reviewerID))
	if err != nil {
		t.Fatalf("ListAccountActionableWorkspaceInbox: %v", err)
	}
	found := false
	for _, r := range rows {
		if uuidToString(r.IssueID) == issueID && r.AttentionReason == "code_review" {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("expected issue %s with attention_reason=code_review in actionable list, got %+v", issueID, rows)
	}
}

// Item 7: Concurrent SubmitTaskCodeReview must not double-dispatch inline comments,
// and mismatched repo_path must be rejected with 400.
func TestTaskCodeReview_ConcurrentSubmitClaimsOnceAndRejectsUnknownRepoPath(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()
	f := newTaskCodeReviewFixture(t)

	reposJSON, _ := json.Marshal([]protocol.TaskCodeReviewRepoSummary{
		{
			RepoPath:   "svc",
			GitBranch:  "feat/valid",
			BaseBranch: "main",
			RemoteURL:  "https://github.com/acme/svc.git",
		},
	})
	dbfx.Insert(t, "task_code_review", testutil.Cols{
		"workspace_id":       testWorkspaceID,
		"task_id":            f.taskID,
		"issue_id":           f.issueID,
		"execution_mode":     "worktree",
		"attribution_mode":   "isolated_worktree",
		"git_branch":         "feat/valid",
		"base_branch":        "main",
		"remote_url":         "https://github.com/acme/svc.git",
		"repos":              reposJSON,
		"is_final":           true,
		"total_files":        1,
		"unavailable_reason": "",
		"review_status":      "pending",
		"captured_at":        time.Now().UTC(),
	})

	// 7b: Unrecognized repo_path must return 400 Bad Request on both PR context and PR create.
	prCtxReq := withURLParam(newRequest(http.MethodGet, "/api/tasks/"+f.taskID+"/code-review/pr-context?repo_path=../../evil", nil), "taskId", f.taskID)
	testutil.Call(t, testHandler.GetTaskCodeReviewPRContext, prCtxReq).Want(http.StatusBadRequest)

	prCreateReq := withURLParam(newRequest(http.MethodPost, "/api/tasks/"+f.taskID+"/code-review/pr", map[string]any{
		"title":       "Valid PR Title",
		"repo_path":   "../../evil",
		"push_branch": true,
	}), "taskId", f.taskID)
	testutil.Call(t, testHandler.CreateOrUpdateTaskCodeReviewPR, prCreateReq).Want(http.StatusBadRequest)

	// 7a: Concurrent SubmitTaskCodeReview with one open inline comment claims it only once.
	commentID := dbfx.Insert(t, "task_code_review_comment", testutil.Cols{
		"workspace_id": testWorkspaceID,
		"task_id":      f.taskID,
		"review_id":    func() string {
			var rid string
			_ = testPool.QueryRow(ctx, `SELECT id FROM task_code_review WHERE task_id = $1`, f.taskID).Scan(&rid)
			return rid
		}(),
		"author_id":    testUserID,
		"file_path":    "main.go",
		"line_number":  10,
		"side":         "new",
		"content":      "Please fix race",
		"status":       "open",
	})
	t.Cleanup(func() {
		_, _ = testPool.Exec(ctx, `DELETE FROM task_code_review_submission WHERE task_id = $1`, f.taskID)
		_, _ = testPool.Exec(ctx, `DELETE FROM task_code_review_comment WHERE id = $1`, commentID)
		_, _ = testPool.Exec(ctx, `DELETE FROM comment WHERE issue_id = $1`, f.issueID)
	})

	start := make(chan struct{})
	codes := make([]int, 2)
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-start
			req := withURLParam(newRequest(http.MethodPost, "/api/tasks/"+f.taskID+"/code-review/submit", map[string]any{
				"verdict":           protocol.CodeReviewStatusChangesRequested,
				"comment_ids":       []string{commentID},
				"dispatch_to_agent": true,
			}), "taskId", f.taskID)
			rec := httptest.NewRecorder()
			testHandler.SubmitTaskCodeReview(rec, req)
			codes[idx] = rec.Code
		}(i)
	}
	close(start)
	wg.Wait()

	createdCount := 0
	rejectedCount := 0
	for _, c := range codes {
		switch c {
		case http.StatusCreated:
			createdCount++
		case http.StatusBadRequest, http.StatusConflict:
			rejectedCount++
		}
	}
	if createdCount != 1 || rejectedCount != 1 {
		t.Fatalf("expected exactly 1 created + 1 rejected on concurrent review submit, got codes=%v", codes)
	}

	var issueCommentCount int
	if err := testPool.QueryRow(ctx, `SELECT COUNT(*) FROM comment WHERE issue_id = $1`, f.issueID).Scan(&issueCommentCount); err != nil {
		t.Fatalf("count issue comments: %v", err)
	}
	if issueCommentCount != 1 {
		t.Fatalf("expected 1 issue comment dispatched, got %d", issueCommentCount)
	}
}
