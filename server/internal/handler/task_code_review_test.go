package handler

import (
	"context"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

type taskCodeReviewFixture struct {
	runtimeID string
	agentID   string
	issueID   string
	taskID    string
	daemonID  string
	token     string
}

func newTaskCodeReviewFixture(t *testing.T) *taskCodeReviewFixture {
	t.Helper()
	if testPool == nil || testHandler == nil {
		t.Skip("database test environment not initialized")
	}
	f := &taskCodeReviewFixture{
		daemonID: "code-review-daemon-" + uuid.NewString(),
		token:    "mdt_" + uuid.NewString(),
	}
	f.runtimeID = dbfx.Runtime(t, "Code review runtime", testutil.Cols{
		"runtime_mode": "local",
		"provider":     "codex",
		"daemon_id":    f.daemonID,
	})
	f.agentID = dbfx.Agent(t, "Code review agent", f.runtimeID, testutil.Cols{
		"runtime_mode":         "local",
		"max_concurrent_tasks": 2,
	})
	dbfx.Insert(t, "daemon_token", testutil.Cols{
		"token_hash":   auth.HashToken(f.token),
		"workspace_id": testWorkspaceID,
		"daemon_id":    f.daemonID,
		"user_id":      testUserID,
		"expires_at":   testutil.Raw("now() + interval '1 hour'"),
	})
	f.issueID = dbfx.Issue(t, "In-app code review fixture", testutil.Cols{
		"assignee_type": "agent",
		"assignee_id":   f.agentID,
	})
	f.taskID = dbfx.Task(t, f.agentID, testutil.Cols{
		"runtime_id": f.runtimeID,
		"issue_id":   f.issueID,
		"status":     "running",
	})
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM task_code_review_file WHERE task_id = $1`, f.taskID)
		_, _ = testPool.Exec(context.Background(), `DELETE FROM task_code_review WHERE task_id = $1`, f.taskID)
	})
	return f
}

func (f *taskCodeReviewFixture) report(t *testing.T, body any) *testutil.Response {
	t.Helper()
	req := testutil.WithURLParams(
		testutil.JSONRequest(http.MethodPut, "/api/daemon/tasks/"+f.taskID+"/code-review", body),
		"taskId", f.taskID,
	)
	req.Header.Set("Authorization", "Bearer "+f.token)
	wrapped := middleware.DaemonAuth(testHandler.Queries, nil, nil, nil)(http.HandlerFunc(testHandler.ReportTaskCodeReview))
	return testutil.Call(t, wrapped.ServeHTTP, req)
}

func (f *taskCodeReviewFixture) getSummary(t *testing.T) *testutil.Response {
	t.Helper()
	req := testutil.WithURLParams(
		newRequest(http.MethodGet, "/api/tasks/"+f.taskID+"/code-review", nil),
		"taskId", f.taskID,
	)
	return testutil.Call(t, testHandler.GetTaskCodeReview, req)
}

func (f *taskCodeReviewFixture) getFile(t *testing.T, fileID string) *testutil.Response {
	t.Helper()
	req := testutil.WithURLParams(
		newRequest(http.MethodGet, "/api/tasks/"+f.taskID+"/code-review/files/"+fileID, nil),
		"taskId", f.taskID,
		"fileId", fileID,
	)
	return testutil.Call(t, testHandler.GetTaskCodeReviewFileDiff, req)
}

func TestTaskCodeReview_LiveUpdateFinalFreezeAndFileFetch(t *testing.T) {
	f := newTaskCodeReviewFixture(t)

	// 1. Before any snapshot, user receives structured available=false instead of 404.
	var initial protocol.TaskCodeReviewSummaryResponse
	f.getSummary(t).Want(http.StatusOK).JSON(&initial)
	if initial.Available {
		t.Fatalf("expected available=false before first snapshot")
	}

	// 2. Live report seq=2 succeeds.
	f.report(t, protocol.TaskCodeReviewReport{
		ExecutionMode:          protocol.CodeReviewExecutionModeInPlace,
		GitBranch:              "main",
		RelativeWorkDir:        "repo",
		BaseTreeOID:            "1111111111111111111111111111111111111111",
		CurrentTreeOID:         "2222222222222222222222222222222222222222",
		AttributionMode:        protocol.CodeReviewAttributionInPlaceWindowNetDiff,
		ConcurrentEditDetected: false,
		IsFinal:                false,
		TotalFiles:             1,
		TotalAdditions:         2,
		TotalDeletions:         0,
		SnapshotSeq:            2,
		Files: []protocol.TaskCodeReviewFileReport{
			{
				Path:      "src/app.ts",
				Status:    protocol.CodeReviewFileStatusModified,
				Additions: 2,
				Deletions: 0,
				Patch:     "@@ -1,1 +1,3 @@\n line1\n+line2\n+line3\n",
			},
		},
	}).Want(http.StatusOK)

	// 3. Stale out-of-order live report seq=1 is ignored.
	var staleResp map[string]any
	f.report(t, protocol.TaskCodeReviewReport{
		ExecutionMode:   protocol.CodeReviewExecutionModeInPlace,
		AttributionMode: protocol.CodeReviewAttributionInPlaceWindowNetDiff,
		IsFinal:         false,
		SnapshotSeq:     1,
		TotalFiles:      0,
		Files:           []protocol.TaskCodeReviewFileReport{},
	}).Want(http.StatusOK).JSON(&staleResp)
	if staleResp["status"] != "stale_ignored" {
		t.Fatalf("expected stale_ignored, got %v", staleResp["status"])
	}

	// Verify live summary still holds seq=2 file and lazy file diff works.
	var liveSummary protocol.TaskCodeReviewSummaryResponse
	f.getSummary(t).Want(http.StatusOK).JSON(&liveSummary)
	if !liveSummary.Available || liveSummary.IsFinal || len(liveSummary.Files) != 1 {
		t.Fatalf("unexpected live summary: %+v", liveSummary)
	}
	var fileDiff protocol.TaskCodeReviewFileDiffResponse
	f.getFile(t, liveSummary.Files[0].ID).Want(http.StatusOK).JSON(&fileDiff)
	if fileDiff.Path != "src/app.ts" || fileDiff.Patch == "" {
		t.Fatalf("unexpected file diff: %+v", fileDiff)
	}

	// 4. Final report freezes the snapshot.
	f.report(t, protocol.TaskCodeReviewReport{
		ExecutionMode:          protocol.CodeReviewExecutionModeInPlace,
		GitBranch:              "main",
		RelativeWorkDir:        "repo",
		BaseTreeOID:            "1111111111111111111111111111111111111111",
		CurrentTreeOID:         "3333333333333333333333333333333333333333",
		AttributionMode:        protocol.CodeReviewAttributionInPlaceWindowNetDiff,
		ConcurrentEditDetected: true,
		IsFinal:                true,
		TotalFiles:             1,
		TotalAdditions:         5,
		TotalDeletions:         1,
		SnapshotSeq:            3,
		Files: []protocol.TaskCodeReviewFileReport{
			{
				Path:      "src/final.ts",
				Status:    protocol.CodeReviewFileStatusAdded,
				Additions: 5,
				Deletions: 1,
				Patch:     "@@ -0,0 +1,5 @@\n+final\n",
			},
		},
	}).Want(http.StatusOK)

	// 5. Subsequent write attempts cannot overwrite frozen history.
	var frozenResp map[string]any
	f.report(t, protocol.TaskCodeReviewReport{
		ExecutionMode:   protocol.CodeReviewExecutionModeInPlace,
		AttributionMode: protocol.CodeReviewAttributionInPlaceWindowNetDiff,
		IsFinal:         true,
		SnapshotSeq:     99,
		TotalFiles:      0,
		Files:           []protocol.TaskCodeReviewFileReport{},
	}).Want(http.StatusOK).JSON(&frozenResp)
	if frozenResp["status"] != "frozen" {
		t.Fatalf("expected frozen status, got %v", frozenResp["status"])
	}

	var finalSummary protocol.TaskCodeReviewSummaryResponse
	f.getSummary(t).Want(http.StatusOK).JSON(&finalSummary)
	if !finalSummary.IsFinal || len(finalSummary.Files) != 1 || finalSummary.Files[0].Path != "src/final.ts" {
		t.Fatalf("frozen review was mutated: %+v", finalSummary)
	}
	if !finalSummary.ConcurrentEditDetected {
		t.Fatalf("expected concurrent_edit_detected=true to persist")
	}
}
