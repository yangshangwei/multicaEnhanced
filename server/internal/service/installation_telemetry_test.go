package service

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestInstallationTelemetryHistoryEvidence(t *testing.T) {
	now := time.Date(2027, 1, 2, 12, 4, 30, 0, time.UTC)
	stamp := func(d time.Duration) pgtype.Timestamptz { return pgtype.Timestamptz{Time: now.Add(d), Valid: true} }
	type evidence = db.ListInstallationTelemetryEvidenceRow
	known := evidence{Authorized: true, AuthenticatedAt: stamp(-time.Hour), HeartbeatAt: stamp(-150 * time.Second)}
	recent := known
	recent.HeartbeatAt = stamp(-149 * time.Second)
	missing := known
	missing.HeartbeatAt = pgtype.Timestamptz{}
	oldEpoch := known
	oldEpoch.AuthenticatedAt = stamp(-90 * time.Second)
	future := known
	future.HeartbeatAt = stamp(time.Second)
	conflict := known
	conflict.RuntimeSeenAt = stamp(-time.Second)
	disabled := recent
	_, disabledEmails := auth.TemporarilyDisabledUsers()
	disabled.PrincipalEmail = disabledEmails[0]
	for _, tc := range []struct {
		name     string
		rows     []evidence
		complete bool
		want     string
	}{
		{"never", []evidence{missing}, true, "unknown"},
		{"old epoch", []evidence{oldEpoch}, true, "unknown"},
		{"revoked", []evidence{{}}, true, "unknown"},
		{"temporarily disabled", []evidence{disabled}, true, "unknown"},
		{"future", []evidence{future}, true, "unknown"},
		{"unverified registration", []evidence{conflict}, true, "unknown"},
		{"boundary", []evidence{known}, true, "unreachable"},
		{"valid", []evidence{recent}, true, "reachable"},
		{"lost batch", []evidence{known}, false, "unknown"},
		{"incomplete binding", []evidence{known, missing}, true, "unknown"},
		{"another current binding", []evidence{known, missing, recent}, false, "reachable"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, _ := classifyInstallationTelemetry(tc.rows, now, now, tc.complete, false, nil, true)
			if got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestInstallationTelemetryConfigAndReplicaWatermarks(t *testing.T) {
	cfg := map[string]string{"MULTICA_INSTALLATION_RESOURCES_ENABLED": "true"}
	newObserver := func() (*InstallationTelemetry, error) {
		return NewInstallationTelemetry(nil, nil, uuid.NewString(), nil, func(key string) string { return cfg[key] })
	}
	if s, err := newObserver(); err != nil || s != nil || s.ResourcesEnabled() {
		t.Fatal("resource switch enabled history")
	}
	cfg["MULTICA_INSTALLATION_TELEMETRY_ENABLED"] = "true"
	cfg["MULTICA_INSTALLATION_TELEMETRY_REPLICA_ID"] = "first"
	for _, bad := range []string{"", "second", "first,first", "first,", "first,unstable receiver"} {
		cfg["MULTICA_INSTALLATION_TELEMETRY_REPLICAS"] = bad
		if s, err := newObserver(); err == nil || s != nil {
			t.Fatalf("accepted invalid receivers %q", bad)
		}
	}
	cfg["MULTICA_INSTALLATION_TELEMETRY_REPLICAS"] = "second,first"
	s, err := newObserver()
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2027, 1, 2, 12, 3, 20, 0, time.UTC)
	stamp := func(seconds int) pgtype.Timestamptz {
		return pgtype.Timestamptz{Time: now.Add(time.Duration(seconds) * time.Second), Valid: true}
	}
	receivers := []db.InstallationTelemetryReceiver{
		{ReplicaID: "first", ExpectedReplicas: s.replicas, ContinuousSince: stamp(-200), ReceivedThrough: stamp(-1)},
		{ReplicaID: "second", ExpectedReplicas: s.replicas, ContinuousSince: stamp(-180), ReceivedThrough: stamp(-4)},
	}
	if cutoff, ok := s.coverage(receivers, now); !ok || !cutoff.Equal(stamp(-4).Time) {
		t.Fatal("not aligned on the slowest receiver")
	}
	if _, ok := s.coverage(receivers[:1], now); ok {
		t.Fatal("missing receiver established coverage")
	}
	if _, ok := s.coverage(receivers, now.Add(10*time.Second)); ok {
		t.Fatal("stale receiver established coverage")
	}
	receivers[1].ContinuousSince = stamp(-151)
	if _, ok := s.coverage(receivers, now); ok {
		t.Fatal("receiver after restart has not covered the entire window")
	}
	receivers[1].ContinuousSince = stamp(-180)
	receivers[1].ExpectedReplicas = []string{"second"}
	if _, ok := s.coverage(receivers, now); ok {
		t.Fatal("conflicting receiver sets established coverage")
	}
}

func telemetryFixture(t *testing.T) (*adminAlertFixture, *InstallationTelemetry, *InstallationTelemetry) {
	t.Helper()
	f := newAdminAlertFixture(t)
	for _, table := range []string{"installation_telemetry_state", "installation_telemetry_receiver", "installation_telemetry_heartbeat", "installation_telemetry_retirement", "installation_telemetry"} {
		f.fx.Exec(t, "CREATE TABLE "+pgx.Identifier{table}.Sanitize()+" (LIKE "+pgx.Identifier{"public", table}.Sanitize()+" INCLUDING ALL)")
	}
	newReceiver := func(replica string) *InstallationTelemetry {
		config := map[string]string{
			"MULTICA_INSTALLATION_TELEMETRY_ENABLED":    "true",
			"MULTICA_INSTALLATION_TELEMETRY_REPLICA_ID": replica,
			"MULTICA_INSTALLATION_TELEMETRY_REPLICAS":   "a,b",
			"MULTICA_INSTALLATION_RESOURCES_ENABLED":    "true",
		}
		s, err := NewInstallationTelemetry(f.svc.Queries, f.pool, f.alerts.DeploymentID, nil, func(key string) string { return config[key] })
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	return f, newReceiver("a"), newReceiver("b")
}

func telemetrySource(t *testing.T, f *adminAlertFixture, id pgtype.UUID) (context.Context, db.AgentRuntime) {
	t.Helper()
	rt, err := f.svc.Queries.GetAgentRuntime(t.Context(), f.runtime)
	if err != nil {
		t.Fatal(err)
	}
	var binding string
	f.fx.QueryRow(t, "SELECT id FROM installation_daemon_binding WHERE installation_id=$1", id).Scan(&binding)
	source := auth.PasswordSession{Kind: "daemon_token", BindingID: binding, BindingEpoch: 1, UserID: util.UUIDToString(f.actor), Version: 1, WorkspaceID: util.UUIDToString(f.workspace), DaemonID: rt.DaemonID.String}
	return auth.WithPasswordSession(t.Context(), source), rt
}

// The integration scan owns a real PostgreSQL minute. Leave enough time
// for the two contenders to exercise the same minute even on a slow runner.
func startTelemetryScan(t *testing.T, f *adminAlertFixture) {
	t.Helper()
	var remaining float64
	f.fx.QueryRow(t, "SELECT 60-extract(second FROM statement_timestamp())::float8").Scan(&remaining)
	if remaining < 2 {
		time.Sleep(time.Duration(remaining*float64(time.Second)) + time.Millisecond)
	}
}

func TestInstallationTelemetryCoalescesAuthorizedReceipts(t *testing.T) {
	f, a, b := telemetryFixture(t)
	id, _ := f.installation(t, false, time.Now())
	ctx, rt := telemetrySource(t, f, id)
	f.fx.Exec(t, "UPDATE managed_installation SET admission='stopped',client_seen_at=now() WHERE id=$1", id)
	if a.ObserveHeartbeat(t.Context(), rt) != nil || len(a.pending) != 0 {
		t.Fatal("legacy runtime produced evidence")
	}
	foreign := rt
	foreign.OwnerID = pgtype.UUID{Bytes: uuid.New(), Valid: true}
	if a.ObserveHeartbeat(ctx, foreign) != nil || len(a.pending) != 0 {
		t.Fatal("unrelated principal produced evidence")
	}
	var wg sync.WaitGroup
	for i := range 32 {
		wg.Go(func() {
			s := a
			if i%2 == 0 {
				s = b
			}
			if s.ObserveHeartbeat(ctx, rt) == nil {
				t.Error("missing resource capability")
			}
		})
	}
	wg.Wait()
	for _, s := range []*InstallationTelemetry{a, b} {
		if len(s.pending) != 1 {
			t.Fatal("duplicate receipt")
		}
		wg.Go(func() {
			if _, err := s.flush(ctx); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if f.fx.Count(t, "SELECT count(*) FROM installation_telemetry_heartbeat") != 1 {
		t.Fatal("duplicate persisted heartbeat")
	}
	if f.fx.Count(t, "SELECT count(*) FROM installation_daemon_binding WHERE last_seen_at<now()-interval '5 minutes'") != 1 ||
		f.fx.Count(t, "SELECT count(*) FROM agent_runtime WHERE id=$1 AND last_seen_at<now()-interval '5 minutes'", f.runtime) != 1 {
		t.Fatal("observer modified current evidence")
	}
	startTelemetryScan(t, f)
	for _, s := range []*InstallationTelemetry{a, b} {
		wg.Go(func() {
			if more, err := s.scanBatch(t.Context(), f.org); err != nil || more {
				t.Errorf("scan more=%v err=%v", more, err)
			}
		})
	}
	wg.Wait()
	if f.fx.Count(t, "SELECT count(*) FROM installation_telemetry WHERE installation_id=$1 AND status='reachable'", id) != 1 {
		t.Fatal("expected a single positive observation while stopped")
	}
	window, err := a.queries.GetInstallationTelemetryWindow(t.Context(), db.GetInstallationTelemetryWindowParams{
		OrganizationID: f.org, DeploymentID: a.deployment, InstallationID: id,
	})
	if err != nil || !window.MonitoringStartedAt.Valid || window.RetiredAt.Valid {
		t.Fatal("invalid observation boundaries", err)
	}
}

func TestInstallationTelemetryDelayedBatchAndRevocation(t *testing.T) {
	f, a, b := telemetryFixture(t)
	id, _ := f.installation(t, false, time.Now())
	ctx, rt := telemetrySource(t, f, id)
	a.ObserveHeartbeat(ctx, rt)
	f.fx.Exec(t, "UPDATE installation_daemon_binding SET binding_epoch=2")
	f.fx.Exec(t, "UPDATE daemon_token SET installation_binding_epoch=2")
	if _, err := a.flush(ctx); err != nil {
		t.Fatal(err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM installation_telemetry_heartbeat") != 0 {
		t.Fatal("rebound late receipt")
	}
	source, _ := auth.PasswordSessionFromContext(ctx)
	source.BindingEpoch = 2
	newCtx := auth.WithPasswordSession(ctx, source)
	a.ObserveHeartbeat(newCtx, rt)
	if _, err := a.flush(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := b.flush(ctx); err != nil {
		t.Fatal(err)
	}
	assertStatus := func(want string) {
		t.Helper()
		p := db.RecordInstallationTelemetryBatchParams{OrganizationID: f.org, DeploymentID: a.deployment, InstallationIds: []pgtype.UUID{id}, ObservedAt: pgtype.Timestamptz{Time: time.Now(), Valid: true}}
		if err := a.observeBatch(t.Context(), &p); err != nil {
			t.Fatal(err)
		}
		if p.Statuses[0] != want {
			t.Fatalf("got %v %v want %s", p.Statuses, p.Reasons, want)
		}
	}
	assertStatus("reachable")
	f.fx.Exec(t, "UPDATE daemon_token SET expires_at=now()-interval '1 second'")
	assertStatus("unknown")
	f.fx.Exec(t, "UPDATE daemon_token SET expires_at=now()+interval '1 hour'")
	f.fx.Exec(t, "UPDATE installation_daemon_binding SET state='revoked'")
	assertStatus("unknown")
	f.fx.Exec(t, "UPDATE managed_installation SET lifecycle='retired' WHERE id=$1", id)
	startTelemetryScan(t, f)
	if _, err := a.scanBatch(ctx, f.org); err != nil {
		t.Fatal(err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM installation_telemetry_retirement WHERE installation_id=$1", id) != 1 ||
		f.fx.Count(t, "SELECT count(*) FROM installation_telemetry WHERE installation_id=$1", id) != 0 {
		t.Fatal("retired terminal was sampled or lost its boundary")
	}
}

func TestInstallationTelemetryReceiverLossBreaksContinuity(t *testing.T) {
	f, a, b := telemetryFixture(t)
	id, _ := f.installation(t, false, time.Now())
	ctx, rt := telemetrySource(t, f, id)
	a.ObserveHeartbeat(ctx, rt)
	for _, s := range []*InstallationTelemetry{a, b} {
		if _, err := s.flush(ctx); err != nil {
			t.Fatal(err)
		}
	}
	f.fx.Exec(t, "UPDATE installation_telemetry_receiver SET continuous_since=now()-interval '1 hour'")
	f.fx.Exec(t, "UPDATE installation_daemon_binding SET authenticated_at=now()-interval '1 hour'")
	f.fx.Exec(t, "UPDATE installation_telemetry_heartbeat SET heartbeat_at=now()-interval '6 minutes'")
	observed := time.Now()
	f.fx.Exec(t, "UPDATE installation_telemetry_receiver SET received_through=$1", observed)
	check := func(liveness AdminAlertLiveness, want string) {
		t.Helper()
		a.liveness = liveness
		p := db.RecordInstallationTelemetryBatchParams{OrganizationID: f.org, DeploymentID: a.deployment, InstallationIds: []pgtype.UUID{id}, ObservedAt: pgtype.Timestamptz{Time: observed, Valid: true}}
		if err := a.observeBatch(ctx, &p); err != nil {
			t.Fatal(err)
		}
		if p.Reasons[0] != want {
			t.Fatalf("got %s, want %s", p.Reasons[0], want)
		}
	}
	check(&alertTestLiveness{ok: false}, "liveness_unavailable")
	check(&alertTestLiveness{ok: true, alive: map[string]bool{util.UUIDToString(rt.ID): true}}, "conflicting_evidence")
	check(nil, "heartbeat_stale")
	// The second receiver could not publish this batch. A later successful
	// flush must not erase the interruption, even if it is only seconds long.
	b.ObserveHeartbeat(ctx, rt)
	f.fx.Exec(t, "ALTER TABLE installation_telemetry_heartbeat ADD CONSTRAINT fail_new_receipts CHECK (false) NOT VALID")
	if _, err := b.flush(ctx); err == nil {
		t.Fatal("failure injection did not block flush")
	}
	f.fx.Exec(t, "ALTER TABLE installation_telemetry_heartbeat DROP CONSTRAINT fail_new_receipts")
	if _, err := b.flush(ctx); err != nil {
		t.Fatal(err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM installation_telemetry_receiver WHERE continuous_since=received_through AND replica_id='b'") != 1 {
		t.Fatal("dropped batch counted as covered")
	}
	startTelemetryScan(t, f)
	if _, err := a.scanBatch(ctx, f.org); err != nil {
		t.Fatal(err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM installation_telemetry WHERE installation_id=$1 AND status='unknown' AND reason='monitoring_incomplete'", id) != 1 {
		t.Fatal("dropped batch reported as offline")
	}
}

func TestInstallationTelemetryBoundedScan(t *testing.T) {
	f, a, b := telemetryFixture(t)
	for range telemetryPageSize + 1 {
		f.fx.Insert(t, "managed_installation", testutil.Cols{"organization_id": f.org, "deployment_id": f.alerts.DeploymentID, "public_key": make([]byte, 32), "key_fingerprint": auth.HashToken(uuid.NewString()), "created_at": time.Now().Add(-time.Hour)})
	}
	if _, err := a.flush(t.Context()); err != nil {
		t.Fatal(err)
	}
	startTelemetryScan(t, f)
	if more, err := a.scanBatch(t.Context(), f.org); err != nil || !more {
		t.Fatal("expected another page", err)
	}
	if more, err := b.scanBatch(t.Context(), f.org); err != nil || more {
		t.Fatal("second receiver could not resume", err)
	}
	if n := f.fx.Count(t, "SELECT count(*) FROM installation_telemetry WHERE status='unknown' AND reason='no_authorized_binding'"); n != telemetryPageSize+1 {
		t.Fatalf("got %d targets", n)
	}
}

func TestInstallationTelemetryExpiredLeaseRollsBackBatch(t *testing.T) {
	f, a, b := telemetryFixture(t)
	id, _ := f.installation(t, false, time.Now())
	ctx, rt := telemetrySource(t, f, id)
	a.ObserveHeartbeat(ctx, rt)
	if _, err := a.flush(ctx); err != nil {
		t.Fatal(err)
	}
	startTelemetryScan(t, f)
	a.liveness = &alertTestLiveness{ok: true, check: func(context.Context) {
		f.fx.Exec(t, "UPDATE installation_telemetry_state SET lease_until=now()-interval '1 second'")
	}}
	if _, err := a.scanBatch(ctx, f.org); err == nil {
		t.Fatal("stale owner committed its batch")
	}
	if f.fx.Count(t, "SELECT count(*) FROM installation_telemetry") != 0 {
		t.Fatal("partial samples persisted after loss of lease")
	}
	if _, err := b.scanBatch(ctx, f.org); err != nil {
		t.Fatal(err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM installation_telemetry WHERE status='reachable'") != 1 {
		t.Fatal("valid owner did not recover")
	}
}
