package service

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestPlatformRoleMatrix(t *testing.T) {
	for role, actions := range map[string][]string{
		"super_admin":       {"platform.read", "users.role", "users.disable", "users.restore", "users.recover-password", "alerts.manage", "alerts.configure", "operations.review", "tasks.cancel", "installations.admission", "resources.publish", "collaboration.manage"},
		"ops_admin":         {"platform.read", "alerts.manage", "alerts.configure", "operations.review", "tasks.cancel", "installations.admission"},
		"on_call":           {"platform.read", "alerts.manage", "operations.review"},
		"user_admin":        {"platform.read", "users.disable", "users.restore", "users.recover-password"},
		"resource_admin":    {"platform.read", "resources.publish"},
		"auditor":           {"platform.read"},
		"platform_observer": {"platform.read"},
		"future":            nil,
		"":                  nil,
	} {
		if !slices.Equal(platformActions(role), actions) || PlatformRoleAllows(role, "unknown") {
			t.Fatalf("unexpected permissions for %q: %v", role, platformActions(role))
		}
	}
}

func TestPlatformRoleCrossFunctionRevokesPreviousSession(t *testing.T) {
	f := newPlatformAdminFixture(t)
	admin, target := f.user(t, PlatformRoleSuperAdmin), f.user(t, PlatformRoleOps)
	result, err := f.svc.ChangeRole(adminTestContext(admin, 1), f.roleChange(target, adminRolePointer(PlatformRoleUsers), adminRolePointer(PlatformRoleOps)))
	if err != nil || !result.CredentialsRevoked {
		t.Fatalf("cross-function move must revoke old credentials: %v", err)
	}
	if _, err := f.svc.AuthorizeAction(adminTestContext(target, 1), PlatformActionDisable); !errors.Is(err, auth.ErrPasswordSession) {
		t.Fatalf("stale session accepted: %v", err)
	}
	ctx := adminTestContext(target, 2)
	if _, err = f.svc.AuthorizeAction(ctx, PlatformActionDisable); err != nil {
		t.Fatal(err)
	}
	_, err = f.svc.AuthorizeAction(ctx, PlatformActionCancel)
	assertPlatformAdminError(t, err, "admin_forbidden")
	_, err = f.svc.Authorize(ctx, true)
	assertPlatformAdminError(t, err, "admin_forbidden")
}

func TestPlatformUserAdminProtectsPlatformAccountsEvenDuringPromotion(t *testing.T) {
	f := newPlatformAdminFixture(t)
	admin, manager, target := f.user(t, PlatformRoleSuperAdmin), f.user(t, PlatformRoleUsers), f.user(t, "")
	ctx := adminTestContext(manager, 1)
	p := PlatformAccountChangeParams{OrganizationID: f.org, TargetUserID: target, Action: "disable", ExpectedAuthVersion: 1, Reason: "Offboarding", Password: platformAdminTestPassword, IdempotencyKey: randomAccountKey(), RequestID: uuid.NewString()}
	reached, resume := make(chan struct{}), make(chan struct{})
	delayed := NewPlatformAdminService(f.svc.Queries, platformAdminPausedStarter{f.pool, reached, resume})
	done := make(chan error, 1)
	go func() { _, err := delayed.ChangeAccount(ctx, p); done <- err }()
	select {
	case <-reached:
	case <-time.After(5 * time.Second):
		t.Fatal("account change failed to reach the transaction")
	}
	_, err := f.svc.ChangeRole(adminTestContext(admin, 1), f.roleChange(target, adminRolePointer(PlatformRoleObserver), nil))
	close(resume)
	if err != nil {
		t.Fatal(err)
	}
	assertPlatformAdminError(t, <-done, "admin_forbidden")
	p.TargetUserID = admin
	p.Action = "recover-password"
	p.TemporaryPassword = uuid.NewString()
	_, err = f.svc.ChangeAccount(ctx, p)
	assertPlatformAdminError(t, err, "admin_forbidden")
	if f.fx.Count(t, "SELECT count(*) FROM admin_operation WHERE actor_id=$1", manager) != 0 {
		t.Fatal("forbidden account write persisted")
	}
	p.TargetUserID = f.user(t, "")
	if _, err = f.svc.ChangeAccount(ctx, p); err != nil {
		t.Fatal(err)
	}
}

func TestPlatformDelegatedOperationsRecheckActionBeforeReplay(t *testing.T) {
	f := newPlatformAdminFixture(t)
	actor, target := f.user(t, PlatformRoleOps), f.user(t, "")
	ctx := adminTestContext(actor, 1)
	p := db.CreateAdminOperationParams{OrganizationID: f.org, TargetID: target, TargetKind: "task", Kind: "task.cancel", IdempotencyKey: randomAccountKey(), PayloadHash: strings.Repeat("a", 64), Reason: "Cancel stuck task", State: "applied", ResultCode: "cancellation_accepted"}
	tx, err := f.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, _, err = f.svc.CreateOperationInTx(ctx, tx, p); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	f.fx.Exec(t, "UPDATE platform_role_binding SET role='on_call' WHERE user_id=$1", actor)
	tx, err = f.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	_, _, err = f.svc.CreateOperationInTx(ctx, tx, p)
	assertPlatformAdminError(t, err, "admin_forbidden")
	if _, err = f.svc.FindOperationByKey(ctx, f.org, p.IdempotencyKey); err != nil {
		t.Fatal(err)
	}
	p.Kind, p.TargetKind, p.ResultCode = "alert.assign", "alert", "alert_assigned"
	p.IdempotencyKey = randomAccountKey()
	if _, _, err = f.svc.CreateOperationInTx(ctx, tx, p); err != nil {
		t.Fatal(err)
	}
}

func TestPlatformDelegatedAlertResponseAndAssignment(t *testing.T) {
	f := newAdminAlertFixture(t)
	ops, responder := f.user(t, PlatformRoleOps), f.user(t, PlatformRoleOnCall)
	alert := f.observe(t, AdminAlertQueueTimeout, f.task(t, "queued"), "problem", time.Now())
	p := f.mutation(alert, "assign")
	p.AssigneeID = responder
	result, err := f.alerts.Mutate(adminTestContext(ops, 1), p)
	if err != nil || result.Target.AssigneeID != responder {
		t.Fatalf("on-call assignment failed: %v", err)
	}
	ack, err := f.alerts.Mutate(adminTestContext(responder, 1), f.mutation(result.Target, "acknowledge"))
	if err != nil || ack.Target.Status != "acknowledged" {
		t.Fatalf("on-call acknowledgement failed: %v", err)
	}
}

func TestPlatformOperationsAdminCancellation(t *testing.T) {
	f := newAdminCancellationFixture(t)
	ops, responder := f.user(t, PlatformRoleOps), f.user(t, PlatformRoleOnCall)
	p := f.params(f.task(t, "queued"))
	_, err := f.control.CancelTask(adminTestContext(responder, 1), p)
	assertPlatformAdminError(t, err, "admin_forbidden")
	result, err := f.control.CancelTask(adminTestContext(ops, 1), p)
	if err != nil || result.Task.Status != "cancelled" {
		t.Fatalf("operations admin cancellation failed: %v", err)
	}
}
