package handler

import (
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestManagedInstallationResourceSample(t *testing.T) {
	f := managedDaemonSetup(t)
	router := chi.NewRouter()
	router.Post("/api/daemon/runtimes/{runtimeId}/resource-samples", f.h.ReportInstallationResourceSample)
	post := func(token string, overrides map[string]any) *testutil.Response {
		params := map[string]any{"version": 1, "minute": time.Now().Truncate(time.Minute).Unix(), "binding_epoch": "1", "cpu_busy_ratio": 0.0}
		for k, v := range overrides {
			params[k] = v
		}
		return f.call(t, token, "/api/daemon/runtimes/"+f.runtime+"/resource-samples", params, router.ServeHTTP)
	}
	post(f.token, nil).Want(403)
	config := map[string]string{
		"MULTICA_INSTALLATION_TELEMETRY_ENABLED":    "true",
		"MULTICA_INSTALLATION_RESOURCES_ENABLED":    "true",
		"MULTICA_INSTALLATION_TELEMETRY_REPLICA_ID": "api1",
		"MULTICA_INSTALLATION_TELEMETRY_REPLICAS":   "api1",
	}
	collector, err := service.NewInstallationTelemetry(f.h.Queries, f.h.TxStarter, auth.ManagedDeploymentID(), f.h.LivenessStore, func(k string) string { return config[k] })
	if err != nil {
		t.Fatal(err)
	}
	f.h.InstallationTelemetry = collector
	post(f.pat, nil).Want(403)
	post(f.token, map[string]any{"binding_epoch": "2"}).Want(403)
	for _, bad := range []map[string]any{
		{"version": 2}, {"minute": 123}, {"minute": time.Now().Add(-time.Minute).Truncate(time.Minute).Unix()},
		{"cpu_busy_ratio": nil}, {"cpu_busy_ratio": 1.1}, {"memory_used_ratio": -0.01}, {"disk_available_bytes": 1 << 53},
		{"network_rx_bytes_per_second": -1}, {"network_tx_bytes_per_second": 1.5}, {"installation_id": f.binding}, {"binding_epoch": strings.Repeat("1", 4200)},
	} {
		post(f.token, bad).Want(400)
	}
	var inst string
	dbfx.QueryRow(t, "SELECT installation_id FROM installation_daemon_binding WHERE id=$1", f.binding).Scan(&inst)
	dbfx.Cleanup(t, "DELETE FROM installation_telemetry WHERE installation_id=$1", inst)
	dbfx.Exec(t, "UPDATE managed_installation SET admission='stopped' WHERE id=$1", inst)
	// Exercise two submissions in the same minute without racing the UTC rollover.
	now := time.Now()
	next := now.Truncate(time.Minute).Add(time.Minute)
	if next.Sub(now) < 2*time.Second {
		time.Sleep(time.Until(next.Add(100 * time.Millisecond)))
	}
	post(f.token, map[string]any{"network_rx_bytes_per_second": 0, "disk_available_bytes": 1024}).Want(204)
	post(f.token, map[string]any{"cpu_busy_ratio": 1.0}).Want(409)
	if dbfx.Count(t, `SELECT count(*) FROM installation_telemetry WHERE installation_id=$1 AND cpu_busy_ratio=0
 AND memory_used_ratio IS NULL AND disk_available_bytes=1024 AND network_rx_bytes_per_second=0
 AND observed_at IS NULL AND resource_received_at IS NOT NULL`, inst) != 1 {
		t.Fatal("sample lost, overwritten or counted as heartbeat")
	}
	dbfx.Exec(t, "UPDATE installation_daemon_binding SET state='revoked' WHERE id=$1", f.binding)
	post(f.token, nil).Want(401)
}
