package handler

import (
	"fmt"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestAdminAlertSilenceSettings(t *testing.T) {
	login := adminHandlerSetup(t)
	responder := passwordRegister(t, fmt.Sprintf("responder%d", time.Now().UnixNano()))
	dbfx.InsertNoID(t, "platform_role_binding", testutil.Cols{"user_id": responder.User.ID, "role": "on_call"}, "user_id=$1", responder.User.ID)
	const rule = service.AdminAlertExecutionFailed
	read := func(token string) (string, map[string]any) {
		t.Helper()
		data := passwordCall(t, "GET", "/api/admin/settings", nil, token, testHandler.AdminSettings).Want(200).Map()
		rows := data["alert_silences"].([]any)
		got := make(map[string]map[string]any)
		for _, raw := range rows {
			item := raw.(map[string]any)
			got[item["rule"].(string)] = item
		}
		if len(rows) != len(service.AdminAlertRules()) {
			t.Fatalf("unexpected silence list: %v", rows)
		}
		for _, name := range service.AdminAlertRules() {
			if got[name] == nil || name != rule && (got[name]["version"] != "1" || got[name]["silenced_until"] != nil) {
				t.Fatalf("missing or unintentionally silenced rule %s: %v", name, rows)
			}
		}
		return data["scope"].(string), got[rule]
	}
	org, initial := read(login.Token)
	if initial["version"] != "1" || initial["silenced_until"] != nil || !slices.Contains(initial["allowed_actions"].([]any), any("alerts.configure")) {
		t.Fatalf("unexpected default: %v", initial)
	}
	dbfx.Cleanup(t, "UPDATE admin_alert_detector_state SET silence_version=1,silenced_until=NULL WHERE organization_id=$1 AND rule=$2", org, rule)
	change := middleware.Auth(testHandler.Queries, nil, nil)(http.HandlerFunc(testHandler.AdminChangeAlertSilence))
	post := func(token, key string, fields map[string]any) *testutil.Response {
		t.Helper()
		body := map[string]any{"organization_id": org, "rule": rule, "expected_version": "1", "reason": "Maintenance"}
		for k, v := range fields {
			body[k] = v
		}
		req := testutil.JSONRequest("POST", "/api/admin/alert-silences", body)
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Idempotency-Key", key)
		return testutil.Call(t, change.ServeHTTP, req)
	}
	set := map[string]any{"duration_minutes": 10}
	post(responder.Token, uuid.NewString(), set).Want(403)
	post(login.Token, uuid.NewString(), map[string]any{"duration_minutes": 5, "organization_id": uuid.NewString()}).Want(403)
	post(login.Token, "", set).Want(400)
	for _, bad := range []map[string]any{
		nil, {"duration_minutes": nil}, {"duration_minutes": -1}, {"duration_minutes": 1441}, {"duration_minutes": 0.5},
		{"duration_minutes": 1, "expected_version": "01"}, {"duration_minutes": 1, "rule": "unknown"},
		{"duration_minutes": 1, "reason": " "}, {"duration_minutes": 1, "extra": true},
	} {
		post(login.Token, uuid.NewString(), bad).Want(400)
	}
	key := uuid.NewString()
	saved := post(login.Token, key, set).Want(200).Map()
	op := saved["operation"].(map[string]any)
	if saved["target"].(map[string]any)["id"] != org || op["state"] != "succeeded" || op["kind"] != "alert.silence" ||
		op["target_kind"] != "alert_silence" || post(login.Token, key, set).Want(200).Map()["operation"].(map[string]any)["id"] != op["id"] {
		t.Fatal("expected a stable operation targeting this organization")
	}
	_, active := read(responder.Token)
	if active["version"] != "2" || active["silenced_until"] == nil || len(active["allowed_actions"].([]any)) != 0 {
		t.Fatalf("incorrect on-call projection: %v", active)
	}
	audit := passwordCall(t, "GET", "/api/admin/audit?operation_id="+op["id"].(string), nil, responder.Token, testHandler.AdminAudit).Want(200).Map()["items"].([]any)
	if len(audit) != 1 {
		t.Fatalf("expected one event: %v", audit)
	}
	event := audit[0].(map[string]any)
	before, after := event["before_state"].(map[string]any), event["after_state"].(map[string]any)
	if event["target_id"] != org || event["actor_user_id"] != login.User.ID || event["reason"] != "Maintenance" ||
		before["version"] != "1" || before["rule"] != rule || before["silenced_until"] != nil ||
		after["version"] != "2" || after["rule"] != rule || after["silenced_until"] != active["silenced_until"] {
		t.Fatalf("incorrect audit: %v", event)
	}
	conflictKey := uuid.NewString()
	if post(login.Token, conflictKey, set).Want(409).Map()["code"] != "alert_silence_conflict" {
		t.Fatal("missing conflict code")
	}
	receipts := passwordCall(t, "GET", "/api/admin/operations?idempotency_key="+conflictKey, nil, login.Token, testHandler.AdminOperations).Want(200).Map()["items"].([]any)
	if len(receipts) != 1 || receipts[0].(map[string]any)["state"] != "failed" {
		t.Fatal("could not recover conflict by key")
	}
	clear := map[string]any{"duration_minutes": 0, "expected_version": "2"}
	if post(login.Token, uuid.NewString(), clear).Want(200).Map()["operation"].(map[string]any)["result_code"] != "alert_silence_cleared" {
		t.Fatal("missing early release receipt")
	}
	_, cleared := read(login.Token)
	if cleared["version"] != "3" || cleared["silenced_until"] != nil {
		t.Fatalf("early release failed: %v", cleared)
	}
	post(login.Token, uuid.NewString(), map[string]any{"duration_minutes": 1, "expected_version": "3"}).Want(200)
	dbfx.Exec(t, "UPDATE admin_alert_detector_state SET silenced_until=now() WHERE organization_id=$1 AND rule=$2", org, rule)
	_, expired := read(login.Token)
	if expired["version"] != "4" || expired["silenced_until"] != nil {
		t.Fatalf("expiry must retain the version: %v", expired)
	}
	post(login.Token, uuid.NewString(), map[string]any{"duration_minutes": 0, "expected_version": "4"}).Want(409)
	post(login.Token, key, set).Want(200)
	_, replayed := read(login.Token)
	if replayed["version"] != "4" || replayed["silenced_until"] != nil {
		t.Fatalf("replay after expiry extended the silence: %v", replayed)
	}
}

func TestAdminAlertSilenceAuditRejectsUncontrolledFields(t *testing.T) {
	raw := []byte(`{"version":"2","rule":"future","silenced_until":"not a timestamp","reason":"private","role":"ops_admin"}`)
	if snapshot := adminAuditTargetSnapshot(raw, "alert_silence"); len(snapshot) != 1 || snapshot["version"] != "2" {
		t.Fatalf("uncontrolled snapshot: %v", snapshot)
	}
}
