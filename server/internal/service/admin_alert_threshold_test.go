package service

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestAdminAlertThresholdDefaultsAndBounds(t *testing.T) {
	for _, tc := range []struct {
		raw     string
		want    int32
		invalid bool
	}{
		{"", 60, false}, {" 7 ", 7, false}, {"1", 1, false}, {"43200", 43200, false}, {"0", 60, true}, {"43201", 60, true}, {"x", 60, true},
	} {
		t.Setenv("MULTICA_ADMIN_ALERT_RUN_MINUTES", tc.raw)
		if got := AdminAlertRunThreshold(); got.Minutes != tc.want || got.Invalid != tc.invalid {
			t.Fatalf("threshold = %+v", got)
		}
	}
	t.Setenv("MULTICA_ADMIN_ALERT_QUEUE_MINUTES", "")
	if AdminAlertQueueMinutes() != 5 {
		t.Fatal("queue default changed")
	}
	t.Setenv("MULTICA_ADMIN_ALERT_QUEUE_MINUTES", "17")
	if AdminAlertQueueMinutes() != 17 {
		t.Fatal("queue configuration ignored")
	}
}

func TestAdminAlertRunTimeoutEvidenceAndRecovery(t *testing.T) {
	t.Setenv("MULTICA_ADMIN_ALERT_RUN_MINUTES", "12")
	f := adminAlertDeliveryFixture(t)
	id := f.task(t, "running")
	now := time.Now().UTC().Truncate(time.Microsecond)
	f.alerts.Now = func() time.Time { return now }
	scan := func() {
		t.Helper()
		if err := f.alerts.ScanRule(t.Context(), AdminAlertRunTimeout); err != nil {
			t.Fatal(err)
		}
		now = now.Add(time.Second)
	}
	f.fx.Exec(t, "UPDATE agent_task_queue SET created_at=$2,started_at=$3 WHERE id=$1", id, now.Add(-60*24*time.Hour), now.Add(-12*time.Minute))
	scan()
	scan()
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE rule='run_timeout' AND status='open' AND subject_id=$1 AND severity='warning'", id) != 1 {
		t.Fatal("missing or duplicated timeout at configured boundary")
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE rule='run_timeout' AND event='opened'") != 1 {
		t.Fatal("timeout delivery was not deduplicated")
	}
	for _, clock := range []any{nil, now.Add(10 * time.Minute)} {
		f.fx.Exec(t, "UPDATE agent_task_queue SET started_at=$2 WHERE id=$1", id, clock)
		scan()
		rows, err := f.alerts.DetectorHealth(t.Context(), f.org)
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for _, row := range rows {
			if row.Rule == AdminAlertRunTimeout && row.SourceState == "unknown" && row.UnknownCount == 1 {
				found = true
			}
		}
		if !found || f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE status='open' AND condition_active") != 1 {
			t.Fatal("invalid clock was misread as recovery")
		}
	}
	f.fx.Exec(t, "UPDATE agent_task_queue SET status='cancelled',completed_at=$2 WHERE id=$1", id, now)
	scan()
	scan()
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE status='resolved' AND resolution_code='run_left' AND NOT condition_active") != 1 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE event='recovered'") != 1 {
		t.Fatal("expected exactly one server condition recovery")
	}
}

func TestAdminAlertRunTimeoutBoundedCycle(t *testing.T) {
	t.Setenv("MULTICA_ADMIN_ALERT_RUN_MINUTES", "60")
	f := newAdminAlertFixture(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	f.alerts.Now = func() time.Time { return now }
	for i := 0; i <= adminAlertBatchSize; i++ {
		id := f.task(t, "running")
		f.fx.Exec(t, "UPDATE agent_task_queue SET created_at=$2,started_at=$3 WHERE id=$1", id, now.Add(-3*time.Hour), now.Add(-2*time.Hour))
	}
	for _, n := range []int{adminAlertBatchSize, adminAlertBatchSize + 1} {
		if err := f.alerts.ScanRule(t.Context(), AdminAlertRunTimeout); err != nil {
			t.Fatal(err)
		}
		if got := f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE rule='run_timeout'"); int(got) != n {
			t.Fatalf("got %d, expected %d", got, n)
		}
		now = now.Add(time.Second)
	}
}

func TestAdminAlertThresholdChangeIsAtomicAndScoped(t *testing.T) {
	t.Setenv("MULTICA_ADMIN_ALERT_QUEUE_MINUTES", "7")
	t.Setenv("MULTICA_ADMIN_ALERT_RUN_MINUTES", "bad")
	f := newAdminAlertFixture(t)
	ops := f.user(t, PlatformRoleOps)
	ctx := adminTestContext(ops, 1)
	change := AdminAlertThresholdChangeParams{
		OrganizationID: f.org, IdempotencyKey: randomAccountKey(), ExpectedVersion: 1,
		QueueMinutes: 1, RunMinutes: 43200, Reason: "  Weekend maintenance  ", RequestID: uuid.NewString(),
	}
	initial, err := LoadAdminAlertThresholds(ctx, f.svc.Queries, f.org)
	if err != nil || initial.Version != 1 || initial.Source != "deployment" || initial.Queue.Minutes != 7 ||
		initial.Run.Minutes != 60 || !initial.Run.Invalid {
		t.Fatalf("unexpected initial thresholds %+v: %v", initial, err)
	}
	foreign := change
	foreign.OrganizationID = randomAccountKey()
	_, err = f.svc.ChangeAlertThresholds(ctx, foreign)
	assertPlatformAdminError(t, err, "admin_scope_forbidden")
	for _, role := range []string{PlatformRoleOnCall, PlatformRoleUsers, PlatformRoleResources, PlatformRoleAuditor, PlatformRoleObserver} {
		_, err := f.svc.ChangeAlertThresholds(adminTestContext(f.user(t, role), 1), change)
		assertPlatformAdminError(t, err, "admin_forbidden")
	}
	for _, pair := range [][2]int32{{0, 1}, {1, -1}, {43201, 1}, {1, 43201}} {
		bad := change
		bad.QueueMinutes, bad.RunMinutes = pair[0], pair[1]
		_, err := f.svc.ChangeAlertThresholds(ctx, bad)
		assertPlatformAdminError(t, err, "invalid_request")
	}
	rollback := NewPlatformAdminService(f.svc.Queries, platformAdminFailAuditStarter{f.pool})
	if _, err := rollback.ChangeAlertThresholds(ctx, change); err == nil || !strings.Contains(err.Error(), "audit persistence failed") {
		t.Fatalf("expected audit failure: %v", err)
	}
	before, err := LoadAdminAlertThresholds(ctx, f.svc.Queries, f.org)
	if err != nil || before != initial || f.fx.Count(t, "SELECT count(*) FROM admin_operation") != 0 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_detector_state") != 0 {
		t.Fatal("unauthorized, invalid or rolled back mutation persisted", err)
	}
	op, err := f.svc.ChangeAlertThresholds(ctx, change)
	if err != nil || op.State != "succeeded" || !op.AppliedAt.Valid || op.TargetID != f.org || op.ActorID != ops {
		t.Fatal("missing threshold receipt", err)
	}
	t.Setenv("MULTICA_ADMIN_ALERT_QUEUE_MINUTES", "999")
	got, err := LoadAdminAlertThresholds(ctx, f.svc.Queries, f.org)
	if err != nil || got.Source != "organization" || got.Queue.Minutes != 1 || got.Run.Minutes != 43200 ||
		got.Version != 2 || got.Run.Invalid || got.Queue.Invalid {
		t.Fatalf("unexpected override %+v: %v", got, err)
	}
	if _, err := LoadAdminAlertThresholds(ctx, f.svc.Queries, foreign.OrganizationID); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("missing organization inherited unrelated thresholds", err)
	}
	change.RequestID = uuid.NewString()
	replayed, err := f.svc.ChangeAlertThresholds(ctx, change)
	if err != nil || replayed.ID != op.ID || f.fx.Count(t, `
		SELECT count(*) FROM admin_audit_event
		WHERE operation_id=$1 AND action='alert.thresholds' AND phase='applied'
		AND reason='Weekend maintenance' AND actor_user_id=$2
		AND before_state='{"version":"1","queue_minutes":7,"run_minutes":60,"offline_minutes":30}'::jsonb
		AND after_state='{"version":"2","queue_minutes":1,"run_minutes":43200,"offline_minutes":30}'::jsonb`, op.ID, ops) != 1 {
		t.Fatal("missing or duplicate audit snapshot on replay", err)
	}
	other := change
	other.QueueMinutes++
	_, err = f.svc.ChangeAlertThresholds(ctx, other)
	assertPlatformAdminError(t, err, "idempotency_conflict")
	f.fx.Exec(t, "UPDATE platform_role_binding SET role='on_call' WHERE user_id=$1", ops)
	_, err = f.svc.ChangeAlertThresholds(ctx, change)
	assertPlatformAdminError(t, err, "admin_forbidden")
}

func TestAdminAlertThresholdConcurrentWriters(t *testing.T) {
	f := newAdminAlertFixture(t)
	type result struct {
		op     db.AdminOperation
		err    error
		params AdminAlertThresholdChangeParams
	}
	done := make(chan result, 2)
	start := make(chan struct{})
	for i, actor := range []pgtype.UUID{f.actor, f.user(t, PlatformRoleOps)} {
		go func() {
			p := AdminAlertThresholdChangeParams{OrganizationID: f.org, IdempotencyKey: randomAccountKey(), ExpectedVersion: 1,
				QueueMinutes: int32(i + 2), RunMinutes: int32(i + 20), Reason: "Incident response", RequestID: uuid.NewString()}
			<-start
			op, err := f.svc.ChangeAlertThresholds(adminTestContext(actor, 1), p)
			done <- result{op, err, p}
		}()
	}
	close(start)
	winner, loser := <-done, <-done
	if winner.err != nil {
		winner, loser = loser, winner
	}
	if winner.err != nil || winner.op.State != "succeeded" || loser.op.State != "failed" || loser.op.AppliedAt.Valid {
		t.Fatalf("expected one success and one durable failure: %v / %v", winner.err, loser.err)
	}
	assertPlatformAdminError(t, loser.err, "alert_thresholds_conflict")
	ctx := adminTestContext(loser.op.ActorID, 1)
	replayed, err := f.svc.ChangeAlertThresholds(ctx, loser.params)
	assertPlatformAdminError(t, err, "alert_thresholds_conflict")
	if replayed.ID != loser.op.ID || f.fx.Count(t, "SELECT count(*) FROM admin_audit_event WHERE operation_id=$1 AND phase='failed' AND before_state=after_state", loser.op.ID) != 1 {
		t.Fatal("conflict replay changed receipt or audit")
	}
	got, err := LoadAdminAlertThresholds(ctx, f.svc.Queries, f.org)
	if err != nil || got.Version != 2 || got.Queue.Minutes != winner.params.QueueMinutes || got.Run.Minutes != winner.params.RunMinutes {
		t.Fatal("conflicting write replaced part of the winner", err)
	}
}

func TestAdminAlertThresholdChangeFencesInFlightScans(t *testing.T) {
	t.Setenv("MULTICA_ADMIN_ALERT_QUEUE_MINUTES", "5")
	t.Setenv("MULTICA_ADMIN_ALERT_RUN_MINUTES", "60")
	f := adminAlertDeliveryFixture(t)
	queued, observed, running := f.task(t, "queued"), f.task(t, "queued"), f.task(t, "running")
	now := time.Now().UTC().Truncate(time.Microsecond)
	f.alerts.Now = func() time.Time { return now }
	f.fx.Exec(t, "UPDATE agent_task_queue SET queued_at=$2,queued_at_source='transition' WHERE id=$1", queued, now.Add(-10*time.Minute))
	f.fx.Exec(t, "UPDATE agent_task_queue SET queued_at=$2,queued_at_source='observation' WHERE id=$1", observed, now.Add(-10*time.Minute))
	f.fx.Exec(t, "UPDATE agent_task_queue SET started_at=$2,created_at=$2 WHERE id=$1", running, now.Add(-45*time.Minute))
	ctx := adminTestContext(f.actor, 1)
	set := func(version int64, queue, run int32) {
		t.Helper()
		if _, err := f.svc.ChangeAlertThresholds(ctx, AdminAlertThresholdChangeParams{OrganizationID: f.org, IdempotencyKey: randomAccountKey(), ExpectedVersion: version,
			QueueMinutes: queue, RunMinutes: run, Reason: "Set timeouts", RequestID: uuid.NewString()}); err != nil {
			t.Fatal(err)
		}
	}
	scan := func() {
		t.Helper()
		for _, rule := range []string{AdminAlertQueueTimeout, AdminAlertRunTimeout} {
			if err := f.alerts.ScanRule(ctx, rule); err != nil {
				t.Fatal(err)
			}
		}
		now = now.Add(time.Second)
	}
	// Pause between reading candidates with the old policy and applying them.
	reached, resume := make(chan struct{}), make(chan struct{})
	f.alerts.TxStarter = platformAdminPausedStarter{f.pool, reached, resume}
	done := make(chan error, 1)
	go func() { done <- f.alerts.ScanRule(ctx, AdminAlertQueueTimeout) }()
	select {
	case <-reached:
	case <-time.After(5 * time.Second):
		close(resume)
		t.Fatal("scan did not reach the transaction boundary")
	}
	func() { defer close(resume); set(1, 11, 45) }()
	if err := <-done; err != nil || f.fx.Count(t, "SELECT count(*) FROM admin_alert") != 0 {
		t.Fatal("stale queue observations survived a rule change", err)
	}
	f.alerts.TxStarter = f.pool
	scan()
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE rule='run_timeout' AND condition_active") != 1 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE rule='queue_timeout'") != 0 {
		t.Fatal("new timeout boundaries ignored")
	}
	set(2, 10, 46)
	scan()
	scan()
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE rule='queue_timeout' AND condition_active") != 2 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE rule='run_timeout' AND resolution_code='run_below_threshold'") != 1 {
		t.Fatal("queue boundary or run recovery missing")
	}
	set(3, 11, 46)
	scan()
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE subject_id=$1 AND resolution_code='queue_below_threshold'", queued) != 1 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE subject_id=$1 AND condition_active", observed) != 1 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE event='opened'") != 3 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE event='recovered'") != 2 {
		t.Fatal("a lower bound cannot establish recovery, and each verified transition must notify only once")
	}
}
