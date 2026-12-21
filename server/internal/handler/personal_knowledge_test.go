package handler

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func knowledgeRequest(method, path, userID string, body any) *http.Request {
	req := testutil.JSONRequest(method, path, body)
	req.Header.Set("X-User-ID", userID)
	req = req.WithContext(auth.WithAuthenticatedPrincipal(req.Context(), auth.AuthenticatedPrincipal{
		UserID: userID,
		Kind:   auth.CredentialJWT,
	}))
	return req
}

func taskTokenKnowledgeRequest(method, path, runtimeOwnerID, workspaceID, taskID, agentID string) *http.Request {
	req := testutil.JSONRequest(method, path, nil)
	req.Header.Set("X-User-ID", runtimeOwnerID)
	req.Header.Set("X-Workspace-ID", workspaceID)
	req.Header.Set("X-Task-ID", taskID)
	req.Header.Set("X-Agent-ID", agentID)
	req.Header.Set("X-Actor-Source", "task_token")
	req = req.WithContext(auth.WithAuthenticatedPrincipal(req.Context(), auth.AuthenticatedPrincipal{
		UserID: runtimeOwnerID,
		Kind:   auth.CredentialTask,
	}))
	req = req.WithContext(auth.WithVerifiedTaskToken(req.Context(), db.TaskToken{
		ID:          parseUUID(uuid.NewString()),
		WorkspaceID: parseUUID(workspaceID),
		UserID:      parseUUID(runtimeOwnerID),
		TaskID:      parseUUID(taskID),
		AgentID:     parseUUID(agentID),
	}))
	return req
}

func TestPersonalKnowledgeMergeDraftPreservesTargetContentAndTitle(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database test environment not initialized")
	}
	userID := dbfx.User(t, "KB Merge Owner", "kb-merge-"+uuid.NewString()+"@example.com")
	dbfx.Cleanup(t, `DELETE FROM knowledge_document WHERE owner_user_id = $1`, userID)

	targetID := dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": userID,
		"title":         "Original Runbook Title",
		"summary":       "Original summary",
		"content":       "# Original\n\nExisting operational checklist.",
		"tags":          []string{"ops", "postgres"},
		"status":        "active",
		"origin":        "manual",
	})
	draftID := dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id":           userID,
		"title":                   "Auto Draft Title",
		"summary":                 "Auto draft summary",
		"content":                 "## New Finding\n\nAlways lock git root before push.",
		"tags":                    []string{"postgres", "git"},
		"status":                  "draft",
		"origin":                  "distill_auto",
		"suggested_action":        "merge",
		"suggested_target_doc_id": targetID,
	})

	req := testutil.WithURLParams(
		knowledgeRequest(http.MethodPost, "/api/me/knowledge/documents/"+draftID+"/merge", userID, map[string]any{
			"target_document_id": targetID,
			"title":              "Edited Draft Title Must Not Overwrite",
			"summary":            "Edited draft summary must not overwrite non-empty target",
			"content":            "## Edited Addition\n\nUse concurrent indexes only.",
			"tags":               []string{"migrations", "ops"},
		}),
		"id", draftID,
	)
	var merged KnowledgeDocumentResponse
	testutil.Call(t, testHandler.MergePersonalKnowledgeDraft, req).Want(http.StatusOK).JSON(&merged)

	if merged.Title != "Original Runbook Title" {
		t.Fatalf("title = %q, want Original Runbook Title", merged.Title)
	}
	if merged.Summary != "Original summary" {
		t.Fatalf("summary = %q, want Original summary", merged.Summary)
	}
	wantContent := "# Original\n\nExisting operational checklist.\n\n---\n\n## Edited Addition\n\nUse concurrent indexes only."
	if merged.Content != wantContent {
		t.Fatalf("content = %q, want %q", merged.Content, wantContent)
	}
	tagSet := make(map[string]bool, len(merged.Tags))
	for _, tag := range merged.Tags {
		tagSet[tag] = true
	}
	for _, expected := range []string{"ops", "postgres", "migrations"} {
		if !tagSet[expected] {
			t.Fatalf("expected merged tags %v to contain %q", merged.Tags, expected)
		}
	}
	if count := dbfx.Count(t, `SELECT COUNT(*) FROM knowledge_document WHERE id = $1`, draftID); count != 0 {
		t.Fatalf("expected consumed draft to be deleted, got count=%d", count)
	}

	// When target summary is empty, merge fills it from the draft summary.
	emptySummaryTargetID := dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": userID,
		"title":         "Empty Summary Target",
		"summary":       "",
		"content":       "Base body",
		"tags":          []string{"go"},
		"status":        "active",
	})
	draft2ID := dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": userID,
		"title":         "Draft 2",
		"summary":       "Filled from draft",
		"content":       "Second addition",
		"tags":          []string{"testing"},
		"status":        "draft",
	})
	req2 := testutil.WithURLParams(
		knowledgeRequest(http.MethodPost, "/api/me/knowledge/documents/"+draft2ID+"/merge", userID, map[string]any{
			"target_document_id": emptySummaryTargetID,
		}),
		"id", draft2ID,
	)
	var merged2 KnowledgeDocumentResponse
	testutil.Call(t, testHandler.MergePersonalKnowledgeDraft, req2).Want(http.StatusOK).JSON(&merged2)
	if merged2.Summary != "Filled from draft" {
		t.Fatalf("summary = %q, want Filled from draft", merged2.Summary)
	}

	// Reject merges that would exceed the 128 KiB byte cap instead of silently truncating.
	largeTargetID := dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": userID,
		"title":         "Large Target",
		"summary":       "",
		"content":       strings.Repeat("a", service.MaxKnowledgeContentBytes-100),
		"tags":          []string{},
		"status":        "active",
	})
	largeDraftID := dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": userID,
		"title":         "Large Draft",
		"summary":       "",
		"content":       strings.Repeat("b", 500),
		"tags":          []string{},
		"status":        "draft",
	})
	req3 := testutil.WithURLParams(
		knowledgeRequest(http.MethodPost, "/api/me/knowledge/documents/"+largeDraftID+"/merge", userID, map[string]any{
			"target_document_id": largeTargetID,
		}),
		"id", largeDraftID,
	)
	testutil.Call(t, testHandler.MergePersonalKnowledgeDraft, req3).Want(http.StatusBadRequest)
	if count := dbfx.Count(t, `SELECT COUNT(*) FROM knowledge_document WHERE id = $1`, largeDraftID); count != 1 {
		t.Fatalf("failed merge must preserve draft, got count=%d", count)
	}
}

func TestPersonalKnowledgeTaskTokenIsolationMatrix(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database test environment not initialized")
	}
	ctx := context.Background()

	ownerA := testUserID
	memberB := dbfx.User(t, "Member B", "kb-member-b-"+uuid.NewString()+"@example.com")
	dbfx.Member(t, testWorkspaceID, memberB, "member")

	dbfx.Cleanup(t, `DELETE FROM knowledge_document WHERE owner_user_id IN ($1, $2)`, ownerA, memberB)
	dbfx.Cleanup(t, `DELETE FROM knowledge_folder WHERE owner_user_id IN ($1, $2)`, ownerA, memberB)

	folderA := dbfx.Insert(t, "knowledge_folder", testutil.Cols{
		"owner_user_id": ownerA,
		"name":          "Owner A Private Folder",
	})
	docAActive := dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": ownerA,
		"folder_id":     folderA,
		"title":         "Owner A Secret Active Note",
		"content":       "Top secret owner A note",
		"tags":          []string{"secret-a"},
		"status":        "active",
	})
	docADraft := dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": ownerA,
		"title":         "Owner A Private Draft",
		"content":       "Unpublished owner A draft",
		"tags":          []string{"draft-a"},
		"status":        "draft",
	})
	docBRef := dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": memberB,
		"title":         "Member B Long Referenced Spec",
		"content":       strings.Repeat("Member B architectural detail. ", 120),
		"tags":          []string{"spec-b"},
		"status":        "active",
	})
	docBOther := dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": memberB,
		"title":         "Member B Unreferenced Note",
		"content":       "Should not be readable when not referenced",
		"tags":          []string{"other-b"},
		"status":        "active",
	})

	runtimeA := dbfx.Runtime(t, "Owner A Runtime", testutil.Cols{
		"owner_id": ownerA,
	})
	agentA := dbfx.Agent(t, "Owner A Shared Agent", runtimeA, testutil.Cols{
		"owner_id":        ownerA,
		"permission_mode": "public_to",
	})
	runtimeRow, err := testHandler.Queries.GetAgentRuntime(ctx, parseUUID(runtimeA))
	if err != nil {
		t.Fatalf("load runtimeA: %v", err)
	}

	// Case 1: Member B triggers Owner A's runtime via a comment referencing docBRef
	// and maliciously also trying to mention docAActive.
	issue1 := dbfx.Issue(t, "Cross-user KB test issue", testutil.Cols{
		"creator_type": "member",
		"creator_id":   ownerA,
		"description":  "Owner A issue description mentioning [Secret](mention://knowledge/" + docAActive + ")",
	})
	commentB := dbfx.Comment(t, issue1,
		"Please use [Spec](mention://knowledge/"+docBRef+") and [Forged](mention://knowledge/"+docAActive+")",
		testutil.Cols{"author_type": "member", "author_id": memberB},
	)
	taskBOnA := dbfx.Task(t, agentA, testutil.Cols{
		"runtime_id":          runtimeA,
		"issue_id":            issue1,
		"trigger_comment_id":  commentB,
		"originator_user_id":  memberB,
		"accountable_user_id": memberB,
		"originator_source":   "direct_human",
		"status":              "running",
	})

	// List/search/folders/tags must all return 403 (never expose Owner A's KB).
	testutil.Call(t, testHandler.ListPersonalKnowledgeDocuments,
		taskTokenKnowledgeRequest(http.MethodGet, "/api/me/knowledge/documents?q=Secret", ownerA, testWorkspaceID, taskBOnA, agentA),
	).Want(http.StatusForbidden)
	testutil.Call(t, testHandler.ListPersonalKnowledgeFolders,
		taskTokenKnowledgeRequest(http.MethodGet, "/api/me/knowledge/folders", ownerA, testWorkspaceID, taskBOnA, agentA),
	).Want(http.StatusForbidden)
	testutil.Call(t, testHandler.ListPersonalKnowledgeTags,
		taskTokenKnowledgeRequest(http.MethodGet, "/api/me/knowledge/tags", ownerA, testWorkspaceID, taskBOnA, agentA),
	).Want(http.StatusForbidden)

	// Unreferenced doc of B returns 403; Owner A's doc (even forged in mention) cannot be read (404 under owner=B).
	testutil.Call(t, testHandler.GetPersonalKnowledgeDocument, testutil.WithURLParams(
		taskTokenKnowledgeRequest(http.MethodGet, "/api/me/knowledge/documents/"+docBOther, ownerA, testWorkspaceID, taskBOnA, agentA),
		"id", docBOther,
	)).Want(http.StatusForbidden)
	testutil.Call(t, testHandler.GetPersonalKnowledgeDocument, testutil.WithURLParams(
		taskTokenKnowledgeRequest(http.MethodGet, "/api/me/knowledge/documents/"+docAActive, ownerA, testWorkspaceID, taskBOnA, agentA),
		"id", docAActive,
	)).Want(http.StatusNotFound)

	// Explicitly referenced long doc owned by initiator B succeeds (fixes cross-runtime 404).
	var fetchedBRef KnowledgeDocumentResponse
	testutil.Call(t, testHandler.GetPersonalKnowledgeDocument, testutil.WithURLParams(
		taskTokenKnowledgeRequest(http.MethodGet, "/api/me/knowledge/documents/"+docBRef, ownerA, testWorkspaceID, taskBOnA, agentA),
		"id", docBRef,
	)).Want(http.StatusOK).JSON(&fetchedBRef)
	if fetchedBRef.ID != docBRef {
		t.Fatalf("fetched doc ID = %q, want %q", fetchedBRef.ID, docBRef)
	}

	// populateReferencedPersonalKnowledge must ONLY expand docBRef (never Owner A's description mention).
	taskRowBOnA, err := testHandler.Queries.GetAgentTask(ctx, parseUUID(taskBOnA))
	if err != nil {
		t.Fatalf("load taskBOnA: %v", err)
	}
	respBOnA := AgentTaskResponse{WorkspaceID: testWorkspaceID}
	testHandler.populateReferencedPersonalKnowledge(ctx, &taskRowBOnA, runtimeRow, &respBOnA)
	if len(respBOnA.ReferencedKnowledge) != 1 || respBOnA.ReferencedKnowledge[0].ID != docBRef {
		t.Fatalf("expected only docBRef in ReferencedKnowledge, got %+v", respBOnA.ReferencedKnowledge)
	}

	// Case 2: Owner A triggers Owner A's own runtime -> active docs/folders/tags allowed, drafts blocked.
	commentA := dbfx.Comment(t, issue1, "Check my notes", testutil.Cols{"author_type": "member", "author_id": ownerA})
	taskAOnA := dbfx.Task(t, agentA, testutil.Cols{
		"runtime_id":          runtimeA,
		"issue_id":            issue1,
		"trigger_comment_id":  commentA,
		"originator_user_id":  ownerA,
		"accountable_user_id": ownerA,
		"originator_source":   "direct_human",
		"status":              "running",
	})
	var listResp struct {
		Documents []KnowledgeDocumentResponse `json:"documents"`
	}
	testutil.Call(t, testHandler.ListPersonalKnowledgeDocuments,
		taskTokenKnowledgeRequest(http.MethodGet, "/api/me/knowledge/documents?status=draft", ownerA, testWorkspaceID, taskAOnA, agentA),
	).Want(http.StatusOK).JSON(&listResp)
	for _, d := range listResp.Documents {
		if d.ID == docADraft || d.Status != "active" {
			t.Fatalf("task_token must never receive draft documents, got %+v", d)
		}
	}
	testutil.Call(t, testHandler.GetPersonalKnowledgeDocument, testutil.WithURLParams(
		taskTokenKnowledgeRequest(http.MethodGet, "/api/me/knowledge/documents/"+docADraft, ownerA, testWorkspaceID, taskAOnA, agentA),
		"id", docADraft,
	)).Want(http.StatusNotFound)
	testutil.Call(t, testHandler.ListPersonalKnowledgeFolders,
		taskTokenKnowledgeRequest(http.MethodGet, "/api/me/knowledge/folders", ownerA, testWorkspaceID, taskAOnA, agentA),
	).Want(http.StatusOK)

	// Case 3: Group IM chat initiated even by Owner A must block KB access and expansion.
	chatSession := dbfx.ChatSession(t, agentA, testutil.Cols{"creator_id": ownerA})
	groupTask := dbfx.Task(t, agentA, testutil.Cols{
		"runtime_id":          runtimeA,
		"chat_session_id":     chatSession,
		"initiator_user_id":   ownerA,
		"originator_user_id":  ownerA,
		"accountable_user_id": ownerA,
		"originator_source":   "direct_human",
		"status":              "running",
	})
	dbfx.Exec(t, `UPDATE agent_task_queue SET chat_input_task_id = id WHERE id = $1`, groupTask)
	dbfx.Insert(t, "chat_message", testutil.Cols{
		"chat_session_id": chatSession,
		"role":            "user",
		"content":         "Check [Secret](mention://knowledge/" + docAActive + ")",
		"task_id":         groupTask,
	})
	dbfx.InsertNoID(t, "channel_task_delivery", testutil.Cols{
		"task_id":         groupTask,
		"binding_id":      uuid.NewString(),
		"installation_id": uuid.NewString(),
		"channel_type":    "feishu",
		"channel_chat_id": "oc_group_123",
		"chat_type":       "group",
		"route_revision":  1,
	}, "task_id = $1", groupTask)

	testutil.Call(t, testHandler.ListPersonalKnowledgeDocuments,
		taskTokenKnowledgeRequest(http.MethodGet, "/api/me/knowledge/documents", ownerA, testWorkspaceID, groupTask, agentA),
	).Want(http.StatusForbidden)
	testutil.Call(t, testHandler.GetPersonalKnowledgeDocument, testutil.WithURLParams(
		taskTokenKnowledgeRequest(http.MethodGet, "/api/me/knowledge/documents/"+docAActive, ownerA, testWorkspaceID, groupTask, agentA),
		"id", docAActive,
	)).Want(http.StatusForbidden)
	groupTaskRow, err := testHandler.Queries.GetAgentTask(ctx, parseUUID(groupTask))
	if err != nil {
		t.Fatalf("load groupTask: %v", err)
	}
	groupResp := AgentTaskResponse{WorkspaceID: testWorkspaceID, ChatChannelType: "feishu", ChatType: "group"}
	testHandler.populateReferencedPersonalKnowledge(ctx, &groupTaskRow, runtimeRow, &groupResp)
	if len(groupResp.ReferencedKnowledge) != 0 {
		t.Fatalf("group chat must never expand personal knowledge, got %+v", groupResp.ReferencedKnowledge)
	}

	// Case 4: Agent-triggered comment task must not fall back to runtime.OwnerID.
	agentComment := dbfx.Comment(t, issue1, "Follow up [Secret](mention://knowledge/"+docAActive+")", testutil.Cols{
		"author_type": "agent",
		"author_id":   agentA,
	})
	agentTask := dbfx.Task(t, agentA, testutil.Cols{
		"runtime_id":          runtimeA,
		"issue_id":            issue1,
		"trigger_comment_id":  agentComment,
		"accountable_user_id": ownerA,
		"originator_source":   "owner_fallback",
		"status":              "running",
	})
	testutil.Call(t, testHandler.ListPersonalKnowledgeDocuments,
		taskTokenKnowledgeRequest(http.MethodGet, "/api/me/knowledge/documents", ownerA, testWorkspaceID, agentTask, agentA),
	).Want(http.StatusForbidden)
	agentTaskRow, err := testHandler.Queries.GetAgentTask(ctx, parseUUID(agentTask))
	if err != nil {
		t.Fatalf("load agentTask: %v", err)
	}
	agentResp := AgentTaskResponse{WorkspaceID: testWorkspaceID}
	testHandler.populateReferencedPersonalKnowledge(ctx, &agentTaskRow, runtimeRow, &agentResp)
	if len(agentResp.ReferencedKnowledge) != 0 {
		t.Fatalf("agent-triggered task must not expand runtime owner's knowledge, got %+v", agentResp.ReferencedKnowledge)
	}

	// Case 5: cloud_pat must enforce active-only filter on list, get, and tags.
	cloudListReq := testutil.JSONRequest(http.MethodGet, "/api/me/knowledge/documents?status=draft", nil)
	cloudListReq.Header.Set("X-User-ID", ownerA)
	cloudListReq.Header.Set("X-Actor-Source", "cloud_pat")
	var cloudDocs struct {
		Documents []KnowledgeDocumentResponse `json:"documents"`
	}
	testutil.Call(t, testHandler.ListPersonalKnowledgeDocuments, cloudListReq).Want(http.StatusOK).JSON(&cloudDocs)
	for _, d := range cloudDocs.Documents {
		if d.ID == docADraft || d.Status != "active" {
			t.Fatalf("cloud_pat must only see active documents, got %+v", d)
		}
	}
	cloudGetDraftReq := testutil.WithURLParams(testutil.JSONRequest(http.MethodGet, "/api/me/knowledge/documents/"+docADraft, nil), "id", docADraft)
	cloudGetDraftReq.Header.Set("X-User-ID", ownerA)
	cloudGetDraftReq.Header.Set("X-Actor-Source", "cloud_pat")
	testutil.Call(t, testHandler.GetPersonalKnowledgeDocument, cloudGetDraftReq).Want(http.StatusNotFound)
}

func TestPersonalKnowledgeDistillAuthorization(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database test environment not initialized")
	}

	memberB := dbfx.User(t, "Distill Member B", "distill-b-"+uuid.NewString()+"@example.com")
	dbfx.Member(t, testWorkspaceID, memberB, "member")
	outsider := dbfx.User(t, "Distill Outsider", "distill-outsider-"+uuid.NewString()+"@example.com")

	runtimeID := dbfx.Runtime(t, "Private Distill Runtime", testutil.Cols{"owner_id": testUserID})
	privateAgentID := dbfx.Agent(t, "Private Distill Agent", runtimeID, testutil.Cols{
		"owner_id":        testUserID,
		"permission_mode": "private",
	})

	// 1. Private chat owned by testUserID cannot be distilled by memberB or outsider.
	privateChatID := dbfx.ChatSession(t, privateAgentID, testutil.Cols{"creator_id": testUserID})
	dbfx.Insert(t, "chat_message", testutil.Cols{
		"chat_session_id": privateChatID,
		"role":            "user",
		"content":         "Confidential architectural notes",
	})
	testutil.Call(t, testHandler.DistillPersonalKnowledge, knowledgeRequest(http.MethodPost, "/api/me/knowledge/distill", memberB, map[string]any{
		"source_type":         "chat",
		"source_workspace_id": testWorkspaceID,
		"source_ref_id":       privateChatID,
	})).Want(http.StatusForbidden)
	testutil.Call(t, testHandler.DistillPersonalKnowledge, knowledgeRequest(http.MethodPost, "/api/me/knowledge/distill", outsider, map[string]any{
		"source_type":         "chat",
		"source_workspace_id": testWorkspaceID,
		"source_ref_id":       privateChatID,
	})).Want(http.StatusForbidden)

	// 2. Code review belonging to a private agent task cannot be distilled by memberB.
	issueID := dbfx.Issue(t, "Private Agent Review Issue", testutil.Cols{"assignee_type": "agent", "assignee_id": privateAgentID})
	privateTaskID := dbfx.Task(t, privateAgentID, testutil.Cols{
		"runtime_id": runtimeID,
		"issue_id":   issueID,
		"status":     "completed",
	})
	dbfx.Insert(t, "task_code_review", testutil.Cols{
		"workspace_id":     testWorkspaceID,
		"task_id":          privateTaskID,
		"issue_id":         issueID,
		"execution_mode":   "worktree",
		"attribution_mode": "isolated_worktree",
		"review_status":    "pending",
		"review_summary":   "Secret diff summary",
	})
	testutil.Call(t, testHandler.DistillPersonalKnowledge, knowledgeRequest(http.MethodPost, "/api/me/knowledge/distill", memberB, map[string]any{
		"source_type":         "code_review",
		"source_workspace_id": testWorkspaceID,
		"source_ref_id":       privateTaskID,
	})).Want(http.StatusForbidden)

	// 3. Collaboration issue boundary enforcement during distillation:
	// - Outsider (not a source workspace member) is rejected with 403.
	// - Non-human PAT credential of a source workspace member is rejected by
	//   collaboration access resolution (404) rather than bypassing loadIssueForUser.
	// - Active human source workspace member retains read-only distillation access (200).
	collabIssueID := collaborationBoundaryIssue(t, testWorkspaceID)
	testutil.Call(t, testHandler.DistillPersonalKnowledge, knowledgeRequest(http.MethodPost, "/api/me/knowledge/distill", outsider, map[string]any{
		"source_type":         "issue",
		"source_workspace_id": testWorkspaceID,
		"source_ref_id":       collabIssueID,
	})).Want(http.StatusForbidden)

	patCollabReq := testutil.JSONRequest(http.MethodPost, "/api/me/knowledge/distill", map[string]any{
		"source_type":         "issue",
		"source_workspace_id": testWorkspaceID,
		"source_ref_id":       collabIssueID,
	})
	patCollabReq.Header.Set("X-User-ID", memberB)
	patCollabReq.Header.Set("X-Actor-Source", "cloud_pat")
	patCollabReq = patCollabReq.WithContext(auth.WithAuthenticatedPrincipal(patCollabReq.Context(), auth.AuthenticatedPrincipal{
		UserID: memberB,
		Kind:   auth.CredentialPAT,
	}))
	testutil.Call(t, testHandler.DistillPersonalKnowledge, patCollabReq).Want(http.StatusNotFound)

	testutil.Call(t, testHandler.DistillPersonalKnowledge, knowledgeRequest(http.MethodPost, "/api/me/knowledge/distill", memberB, map[string]any{
		"source_type":         "issue",
		"source_workspace_id": testWorkspaceID,
		"source_ref_id":       collabIssueID,
	})).Want(http.StatusOK)
}
