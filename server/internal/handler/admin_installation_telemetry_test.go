package handler

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestAdminInstallationTelemetry(t *testing.T) {
	login := adminHandlerSetup(t)
	deployment := uuid.NewString()
	t.Setenv("MULTICA_DEPLOYMENT_ID", deployment)
	org, err := testHandler.Queries.GetInternalOrganization(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	start := time.Date(2025, 11, 2, 5, 55, 0, 0, time.UTC)
	end := start.Add(10 * time.Minute)
	inst := dbfx.Insert(t, "managed_installation", testutil.Cols{"deployment_id": deployment, "organization_id": org.ID, "public_key": make([]byte, 32), "key_fingerprint": strings.Repeat("a", 64), "created_at": start.Add(-time.Hour)})
	router := chi.NewRouter()
	router.Get("/api/admin/installations/{id}/telemetry", testHandler.AdminInstallationTelemetry)
	get := func(id, query string) *testutil.Response {
		return passwordCall(t, http.MethodGet, "/api/admin/installations/"+id+"/telemetry?"+query, nil, login.Token, router.ServeHTTP)
	}
	fixed := url.Values{"time_from": {start.Format(time.RFC3339)}, "time_to": {end.Format(time.RFC3339)}, "timezone": {"America/New_York"}}.Encode()
	read := func() map[string]any { var data map[string]any; get(inst, fixed).Want(200).JSON(&data); return data }
	if data := read(); data["monitoring_started_at"] != nil || data["effective_window"] != nil || data["online_rate"] != nil || data["coverage"] != nil {
		t.Fatalf("before monitoring: %v", data)
	}
	dbfx.InsertNoID(t, "installation_telemetry_state", testutil.Cols{"organization_id": org.ID, "deployment_id": deployment, "monitoring_started_at": start}, "deployment_id=$1", deployment)
	if data := read(); data["expected"] != float64(10) || data["coverage"] != float64(0) || data["online_rate"] != nil || data["gap_count"] != float64(1) {
		t.Fatalf("empty window: %v", data)
	}
	for n := 0; n <= 10; n++ {
		minute := start.Add(time.Duration(n) * time.Minute)
		row := testutil.Cols{"organization_id": org.ID, "deployment_id": deployment, "installation_id": inst, "minute": minute, "status": "reachable", "reason": "heartbeat_recent", "observed_at": minute}
		switch n {
		case 6, 7:
			row["status"] = "unreachable"
			row["reason"] = "heartbeat_stale"
		case 8:
			row["status"] = "unknown"
			row["reason"] = "heartbeat_missing"
		case 9:
			delete(row, "observed_at")
			delete(row, "status")
			delete(row, "reason")
			row["resource_received_at"] = minute.Add(time.Second)
			row["cpu_busy_ratio"] = 0.0
		case 10:
			row["resource_received_at"] = minute
			row["cpu_busy_ratio"] = 1.0
		}
		dbfx.InsertNoID(t, "installation_telemetry", row, "installation_id=$1 AND minute=$2", inst, minute)
	}
	data := read()
	if data["online_rate"] != 0.75 || data["coverage"] != 0.8 || data["gap_count"] != float64(2) || data["unknown"] != float64(1) || data["missing"] != float64(1) {
		t.Fatalf("wrong coverage: %v", data)
	}
	gaps := data["gaps"].([]any)
	if gaps[0].(map[string]any)["reason_code"] != "not_sampled" || gaps[1].(map[string]any)["reason_code"] != "heartbeat_missing" {
		t.Fatal(gaps)
	}
	resources := data["resources"].(map[string]any)
	cpu := resources["cpu_busy_ratio"].(map[string]any)
	if cpu["coverage"] != 0.1 || cpu["value"] != float64(0) || resources["memory_used_ratio"].(map[string]any)["value"] != nil {
		t.Fatal(resources)
	}
	for role, allowed := range map[string]bool{"super_admin": true, "ops_admin": true, "on_call": true, "auditor": false, "resource_admin": false, "user_admin": false, "platform_observer": false} {
		dbfx.Exec(t, "UPDATE platform_role_binding SET role=$1 WHERE user_id=$2", role, login.User.ID)
		got := read()
		if _, ok := got["resources"]; ok != allowed || got["online_rate"] != 0.75 {
			t.Fatalf("%s: %v", role, got)
		}
	}
	for _, query := range []string{"", "range=24h", "range=7d", "range=30d"} {
		get(inst, query).Want(200)
	}
	for _, query := range []string{"range=", "limit=2", "cursor=", "timezone=Bad", "range=7d&range=24h", "range=30d&" + fixed, "time_from=2025-01-01T00:00:00Z", "time_from=&time_to=", "time_from=2025-01-01T00:00:00Z&time_to=2025-03-01T00:00:00Z", "q=bad", "range=31d"} {
		get(inst, query).Want(400)
	}
	get("bad", fixed).Want(400)
	get(uuid.NewString(), fixed).Want(404)
	t.Setenv("MULTICA_DEPLOYMENT_ID", uuid.NewString())
	get(inst, fixed).Want(404)
	t.Setenv("MULTICA_DEPLOYMENT_ID", deployment)
	dbfx.Exec(t, "UPDATE managed_installation SET organization_id=$1 WHERE id=$2", uuid.NewString(), inst)
	get(inst, fixed).Want(404)
	dbfx.Exec(t, "DELETE FROM platform_role_binding WHERE user_id=$1", login.User.ID)
	get(inst, fixed).Want(403)
}

func TestInstallationTelemetryBoundaries(t *testing.T) {
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	p := AdminListQuery{From: start, To: start.Add(209*time.Minute + time.Second), Timezone: "UTC"}
	meta := db.GetInstallationTelemetryWindowRow{CreatedAt: adminTimestamp(start), MonitoringStartedAt: adminTimestamp(start.Add(time.Second)), RetiredAt: adminTimestamp(start.Add(205*time.Minute + time.Second)), Lifecycle: "retired"}
	window, ok := telemetryWindow(p, meta)
	if !ok || !window.From.Equal(start.Add(time.Minute)) || !window.To.Equal(start.Add(205*time.Minute)) {
		t.Fatal(window)
	}
	rows := make([]db.InstallationTelemetry, 0)
	for i := 2; i < 205; i += 2 {
		minute := adminTimestamp(start.Add(time.Duration(i) * time.Minute))
		rows = append(rows, db.InstallationTelemetry{Minute: minute, ObservedAt: minute, Status: "unknown", Reason: "heartbeat_missing"})
	}
	result := summarizeTelemetry(window, rows, false)
	if result.Expected != 204 || result.Missing != 102 || result.GapCount != 204 || !result.GapsTruncated || len(result.Gaps) != 100 || result.OnlineRate != nil {
		t.Fatalf("%+v", result)
	}
	p.From = start.Add(12*time.Minute + time.Second)
	p.To = start.Add(13*time.Minute + time.Second)
	if _, ok := telemetryWindow(p, meta); ok {
		t.Fatal("partial minutes counted")
	}
}
