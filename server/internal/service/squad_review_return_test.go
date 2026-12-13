package service

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/util"
	"github.com/multica-ai/multica/server/pkg/featureflag"
)

const squadReviewReturnEnv = "FF_SQUAD_REVIEW_RETURN_SQUADS"

// seedSquadReviewReturn turns the security-return fixture into a flagged
// built-in squad: its squad and leader template keys, a restricted reviewer
// seat, and the env flag naming the enabled squads.
func seedSquadReviewReturn(t *testing.T, squadKey, reviewer string, version int32, flag string) (*securityReturnFixture, *TaskService) {
	t.Helper()
	f, svc := seedSecurityReturnFixture(t)
	template, ok := SquadTemplateByKey(squadKey)
	if !ok {
		t.Fatalf("unknown squad template %q", squadKey)
	}
	f.fx.Exec(t, `UPDATE squad SET template_key=$1,template_version=$2 WHERE id=$3`, squadKey, template.Version, f.squad)
	f.fx.Exec(t, `UPDATE agent SET template_key=$1,template_version=1 WHERE id=$2`, template.LeaderTemplateKey, f.coordinator)
	f.fx.Exec(t, `UPDATE agent SET template_key=$1,template_version=$2 WHERE id=$3`, reviewer, version, f.worker)
	t.Setenv(squadReviewReturnEnv, flag)
	svc.FeatureFlags = featureflag.NewService(featureflag.NewEnvProvider("FF_"))
	return f, svc
}

func (f *securityReturnFixture) leaderReturns(t *testing.T) int {
	t.Helper()
	return f.fx.Count(t, `SELECT count(*) FROM agent_task_queue WHERE issue_id=$1 AND agent_id=$2 AND id<>$3`, f.issueID, f.coordinator, f.sourceTask)
}

func (f *securityReturnFixture) returnSignals(t *testing.T) int {
	t.Helper()
	return f.fx.Count(t, `SELECT count(*) FROM comment WHERE author_type='system' AND type='progress_update' AND source_task_id=$1`, f.workerTask)
}

// squadReviewReturnCases lists every flagged squad and each restricted
// reviewer seat its built-in roster provisions.
var squadReviewReturnCases = []struct {
	squad, reviewer string
	version         int32
}{
	{"review-gate", "code-reviewer", 2},
	{"review-gate", "security-reviewer", 2},
	{"review-gate", "migration-reviewer", 3},
	{"docs", "code-reviewer", 2},
	{"release", "migration-reviewer", 3},
	{"maintenance", "security-reviewer", 2},
	{"maintenance", "migration-reviewer", 3},
}

func TestSquadReviewReturnToLeader(t *testing.T) {
	for _, tc := range squadReviewReturnCases {
		t.Run(tc.squad+"/"+tc.reviewer, func(t *testing.T) {
			f, svc := seedSquadReviewReturn(t, tc.squad, tc.reviewer, tc.version, "incident, "+tc.squad+" ,")
			result := f.result(t, "comment")
			f.complete(t, svc)
			f.complete(t, svc)
			if _, err := svc.RecoverPendingDelegatedFailures(context.Background(), 50); err != nil {
				t.Fatal(err)
			}
			if n := f.returnSignals(t); n != 1 {
				t.Fatalf("return signals=%d, want 1", n)
			}
			if n := f.leaderReturns(t); n != 1 {
				t.Fatalf("leader returns=%d, want 1", n)
			}
			var agent, squad, status string
			f.fx.QueryRow(t, `SELECT agent_id::text,squad_id::text,status FROM agent_task_queue WHERE trigger_evidence_kind='delegated_result' AND trigger_evidence_ref_id=$1`, f.workerTask).Scan(&agent, &squad, &status)
			if agent != f.coordinator || squad != f.squad || status != "queued" {
				t.Fatalf("wrong return identity %s/%s/%s", agent, squad, status)
			}
			var eligible bool
			f.fx.QueryRow(t, `SELECT dispatch_eligible FROM comment WHERE id=$1`, result).Scan(&eligible)
			if eligible {
				t.Fatal("reviewer result became dispatch eligible")
			}
			f.fx.QueryRow(t, `SELECT status FROM issue WHERE id=$1`, f.issueID).Scan(&status)
			if status != "in_progress" {
				t.Fatalf("return accepted issue: %s", status)
			}
		})
	}
}

func TestSquadReviewReturnFlagOff(t *testing.T) {
	for _, tc := range squadReviewReturnCases {
		other := "review-gate"
		if tc.squad == other {
			other = "incident"
		}
		for name, flag := range map[string]string{"unset": "", "boolean": "true", "other squad": other, "case": strings.ToUpper(tc.squad), "percent": "100%"} {
			t.Run(tc.squad+"/"+tc.reviewer+"/"+name, func(t *testing.T) {
				f, svc := seedSquadReviewReturn(t, tc.squad, tc.reviewer, tc.version, flag)
				f.result(t, "comment")
				f.complete(t, svc)
				if n := f.returnSignals(t) + f.leaderReturns(t); n != 0 {
					t.Fatalf("flag %q returned %d rows", flag, n)
				}
			})
		}
	}
}

// A restricted reviewer from outside the built-in roster must not borrow a
// flagged squad's return just because a workspace admin seated it there.
func TestSquadReviewReturnRequiresBuiltinSeat(t *testing.T) {
	f, svc := seedSquadReviewReturn(t, "docs", "security-reviewer", 2, "docs")
	f.result(t, "comment")
	f.complete(t, svc)
	if n := f.returnSignals(t) + f.leaderReturns(t); n != 0 {
		t.Fatalf("off-roster reviewer returned %d rows", n)
	}
}

func TestSquadReviewReturnFinalFailure(t *testing.T) {
	f, svc := seedSquadReviewReturn(t, "review-gate", "security-reviewer", 2, "review-gate")
	if _, err := svc.FailTask(context.Background(), f.workerTask, "review failed", "", "", "", "agent_error.process_failure", false, "", ""); err != nil {
		t.Fatal(err)
	}
	if n := f.fx.Count(t, `SELECT count(*) FROM agent_task_queue WHERE trigger_evidence_kind='delegated_failure' AND trigger_evidence_ref_id=$1`, util.UUIDToString(f.workerTask)); n != 1 {
		t.Fatalf("failure returns=%d, want 1", n)
	}
}

func TestSquadReviewReturnRejectsStaleOrUnrelatedAuthority(t *testing.T) {
	for _, tc := range []struct {
		name, reviewer, sql string
		args                func(*securityReturnFixture) []any
	}{
		{"rotated leader", "code-reviewer", `UPDATE squad SET leader_id=$1 WHERE id=$2`, func(f *securityReturnFixture) []any { return []any{f.worker, f.squad} }},
		{"archived leader", "code-reviewer", `UPDATE agent SET archived_at=now() WHERE id=$1`, func(f *securityReturnFixture) []any { return []any{f.coordinator} }},
		{"wrong leader template", "code-reviewer", `UPDATE agent SET template_key='docs-lead' WHERE id=$1`, func(f *securityReturnFixture) []any { return []any{f.coordinator} }},
		{"removed reviewer", "code-reviewer", `DELETE FROM squad_member WHERE squad_id=$1`, func(f *securityReturnFixture) []any { return []any{f.squad} }},
		{"reassigned issue", "code-reviewer", `UPDATE issue SET assignee_type='agent',assignee_id=$1 WHERE id=$2`, func(f *securityReturnFixture) []any { return []any{f.worker, f.issueID} }},
		{"runtime changed", "code-reviewer", `UPDATE agent SET runtime_id=NULL WHERE id=$1`, func(f *securityReturnFixture) []any { return []any{f.worker} }},
		{"archived squad", "code-reviewer", `UPDATE squad SET archived_at=now() WHERE id=$1`, func(f *securityReturnFixture) []any { return []any{f.squad} }},
		{"unrestricted qa", "qa-engineer", `SELECT $1::uuid`, func(f *securityReturnFixture) []any { return []any{f.squad} }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f, svc := seedSquadReviewReturn(t, "review-gate", tc.reviewer, 2, "review-gate")
			f.result(t, "comment")
			f.fx.Exec(t, tc.sql, tc.args(f)...)
			f.complete(t, svc)
			if n := f.leaderReturns(t); n != 0 {
				t.Fatalf("unauthorized return created %d tasks", n)
			}
		})
	}
}

func TestSquadReviewReturnWithdrawnWhenFlagCleared(t *testing.T) {
	f, svc := seedSquadReviewReturn(t, "review-gate", "code-reviewer", 2, "review-gate")
	f.result(t, "comment")
	f.complete(t, svc)
	var signal string
	f.fx.QueryRow(t, `SELECT id::text FROM comment WHERE author_type='system' AND type='progress_update' AND source_task_id=$1`, f.workerTask).Scan(&signal)
	// The queued return was cancelled before it ran, so the outbox owns the
	// signal again and the next sweep re-evaluates its authority.
	f.fx.Exec(t, `UPDATE agent_task_queue SET status='cancelled',completed_at=now() WHERE trigger_evidence_kind='delegated_result' AND trigger_evidence_ref_id=$1`, f.workerTask)
	t.Setenv(squadReviewReturnEnv, "")
	if _, err := svc.RecoverPendingDelegatedFailures(context.Background(), 50); err != nil {
		t.Fatal(err)
	}
	var eligible bool
	f.fx.QueryRow(t, `SELECT dispatch_eligible FROM comment WHERE id=$1`, signal).Scan(&eligible)
	if eligible {
		t.Fatal("cleared flag left the return signal dispatchable")
	}
	if n := f.fx.Count(t, `SELECT count(*) FROM agent_task_queue WHERE issue_id=$1 AND agent_id=$2 AND status='queued'`, f.issueID, f.coordinator); n != 0 {
		t.Fatalf("cleared flag still queued %d leader tasks", n)
	}
}

func TestSquadReviewReturnClaimRechecksFlag(t *testing.T) {
	f, svc := seedSquadReviewReturn(t, "review-gate", "migration-reviewer", 3, "review-gate")
	f.result(t, "comment")
	f.complete(t, svc)
	var returned string
	f.fx.QueryRow(t, `SELECT id::text FROM agent_task_queue WHERE trigger_evidence_kind='delegated_result' AND trigger_evidence_ref_id=$1`, f.workerTask).Scan(&returned)
	if returned == "" {
		t.Fatal("no leader return was queued")
	}
	f.fx.Exec(t, `UPDATE agent_task_queue SET status='dispatched',dispatched_at=now() WHERE id=$1`, returned)
	t.Setenv(squadReviewReturnEnv, "")
	// The typed refusal is what lets claim routes settle the task instead of
	// requeueing it; a transient error would keep the requeue.
	if err := finalizeReturnTestTask(t, svc, f, returned); !errors.Is(err, ErrReviewReturnRefused) || !errors.Is(err, auth.ErrTaskCapability) {
		t.Fatalf("claim after the squad flag was cleared: err=%v, want ErrReviewReturnRefused", err)
	}
	if n := f.fx.Count(t, `SELECT count(*) FROM task_token WHERE task_id=$1`, returned); n != 0 {
		t.Fatalf("claim minted %d tokens", n)
	}
}

// A feature-delivery binding belongs to the feature-delivery workflow. A bound
// worker seated in an enabled flagged squad must not borrow that squad's
// return: the binding scope was never validated for it.
func TestSquadReviewReturnRefusesFeatureDeliveryBinding(t *testing.T) {
	f, svc := seedSquadReviewReturn(t, "review-gate", "code-reviewer", 2, "review-gate")
	f.fx.Exec(t, `UPDATE agent_task_queue SET context=jsonb_build_object('feature_delivery', jsonb_build_object('role','code-reviewer','scope','project','resource_id','r1')) WHERE id=$1`, f.workerTask)
	f.result(t, "comment")
	f.complete(t, svc)
	if _, err := svc.RecoverPendingDelegatedFailures(context.Background(), 50); err != nil {
		t.Fatal(err)
	}
	if n := f.returnSignals(t) + f.leaderReturns(t); n != 0 {
		t.Fatalf("a feature-delivery bound worker returned %d rows through a flagged squad", n)
	}
}
