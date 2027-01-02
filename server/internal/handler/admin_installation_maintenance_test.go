package handler

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestAdminInstallationMaintenanceProjection(t *testing.T) {
	f := managedDaemonSetup(t)
	admin := adminHandlerSetup(t)
	org, err := testHandler.Queries.GetInternalOrganization(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	var inst string
	dbfx.QueryRow(t, "SELECT installation_id::text FROM installation_daemon_binding WHERE id=$1", f.binding).Scan(&inst)
	router := chi.NewRouter()
	router.Use(middleware.Auth(testHandler.Queries, nil, nil))
	router.Get("/api/admin/installations", testHandler.AdminInstallations)
	router.Get("/api/admin/installations/{id}", testHandler.AdminInstallation)
	read := func(detail bool) map[string]any {
		t.Helper()
		path := "/api/admin/installations?q=" + inst
		if detail {
			path = "/api/admin/installations/" + inst
		}
		req := testutil.JSONRequest(http.MethodGet, path, nil)
		req.Header.Set("Authorization", "Bearer "+admin.Token)
		resp := testutil.Call(t, router.ServeHTTP, req).Want(200)
		if strings.Contains(resp.Body.String(), "PRIVATE") || strings.Contains(resp.Body.String(), "idempotency_key") {
			t.Fatal("private execution or operation data leaked")
		}
		var result struct {
			Items        []map[string]any
			Installation map[string]any
		}
		resp.JSON(&result)
		if detail {
			return result.Installation
		}
		if len(result.Items) != 1 || result.Items[0]["id"] != inst {
			t.Fatalf("expected one installation, got %+v", result.Items)
		}
		return result.Items[0]
	}
	check := func(state, reason string, inflight, unconfirmed int) {
		t.Helper()
		for _, detail := range []bool{false, true} {
			item := read(detail)
			m, ok := item["maintenance"].(map[string]any)
			if !ok || m["state"] != state || m["reason_code"] != reason || m["inflight_count"] != float64(inflight) || m["unconfirmed_count"] != float64(unconfirmed) || m["observed_at"] == nil || state != "unknown" && m["heartbeat_at"] == nil {
				t.Fatalf("detail=%v: want %s/%s with %d in flight, %d unconfirmed, got %+v", detail, state, reason, inflight, unconfirmed, m)
			}
		}
	}
	if _, ok := read(false)["maintenance"]; ok {
		t.Fatal("accepting installation reported maintenance")
	}
	dbfx.Exec(t, "UPDATE managed_installation SET admission='stopped',admission_version=2 WHERE id=$1", inst)
	check("ready", "drained", 0, 0)
	for _, role := range []string{"super_admin", "ops_admin", "on_call", "user_admin", "resource_admin", "auditor", "platform_observer"} {
		dbfx.Exec(t, "UPDATE platform_role_binding SET role=$1 WHERE user_id=$2", role, admin.User.ID)
		item := read(true)
		actions := item["allowed_actions"].([]any)
		writable := role == "super_admin" || role == "ops_admin"
		if item["maintenance"].(map[string]any)["state"] != "ready" || (writable && (len(actions) != 1 || actions[0] != "resume_admission")) || (!writable && len(actions) != 0) {
			t.Fatalf("incorrect maintenance projection or actions for %s: %+v", role, item)
		}
	}
	fx := testutil.New(testPool, f.workspace, f.owner)
	agent := fx.Agent(t, "PRIVATE", f.runtime)
	old := time.Now().Add(-48 * time.Hour)
	add := func(fixture *testutil.Fixture, agent, runtime, binding, status string) string {
		return fixture.Task(t, agent, testutil.Cols{"runtime_id": runtime, "execution_installation_id": inst, "execution_binding_id": binding, "execution_binding_epoch": 1, "execution_admission_version": 1, "created_at": old, "dispatched_at": old, "status": status})
	}
	running := add(fx, agent, f.runtime, f.binding, "running")
	add(fx, fx.Agent(t, "PRIVATE second", f.runtime), f.runtime, f.binding, "dispatched")
	fx.Task(t, agent, testutil.Cols{"runtime_id": f.runtime, "status": "queued"})
	fx.Task(t, agent, testutil.Cols{"runtime_id": f.runtime, "status": "deferred"})
	remote := fx.Runtime(t, "Remote")
	fx.Task(t, fx.Agent(t, "Remote", remote), testutil.Cols{"runtime_id": remote, "status": "running", "submitted_installation_id": inst, "execution_installation_id": uuid.NewString()})

	ws := dbfx.Workspace(t, "Other workspace", "maintenance-"+uuid.NewString())
	other := testutil.New(testPool, ws, f.owner)
	other.Member(t, ws, f.owner, "member")
	other.InsertNoID(t, "organization_workspace", testutil.Cols{"organization_id": org.ID, "workspace_id": ws}, "workspace_id=$1", ws)
	daemon := uuid.NewString()
	binding := other.Insert(t, "installation_daemon_binding", testutil.Cols{"installation_id": inst, "workspace_id": ws, "daemon_id": daemon, "principal_user_id": f.owner, "auth_version": 1, "binding_epoch": 1})
	other.Insert(t, "daemon_token", testutil.Cols{"token_hash": uuid.NewString(), "workspace_id": ws, "daemon_id": daemon, "user_id": f.owner, "auth_version": 1, "installation_binding_id": binding, "installation_binding_epoch": 1, "expires_at": time.Now().Add(time.Hour)})
	runtime := other.Runtime(t, "PRIVATE runtime", testutil.Cols{"daemon_id": daemon})
	add(other, other.Agent(t, "PRIVATE third", runtime), runtime, binding, "waiting_local_directory")
	check("waiting", "inflight", 3, 0)
	dbfx.Exec(t, "UPDATE organization_workspace SET organization_id=$1 WHERE workspace_id=$2", uuid.NewString(), ws)
	check("waiting", "inflight", 2, 0)
	dbfx.Exec(t, "UPDATE organization_workspace SET organization_id=$1 WHERE workspace_id=$2", org.ID, ws)
	dbfx.Exec(t, "UPDATE agent_runtime SET last_seen_at=now()-interval '3 minutes' WHERE id=$1", runtime)
	check("unknown", "heartbeat_unverified", 3, 0)
	dbfx.Exec(t, "UPDATE agent_runtime SET last_seen_at=now() WHERE id=$1", runtime)
	dbfx.Exec(t, "UPDATE agent_task_queue SET execution_binding_epoch=2 WHERE id=$1", running)
	check("unknown", "execution_unverified", 3, 0)
	dbfx.Exec(t, "UPDATE agent_task_queue SET status='completed' WHERE execution_installation_id=$1 AND id<>$2", inst, running)
	dbfx.Exec(t, "UPDATE agent_task_queue SET execution_binding_epoch=1 WHERE id=$1", running)
	check("waiting", "inflight", 1, 0)
	cancel := func(scope any, state, confirmation string, root any) string {
		return dbfx.Insert(t, "admin_operation", testutil.Cols{
			"organization_id": scope, "actor_kind": "user", "actor_id": f.owner, "actor_auth_version": 1, "target_kind": "task", "target_id": running,
			"target_installation_id": inst, "kind": "task.cancel", "idempotency_key": uuid.NewString(), "payload_hash": "PRIVATE", "reason": "PRIVATE",
			"state": state, "confirmation": confirmation, "root_operation_id": root, "accepted_at": old,
		})
	}
	pending := cancel(org.ID, "applied", "not_required", nil)
	// Readers on either side of the cancellation commit see one blocker.
	tx, err := testPool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(t.Context())
	if _, err = tx.Exec(t.Context(), "UPDATE agent_task_queue SET status='cancelled' WHERE id=$1", running); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(t.Context(), "UPDATE admin_operation SET confirmation='pending' WHERE id=$1", pending); err != nil {
		t.Fatal(err)
	}
	check("waiting", "inflight", 1, 0)
	if err = tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	cancel(org.ID, "applied", "pending", pending)
	cancel(uuid.NewString(), "applied", "pending", nil)
	cancel(org.ID, "failed", "unavailable", nil)
	cancel(org.ID, "succeeded", "not_required", nil)
	check("unknown", "cancellation_unconfirmed", 0, 1)
	dbfx.Exec(t, "UPDATE admin_operation SET confirmation='unconfirmed' WHERE id=$1", pending)
	dbfx.Insert(t, "admin_operation", testutil.Cols{
		"organization_id": org.ID, "actor_kind": "user", "actor_id": admin.User.ID, "actor_auth_version": 1, "target_kind": "operation", "target_id": pending,
		"kind": "operation.review", "idempotency_key": uuid.NewString(), "payload_hash": "PRIVATE", "reason": "PRIVATE", "state": "succeeded",
	})
	check("unknown", "cancellation_unconfirmed", 0, 1)
	dbfx.Exec(t, "UPDATE admin_operation SET confirmation='confirmed',state='succeeded' WHERE id=$1", pending)
	check("ready", "drained", 0, 0)
	legacy := fx.Task(t, agent, testutil.Cols{"runtime_id": f.runtime, "status": "running"})
	m := read(true)["maintenance"].(map[string]any)
	if m["state"] != "unknown" || m["reason_code"] != "execution_unverified" || m["inflight_count"] != nil {
		t.Fatalf("unattributed work became a known zero: %+v", m)
	}
	dbfx.Exec(t, "UPDATE agent_task_queue SET status='completed' WHERE id=$1", legacy)
	cancel(org.ID, "succeeded", "unavailable", nil)
	check("unknown", "cancellation_unconfirmed", 0, 1)
	dbfx.Exec(t, "UPDATE installation_daemon_binding SET state='revoked' WHERE installation_id=$1", inst)
	check("unknown", "heartbeat_unverified", 0, 1)
	dbfx.Exec(t, "UPDATE managed_installation SET lifecycle='retired' WHERE id=$1", inst)
	retired := read(true)
	if _, ok := retired["maintenance"]; ok || len(retired["allowed_actions"].([]any)) != 0 {
		t.Fatal("retired installation reported maintenance or controls")
	}
}

func TestAdminInstallationMaintenanceHeartbeat(t *testing.T) {
	now := time.Date(2027, 1, 2, 12, 0, 0, 0, time.UTC)
	valid := adminInstallationRuntimeEvidence{Authorized: true, Status: "online", AuthenticatedAt: adminTimestamp(now.Add(-time.Hour)), LastSeen: adminTimestamp(now.Add(-149 * time.Second))}
	for _, tc := range []struct {
		name   string
		change func(*adminInstallationRuntimeEvidence)
		ok     bool
	}{
		{"149 seconds", func(rt *adminInstallationRuntimeEvidence) {}, true},
		{"exact expiry", func(rt *adminInstallationRuntimeEvidence) { rt.LastSeen = adminTimestamp(now.Add(-150 * time.Second)) }, false},
		{"future", func(rt *adminInstallationRuntimeEvidence) { rt.LastSeen = adminTimestamp(now.Add(time.Microsecond)) }, false},
		{"before binding", func(rt *adminInstallationRuntimeEvidence) { rt.AuthenticatedAt = adminTimestamp(now) }, false},
		{"unauthorized", func(rt *adminInstallationRuntimeEvidence) { rt.Authorized = false }, false},
		{"offline residual", func(rt *adminInstallationRuntimeEvidence) { rt.Status = "offline" }, false},
		{"binding heartbeat", func(rt *adminInstallationRuntimeEvidence) {
			rt.Status = "offline"
			rt.BindingSeen = adminTimestamp(now)
		}, true},
	} {
		rt := valid
		tc.change(&rt)
		if got := maintenanceHeartbeat(now, rt); got.Valid != tc.ok {
			t.Errorf("%s: %+v", tc.name, got)
		}
	}
	row := db.ListAdminInstallationsRow{Lifecycle: "active", Admission: "stopped", AdmissionVersion: 2}
	newer := valid
	newer.LastSeen = adminTimestamp(now)
	newer.MatchedInflight = 1
	valid.MatchedInflight = 1
	evidence := adminInstallationEvidence{lifecycle: "active", admission: "stopped", admissionVersion: 2, inflight: 2, runtimes: []adminInstallationRuntimeEvidence{valid, newer}}
	got := installationMaintenance(row, now, evidence, true, false)
	if got.State != "waiting" || got.HeartbeatAt == nil || *got.HeartbeatAt != *timestampToNanoPtr(valid.LastSeen) {
		t.Fatalf("fresher binding extended another execution's proof: %+v", got)
	}
	evidence.admissionVersion += 2
	got = installationMaintenance(row, now, evidence, true, false)
	if got.State != "unknown" || got.InflightCount != nil || got.UnconfirmedCount != nil {
		t.Fatalf("mixed two admission versions: %+v", got)
	}
}

func TestAdminInstallationMaintenanceEvidenceLimits(t *testing.T) {
	f := managedDaemonSetup(t)
	admin := adminHandlerSetup(t)
	var inst string
	dbfx.QueryRow(t, "SELECT installation_id::text FROM installation_daemon_binding WHERE id=$1", f.binding).Scan(&inst)
	dbfx.Exec(t, "UPDATE managed_installation SET admission='stopped', client_seen_at=now() WHERE id=$1", inst)
	h := *testHandler
	expect := func(state, reason, quality string) {
		t.Helper()
		var response struct {
			Items   []struct{ Maintenance adminInstallationMaintenance }
			Quality string `json:"data_quality"`
		}
		passwordCall(t, "GET", "/api/admin/installations?q="+inst, nil, admin.Token, h.AdminInstallations).Want(200).JSON(&response)
		if len(response.Items) != 1 || response.Items[0].Maintenance.State != state || response.Items[0].Maintenance.ReasonCode != reason || response.Quality != quality {
			t.Fatalf("want %s/%s/%s, got %+v", state, reason, quality, response)
		}
	}
	h.LivenessStore = failingAdminLiveness{}
	expect("unknown", "liveness_unavailable", "unavailable")
	h.LivenessStore = &fakeLivenessStore{available: true, aliveOK: true, aliveResult: map[string]bool{f.runtime: true}}
	dbfx.Exec(t, "UPDATE agent_runtime SET last_seen_at=NULL WHERE id=$1", f.runtime)
	expect("unknown", "heartbeat_unverified", "complete")
	h.LivenessStore = nil
	dbfx.Exec(t, "UPDATE agent_runtime SET last_seen_at=now() WHERE id=$1", f.runtime)
	dbfx.Exec(t, "UPDATE daemon_token SET expires_at=now()-interval '1 minute' WHERE installation_binding_id=$1", f.binding)
	expect("unknown", "heartbeat_unverified", "complete")
	dbfx.Exec(t, "UPDATE daemon_token SET expires_at=now()+interval '1 hour' WHERE installation_binding_id=$1", f.binding)
	if _, emails := auth.TemporarilyDisabledUsers(); len(emails) > 0 {
		var original *string
		dbfx.QueryRow(t, `SELECT email FROM "user" WHERE id=$1`, f.owner).Scan(&original)
		dbfx.Exec(t, `UPDATE "user" SET email=$2 WHERE id=$1`, f.owner, emails[0])
		expect("unknown", "heartbeat_unverified", "complete")
		dbfx.Exec(t, `UPDATE "user" SET email=$2 WHERE id=$1`, f.owner, original)
	}
	dbfx.Cleanup(t, "DELETE FROM installation_daemon_binding WHERE installation_id=$1", inst)
	dbfx.Exec(t, `INSERT INTO installation_daemon_binding (installation_id,workspace_id,daemon_id,principal_user_id,auth_version,binding_epoch)
        SELECT $1,$2,gen_random_uuid()::text,$3,1,1 FROM generate_series(1,1999)`, inst, f.workspace, f.owner)
	expect("ready", "drained", "complete")
	router := chi.NewRouter()
	router.Use(middleware.Auth(h.Queries, nil, nil))
	router.Get("/api/admin/installations/{id}", h.AdminInstallation)
	req := testutil.JSONRequest(http.MethodGet, "/api/admin/installations/"+inst, nil)
	req.Header.Set("Authorization", "Bearer "+admin.Token)
	var detail struct {
		Truncated    bool `json:"details_truncated"`
		Installation struct{ Maintenance adminInstallationMaintenance }
	}
	testutil.Call(t, router.ServeHTTP, req).Want(200).JSON(&detail)
	if !detail.Truncated || detail.Installation.Maintenance.State != "ready" {
		t.Fatalf("truncated display rows invalidated complete evidence: %+v", detail)
	}
	dbfx.Insert(t, "installation_daemon_binding", testutil.Cols{"installation_id": inst, "workspace_id": f.workspace, "daemon_id": uuid.NewString(), "principal_user_id": f.owner, "auth_version": 1, "binding_epoch": 1})
	expect("unknown", "evidence_incomplete", "partial")
}
