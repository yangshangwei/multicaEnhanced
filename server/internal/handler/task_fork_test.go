package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func forkRequest(method, path, userID string, body any, params ...string) *http.Request {
	req := newRequest(method, path, body)
	if userID != "" && userID != testUserID {
		req.Header.Set("X-User-ID", userID)
	}
	if len(params) > 0 {
		req = testutil.WithURLParams(req, params...)
	}
	return req
}

func TestTaskFork_CreatesBranchWithLineageAndPreservesSource(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database test environment not initialized")
	}

	runtimeID := dbfx.Runtime(t, "Fork test runtime", testutil.Cols{
		"runtime_mode": "local",
		"provider":     "claude",
		"daemon_id":    "fork-daemon-" + uuid.NewString(),
	})
	agentID := dbfx.Agent(t, "Fork coder", runtimeID, testutil.Cols{
		"runtime_mode": "local",
	})
	issueID := dbfx.Issue(t, "Fork lineage issue", testutil.Cols{
		"assignee_type": "agent",
		"assignee_id":   agentID,
	})
	commitSHA := strings.Repeat("a", 40)
	resultJSON, _ := json.Marshal(map[string]any{
		"local_worktree_candidate": map[string]any{
			"base_commit": strings.Repeat("1", 40),
			"commit":      commitSHA,
			"tree":        strings.Repeat("2", 40),
		},
	})
	sourceTaskID := dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id":  runtimeID,
		"issue_id":    issueID,
		"status":      "completed",
		"branch_name": "agent/fork-coder/mul-412",
		"result":      string(resultJSON),
	})

	req := forkRequest(
		http.MethodPost,
		"/api/issues/"+issueID+"/tasks/"+sourceTaskID+"/fork",
		testUserID,
		ForkTaskRequest{
			SteeringPrompt: "Switch from sync.Map to internal/redislock.AcquireWithTTL.",
		},
		"id", issueID, "taskId", sourceTaskID,
	)

	var resp ForkTaskResponse
	testutil.Call(t, testHandler.ForkTask, req).Want(http.StatusCreated).JSON(&resp)

	if resp.Task.ID == "" || resp.Task.ID == sourceTaskID {
		t.Fatalf("expected new fork task id, got %q", resp.Task.ID)
	}
	if resp.Task.ForkedFromTaskID != sourceTaskID {
		t.Fatalf("forked_from_task_id = %q, want %q", resp.Task.ForkedFromTaskID, sourceTaskID)
	}
	if resp.Task.ForkRootTaskID != sourceTaskID {
		t.Fatalf("fork_root_task_id = %q, want %q", resp.Task.ForkRootTaskID, sourceTaskID)
	}
	if resp.Task.ForkBranchLabel != "Fork #1" {
		t.Fatalf("fork_branch_label = %q, want Fork #1", resp.Task.ForkBranchLabel)
	}
	if resp.Task.ForkBaseCommit != commitSHA {
		t.Fatalf("fork_base_commit = %q, want %q", resp.Task.ForkBaseCommit, commitSHA)
	}
	if resp.Task.ForkBaseBranch != "agent/fork-coder/mul-412" {
		t.Fatalf("fork_base_branch = %q, want agent/fork-coder/mul-412", resp.Task.ForkBaseBranch)
	}
	if resp.Task.BranchAdoptionState != "candidate" {
		t.Fatalf("branch_adoption_state = %q, want candidate", resp.Task.BranchAdoptionState)
	}
	if resp.Task.SteeringPrompt != "Switch from sync.Map to internal/redislock.AcquireWithTTL." {
		t.Fatalf("steering_prompt = %q", resp.Task.SteeringPrompt)
	}
	if resp.SourceTask == nil || resp.SourceTask.Status != "completed" || resp.SourceTask.BranchAdoptionState != "candidate" {
		t.Fatalf("source task not preserved cleanly: %+v", resp.SourceTask)
	}
}

func TestTaskFork_FailClosedOnForbiddenTargetAgent(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database test environment not initialized")
	}

	otherUserID := dbfx.User(t, "fork-member-"+uuid.NewString()+"@multica.ai", "Fork Member")
	dbfx.Insert(t, "member", testutil.Cols{
		"workspace_id": testWorkspaceID,
		"user_id":      otherUserID,
		"role":         "member",
	})

	runtimeID := dbfx.Runtime(t, "Private runtime", testutil.Cols{
		"runtime_mode": "local",
		"provider":     "claude",
		"daemon_id":    "fork-priv-" + uuid.NewString(),
	})
	publicAgentID := dbfx.Agent(t, "Public agent", runtimeID, testutil.Cols{
		"runtime_mode": "local",
		"visibility":   "workspace",
	})
	privateAgentID := dbfx.Agent(t, "Private agent", runtimeID, testutil.Cols{
		"runtime_mode": "local",
		"visibility":   "private",
		"owner_id":     testUserID,
	})
	issueID := dbfx.Issue(t, "Fail closed fork issue", testutil.Cols{
		"assignee_type": "agent",
		"assignee_id":   publicAgentID,
	})
	sourceTaskID := dbfx.Task(t, publicAgentID, testutil.Cols{
		"runtime_id": runtimeID,
		"issue_id":   issueID,
		"status":     "running",
	})

	req := forkRequest(
		http.MethodPost,
		"/api/issues/"+issueID+"/tasks/"+sourceTaskID+"/fork",
		otherUserID,
		ForkTaskRequest{
			TargetAgentID:  privateAgentID,
			SteeringPrompt: "Try private agent",
		},
		"id", issueID, "taskId", sourceTaskID,
	)

	testutil.Call(t, testHandler.ForkTask, req).Want(http.StatusForbidden)

	// Verify source task stayed running and no fork row was created.
	src, err := testHandler.Queries.GetAgentTask(context.Background(), parseUUID(sourceTaskID))
	if err != nil {
		t.Fatalf("reload source task: %v", err)
	}
	if src.Status != "running" {
		t.Fatalf("source task status = %q, want running (must not mutate on 403)", src.Status)
	}
	forks, err := testHandler.Queries.CountForkTasksByIssue(context.Background(), parseUUID(issueID))
	if err != nil {
		t.Fatalf("count forks: %v", err)
	}
	if forks != 0 {
		t.Fatalf("fork count = %d, want 0", forks)
	}
}

func TestTaskFork_SameAgentActivePoliciesAndCrossAgentParallel(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database test environment not initialized")
	}

	rtA := dbfx.Runtime(t, "Runtime A", testutil.Cols{
		"runtime_mode": "local",
		"provider":     "claude",
		"daemon_id":    "fork-rt-a-" + uuid.NewString(),
	})
	rtB := dbfx.Runtime(t, "Runtime B", testutil.Cols{
		"runtime_mode": "local",
		"provider":     "codex",
		"daemon_id":    "fork-rt-b-" + uuid.NewString(),
	})
	agentA := dbfx.Agent(t, "Agent A", rtA, testutil.Cols{"runtime_mode": "local"})
	agentB := dbfx.Agent(t, "Agent B", rtB, testutil.Cols{"runtime_mode": "local"})
	issueID := dbfx.Issue(t, "Concurrency fork issue", testutil.Cols{
		"assignee_type": "agent",
		"assignee_id":   agentA,
	})
	activeTaskID := dbfx.Task(t, agentA, testutil.Cols{
		"runtime_id":  rtA,
		"issue_id":    issueID,
		"status":      "running",
		"branch_name": "agent/agent-a/mul-500",
	})

	// 1. Cross-agent fork leaves Agent A's running task untouched (parallel A/B).
	var crossResp ForkTaskResponse
	testutil.Call(t, testHandler.ForkTask, forkRequest(
		http.MethodPost,
		"/api/issues/"+issueID+"/tasks/"+activeTaskID+"/fork",
		testUserID,
		ForkTaskRequest{
			TargetAgentID:  agentB,
			SteeringPrompt: "Parallel Codex implementation",
		},
		"id", issueID, "taskId", activeTaskID,
	)).Want(http.StatusCreated).JSON(&crossResp)

	if crossResp.CancelledTaskID != "" {
		t.Fatalf("cross-agent fork unexpectedly cancelled %q", crossResp.CancelledTaskID)
	}
	srcAfterCross, _ := testHandler.Queries.GetAgentTask(context.Background(), parseUUID(activeTaskID))
	if srcAfterCross.Status != "running" {
		t.Fatalf("Agent A task status = %q after cross-agent fork, want running", srcAfterCross.Status)
	}

	// 2. Same-agent queue_behind leaves Agent A running and enqueues behind it.
	var queueResp ForkTaskResponse
	testutil.Call(t, testHandler.ForkTask, forkRequest(
		http.MethodPost,
		"/api/issues/"+issueID+"/tasks/"+activeTaskID+"/fork",
		testUserID,
		ForkTaskRequest{
			SteeringPrompt:  "Queue behind active run",
			ActiveRunPolicy: "queue_behind",
		},
		"id", issueID, "taskId", activeTaskID,
	)).Want(http.StatusCreated).JSON(&queueResp)

	if queueResp.CancelledTaskID != "" {
		t.Fatalf("queue_behind unexpectedly cancelled %q", queueResp.CancelledTaskID)
	}
	srcAfterQueue, _ := testHandler.Queries.GetAgentTask(context.Background(), parseUUID(activeTaskID))
	if srcAfterQueue.Status != "running" {
		t.Fatalf("Agent A task status = %q after queue_behind, want running", srcAfterQueue.Status)
	}

	// 3. Same-agent cancel_and_fork cancels the active run and enqueues the fork.
	var cancelResp ForkTaskResponse
	testutil.Call(t, testHandler.ForkTask, forkRequest(
		http.MethodPost,
		"/api/issues/"+issueID+"/tasks/"+activeTaskID+"/fork",
		testUserID,
		ForkTaskRequest{
			SteeringPrompt:  "Stop drifted run and fork immediately",
			ActiveRunPolicy: "cancel_and_fork",
		},
		"id", issueID, "taskId", activeTaskID,
	)).Want(http.StatusCreated).JSON(&cancelResp)

	if cancelResp.CancelledTaskID != activeTaskID {
		t.Fatalf("cancelled_task_id = %q, want %q", cancelResp.CancelledTaskID, activeTaskID)
	}
	srcAfterCancel, _ := testHandler.Queries.GetAgentTask(context.Background(), parseUUID(activeTaskID))
	if srcAfterCancel.Status != "cancelled" {
		t.Fatalf("Agent A task status = %q after cancel_and_fork, want cancelled", srcAfterCancel.Status)
	}
}

func TestAdoptTaskBranch_AtomicArchiveAndContinuationAnchorPrecedence(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database test environment not initialized")
	}

	runtimeID := dbfx.Runtime(t, "Adopt runtime", testutil.Cols{
		"runtime_mode": "local",
		"provider":     "claude",
		"daemon_id":    "adopt-daemon-" + uuid.NewString(),
	})
	agentID := dbfx.Agent(t, "Adopt coder", runtimeID, testutil.Cols{"runtime_mode": "local"})
	issueID := dbfx.Issue(t, "Adopt branch anchor issue", testutil.Cols{
		"assignee_type": "agent",
		"assignee_id":   agentID,
	})

	// Older winner branch vs newer forked branch.
	winnerTaskID := dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id":            runtimeID,
		"issue_id":              issueID,
		"status":                "completed",
		"session_id":            "ses-adopted-winner",
		"branch_name":           "multica/fork/winner",
		"branch_adoption_state": "candidate",
		"completed_at":          testutil.Raw("now() - interval '10 minutes'"),
	})
	loserTaskID := dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id":            runtimeID,
		"issue_id":              issueID,
		"status":                "completed",
		"session_id":            "ses-newer-archived",
		"branch_name":           "multica/fork/loser",
		"forked_from_task_id":   winnerTaskID,
		"fork_root_task_id":     winnerTaskID,
		"branch_adoption_state": "candidate",
		"completed_at":          testutil.Raw("now() - interval '1 minute'"),
	})

	var adoptResp AdoptBranchResponse
	testutil.Call(t, testHandler.AdoptTaskBranch, forkRequest(
		http.MethodPost,
		"/api/issues/"+issueID+"/tasks/"+winnerTaskID+"/adopt-branch",
		testUserID,
		map[string]any{},
		"id", issueID, "taskId", winnerTaskID,
	)).Want(http.StatusOK).JSON(&adoptResp)

	if adoptResp.AdoptedTask.ID != winnerTaskID || adoptResp.AdoptedTask.BranchAdoptionState != "adopted" {
		t.Fatalf("unexpected adopted task: %+v", adoptResp.AdoptedTask)
	}
	if len(adoptResp.ArchivedTaskIDs) != 1 || adoptResp.ArchivedTaskIDs[0] != loserTaskID {
		t.Fatalf("archived_task_ids = %v, want [%s]", adoptResp.ArchivedTaskIDs, loserTaskID)
	}

	// Continuation lookup MUST resolve the older adopted session & branch, NOT the newer archived one.
	lastSession, err := testHandler.Queries.GetLastTaskSession(context.Background(), db.GetLastTaskSessionParams{
		AgentID: parseUUID(agentID),
		IssueID: parseUUID(issueID),
	})
	if err != nil {
		t.Fatalf("GetLastTaskSession: %v", err)
	}
	if lastSession.SessionID.String != "ses-adopted-winner" {
		t.Fatalf("GetLastTaskSession = %q, want ses-adopted-winner", lastSession.SessionID.String)
	}

	adoptedBranch, err := testHandler.Queries.GetAdoptedTaskBranchForIssue(context.Background(), parseUUID(issueID))
	if err != nil {
		t.Fatalf("GetAdoptedTaskBranchForIssue: %v", err)
	}
	if adoptedBranch.BranchName.String != "multica/fork/winner" {
		t.Fatalf("GetAdoptedTaskBranchForIssue = %q, want multica/fork/winner", adoptedBranch.BranchName.String)
	}

	// A newer un-adopted candidate fork must NOT hijack the adopted continuation anchor.
	dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id":            runtimeID,
		"issue_id":              issueID,
		"status":                "completed",
		"session_id":            "ses-new-candidate",
		"branch_name":           "multica/fork/new-candidate",
		"forked_from_task_id":   winnerTaskID,
		"fork_root_task_id":     winnerTaskID,
		"branch_adoption_state": "candidate",
		"completed_at":          testutil.Raw("now() + interval '1 minute'"),
	})
	lastAfterCandidate, err := testHandler.Queries.GetLastTaskSession(context.Background(), db.GetLastTaskSessionParams{
		AgentID: parseUUID(agentID),
		IssueID: parseUUID(issueID),
	})
	if err != nil {
		t.Fatalf("GetLastTaskSession after candidate: %v", err)
	}
	if lastAfterCandidate.SessionID.String != "ses-adopted-winner" {
		t.Fatalf("GetLastTaskSession after candidate = %q, want ses-adopted-winner", lastAfterCandidate.SessionID.String)
	}

	// An ordinary follow-up turn completed AFTER adoption advances the continuation session.
	dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id":   runtimeID,
		"issue_id":     issueID,
		"status":       "completed",
		"session_id":   "ses-post-adopt-followup",
		"branch_name":  "multica/fork/winner",
		"completed_at": testutil.Raw("now() + interval '2 minutes'"),
	})
	lastAfterFollowup, err := testHandler.Queries.GetLastTaskSession(context.Background(), db.GetLastTaskSessionParams{
		AgentID: parseUUID(agentID),
		IssueID: parseUUID(issueID),
	})
	if err != nil {
		t.Fatalf("GetLastTaskSession after follow-up: %v", err)
	}
	if lastAfterFollowup.SessionID.String != "ses-post-adopt-followup" {
		t.Fatalf("GetLastTaskSession after follow-up = %q, want ses-post-adopt-followup", lastAfterFollowup.SessionID.String)
	}
}
