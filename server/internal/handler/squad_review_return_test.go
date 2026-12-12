package handler

import (
	"testing"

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
