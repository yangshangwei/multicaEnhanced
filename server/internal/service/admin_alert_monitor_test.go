package service

import (
	"errors"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func scanMonitor(t *testing.T, f *adminAlertFixture, rule string, now time.Time) {
	t.Helper()
	f.alerts.Now = func() time.Time { return now }
	if err := f.alerts.ScanRule(t.Context(), rule); err != nil {
		t.Fatal(err)
	}
}

func TestAdminAlertLongOfflineLifecycle(t *testing.T) {
	f := adminAlertEscalationFixture(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	device, _ := f.installation(t, false, now)
	seen := now.Add(-30 * time.Minute)
	f.fx.Exec(t, "UPDATE installation_daemon_binding SET authenticated_at=$1, last_seen_at=NULL", seen.Add(-time.Hour))
	f.fx.Exec(t, "UPDATE agent_runtime SET last_seen_at=$1 WHERE id=$2", seen, f.runtime)
	f.fx.Exec(t, "UPDATE managed_installation SET client_seen_at=$1 WHERE id=$2", now, device)
	scanMonitor(t, f, "installation_offline", now.Add(-time.Second))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert") != 0 {
		t.Fatal("early opening")
	}
	scanMonitor(t, f, "installation_offline", now)
	scanMonitor(t, f, "installation_offline", now.Add(time.Second))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE subject_id=$1 AND subject_kind='installation' AND severity='warning' AND condition_active AND trigger_evidence->>'offline_minutes'='30'", device) != 1 || f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery") != 2 {
		t.Fatal("missing or duplicated evidence or deliveries")
	}
	f.fx.Exec(t, "UPDATE managed_installation SET admission='stopped' WHERE id=$1", device)
	scanMonitor(t, f, "installation_offline", now.Add(time.Minute))
	f.alerts.Liveness = &alertTestLiveness{ok: false}
	if err := f.alerts.ScanRule(t.Context(), "installation_offline"); !errors.Is(err, errAdminAlertLiveness) {
		t.Fatal(err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE condition_active") != 1 {
		t.Fatal("source failure or stopped admission resolved alert")
	}
	f.alerts.Liveness = &alertTestLiveness{ok: true, alive: map[string]bool{util.UUIDToString(f.runtime): true}}
	scanMonitor(t, f, "installation_offline", now.Add(2*time.Minute))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE resolution_code='daemon_reachable'") != 1 {
		t.Fatal("no recovery on live heartbeat")
	}
	scanMonitor(t, f, "installation_offline", now.Add(3*time.Minute))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE event='recovered'") != 1 {
		t.Fatal("expected ordinary recovery only")
	}
}

func TestAdminAlertLongOfflineEvidence(t *testing.T) {
	f := newAdminAlertFixture(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	device, task := f.installation(t, true, now)
	f.fx.Exec(t, "UPDATE installation_daemon_binding SET authenticated_at=$1, last_seen_at=NULL", now.Add(-time.Hour))
	f.fx.Exec(t, "UPDATE agent_runtime SET last_seen_at=$1 WHERE id=$2", now.Add(-40*time.Minute), f.runtime)
	scanMonitor(t, f, "installation_unreachable", now)
	scanMonitor(t, f, "installation_offline", now)
	f.fx.Exec(t, "UPDATE agent_task_queue SET status='completed',completed_at=$1 WHERE id=$2", now, task)
	f.fx.Exec(t, "UPDATE managed_installation SET admission='stopped' WHERE id=$1", device)
	scanMonitor(t, f, "installation_offline", now.Add(time.Second))
	f.fx.Exec(t, "UPDATE managed_installation SET admission='accepting' WHERE id=$1", device)
	for _, value := range []any{nil, now.Add(time.Hour), now.Add(-2 * time.Hour), now} {
		f.fx.Exec(t, "UPDATE agent_runtime SET last_seen_at=$1 WHERE id=$2", value, f.runtime)
		scanMonitor(t, f, "installation_offline", now.Add(2*time.Second))
	}
	f.fx.Exec(t, "UPDATE agent_runtime SET last_seen_at=$1 WHERE id=$2", now.Add(-40*time.Minute), f.runtime)
	f.fx.Exec(t, "UPDATE installation_daemon_binding SET state='revoked'")
	scanMonitor(t, f, "installation_offline", now.Add(3*time.Second))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE rule='installation_unreachable'") != 1 || f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE rule='installation_offline'") != 0 {
		t.Fatal("inflight duplication or untrusted clock")
	}
}

func TestAdminAlertFailureRateEvidenceAndRecovery(t *testing.T) {
	f := adminAlertDeliveryFixture(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	add := func(count int, status string, at time.Time) {
		for range count {
			f.fx.Task(t, util.UUIDToString(f.agent), testutil.Cols{"runtime_id": f.runtime, "status": status, "completed_at": at})
		}
	}
	add(11, "completed", now.Add(-time.Minute))
	add(8, "failed", now.Add(-15*time.Minute))
	add(1, "cancelled", now.Add(-time.Minute))
	add(1, "failed", now.Add(time.Hour))
	scanMonitor(t, f, "failure_rate", now)
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert") != 0 {
		t.Fatal("insufficient sample")
	}
	add(1, "completed", now.Add(-time.Minute))
	scanMonitor(t, f, "failure_rate", now)
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE severity='critical' AND subject_kind='organization' AND subject_id=$1 AND trigger_evidence->>'failed'='8' AND trigger_evidence->>'total'='20'", f.org) != 1 || f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery") != 0 {
		t.Fatal("critical episode or monitor-only default")
	}
	scanMonitor(t, f, "failure_rate", now.Add(32*time.Minute))
	add(20, "completed", now.Add(33*time.Minute))
	scanMonitor(t, f, "failure_rate", now.Add(34*time.Minute))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE condition_active") != 1 {
		t.Fatal("empty or single good window resolved alert")
	}
	add(20, "completed", now.Add(49*time.Minute))
	scanMonitor(t, f, "failure_rate", now.Add(50*time.Minute))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE resolution_code='failure_rate_normal'") != 1 {
		t.Fatal("missing recovery")
	}
}

func TestAdminAlertCapacityBlockers(t *testing.T) {
	t.Setenv("MULTICA_ADMIN_ALERT_QUEUE_MINUTES", "5")
	f := adminAlertEscalationFixture(t)
	f.alerts.notifyAggregates = true
	queue := f.task(t, "queued")
	now := time.Now().UTC().Truncate(time.Microsecond)
	f.fx.Exec(t, "UPDATE agent_task_queue SET queued_at=$1 WHERE id=$2", now.Add(-5*time.Minute), queue)
	scan := func() { t.Helper(); scanMonitor(t, f, AdminAlertCapacityShortage, now); now = now.Add(time.Second) }
	active := func(reason string) {
		t.Helper()
		if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE condition_active AND subject_id=$1 AND trigger_evidence->>'reason'=$2", f.agent, reason) != 1 {
			t.Fatalf("missing reason %s", reason)
		}
	}
	scan()
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert") != 0 {
		t.Fatal("matched healthy queue treated as capacity shortage")
	}
	running := f.task(t, "running")
	scan()
	scan()
	active("concurrency_full")
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery") != 2 {
		t.Fatal("expected exactly one opening and pending escalation")
	}
	f.fx.Exec(t, "UPDATE agent_runtime SET last_seen_at=NULL WHERE id=$1", f.runtime)
	f.fx.Exec(t, "UPDATE agent_task_queue SET status='cancelled',completed_at=now() WHERE id=$1", running)
	scan()
	active("concurrency_full")
	f.fx.Exec(t, "UPDATE agent_runtime SET last_seen_at=$2 WHERE id=$1", f.runtime, now)
	scan()
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE resolution_code='capacity_available'") != 1 || f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE status='suppressed' AND channel='escalation'") != 1 {
		t.Fatal("fresh capacity did not recover or cancel escalation")
	}
	f.fx.Exec(t, "UPDATE agent SET max_concurrent_tasks=2 WHERE id=$1", f.agent)
	f.task(t, "running")
	scan()
	active("serialization")
	f.fx.Exec(t, "UPDATE agent_task_queue SET status='cancelled',completed_at=now() WHERE id=$1", queue)
	scan()
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE resolution_code='queue_drained'") != 1 {
		t.Fatal("queue disappearance was not distinguished from capacity recovery")
	}
}

func TestAdminAlertCapacityManagedAdmission(t *testing.T) {
	f := newAdminAlertFixture(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	device, work := f.installation(t, false, now)
	f.fx.Exec(t, "UPDATE agent_task_queue SET status='completed', completed_at=now() WHERE id=$1", work)
	f.fx.Exec(t, "UPDATE agent_runtime SET last_seen_at=$1 WHERE id=$2", now, f.runtime)
	f.fx.Exec(t, "UPDATE managed_installation SET admission='stopped' WHERE id=$1", device)
	f.task(t, "queued")
	scanMonitor(t, f, AdminAlertCapacityShortage, now)
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE trigger_evidence->>'reason'='admission_stopped'") != 1 {
		t.Fatal("stopped installation counted as available")
	}
	f.fx.Exec(t, "UPDATE managed_installation SET admission='accepting' WHERE id=$1", device)
	scanMonitor(t, f, AdminAlertCapacityShortage, now.Add(time.Second))
	f.fx.Exec(t, "UPDATE installation_daemon_binding SET state='revoked'")
	scanMonitor(t, f, AdminAlertCapacityShortage, now.Add(2*time.Second))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE condition_active AND trigger_evidence->>'reason'='permission_unavailable'") != 1 {
		t.Fatal("revoked installation counted as available")
	}
}

func TestAdminAlertRateSilenceAndPrivacy(t *testing.T) {
	f := adminAlertEscalationFixture(t)
	f.alerts.notifyAggregates = true
	muteDeliveryRule(t, f, AdminAlertFailureRate)
	now := time.Now().UTC().Truncate(time.Microsecond)
	for i := range 20 {
		status := "completed"
		if i < 4 {
			status = "failed"
		}
		f.fx.Task(t, util.UUIDToString(f.agent), testutil.Cols{"runtime_id": f.runtime, "status": status, "completed_at": now.Add(-time.Minute), "failure_reason": "PRIVATE runtime detail"})
	}
	scanMonitor(t, f, AdminAlertFailureRate, now)
	scanMonitor(t, f, AdminAlertFailureRate, now.Add(time.Second))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE severity='warning' AND trigger_evidence->>'top_failure_code'='unknown'") != 1 || f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE attempts=0 AND status='queued'") != 2 {
		t.Fatal("uncontrolled failure code or missing muted delivery")
	}
	for i := range 40 {
		f.fx.Task(t, util.UUIDToString(f.agent), testutil.Cols{"runtime_id": f.runtime, "status": "completed", "completed_at": now.Add(time.Duration(3+i%2*15) * time.Minute)})
	}
	scanMonitor(t, f, AdminAlertFailureRate, now.Add(31*time.Minute))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE attempts=0 AND status='suppressed'") != 3 {
		t.Fatal("muted incident was not suppressed with its recovery and escalation")
	}
}

func TestAdminAlertLongOfflineCacheRecoveryDoesNotReplayStaleClock(t *testing.T) {
	f := newAdminAlertFixture(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	f.installation(t, false, now)
	f.fx.Exec(t, "UPDATE installation_daemon_binding SET authenticated_at=$1, last_seen_at=NULL", now.Add(-time.Hour))
	f.fx.Exec(t, "UPDATE agent_runtime SET last_seen_at=$1 WHERE id=$2", now.Add(-40*time.Minute), f.runtime)
	scanMonitor(t, f, AdminAlertInstallationOffline, now)
	f.alerts.Liveness = &alertTestLiveness{ok: true, alive: map[string]bool{util.UUIDToString(f.runtime): true}}
	scanMonitor(t, f, AdminAlertInstallationOffline, now.Add(time.Minute))
	f.alerts.Liveness = &alertTestLiveness{ok: true}
	scanMonitor(t, f, AdminAlertInstallationOffline, now.Add(3*time.Minute))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE condition_active") != 0 {
		t.Fatal("replayed pre-recovery heartbeat")
	}
	scanMonitor(t, f, AdminAlertInstallationOffline, now.Add(31*time.Minute))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert") != 2 {
		t.Fatal("did not reopen after a new threshold elapsed")
	}
}

func TestAdminAlertCapacityRecoveryRequiresCurrentAuthorityAndClock(t *testing.T) {
	f := newAdminAlertFixture(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	_, work := f.installation(t, false, now)
	f.fx.Exec(t, "UPDATE agent_task_queue SET status='completed',completed_at=now() WHERE id=$1", work)
	queue := f.task(t, "queued")
	f.fx.Exec(t, "UPDATE daemon_token SET expires_at=$1 WHERE installation_binding_id IS NOT NULL", now.Add(-time.Minute))
	f.fx.Exec(t, "UPDATE agent_runtime SET last_seen_at=$1 WHERE id=$2", now, f.runtime)
	scanMonitor(t, f, AdminAlertCapacityShortage, now)
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE condition_active AND trigger_evidence->>'reason'='permission_unavailable'") != 1 {
		t.Fatal("expired binding counted as available")
	}
	f.fx.Exec(t, "UPDATE daemon_token SET expires_at=$1 WHERE installation_binding_id IS NOT NULL", now.Add(time.Hour))
	f.fx.Exec(t, "UPDATE agent_task_queue SET queued_at=$2 WHERE id=$1", queue, now.Add(time.Hour))
	scanMonitor(t, f, AdminAlertCapacityShortage, now.Add(time.Second))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE condition_active") != 1 {
		t.Fatal("future queue timestamp proved recovery")
	}
}

func TestAdminAlertRatePromotionKeepsFirstSample(t *testing.T) {
	f := adminAlertEscalationFixture(t)
	f.alerts.notifyAggregates = true
	now := time.Now().UTC().Truncate(time.Microsecond)
	for i := range 30 {
		status := "failed"
		at := now.Add(-time.Minute)
		if i >= 4 && i < 20 {
			status = "completed"
		}
		if i >= 20 {
			at = now.Add(time.Second)
		}
		f.fx.Task(t, util.UUIDToString(f.agent), testutil.Cols{"runtime_id": f.runtime, "status": status, "completed_at": at})
	}
	scanMonitor(t, f, AdminAlertFailureRate, now)
	scanMonitor(t, f, AdminAlertFailureRate, now.Add(2*time.Second))
	scanMonitor(t, f, AdminAlertFailureRate, now.Add(3*time.Second))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE severity='critical' AND trigger_evidence->>'total'='20' AND trigger_evidence->'critical_window'->>'failed'='14' AND version=2") != 1 || f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery") != 2 {
		t.Fatal("rate promotion lost opening evidence or enqueued a second delivery")
	}
}

func TestAdminAlertMalformedMonitoringSnapshot(t *testing.T) {
	alert := db.AdminAlert{Rule: AdminAlertFailureRate, FirstSeenAt: cancellationTimestamp(time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC))}
	for _, v := range []string{
		`{"total":20,"failed":21,"window_from":"2027-01-02T09:45:00Z","window_to":"2027-01-02T10:00:00Z"}`,
		`{"total":20,"failed":5,"window_from":"2027-01-02T09:45:00Z","window_to":"2027-01-02T10:10:00Z"}`,
		`{"total":20,"failed":5,"previous_failed":1,"previous_total":0,"window_from":"2027-01-02T09:45:00Z","window_to":"2027-01-02T10:00:00Z"}`,
	} {
		alert.TriggerEvidence = []byte(v)
		if AdminAlertTriggerEvidence(alert) != nil {
			t.Fatal("invalid evidence could break a whole alert page")
		}
	}
}

func TestAdminAlertAggregateNotificationOptIn(t *testing.T) {
	for _, v := range []string{"", "true", "1", "false"} {
		s := &AdminAlertService{}
		if _, _, err := s.StartDeliveries(t.Context(), func(key string) string {
			if key == "MULTICA_ADMIN_ALERT_NOTIFY_AGGREGATES" {
				return v
			}
			return ""
		}, nil); err != nil || s.AggregateNotificationsEnabled() != (v == "true") {
			t.Fatal("aggregate delivery must be explicit", v, err)
		}
	}
}
