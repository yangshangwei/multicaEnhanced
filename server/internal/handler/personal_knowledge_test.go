package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/agent"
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

func TestPersonalKnowledgeReferencedInIssueCreateAndQuickCreate(t *testing.T) {
	if testPool == nil || testHandler == nil || dbfx == nil {
		t.Skip("database test environment not initialized")
	}
	t.Setenv("MULTICA_AUTH_MODE", "legacy")

	otherMember := dbfx.User(t, "KB Other Member", "kb-other-"+uuid.NewString()+"@example.com")
	dbfx.Member(t, testWorkspaceID, otherMember, "member")
	dbfx.Cleanup(t, `DELETE FROM knowledge_document WHERE owner_user_id IN ($1, $2)`, testUserID, otherMember)

	shortDocID := dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": testUserID,
		"title":         "Manual Deploy Checklist",
		"summary":       "Short rollout checklist",
		"content":       "Verify token SECRET-MANUAL-KB-991 before rollout.",
		"tags":          []string{"ops", "release"},
		"status":        "active",
	})
	longDocID := dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": testUserID,
		"title":         "Long Architecture Guide",
		"summary":       "Summary of migration constraints",
		"content":       strings.Repeat("Detailed architecture constraint paragraph.\n", 80),
		"tags":          []string{"arch"},
		"status":        "active",
	})
	quickDocID := dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": testUserID,
		"title":         "Quick Create Playbook",
		"summary":       "Playbook for agent issue creation",
		"content":       "Include token SECRET-QUICK-KB-992 in the drafted issue.",
		"tags":          []string{"playbook"},
		"status":        "active",
	})
	draftDocID := dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": testUserID,
		"title":         "Unpublished Draft Note",
		"summary":       "Draft must not expand",
		"content":       "DRAFT-SECRET-MUST-NOT-LEAK",
		"tags":          []string{"draft"},
		"status":        "draft",
	})
	otherDocID := dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": otherMember,
		"title":         "Other Member Private Note",
		"summary":       "Belongs to someone else",
		"content":       "OTHER-USER-SECRET-MUST-NOT-LEAK",
		"tags":          []string{"private"},
		"status":        "active",
	})

	metadata, err := json.Marshal(map[string]string{"cli_version": agent.MinQuickCreateFieldsCLIVersion})
	if err != nil {
		t.Fatal(err)
	}
	daemonID := "kb-create-daemon-" + uuid.NewString()
	runtimeID := dbfx.Runtime(t, "KB Create Runtime", testutil.Cols{
		"owner_id":     testUserID,
		"runtime_mode": "local",
		"provider":     "claude",
		"daemon_id":    daemonID,
		"metadata":     string(metadata),
	})
	agentID := dbfx.Agent(t, "KB Create Agent", runtimeID, testutil.Cols{
		"owner_id":             testUserID,
		"permission_mode":      "public_to",
		"autonomy_level":       "contributor",
		"max_concurrent_tasks": 5,
	})

	claimNext := func(t *testing.T) AgentTaskResponse {
		t.Helper()
		dbfx.Exec(t, `UPDATE agent_runtime SET last_seen_at = now() WHERE id = $1`, runtimeID)
		req := newDaemonTokenRequest(http.MethodPost, "/api/daemon/runtimes/"+runtimeID+"/tasks/claim", map[string]any{}, testWorkspaceID, daemonID)
		req = withURLParam(req, "runtimeId", runtimeID)
		var body struct {
			Task AgentTaskResponse `json:"task"`
		}
		testutil.Call(t, testHandler.ClaimTaskByRuntime, req).Want(http.StatusOK).JSON(&body)
		return body.Task
	}

	t.Run("manual create issue expands owner active knowledge mentions on claim", func(t *testing.T) {
		description := strings.Join([]string{
			"Follow [Manual Deploy Checklist](mention://knowledge/" + shortDocID + ")",
			"and [Long Architecture Guide](mention://knowledge/" + longDocID + ").",
			"Ignore [Draft](mention://knowledge/" + draftDocID + ")",
			"and [Other](mention://knowledge/" + otherDocID + ").",
		}, " ")

		var created IssueResponse
		testutil.Call(t, testHandler.CreateIssue, newRequest(http.MethodPost, "/api/issues", map[string]any{
			"title":         "Manual issue with KB mentions",
			"description":   description,
			"status":        "todo",
			"assignee_type": "agent",
			"assignee_id":   agentID,
		})).Want(http.StatusCreated).JSON(&created)
		dbfx.Cleanup(t, `DELETE FROM issue WHERE id = $1`, created.ID)
		dbfx.Cleanup(t, `DELETE FROM agent_task_queue WHERE issue_id = $1`, created.ID)

		claimed := claimNext(t)
		if claimed.IssueID != created.ID {
			t.Fatalf("claimed issue_id = %q, want %q", claimed.IssueID, created.ID)
		}
		if len(claimed.ReferencedKnowledge) != 2 {
			t.Fatalf("expected 2 referenced knowledge items, got %d: %+v", len(claimed.ReferencedKnowledge), claimed.ReferencedKnowledge)
		}
		byID := make(map[string]ReferencedKnowledgeItem, len(claimed.ReferencedKnowledge))
		for _, item := range claimed.ReferencedKnowledge {
			byID[item.ID] = item
		}
		shortItem, ok := byID[shortDocID]
		if !ok || !strings.Contains(shortItem.Content, "SECRET-MANUAL-KB-991") {
			t.Fatalf("expected shortDocID with secret content, got %+v", shortItem)
		}
		longItem, ok := byID[longDocID]
		if !ok || longItem.Summary != "Summary of migration constraints" {
			t.Fatalf("expected longDocID with summary, got %+v", longItem)
		}
		if _, leaked := byID[draftDocID]; leaked {
			t.Fatalf("draft document must not be expanded")
		}
		if _, leaked := byID[otherDocID]; leaked {
			t.Fatalf("other member's document must not be expanded")
		}

		// Mark the first task completed so a follow-up trigger from another member
		// can be claimed cleanly and verified not to leak the creator's KB.
		dbfx.Exec(t, `UPDATE agent_task_queue SET status = 'completed' WHERE id = $1`, claimed.ID)

		commentByOther := dbfx.Comment(t, created.ID, "Please double-check this issue.", testutil.Cols{
			"author_type": "member",
			"author_id":   otherMember,
		})
		otherTaskID := dbfx.Task(t, agentID, testutil.Cols{
			"runtime_id":          runtimeID,
			"issue_id":            created.ID,
			"trigger_comment_id":  commentByOther,
			"originator_user_id":  otherMember,
			"accountable_user_id": otherMember,
			"originator_source":   "direct_human",
			"status":              "queued",
		})
		otherClaimed := claimNext(t)
		if otherClaimed.ID != otherTaskID {
			t.Fatalf("expected to claim otherTaskID %q, got %q", otherTaskID, otherClaimed.ID)
		}
		if len(otherClaimed.ReferencedKnowledge) != 0 {
			t.Fatalf("other member trigger must not inherit issue creator's personal knowledge, got %+v", otherClaimed.ReferencedKnowledge)
		}
		dbfx.Exec(t, `UPDATE agent_task_queue SET status = 'completed' WHERE id = $1`, otherClaimed.ID)
	})

	t.Run("quick create issue expands requester active knowledge mentions on claim", func(t *testing.T) {
		prompt := "Draft a rollout task using [Quick Create Playbook](mention://knowledge/" + quickDocID + ") and ignore [Other](mention://knowledge/" + otherDocID + ")"
		var queued QuickCreateIssueResponse
		testutil.Call(t, testHandler.QuickCreateIssue, newRequest(http.MethodPost, "/api/issues/quick-create", map[string]any{
			"agent_id": agentID,
			"prompt":   prompt,
		})).Want(http.StatusAccepted).JSON(&queued)
		dbfx.Cleanup(t, `DELETE FROM agent_task_queue WHERE id = $1`, queued.TaskID)

		claimed := claimNext(t)
		if claimed.ID != queued.TaskID {
			t.Fatalf("claimed task id = %q, want %q", claimed.ID, queued.TaskID)
		}
		if !strings.Contains(claimed.QuickCreatePrompt, quickDocID) {
			t.Fatalf("expected QuickCreatePrompt to carry mention link, got %q", claimed.QuickCreatePrompt)
		}
		if len(claimed.ReferencedKnowledge) != 1 || claimed.ReferencedKnowledge[0].ID != quickDocID {
			t.Fatalf("expected only quickDocID in ReferencedKnowledge, got %+v", claimed.ReferencedKnowledge)
		}
		if !strings.Contains(claimed.ReferencedKnowledge[0].Content, "SECRET-QUICK-KB-992") {
			t.Fatalf("expected quickDocID content to carry secret token, got %+v", claimed.ReferencedKnowledge[0])
		}
		dbfx.Exec(t, `UPDATE agent_task_queue SET status = 'completed' WHERE id = $1`, claimed.ID)
	})
}

func TestPersonalKnowledgeFolderDescriptionAndDocumentCounts(t *testing.T) {
	if testPool == nil || testHandler == nil || dbfx == nil {
		t.Skip("database test environment not initialized")
	}

	userID := dbfx.User(t, "KB Folder Owner", "kb-folder-"+uuid.NewString()+"@example.com")
	dbfx.Cleanup(t, `DELETE FROM knowledge_document WHERE owner_user_id = $1`, userID)
	dbfx.Cleanup(t, `DELETE FROM knowledge_folder WHERE owner_user_id = $1`, userID)

	// 1. Create root knowledge base with description.
	var rootFolder KnowledgeFolderResponse
	testutil.Call(t, testHandler.CreatePersonalKnowledgeFolder,
		knowledgeRequest(http.MethodPost, "/api/me/knowledge/folders", userID, map[string]any{
			"name":        "Architecture",
			"description": "  System design decisions and runbooks  ",
		}),
	).Want(http.StatusCreated).JSON(&rootFolder)
	if rootFolder.Description != "System design decisions and runbooks" {
		t.Fatalf("created description = %q, want trimmed summary", rootFolder.Description)
	}
	if rootFolder.DocumentCount != 0 {
		t.Fatalf("created document_count = %d, want 0", rootFolder.DocumentCount)
	}

	// Reject description over 500 runes.
	testutil.Call(t, testHandler.CreatePersonalKnowledgeFolder,
		knowledgeRequest(http.MethodPost, "/api/me/knowledge/folders", userID, map[string]any{
			"name":        "Too Long Summary",
			"description": strings.Repeat("a", service.MaxKnowledgeFolderDescriptionLen+1),
		}),
	).Want(http.StatusBadRequest)

	// 2. Create child subfolder under root.
	var childFolder KnowledgeFolderResponse
	testutil.Call(t, testHandler.CreatePersonalKnowledgeFolder,
		knowledgeRequest(http.MethodPost, "/api/me/knowledge/folders", userID, map[string]any{
			"parent_id": rootFolder.ID,
			"name":      "Migrations",
		}),
	).Want(http.StatusCreated).JSON(&childFolder)
	if childFolder.Description != "" {
		t.Fatalf("omitted description = %q, want empty", childFolder.Description)
	}

	// 3. Seed active, draft, and archived docs across root and child.
	dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": userID,
		"folder_id":     rootFolder.ID,
		"title":         "Root Active Note",
		"status":        "active",
	})
	dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": userID,
		"folder_id":     childFolder.ID,
		"title":         "Child Active Note 1",
		"status":        "active",
	})
	dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": userID,
		"folder_id":     childFolder.ID,
		"title":         "Child Active Note 2",
		"status":        "active",
	})
	dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": userID,
		"folder_id":     childFolder.ID,
		"title":         "Child Draft Note",
		"status":        "draft",
	})
	dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": userID,
		"folder_id":     rootFolder.ID,
		"title":         "Root Archived Note",
		"status":        "archived",
	})

	// 4. List folders returns subtree active counts (root=3, child=2) and descriptions.
	var listResp struct {
		Folders []KnowledgeFolderResponse `json:"folders"`
	}
	testutil.Call(t, testHandler.ListPersonalKnowledgeFolders,
		knowledgeRequest(http.MethodGet, "/api/me/knowledge/folders", userID, nil),
	).Want(http.StatusOK).JSON(&listResp)
	byID := make(map[string]KnowledgeFolderResponse, len(listResp.Folders))
	for _, f := range listResp.Folders {
		byID[f.ID] = f
	}
	if byID[rootFolder.ID].DocumentCount != 3 {
		t.Fatalf("root list document_count = %d, want 3", byID[rootFolder.ID].DocumentCount)
	}
	if byID[childFolder.ID].DocumentCount != 2 {
		t.Fatalf("child list document_count = %d, want 2", byID[childFolder.ID].DocumentCount)
	}

	// 5. PATCH renaming without description preserves existing description and returns accurate document_count.
	var renamed KnowledgeFolderResponse
	testutil.Call(t, testHandler.UpdatePersonalKnowledgeFolder, testutil.WithURLParams(
		knowledgeRequest(http.MethodPatch, "/api/me/knowledge/folders/"+rootFolder.ID, userID, map[string]any{
			"name": "Architecture Core",
		}),
		"id", rootFolder.ID,
	)).Want(http.StatusOK).JSON(&renamed)
	if renamed.Name != "Architecture Core" {
		t.Fatalf("renamed name = %q, want Architecture Core", renamed.Name)
	}
	if renamed.Description != "System design decisions and runbooks" {
		t.Fatalf("omitted description on PATCH must preserve existing value, got %q", renamed.Description)
	}
	if renamed.DocumentCount != 3 {
		t.Fatalf("patched document_count = %d, want 3", renamed.DocumentCount)
	}

	// 6. PATCH updating description persists new summary.
	var updatedDesc KnowledgeFolderResponse
	testutil.Call(t, testHandler.UpdatePersonalKnowledgeFolder, testutil.WithURLParams(
		knowledgeRequest(http.MethodPatch, "/api/me/knowledge/folders/"+rootFolder.ID, userID, map[string]any{
			"description": "Updated overview",
		}),
		"id", rootFolder.ID,
	)).Want(http.StatusOK).JSON(&updatedDesc)
	if updatedDesc.Description != "Updated overview" {
		t.Fatalf("updated description = %q, want Updated overview", updatedDesc.Description)
	}
}

func TestPersonalKnowledgeDistillationJobs(t *testing.T) {
	ownerA := dbfx.User(t, "Distill Owner A", "kb-distill-owner-a-"+uuid.NewString()+"@example.com")
	ownerB := dbfx.User(t, "Distill Owner B", "kb-distill-owner-b-"+uuid.NewString()+"@example.com")
	dbfx.Member(t, testWorkspaceID, ownerA, "member")

	rtID := handlerTestRuntimeID(t)
	agentID := dbfx.Agent(t, "Distill Jobs Agent", rtID, testutil.Cols{
		"owner_id":        ownerA,
		"visibility":      "workspace",
		"permission_mode": "public_to",
	})
	refA1 := dbfx.Insert(t, "chat_session", testutil.Cols{
		"workspace_id":          testWorkspaceID,
		"agent_id":              agentID,
		"creator_id":            ownerA,
		"title":                 "Distillable Chat",
		"explicitly_created_at": testutil.Raw("now()"),
	})
	refA3 := dbfx.Issue(t, "Distillable Issue", testutil.Cols{
		"workspace_id": testWorkspaceID,
		"creator_type": "member",
		"creator_id":   ownerA,
	})
	refA2 := dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id": rtID,
		"issue_id":   refA3,
		"status":     "completed",
	})
	refB1 := uuid.NewString()

	draftDocID := dbfx.Insert(t, "knowledge_document", testutil.Cols{
		"owner_user_id": ownerA,
		"title":         "Auto Distilled Draft",
		"summary":       "Summary",
		"content":       "Body",
		"status":        "draft",
		"origin":        "distill_auto",
		"source_type":   "issue",
	})

	failedJobID := dbfx.Insert(t, "knowledge_distillation_job", testutil.Cols{
		"owner_user_id":        ownerA,
		"source_type":          "chat",
		"source_workspace_id":  testWorkspaceID,
		"source_ref_id":        refA1,
		"source_fingerprint":   "fp-failed-" + uuid.NewString(),
		"source_message_count": 8,
		"trigger_mode":         "auto",
		"status":               "failed",
		"error_code":           "llm_error",
	})
	skippedJobID := dbfx.Insert(t, "knowledge_distillation_job", testutil.Cols{
		"owner_user_id":        ownerA,
		"source_type":          "code_review",
		"source_workspace_id":  testWorkspaceID,
		"source_ref_id":        refA2,
		"source_fingerprint":   "fp-skipped-" + uuid.NewString(),
		"source_message_count": 3,
		"trigger_mode":         "auto",
		"status":               "skipped",
		"error_code":           "not_worthy",
	})
	completedJobID := dbfx.Insert(t, "knowledge_distillation_job", testutil.Cols{
		"owner_user_id":        ownerA,
		"source_type":          "issue",
		"source_workspace_id":  testWorkspaceID,
		"source_ref_id":        refA3,
		"source_fingerprint":   "fp-done-" + uuid.NewString(),
		"source_message_count": 5,
		"trigger_mode":         "auto",
		"status":               "completed",
		"result_document_id":   draftDocID,
	})
	otherUserJobID := dbfx.Insert(t, "knowledge_distillation_job", testutil.Cols{
		"owner_user_id":        ownerB,
		"source_type":          "chat",
		"source_workspace_id":  testWorkspaceID,
		"source_ref_id":        refB1,
		"source_fingerprint":   "fp-other-" + uuid.NewString(),
		"source_message_count": 6,
		"trigger_mode":         "auto",
		"status":               "failed",
		"error_code":           "llm_error",
	})

	// 1. Listing returns only the caller's jobs.
	var listAll struct {
		Jobs []KnowledgeDistillationJobResponse `json:"jobs"`
	}
	testutil.Call(t, testHandler.ListPersonalKnowledgeDistillationJobs,
		knowledgeRequest(http.MethodGet, "/api/me/knowledge/distillation-jobs", ownerA, nil),
	).Want(http.StatusOK).JSON(&listAll)
	if len(listAll.Jobs) != 3 {
		t.Fatalf("expected 3 jobs for ownerA, got %d: %+v", len(listAll.Jobs), listAll.Jobs)
	}
	for _, job := range listAll.Jobs {
		if job.ID == otherUserJobID {
			t.Fatalf("leaked other user's distillation job %s", otherUserJobID)
		}
	}

	// 2. Status filter narrows results and rejects invalid statuses.
	var listFailed struct {
		Jobs []KnowledgeDistillationJobResponse `json:"jobs"`
	}
	testutil.Call(t, testHandler.ListPersonalKnowledgeDistillationJobs,
		knowledgeRequest(http.MethodGet, "/api/me/knowledge/distillation-jobs?status=failed", ownerA, nil),
	).Want(http.StatusOK).JSON(&listFailed)
	if len(listFailed.Jobs) != 1 || listFailed.Jobs[0].ID != failedJobID || listFailed.Jobs[0].ErrorCode != "llm_error" {
		t.Fatalf("unexpected failed jobs: %+v", listFailed.Jobs)
	}
	testutil.Call(t, testHandler.ListPersonalKnowledgeDistillationJobs,
		knowledgeRequest(http.MethodGet, "/api/me/knowledge/distillation-jobs?status=bogus", ownerA, nil),
	).Want(http.StatusBadRequest)

	// 3. Retrying another user's job returns 404 (no cross-user disclosure).
	testutil.Call(t, testHandler.RetryPersonalKnowledgeDistillationJob, testutil.WithURLParams(
		knowledgeRequest(http.MethodPost, "/api/me/knowledge/distillation-jobs/"+otherUserJobID+"/retry", ownerA, nil),
		"id", otherUserJobID,
	)).Want(http.StatusNotFound)

	// 4. Retrying a completed job returns 400.
	testutil.Call(t, testHandler.RetryPersonalKnowledgeDistillationJob, testutil.WithURLParams(
		knowledgeRequest(http.MethodPost, "/api/me/knowledge/distillation-jobs/"+completedJobID+"/retry", ownerA, nil),
		"id", completedJobID,
	)).Want(http.StatusBadRequest)

	// 5. Retrying failed and skipped jobs re-queues them and clears error_code.
	var retriedFailed KnowledgeDistillationJobResponse
	testutil.Call(t, testHandler.RetryPersonalKnowledgeDistillationJob, testutil.WithURLParams(
		knowledgeRequest(http.MethodPost, "/api/me/knowledge/distillation-jobs/"+failedJobID+"/retry", ownerA, nil),
		"id", failedJobID,
	)).Want(http.StatusOK).JSON(&retriedFailed)
	if retriedFailed.Status != "queued" || retriedFailed.ErrorCode != "" || retriedFailed.CompletedAt != nil {
		t.Fatalf("unexpected retried failed job: %+v", retriedFailed)
	}

	var retriedSkipped KnowledgeDistillationJobResponse
	testutil.Call(t, testHandler.RetryPersonalKnowledgeDistillationJob, testutil.WithURLParams(
		knowledgeRequest(http.MethodPost, "/api/me/knowledge/distillation-jobs/"+skippedJobID+"/retry", ownerA, nil),
		"id", skippedJobID,
	)).Want(http.StatusOK).JSON(&retriedSkipped)
	if retriedSkipped.Status != "queued" || retriedSkipped.ErrorCode != "" {
		t.Fatalf("unexpected retried skipped job: %+v", retriedSkipped)
	}

	// 6. Retrying an already-queued job returns 400.
	testutil.Call(t, testHandler.RetryPersonalKnowledgeDistillationJob, testutil.WithURLParams(
		knowledgeRequest(http.MethodPost, "/api/me/knowledge/distillation-jobs/"+failedJobID+"/retry", ownerA, nil),
		"id", failedJobID,
	)).Want(http.StatusBadRequest)
}

func TestPersonalKnowledgeCatalogProjectionSearchRankingAndAtomicStatusUpdate(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database test environment not initialized")
	}
	owner := dbfx.User(t, "KB Phase1 Owner", "kb-phase1-"+uuid.NewString()+"@example.com")
	dbfx.Cleanup(t, `DELETE FROM knowledge_document WHERE owner_user_id = $1`, owner)

	createDoc := func(title, summary, content string, tags []string, status string) KnowledgeDocumentResponse {
		t.Helper()
		var out KnowledgeDocumentResponse
		testutil.Call(t, testHandler.CreatePersonalKnowledgeDocument, knowledgeRequest(http.MethodPost, "/api/me/knowledge/documents", owner, map[string]any{
			"title":   title,
			"summary": summary,
			"content": content,
			"tags":    tags,
			"status":  status,
		})).Want(http.StatusCreated).JSON(&out)
		return out
	}

	// Create 4 documents matching "知识库架构" in different fields to verify relevance ranking.
	bodyDoc := createDoc("普通运维笔记", "无关键词摘要", "这里记录了完整的知识库架构演进细节与排障步骤。", []string{"ops"}, "active")
	summaryDoc := createDoc("检索规范", "聚焦知识库架构的索引选型与延迟优化。", "正文仅含其他内容。", []string{"db"}, "active")
	tagDoc := createDoc("团队文档", "日常记录", "正文无匹配词。", []string{"知识库架构"}, "active")
	titleDoc := createDoc("知识库架构设计指南", "总览", "正文内容。", []string{"guide"}, "active")
	literalDoc := createDoc("覆盖率 100%_检查清单", "测试字面通配符", "确保 percent 和 underscore 不被当作 LIKE 通配符。", []string{"qa"}, "active")
	fakeWildcardDoc := createDoc("覆盖率 100XY检查清单", "普通说明文本", "无关内容", []string{"qa"}, "active")

	// 1. include_content=false omits bodies and computes has_more cleanly.
	var catalogResp struct {
		Documents []KnowledgeDocumentResponse `json:"documents"`
		HasMore   bool                        `json:"has_more"`
	}
	testutil.Call(t, testHandler.ListPersonalKnowledgeDocuments,
		knowledgeRequest(http.MethodGet, "/api/me/knowledge/documents?status=active&include_content=false&limit=2", owner, nil),
	).Want(http.StatusOK).JSON(&catalogResp)
	if len(catalogResp.Documents) != 2 {
		t.Fatalf("expected 2 catalog docs, got %d", len(catalogResp.Documents))
	}
	if !catalogResp.HasMore {
		t.Fatal("expected has_more=true when more than 2 active docs exist")
	}
	for _, d := range catalogResp.Documents {
		if d.Content != "" {
			t.Fatalf("expected empty content for include_content=false, got %q on doc %s", d.Content, d.ID)
		}
	}

	// 2. Default (omitted include_content) retains full content for legacy desktop compatibility.
	var legacyResp struct {
		Documents []KnowledgeDocumentResponse `json:"documents"`
		HasMore   bool                        `json:"has_more"`
	}
	testutil.Call(t, testHandler.ListPersonalKnowledgeDocuments,
		knowledgeRequest(http.MethodGet, "/api/me/knowledge/documents?status=active&q=知识库架构&limit=10", owner, nil),
	).Want(http.StatusOK).JSON(&legacyResp)
	if len(legacyResp.Documents) != 4 {
		t.Fatalf("expected 4 CJK search matches, got %d", len(legacyResp.Documents))
	}
	if legacyResp.HasMore {
		t.Fatal("expected has_more=false when all 4 matches fit within limit=10")
	}
	gotOrder := []string{
		legacyResp.Documents[0].ID,
		legacyResp.Documents[1].ID,
		legacyResp.Documents[2].ID,
		legacyResp.Documents[3].ID,
	}
	wantOrder := []string{titleDoc.ID, tagDoc.ID, summaryDoc.ID, bodyDoc.ID}
	for i := range wantOrder {
		if gotOrder[i] != wantOrder[i] {
			t.Fatalf("relevance order mismatch: got %v, want %v (title > tag > summary > body)", gotOrder, wantOrder)
		}
	}
	if legacyResp.Documents[3].Content == "" {
		t.Fatal("expected default list response to include full content for legacy clients")
	}

	// 3. Literal `%` and `_` in q must be escaped and not match arbitrary characters.
	var escapedResp struct {
		Documents []KnowledgeDocumentResponse `json:"documents"`
	}
	testutil.Call(t, testHandler.ListPersonalKnowledgeDocuments,
		knowledgeRequest(http.MethodGet, "/api/me/knowledge/documents?status=active&include_content=false&q=100%25_", owner, nil),
	).Want(http.StatusOK).JSON(&escapedResp)
	if len(escapedResp.Documents) != 1 || escapedResp.Documents[0].ID != literalDoc.ID {
		t.Fatalf("expected only literal doc %s (not %s), got %+v", literalDoc.ID, fakeWildcardDoc.ID, escapedResp.Documents)
	}

	// 4. Atomic UpdateDocument promoting draft -> active sets published_at and clears suggested_target_doc_id.
	var draft KnowledgeDocumentResponse
	testutil.Call(t, testHandler.CreatePersonalKnowledgeDocument, knowledgeRequest(http.MethodPost, "/api/me/knowledge/documents", owner, map[string]any{
		"title":                   "Draft Note",
		"content":                 "Initial draft",
		"status":                  "draft",
		"suggested_action":        "merge",
		"suggested_target_doc_id": titleDoc.ID,
	})).Want(http.StatusCreated).JSON(&draft)

	var promoted KnowledgeDocumentResponse
	testutil.Call(t, testHandler.UpdatePersonalKnowledgeDocument, testutil.WithURLParams(
		knowledgeRequest(http.MethodPatch, "/api/me/knowledge/documents/"+draft.ID, owner, map[string]any{
			"title":   "Promoted Note",
			"content": "Promoted body",
			"status":  "active",
		}),
		"id", draft.ID,
	)).Want(http.StatusOK).JSON(&promoted)
	if promoted.Status != "active" || promoted.Title != "Promoted Note" || promoted.Content != "Promoted body" {
		t.Fatalf("unexpected promoted doc: %+v", promoted)
	}
	if promoted.PublishedAt == nil || promoted.SuggestedTargetDocID != nil || promoted.SuggestedAction != "create" {
		t.Fatalf("expected draft->active update to set published_at and clear merge target, got %+v", promoted)
	}
}

func TestPersonalKnowledgeKindScopeHealthCountsAndAgentAutoSuggestions(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database test environment not initialized")
	}
	owner := dbfx.User(t, "KB Phase3 Owner", "kb-p3-owner-"+uuid.NewString()+"@example.com")
	otherUser := dbfx.User(t, "KB Phase3 Other", "kb-p3-other-"+uuid.NewString()+"@example.com")
	wsID := dbfx.Workspace(t, "KB Phase3 WS", "kb-p3-"+uuid.NewString()[:8])
	dbfx.Member(t, wsID, owner, "owner")
	dbfx.Member(t, wsID, otherUser, "member")
	dbfx.Cleanup(t, `DELETE FROM knowledge_distillation_job WHERE owner_user_id = $1`, owner)
	dbfx.Cleanup(t, `DELETE FROM knowledge_document WHERE owner_user_id = $1`, owner)

	createDoc := func(kind, title, summary, content string, tags []string, sourceWS *string) KnowledgeDocumentResponse {
		t.Helper()
		payload := map[string]any{
			"kind":    kind,
			"title":   title,
			"summary": summary,
			"content": content,
			"tags":    tags,
			"status":  "active",
		}
		if sourceWS != nil {
			payload["source_type"] = "issue"
			payload["source_workspace_id"] = *sourceWS
		}
		var out KnowledgeDocumentResponse
		testutil.Call(t, testHandler.CreatePersonalKnowledgeDocument, knowledgeRequest(http.MethodPost, "/api/me/knowledge/documents", owner, payload)).Want(http.StatusCreated).JSON(&out)
		return out
	}

	// Seed 10 realistic cards/memories/notes across distinct engineering topics.
	docPgTrgm := createDoc("card", "PostgreSQL pg_trgm 中文检索规范", "使用 gin_trgm_ops 并转义通配符", "全文详情。", []string{"pg_trgm", "postgres"}, nil)
	docKeychain := createDoc("memory", "macOS Keychain 签名踩坑", "CI 构建 codesign 前需先 unlock-keychain", "踩坑过程。", []string{"keychain", "codesign"}, &wsID)
	docRedis := createDoc("card", "Redis Sentinel 故障切换手册", "哨兵主从切换超时参数配置", "切换步骤。", []string{"redis", "sentinel"}, nil)
	docPlaywright := createDoc("memory", "Playwright 冷编译超时排障", "Next.js 懒编译前需先预热路由", "排障记录。", []string{"playwright", "nextjs"}, &wsID)
	docDocker := createDoc("card", "Docker Buildx 跨架构镜像构建", "arm64 主机构建 amd64 镜像规范", "构建命令。", []string{"docker", "buildx"}, nil)
	docOAuth := createDoc("note", "OAuth2 PKCE 令牌刷新设计", "桌面端与 Web 端刷新令牌轮换策略", "设计说明。", []string{"oauth2", "pkce"}, nil)
	docTiptap := createDoc("memory", "Tiptap 挂载前丢字问题记录", "使用 ContentEditorRef 在保存前同步内容", "修复经验。", []string{"tiptap", "prosemirror"}, nil)
	docKafka := createDoc("card", "Kafka 消费者重平衡调优", "max.poll.interval.ms 与会话超时配比", "参数表。", []string{"kafka", "rebalance"}, nil)
	docElectron := createDoc("memory", "Electron 沙箱预加载打包约束", "preload 必须内联 @electron-toolkit/preload", "打包原因。", []string{"electron", "preload"}, nil)
	docGraphQL := createDoc("note", "GraphQL DataLoader 批处理指南", "消除解析器 N+1 查询", "实现方式。", []string{"graphql", "dataloader"}, nil)
	_ = docGraphQL

	// 1. Kind filter + global scope filter + invalid filter rejection.
	var cardsResp struct {
		Documents []KnowledgeDocumentResponse `json:"documents"`
	}
	testutil.Call(t, testHandler.ListPersonalKnowledgeDocuments,
		knowledgeRequest(http.MethodGet, "/api/me/knowledge/documents?status=active&kind=card&include_content=false", owner, nil),
	).Want(http.StatusOK).JSON(&cardsResp)
	if len(cardsResp.Documents) != 4 {
		t.Fatalf("expected 4 card docs, got %d", len(cardsResp.Documents))
	}
	for _, d := range cardsResp.Documents {
		if d.Kind != "card" {
			t.Fatalf("expected kind=card, got %q", d.Kind)
		}
	}

	var globalMemoriesResp struct {
		Documents []KnowledgeDocumentResponse `json:"documents"`
	}
	testutil.Call(t, testHandler.ListPersonalKnowledgeDocuments,
		knowledgeRequest(http.MethodGet, "/api/me/knowledge/documents?status=active&kind=memory&scope=global&include_content=false", owner, nil),
	).Want(http.StatusOK).JSON(&globalMemoriesResp)
	// 2 of 4 memories have source_workspace_id set; only 2 global memories remain.
	if len(globalMemoriesResp.Documents) != 2 {
		t.Fatalf("expected 2 global memory docs, got %d", len(globalMemoriesResp.Documents))
	}

	testutil.Call(t, testHandler.ListPersonalKnowledgeDocuments,
		knowledgeRequest(http.MethodGet, "/api/me/knowledge/documents?kind=bogus", owner, nil),
	).Want(http.StatusBadRequest)
	testutil.Call(t, testHandler.ListPersonalKnowledgeDocuments,
		knowledgeRequest(http.MethodGet, "/api/me/knowledge/documents?scope=bogus", owner, nil),
	).Want(http.StatusBadRequest)

	// 2. Distillation health fields in /api/me/knowledge/counts.
	dbfx.Insert(t, "knowledge_distillation_job", testutil.Cols{
		"owner_user_id":       owner,
		"source_type":         "chat",
		"source_workspace_id": wsID,
		"source_ref_id":       uuid.NewString(),
		"trigger_mode":        "auto",
		"status":              "queued",
	})
	dbfx.Insert(t, "knowledge_distillation_job", testutil.Cols{
		"owner_user_id":       owner,
		"source_type":         "issue",
		"source_workspace_id": wsID,
		"source_ref_id":       uuid.NewString(),
		"trigger_mode":        "auto",
		"status":              "failed",
		"error_code":          "llm_error",
	})
	var countsResp service.DocumentCounts
	testutil.Call(t, testHandler.GetPersonalKnowledgeCounts,
		knowledgeRequest(http.MethodGet, "/api/me/knowledge/counts", owner, nil),
	).Want(http.StatusOK).JSON(&countsResp)
	if countsResp.Active != 10 || countsResp.DistillationQueued != 1 || countsResp.DistillationFailed != 1 {
		t.Fatalf("unexpected counts health payload: %+v", countsResp)
	}

	// 3. Replay 8 relevant non-@ prompts + 2 unrelated prompts against SuggestKnowledgeForTask.
	ctx := context.Background()
	ownerUUID := parseUUID(owner)
	replayCases := []struct {
		prompt string
		wantID string
	}{
		{"优化 pg_trgm 中文检索慢查询", docPgTrgm.ID},
		{"CI macOS codesign keychain 失败排查", docKeychain.ID},
		{"调整 Redis Sentinel 故障切换超时", docRedis.ID},
		{"修复 Playwright 跑 Nextjs 路由超时", docPlaywright.ID},
		{"配置 Docker Buildx 跨平台构建", docDocker.ID},
		{"排查 OAuth2 PKCE 刷新逻辑", docOAuth.ID},
		{"解决 Tiptap prosemirror 保存丢字", docTiptap.ID},
		{"优化 Kafka rebalance 会话参数", docKafka.ID},
		{"修复 Electron preload 打包报错", docElectron.ID},
	}
	for _, tc := range replayCases {
		got, err := testHandler.PersonalKnowledgeService.SuggestKnowledgeForTask(ctx, ownerUUID, []string{tc.prompt}, nil, 5)
		if err != nil {
			t.Fatalf("SuggestKnowledgeForTask(%q): %v", tc.prompt, err)
		}
		found := false
		for _, item := range got {
			if item.ID == tc.wantID {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("prompt %q missed expected note %s in Top-5: %+v", tc.prompt, tc.wantID, got)
		}
	}

	unrelatedPrompts := []string{
		"Update footer copyright year to 2027",
		"调整登录页按钮圆角样式",
	}
	for _, prompt := range unrelatedPrompts {
		got, err := testHandler.PersonalKnowledgeService.SuggestKnowledgeForTask(ctx, ownerUUID, []string{prompt}, nil, 5)
		if err != nil {
			t.Fatalf("SuggestKnowledgeForTask(%q): %v", prompt, err)
		}
		if len(got) != 0 {
			t.Fatalf("unrelated prompt %q should produce 0 suggestions, got %+v", prompt, got)
		}
	}

	// 4. Verify handler populateReferencedPersonalKnowledge attaches SuggestedKnowledge
	// for same-owner direct tasks, excludes explicit @ mentions, and NEVER leaks cross-user or group chat.
	rt := db.AgentRuntime{
		ID:          parseUUID(uuid.NewString()),
		WorkspaceID: parseUUID(wsID),
		OwnerID:     ownerUUID,
	}
	sameOwnerIssueID := dbfx.Issue(t, "排查 pg_trgm 中文检索索引失效", testutil.Cols{
		"workspace_id": wsID,
		"creator_type": "member",
		"creator_id":   owner,
		"description":  "没有手敲 @，请根据现有 pg_trgm 规范排查。",
	})
	sameOwnerTask := &db.AgentTaskQueue{
		ID:              parseUUID(uuid.NewString()),
		IssueID:         parseUUID(sameOwnerIssueID),
		InitiatorUserID: ownerUUID,
	}
	sameOwnerResp := &AgentTaskResponse{WorkspaceID: wsID}
	testHandler.populateReferencedPersonalKnowledge(ctx, sameOwnerTask, rt, sameOwnerResp)
	if len(sameOwnerResp.SuggestedKnowledge) == 0 || sameOwnerResp.SuggestedKnowledge[0].ID != docPgTrgm.ID {
		t.Fatalf("expected same-owner task to auto-suggest %s, got %+v", docPgTrgm.ID, sameOwnerResp.SuggestedKnowledge)
	}

	// Explicitly @-mentioned notes appear in ReferencedKnowledge and are excluded from SuggestedKnowledge.
	explicitIssueID := dbfx.Issue(t, "排查 pg_trgm 中文检索索引失效", testutil.Cols{
		"workspace_id": wsID,
		"creator_type": "member",
		"creator_id":   owner,
		"description":  "参考 [@PostgreSQL pg_trgm](mention://knowledge/" + docPgTrgm.ID + ") 并检查 Redis Sentinel 故障切换。",
	})
	explicitTask := &db.AgentTaskQueue{
		ID:              parseUUID(uuid.NewString()),
		IssueID:         parseUUID(explicitIssueID),
		InitiatorUserID: ownerUUID,
	}
	explicitResp := &AgentTaskResponse{WorkspaceID: wsID}
	testHandler.populateReferencedPersonalKnowledge(ctx, explicitTask, rt, explicitResp)
	if len(explicitResp.ReferencedKnowledge) != 1 || explicitResp.ReferencedKnowledge[0].ID != docPgTrgm.ID {
		t.Fatalf("expected explicit mention %s in ReferencedKnowledge, got %+v", docPgTrgm.ID, explicitResp.ReferencedKnowledge)
	}
	for _, s := range explicitResp.SuggestedKnowledge {
		if s.ID == docPgTrgm.ID {
			t.Fatalf("explicitly referenced note %s must not be duplicated in SuggestedKnowledge: %+v", docPgTrgm.ID, explicitResp.SuggestedKnowledge)
		}
	}

	// Autopilot runs (even with IssueID + InitiatorUserID set) must receive 0 suggestions and 0 references.
	autopilotTask := &db.AgentTaskQueue{
		ID:              parseUUID(uuid.NewString()),
		IssueID:         parseUUID(sameOwnerIssueID),
		AutopilotRunID:  parseUUID(uuid.NewString()),
		InitiatorUserID: ownerUUID,
	}
	autopilotResp := &AgentTaskResponse{WorkspaceID: wsID}
	testHandler.populateReferencedPersonalKnowledge(ctx, autopilotTask, rt, autopilotResp)
	if len(autopilotResp.SuggestedKnowledge) != 0 || len(autopilotResp.ReferencedKnowledge) != 0 {
		t.Fatalf("autopilot task must never receive personal knowledge, got sug=%+v ref=%+v", autopilotResp.SuggestedKnowledge, autopilotResp.ReferencedKnowledge)
	}

	// Group chat must receive 0 automatic suggestions.
	groupResp := &AgentTaskResponse{WorkspaceID: wsID, ChatChannelType: "lark", ChatType: "group"}
	testHandler.populateReferencedPersonalKnowledge(ctx, sameOwnerTask, rt, groupResp)
	if len(groupResp.SuggestedKnowledge) != 0 {
		t.Fatalf("group chat must never receive suggested knowledge, got %+v", groupResp.SuggestedKnowledge)
	}

	// Cross-user task (otherUser triggers owner's runtime) must receive 0 automatic suggestions.
	crossUserIssueID := dbfx.Issue(t, "排查 pg_trgm 中文检索索引失效", testutil.Cols{
		"workspace_id": wsID,
		"creator_type": "member",
		"creator_id":   otherUser,
		"description":  "跨用户任务不应自动注入 runtime 所有者的个人知识。",
	})
	crossUserTask := &db.AgentTaskQueue{
		ID:              parseUUID(uuid.NewString()),
		IssueID:         parseUUID(crossUserIssueID),
		InitiatorUserID: parseUUID(otherUser),
	}
	crossUserResp := &AgentTaskResponse{WorkspaceID: wsID}
	testHandler.populateReferencedPersonalKnowledge(ctx, crossUserTask, rt, crossUserResp)
	if len(crossUserResp.SuggestedKnowledge) != 0 {
		t.Fatalf("cross-user task must never receive suggested knowledge, got %+v", crossUserResp.SuggestedKnowledge)
	}
}
