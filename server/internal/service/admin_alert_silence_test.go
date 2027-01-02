package service

import (
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestAdminAlertSilenceScopedAtomicChange(t *testing.T) {
	f := newAdminAlertFixture(t)
	actor := f.user(t, PlatformRoleOps)
	ctx := adminTestContext(actor, 1)
	p := AdminAlertSilenceChangeParams{
		OrganizationID: f.org, IdempotencyKey: randomAccountKey(), Rule: AdminAlertQueueTimeout,
		ExpectedVersion: 1, DurationMinutes: 1440, Reason: "  Planned maintenance  ", RequestID: uuid.NewString(),
	}
	foreign := p
	foreign.OrganizationID = randomAccountKey()
	_, err := f.svc.ChangeAlertSilence(ctx, foreign)
	assertPlatformAdminError(t, err, "admin_scope_forbidden")
	for _, role := range []string{PlatformRoleOnCall, PlatformRoleUsers, PlatformRoleResources, PlatformRoleAuditor, PlatformRoleObserver} {
		_, err := f.svc.ChangeAlertSilence(adminTestContext(f.user(t, role), 1), p)
		assertPlatformAdminError(t, err, "admin_forbidden")
	}
	for _, minutes := range []int32{-1, 1441} {
		bad := p
		bad.DurationMinutes = minutes
		_, err := f.svc.ChangeAlertSilence(ctx, bad)
		assertPlatformAdminError(t, err, "invalid_request")
	}
	rollback := NewPlatformAdminService(f.svc.Queries, platformAdminFailAuditStarter{f.pool})
	if _, err := rollback.ChangeAlertSilence(ctx, p); err == nil || !strings.Contains(err.Error(), "audit persistence failed") {
		t.Fatalf("expected audit failure: %v", err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_operation") != 0 || f.fx.Count(t, "SELECT count(*) FROM admin_alert_detector_state") != 0 {
		t.Fatal("rejected or rolled-back write left data behind")
	}
	if err := f.svc.Queries.EnsureAdminAlertDetector(ctx, db.EnsureAdminAlertDetectorParams{OrganizationID: f.org, Rule: p.Rule}); err != nil {
		t.Fatal(err)
	}
	lease, err := f.svc.Queries.LeaseAdminAlertDetector(ctx, db.LeaseAdminAlertDetectorParams{
		OrganizationID: f.org, Rule: p.Rule, LeaseOwner: randomAccountKey(),
		ObservedAt: cancellationTimestamp(time.Now()), LeaseUntil: cancellationTimestamp(time.Now().Add(time.Minute)),
	})
	if err != nil {
		t.Fatal(err)
	}
	op, err := f.svc.ChangeAlertSilence(ctx, p)
	if err != nil || op.State != "succeeded" || !op.AppliedAt.Valid || op.TargetID != f.org || op.ResultCode != "alert_silenced" {
		t.Fatal("missing silence receipt", err)
	}
	if f.fx.Count(t, `SELECT count(*) FROM admin_alert_detector_state WHERE organization_id=$1 AND rule=$2
		AND silence_version=2 AND silenced_until BETWEEN now()+interval '1439 minutes' AND now()+interval '1440 minutes'
		AND version=$3 AND lease_owner=$4 AND lease_until=$5 AND last_started_at=$6`,
		f.org, p.Rule, lease.Version, lease.LeaseOwner, lease.LeaseUntil, lease.LastStartedAt) != 1 {
		t.Fatal("incorrect duration or modified detector lease")
	}
	p.RequestID = uuid.NewString()
	replay, err := f.svc.ChangeAlertSilence(ctx, p)
	if err != nil || replay.ID != op.ID || f.fx.Count(t, `SELECT count(*) FROM admin_audit_event
		WHERE operation_id=$1 AND action='alert.silence' AND phase='applied' AND actor_user_id=$2
		AND reason='Planned maintenance' AND before_state='{"version":"1","rule":"queue_timeout","silenced_until":null}'::jsonb
		AND after_state->>'version'='2' AND after_state->>'silenced_until' IS NOT NULL`, op.ID, actor) != 1 {
		t.Fatal("replay changed the receipt or audit", err)
	}
	other := p
	other.Rule = AdminAlertRunTimeout
	_, err = f.svc.ChangeAlertSilence(ctx, other)
	assertPlatformAdminError(t, err, "idempotency_conflict")
	other = p
	other.DurationMinutes = 0
	_, err = f.svc.ChangeAlertSilence(ctx, other)
	assertPlatformAdminError(t, err, "idempotency_conflict")
	f.fx.Exec(t, "UPDATE platform_role_binding SET role='on_call' WHERE user_id=$1", actor)
	_, err = f.svc.ChangeAlertSilence(ctx, p)
	assertPlatformAdminError(t, err, "admin_forbidden")
}

func TestAdminAlertSilenceConcurrentWritersAndConflictReplay(t *testing.T) {
	f := newAdminAlertFixture(t)
	type result struct {
		op     db.AdminOperation
		err    error
		params AdminAlertSilenceChangeParams
	}
	done := make(chan result, 2)
	start := make(chan struct{})
	for i, actor := range []pgtype.UUID{f.actor, f.user(t, PlatformRoleOps)} {
		go func() {
			p := AdminAlertSilenceChangeParams{OrganizationID: f.org, IdempotencyKey: randomAccountKey(), Rule: AdminAlertRunTimeout,
				ExpectedVersion: 1, DurationMinutes: int32(i + 1), Reason: "Maintenance", RequestID: uuid.NewString()}
			<-start
			op, err := f.svc.ChangeAlertSilence(adminTestContext(actor, 1), p)
			done <- result{op, err, p}
		}()
	}
	close(start)
	winner, loser := <-done, <-done
	if winner.err != nil {
		winner, loser = loser, winner
	}
	if winner.err != nil || winner.op.State != "succeeded" || loser.op.State != "failed" || loser.op.AppliedAt.Valid {
		t.Fatalf("expected one successful and one failed receipt: %v / %v", winner.err, loser.err)
	}
	assertPlatformAdminError(t, loser.err, "alert_silence_conflict")
	replayed, err := f.svc.ChangeAlertSilence(adminTestContext(loser.op.ActorID, 1), loser.params)
	assertPlatformAdminError(t, err, "alert_silence_conflict")
	if replayed.ID != loser.op.ID || f.fx.Count(t, `SELECT count(*) FROM admin_audit_event
		WHERE operation_id=$1 AND phase='failed' AND before_state=after_state AND after_state->>'version'='2'`, loser.op.ID) != 1 {
		t.Fatal("version conflict must preserve both snapshots and its original receipt")
	}
}
