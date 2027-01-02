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

func TestAdminInboxNamedHandover(t *testing.T) {
	f := newPlatformAdminFixture(t)
	sender, recipient := f.user(t, PlatformRoleOps), f.user(t, PlatformRoleOnCall)
	other, observer := f.user(t, PlatformRoleOps), f.user(t, PlatformRoleObserver)
	root := util.MustParseUUID(f.fx.Insert(t, "admin_operation", testutil.Cols{
		"organization_id": f.org, "actor_kind": "user", "actor_id": sender, "actor_auth_version": 1,
		"kind": "task.cancel", "target_kind": "task", "target_id": uuid.NewString(),
		"idempotency_key": uuid.NewString(), "payload_hash": "private", "reason": "Private cancellation reason",
		"state": "applied", "confirmation": "pending",
	}))
	change := func(action string, previous pgtype.UUID) AdminInboxReviewParams {
		return AdminInboxReviewParams{
			OrganizationID: f.org, OperationID: root, ExpectedVersion: 1, ExpectedReviewID: previous,
			IdempotencyKey: randomAccountKey(), Action: action, RequestID: uuid.NewString(), Reason: "Shift change",
		}
	}
	write := func(actor pgtype.UUID, p AdminInboxReviewParams, code string) db.AdminOperation {
		t.Helper()
		op, err := f.svc.ReviewInboxOperation(adminTestContext(actor, 1), p)
		if code == "" {
			if err != nil || op.State != "succeeded" {
				t.Fatalf("%s: result=%s, err=%v", p.Action, op.State, err)
			}
		} else {
			assertPlatformAdminError(t, err, code)
		}
		return op
	}
	claim := write(sender, change("claim", pgtype.UUID{}), "")
	offer := change("offer", claim.ID)
	write(sender, offer, "invalid_request")
	offer.RecipientID, offer.HandoffNote = recipient, "Check the terminal"
	for _, invalid := range []pgtype.UUID{sender, observer, randomAccountKey()} {
		bad := offer
		bad.IdempotencyKey, bad.RecipientID = randomAccountKey(), invalid
		rejected := write(sender, bad, "operation_review_conflict")
		if replay := write(sender, bad, "operation_review_conflict"); replay.ID != rejected.ID ||
			f.fx.Count(t, "SELECT count(*) FROM admin_audit_event WHERE operation_id=$1 AND phase='failed'", rejected.ID) != 1 {
			t.Fatal("a rejected offer must replay its original conflict and single audit event")
		}
	}
	offered := write(sender, offer, "")
	if again := write(sender, offer, ""); again.ID != offered.ID {
		t.Fatal("offer was replayed as a new handover")
	}
	changed := offer
	changed.RecipientID = other
	write(sender, changed, "idempotency_conflict")
	write(other, change("accept", offered.ID), "operation_review_conflict")
	write(other, change("claim", offered.ID), "operation_review_conflict")
	write(sender, change("accept", offered.ID), "operation_review_conflict")
	f.fx.Exec(t, "UPDATE platform_role_binding SET role='platform_observer' WHERE user_id=$1", recipient)
	write(recipient, change("accept", offered.ID), "admin_forbidden")
	f.fx.Exec(t, "UPDATE platform_role_binding SET role='on_call' WHERE user_id=$1", recipient)
	returned := write(recipient, change("return", offered.ID), "")
	write(recipient, change("accept", offered.ID), "operation_review_conflict")
	write(recipient, change("review", returned.ID), "operation_review_conflict")
	offer.ExpectedReviewID, offer.IdempotencyKey = returned.ID, randomAccountKey()
	offered = write(sender, offer, "")
	accepted := write(recipient, change("accept", offered.ID), "")
	write(sender, change("handoff", accepted.ID), "operation_review_conflict")
	write(recipient, change("review", accepted.ID), "")
	if f.fx.Count(t, "SELECT count(*) FROM admin_operation WHERE id=$1 AND confirmation='pending' AND version=1", root) != 1 {
		t.Fatal("named handover altered machine evidence")
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_audit_event WHERE target_id=$1 AND action='operation.offer' AND after_state->>'assigned_to'=$2 AND after_state->>'assignee_id'=$3", root, util.UUIDToString(recipient), util.UUIDToString(sender)) != 2 {
		t.Fatal("audit lost the original owner or the designated recipient")
	}
}

func TestAdminInboxConcurrentHandoverResponses(t *testing.T) {
	f := newPlatformAdminFixture(t)
	sender, recipient := f.user(t, PlatformRoleOps), f.user(t, PlatformRoleOnCall)
	id := util.MustParseUUID(f.fx.Insert(t, "admin_operation", testutil.Cols{
		"organization_id": f.org, "actor_kind": "user", "actor_id": sender, "actor_auth_version": 1,
		"kind": "task.cancel", "target_kind": "task", "target_id": uuid.NewString(),
		"idempotency_key": uuid.NewString(), "payload_hash": "fixture", "reason": "Cancel execution",
		"state": "applied", "confirmation": "unconfirmed",
	}))
	p := AdminInboxReviewParams{OrganizationID: f.org, OperationID: id, Action: "claim", ExpectedVersion: 1, IdempotencyKey: randomAccountKey(), Reason: "Follow up", RequestID: uuid.NewString()}
	claim, err := f.svc.ReviewInboxOperation(adminTestContext(sender, 1), p)
	if err != nil {
		t.Fatal(err)
	}
	p.Action, p.ExpectedReviewID, p.IdempotencyKey, p.RecipientID, p.HandoffNote = "offer", claim.ID, randomAccountKey(), recipient, "Check next shift"
	offer, err := f.svc.ReviewInboxOperation(adminTestContext(sender, 1), p)
	if err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	done := make(chan error, 2)
	for _, action := range []string{"accept", "return"} {
		request := AdminInboxReviewParams{OrganizationID: f.org, OperationID: id, Action: action, ExpectedVersion: 1, ExpectedReviewID: offer.ID, IdempotencyKey: randomAccountKey(), Reason: "Answer offer", RequestID: uuid.NewString()}
		go func() {
			<-start
			_, err := f.svc.ReviewInboxOperation(adminTestContext(recipient, 1), request)
			done <- err
		}()
	}
	close(start)
	success := 0
	for range 2 {
		if err := <-done; err != nil {
			assertPlatformAdminError(t, err, "operation_review_conflict")
		} else {
			success++
		}
	}
	if success != 1 || f.fx.Count(t, "SELECT count(*) FROM admin_operation WHERE target_id=$1 AND kind IN ('operation.accept','operation.return') AND state='succeeded'", id) != 1 {
		t.Fatal("a handover must have one winning reply")
	}
}
