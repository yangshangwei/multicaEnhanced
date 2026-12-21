package handler

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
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

func TestTaskCodeReview_MultiRoundScopesAndRoundsEndpoint(t *testing.T) {
	f := newTaskCodeReviewFixture(t)

	// Create round 2 and round 3 tasks on the same issue.
	task2ID := dbfx.Task(t, f.agentID, testutil.Cols{
		"runtime_id": f.runtimeID,
		"issue_id":   f.issueID,
		"status":     "completed",
	})
	task3ID := dbfx.Task(t, f.agentID, testutil.Cols{
		"runtime_id": f.runtimeID,
		"issue_id":   f.issueID,
		"status":     "completed",
	})
	t.Cleanup(func() {
		for _, tid := range []string{f.taskID, task2ID, task3ID} {
			_, _ = testPool.Exec(context.Background(), `DELETE FROM task_code_review_comment WHERE task_id = $1`, tid)
			_, _ = testPool.Exec(context.Background(), `DELETE FROM task_code_review_submission WHERE task_id = $1`, tid)
			_, _ = testPool.Exec(context.Background(), `DELETE FROM task_code_review_file WHERE task_id = $1`, tid)
			_, _ = testPool.Exec(context.Background(), `DELETE FROM task_code_review WHERE task_id = $1`, tid)
		}
	})

	reportFor := func(taskID string, body any) {
		t.Helper()
		req := testutil.WithURLParams(
			testutil.JSONRequest(http.MethodPut, "/api/daemon/tasks/"+taskID+"/code-review", body),
			"taskId", taskID,
		)
		req.Header.Set("Authorization", "Bearer "+f.token)
		wrapped := middleware.DaemonAuth(testHandler.Queries, nil, nil, nil)(http.HandlerFunc(testHandler.ReportTaskCodeReview))
		testutil.Call(t, wrapped.ServeHTTP, req).Want(http.StatusOK)
	}
	getSummaryScope := func(taskID, scope string) *testutil.Response {
		t.Helper()
		path := "/api/tasks/" + taskID + "/code-review"
		if scope != "" {
			path += "?scope=" + scope
		}
		req := testutil.WithURLParams(newRequest(http.MethodGet, path, nil), "taskId", taskID)
		return testutil.Call(t, testHandler.GetTaskCodeReview, req)
	}

	t1 := time.Now().UTC().Add(-10 * time.Minute)
	t2 := t1.Add(3 * time.Minute)
	t3 := t2.Add(3 * time.Minute)

	// Round 1: initial changes (tree0 -> tree1).
	reportFor(f.taskID, protocol.TaskCodeReviewReport{
		ExecutionMode:   protocol.CodeReviewExecutionModeWorktree,
		GitBranch:       "feat/p1-interdiff",
		RelativeWorkDir: "repo",
		BaseTreeOID:     "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		CurrentTreeOID:  "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
		AttributionMode: protocol.CodeReviewAttributionIsolatedWorktree,
		IsFinal:         true,
		TotalFiles:      1,
		TotalAdditions:  10,
		TotalDeletions:  0,
		SnapshotSeq:     1,
		CapturedAt:      t1.Format(time.RFC3339Nano),
		Files: []protocol.TaskCodeReviewFileReport{
			{Path: "a.go", Status: protocol.CodeReviewFileStatusAdded, Additions: 10, Patch: "@@ -0,0 +1,10 @@\n+a\n"},
		},
	})

	// Reviewer leaves an open comment and submits changes_requested on Round 1.
	commentReq := testutil.WithURLParams(
		newRequest(http.MethodPost, "/api/tasks/"+f.taskID+"/code-review/comments", map[string]any{
			"file_path":   "a.go",
			"side":        "new",
			"line_number": 3,
			"content":     "Handle nil error",
		}),
		"taskId", f.taskID,
	)
	testutil.Call(t, testHandler.CreateTaskCodeReviewComment, commentReq).Want(http.StatusCreated)

	submitReq := testutil.WithURLParams(
		newRequest(http.MethodPost, "/api/tasks/"+f.taskID+"/code-review/submit", map[string]any{
			"verdict":           "changes_requested",
			"summary":           "Please fix error handling",
			"dispatch_to_agent": false,
		}),
		"taskId", f.taskID,
	)
	testutil.Call(t, testHandler.SubmitTaskCodeReview, submitReq).Want(http.StatusCreated)

	// Verify buildTaskCodeReviewContext returns Round 1's reviewed tree & branch base.
	wsUUID, _ := uuid.Parse(testWorkspaceID)
	issueUUID, _ := uuid.Parse(f.issueID)
	task2UUID, _ := uuid.Parse(task2ID)
	reviewCtx := testHandler.buildTaskCodeReviewContext(
		context.Background(),
		pgtype.UUID{Bytes: wsUUID, Valid: true},
		pgtype.UUID{Bytes: issueUUID, Valid: true},
		pgtype.UUID{Bytes: task2UUID, Valid: true},
	)
	if reviewCtx == nil || reviewCtx.PreviousReviewedTaskID != f.taskID ||
		reviewCtx.PreviousReviewedTreeOID != "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" ||
		reviewCtx.BranchBaseTreeOID != "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" {
		t.Fatalf("unexpected buildTaskCodeReviewContext: %+v", reviewCtx)
	}

	// Round 2: legacy/adjacent snapshot without explicit interdiff flags (tree1 -> tree2).
	// Dynamic fallback must detect exact_adjacent interdiff reusing round files.
	reportFor(task2ID, protocol.TaskCodeReviewReport{
		ExecutionMode:   protocol.CodeReviewExecutionModeWorktree,
		GitBranch:       "feat/p1-interdiff",
		RelativeWorkDir: "repo",
		BaseTreeOID:     "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
		CurrentTreeOID:  "cccccccccccccccccccccccccccccccccccccccc",
		AttributionMode: protocol.CodeReviewAttributionIsolatedWorktree,
		IsFinal:         true,
		TotalFiles:      1,
		TotalAdditions:  4,
		TotalDeletions:  1,
		SnapshotSeq:     1,
		CapturedAt:      t2.Format(time.RFC3339Nano),
		Files: []protocol.TaskCodeReviewFileReport{
			{Path: "b.go", Status: protocol.CodeReviewFileStatusModified, Additions: 4, Deletions: 1, Patch: "@@ -1,1 +1,4 @@\n+b\n"},
		},
	})

	var r2Interdiff protocol.TaskCodeReviewSummaryResponse
	getSummaryScope(task2ID, "interdiff").Want(http.StatusOK).JSON(&r2Interdiff)
	if r2Interdiff.DiffScope != protocol.CodeReviewDiffScopeInterdiff ||
		!r2Interdiff.InterdiffAvailable ||
		r2Interdiff.InterdiffContinuity != protocol.CodeReviewInterdiffExactAdjacent ||
		r2Interdiff.PreviousReviewedTaskID != f.taskID ||
		len(r2Interdiff.Files) != 1 || r2Interdiff.Files[0].Path != "b.go" {
		t.Fatalf("unexpected legacy adjacent interdiff: %+v", r2Interdiff)
	}

	// Round 3: multi-round explicit interdiff (tree1 -> tree3, 2 files) + cumulative (tree0 -> tree3, 3 files).
	reportFor(task3ID, protocol.TaskCodeReviewReport{
		ExecutionMode:            protocol.CodeReviewExecutionModeWorktree,
		GitBranch:                "feat/p1-interdiff",
		RelativeWorkDir:          "repo",
		BaseTreeOID:              "cccccccccccccccccccccccccccccccccccccccc",
		CurrentTreeOID:           "dddddddddddddddddddddddddddddddddddddddd",
		AttributionMode:          protocol.CodeReviewAttributionIsolatedWorktree,
		IsFinal:                  true,
		TotalFiles:               1,
		TotalAdditions:           3,
		TotalDeletions:           0,
		SnapshotSeq:              1,
		CapturedAt:               t3.Format(time.RFC3339Nano),
		PreviousReviewedTaskID:   f.taskID,
		PreviousReviewedTreeOID:  "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
		BranchBaseTreeOID:        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		InterdiffAvailable:       true,
		InterdiffTotalFiles:      2,
		InterdiffTotalAdditions:  7,
		InterdiffTotalDeletions:  1,
		CumulativeAvailable:      true,
		CumulativeTotalFiles:     3,
		CumulativeTotalAdditions: 17,
		CumulativeTotalDeletions: 1,
		Files: []protocol.TaskCodeReviewFileReport{
			{Path: "c.go", Status: protocol.CodeReviewFileStatusAdded, Additions: 3, Patch: "@@ -0,0 +1,3 @@\n+c\n"},
		},
		InterdiffFiles: []protocol.TaskCodeReviewFileReport{
			{Path: "b.go", Status: protocol.CodeReviewFileStatusModified, Additions: 4, Deletions: 1, Patch: "@@ -1,1 +1,4 @@\n+b\n"},
			{Path: "c.go", Status: protocol.CodeReviewFileStatusAdded, Additions: 3, Patch: "@@ -0,0 +1,3 @@\n+c\n"},
		},
		CumulativeFiles: []protocol.TaskCodeReviewFileReport{
			{Path: "a.go", Status: protocol.CodeReviewFileStatusAdded, Additions: 10, Patch: "@@ -0,0 +1,10 @@\n+a\n"},
			{Path: "b.go", Status: protocol.CodeReviewFileStatusModified, Additions: 4, Deletions: 1, Patch: "@@ -1,1 +1,4 @@\n+b\n"},
			{Path: "c.go", Status: protocol.CodeReviewFileStatusAdded, Additions: 3, Patch: "@@ -0,0 +1,3 @@\n+c\n"},
		},
	})

	// Invalid scope returns 400.
	getSummaryScope(task3ID, "bogus").Want(http.StatusBadRequest)

	var r3Round, r3Interdiff, r3Cumulative protocol.TaskCodeReviewSummaryResponse
	getSummaryScope(task3ID, "round").Want(http.StatusOK).JSON(&r3Round)
	getSummaryScope(task3ID, "interdiff").Want(http.StatusOK).JSON(&r3Interdiff)
	getSummaryScope(task3ID, "cumulative").Want(http.StatusOK).JSON(&r3Cumulative)

	if r3Round.DiffScope != "round" || len(r3Round.Files) != 1 || r3Round.Files[0].Path != "c.go" || r3Round.RoundTotalFiles != 1 {
		t.Fatalf("unexpected r3 round summary: %+v", r3Round)
	}
	if r3Interdiff.DiffScope != "interdiff" || r3Interdiff.InterdiffContinuity != protocol.CodeReviewInterdiffExactMultiRound ||
		len(r3Interdiff.Files) != 2 || r3Interdiff.TotalFiles != 2 || r3Interdiff.RoundTotalFiles != 1 {
		t.Fatalf("unexpected r3 interdiff summary: %+v", r3Interdiff)
	}
	if r3Cumulative.DiffScope != "cumulative" || len(r3Cumulative.Files) != 3 || r3Cumulative.TotalFiles != 3 {
		t.Fatalf("unexpected r3 cumulative summary: %+v", r3Cumulative)
	}

	// Verify file diff fetch works for an interdiff-scoped file ID.
	interdiffFileReq := testutil.WithURLParams(
		newRequest(http.MethodGet, "/api/tasks/"+task3ID+"/code-review/files/"+r3Interdiff.Files[0].ID, nil),
		"taskId", task3ID,
		"fileId", r3Interdiff.Files[0].ID,
	)
	var fileDiff protocol.TaskCodeReviewFileDiffResponse
	testutil.Call(t, testHandler.GetTaskCodeReviewFileDiff, interdiffFileReq).Want(http.StatusOK).JSON(&fileDiff)
	if fileDiff.Path != "b.go" || fileDiff.Patch == "" {
		t.Fatalf("unexpected interdiff file diff: %+v", fileDiff)
	}

	// Verify GET /api/issues/{id}/code-review-rounds returns ordered rounds & open comments.
	roundsReq := testutil.WithURLParams(
		newRequest(http.MethodGet, "/api/issues/"+f.issueID+"/code-review-rounds", nil),
		"id", f.issueID,
	)
	var roundsResp protocol.TaskCodeReviewRoundsResponse
	testutil.Call(t, testHandler.ListIssueCodeReviewRounds, roundsReq).Want(http.StatusOK).JSON(&roundsResp)
	if len(roundsResp.Rounds) != 3 {
		t.Fatalf("expected 3 rounds, got %d: %+v", len(roundsResp.Rounds), roundsResp.Rounds)
	}
	if roundsResp.Rounds[0].RoundNumber != 1 || roundsResp.Rounds[0].TaskID != f.taskID || roundsResp.Rounds[0].OpenCommentCount != 1 {
		t.Fatalf("unexpected round 1 summary: %+v", roundsResp.Rounds[0])
	}
	if roundsResp.Rounds[1].InterdiffContinuity != protocol.CodeReviewInterdiffExactAdjacent || roundsResp.Rounds[1].PreviousReviewedTaskID != f.taskID {
		t.Fatalf("unexpected round 2 summary: %+v", roundsResp.Rounds[1])
	}
	if roundsResp.Rounds[2].InterdiffContinuity != protocol.CodeReviewInterdiffExactMultiRound || !roundsResp.Rounds[2].CumulativeAvailable {
		t.Fatalf("unexpected round 3 summary: %+v", roundsResp.Rounds[2])
	}
	if len(roundsResp.OpenComments) != 1 || roundsResp.OpenComments[0].TaskID != f.taskID {
		t.Fatalf("expected 1 open comment from round 1, got %+v", roundsResp.OpenComments)
	}
}
