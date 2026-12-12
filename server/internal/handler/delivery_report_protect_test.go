package handler

import (
	"context"
	"fmt"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const protectedQAReport = "RETRY-1 results\n\n```multica-delivery\n" +
	`{"commit":"%s","verdict":"pass","command":"go test -count=1 ./retry","passed":2,"failed":0,"skipped":0}` + "\n```"

// protectedReportScene is a running feature-delivery QA task whose real
// report (posted with its own task token) is a reply to the leader's dispatch.
type protectedReportScene struct {
	runningQADelivery
	task   string
	report string
}

func newProtectedReportScene(t *testing.T) protectedReportScene {
	t.Helper()
	scene := newRunningQADelivery(t)
	task := scene.f.task(t, scene.qa)
	report := scene.f.say(t, scene.qa, scene.dispatch, fmt.Sprintf(protectedQAReport, scene.target.Candidate.Commit))
	return protectedReportScene{runningQADelivery: scene, task: task.ID, report: report.ID}
}

// adminCommentRequest is testUserID (workspace owner) on a JWT session.
func adminCommentRequest(method, commentID string, body any) *http.Request {
	req := testutil.WithURLParams(testutil.JSONRequest(method, "/api/comments/"+commentID, body), "commentId", commentID)
	return testutil.WithHeaders(req, "X-User-ID", testUserID, "X-Workspace-ID", testWorkspaceID)
}

// authorCommentRequest carries the verified task binding the auth middleware
// derives from the QA task's own token.
func (s protectedReportScene) authorCommentRequest(t *testing.T, method, commentID string, body any) *http.Request {
	t.Helper()
	req := adminCommentRequest(method, commentID, body)
	req.Header.Set("X-Actor-Source", "task_token")
	req.Header.Set("X-Agent-ID", s.qa)
	req.Header.Set("X-Task-ID", s.task)
	token := db.TaskToken{ID: parseUUID(uuid.NewString()), TaskID: parseUUID(s.task), AgentID: parseUUID(s.qa), UserID: parseUUID(testUserID), WorkspaceID: parseUUID(testWorkspaceID)}
	ctx := auth.WithAuthenticatedPrincipal(req.Context(), auth.AuthenticatedPrincipal{UserID: testUserID, Kind: auth.CredentialTask})
	return req.WithContext(auth.WithVerifiedTaskToken(ctx, token))
}

func wantDeliveryReportProtected(t *testing.T, out map[string]any) {
	t.Helper()
	if out["code"] != "delivery_report_protected" || out["error"] != "delivery_report_protected" {
		t.Fatalf("refusal = %v, want code delivery_report_protected", out)
	}
	if recovery, _ := out["recovery"].(string); recovery == "" {
		t.Fatalf("refusal %v carries no recovery step", out)
	}
}

func (s protectedReportScene) reportRow(t *testing.T) (content, sourceTask string, rows int) {
	t.Helper()
	rows = dbfx.Count(t, "SELECT count(*) FROM comment WHERE id=$1", s.report)
	if rows == 1 {
		dbfx.QueryRow(t, "SELECT content, COALESCE(source_task_id::text,'') FROM comment WHERE id=$1", s.report).Scan(&content, &sourceTask)
	}
	return content, sourceTask, rows
}

// A workspace owner may manage other people's comments, but an agent's
// delivery report is the gate's evidence. Deleting or rewriting it before the
// task completes loses the verdict; after completion it erases the trail.
func TestDeliveryReportProtectedFromNonAuthor(t *testing.T) {
	t.Run("admin_delete_report", func(t *testing.T) {
		s := newProtectedReportScene(t)
		before, _, _ := s.reportRow(t)
		out := testutil.Call(t, testHandler.DeleteComment, adminCommentRequest("DELETE", s.report, nil)).Want(http.StatusConflict).Map()
		wantDeliveryReportProtected(t, out)
		if content, source, rows := s.reportRow(t); rows != 1 || content != before || source != s.task {
			t.Fatalf("report after refused delete: rows=%d source=%q changed=%v", rows, source, content != before)
		}
		var status string
		dbfx.QueryRow(t, "SELECT status FROM agent_task_queue WHERE id=$1", s.task).Scan(&status)
		if status != "running" {
			t.Fatalf("refused delete left the QA task %s", status)
		}
	})

	t.Run("admin_edit_report", func(t *testing.T) {
		s := newProtectedReportScene(t)
		before, _, _ := s.reportRow(t)
		out := testutil.Call(t, testHandler.UpdateComment, adminCommentRequest("PUT", s.report, map[string]any{"content": "rewritten by an admin"})).Want(http.StatusConflict).Map()
		wantDeliveryReportProtected(t, out)
		if content, source, _ := s.reportRow(t); content != before || source != s.task {
			t.Fatalf("refused edit changed the report: source=%q changed=%v", source, content != before)
		}
	})

	t.Run("admin_replace_report_attachments", func(t *testing.T) {
		s := newProtectedReportScene(t)
		before, _, _ := s.reportRow(t)
		out := testutil.Call(t, testHandler.UpdateComment, adminCommentRequest("PUT", s.report, map[string]any{"content": before, "attachment_ids": []string{}})).Want(http.StatusConflict).Map()
		wantDeliveryReportProtected(t, out)
	})

	t.Run("admin_delete_parent_of_report", func(t *testing.T) {
		s := newProtectedReportScene(t)
		out := testutil.Call(t, testHandler.DeleteComment, adminCommentRequest("DELETE", s.dispatch, nil)).Want(http.StatusConflict).Map()
		wantDeliveryReportProtected(t, out)
		if dbfx.Count(t, "SELECT count(*) FROM comment WHERE id = ANY($1::uuid[])", []string{s.dispatch, s.report}) != 2 {
			t.Fatal("deleting the dispatch cascaded into the delivery report")
		}
		// The dispatch is the QA task's trigger, so only the handler preflight
		// keeps a refused thread delete from cancelling it first.
		var status string
		dbfx.QueryRow(t, "SELECT status FROM agent_task_queue WHERE id=$1", s.task).Scan(&status)
		if status != "running" {
			t.Fatalf("refused thread delete left the QA task %s", status)
		}
	})

	t.Run("author_deletes_parent_of_report", func(t *testing.T) {
		// The leader wrote the dispatch; the report under it belongs to QA.
		s := newProtectedReportScene(t)
		var leaderTask string
		dbfx.QueryRow(t, "SELECT source_task_id::text FROM comment WHERE id=$1", s.dispatch).Scan(&leaderTask)
		req := adminCommentRequest("DELETE", s.dispatch, nil)
		req.Header.Set("X-Actor-Source", "task_token")
		token := db.TaskToken{ID: parseUUID(uuid.NewString()), TaskID: parseUUID(leaderTask), AgentID: parseUUID(s.f.leader), UserID: parseUUID(testUserID), WorkspaceID: parseUUID(testWorkspaceID)}
		ctx := auth.WithAuthenticatedPrincipal(req.Context(), auth.AuthenticatedPrincipal{UserID: testUserID, Kind: auth.CredentialTask})
		out := testutil.Call(t, testHandler.DeleteComment, req.WithContext(auth.WithVerifiedTaskToken(ctx, token))).Want(http.StatusConflict).Map()
		wantDeliveryReportProtected(t, out)
	})
}

// The guard covers only evidence. Everything else keeps the existing author
// or owner/admin management rules.
func TestDeliveryReportProtectionLeavesOtherCommentsManageable(t *testing.T) {
	t.Run("admin_deletes_unmarked_agent_comment", func(t *testing.T) {
		s := newProtectedReportScene(t)
		note := s.f.say(t, s.qa, s.dispatch, "Progress: starting the retry checks.")
		testutil.Call(t, testHandler.DeleteComment, adminCommentRequest("DELETE", note.ID, nil)).Want(http.StatusNoContent)
		if dbfx.Count(t, "SELECT count(*) FROM comment WHERE id=$1", note.ID) != 0 {
			t.Fatal("ordinary agent comment survived an admin delete")
		}
	})

	t.Run("admin_deletes_thread_without_report", func(t *testing.T) {
		issue := dbfx.Issue(t, "Thread without delivery report")
		dbfx.Cleanup(t, "DELETE FROM comment WHERE issue_id=$1", issue)
		other := dbfx.User(t, "Thread author", "thread-author-"+uuid.NewString()+"@example.invalid")
		root := dbfx.Comment(t, issue, "Root", testutil.Cols{"author_id": other})
		child := dbfx.Comment(t, issue, "Mentions multica-delivery in prose", testutil.Cols{"author_id": other, "parent_id": root})
		testutil.Call(t, testHandler.DeleteComment, adminCommentRequest("DELETE", root, nil)).Want(http.StatusNoContent)
		if dbfx.Count(t, "SELECT count(*) FROM comment WHERE id = ANY($1::uuid[])", []string{root, child}) != 0 {
			t.Fatal("thread delete no longer cascades to ordinary replies")
		}
	})

	t.Run("author_edits_own_report", func(t *testing.T) {
		s := newProtectedReportScene(t)
		corrected := fmt.Sprintf(protectedQAReport, s.target.Candidate.Commit) + "\n\nCorrected wording."
		testutil.Call(t, testHandler.UpdateComment, s.authorCommentRequest(t, "PUT", s.report, map[string]any{"content": corrected})).Want(http.StatusOK)
		if content, source, _ := s.reportRow(t); content != corrected || source != s.task {
			t.Fatalf("author edit stored source=%q corrected=%v", source, content == corrected)
		}
	})

	t.Run("author_deletes_own_report", func(t *testing.T) {
		s := newProtectedReportScene(t)
		testutil.Call(t, testHandler.DeleteComment, s.authorCommentRequest(t, "DELETE", s.report, nil)).Want(http.StatusNoContent)
		if _, _, rows := s.reportRow(t); rows != 0 {
			t.Fatal("author could not delete its own report")
		}
	})
}

// The handler preflight is advisory. A report reply that lands after it (or a
// caller that skips it) must still stop the cascading delete at the SQL layer,
// under the same issue lock CreateComment takes.
func TestDeleteCommentQueryRefusesDeliveryReportSubtree(t *testing.T) {
	issue := dbfx.Issue(t, "Subtree with a nested delivery report")
	dbfx.Cleanup(t, "DELETE FROM comment WHERE issue_id=$1", issue)
	runtime := dbfx.Runtime(t, "Nested reporter runtime")
	agent := dbfx.Agent(t, "Nested reporter", runtime)
	task := dbfx.Task(t, agent, testutil.Cols{"issue_id": issue, "status": "completed", "runtime_id": runtime})
	root := dbfx.Comment(t, issue, "Root")
	middle := dbfx.Comment(t, issue, "Middle", testutil.Cols{"parent_id": root})
	report := dbfx.Comment(t, issue, "```multica-delivery\n{}\n```", testutil.Cols{"parent_id": middle, "author_type": "agent", "author_id": agent, "source_task_id": task})

	deleted, err := testHandler.Queries.DeleteComment(t.Context(), db.DeleteCommentParams{ID: parseUUID(root), WorkspaceID: parseUUID(testWorkspaceID)})
	if err != nil || deleted.Changed || !deleted.ProtectedDescendant {
		t.Fatalf("DeleteComment = (%+v, %v), want refused with protected_descendant", deleted, err)
	}
	if dbfx.Count(t, "SELECT count(*) FROM comment WHERE id = ANY($1::uuid[])", []string{root, middle, report}) != 3 {
		t.Fatal("refused delete removed part of the subtree")
	}

	// Without a protected reply the same statement still deletes and cascades.
	dbfx.Exec(t, "UPDATE comment SET content='plain note' WHERE id=$1", report)
	deleted, err = testHandler.Queries.DeleteComment(t.Context(), db.DeleteCommentParams{ID: parseUUID(root), WorkspaceID: parseUUID(testWorkspaceID)})
	if err != nil || !deleted.Changed || deleted.ProtectedDescendant {
		t.Fatalf("DeleteComment = (%+v, %v), want changed", deleted, err)
	}
	if dbfx.Count(t, "SELECT count(*) FROM comment WHERE id = ANY($1::uuid[])", []string{root, middle, report}) != 0 {
		t.Fatal("unprotected subtree did not cascade")
	}
}

// A report reply whose transaction holds the issue lock when DeleteComment
// starts must still stop the cascading delete of its parent once it commits.
// The statement snapshot predates that commit, so only the fresh snapshot of
// comment_subtree_has_delivery_report can see the reply.
func TestDeleteCommentQueryRefusesReportCommittedWhileWaiting(t *testing.T) {
	ctx := context.Background()
	// STABLE or IMMUTABLE would share the statement snapshot and reopen the race.
	if n := dbfx.Count(t, "SELECT count(*) FROM pg_proc WHERE proname = 'comment_subtree_has_delivery_report' AND provolatile = 'v'"); n != 1 {
		t.Fatalf("comment_subtree_has_delivery_report is not a single VOLATILE function (%d matches)", n)
	}
	issue := dbfx.Issue(t, "Report reply committed while the delete waits")
	dbfx.Cleanup(t, "DELETE FROM comment WHERE issue_id=$1", issue)
	runtime := dbfx.Runtime(t, "Racing reporter runtime")
	agent := dbfx.Agent(t, "Racing reporter", runtime)
	task := dbfx.Task(t, agent, testutil.Cols{"issue_id": issue, "status": "completed", "runtime_id": runtime})
	parent := dbfx.Comment(t, issue, "Dispatch")
	report := uuid.NewString()

	holder, err := testPool.Begin(ctx)
	if err != nil {
		t.Fatalf("begin report writer: %v", err)
	}
	defer holder.Rollback(ctx)
	if _, err := testHandler.Queries.WithTx(holder).CreateComment(ctx, db.CreateCommentParams{
		ID: parseUUID(report), IssueID: parseUUID(issue), WorkspaceID: parseUUID(testWorkspaceID),
		AuthorType: "agent", AuthorID: parseUUID(agent), Content: "```multica-delivery\n{}\n```",
		Type: "comment", ParentID: parseUUID(parent), SourceTaskID: parseUUID(task),
	}); err != nil {
		t.Fatalf("create report reply: %v", err)
	}

	rows := make(chan db.DeleteCommentRow, 1)
	errs := make(chan error, 1)
	go func() {
		row, deleteErr := testHandler.Queries.DeleteComment(ctx, db.DeleteCommentParams{ID: parseUUID(parent), WorkspaceID: parseUUID(testWorkspaceID)})
		rows <- row
		errs <- deleteErr
	}()
	waitForCommentMutationLock(t, "DeleteComment", errs)
	if err := holder.Commit(ctx); err != nil {
		t.Fatalf("commit report reply: %v", err)
	}
	deleteErr := <-errs
	deleted := <-rows
	if deleteErr != nil || deleted.Changed || !deleted.ProtectedDescendant {
		t.Errorf("DeleteComment = (%+v, %v), want refused with protected_descendant", deleted, deleteErr)
	}
	if n := dbfx.Count(t, "SELECT count(*) FROM comment WHERE id = ANY($1::uuid[])", []string{parent, report}); n != 2 {
		t.Errorf("%d of the dispatch and its report reply survived, want 2", n)
	}
}
