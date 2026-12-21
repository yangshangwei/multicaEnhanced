package handler

import (
	"context"
	"net/http"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/testutil"
)

// CompleteTask answers a late /complete for an already-finalized task with the
// existing row. Only a task that actually completed may count as the issue's
// first execution; a run that was stopped or failed never executed the issue.
func TestFirstExecutionAnalyticsIgnoresTasksThatDidNotComplete(t *testing.T) {
	runtimeID := handlerTestRuntimeID(t)
	agentID := dbfx.Agent(t, "First execution guard", runtimeID)
	for _, status := range []string{"cancelled", "failed", "completed"} {
		t.Run(status, func(t *testing.T) {
			issueID := dbfx.Issue(t, "First execution after "+status)
			taskID := dbfx.Task(t, agentID, testutil.Cols{"runtime_id": runtimeID, "issue_id": issueID, "status": status})
			r := newRequest(http.MethodPost, "/api/daemon/tasks/"+taskID+"/complete", nil)
			task, err := testHandler.Queries.GetAgentTask(r.Context(), parseUUID(taskID))
			if err != nil {
				t.Fatal(err)
			}
			testHandler.emitIssueExecutedOnFirstCompletion(r, &task)
			var first pgtype.Timestamptz
			dbfx.QueryRow(t, `SELECT first_executed_at FROM issue WHERE id=$1`, issueID).Scan(&first)
			if first.Valid != (status == "completed") {
				t.Fatalf("first_executed_at set = %v for a %s task, want %v", first.Valid, status, status == "completed")
			}
		})
	}
}

// TestCompleteTask_LateCallbackOnCancelledTaskSkipsAnalyticsAndReconcile verifies
// end-to-end through the HTTP handler that a late daemon /complete for an
// already-cancelled (or failed) task returns 200 with the preserved status,
// never stamps issue.first_executed_at, and never schedules follow-up runs via
// reconcileCommentsOnCompletion.
func TestCompleteTask_LateCallbackOnCancelledTaskSkipsAnalyticsAndReconcile(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	runtimeID := handlerTestRuntimeID(t)
	agentID := dbfx.Agent(t, "Late complete guard agent", runtimeID)

	for _, status := range []string{"cancelled", "failed"} {
		t.Run(status, func(t *testing.T) {
			issueID := dbfx.Issue(t, "Late complete "+status, testutil.Cols{
				"status":        "in_progress",
				"assignee_type": "agent",
				"assignee_id":   agentID,
			})
			taskID := dbfx.Task(t, agentID, testutil.Cols{
				"runtime_id": runtimeID,
				"issue_id":   issueID,
				"status":     status,
				"created_at": testutil.Raw("now() - interval '5 minutes'"),
				"started_at": testutil.Raw("now() - interval '4 minutes'"),
			})
			// Member comment posted during the run that was never delivered.
			dbfx.Comment(t, issueID, "please check this too", testutil.Cols{
				"created_at": testutil.Raw("now() - interval '2 minutes'"),
			})

			req := newDaemonTokenRequest(http.MethodPost, "/api/daemon/tasks/"+taskID+"/complete",
				map[string]any{"output": "late daemon output"},
				testWorkspaceID, "legit-daemon")
			rctx := chi.NewRouteContext()
			rctx.URLParams.Add("taskId", taskID)
			req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))

			var resp struct {
				Status string `json:"status"`
			}
			testutil.Call(t, testHandler.CompleteTask, req).Want(http.StatusOK).JSON(&resp)
			if resp.Status != status {
				t.Fatalf("status = %q, want %q", resp.Status, status)
			}

			var first pgtype.Timestamptz
			dbfx.QueryRow(t, `SELECT first_executed_at FROM issue WHERE id=$1`, issueID).Scan(&first)
			if first.Valid {
				t.Fatalf("late /complete on %s task stamped first_executed_at", status)
			}

			followUps := dbfx.Count(t,
				`SELECT count(*) FROM agent_task_queue WHERE issue_id = $1 AND agent_id = $2 AND status = 'queued'`,
				issueID, agentID)
			if followUps != 0 {
				t.Fatalf("late /complete on %s task enqueued %d follow-up task(s), want 0", status, followUps)
			}
		})
	}
}
