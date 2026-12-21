package handler

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func (f *taskCodeReviewFixture) cleanupFeedback(t *testing.T) {
	t.Helper()
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM task_code_review_submission WHERE task_id = $1`, f.taskID)
		_, _ = testPool.Exec(context.Background(), `DELETE FROM task_code_review_comment WHERE task_id = $1`, f.taskID)
	})
}

func (f *taskCodeReviewFixture) seedSnapshot(t *testing.T, seq int, isFinal bool) {
	t.Helper()
	f.report(t, protocol.TaskCodeReviewReport{
		ExecutionMode:   protocol.CodeReviewExecutionModeWorktree,
		GitBranch:       "agent/review-branch",
		RelativeWorkDir: "repo",
		BaseTreeOID:     "1111111111111111111111111111111111111111",
		CurrentTreeOID:  "2222222222222222222222222222222222222222",
		AttributionMode: protocol.CodeReviewAttributionIsolatedWorktree,
		IsFinal:         isFinal,
		TotalFiles:      1,
		TotalAdditions:  2,
		TotalDeletions:  1,
		SnapshotSeq:     seq,
		Files: []protocol.TaskCodeReviewFileReport{
			{
				RepoPath:  "backend",
				GitBranch: "agent/review-branch",
				Path:      "main.go",
				Status:    protocol.CodeReviewFileStatusModified,
				Additions: 2,
				Deletions: 1,
				Patch:     "@@ -1,2 +1,3 @@\n package main\n-func old() {}\n+func main() {}\n+func helper() {}\n",
			},
		},
	}).Want(http.StatusOK)
}

func TestTaskCodeReview_InlineCommentCRUDAndLiveRefreshDurability(t *testing.T) {
	f := newTaskCodeReviewFixture(t)
	f.cleanupFeedback(t)
	f.seedSnapshot(t, 1, false)

	// Add a second regular member in the workspace and grant them invocation access
	// to the fixture agent so they pass requireTaskReadAccess and exercise
	// comment-level author/admin authorization.
	otherUserID := dbfx.User(t, "Reviewer Peer", "peer-"+uuid.NewString()+"@multica.test")
	dbfx.Insert(t, "member", testutil.Cols{
		"workspace_id": testWorkspaceID,
		"user_id":      otherUserID,
		"role":         "member",
	})
	if _, err := testPool.Exec(context.Background(), `UPDATE agent SET permission_mode = 'public_to' WHERE id = $1`, f.agentID); err != nil {
		t.Fatalf("make agent public_to: %v", err)
	}
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{
		"agent_id":    f.agentID,
		"target_type": "member",
		"target_id":   otherUserID,
	})

	// 1. Machine/agent actor cannot post code review comments.
	agentReq := testutil.WithURLParams(
		newRequest(http.MethodPost, "/api/tasks/"+f.taskID+"/code-review/comments", map[string]any{
			"repo_path":   "backend",
			"file_path":   "main.go",
			"side":        "new",
			"line_number": 3,
			"content":     "agent attempt",
		}),
		"taskId", f.taskID,
	)
	agentReq.Header.Set("X-Actor-Source", "task_token")
	testutil.Call(t, testHandler.CreateTaskCodeReviewComment, agentReq).Want(http.StatusForbidden)

	// 2. Human member creates an inline comment on line 3.
	var created protocol.TaskCodeReviewCommentResponse
	createReq := testutil.WithURLParams(
		newRequest(http.MethodPost, "/api/tasks/"+f.taskID+"/code-review/comments", map[string]any{
			"repo_path":    "backend",
			"file_path":    "main.go",
			"side":         "new",
			"line_number":  3,
			"hunk_header":  "@@ -1,2 +1,3 @@",
			"code_excerpt": "func helper() {}",
			"content":      "Please handle the error here.",
		}),
		"taskId", f.taskID,
	)
	testutil.Call(t, testHandler.CreateTaskCodeReviewComment, createReq).Want(http.StatusCreated).JSON(&created)
	if created.ID == "" || created.Status != protocol.CodeReviewCommentStatusOpen || created.LineNumber != 3 || created.RepoPath != "backend" {
		t.Fatalf("unexpected created comment: %+v", created)
	}

	// 3. Another member cannot edit author's content or delete it, but CAN resolve it.
	peerEditReq := testutil.WithURLParams(
		newRequest(http.MethodPatch, "/api/tasks/"+f.taskID+"/code-review/comments/"+created.ID, map[string]any{
			"content": "hijacked",
		}),
		"taskId", f.taskID, "commentId", created.ID,
	)
	peerEditReq.Header.Set("X-User-ID", otherUserID)
	peerEditResp := testutil.Call(t, testHandler.UpdateTaskCodeReviewComment, peerEditReq).Want(http.StatusForbidden).Map()
	if !strings.Contains(peerEditResp["error"].(string), "comment author") {
		t.Fatalf("expected comment-author forbidden error, got %v", peerEditResp)
	}

	peerDeleteReq := testutil.WithURLParams(
		newRequest(http.MethodDelete, "/api/tasks/"+f.taskID+"/code-review/comments/"+created.ID, nil),
		"taskId", f.taskID, "commentId", created.ID,
	)
	peerDeleteReq.Header.Set("X-User-ID", otherUserID)
	peerDelResp := testutil.Call(t, testHandler.DeleteTaskCodeReviewComment, peerDeleteReq).Want(http.StatusForbidden).Map()
	if !strings.Contains(peerDelResp["error"].(string), "comment author") {
		t.Fatalf("expected comment-author delete forbidden error, got %v", peerDelResp)
	}

	var resolved protocol.TaskCodeReviewCommentResponse
	peerResolveReq := testutil.WithURLParams(
		newRequest(http.MethodPatch, "/api/tasks/"+f.taskID+"/code-review/comments/"+created.ID, map[string]any{
			"status": "resolved",
		}),
		"taskId", f.taskID, "commentId", created.ID,
	)
	peerResolveReq.Header.Set("X-User-ID", otherUserID)
	testutil.Call(t, testHandler.UpdateTaskCodeReviewComment, peerResolveReq).Want(http.StatusOK).JSON(&resolved)
	if resolved.Status != protocol.CodeReviewCommentStatusResolved || resolved.ResolvedAt == "" {
		t.Fatalf("expected resolved status, got %+v", resolved)
	}

	// 4. Author edits content and reopens it.
	var edited protocol.TaskCodeReviewCommentResponse
	editReq := testutil.WithURLParams(
		newRequest(http.MethodPatch, "/api/tasks/"+f.taskID+"/code-review/comments/"+created.ID, map[string]any{
			"content": "Please handle and wrap the error here.",
			"status":  "open",
		}),
		"taskId", f.taskID, "commentId", created.ID,
	)
	testutil.Call(t, testHandler.UpdateTaskCodeReviewComment, editReq).Want(http.StatusOK).JSON(&edited)
	if edited.Content != "Please handle and wrap the error here." || edited.Status != protocol.CodeReviewCommentStatusOpen {
		t.Fatalf("unexpected edited comment: %+v", edited)
	}

	// 5. Multi-byte UTF-8 excerpt > 500 bytes is truncated cleanly on a rune boundary without PG 22021.
	longChinese := strings.Repeat("中文代码注释测试", 40) // > 900 bytes
	var utf8Comment protocol.TaskCodeReviewCommentResponse
	testutil.Call(t, testHandler.CreateTaskCodeReviewComment, testutil.WithURLParams(
		newRequest(http.MethodPost, "/api/tasks/"+f.taskID+"/code-review/comments", map[string]any{
			"repo_path":    "backend",
			"file_path":    "main.go",
			"side":         "new",
			"line_number":  4,
			"hunk_header":  longChinese,
			"code_excerpt": longChinese,
			"content":      "Check UTF-8 truncation",
		}),
		"taskId", f.taskID,
	)).Want(http.StatusCreated).JSON(&utf8Comment)
	if len(utf8Comment.CodeExcerpt) > maxCodeReviewExcerptBytes || len(utf8Comment.HunkHeader) > maxCodeReviewHunkHeaderLen {
		t.Fatalf("expected truncated UTF-8 strings within limits, got excerpt=%d hunk=%d", len(utf8Comment.CodeExcerpt), len(utf8Comment.HunkHeader))
	}

	// 6. PATCH with valid content and invalid status must fail atomically without updating content.
	testutil.Call(t, testHandler.UpdateTaskCodeReviewComment, testutil.WithURLParams(
		newRequest(http.MethodPatch, "/api/tasks/"+f.taskID+"/code-review/comments/"+utf8Comment.ID, map[string]any{
			"content": "should not persist",
			"status":  "bogus",
		}),
		"taskId", f.taskID, "commentId", utf8Comment.ID,
	)).Want(http.StatusBadRequest)
	var afterBadPatch protocol.TaskCodeReviewSummaryResponse
	f.getSummary(t).Want(http.StatusOK).JSON(&afterBadPatch)
	for _, c := range afterBadPatch.Comments {
		if c.ID == utf8Comment.ID && c.Content != "Check UTF-8 truncation" {
			t.Fatalf("invalid PATCH status partially mutated content: %q", c.Content)
		}
	}

	// 7. A live snapshot refresh recreates task_code_review_file rows; inline comments survive!
	f.seedSnapshot(t, 2, true)
	var summary protocol.TaskCodeReviewSummaryResponse
	f.getSummary(t).Want(http.StatusOK).JSON(&summary)
	if !summary.IsFinal || summary.OpenCommentCount != 2 || summary.TotalCommentCount != 2 || len(summary.Comments) != 2 {
		t.Fatalf("comment lost after snapshot refresh: %+v", summary)
	}
	if summary.Comments[0].ID != created.ID || summary.Comments[0].Content != edited.Content {
		t.Fatalf("unexpected surviving comment: %+v", summary.Comments[0])
	}

	// 8. Author deletes comments.
	for _, cid := range []string{created.ID, utf8Comment.ID} {
		delReq := testutil.WithURLParams(
			newRequest(http.MethodDelete, "/api/tasks/"+f.taskID+"/code-review/comments/"+cid, nil),
			"taskId", f.taskID, "commentId", cid,
		)
		testutil.Call(t, testHandler.DeleteTaskCodeReviewComment, delReq).Want(http.StatusNoContent)
	}

	f.getSummary(t).Want(http.StatusOK).JSON(&summary)
	if summary.TotalCommentCount != 0 || len(summary.Comments) != 0 {
		t.Fatalf("expected 0 comments after delete, got %+v", summary.Comments)
	}
}

func TestTaskCodeReview_SubmitVerdictAndDispatchLoop(t *testing.T) {
	f := newTaskCodeReviewFixture(t)
	f.cleanupFeedback(t)
	f.seedSnapshot(t, 1, true)

	// Mark the existing task completed so a follow-up revision task can enqueue cleanly.
	_, err := testPool.Exec(context.Background(), `UPDATE agent_task_queue SET status = 'completed' WHERE id = $1`, f.taskID)
	if err != nil {
		t.Fatalf("mark task completed: %v", err)
	}
	// Ensure runtime is online so triggerTasksForComment can enqueue a follow-up task.
	_, err = testPool.Exec(context.Background(), `UPDATE agent_runtime SET status = 'online', last_seen_at = now() WHERE id = $1`, f.runtimeID)
	if err != nil {
		t.Fatalf("mark runtime online: %v", err)
	}

	// 1. Requesting changes with empty summary and 0 comments is rejected.
	emptySubmitReq := testutil.WithURLParams(
		newRequest(http.MethodPost, "/api/tasks/"+f.taskID+"/code-review/submit", map[string]any{
			"verdict": "changes_requested",
		}),
		"taskId", f.taskID,
	)
	testutil.Call(t, testHandler.SubmitTaskCodeReview, emptySubmitReq).Want(http.StatusBadRequest)

	// 2. Add an inline comment and submit changes_requested with dispatch_to_agent=true.
	var c1 protocol.TaskCodeReviewCommentResponse
	testutil.Call(t, testHandler.CreateTaskCodeReviewComment, testutil.WithURLParams(
		newRequest(http.MethodPost, "/api/tasks/"+f.taskID+"/code-review/comments", map[string]any{
			"repo_path":    "backend",
			"file_path":    "main.go",
			"side":         "new",
			"line_number":  3,
			"code_excerpt": "func helper() {}",
			"content":      "Add unit tests for helper.",
		}),
		"taskId", f.taskID,
	)).Want(http.StatusCreated).JSON(&c1)

	dispatch := true
	var submitResp submitTaskCodeReviewResponse
	submitReq := testutil.WithURLParams(
		newRequest(http.MethodPost, "/api/tasks/"+f.taskID+"/code-review/submit", map[string]any{
			"verdict":           "changes_requested",
			"summary":           "Looks close, please address the inline note.",
			"dispatch_to_agent": dispatch,
		}),
		"taskId", f.taskID,
	)
	testutil.Call(t, testHandler.SubmitTaskCodeReview, submitReq).Want(http.StatusCreated).JSON(&submitResp)

	if submitResp.ReviewStatus != protocol.CodeReviewStatusChangesRequested {
		t.Fatalf("expected changes_requested, got %q", submitResp.ReviewStatus)
	}
	if submitResp.IssueCommentID == "" {
		t.Fatalf("expected issue_comment_id to be created")
	}
	if len(submitResp.DispatchedCommentIDs) != 1 || submitResp.DispatchedCommentIDs[0] != c1.ID {
		t.Fatalf("expected c1 dispatched, got %v", submitResp.DispatchedCommentIDs)
	}

	// Verify the Issue comment content contains the agent mention, summary, file path, line, and inline body.
	var commentContent string
	err = testPool.QueryRow(context.Background(), `SELECT content FROM comment WHERE id = $1`, submitResp.IssueCommentID).Scan(&commentContent)
	if err != nil {
		t.Fatalf("load generated issue comment: %v", err)
	}
	for _, want := range []string{
		"mention://agent/" + f.agentID,
		"Looks close, please address the inline note.",
		"backend/main.go",
		"L3",
		"Add unit tests for helper.",
		"func helper() {}",
	} {
		if !strings.Contains(commentContent, want) {
			t.Errorf("issue comment missing %q:\n%s", want, commentContent)
		}
	}

	// Verify GET summary reflects review status, submission history, and comment dispatched_at.
	var summary protocol.TaskCodeReviewSummaryResponse
	f.getSummary(t).Want(http.StatusOK).JSON(&summary)
	if summary.ReviewStatus != protocol.CodeReviewStatusChangesRequested ||
		summary.ReviewIssueCommentID != submitResp.IssueCommentID ||
		len(summary.Submissions) != 1 ||
		len(summary.Comments) != 1 ||
		summary.Comments[0].DispatchedAt == "" ||
		summary.Comments[0].DispatchedIssueCommentID != submitResp.IssueCommentID {
		t.Fatalf("unexpected summary after submit: %+v", summary)
	}

	// 3. Subsequent changes_requested without new comments or summary fails because c1 was already dispatched.
	testutil.Call(t, testHandler.SubmitTaskCodeReview, testutil.WithURLParams(
		newRequest(http.MethodPost, "/api/tasks/"+f.taskID+"/code-review/submit", map[string]any{
			"verdict": "changes_requested",
		}),
		"taskId", f.taskID,
	)).Want(http.StatusBadRequest)

	// 4. Approve review with issue sync must NOT mark a new open inline comment as dispatched.
	var c2 protocol.TaskCodeReviewCommentResponse
	testutil.Call(t, testHandler.CreateTaskCodeReviewComment, testutil.WithURLParams(
		newRequest(http.MethodPost, "/api/tasks/"+f.taskID+"/code-review/comments", map[string]any{
			"repo_path":   "backend",
			"file_path":   "main.go",
			"side":        "new",
			"line_number": 2,
			"content":     "Minor follow-up nit",
		}),
		"taskId", f.taskID,
	)).Want(http.StatusCreated).JSON(&c2)

	syncApproval := true
	var approveResp submitTaskCodeReviewResponse
	testutil.Call(t, testHandler.SubmitTaskCodeReview, testutil.WithURLParams(
		newRequest(http.MethodPost, "/api/tasks/"+f.taskID+"/code-review/submit", map[string]any{
			"verdict":           "approved",
			"summary":           "LGTM!",
			"dispatch_to_agent": syncApproval,
		}),
		"taskId", f.taskID,
	)).Want(http.StatusCreated).JSON(&approveResp)
	if approveResp.ReviewStatus != protocol.CodeReviewStatusApproved ||
		approveResp.IssueCommentID == "" ||
		len(approveResp.DispatchedCommentIDs) != 0 ||
		approveResp.Submission.CommentCount != 0 ||
		len(approveResp.TriggerOutcomes) != 0 {
		t.Fatalf("unexpected approve response: %+v", approveResp)
	}

	f.getSummary(t).Want(http.StatusOK).JSON(&summary)
	if summary.ReviewStatus != protocol.CodeReviewStatusApproved || len(summary.Submissions) != 2 {
		t.Fatalf("unexpected summary after approve: %+v", summary)
	}
	for _, c := range summary.Comments {
		if c.ID == c2.ID && c.DispatchedAt != "" {
			t.Fatalf("approval submission must not mark open comment c2 as dispatched: %+v", c)
		}
	}
}
