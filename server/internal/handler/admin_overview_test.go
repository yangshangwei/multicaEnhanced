package handler

import (
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestAdminOverviewFailureRanksAndDrilldown(t *testing.T) {
	login := adminHandlerSetup(t)
	deployment := uuid.NewString()
	t.Setenv("MULTICA_DEPLOYMENT_ID", deployment)
	ws := dbfx.Workspace(t, "Impact workspace", "impact-"+uuid.NewString())
	org, err := testHandler.Queries.AssignWorkspaceOrganization(t.Context(), parseUUID(ws))
	if err != nil {
		t.Fatal(err)
	}
	dbfx.Cleanup(t, "DELETE FROM organization_workspace WHERE workspace_id=$1", ws)
	fx := testutil.New(testPool, ws, login.User.ID)
	runtime := fx.Runtime(t, "Impact runtime")
	agent := fx.Agent(t, "PRIVATE AGENT", runtime)
	installation := fx.Insert(t, "managed_installation", testutil.Cols{"deployment_id": deployment, "organization_id": org, "public_key": []byte(strings.Repeat("k", 32)), "key_fingerprint": strings.Repeat("a", 64), "display_name": "Impact laptop"})
	from := time.Date(2024, 3, 10, 5, 0, 0, 0, time.UTC)
	to := from.Add(23 * time.Hour)
	failed := func(at time.Time, code string) string {
		return fx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "execution_installation_id": installation, "status": "failed", "created_at": from.Add(-48 * time.Hour), "completed_at": at, "failure_reason": code})
	}
	report := func(task, provider, model string) {
		fx.Insert(t, "task_usage", testutil.Cols{"task_id": task, "provider": provider, "model": model, "input_tokens": 2, "output_tokens": 1, "cache_read_tokens": 0, "cache_write_tokens": 0})
	}
	first := failed(from, "timeout")
	report(first, "one", "model-v1")
	report(first, "two", "model-v1")
	mixed := failed(from.Add(time.Second), "PRIVATE ERROR")
	report(mixed, "one", "model-v1")
	report(mixed, "two", "model-v2")
	report(failed(from.Add(2*time.Second), "timeout"), "one", "PRIVATE MODEL\n/private")
	failed(to, "timeout")
	failed(from.Add(-time.Microsecond), "timeout")
	hidden := testutil.New(testPool, dbfx.Workspace(t, "HIDDEN", "hidden-"+uuid.NewString()), login.User.ID)
	rt := hidden.Runtime(t, "Unassigned")
	other := hidden.Task(t, hidden.Agent(t, "Out of scope", rt), testutil.Cols{"runtime_id": rt, "status": "failed", "completed_at": from})
	report(other, "one", "model-v1")
	params := url.Values{"time_from": {from.Format(time.RFC3339)}, "time_to": {to.Format(time.RFC3339)}, "timezone": {"America/New_York"}}
	type entry struct {
		Kind, Key, Label string
		Count            int
	}
	get := func() []entry {
		var view struct {
			Ranks []entry `json:"failure_ranks"`
		}
		res := passwordCall(t, "GET", "/api/admin/overview?"+params.Encode(), nil, login.Token, testHandler.AdminOverview).Want(200)
		res.JSON(&view)
		if strings.Contains(res.Body.String(), "PRIVATE ERROR") || strings.Contains(res.Body.String(), "HIDDEN") || strings.Contains(res.Body.String(), "PRIVATE MODEL") {
			t.Fatal("untrusted failure text, model or foreign workspace exposed")
		}
		return view.Ranks
	}
	want := map[string]int{"workspace_id:" + ws: 3, "agent_id:" + agent: 3, "installation_id:" + installation: 3, "failure_code:timeout": 2, "failure_code:unknown": 1, "model:model-v1": 1}
	for _, rank := range get() {
		key := rank.Kind + ":" + rank.Key
		if want[key] != rank.Count || rank.Count == 0 || rank.Kind == "agent_id" && rank.Label != "" {
			t.Fatalf("wrong count or leaked identity: %+v", rank)
		}
		delete(want, key)
		filters := url.Values{"time_basis": {"finished"}, "status": {"failed"}, rank.Kind: {rank.Key}}
		var list struct{ Items []struct{ ID string } }
		res := passwordCall(t, "GET", "/api/admin/tasks?"+params.Encode()+"&"+filters.Encode(), nil, login.Token, testHandler.AdminTasks).Want(200)
		res.JSON(&list)
		if strings.Contains(res.Body.String(), "PRIVATE") || strings.Contains(res.Body.String(), other) {
			t.Errorf("sensitive or unscoped data in %s drilldown", key)
		}
		if len(list.Items) != rank.Count {
			t.Errorf("rank %v disagrees with list: %+v", rank, list)
		}
	}
	if len(want) != 0 {
		t.Fatalf("missing ranks: %+v", want)
	}
	fx.Member(t, ws, login.User.ID, "member")
	t.Setenv("MULTICA_DEPLOYMENT_ID", uuid.NewString())
	var visible bool
	for _, rank := range get() {
		if rank.Kind == "installation_id" {
			t.Fatal("foreign deployment installation was ranked")
		}
		if rank.Kind == "agent_id" && rank.Label == "PRIVATE AGENT" {
			visible = true
		}
	}
	if !visible {
		t.Fatal("missing authorized agent label")
	}
	for range 6 {
		id := fx.Agent(t, uuid.NewString(), runtime)
		fx.Task(t, id, testutil.Cols{"runtime_id": runtime, "status": "failed", "completed_at": from})
	}
	var agents []entry
	for _, rank := range get() {
		if rank.Kind == "agent_id" {
			agents = append(agents, rank)
		}
	}
	if len(agents) != 5 || agents[0].Key != agent || agents[1].Key >= agents[2].Key {
		t.Fatalf("unexpected rank order or limit: %+v", agents)
	}
}

func TestAdminOverviewDailyFailuresCompareLocalDays(t *testing.T) {
	login := adminHandlerSetup(t)
	ws := dbfx.Workspace(t, "Daily comparison", "daily-"+uuid.NewString())
	org, err := testHandler.Queries.AssignWorkspaceOrganization(t.Context(), parseUUID(ws))
	if err != nil {
		t.Fatal(err)
	}
	dbfx.Cleanup(t, "DELETE FROM organization_workspace WHERE workspace_id=$1", ws)
	fx := testutil.New(testPool, ws, login.User.ID)
	rt := fx.Runtime(t, "Daily runtime")
	agent := fx.Agent(t, "Daily agent", rt)
	zone, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	start := time.Date(2024, 3, 10, 0, 0, 0, 0, zone)
	now := time.Date(2024, 3, 10, 9, 0, 0, 0, zone)
	finish := func(at time.Time, status string) {
		fx.Task(t, agent, testutil.Cols{"runtime_id": rt, "status": status, "completed_at": at, "created_at": start.Add(-48 * time.Hour)})
	}
	finish(start, "completed")
	finish(start.Add(time.Minute), "cancelled")
	finish(now, "failed")
	finish(start.AddDate(0, 0, -1), "failed")
	finish(now.AddDate(0, 0, -1), "completed")
	comparison, err := testHandler.adminDailyFailures(t.Context(), org, now, start.UTC())
	if err != nil {
		t.Fatal(err)
	}
	if comparison.Today.Completed != 1 || comparison.Today.Failed != 0 || comparison.Yesterday.Failed != 1 || comparison.Yesterday.Completed != 0 ||
		comparison.Today.To.Sub(comparison.Today.From) != 8*time.Hour || comparison.Yesterday.To.Sub(comparison.Yesterday.From) != 9*time.Hour {
		t.Fatalf("incorrect spring-forward boundaries or cancelled denominator: %+v", comparison)
	}
	// Yesterday had no 02:30 local time. Do not silently compare a different hour.
	nextDay := time.Date(2024, 3, 11, 2, 30, 0, 0, zone)
	if result, err := testHandler.adminDailyFailures(t.Context(), org, nextDay, start.AddDate(0, 0, 1).UTC()); result != nil || err != nil {
		t.Fatalf("unexpected comparison for skipped hour: %+v, %v", result, err)
	}
}

func TestAdminOverviewUsageCountsTasksNotReports(t *testing.T) {
	login := adminHandlerSetup(t)
	ws := dbfx.Workspace(t, "Overview usage", "overview-usage-"+uuid.NewString())
	org, err := testHandler.Queries.AssignWorkspaceOrganization(t.Context(), parseUUID(ws))
	if err != nil {
		t.Fatal(err)
	}
	dbfx.Cleanup(t, "DELETE FROM organization_workspace WHERE workspace_id=$1", ws)
	fx := testutil.New(testPool, ws, login.User.ID)
	runtime := fx.Runtime(t, "Overview usage")
	agent := fx.Agent(t, "Overview usage", runtime)
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	asOf := from.Add(12 * time.Hour)
	to := from.Add(24 * time.Hour)
	finished := func(at time.Time) string {
		return fx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "status": "completed", "created_at": from.Add(-48 * time.Hour), "queued_at": from.Add(-time.Minute), "queued_at_source": "transition", "dispatched_at": from, "started_at": from, "completed_at": at})
	}
	report := func(task, model string, cost any, tokens int) {
		fx.Insert(t, "task_usage", testutil.Cols{"task_id": task, "provider": "fixture", "model": model, "cost_usd_ticks": cost, "input_tokens": tokens, "output_tokens": tokens * 2, "cache_read_tokens": tokens * 3, "cache_write_tokens": tokens * 4})
	}
	mixed := finished(from)
	report(mixed, "priced", 1, 10)
	report(mixed, "unpriced-a", nil, 20)
	report(mixed, "unpriced-b", nil, 30)
	priced := finished(asOf)
	report(priced, "priced", 0, 40)
	finished(from.Add(time.Hour)) // Missing usage stays distinct from reported zero tokens.
	zero := finished(from.Add(2 * time.Hour))
	report(zero, "zero", 0, 0)
	for _, at := range []time.Time{from.Add(-time.Microsecond), asOf.Add(time.Microsecond), to} {
		report(finished(at), "outside", nil, 1000)
	}
	for _, status := range []string{"queued", "dispatched", "running", "waiting_local_directory", "deferred"} {
		fx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "status": status, "created_at": from.Add(-90 * 24 * time.Hour)})
	}
	fx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "status": "queued", "created_at": asOf.Add(time.Microsecond)})
	params := db.GetAdminOverviewExecutionsParams{OrganizationID: org, TimeFrom: adminTimestamp(from), TimeTo: adminTimestamp(to), AsOf: adminTimestamp(asOf), WorkspaceID: parseUUID(ws)}
	row, err := testHandler.Queries.GetAdminOverviewExecutions(t.Context(), params)
	if err != nil {
		t.Fatal(err)
	}
	if row.FinishedCount != 4 || row.Completed != 4 || row.ReportedTasks != 3 || row.MissingTasks != 1 || row.UnpricedTasks != 1 {
		t.Fatalf("report multiplicity or finished-window boundaries changed: %+v", row)
	}
	if row.InputTokens != 100 || row.OutputTokens != 200 || row.CacheReadTokens != 300 || row.CacheWriteTokens != 400 {
		t.Fatalf("all report tokens must contribute exactly once: %+v", row)
	}
	if row.QueueSamples != 4 || row.QueueP50 != 60 || row.QueueP95 != 60 || row.Unfinished != 5 || row.Queued != 1 || row.Dispatched != 1 || row.Running != 1 || row.WaitingLocalDirectory != 1 || row.Deferred != 1 {
		t.Fatalf("usage reports changed outcome clocks or all-age current states: %+v", row)
	}
	for _, mismatch := range []string{"organization", "workspace"} {
		scoped := params
		if mismatch == "organization" {
			scoped.OrganizationID = parseUUID(uuid.NewString())
		} else {
			scoped.WorkspaceID = parseUUID(uuid.NewString())
		}
		empty, err := testHandler.Queries.GetAdminOverviewExecutions(t.Context(), scoped)
		if err != nil {
			t.Fatal(err)
		}
		if empty.FinishedCount != 0 || empty.ReportedTasks != 0 || empty.MissingTasks != 0 || empty.UnpricedTasks != 0 || empty.InputTokens != 0 || empty.Unfinished != 0 || empty.QueueP50 != -1 || empty.RunP50 != -1 {
			t.Fatalf("%s scope leaked aggregate data: %+v", mismatch, empty)
		}
	}
}

func TestAdminOverviewWithoutDeploymentPreservesOtherSources(t *testing.T) {
	login := adminHandlerSetup(t)
	for _, deployment := range []string{"", "invalid", uuid.Nil.String()} {
		t.Setenv("MULTICA_DEPLOYMENT_ID", deployment)
		var view struct {
			DataQuality                       string `json:"data_quality"`
			Installations, Executions, Alerts map[string]any
		}
		passwordCall(t, "GET", "/api/admin/overview", nil, login.Token, testHandler.AdminOverview).Want(200).JSON(&view)
		if view.DataQuality != "partial" || view.Installations["reason_code"] != "deployment_unconfigured" || view.Executions["completed"] == nil || view.Alerts["open"] == nil {
			t.Fatal("bad deployment should affect installation observations alone")
		}
		for _, key := range []string{"total", "retired", "client_active", "daemon_reachable", "ready", "unassociated"} {
			if value, ok := view.Installations[key]; !ok || value != nil {
				t.Fatalf("missing deployment reported known %s", key)
			}
		}
		passwordCall(t, "GET", "/api/admin/installations", nil, login.Token, testHandler.AdminInstallations).Want(503)
	}
}

func TestAdminWorkbenchWindowAndTriage(t *testing.T) {
	t.Setenv("MULTICA_ADMIN_ALERT_QUEUE_MINUTES", "10")
	t.Setenv("MULTICA_ADMIN_ALERT_RUN_MINUTES", "20")
	login := adminHandlerSetup(t)
	ws := dbfx.Workspace(t, "Workbench", "wb-"+uuid.NewString())
	_, err := testHandler.Queries.AssignWorkspaceOrganization(t.Context(), parseUUID(ws))
	if err != nil {
		t.Fatal(err)
	}
	dbfx.Cleanup(t, "DELETE FROM organization_workspace WHERE workspace_id=$1", ws)
	fx := testutil.New(testPool, ws, login.User.ID)
	runtime := fx.Runtime(t, "Workbench runtime")
	agent := fx.Agent(t, "Private workbench agent", runtime)
	now := time.Now().UTC()
	for i := 1; i <= 3; i++ {
		fx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "status": "failed", "completed_at": now.Add(-time.Duration(i) * time.Minute), "created_at": now.Add(-time.Hour), "failure_reason": "timeout"})
	}
	for _, source := range []string{"transition", "observation"} {
		id := fx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "status": "queued", "created_at": now.Add(-40 * 24 * time.Hour)})
		// The insertion trigger always records a transition. Simulate a migrated observation afterwards.
		fx.Exec(t, "UPDATE agent_task_queue SET queued_at_source=$2,queued_at=$3 WHERE id=$1", id, source, now.Add(-time.Hour))
	}
	fx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "status": "running", "started_at": now.Add(-2 * time.Hour), "created_at": now.Add(-3 * time.Hour)})
	for _, tc := range []struct {
		query string
		count int
	}{
		{"state_scope=current&status=queued&problem=long_queue", 1},
		{"state_scope=current&status=running&problem=long_run", 1},
		{"time_basis=finished&status=failed&problem=consecutive", 3},
		{"time_basis=finished&status=failed&failure_code=timeout", 3},
	} {
		var page struct{ Items []struct{ ID string } }
		passwordCall(t, "GET", "/api/admin/tasks?workspace_id="+ws+"&"+tc.query, nil, login.Token, testHandler.AdminTasks).Want(200).JSON(&page)
		if len(page.Items) != tc.count {
			t.Errorf("%s returned %d rows", tc.query, len(page.Items))
		}
	}
	for _, query := range []string{"problem=unknown", "problem=long_run&status=failed", "failure_code=raw", "failure_code=unknown&status=completed", "model=bad%20name", "model=" + strings.Repeat("a", 129), "problem=consecutive&status=failed&time_basis=created"} {
		passwordCall(t, "GET", "/api/admin/tasks?"+query, nil, login.Token, testHandler.AdminTasks).Want(400)
	}
	for _, preset := range []struct {
		value string
		size  int
	}{{"24h", 24}, {"7d", 7}, {"30d", 30}} {
		var o struct {
			Trend      []struct{ Failed int }
			Activity   struct{ Agents int }
			Impact     struct{ Agents int }
			Executions struct {
				LongQueue int `json:"long_queue"`
				LongRun   int `json:"long_run"`
			}
		}
		passwordCall(t, "GET", "/api/admin/overview?range="+preset.value, nil, login.Token, testHandler.AdminOverview).Want(200).JSON(&o)
		if len(o.Trend) != preset.size || o.Trend[preset.size-1].Failed < 3 || o.Impact.Agents == 0 || o.Executions.LongQueue == 0 || o.Executions.LongRun == 0 {
			t.Fatalf("invalid workbench: %+v", o)
		}
	}
	t.Setenv("MULTICA_ADMIN_ALERT_QUEUE_MINUTES", "120")
	t.Setenv("MULTICA_ADMIN_ALERT_RUN_MINUTES", "180")
	for _, filter := range []string{"queued&problem=long_queue", "running&problem=long_run"} {
		var page struct{ Items []any }
		passwordCall(t, "GET", "/api/admin/tasks?workspace_id="+ws+"&state_scope=current&status="+filter, nil, login.Token, testHandler.AdminTasks).Want(200).JSON(&page)
		if len(page.Items) != 0 {
			t.Fatal("configured threshold ignored")
		}
	}
	for _, query := range []string{"range=2h", "range=7d&time_to=2025-01-01T00:00:00Z", "range=24h&range=7d"} {
		passwordCall(t, "GET", "/api/admin/overview?"+query, nil, login.Token, testHandler.AdminOverview).Want(400)
	}
}
