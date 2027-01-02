package service

import (
	"context"
	"errors"
	"math"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestManagedAdmissionStopsEveryClaimPrimitive(t *testing.T) {
	for _, path := range []string{"agent", "runtime", "batch", "sql"} {
		t.Run(path, func(t *testing.T) {
			f, source, runtimeID := managedRuntimeFixture(t)
			f.fx.Exec(t, "CREATE TABLE agent (LIKE public.agent INCLUDING ALL)")
			fx := testutil.New(f.pool, source.WorkspaceID, source.UserID)
			agentID := mustManagedUUID(t, fx.Agent(t, "Admission fixture", util.UUIDToString(runtimeID)))
			taskID := fx.Task(t, util.UUIDToString(agentID), testutil.Cols{"runtime_id": runtimeID})
			f.fx.Exec(t, "UPDATE managed_installation SET admission='stopped',admission_version=2 WHERE id=(SELECT installation_id FROM installation_daemon_binding WHERE id=$1)", source.BindingID)
			ctx := auth.WithPasswordSession(t.Context(), source)
			svc := NewTaskService(f.svc.Queries, f.pool, nil, events.New())
			var claimed bool
			var err error
			switch path {
			case "agent":
				var task *db.AgentTaskQueue
				task, err = svc.ClaimTask(ctx, agentID)
				claimed = task != nil
			case "runtime":
				var task *db.AgentTaskQueue
				task, err = svc.ClaimTaskForRuntime(ctx, runtimeID)
				claimed = task != nil
			case "batch":
				var tasks []db.AgentTaskQueue
				tasks, err = svc.ClaimTasksForRuntimes(ctx, []pgtype.UUID{runtimeID}, 1)
				claimed = len(tasks) != 0
			case "sql":
				_, err = f.svc.Queries.ClaimAgentTask(ctx, db.ClaimAgentTaskParams{AgentID: agentID, RuntimeID: runtimeID, PrepareLeaseSecs: 60, RuntimeStaleSecs: RuntimeClaimFreshnessSeconds})
				claimed = err == nil
				if errors.Is(err, pgx.ErrNoRows) {
					err = nil
				}
			}
			if err != nil {
				t.Fatal(err)
			}
			if claimed || fx.Count(t, "SELECT count(*) FROM agent_task_queue WHERE id=$1 AND status='queued'", taskID) != 1 {
				t.Fatal("stopped installation admitted a new execution")
			}
		})
	}
}

type admissionReadSignalStarter struct {
	pool    *pgxpool.Pool
	reached chan struct{}
}

func (s admissionReadSignalStarter) Begin(ctx context.Context) (pgx.Tx, error) {
	tx, err := s.pool.Begin(ctx)
	return admissionReadSignalTx{Tx: tx, reached: s.reached}, err
}

type admissionReadSignalTx struct {
	pgx.Tx
	reached chan struct{}
}

func (tx admissionReadSignalTx) QueryRow(ctx context.Context, query string, args ...any) pgx.Row {
	if strings.Contains(query, "-- name: LockManagedInstallationForAdmissionRead") {
		select {
		case tx.reached <- struct{}{}:
		default:
		}
	}
	return tx.Tx.QueryRow(ctx, query, args...)
}

func TestManagedAdmissionStopSerializesBeforeClaim(t *testing.T) {
	f, source, runtimeID := managedRuntimeFixture(t)
	f.fx.Exec(t, "CREATE TABLE agent (LIKE public.agent INCLUDING ALL)")
	fx := testutil.New(f.pool, source.WorkspaceID, source.UserID)
	agentID := mustManagedUUID(t, fx.Agent(t, "Concurrent admission", util.UUIDToString(runtimeID)))
	taskID := fx.Task(t, util.UUIDToString(agentID), testutil.Cols{"runtime_id": runtimeID})
	ctx := auth.WithPasswordSession(t.Context(), source)
	binding, err := f.svc.Queries.GetInstallationBinding(ctx, mustManagedUUID(t, source.BindingID))
	if err != nil {
		t.Fatal(err)
	}
	stop, err := f.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer stop.Rollback(context.Background())
	if _, err = db.New(stop).LockManagedInstallation(ctx, binding.InstallationID); err != nil {
		t.Fatal(err)
	}
	if _, err = db.New(stop).UpdateManagedInstallationAdmission(ctx, db.UpdateManagedInstallationAdmissionParams{ID: binding.InstallationID, AdmissionVersion: 1, Admission: "stopped"}); err != nil {
		t.Fatal(err)
	}
	reached := make(chan struct{}, 1)
	svc := NewTaskService(f.svc.Queries, admissionReadSignalStarter{f.pool, reached}, nil, events.New())
	type result struct {
		task *db.AgentTaskQueue
		err  error
	}
	done := make(chan result, 1)
	go func() { task, err := svc.ClaimTask(ctx, agentID); done <- result{task, err} }()
	select {
	case <-reached:
	case <-time.After(5 * time.Second):
		t.Fatal("claim did not reach admission fence")
	}
	select {
	case result := <-done:
		t.Fatalf("claim passed uncommitted stop: %+v", result)
	case <-time.After(30 * time.Millisecond):
	}
	if err = stop.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	select {
	case result := <-done:
		if result.err != nil || result.task != nil {
			t.Fatalf("claim ignored committed stop: %+v", result)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("claim did not finish after stop committed")
	}
	if fx.Count(t, "SELECT count(*) FROM agent_task_queue WHERE id=$1 AND status='queued'", taskID) != 1 {
		t.Fatal("concurrent claim escaped admission")
	}
}

func TestManagedAdmissionOperationCASReplayAndAuditRollback(t *testing.T) {
	f, source, runtimeID := managedRuntimeFixture(t)
	actor := f.platformAdminFixture.user(t, PlatformRoleSuperAdmin)
	ctx := adminTestContext(actor, 1)
	binding, err := f.svc.Queries.GetInstallationBinding(ctx, mustManagedUUID(t, source.BindingID))
	if err != nil {
		t.Fatal(err)
	}
	p := AdminAdmissionParams{OrganizationID: f.org, InstallationID: binding.InstallationID, IdempotencyKey: pgtype.UUID{Bytes: uuid.New(), Valid: true}, ExpectedVersion: 1, Admission: "stopped", Reason: "Pause new claims during maintenance", RequestID: "admission-test"}
	beforeAudit := f.fx.Count(t, "SELECT count(*) FROM admin_audit_event")
	f.management.TxStarter = platformAdminFailAuditStarter{f.pool}
	if _, err = f.management.ChangeAdmission(ctx, p, nil); err == nil {
		t.Fatal("audit failure committed admission")
	}
	if f.fx.Count(t, "SELECT count(*) FROM managed_installation WHERE id=$1 AND admission='accepting' AND admission_version=1", binding.InstallationID) != 1 || f.fx.Count(t, "SELECT count(*) FROM admin_operation") != 0 {
		t.Fatal("failed admission partially committed")
	}
	f.management.TxStarter = f.pool
	first, err := f.management.ChangeAdmission(ctx, p, nil)
	if err != nil {
		t.Fatal(err)
	}
	if first.Operation.State != "succeeded" || first.Operation.ResultCode != "admission_stopped" || first.Installation.AdmissionVersion != 2 {
		t.Fatalf("invalid admission result: %+v", first)
	}
	replay, err := f.management.ChangeAdmission(ctx, p, nil)
	if err != nil || !replay.Replayed || replay.Operation.ID != first.Operation.ID || f.fx.Count(t, "SELECT count(*) FROM admin_audit_event") != beforeAudit+3 {
		t.Fatalf("replay duplicated policy/audit: %v", err)
	}
	p.Admission = "accepting"
	if _, err = f.management.ChangeAdmission(ctx, p, nil); err == nil {
		t.Fatal("same key changed its intended policy")
	}
	p.IdempotencyKey = pgtype.UUID{Bytes: uuid.New(), Valid: true}
	if _, err = f.management.ChangeAdmission(ctx, p, nil); err == nil {
		t.Fatal("stale version replaced newer policy")
	}
	p.ExpectedVersion = 2
	observer := f.platformAdminFixture.user(t, PlatformRoleObserver)
	if _, err = f.management.ChangeAdmission(adminTestContext(observer, 1), p, nil); err == nil {
		t.Fatal("observer changed admission")
	}
	resumed, err := f.management.ChangeAdmission(ctx, p, NewTaskService(f.svc.Queries, f.pool, nil, events.New()))
	if err != nil || resumed.Installation.AdmissionVersion != 3 || resumed.Installation.Admission != "accepting" {
		t.Fatalf("resume failed: %v", err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM agent_runtime WHERE id=$1", runtimeID) != 1 {
		t.Fatal("admission changed runtime ownership/lifecycle")
	}
}

func TestManagedAdmissionBatchConcurrentActorsOwnIndependentReceipts(t *testing.T) {
	f, source, _ := managedRuntimeFixture(t)
	binding, err := f.svc.Queries.GetInstallationBinding(t.Context(), mustManagedUUID(t, source.BindingID))
	if err != nil {
		t.Fatal(err)
	}
	id := binding.InstallationID
	f.fx.Exec(t, "UPDATE managed_installation SET groups=ARRAY['west','east'] WHERE id=$1", id)
	type attempt struct {
		params AdminAdmissionParams
		err    error
	}
	done := make(chan attempt, 2)
	start := make(chan struct{})
	for _, role := range []string{PlatformRoleSuperAdmin, PlatformRoleOps} {
		actor := f.platformAdminFixture.user(t, role)
		p := AdminAdmissionParams{
			OrganizationID: f.org, InstallationID: id, IdempotencyKey: randomAccountKey(),
			Admission: "stopped", ExpectedVersion: 1, Reason: "Stop selected installations", RequestID: uuid.NewString(),
			BatchItem: &AdminAdmissionBatchItem{ActorID: actor, Group: "east"},
		}
		go func() {
			<-start
			_, err := f.management.ChangeAdmission(adminTestContext(actor, 1), p, nil)
			done <- attempt{p, err}
		}()
	}
	close(start)
	winner, loser := <-done, <-done
	if winner.err != nil {
		winner, loser = loser, winner
	}
	if winner.err != nil {
		t.Fatal(winner.err)
	}
	assertPlatformAdminError(t, loser.err, "admission_version_conflict")
	if f.fx.Count(t, "SELECT count(*) FROM managed_installation WHERE id=$1 AND admission='stopped' AND admission_version=2", id) != 1 {
		t.Fatal("concurrent attempts must change the policy once")
	}
	for _, a := range []attempt{winner, loser} {
		ctx := adminTestContext(a.params.BatchItem.ActorID, 1)
		op, err := f.svc.FindOperationByKey(ctx, f.org, a.params.IdempotencyKey)
		if err != nil || op.ActorID != a.params.BatchItem.ActorID || op.TargetInstallationID != id {
			t.Fatalf("missing actor-scoped receipt: %v", err)
		}
		replay, err := f.management.ChangeAdmission(ctx, a.params, nil)
		if a.err == nil {
			if err != nil || !replay.Replayed || replay.Operation.ID != op.ID || op.State != "succeeded" {
				t.Fatalf("success replay: %v", err)
			}
		} else {
			assertPlatformAdminError(t, err, "admission_version_conflict")
			if op.State != "failed" || op.ResultCode != "admission_version_conflict" ||
				f.fx.Count(t, "SELECT count(*) FROM admin_audit_event WHERE operation_id=$1 AND phase IN ('request','failed') AND before_state=after_state AND before_state->>'admission_version'='2'", op.ID) != 2 {
				t.Fatal("failure audit did not preserve the locked policy")
			}
			other := adminTestContext(winner.params.BatchItem.ActorID, 1)
			if _, err = f.svc.FindOperationByKey(other, f.org, a.params.IdempotencyKey); !errors.Is(err, pgx.ErrNoRows) {
				t.Fatalf("another actor recovered a private receipt: %v", err)
			}
		}
		changed := a.params
		changed.BatchItem = &AdminAdmissionBatchItem{ActorID: a.params.BatchItem.ActorID, Group: "west"}
		_, err = f.management.ChangeAdmission(ctx, changed, nil)
		assertPlatformAdminError(t, err, "idempotency_conflict")
		changed.BatchItem = nil
		_, err = f.management.ChangeAdmission(ctx, changed, nil)
		assertPlatformAdminError(t, err, "idempotency_conflict")
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_operation") != 2 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_audit_event WHERE action='installation.admission'") != 5 {
		t.Fatal("replays duplicated admission records")
	}
}

func TestManagedAdmissionBatchScopeDriftAndAuditRollback(t *testing.T) {
	f, source, runtimeID := managedRuntimeFixture(t)
	binding, err := f.svc.Queries.GetInstallationBinding(t.Context(), mustManagedUUID(t, source.BindingID))
	if err != nil {
		t.Fatal(err)
	}
	actor := f.platformAdminFixture.user(t, PlatformRoleOps)
	ctx := adminTestContext(actor, 1)
	id := binding.InstallationID
	p := AdminAdmissionParams{
		OrganizationID: f.org, InstallationID: id, IdempotencyKey: randomAccountKey(),
		Admission: "accepting", ExpectedVersion: 1, Reason: "Resume selected installations", RequestID: uuid.NewString(),
		BatchItem: &AdminAdmissionBatchItem{ActorID: actor, Group: "west"},
	}
	wake := &stubWakeup{}
	tasks := NewTaskService(f.svc.Queries, f.pool, nil, events.New(), wake)
	f.fx.Exec(t, "UPDATE managed_installation SET admission='stopped', groups=ARRAY['west-2'] WHERE id=$1", id)
	for _, col := range []string{"deployment_id", "organization_id"} {
		f.fx.Exec(t, "UPDATE managed_installation SET "+col+"=$2 WHERE id=$1", id, randomAccountKey())
		_, err = f.management.ChangeAdmission(ctx, p, tasks)
		assertPlatformAdminError(t, err, "installation_not_found")
		f.fx.Exec(t, "UPDATE managed_installation SET deployment_id=$2,organization_id=$3 WHERE id=$1", id, f.management.DeploymentID, f.org)
	}
	f.management.TxStarter = platformAdminFailAuditStarter{f.pool}
	_, err = f.management.ChangeAdmission(ctx, p, tasks)
	if err == nil || !strings.Contains(err.Error(), "audit persistence failed") || f.fx.Count(t, "SELECT count(*) FROM admin_operation") != 0 {
		t.Fatalf("audit failure should roll back the conflict receipt: %v", err)
	}
	f.management.TxStarter = f.pool
	_, err = f.management.ChangeAdmission(ctx, p, tasks)
	assertPlatformAdminError(t, err, "admission_group_changed")
	f.fx.Exec(t, "UPDATE managed_installation SET groups=ARRAY['west'] WHERE id=$1", id)
	_, err = f.management.ChangeAdmission(ctx, p, tasks)
	assertPlatformAdminError(t, err, "admission_group_changed")
	if len(wake.calls) != 0 {
		t.Fatal("a failed resume sent a wakeup")
	}
	p.IdempotencyKey = randomAccountKey()
	p.BatchItem.Group = ""
	resume, err := f.management.ChangeAdmission(ctx, p, tasks)
	if err != nil || resume.Installation.AdmissionVersion != 2 || len(wake.calls) != 1 || wake.calls[0].runtimeID != util.UUIDToString(runtimeID) {
		t.Fatalf("newly reviewed resume: %v, wakeups %v", err, wake.calls)
	}
	for _, tc := range []struct {
		lifecycle string
		version   int64
		action    string
		code      string
	}{
		{"active", 2, "accepting", "admission_version_conflict"},
		{"active", math.MaxInt64, "stopped", "admission_version_conflict"},
		{"retired", 3, "stopped", "installation_not_active"},
	} {
		f.fx.Exec(t, "UPDATE managed_installation SET lifecycle=$2,admission_version=$3 WHERE id=$1", id, tc.lifecycle, tc.version)
		p.IdempotencyKey, p.ExpectedVersion, p.Admission = randomAccountKey(), tc.version, tc.action
		_, err = f.management.ChangeAdmission(ctx, p, tasks)
		assertPlatformAdminError(t, err, tc.code)
		failed, err := f.svc.FindOperationByKey(ctx, f.org, p.IdempotencyKey)
		if err != nil || failed.State != "failed" || failed.ResultCode != tc.code || failed.AppliedAt.Valid || failed.ConfirmedAt.Valid ||
			f.fx.Count(t, "SELECT count(*) FROM managed_installation WHERE id=$1 AND admission_version=$2 AND admission='accepting'", id, tc.version) != 1 {
			t.Fatalf("incorrect failure for %+v: %v", tc, err)
		}
	}
	f.fx.Exec(t, "UPDATE platform_role_binding SET role='platform_observer' WHERE user_id=$1", actor)
	_, err = f.management.ChangeAdmission(ctx, p, tasks)
	assertPlatformAdminError(t, err, "admin_forbidden")
	if len(wake.calls) != 1 {
		t.Fatal("rejected operation woke a runtime")
	}
}

func TestManagedAdmissionDrainsExistingExecutionAndResumesNewClaims(t *testing.T) {
	f, source, runtimeID := managedRuntimeFixture(t)
	f.fx.Exec(t, "CREATE TABLE agent (LIKE public.agent INCLUDING ALL)")
	fx := testutil.New(f.pool, source.WorkspaceID, source.UserID)
	ctx := auth.WithPasswordSession(t.Context(), source)
	admin := adminTestContext(f.platformAdminFixture.user(t, PlatformRoleOps), 1)
	tasks := NewTaskService(f.svc.Queries, f.pool, nil, events.New())
	enqueue := func(name string) pgtype.UUID {
		t.Helper()
		agent := fx.Agent(t, name, util.UUIDToString(runtimeID))
		return mustManagedUUID(t, fx.Task(t, agent, testutil.Cols{"runtime_id": runtimeID}))
	}
	firstID := enqueue("Admitted before maintenance")
	first, err := tasks.ClaimTaskForRuntime(ctx, runtimeID)
	if err != nil || first == nil || first.ID != firstID || !first.ExecutionInstallationID.Valid {
		t.Fatalf("initial execution was not admitted: %v", err)
	}
	change := func(admission string, version int64) int64 {
		t.Helper()
		result, err := f.management.ChangeAdmission(admin, AdminAdmissionParams{
			OrganizationID: f.org, InstallationID: first.ExecutionInstallationID,
			IdempotencyKey: pgtype.UUID{Bytes: uuid.New(), Valid: true},
			Admission:      admission, ExpectedVersion: version, Reason: "Scheduled maintenance", RequestID: uuid.NewString(),
		}, tasks)
		if err != nil || result.Installation.Admission != admission {
			t.Fatalf("change admission to %s: %v", admission, err)
		}
		return result.Installation.AdmissionVersion
	}
	stopped := change("stopped", first.ExecutionAdmissionVersion.Int64)
	if running, err := tasks.StartTask(ctx, firstID); err != nil || running == nil || running.Status != "running" {
		t.Fatalf("already dispatched execution could not start while stopped: %v", err)
	}
	// A separate agent avoids blocking the second task on per-agent concurrency.
	secondID := enqueue("Waiting for resumption")
	assertStopped := func() {
		t.Helper()
		if next, err := tasks.ClaimTaskForRuntime(ctx, runtimeID); err != nil || next != nil {
			t.Fatalf("unexpected claim while stopped: claimed=%t err=%v", next != nil, err)
		}
	}
	assertStopped()
	done, err := tasks.CompleteTask(ctx, firstID, []byte(`{"text":"finished"}`), "", "", "", false, "", "")
	if err != nil || done == nil || done.Status != "completed" || done.ExecutionAdmissionVersion != first.ExecutionAdmissionVersion {
		t.Fatalf("admitted execution could not finish under its original version: %v", err)
	}
	assertStopped()
	resumed := change("accepting", stopped)
	next, err := tasks.ClaimTaskForRuntime(ctx, runtimeID)
	if err != nil || next == nil || next.ID != secondID || next.ExecutionAdmissionVersion.Int64 != resumed {
		t.Fatalf("queued execution was not claimed under the resumed policy: %v", err)
	}
}

func TestManagedAdmissionReclaimsOnlyPreviouslyAdmittedFence(t *testing.T) {
	for _, batch := range []bool{false, true} {
		t.Run(strconv.FormatBool(batch), func(t *testing.T) {
			f, source, runtimeID := managedRuntimeFixture(t)
			f.fx.Exec(t, "CREATE TABLE agent (LIKE public.agent INCLUDING ALL)")
			fx := testutil.New(f.pool, source.WorkspaceID, source.UserID)
			agentID := fx.Agent(t, "Recovery admission", util.UUIDToString(runtimeID))
			taskID := fx.Task(t, agentID, testutil.Cols{"runtime_id": runtimeID})
			ctx := auth.WithPasswordSession(t.Context(), source)
			svc := NewTaskService(f.svc.Queries, f.pool, nil, events.New())
			first, err := svc.ClaimTaskForRuntime(ctx, runtimeID)
			if err != nil || first == nil || !first.ExecutionAdmissionVersion.Valid || first.ExecutionAdmissionVersion.Int64 != 1 {
				t.Fatalf("first claim omitted admission: %v %+v", err, first)
			}
			fence := time.Now().UTC().Add(-time.Hour).Truncate(time.Microsecond)
			fx.Exec(t, "UPDATE agent_task_queue SET dispatched_at=$2,prepare_lease_expires_at=$2 WHERE id=$1", taskID, fence)
			fx.Exec(t, "UPDATE managed_installation SET admission='stopped',admission_version=2 WHERE id=$1", first.ExecutionInstallationID)
			var reclaimed []db.AgentTaskQueue
			if batch {
				reclaimed, err = svc.ClaimTasksForRuntimes(ctx, []pgtype.UUID{runtimeID}, 1)
			} else {
				var task *db.AgentTaskQueue
				task, err = svc.ClaimTaskForRuntime(ctx, runtimeID)
				if task != nil {
					reclaimed = append(reclaimed, *task)
				}
			}
			if err != nil || len(reclaimed) != 1 || !reclaimed[0].DispatchedAt.Time.Equal(fence) || reclaimed[0].ExecutionAdmissionVersion.Int64 != 1 {
				t.Fatalf("admitted fence changed or lost during stop: %v %+v", err, reclaimed)
			}
			fx.Exec(t, "UPDATE agent_task_queue SET execution_admission_version=NULL,prepare_lease_expires_at=$2 WHERE id=$1", taskID, fence)
			if batch {
				reclaimed, err = svc.ClaimTasksForRuntimes(ctx, []pgtype.UUID{runtimeID}, 1)
			} else {
				var task *db.AgentTaskQueue
				task, err = svc.ClaimTaskForRuntime(ctx, runtimeID)
				reclaimed = nil
				if task != nil {
					reclaimed = append(reclaimed, *task)
				}
			}
			if err != nil || len(reclaimed) != 0 {
				t.Fatalf("unproven recovery bypassed stop: %v %+v", err, reclaimed)
			}
			fx.Exec(t, "UPDATE managed_installation SET admission='accepting',admission_version=3 WHERE id=$1", first.ExecutionInstallationID)
			recovered, recoveryErr := svc.ClaimTaskForRuntime(ctx, runtimeID)
			if recoveryErr != nil || recovered == nil || recovered.ExecutionAdmissionVersion.Valid || !recovered.DispatchedAt.Time.Equal(fence) {
				t.Fatalf("pre-control managed delivery lost compatibility or fabricated admission proof: %v %+v", recoveryErr, recovered)
			}
		})
	}
}

func TestManagedReclaimRejectsEarlierDeliveryRollback(t *testing.T) {
	f, source, runtimeID := managedRuntimeFixture(t)
	f.fx.Exec(t, "CREATE TABLE agent (LIKE public.agent INCLUDING ALL)")
	fx := testutil.New(f.pool, source.WorkspaceID, source.UserID)
	agentID := fx.Agent(t, "Delivery fence", util.UUIDToString(runtimeID))
	taskID := fx.Task(t, agentID, testutil.Cols{"runtime_id": runtimeID})
	ctx := auth.WithPasswordSession(t.Context(), source)
	svc := NewTaskService(f.svc.Queries, f.pool, nil, events.New())
	first, err := svc.ClaimTaskForRuntime(ctx, runtimeID)
	if err != nil || first == nil {
		t.Fatalf("claim A: %v", err)
	}
	fx.Exec(t, "UPDATE agent_task_queue SET prepare_lease_expires_at=now()-interval '1 minute' WHERE id=$1", taskID)
	second, err := f.svc.Queries.ReclaimStaleDispatchedTaskForRuntime(ctx, db.ReclaimStaleDispatchedTaskForRuntimeParams{RuntimeID: runtimeID, ClaimRecoverySecs: -1, PrepareLeaseSecs: 60, RuntimeStaleSecs: RuntimeClaimFreshnessSeconds})
	if err != nil || !second.DispatchedAt.Time.Equal(first.DispatchedAt.Time) {
		t.Fatalf("reclaim B lost stable execution fence: %v", err)
	}
	token := db.CreateTaskTokenParams{TokenHash: auth.HashToken("mat_" + uuid.NewString()), TaskID: first.ID, AgentID: first.AgentID, WorkspaceID: mustManagedUUID(t, source.WorkspaceID), UserID: mustManagedUUID(t, source.UserID), ExpiresAt: pgtype.Timestamptz{Time: time.Now().Add(time.Hour), Valid: true}}
	if _, err = svc.FinalizeTaskClaim(ctx, *first, token, nil, false, nil, TaskClaimBudgetProtocolNone); err == nil {
		t.Fatal("stale delivery minted a task credential")
	}
	if fx.Count(t, "SELECT count(*) FROM task_token") != 0 {
		t.Fatal("stale finalization leaked credentials")
	}
	if _, err = f.svc.Queries.SetTaskDeliveredCommentIDs(ctx, db.SetTaskDeliveredCommentIDsParams{TaskID: first.ID, RuntimeID: first.RuntimeID, DispatchedAt: first.DispatchedAt, ClaimGeneration: first.ClaimGeneration, DeliveredCommentIds: []pgtype.UUID{}}); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("stale delivery changed its comment receipt: %v", err)
	}
	if _, err = svc.FinalizeTaskClaim(ctx, second, token, nil, false, nil, TaskClaimBudgetProtocolNone); err != nil {
		t.Fatalf("current delivery could not finalize: %v", err)
	}
	if _, err = svc.RequeueTaskAfterClaimFailure(ctx, *first); err == nil {
		t.Fatal("delayed failure of delivery A rolled back reclaimed delivery B")
	}
	if fx.Count(t, "SELECT count(*) FROM agent_task_queue WHERE id=$1 AND status='dispatched'", taskID) != 1 {
		t.Fatal("new delivery was returned to the queue")
	}
}
