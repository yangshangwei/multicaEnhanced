package handler

import (
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func adminAgentFixture(t *testing.T) (*testutil.Fixture, func(string) *testutil.Response) {
	t.Helper()
	login := adminHandlerSetup(t)
	ws := dbfx.Workspace(t, "Hidden workspace", "hidden-"+uuid.NewString())
	if _, err := testHandler.Queries.AssignWorkspaceOrganization(t.Context(), parseUUID(ws)); err != nil {
		t.Fatal(err)
	}
	dbfx.Cleanup(t, "DELETE FROM organization_workspace WHERE workspace_id=$1", ws)
	router := chi.NewRouter()
	router.Use(middleware.Auth(testHandler.Queries, nil, nil))
	router.Get("/api/admin/agents", testHandler.AdminAgents)
	router.Get("/api/admin/agents/{id}", testHandler.AdminAgent)
	return testutil.New(testPool, ws, login.User.ID), func(suffix string) *testutil.Response {
		t.Helper()
		req := testutil.JSONRequest("GET", "/api/admin/agents"+suffix, nil)
		req.Header.Set("Authorization", "Bearer "+login.Token)
		return testutil.Call(t, router.ServeHTTP, req)
	}
}

func TestAdminAgentsScopeSearchAndRuntime(t *testing.T) {
	fx, get := adminAgentFixture(t)
	ws, viewer := fx.WorkspaceID, fx.UserID
	deployment, daemon := uuid.NewString(), uuid.NewString()
	t.Setenv("MULTICA_DEPLOYMENT_ID", deployment)
	org, err := testHandler.Queries.GetInternalOrganization(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	inst := fx.Insert(t, "managed_installation", testutil.Cols{"deployment_id": deployment, "organization_id": org.ID, "public_key": []byte(strings.Repeat("k", 32)), "key_fingerprint": strings.Repeat("a", 64)})
	binding := fx.Insert(t, "installation_daemon_binding", testutil.Cols{"installation_id": inst, "workspace_id": ws, "daemon_id": daemon, "principal_user_id": viewer, "auth_version": 1, "binding_epoch": 1})
	rt := fx.Runtime(t, "NEVER HOST", testutil.Cols{"daemon_id": daemon, "custom_name": "Hidden runtime"})
	agent := fx.Agent(t, "Hidden agent", rt, testutil.Cols{"instructions": "NEVER PROMPT", "model": "Hidden-model"})
	path := "/" + agent
	search := "?workspace_id=" + ws + "&q=hidden"
	detail := func() map[string]any {
		return get(path).Want(200).Map()["agent"].(map[string]any)
	}
	for _, p := range []string{path, "?q=" + agent} {
		resp := get(p).Want(200)
		if strings.Contains(strings.ToLower(resp.Body.String()), "hidden") || strings.Contains(resp.Body.String(), rt) || strings.Contains(resp.Body.String(), inst) || !strings.Contains(resp.Body.String(), agent) {
			t.Fatalf("nonmember projection %s", resp.Body.String())
		}
	}
	if len(get(search).Want(200).Map()["items"].([]any)) != 0 {
		t.Fatal("hidden name matched a search")
	}
	member := fx.Member(t, ws, viewer, "member")
	resp := get(search).Want(200)
	if strings.Contains(resp.Body.String(), "NEVER") {
		t.Fatal("raw host or agent configuration exposed")
	}
	row := resp.Map()["items"].([]any)[0].(map[string]any)
	if row["name"] != "Hidden agent" || row["model"] != "Hidden-model" || row["runtime_id"] != rt || row["runtime_label"] != "Hidden runtime" || row["installation_id"] != inst || row["workspace_name"] != "Hidden workspace" || row["workspace_slug"] == nil {
		t.Fatalf("missing authorized association: %v", row)
	}
	t.Setenv("MULTICA_DEPLOYMENT_ID", uuid.NewString())
	if detail()["installation_id"] != nil {
		t.Fatal("other deployment linked")
	}
	t.Setenv("MULTICA_DEPLOYMENT_ID", deployment)
	fx.Exec(t, "UPDATE installation_daemon_binding SET state='revoked' WHERE id=$1", binding)
	if detail()["installation_id"] != nil {
		t.Fatal("revoked binding linked")
	}

	owner := fx.User(t, "Owner", uuid.NewString()+"@example.invalid")
	fx.Exec(t, "UPDATE agent SET owner_id=$2, permission_mode='public_to' WHERE id=$1", agent, owner)
	if row := detail(); row["name"] != nil || row["runtime_id"] != nil || row["model"] != nil || row["workspace_name"] == nil {
		t.Fatalf("membership alone revealed agent details: %v", row)
	}
	fx.Exec(t, "UPDATE agent_runtime SET owner_id=$2 WHERE id=$1", rt, owner)
	target := fx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": agent, "target_type": "member", "target_id": viewer})
	if row := detail(); row["name"] == nil || row["runtime_id"] != nil || row["runtime_label"] != nil || row["provider"] != nil {
		t.Fatalf("agent grant changed private runtime access: %v", row)
	}
	fx.Exec(t, "DELETE FROM agent_invocation_target WHERE id=$1", target)
	if detail()["name"] != nil || len(get(search).Want(200).Map()["items"].([]any)) != 0 {
		t.Fatal("stale agent grant")
	}
	fx.Exec(t, "UPDATE member SET role='admin' WHERE id=$1", member)
	if row := detail(); row["name"] == nil || row["runtime_id"] != nil {
		t.Fatal("wrong workspace administrator visibility")
	}
	fx.Exec(t, "UPDATE agent_runtime SET visibility='public' WHERE id=$1", rt)
	if detail()["runtime_id"] != rt {
		t.Fatal("public runtime unavailable")
	}
	fx.Exec(t, "UPDATE agent SET archived_at=now() WHERE id=$1", agent)
	if row := detail(); row["archived"] != true || row["runtime_id"] != nil || row["name"] == nil {
		t.Fatalf("archive lost history or kept live runtime: %v", row)
	}
	if len(get(search).Want(200).Map()["items"].([]any)) != 0 || len(get(search + "&include_archived=true").Want(200).Map()["items"].([]any)) != 1 {
		t.Fatal("archive filter")
	}
	fx.Exec(t, "UPDATE organization_workspace SET organization_id=$2 WHERE workspace_id=$1", ws, uuid.NewString())
	get(path).Want(404)
	if len(get(search + "&include_archived=true").Want(200).Map()["items"].([]any)) != 0 {
		t.Fatal("former workspace visible")
	}
}

func TestAdminAgentsPageAndQuery(t *testing.T) {
	fx, get := adminAgentFixture(t)
	member := fx.Member(t, fx.WorkspaceID, fx.UserID, "member")
	created := time.Now().UTC().Add(-time.Hour)
	rt := fx.Runtime(t, "Worker")
	a, b := fx.Agent(t, "A", rt, testutil.Cols{"created_at": created}), fx.Agent(t, "B", rt, testutil.Cols{"created_at": created})
	system := fx.Agent(t, "Internal", rt, testutil.Cols{"kind": "system"})
	get("/" + system).Want(404)
	base := "?workspace_id=" + fx.WorkspaceID + "&limit=1"
	first := get(base).Want(200).Map()
	id := first["items"].([]any)[0].(map[string]any)["id"]
	if id != max(a, b) {
		t.Fatalf("same clock order: %v", first)
	}
	cursor := url.QueryEscape(first["next_cursor"].(string))
	fx.Agent(t, "Later", rt)
	fx.Exec(t, "DELETE FROM member WHERE id=$1", member)
	second := get(base + "&cursor=" + cursor).Want(200).Map()
	row := second["items"].([]any)[0].(map[string]any)
	if row["id"] != min(a, b) || row["name"] != nil || row["workspace_name"] != nil || second["next_cursor"] != nil || second["as_of"] != first["as_of"] {
		t.Fatalf("pagination or membership refresh: %v", second)
	}
	if row["success_rate"] != nil || row["last_failure"] != nil || row["usage"].(map[string]any)["total_tokens"] != nil || row["run_seconds"].(map[string]any)["p50"] != nil {
		t.Fatalf("invented samples: %v", row)
	}
	for _, path := range []string{
		"?organization_id=" + uuid.NewString(), "?workspace_id=bad", "?include_archived=yes", "?limit=101",
		"?q=x&q=y", "?q=" + strings.Repeat("a", 129), base + "&cursor=" + cursor + "&q=changed",
		"/invalid", "/" + a + "?limit=1", "/" + a + "?cursor=" + cursor, "/" + a + "?workspace_id=" + fx.WorkspaceID,
	} {
		get(path).Want(400)
	}
}

func TestAdminAgentsOutcomeAndUsageWindows(t *testing.T) {
	fx, get := adminAgentFixture(t)
	rt := fx.Runtime(t, "Worker")
	a := fx.Agent(t, "Example", rt)
	from := time.Now().UTC().Add(-3 * time.Hour).Truncate(time.Second)
	to := from.Add(time.Hour)
	finished := func(status string, at time.Time, start any) string {
		return fx.Task(t, a, testutil.Cols{"runtime_id": rt, "status": status, "created_at": from.Add(-time.Hour), "started_at": start, "completed_at": at, "failure_reason": "PRIVATE reason"})
	}
	completed := finished("completed", from, from.Add(-10*time.Second))
	failed := finished("failed", from.Add(time.Minute), from.Add(time.Minute))
	cancelled := finished("cancelled", from.Add(2*time.Minute), nil)
	finished("failed", to, nil)
	finished("failed", from.Add(-time.Second), nil)
	report := func(task, model string, tokens int, cost any) {
		fx.Insert(t, "task_usage", testutil.Cols{"task_id": task, "provider": "fixture", "model": model, "input_tokens": tokens, "output_tokens": tokens * 2, "cache_read_tokens": tokens * 3, "cache_write_tokens": tokens * 4, "cost_usd_ticks": cost})
	}
	report(completed, "one", 1, nil)
	report(completed, "two", 2, 0)
	report(cancelled, "three", 0, 0)
	window := "?timezone=Asia%2FShanghai&time_from=" + from.Format(time.RFC3339) + "&time_to=" + to.Format(time.RFC3339)
	response := get("/" + a + window).Want(200)
	if strings.Contains(response.Body.String(), "PRIVATE") {
		t.Fatal("raw reason in agent data")
	}
	detail := response.Map()
	row := detail["agent"].(map[string]any)
	if row["completed"] != float64(1) || row["failed"] != float64(1) || row["cancelled"] != float64(1) || row["success_rate"] != 0.5 || detail["window"].(map[string]any)["timezone"] != "Asia/Shanghai" {
		t.Fatalf("wrong outcome or window: %v", detail)
	}
	if last := row["last_failure"].(map[string]any); last["id"] != failed || last["code"] != "unknown" {
		t.Fatalf("wrong failure: %v", last)
	}
	if run := row["run_seconds"].(map[string]any); run["samples"] != float64(2) || run["p50"] != float64(5) || run["p95"] != 9.5 {
		t.Fatalf("duration sampled reports: %v", run)
	}
	usage := row["usage"].(map[string]any)
	if usage["total_tokens"] != float64(30) || usage["reported_tasks"] != float64(2) || usage["missing_tasks"] != float64(1) || usage["unpriced_tasks"] != float64(1) || usage["reported_cost_usd_ticks"] != "0" {
		t.Fatalf("report accounting: %v", usage)
	}
	report(failed, "late", 0, nil)
	updated := get(window + "&q=" + a).Want(200).Map()["items"].([]any)[0].(map[string]any)["usage"].(map[string]any)
	if updated["missing_tasks"] != float64(0) || updated["unpriced_tasks"] != float64(2) || updated["total_tokens"] != float64(30) {
		t.Fatalf("late report: %v", updated)
	}

	// A zero-token report with no price must not manufacture a zero cost.
	fx.Exec(t, "UPDATE task_usage SET cost_usd_ticks=NULL WHERE task_id=$1", cancelled)
	slice := func(minute int) map[string]any {
		at := from.Add(time.Duration(minute) * time.Minute)
		return get("/" + a + "?time_from=" + at.Format(time.RFC3339) + "&time_to=" + at.Add(time.Minute).Format(time.RFC3339)).Want(200).Map()["agent"].(map[string]any)
	}
	onlyCancelled := slice(2)
	unpriced := onlyCancelled["usage"].(map[string]any)
	if onlyCancelled["success_rate"] != nil || onlyCancelled["last_failure"] != nil || unpriced["reported_cost_usd_ticks"] != nil || unpriced["total_tokens"] != float64(0) || unpriced["unpriced_tasks"] != float64(1) {
		t.Fatalf("cancellation-only report: %v", onlyCancelled)
	}
	onlyFailure := slice(1)
	if onlyFailure["success_rate"] != float64(0) || onlyFailure["run_seconds"].(map[string]any)["p50"] != float64(0) {
		t.Fatalf("real zero sample: %v", onlyFailure)
	}
}
