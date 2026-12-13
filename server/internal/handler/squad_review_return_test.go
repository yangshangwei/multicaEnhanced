package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/featureflag"
)

// stageFlaggedReviewSquad staffs a built-in squad on its own runtime, turns on
// the squad review return list, and files an issue to the squad.
func stageFlaggedReviewSquad(t *testing.T, squadKey, flag string) *secRemFlow {
	t.Helper()
	t.Setenv("FF_SQUAD_REVIEW_RETURN_SQUADS", flag)
	old := testHandler.TaskService.FeatureFlags
	testHandler.TaskService.FeatureFlags = featureflag.NewService(featureflag.NewEnvProvider("FF_"))
	t.Cleanup(func() { testHandler.TaskService.FeatureFlags = old })
	runtime := dbfx.Runtime(t, squadKey+" review return runtime")
	staffed := staffSquad(t, squadKey, map[string]any{"runtime_id": runtime})
	if len(staffed.ReusedAgents) != 0 {
		t.Fatalf("setup: staffing reused %d agents", len(staffed.ReusedAgents))
	}
	f := newSecRemFlow(secRemSquad{runtime: runtime, squad: staffed.Squad.ID, name: staffed.Squad.Name, leader: staffed.Squad.LeaderID, owner: testUserID, byRole: map[string]string{}})
	for _, id := range staffed.CreatedAgents {
		var key string
		dbfx.QueryRow(t, "SELECT template_key FROM agent WHERE id=$1", id).Scan(&key)
		f.byRole[key] = id
	}
	f.file(t, testUserID, "Review return probe")
	return f
}

// runReviewReturn walks one delegation to a restricted reviewer through the
// HTTP routes and returns whether the reviewer's own result comment could
// dispatch and how many leader returns were queued after its completion.
func runReviewReturn(t *testing.T, f *secRemFlow, reviewer string) (eligible bool, queued int) {
	t.Helper()
	f.claim(t, f.leader)
	f.setStatus(t, "in_progress")
	who := f.agent(t, reviewer)
	dispatch := f.say(t, f.leader, "", f.mention(who)+" 请审查固定样例并回报结果。")
	if len(dispatch.TriggerOutcomes) != 1 || dispatch.TriggerOutcomes[0].Status != DispatchQueued {
		t.Fatalf("delegation to %s was not queued: %+v", reviewer, dispatch.TriggerOutcomes)
	}
	f.evaluate(t, "action", "review dispatched")
	f.finish(t, f.leader)
	f.claim(t, who)
	result := f.say(t, who, dispatch.ID, "固定样例审查结束，结论已记录。"+f.mention(f.leader))
	dbfx.QueryRow(t, "SELECT dispatch_eligible FROM comment WHERE id=$1", result.ID).Scan(&eligible)
	if n := dbfx.Count(t, "SELECT count(*) FROM agent_task_queue WHERE issue_id=$1 AND agent_id=$2 AND status='queued'", f.issue, f.leader); n != 0 {
		t.Fatalf("the reviewer's comment queued %d leader tasks before completion", n)
	}
	f.finish(t, who)
	queued = dbfx.Count(t, "SELECT count(*) FROM agent_task_queue WHERE issue_id=$1 AND agent_id=$2 AND is_leader_task AND squad_id=$3 AND status='queued'", f.issue, f.leader, f.squad)
	var status string
	dbfx.QueryRow(t, "SELECT status FROM issue WHERE id=$1", f.issue).Scan(&status)
	if status != "in_progress" {
		t.Fatalf("the return moved the issue to %s", status)
	}
	return eligible, queued
}

func TestFlaggedSquadRestrictedReviewersReturnToLeader(t *testing.T) {
	for _, seat := range []struct{ squad, reviewer string }{
		{"review-gate", "code-reviewer"},
		{"review-gate", "security-reviewer"},
		{"review-gate", "migration-reviewer"},
		{"docs", "code-reviewer"},
		{"release", "migration-reviewer"},
		{"maintenance", "security-reviewer"},
		{"maintenance", "migration-reviewer"},
	} {
		for _, tc := range []struct {
			flag string
			want int
		}{{seat.squad, 1}, {"", 0}} {
			t.Run(seat.squad+"/"+seat.reviewer+"/"+map[bool]string{true: "on", false: "off"}[tc.want == 1], func(t *testing.T) {
				f := stageFlaggedReviewSquad(t, seat.squad, tc.flag)
				eligible, queued := runReviewReturn(t, f, seat.reviewer)
				if eligible {
					t.Fatal("a restricted reviewer comment became dispatch eligible")
				}
				if queued != tc.want {
					t.Fatalf("leader returns after completion = %d, want %d", queued, tc.want)
				}
				if queued == 1 {
					f.claim(t, f.leader)
					if !f.task(t, f.leader).IsLeaderTask {
						t.Fatal("the return was not a leader task")
					}
					f.evaluate(t, "no_action", "return read")
					f.finish(t, f.leader)
				}
			})
		}
	}
}

// reviewReturnTask is the leader return a reviewer completion queued.
func reviewReturnTask(t *testing.T, f *secRemFlow) string {
	t.Helper()
	var id string
	dbfx.QueryRow(t, "SELECT id::text FROM agent_task_queue WHERE issue_id=$1 AND agent_id=$2 AND trigger_evidence_kind='delegated_result' AND status='queued'", f.issue, f.leader).Scan(&id)
	if id == "" {
		t.Fatal("setup: no leader return was queued")
	}
	return id
}

// refusedReturnSettled checks that a leader return the claim refused is
// settled instead of requeued, and that its platform signal can no longer
// dispatch: a later poll would otherwise rebuild the same refused claim.
func refusedReturnSettled(t *testing.T, f *secRemFlow, taskID string) {
	t.Helper()
	var status, reason string
	var generation int64
	dbfx.QueryRow(t, "SELECT status, COALESCE(failure_reason,''), claim_generation FROM agent_task_queue WHERE id=$1", taskID).Scan(&status, &reason, &generation)
	if status == "queued" || status == "dispatched" || reason != "invalid_task_identity" || generation != 1 {
		t.Fatalf("refused return: status=%s failure_reason=%q claim_generation=%d, want settled once with invalid_task_identity", status, reason, generation)
	}
	if n := dbfx.Count(t, "SELECT count(*) FROM task_token WHERE task_id=$1", taskID); n != 0 {
		t.Fatalf("refused return minted %d task tokens", n)
	}
	if n := dbfx.Count(t, "SELECT count(*) FROM comment WHERE issue_id=$1 AND author_type='system' AND type='progress_update' AND source_task_id IS NOT NULL AND dispatch_eligible", f.issue); n != 0 {
		t.Fatalf("%d return signals stayed dispatchable after the refusal", n)
	}
	if n := dbfx.Count(t, "SELECT count(*) FROM agent_task_queue WHERE issue_id=$1 AND agent_id=$2 AND status IN ('queued','dispatched')", f.issue, f.leader); n != 0 {
		t.Fatalf("the refusal left %d pending leader tasks", n)
	}
}

// Clearing FF_SQUAD_REVIEW_RETURN_SQUADS is a supported rollback. A return
// already queued is refused at claim, and that refusal settles the task on
// both daemon routes instead of requeueing it on every poll.
func TestFlaggedSquadQueuedReturnSettlesWhenFlagCleared(t *testing.T) {
	for _, route := range []string{"single", "batch"} {
		t.Run(route, func(t *testing.T) {
			f := stageFlaggedReviewSquad(t, "review-gate", "review-gate")
			if _, queued := runReviewReturn(t, f, "code-reviewer"); queued != 1 {
				t.Fatalf("setup: queued=%d", queued)
			}
			returned := reviewReturnTask(t, f)
			t.Setenv("FF_SQUAD_REVIEW_RETURN_SQUADS", "")
			// The same leader's work on another issue shares the runtime; it must
			// be claimable once the refused return is settled.
			other := newSecRemFlow(f.secRemSquad)
			other.file(t, testUserID, "Unrelated squad issue")
			var fresh string
			dbfx.QueryRow(t, "SELECT id::text FROM agent_task_queue WHERE issue_id=$1 AND agent_id=$2 AND status='queued'", other.issue, f.leader).Scan(&fresh)
			if fresh == "" {
				t.Fatal("setup: the other issue queued no leader task")
			}
			if route == "single" {
				claim := newDaemonTokenRequest("POST", "/api/daemon/runtimes/"+f.runtime+"/tasks/claim", nil, testWorkspaceID, secRemDaemonID)
				testutil.Call(t, testHandler.ClaimTaskByRuntime, withURLParam(claim, "runtimeId", f.runtime)).Want(http.StatusConflict)
				refusedReturnSettled(t, f, returned)
				var out struct {
					Task *AgentTaskResponse `json:"task"`
				}
				claim = newDaemonTokenRequest("POST", "/api/daemon/runtimes/"+f.runtime+"/tasks/claim", nil, testWorkspaceID, secRemDaemonID)
				testutil.Call(t, testHandler.ClaimTaskByRuntime, withURLParam(claim, "runtimeId", f.runtime)).Want(http.StatusOK).JSON(&out)
				if out.Task == nil || out.Task.ID != fresh {
					t.Fatalf("next poll claimed %+v, want the other issue's leader task %s", out.Task, fresh)
				}
			} else {
				var out struct {
					Tasks []AgentTaskResponse `json:"tasks"`
				}
				req := newDaemonTokenRequest(http.MethodPost, "/api/daemon/tasks/claim", map[string]any{"daemon_id": secRemDaemonID, "runtime_ids": []string{f.runtime}, "max_tasks": 5}, testWorkspaceID, secRemDaemonID)
				testutil.Call(t, testHandler.ClaimTasksByRuntime, req).Want(http.StatusOK).JSON(&out)
				for _, task := range out.Tasks {
					if task.ID == returned {
						t.Fatal("the batch handed out the refused return")
					}
				}
				refusedReturnSettled(t, f, returned)
				if len(out.Tasks) == 0 {
					req = newDaemonTokenRequest(http.MethodPost, "/api/daemon/tasks/claim", map[string]any{"daemon_id": secRemDaemonID, "runtime_ids": []string{f.runtime}, "max_tasks": 5}, testWorkspaceID, secRemDaemonID)
					testutil.Call(t, testHandler.ClaimTasksByRuntime, req).Want(http.StatusOK).JSON(&out)
				}
				if len(out.Tasks) != 1 || out.Tasks[0].ID != fresh {
					t.Fatalf("batch claimed %+v, want only the other issue's leader task %s", out.Tasks, fresh)
				}
			}
		})
	}
}

// With the flag cleared, the documented fallback is a human mentioning the
// squad. That mention must reach a leader run of its own instead of
// coalescing into the refused return.
func TestFlaggedSquadHumanMentionResumesAfterRefusedReturn(t *testing.T) {
	f := stageFlaggedReviewSquad(t, "review-gate", "review-gate")
	if _, queued := runReviewReturn(t, f, "code-reviewer"); queued != 1 {
		t.Fatalf("setup: queued=%d", queued)
	}
	returned := reviewReturnTask(t, f)
	t.Setenv("FF_SQUAD_REVIEW_RETURN_SQUADS", "")
	claim := newDaemonTokenRequest("POST", "/api/daemon/runtimes/"+f.runtime+"/tasks/claim", nil, testWorkspaceID, secRemDaemonID)
	testutil.Call(t, testHandler.ClaimTaskByRuntime, withURLParam(claim, "runtimeId", f.runtime)).Want(http.StatusConflict)
	refusedReturnSettled(t, f, returned)

	human := f.ownerSays(t, "", "[@"+f.name+"](mention://squad/"+f.squad+") 请读审查结果后继续。")
	if len(human.TriggerOutcomes) != 1 || human.TriggerOutcomes[0].Status != DispatchQueued {
		t.Fatalf("the human mention did not queue a fresh leader run: %+v", human.TriggerOutcomes)
	}
	var out struct {
		Task *AgentTaskResponse `json:"task"`
	}
	claim = newDaemonTokenRequest("POST", "/api/daemon/runtimes/"+f.runtime+"/tasks/claim", nil, testWorkspaceID, secRemDaemonID)
	testutil.Call(t, testHandler.ClaimTaskByRuntime, withURLParam(claim, "runtimeId", f.runtime)).Want(http.StatusOK).JSON(&out)
	if out.Task == nil || out.Task.AgentID != f.leader || out.Task.ID == returned || out.Task.AuthToken == "" {
		t.Fatalf("claim after the human mention = %+v, want a fresh leader task with credentials", out.Task)
	}
}

// The unflagged security-remediation return refuses at claim through the same
// recheck when its reviewer leaves the squad, and settles the same way.
func TestSecurityRemediationQueuedReturnSettlesWhenReviewerRemoved(t *testing.T) {
	f := stageFlaggedReviewSquad(t, "security-remediation", "")
	reviewer := f.agent(t, "security-reviewer")
	if _, queued := runReviewReturn(t, f, "security-reviewer"); queued != 1 {
		t.Fatalf("setup: queued=%d", queued)
	}
	returned := reviewReturnTask(t, f)
	dbfx.Exec(t, "DELETE FROM squad_member WHERE squad_id=$1 AND member_id=$2", f.squad, reviewer)
	claim := newDaemonTokenRequest("POST", "/api/daemon/runtimes/"+f.runtime+"/tasks/claim", nil, testWorkspaceID, secRemDaemonID)
	testutil.Call(t, testHandler.ClaimTaskByRuntime, withURLParam(claim, "runtimeId", f.runtime)).Want(http.StatusConflict)
	refusedReturnSettled(t, f, returned)
}

// The reviewer probe's order: the human mention lands while the refused
// return is still queued and coalesces into it. Settling the refusal must
// replay that mention to a fresh leader run rather than fail it with the
// return.
func TestFlaggedSquadCoalescedHumanMentionSurvivesRefusedReturn(t *testing.T) {
	f := stageFlaggedReviewSquad(t, "review-gate", "review-gate")
	if _, queued := runReviewReturn(t, f, "code-reviewer"); queued != 1 {
		t.Fatalf("setup: queued=%d", queued)
	}
	returned := reviewReturnTask(t, f)
	t.Setenv("FF_SQUAD_REVIEW_RETURN_SQUADS", "")
	human := f.ownerSays(t, "", "[@"+f.name+"](mention://squad/"+f.squad+") 请继续。")
	if len(human.TriggerOutcomes) != 1 || human.TriggerOutcomes[0].Status != DispatchCoalesced {
		t.Fatalf("setup: the mention did not coalesce into the queued return: %+v", human.TriggerOutcomes)
	}
	claim := newDaemonTokenRequest("POST", "/api/daemon/runtimes/"+f.runtime+"/tasks/claim", nil, testWorkspaceID, secRemDaemonID)
	testutil.Call(t, testHandler.ClaimTaskByRuntime, withURLParam(claim, "runtimeId", f.runtime)).Want(http.StatusConflict)
	refusedFor := func() (status string) {
		dbfx.QueryRow(t, "SELECT status FROM agent_task_queue WHERE id=$1", returned).Scan(&status)
		return status
	}
	if got := refusedFor(); got != "failed" {
		t.Fatalf("refused return status=%s, want failed", got)
	}
	var fresh string
	dbfx.QueryRow(t, "SELECT id::text FROM agent_task_queue WHERE issue_id=$1 AND agent_id=$2 AND status='queued' AND trigger_comment_id=$3", f.issue, f.leader, human.ID).Scan(&fresh)
	if fresh == "" {
		t.Fatal("the coalesced human mention was not replayed to a fresh leader task")
	}
	var out struct {
		Task *AgentTaskResponse `json:"task"`
	}
	claim = newDaemonTokenRequest("POST", "/api/daemon/runtimes/"+f.runtime+"/tasks/claim", nil, testWorkspaceID, secRemDaemonID)
	testutil.Call(t, testHandler.ClaimTaskByRuntime, withURLParam(claim, "runtimeId", f.runtime)).Want(http.StatusOK).JSON(&out)
	if out.Task == nil || out.Task.ID != fresh || out.Task.AuthToken == "" {
		t.Fatalf("claim after the replay = %+v, want leader task %s with credentials", out.Task, fresh)
	}
	if n := dbfx.Count(t, "SELECT count(*) FROM comment WHERE issue_id=$1 AND author_type='system' AND type='progress_update' AND source_task_id IS NOT NULL AND dispatch_eligible", f.issue); n != 0 {
		t.Fatalf("%d return signals stayed dispatchable", n)
	}
}
