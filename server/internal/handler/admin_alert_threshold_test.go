package handler

import (
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestAdminAlertThresholdSettings(t *testing.T) {
	login := adminHandlerSetup(t)
	t.Setenv("MULTICA_ADMIN_ALERT_QUEUE_MINUTES", "15")
	t.Setenv("MULTICA_ADMIN_ALERT_RUN_MINUTES", "25")
	config := testHandler.AdminReadConfig
	t.Cleanup(func() { testHandler.AdminReadConfig = config })
	testHandler.AdminReadConfig = AdminReadConfig{Configured: true, AuthMode: "password"}
	read := func(token string) map[string]any {
		t.Helper()
		return passwordCall(t, "GET", "/api/admin/settings", nil, token, testHandler.AdminSettings).Want(200).Map()
	}
	initial := read(login.Token)
	org := initial["scope"].(string)
	thresholds, ok := initial["alert_thresholds"].(map[string]any)
	if !ok || thresholds["offline_minutes"] != float64(30) || thresholds["source"] != "deployment" || thresholds["version"] != "1" ||
		thresholds["queue_minutes"] != float64(15) || thresholds["run_minutes"] != float64(25) ||
		!slices.Contains(thresholds["allowed_actions"].([]any), any("alerts.configure")) {
		t.Fatalf("unexpected inherited settings: %v", thresholds)
	}
	dbfx.Cleanup(t, "UPDATE organization SET alert_offline_minutes=30,alert_queue_minutes=NULL,alert_run_minutes=NULL,alert_thresholds_version=1 WHERE id=$1", org)
	responder := passwordRegister(t, fmt.Sprintf("responder%d", time.Now().UnixNano()))
	dbfx.InsertNoID(t, "platform_role_binding", testutil.Cols{"user_id": responder.User.ID, "role": "on_call"}, "user_id=$1", responder.User.ID)
	if len(read(responder.Token)["alert_thresholds"].(map[string]any)["allowed_actions"].([]any)) != 0 {
		t.Fatal("responding to an alert must not authorize configuration")
	}
	change := middleware.Auth(testHandler.Queries, nil, nil)(http.HandlerFunc(testHandler.AdminChangeAlertThresholds))
	post := func(token, key string, fields map[string]any) *testutil.Response {
		t.Helper()
		body := map[string]any{"organization_id": org, "expected_version": "1", "queue_minutes": 3, "run_minutes": 5, "reason": "Check incident response"}
		for k, v := range fields {
			body[k] = v
		}
		req := testutil.JSONRequest("POST", "/api/admin/alert-thresholds", body)
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Idempotency-Key", key)
		return testutil.Call(t, change.ServeHTTP, req)
	}
	post(responder.Token, uuid.NewString(), nil).Want(403)
	post(login.Token, uuid.NewString(), map[string]any{"organization_id": uuid.NewString()}).Want(403)
	post(login.Token, "invalid", nil).Want(400)
	for _, fields := range []map[string]any{
		{"offline_minutes": 2}, {"offline_minutes": 1440}, {"offline_minutes": 1.5}, {"queue_minutes": 0}, {"run_minutes": 43201}, {"run_minutes": 1.5}, {"queue_minutes": nil},
		{"expected_version": "01"}, {"expected_version": 1}, {"reason": " "}, {"extra": 42}, {"organization_id": "invalid"},
	} {
		post(login.Token, uuid.NewString(), fields).Want(400)
	}

	ws := dbfx.Workspace(t, "Alert settings", "thresholds-"+uuid.NewString())
	if _, err := testHandler.Queries.AssignWorkspaceOrganization(t.Context(), parseUUID(ws)); err != nil {
		t.Fatal(err)
	}
	dbfx.Cleanup(t, "DELETE FROM organization_workspace WHERE workspace_id=$1", ws)
	fx := testutil.New(testPool, ws, login.User.ID)
	runtime := fx.Runtime(t, "Runtime")
	agent := fx.Agent(t, "Agent", runtime)
	start := time.Now().UTC().Add(-10 * time.Minute)
	for range 2 {
		fx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "status": "queued", "created_at": start})
	}
	fx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "status": "running", "started_at": start, "created_at": start})
	const queue = "queued&problem=long_queue&limit=1"
	const run = "running&problem=long_run"
	list := func(filter string) *testutil.Response {
		return passwordCall(t, "GET", "/api/admin/tasks?workspace_id="+ws+"&state_scope=current&status="+filter, nil, login.Token, testHandler.AdminTasks)
	}
	for _, filter := range []string{queue, run} {
		if len(list(filter).Want(200).Map()["items"].([]any)) != 0 {
			t.Fatal("attempt below deployment timeout appeared in drilldown")
		}
	}

	key := uuid.NewString()
	fields := map[string]any{"offline_minutes": 45}
	saved := post(login.Token, key, fields).Want(200).Map()
	op := saved["operation"].(map[string]any)
	if saved["target"].(map[string]any)["id"] != org || op["state"] != "succeeded" || op["kind"] != "alert.thresholds" ||
		post(login.Token, key, fields).Want(200).Map()["operation"].(map[string]any)["id"] != op["id"] {
		t.Fatal("threshold changes must have a stable, scoped receipt")
	}
	if post(login.Token, uuid.NewString(), nil).Want(409).Map()["code"] != "alert_thresholds_conflict" {
		t.Fatal("old page did not report a version conflict")
	}
	current := read(responder.Token)
	override := current["alert_thresholds"].(map[string]any)
	legacy := current["configuration"].(map[string]any)
	if override["source"] != "organization" || override["version"] != "2" || override["queue_minutes"] != float64(3) || override["run_minutes"] != float64(5) ||
		legacy["queue_timeout"].(map[string]any)["minutes"] != override["queue_minutes"] || legacy["run_timeout"].(map[string]any)["minutes"] != override["run_minutes"] {
		t.Fatalf("inconsistent settings: %v", current)
	}
	audit := passwordCall(t, "GET", "/api/admin/audit?operation_id="+op["id"].(string), nil, responder.Token, testHandler.AdminAudit).Want(200).Map()["items"].([]any)
	if len(audit) != 1 {
		t.Fatalf("expected one event: %v", audit)
	}
	event := audit[0].(map[string]any)
	before, after := event["before_state"].(map[string]any), event["after_state"].(map[string]any)
	if event["target_id"] != org || event["actor_user_id"] != login.User.ID || event["reason"] != "Check incident response" ||
		before["version"] != "1" || before["queue_minutes"] != float64(15) || before["run_minutes"] != float64(25) ||
		after["offline_minutes"] != float64(45) || after["version"] != "2" || after["queue_minutes"] != float64(3) || after["run_minutes"] != float64(5) {
		t.Fatalf("incomplete audit projection: %v", event)
	}
	overview := passwordCall(t, "GET", "/api/admin/overview?range=24h", nil, login.Token, testHandler.AdminOverview).Want(200).Map()
	executions := overview["executions"].(map[string]any)
	if overview["rule_version"] != "2" || executions["queue_minutes"] != float64(3) || executions["run_minutes"] != float64(5) ||
		executions["long_queue"].(float64) < 2 || executions["long_run"].(float64) < 1 || len(list(run).Want(200).Map()["items"].([]any)) != 1 {
		t.Fatal("overview or execution drilldown ignored organization settings")
	}
	cursor := list(queue).Want(200).Map()["next_cursor"].(string)
	next := queue + "&cursor=" + url.QueryEscape(cursor)
	list(next).Want(200)
	post(login.Token, uuid.NewString(), map[string]any{"expected_version": "2", "queue_minutes": 30}).Want(200)
	list(next).Want(400)
	if read(login.Token)["alert_thresholds"].(map[string]any)["offline_minutes"] != float64(45) {
		t.Fatal("old client reset the offline threshold")
	}
}

func TestAdminAlertThresholdAuditRejectsUncontrolledFields(t *testing.T) {
	raw := []byte(`{"version":"2","queue_minutes":43201,"run_minutes":1.5,"reason":"private","channel":"private"}`)
	if snapshot := adminAuditTargetSnapshot(raw, "alert_thresholds"); len(snapshot) != 1 || snapshot["version"] != "2" {
		t.Fatalf("uncontrolled snapshot: %v", snapshot)
	}
}
