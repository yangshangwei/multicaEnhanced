package handler

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func TestTaskCheckpoint_ReportListAndStepLevelForkContextSlicing(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database test environment not initialized")
	}

	daemonID := "cp-daemon-" + uuid.NewString()
	daemonToken := "mdt_" + uuid.NewString()
	runtimeID := dbfx.Runtime(t, "Checkpoint runtime", testutil.Cols{
		"runtime_mode": "local",
		"provider":     "claude",
		"daemon_id":    daemonID,
	})
	agentID := dbfx.Agent(t, "Checkpoint coder", runtimeID, testutil.Cols{"runtime_mode": "local"})
	dbfx.Insert(t, "daemon_token", testutil.Cols{
		"token_hash":   auth.HashToken(daemonToken),
		"workspace_id": testWorkspaceID,
		"daemon_id":    daemonID,
		"user_id":      testUserID,
		"expires_at":   testutil.Raw("now() + interval '1 hour'"),
	})
	issueID := dbfx.Issue(t, "Step checkpoint fork issue", testutil.Cols{
		"assignee_type": "agent",
		"assignee_id":   agentID,
	})
	taskID := dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id":  runtimeID,
		"issue_id":    issueID,
		"status":      "failed",
		"branch_name": "agent/coder/drifted-branch",
	})
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM task_checkpoint WHERE task_id = $1`, taskID)
		_, _ = testPool.Exec(context.Background(), `DELETE FROM task_message WHERE task_id = $1`, taskID)
	})

	// Seed task_message timeline: seq #5 (good explore) and seq #20 (drifted error).
	dbfx.Insert(t, "task_message", testutil.Cols{
		"task_id": taskID,
		"seq":     5,
		"type":    "text",
		"content": "Located internal/redislock.AcquireWithTTL successfully.",
	})
	dbfx.Insert(t, "task_message", testutil.Cols{
		"task_id": taskID,
		"seq":     20,
		"type":    "error",
		"content": "DRIFTED_POST_CHECKPOINT_ERROR: sync.Map race failed",
	})

	// 1. Daemon reports checkpoint at seq #5 with hidden Git snapshot SHA (idempotent upsert).
	cpSHA := strings.Repeat("c", 40)
	treeOID := strings.Repeat("d", 40)
	reportCP := func(label string) protocol.TaskCheckpointResponse {
		req := testutil.WithURLParams(
			testutil.JSONRequest(http.MethodPost, "/api/daemon/tasks/"+taskID+"/checkpoints", protocol.TaskCheckpointReport{
				Seq:               5,
				StageKind:         protocol.CheckpointStageExplore,
				Label:             label,
				GitSnapshotSHA:    cpSHA,
				GitRef:            "refs/multica/checkpoints/" + taskID + "/5",
				TreeOID:           treeOID,
				ChangedFilesCount: 2,
				Status:            protocol.CheckpointStatusAvailable,
			}),
			"taskId", taskID,
		)
		req.Header.Set("Authorization", "Bearer "+daemonToken)
		wrapped := middleware.DaemonAuth(testHandler.Queries, nil, nil, nil)(http.HandlerFunc(testHandler.ReportTaskCheckpoint))
		var out protocol.TaskCheckpointResponse
		testutil.Call(t, wrapped.ServeHTTP, req).Want(http.StatusOK).JSON(&out)
		return out
	}

	cp1 := reportCP("Explore initial")
	cp1Updated := reportCP("Explore complete")
	if cp1.ID != cp1Updated.ID {
		t.Fatalf("expected idempotent upsert on (task_id, seq), got ids %q vs %q", cp1.ID, cp1Updated.ID)
	}

	// 2. Member lists checkpoints for task.
	var list []protocol.TaskCheckpointResponse
	listReq := forkRequest(http.MethodGet, "/api/tasks/"+taskID+"/checkpoints", testUserID, nil, "taskId", taskID)
	testutil.Call(t, testHandler.ListTaskCheckpoints, listReq).Want(http.StatusOK).JSON(&list)
	if len(list) != 1 || list[0].ID != cp1.ID || list[0].Label != "Explore complete" {
		t.Fatalf("unexpected checkpoint list: %+v", list)
	}

	// 3. Fork from checkpoint_id: binds forked_from_checkpoint_id & fork_base_commit = cpSHA.
	var forkResp ForkTaskResponse
	testutil.Call(t, testHandler.ForkTask, forkRequest(
		http.MethodPost,
		"/api/issues/"+issueID+"/tasks/"+taskID+"/fork",
		testUserID,
		ForkTaskRequest{
			CheckpointID:   cp1.ID,
			SteeringPrompt: "Use internal/redislock instead of sync.Map",
		},
		"id", issueID, "taskId", taskID,
	)).Want(http.StatusCreated).JSON(&forkResp)

	if forkResp.Task.ForkedFromCheckpointID != cp1.ID {
		t.Fatalf("forked_from_checkpoint_id = %q, want %q", forkResp.Task.ForkedFromCheckpointID, cp1.ID)
	}
	if forkResp.Task.ForkBaseCommit != cpSHA {
		t.Fatalf("fork_base_commit = %q, want %q", forkResp.Task.ForkBaseCommit, cpSHA)
	}
	if forkResp.Task.ForkBaseBranch != "" {
		t.Fatalf("fork_base_branch = %q, want empty (must not fall back to drifted branch)", forkResp.Task.ForkBaseBranch)
	}

	// Reject available checkpoint with missing git_snapshot_sha.
	badReq := testutil.WithURLParams(
		testutil.JSONRequest(http.MethodPost, "/api/daemon/tasks/"+taskID+"/checkpoints", protocol.TaskCheckpointReport{
			Seq:       9,
			StageKind: protocol.CheckpointStageImplement,
			Status:    protocol.CheckpointStatusAvailable,
		}),
		"taskId", taskID,
	)
	badReq.Header.Set("Authorization", "Bearer "+daemonToken)
	wrappedDaemon := middleware.DaemonAuth(testHandler.Queries, nil, nil, nil)(http.HandlerFunc(testHandler.ReportTaskCheckpoint))
	testutil.Call(t, wrappedDaemon.ServeHTTP, badReq).Want(http.StatusBadRequest)

	// 4. Verify BuildForkContextSummary with maxSeq = cp.Seq excludes seq #20 post-drift error!
	summary := testHandler.TaskService.BuildForkContextSummary(
		context.Background(),
		parseUUID(taskID),
		pgtype.Int4{Int32: int32(cp1.Seq), Valid: true},
	)
	if !strings.Contains(summary, "Located internal/redislock.AcquireWithTTL") {
		t.Fatalf("expected seq #5 message in sliced summary, got %q", summary)
	}
	if strings.Contains(summary, "DRIFTED_POST_CHECKPOINT_ERROR") {
		t.Fatalf("post-checkpoint seq #20 leaked into sliced summary: %q", summary)
	}

	// 5. Cross-task checkpoint ID must fail with 404.
	otherTaskID := dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id": runtimeID,
		"issue_id":   issueID,
		"status":     "completed",
	})
	testutil.Call(t, testHandler.ForkTask, forkRequest(
		http.MethodPost,
		"/api/issues/"+issueID+"/tasks/"+otherTaskID+"/fork",
		testUserID,
		ForkTaskRequest{
			CheckpointID:   cp1.ID,
			SteeringPrompt: "Should reject mismatched checkpoint",
		},
		"id", issueID, "taskId", otherTaskID,
	)).Want(http.StatusNotFound)
}

func TestListTaskCheckpointsBatch(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database test environment not initialized")
	}

	runtimeID := dbfx.Runtime(t, "Batch CP runtime", testutil.Cols{
		"runtime_mode": "local",
		"provider":     "claude",
	})
	agentID := dbfx.Agent(t, "Batch CP coder", runtimeID, testutil.Cols{"runtime_mode": "local"})
	issueID := dbfx.Issue(t, "Batch CP issue", testutil.Cols{
		"assignee_type": "agent",
		"assignee_id":   agentID,
	})
	taskA := dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id": runtimeID,
		"issue_id":   issueID,
		"status":     "completed",
	})
	taskB := dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id": runtimeID,
		"issue_id":   issueID,
		"status":     "failed",
	})
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM task_checkpoint WHERE task_id = ANY($1::uuid[])`, []string{taskA, taskB})
	})

	dbfx.Insert(t, "task_checkpoint", testutil.Cols{
		"workspace_id":        testWorkspaceID,
		"task_id":             taskA,
		"seq":                 3,
		"stage_kind":          "explore",
		"label":               "Explore A",
		"git_snapshot_sha":    strings.Repeat("a", 40),
		"changed_files_count": 0,
		"status":              "available",
	})
	dbfx.Insert(t, "task_checkpoint", testutil.Cols{
		"workspace_id":        testWorkspaceID,
		"task_id":             taskB,
		"seq":                 9,
		"stage_kind":          "implement",
		"label":               "Impl B",
		"git_snapshot_sha":    strings.Repeat("b", 40),
		"changed_files_count": 2,
		"status":              "available",
	})

	var batch map[string][]protocol.TaskCheckpointResponse
	req := forkRequest(
		http.MethodGet,
		"/api/task-checkpoints?task_ids="+taskA+","+taskB,
		testUserID,
		nil,
	)
	testutil.Call(t, testHandler.ListTaskCheckpointsBatch, req).Want(http.StatusOK).JSON(&batch)

	if len(batch[taskA]) != 1 || batch[taskA][0].Label != "Explore A" {
		t.Fatalf("unexpected batch checkpoints for taskA: %+v", batch[taskA])
	}
	if len(batch[taskB]) != 1 || batch[taskB][0].Label != "Impl B" {
		t.Fatalf("unexpected batch checkpoints for taskB: %+v", batch[taskB])
	}

	// Empty task_ids returns an empty JSON object without hitting an error.
	var emptyBatch map[string][]protocol.TaskCheckpointResponse
	emptyReq := forkRequest(http.MethodGet, "/api/task-checkpoints", testUserID, nil)
	testutil.Call(t, testHandler.ListTaskCheckpointsBatch, emptyReq).Want(http.StatusOK).JSON(&emptyBatch)
	if len(emptyBatch) != 0 {
		t.Fatalf("expected empty map for empty task_ids, got %+v", emptyBatch)
	}
}
