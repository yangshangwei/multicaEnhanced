package service

import (
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestAdminInboxReviewSerializesShiftsAndRechecksAuthority(t *testing.T) {
	f := newPlatformAdminFixture(t)
	first, second := f.user(t, PlatformRoleOnCall), f.user(t, PlatformRoleOps)
	id := util.MustParseUUID(f.fx.Insert(t, "admin_operation", testutil.Cols{
		"organization_id": f.org, "actor_kind": "user", "actor_id": first, "actor_auth_version": 1,
		"kind": "task.cancel", "target_kind": "task", "target_id": uuid.NewString(),
		"idempotency_key": uuid.NewString(), "payload_hash": "fixture", "reason": "Cancellation request",
		"state": "applied", "confirmation": "pending",
	}))
	claim := AdminInboxReviewParams{OrganizationID: f.org, OperationID: id, IdempotencyKey: randomAccountKey(), ExpectedVersion: 1, Action: "claim", Reason: "Start investigation", RequestID: uuid.NewString()}
	rollback := NewPlatformAdminService(f.svc.Queries, platformAdminFailAuditStarter{f.pool})
	if _, err := rollback.ReviewInboxOperation(adminTestContext(first, 1), claim); err == nil || !strings.Contains(err.Error(), "audit persistence failed") {
		t.Fatalf("expected audit rollback: %v", err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_operation WHERE target_id=$1", id) != 0 {
		t.Fatal("review survived audit failure")
	}
	type outcome struct {
		op  db.AdminOperation
		err error
	}
	start := make(chan struct{})
	done := make(chan outcome, 2)
	for _, actor := range []pgtype.UUID{first, second} {
		go func() {
			<-start
			op, err := f.svc.ReviewInboxOperation(adminTestContext(actor, 1), claim)
			done <- outcome{op, err}
		}()
	}
	close(start)
	var winner, loser db.AdminOperation
	for range 2 {
		received := <-done
		if received.err == nil {
			winner = received.op
		} else {
			assertPlatformAdminError(t, received.err, "operation_review_conflict")
			loser = received.op
		}
	}
	if !winner.ID.Valid || !loser.ID.Valid || winner.State != "succeeded" || loser.State != "failed" || winner.ActorID == loser.ActorID {
		t.Fatal("two simultaneous shifts did not resolve to one owner and one durable conflict")
	}
	failed, err := f.svc.FindOperationByKey(adminTestContext(loser.ActorID, 1), f.org, claim.IdempotencyKey)
	if err != nil || failed.ID != loser.ID {
		t.Fatalf("failed receipt not recoverable: %v", err)
	}
	handoff := claim
	handoff.IdempotencyKey = randomAccountKey()
	handoff.ExpectedReviewID = winner.ID
	handoff.Action = "handoff"
	_, err = f.svc.ReviewInboxOperation(adminTestContext(loser.ActorID, 1), handoff)
	assertPlatformAdminError(t, err, "operation_review_conflict")

	// Simulate a downgrade between handler authorization and the transaction,
	// then verify that even a replay cannot bypass the new permissions.
	ctx := adminTestContext(winner.ActorID, 1)
	if _, err = f.svc.AuthorizeAction(ctx, PlatformActionReview); err != nil {
		t.Fatal(err)
	}
	reached, resume := make(chan struct{}), make(chan struct{})
	delayed := NewPlatformAdminService(f.svc.Queries, platformAdminPausedStarter{f.pool, reached, resume})
	completed := make(chan error, 1)
	go func() { _, err := delayed.ReviewInboxOperation(ctx, handoff); completed <- err }()
	select {
	case <-reached:
	case <-time.After(5 * time.Second):
		close(resume)
		t.Fatal("did not reach transaction")
	}
	f.fx.Exec(t, "UPDATE platform_role_binding SET role='platform_observer' WHERE user_id=$1", winner.ActorID)
	close(resume)
	assertPlatformAdminError(t, <-completed, "admin_forbidden")
	_, err = f.svc.ReviewInboxOperation(ctx, claim)
	assertPlatformAdminError(t, err, "admin_forbidden")
	if f.fx.Count(t, "SELECT count(*) FROM admin_audit_event WHERE target_id=$1", id) != 3 {
		t.Fatal("expected one successful claim and the two rejected conflicting writes")
	}
}
