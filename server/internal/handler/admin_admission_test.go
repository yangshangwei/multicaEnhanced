package handler

import (
	"net/http"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestAdminBatchAdmissionHTTPChecksPreviewAndRecoversConflict(t *testing.T) {
	admin := adminHandlerSetup(t)
	deployment := uuid.NewString()
	t.Setenv("MULTICA_DEPLOYMENT_ID", deployment)
	testHandler.cfg.DeploymentID = deployment
	org, err := testHandler.Queries.GetInternalOrganization(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	id := dbfx.Insert(t, "managed_installation", testutil.Cols{
		"deployment_id": deployment, "organization_id": org.ID, "public_key": make([]byte, 32),
		"key_fingerprint": auth.HashToken(uuid.NewString()), "groups": []string{"west", "集群甲"}, "admission_version": int64(2),
	})
	router := chi.NewRouter()
	router.Use(middleware.Auth(testHandler.Queries, nil, nil))
	router.Post("/api/admin/installations/{id}/admission", testHandler.AdminChangeAdmission)
	body := map[string]any{"admission": "stopped", "expected_admission_version": "1", "reason": "Stop selected installations"}
	post := func(key string) *testutil.Response {
		t.Helper()
		req := testutil.JSONRequest(http.MethodPost, "/api/admin/installations/"+id+"/admission", body)
		req.Header.Set("Authorization", "Bearer "+admin.Token)
		req.Header.Set("Idempotency-Key", key)
		return testutil.Call(t, router.ServeHTTP, req)
	}
	for _, malformed := range []any{
		nil, "west", map[string]string{"actor_id": admin.User.ID}, map[string]string{"actor_id": "bad", "group": ""},
		map[string]string{"actor_id": admin.User.ID, "group": strings.Repeat("甲", 43)},
		map[string]string{"actor_id": admin.User.ID, "group": "west\x00"},
		map[string]string{"actor_id": admin.User.ID, "group": "west", "unknown": "1"},
	} {
		body["batch_item"] = malformed
		post(uuid.NewString()).Want(400)
	}
	body["batch_item"] = map[string]string{"actor_id": uuid.NewString(), "group": ""}
	post(uuid.NewString()).Want(403)
	delete(body, "batch_item")
	post(uuid.NewString()).Want(409)
	if dbfx.Count(t, "SELECT count(*) FROM admin_operation WHERE target_id=$1", id) != 0 {
		t.Fatal("invalid preview or ordinary single-installation conflict created a receipt")
	}

	key := uuid.NewString()
	body["batch_item"] = map[string]string{"actor_id": admin.User.ID, "group": "集群甲"}
	for range 2 {
		if post(key).Want(409).Map()["code"] != "admission_version_conflict" {
			t.Fatal("expected original version conflict on each attempt")
		}
	}
	var lookup struct{ Items []map[string]any }
	passwordCall(t, "GET", "/api/admin/operations?idempotency_key="+key, nil, admin.Token, testHandler.AdminOperations).Want(200).JSON(&lookup)
	if len(lookup.Items) != 1 {
		t.Fatal("missing original conflict receipt")
	}
	op := lookup.Items[0]
	if op["target_id"] != id || op["actor_id"] != admin.User.ID || op["kind"] != "installation.admission" ||
		op["state"] != "failed" || op["result_code"] != "admission_version_conflict" ||
		op["confirmation"] != "not_required" || op["reconciliation_state"] != "complete" || op["applied_at"] != nil || op["confirmed_at"] != nil {
		t.Fatalf("invalid conflict evidence: %v", op)
	}
	body["expected_admission_version"] = "2"
	if post(key).Want(409).Map()["code"] != "idempotency_conflict" {
		t.Fatal("changed version replaced the original failure")
	}
	if post(uuid.NewString()).Want(202).Map()["operation"].(map[string]any)["result_code"] != "admission_stopped" {
		t.Fatal("freshly reviewed installation was not stopped")
	}
	if dbfx.Count(t, "SELECT count(*) FROM admin_operation WHERE target_id=$1", id) != 2 {
		t.Fatal("retry did not retain both receipts")
	}
}
