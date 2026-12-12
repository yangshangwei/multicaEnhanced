package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/integrations/ghsnapshot"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/featureflag"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// Real dispatch, claim, start, authenticated comments and acceptance. Git and
// GitHub are represented by daemon receipts and persisted check snapshots.
func TestFeatureDeliveryVerifiedFlow(t *testing.T) {
	for _, end := range []string{"accept", "concurrent_accept", "expired_success", "expired_old_snapshot", "secondary_link", "expired_submission", "expired_outage", "expired_revoked", "expired_new_head", "expired_failed", "expired_no_write", "stale_head", "same_sha_new_task", "scope_change", "missing_checkout", "revoked_at_completion", "old_daemon", "wrong_resource", "stale_checks", "criteria_after_review", "reviewer_removed", "unverified_report", "late_report", "same_sha_wrong_task"} {
		t.Run(end, func(t *testing.T) { runVerifiedFeatureFlow(t, end) })
	}
}

func newVerifiedDelivery(t *testing.T, repo, description string) (*secRemFlow, string) {
	t.Helper()
	project := dbfx.Project(t, "RETRY-1")
	t.Setenv(featureDeliveryGateEnv, project)
	t.Setenv("FF_FEATURE_DELIVERY_REVIEW_PROJECT", project)
	t.Setenv("MULTICA_FEATURE_DELIVERY_REQUIRED_CHECKS", "unit")
	t.Setenv("MULTICA_FEATURE_DELIVERY_GITHUB_REPOSITORY", "acme/retry")
	old := testHandler.TaskService.FeatureFlags
	testHandler.TaskService.FeatureFlags = featureflag.NewService(featureflag.NewEnvProvider("FF_"))
	t.Cleanup(func() { testHandler.TaskService.FeatureFlags = old })
	runtime := dbfx.Runtime(t, "Verification runtime", testutil.Cols{"runtime_mode": "local", "daemon_id": secRemDaemonID})
	resource := dbfx.Insert(t, "project_resource", testutil.Cols{
		"workspace_id": testWorkspaceID, "project_id": project, "resource_type": "local_directory",
		"resource_ref": fmt.Sprintf(`{"daemon_id":%q,"local_path":%q,"execution_mode":"worktree"}`, secRemDaemonID, repo),
	})
	staffed := staffSquad(t, "feature-delivery", map[string]any{"runtime_id": runtime})
	if len(staffed.ReusedAgents) != 0 {
		t.Fatal("expected a fresh roster")
	}
	f := newSecRemFlow(secRemSquad{runtime: runtime, squad: staffed.Squad.ID, leader: staffed.Squad.LeaderID, byRole: map[string]string{}})
	for _, id := range staffed.CreatedAgents {
		var role string
		dbfx.QueryRow(t, "SELECT template_key FROM agent WHERE id=$1", id).Scan(&role)
		f.byRole[role] = id
	}
	syncIssueCounter(t)
	req := newRequest("POST", "/api/issues?workspace_id="+testWorkspaceID, map[string]any{
		"title": "RETRY-1", "description": description, "project_id": project,
		"status": "todo", "assignee_type": "squad", "assignee_id": f.squad,
	})
	var issue IssueResponse
	testutil.Call(t, testHandler.CreateIssue, req).Want(http.StatusCreated).JSON(&issue)
	f.issue = issue.ID
	dbfx.Cleanup(t, "DELETE FROM issue WHERE id=$1", f.issue)
	dbfx.Cleanup(t, "DELETE FROM activity_log WHERE issue_id=$1", f.issue)
	f.cleanupIssueRows(t)
	return f, resource
}

func claimVerifiedDelivery(t *testing.T, f *secRemFlow, agent string, want *protocol.DeliveryVerificationTarget) AgentTaskResponse {
	t.Helper()
	var response struct {
		Task *AgentTaskResponse `json:"task"`
	}
	req := newDaemonTokenRequest("POST", "/api/daemon/runtimes/"+f.runtime+"/tasks/claim", nil, testWorkspaceID, secRemDaemonID)
	req.Header.Set("X-Client-Capabilities", protocol.DaemonCapabilityLocalWorktreeV1+","+protocol.DaemonCapabilityDeliveryVerificationV1)
	testutil.Call(t, testHandler.ClaimTaskByRuntime, withURLParam(req, "runtimeId", f.runtime)).Want(200).JSON(&response)
	task := response.Task
	if task == nil || task.AgentID != agent || task.AuthToken == "" || task.IsLeaderTask != (agent == f.leader) {
		t.Fatalf("missing or wrong claim for %s", f.who(agent))
	}
	actual := task.DeliveryVerificationTarget
	if (want == nil) != (actual == nil) || (want != nil && *want != *actual) {
		t.Fatalf("claim for %s got %+v, want %+v", f.who(agent), actual, want)
	}
	// Only the gated implementer must prove its own branch; the leader has no
	// binding and verifiers check out the pinned target instead.
	if implementer := f.who(agent) == "implementer"; task.DeliveryCandidateRequired != implementer {
		t.Fatalf("claim for %s has delivery_candidate_required=%v, want %v", f.who(agent), task.DeliveryCandidateRequired, implementer)
	}
	start := newDaemonTokenRequest("POST", "/api/daemon/tasks/"+task.ID+"/start", nil, testWorkspaceID, secRemDaemonID)
	testutil.Call(t, testHandler.StartTask, withURLParam(start, "taskId", task.ID)).Want(200)
	f.running[agent] = *task
	return *task
}

func runVerifiedFeatureFlow(t *testing.T, end string) {
	f, resource := newVerifiedDelivery(t, "/repo/retry", "Stop at the configured limit. Zero keeps the default of three.")
	runtime := f.runtime

	a := protocol.LocalWorktreeCandidate{BaseCommit: strings.Repeat("1", 40), Commit: strings.Repeat("a", 40), Tree: strings.Repeat("2", 40)}
	b := protocol.LocalWorktreeCandidate{BaseCommit: a.Commit, Commit: strings.Repeat("b", 40), Tree: strings.Repeat("3", 40)}
	pr := dbfx.Insert(t, "github_pull_request", testutil.Cols{
		"workspace_id": testWorkspaceID, "installation_id": 1, "repo_owner": "acme", "repo_name": "retry", "pr_number": 421,
		"title": "RETRY-1", "state": "open", "html_url": "https://github.com/acme/retry/pull/421",
		"pr_created_at": testutil.Raw("now()"), "pr_updated_at": testutil.Raw("now()"), "head_sha": a.Commit,
		"snapshot_head_sha": a.Commit, "snapshot_complete": true, "snapshot_fetched_at": testutil.Raw("now()"), "checks_rollup_state": "SUCCESS",
	})
	dbfx.InsertNoID(t, "issue_pull_request", testutil.Cols{"issue_id": f.issue, "pull_request_id": pr}, "issue_id=$1 AND pull_request_id=$2", f.issue, pr)
	dbfx.InsertNoID(t, "github_pull_request_check_run", testutil.Cols{"pr_id": pr, "head_sha": a.Commit, "ordinal": 0, "name": "unit", "status": "completed", "conclusion": "success", "details_url": "https://github.com/acme/retry/actions/runs/421"}, "pr_id=$1", pr)

	snapshot := func(commit string) {
		t.Helper()
		dbfx.Exec(t, "UPDATE github_pull_request SET head_sha=$1,snapshot_head_sha=$1,snapshot_fetched_at=now(),snapshot_complete=true WHERE id=$2", commit, pr)
		dbfx.Exec(t, "UPDATE github_pull_request_check_run SET head_sha=$1 WHERE pr_id=$2", commit, pr)
	}
	claim := func(agent string, want *protocol.DeliveryVerificationTarget) {
		t.Helper()
		claimVerifiedDelivery(t, f, agent, want)
	}
	if end == "old_daemon" || end == "wrong_resource" {
		claim(f.leader, nil)
		f.setStatus(t, "in_progress")
		id := f.agent(t, "implementer")
		f.say(t, f.leader, "", f.mention(id)+" Implement RETRY-1.")
		f.evaluate(t, "action", "implement")
		f.finish(t, f.leader)
		caps := protocol.DaemonCapabilityLocalWorktreeV1
		if end == "wrong_resource" {
			dbfx.Exec(t, "UPDATE agent_runtime SET daemon_id='other-machine' WHERE id=$1", runtime)
			caps += "," + protocol.DaemonCapabilityDeliveryVerificationV1
		}
		req := newDaemonTokenRequest("POST", "/api/daemon/runtimes/"+runtime+"/tasks/claim", nil, testWorkspaceID, secRemDaemonID)
		req.Header.Set("X-Client-Capabilities", caps)
		res := testutil.Call(t, testHandler.ClaimTaskByRuntime, withURLParam(req, "runtimeId", runtime))
		if res.Code != 422 && res.Code != 409 && res.Code != 403 {
			t.Fatalf("unsupported implementation claim returned %d", res.Code)
		}
		return
	}
	var target protocol.DeliveryVerificationTarget
	step := func(role string, version protocol.LocalWorktreeCandidate, report string) {
		t.Helper()
		agent := f.agent(t, role)
		parent := ""
		if id := f.task(t, f.leader).TriggerCommentID; id != nil {
			parent = *id
		}
		dispatch := f.say(t, f.leader, parent, f.mention(agent)+" Check RETRY-1.")
		f.evaluate(t, "action", role)
		f.finish(t, f.leader)
		body := map[string]any{"output": "Reported."}
		if role == "implementer" {
			claim(agent, nil)
			target = protocol.DeliveryVerificationTarget{SourceTaskID: f.task(t, agent).ID, ResourceID: resource, Candidate: version}
			body["branch_name"] = "agent/implementer/retry"
			body["local_worktree_resource_id"] = resource
			body["local_worktree_candidate"] = version
		} else {
			claim(agent, &target)
			if end != "missing_checkout" {
				receipt := target
				if end == "same_sha_wrong_task" {
					receipt.SourceTaskID = f.task(t, agent).ID
				}
				body["local_worktree_verified"] = receipt
			}
			report = "RETRY-1 results\n\n```multica-delivery\n" + fmt.Sprintf(report, version.Commit) + "\n```"
		}
		if end == "unverified_report" && role == "qa-engineer" {
			report = "All checks passed."
		}
		if end == "late_report" && role == "qa-engineer" {
			body["output"] = report
			report = "Still running."
		}
		f.say(t, agent, dispatch.ID, report)
		if end == "revoked_at_completion" && role == "implementer" {
			dbfx.Exec(t, "DELETE FROM squad_member WHERE squad_id=$1 AND member_id=$2", f.squad, agent)
		}
		id := f.task(t, agent).ID
		end := newDaemonTokenRequest("POST", "/api/daemon/tasks/"+id+"/complete", body, testWorkspaceID, secRemDaemonID)
		testutil.Call(t, testHandler.CompleteTask, withURLParam(end, "taskId", id)).Want(200)
		delete(f.running, agent)
		claim(f.leader, nil)
	}
	blocked := func(reason string) {
		t.Helper()
		decision := capabilityCall(t, f.task(t, f.leader).AuthToken, "PUT", "/api/issues/"+f.issue, map[string]any{"status": "in_review"}).Want(409).Map()
		if decision["code"] != "feature_delivery_"+reason {
			t.Fatalf("expected %s, got %v", reason, decision)
		}
		if ordinaryDeliveryIssue(t, f.issue).Status != "in_progress" {
			t.Fatal("rejected submission changed the parent")
		}
	}
	claim(f.leader, nil)
	f.setStatus(t, "in_progress")
	const qa = `{"commit":"%s","verdict":"pass","command":"go test -count=1 ./retry","passed":2,"failed":0,"skipped":0}`
	step("implementer", a, "A supports configurable retries.")
	if end == "revoked_at_completion" {
		blocked("candidate_missing")
		return
	}
	blocked("qa_missing")
	step("qa-engineer", a, qa)
	if end == "missing_checkout" || end == "unverified_report" || end == "late_report" || end == "same_sha_wrong_task" {
		blocked("qa_missing")
		return
	}
	const clearReview = `{"commit":"%s","verdict":"pass","must_fix":[],"resolved":[]}`
	if end == "same_sha_new_task" {
		step("code-reviewer", a, clearReview)
		first := target.SourceTaskID
		step("implementer", b, "B changes the retry policy.")
		snapshot(b.Commit)
		step("implementer", a, "Reapply the original A revision.")
		snapshot(a.Commit)
		if target.SourceTaskID == first {
			t.Fatal("reused the first execution")
		}
		blocked("qa_missing")
		step("qa-engineer", a, qa)
		blocked("review_missing")
		step("code-reviewer", a, clearReview)
		f.setStatus(t, "in_review")
		f.evaluate(t, "action", "fresh A verified")
		f.finish(t, f.leader)
		return
	}
	step("code-reviewer", a, `{"commit":"%s","verdict":"fail","must_fix":["F1"],"resolved":[]}`)
	blocked("must_fix_open")
	// A second look at the same commit cannot overturn the finding.
	step("code-reviewer", a, `{"commit":"%s","verdict":"pass","must_fix":[],"resolved":["F1"]}`)
	blocked("must_fix_open")
	if end == "scope_change" {
		dbfx.Exec(t, "UPDATE issue SET description='Zero keeps 3 and every retry is logged.' WHERE id=$1", f.issue)
	}
	step("implementer", b, "B restores the default when limit is zero.")
	snapshot(b.Commit)
	blocked("must_fix_open")
	step("qa-engineer", b, qa)
	step("code-reviewer", b, clearReview)
	blocked("must_fix_open")
	step("code-reviewer", b, `{"commit":"%s","verdict":"pass","must_fix":[],"resolved":["F1"]}`)
	dbfx.Exec(t, "UPDATE github_pull_request_check_run SET conclusion='skipped' WHERE pr_id=$1", pr)
	blocked("checks_failed")
	dbfx.Exec(t, "UPDATE github_pull_request_check_run SET conclusion='success' WHERE pr_id=$1", pr)
	expire := func() {
		dbfx.Exec(t, "UPDATE github_pull_request SET api_mergeable='MERGEABLE',snapshot_fetched_at=now()-interval '16 minutes' WHERE id=$1", pr)
	}
	if end == "stale_checks" || strings.HasPrefix(end, "expired_") {
		previous := testHandler.PRRefresh
		t.Cleanup(func() { testHandler.PRRefresh = previous })
		calls := 0
		testHandler.PRRefresh = deliveryRefreshFixture{refresh: func(ctx context.Context, id pgtype.UUID, head string, observed time.Time) error {
			calls++
			if uuidToString(id) != pr || head != b.Commit || (end != "expired_old_snapshot" && time.Since(observed) < 15*time.Minute) {
				t.Fatal("refresh requested for the wrong PR or version")
			}
			// A second connection must be able to lock the issue and PR immediately.
			var locked string
			if err := testPool.QueryRow(ctx, "SELECT i.id FROM issue i CROSS JOIN github_pull_request p WHERE i.id=$1 AND p.id=$2 FOR UPDATE OF i,p NOWAIT", f.issue, pr).Scan(&locked); err != nil {
				t.Fatalf("refresh while holding mutation locks: %v", err)
			}
			switch end {
			case "stale_checks":
				return errors.New("no GitHub App")
			case "expired_outage":
				if calls == 1 {
					return errors.New("temporary outage")
				}
			case "expired_revoked":
				dbfx.Exec(t, "DELETE FROM squad_member WHERE squad_id=$1 AND member_id=$2", f.squad, f.agent(t, "code-reviewer"))
			case "expired_new_head":
				snapshot(strings.Repeat("d", 40))
				return nil
			case "expired_failed":
				dbfx.Exec(t, "UPDATE github_pull_request_check_run SET conclusion='neutral' WHERE pr_id=$1", pr)
			case "expired_no_write":
				return nil
			}
			snapshot(head)
			return nil
		}}
		defer func() {
			want := 1
			if end == "expired_outage" {
				want = 2
			}
			if calls != want {
				t.Errorf("refresh count %d, want %d", calls, want)
			}
		}()
		if end == "expired_submission" || end == "stale_checks" {
			expire()
		}
		if end == "stale_checks" {
			out := capabilityCall(t, f.task(t, f.leader).AuthToken, "PUT", "/api/issues/"+f.issue, map[string]any{"status": "in_review"}).Want(503).Map()
			if out["code"] != "feature_delivery_checks_unavailable" || out["recovery"] == nil {
				t.Fatalf("missing recovery action: %v", out)
			}
			return
		}
	}
	f.setStatus(t, "in_review")
	f.evaluate(t, "action", "B ready for acceptance")
	f.finish(t, f.leader)
	accept := func(want int) {
		t.Helper()
		testutil.Call(t, testHandler.UpdateIssue, ordinaryDeliveryRequest("PUT", f.issue, map[string]any{"status": "done"})).Want(want)
	}
	if end == "concurrent_accept" {
		expire()
		before := ordinaryDeliveryIssue(t, f.issue)
		waiters, release := make(chan struct{}, 2), make(chan struct{})
		previous := testHandler.PRRefresh
		t.Cleanup(func() { testHandler.PRRefresh = previous })
		testHandler.PRRefresh = deliveryRefreshFixture{refresh: func(ctx context.Context, id pgtype.UUID, head string, _ time.Time) error {
			if uuidToString(id) != pr || head != b.Commit {
				return errors.New("wrong target")
			}
			waiters <- struct{}{}
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-release:
				return nil
			}
		}}
		results := make(chan int, 2)
		for range 2 {
			req := ordinaryDeliveryRequest("PUT", f.issue, map[string]any{"status": "done"})
			go func() { results <- testutil.Call(t, testHandler.UpdateIssue, req).Code }()
		}
		for range 2 {
			select {
			case <-waiters:
			case <-time.After(5 * time.Second):
				close(release)
				<-results
				<-results
				t.Fatal("both acceptance attempts must release locks before refresh")
			}
		}
		snapshot(b.Commit)
		close(release)
		first, second := <-results, <-results
		after := ordinaryDeliveryIssue(t, f.issue)
		if (first != 200 || second != 409) && (first != 409 || second != 200) || after.Status != "done" || after.Revision != before.Revision+1 {
			t.Fatalf("expected one acceptance and one stale revision, got %d and %d, revision delta %d", first, second, after.Revision-before.Revision)
		}
		return
	}
	if strings.HasPrefix(end, "expired_") && end != "expired_submission" {
		expire()
		if end == "expired_old_snapshot" {
			dbfx.Exec(t, "UPDATE github_pull_request SET snapshot_head_sha=$1,snapshot_complete=false,snapshot_fetched_at=now() WHERE id=$2", a.Commit, pr)
			accept(200)
			return
		}
		pending, err := testHandler.Queries.ListStaleUndecidedGitHubPRs(t.Context(), db.ListStaleUndecidedGitHubPRsParams{OlderThan: pgtype.Timestamptz{Time: time.Now().Add(-10 * time.Minute), Valid: true}, MaxRows: 200})
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range pending {
			if row.InstallationID == 1 && row.RepoName == "retry" && row.PrNumber == 421 {
				t.Fatal("decided PR unexpectedly covered by sweep")
			}
		}
		t.Log("QA and review passed, CI SUCCESS/MERGEABLE at 16 minutes, PR absent from TTL sweep")
		switch end {
		case "expired_revoked", "expired_new_head", "expired_failed", "expired_no_write":
			accept(409)
			if ordinaryDeliveryIssue(t, f.issue).Status != "in_review" {
				t.Fatal("refused acceptance changed status")
			}
			return
		case "expired_outage":
			accept(503)
			if ordinaryDeliveryIssue(t, f.issue).Status != "in_review" {
				t.Fatal("service outage changed status")
			}
		}
	}
	if end == "secondary_link" {
		other := dbfx.Insert(t, "github_pull_request", testutil.Cols{
			"workspace_id": testWorkspaceID, "installation_id": 1, "repo_owner": "acme", "repo_name": "retry", "pr_number": 422,
			"title": "other", "state": "open", "html_url": "https://example.invalid/other", "pr_created_at": testutil.Raw("now()"), "pr_updated_at": testutil.Raw("now()"), "head_sha": b.Commit,
		})
		dbfx.InsertNoID(t, "issue_pull_request", testutil.Cols{"issue_id": f.issue, "pull_request_id": other, "reference_only": true}, "issue_id=$1 AND pull_request_id=$2", f.issue, other)
		tx, err := testPool.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(t.Context())
		q := db.New(tx)
		locked, err := q.LockIssueForDescriptionUpdate(t.Context(), db.LockIssueForDescriptionUpdateParams{WorkspaceID: parseUUID(testWorkspaceID), ID: parseUUID(f.issue)})
		if err != nil {
			t.Fatal(err)
		}
		if _, err = service.CheckFeatureDeliveryEvidence(t.Context(), q, locked); err != nil {
			t.Fatal(err)
		}
		var id string
		err = testPool.QueryRow(t.Context(), "SELECT pull_request_id FROM issue_pull_request WHERE issue_id=$1 AND pull_request_id=$2 FOR UPDATE NOWAIT", f.issue, other).Scan(&id)
		var conflict *pgconn.PgError
		if !errors.As(err, &conflict) || conflict.Code != "55P03" {
			t.Fatalf("secondary link could become effective during admission: %v", err)
		}
		return
	}
	if end == "reviewer_removed" {
		dbfx.Exec(t, "DELETE FROM squad_member WHERE squad_id=$1 AND member_id=$2", f.squad, f.agent(t, "code-reviewer"))
		accept(409)
		return
	}
	if end == "criteria_after_review" {
		dbfx.Exec(t, `UPDATE issue SET acceptance_criteria='["another required check"]'::jsonb WHERE id=$1`, f.issue)
		accept(409)
		return
	}
	if end == "stale_head" {
		dbfx.Exec(t, "UPDATE github_pull_request SET head_sha=$1 WHERE id=$2", strings.Repeat("c", 40), pr)
		accept(409)
		if ordinaryDeliveryIssue(t, f.issue).Status != "in_review" {
			t.Fatal("stale review was accepted")
		}
		return
	}
	accept(200)
	if ordinaryDeliveryIssue(t, f.issue).Status != "done" {
		t.Fatal("approved candidate not persisted")
	}
}

type deliveryRefreshFixture struct {
	*ghsnapshot.Manager
	refresh func(context.Context, pgtype.UUID, string, time.Time) error
}

func (f deliveryRefreshFixture) RefreshForDelivery(ctx context.Context, id pgtype.UUID, head string, at time.Time) error {
	return f.refresh(ctx, id, head, at)
}
