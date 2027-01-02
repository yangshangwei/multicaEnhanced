package handler

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestAdminOperationInbox(t *testing.T) {
	login := adminHandlerSetup(t)
	org, err := testHandler.Queries.GetInternalOrganization(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	observer := passwordRegister(t, fmt.Sprintf("watch%d", time.Now().UnixNano()))
	const path = "/api/admin/operation-inbox"
	passwordCall(t, "GET", path, nil, observer.Token, testHandler.AdminOperationInbox).Want(403)
	dbfx.InsertNoID(t, "platform_role_binding", testutil.Cols{"user_id": observer.User.ID, "role": "platform_observer"}, "user_id=$1", observer.User.ID)
	asOf := time.Now().UTC().Add(-time.Hour).Truncate(time.Second)
	fixture := func(scope, confirmation, state string, deadline, root any) string {
		return dbfx.Insert(t, "admin_operation", testutil.Cols{
			"organization_id": scope, "actor_kind": "user", "actor_id": login.User.ID, "actor_auth_version": 1, "target_kind": "task", "target_id": uuid.NewString(),
			"kind": "task.cancel", "idempotency_key": uuid.NewString(), "payload_hash": "PRIVATE", "reason": "PRIVATE",
			"state": state, "confirmation": confirmation, "ack_deadline": deadline, "root_operation_id": root, "accepted_at": asOf.Add(-time.Hour),
		})
	}
	count := func() db.GetAdminInboxCountsRow {
		row, err := testHandler.Queries.GetAdminInboxCounts(t.Context(), db.GetAdminInboxCountsParams{OrganizationID: org.ID, AsOf: adminTimestamp(asOf)})
		if err != nil {
			t.Fatal(err)
		}
		return row
	}
	base := count()
	scope := uuidToString(org.ID)
	pending := fixture(scope, "pending", "applied", nil, nil)
	overdue := fixture(scope, "pending", "applied", asOf, nil)
	unconfirmed := fixture(scope, "unconfirmed", "applied", nil, nil)
	unavailable := fixture(scope, "unavailable", "succeeded", nil, nil)
	failed := fixture(scope, "unavailable", "failed", nil, nil)
	follower := fixture(scope, "pending", "applied", nil, pending)
	foreign := fixture(uuid.NewString(), "pending", "applied", nil, nil)
	got := count()
	if got.Pending-base.Pending != 1 || got.Overdue-base.Overdue != 2 || got.Failed-base.Failed != 1 || got.Unavailable-base.Unavailable != 1 {
		t.Fatalf("unexpected root counts: %+v -> %+v", base, got)
	}
	type page struct {
		Items  []map[string]any `json:"items"`
		Cursor *string          `json:"next_cursor"`
	}
	read := func(q url.Values) page {
		var result page
		passwordCall(t, "GET", path+"?"+q.Encode(), nil, observer.Token, testHandler.AdminOperationInbox).Want(200).JSON(&result)
		return result
	}
	want := map[string]string{pending: "pending", overdue: "overdue", unconfirmed: "overdue", unavailable: "unavailable", failed: "failed"}
	for id, category := range want {
		result := read(url.Values{"operation_id": {id}, "category": {category}})
		if len(result.Items) != 1 || result.Items[0]["category"] != category || result.Items[0]["own_operation"] != false || len(result.Items[0]["allowed_actions"].([]any)) != 0 {
			t.Fatalf("wrong category or viewer rights for %s", category)
		}
		encoded, _ := json.Marshal(result)
		for _, forbidden := range []string{"PRIVATE", "idempotency_key", "payload_hash", "reason", "actor_id", "binding_id"} {
			if strings.Contains(string(encoded), forbidden) {
				t.Errorf("forbidden response field %s", forbidden)
			}
		}
	}
	for _, id := range []string{foreign, follower} {
		if len(read(url.Values{"operation_id": {id}}).Items) != 0 {
			t.Fatal("exposed foreign operation or follower")
		}
	}
	q := url.Values{"limit": {"2"}, "time_from": {asOf.Add(-time.Hour).Format(time.RFC3339)}, "time_to": {asOf.Add(-time.Hour + time.Second).Format(time.RFC3339)}}
	for {
		result := read(q)
		for _, row := range result.Items {
			id := row["id"].(string)
			if _, ok := want[id]; !ok {
				t.Fatal("unexpected or repeated inbox item")
			}
			delete(want, id)
		}
		if result.Cursor == nil {
			break
		}
		q.Set("cursor", *result.Cursor)
		passwordCall(t, "GET", path+"?category=pending&"+q.Encode(), nil, observer.Token, testHandler.AdminOperationInbox).Want(400)
	}
	if len(want) != 0 {
		t.Fatal("skipped inbox item")
	}
	for _, bad := range []string{"category=all", "review=other", "operation_id=invalid", "limit=101", "category=failed&category=failed", "actor_id=" + login.User.ID} {
		passwordCall(t, "GET", path+"?"+bad, nil, observer.Token, testHandler.AdminOperationInbox).Want(400)
	}
	router := chi.NewRouter()
	router.Use(middleware.Auth(testHandler.Queries, nil, nil))
	router.Post(path+"/{id}/{action}", testHandler.AdminReviewOperation)
	router.Get("/api/admin/operations/{id}", testHandler.AdminOperation)
	req := testutil.JSONRequest("GET", "/api/admin/operations/"+pending, nil)
	req.Header.Set("Authorization", "Bearer "+observer.Token)
	testutil.Call(t, router.ServeHTTP, req).Want(404)
	review := func(actor, id, action, key string, previous any, reason string) *testutil.Response {
		r := testutil.JSONRequest("POST", path+"/"+id+"/"+action, map[string]any{"expected_version": "1", "expected_review_id": previous, "reason": reason})
		r.Header.Set("Authorization", "Bearer "+actor)
		r.Header.Set("Idempotency-Key", key)
		return testutil.Call(t, router.ServeHTTP, r)
	}
	key := uuid.NewString()
	review(observer.Token, pending, "claim", key, nil, "check").Want(403)
	review(login.Token, foreign, "claim", key, nil, "check").Want(404)
	review(login.Token, pending, "claim", key, nil, "  ").Want(400)
	review(login.Token, pending, "other", key, nil, "check").Want(400)
	var claim, replay struct {
		Operation struct {
			ID string `json:"id"`
		} `json:"operation"`
	}
	review(login.Token, pending, "claim", key, nil, "check").Want(200).JSON(&claim)
	review(login.Token, pending, "claim", key, nil, "check").Want(200).JSON(&replay)
	if claim.Operation.ID == "" || claim != replay {
		t.Fatal("lost original request identity")
	}
	review(login.Token, pending, "claim", key, nil, "different").Want(409)
	review(login.Token, pending, "review", uuid.NewString(), nil, "stale").Want(409)
	review(login.Token, pending, "handoff", uuid.NewString(), claim.Operation.ID, "shift change").Want(200)
	item := read(url.Values{"operation_id": {pending}, "review": {"handoff"}})
	if len(item.Items) != 1 || item.Items[0]["review"] != "handoff" {
		t.Fatal("missing handoff")
	}
	review(login.Token, pending, "claim", uuid.NewString(), item.Items[0]["review_id"], "next shift").Want(200).JSON(&claim)
	review(login.Token, pending, "review", uuid.NewString(), claim.Operation.ID, "checked independently").Want(200)
	if count() != got || dbfx.Count(t, "SELECT count(*) FROM admin_operation WHERE id=$1 AND confirmation='pending' AND version=1", pending) != 1 {
		t.Fatal("manual review modified machine evidence")
	}
	if len(read(url.Values{"operation_id": {pending}, "review": {"review"}}).Items) != 1 {
		t.Fatal("review missing")
	}
	var audit page
	passwordCall(t, "GET", "/api/admin/audit?operation_id="+claim.Operation.ID, nil, observer.Token, testHandler.AdminAudit).Want(200).JSON(&audit)
	if len(audit.Items) != 1 || audit.Items[0]["target_id"] != pending || audit.Items[0]["action"] != "operation.claim" {
		t.Fatal("audit link not scoped to review")
	}
	dbfx.Exec(t, "UPDATE admin_operation SET confirmation='confirmed', state='succeeded', version=version+1 WHERE id=$1", pending)
	if len(read(url.Values{"operation_id": {pending}, "category": {"pending"}}).Items) != 0 || read(url.Values{"operation_id": {pending}}).Items[0]["category"] != "confirmed" {
		t.Fatal("late machine evidence was ignored")
	}
}

func TestAdminOperationInboxNamedHandover(t *testing.T) {
	login := adminHandlerSetup(t)
	org, err := testHandler.Queries.GetInternalOrganization(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	recipient := passwordRegister(t, fmt.Sprintf("shift%d", time.Now().UnixNano()))
	other := passwordRegister(t, fmt.Sprintf("other%d", time.Now().UnixNano()))
	for _, id := range []string{recipient.User.ID, other.User.ID} {
		dbfx.InsertNoID(t, "platform_role_binding", testutil.Cols{"user_id": id, "role": "on_call"}, "user_id=$1", id)
	}
	root := dbfx.Insert(t, "admin_operation", testutil.Cols{
		"organization_id": uuidToString(org.ID), "actor_kind": "user", "actor_id": login.User.ID, "actor_auth_version": 1,
		"target_kind": "task", "target_id": uuid.NewString(), "kind": "task.cancel", "state": "applied", "confirmation": "pending",
		"idempotency_key": uuid.NewString(), "payload_hash": "PRIVATE", "reason": "PRIVATE",
	})
	dbfx.Cleanup(t, "DELETE FROM admin_operation WHERE target_kind='operation' AND target_id=$1", root)
	dbfx.Cleanup(t, "DELETE FROM admin_audit_event WHERE target_kind='operation' AND target_id=$1", root)
	const path = "/api/admin/operation-inbox"
	router := chi.NewRouter()
	router.Use(middleware.Auth(testHandler.Queries, nil, nil))
	router.Post(path+"/{id}/{action}", testHandler.AdminReviewOperation)
	write := func(token, action string, previous any, recipientID string, status int) string {
		t.Helper()
		body := map[string]any{"expected_version": "1", "expected_review_id": previous, "reason": "Public audit reason"}
		if recipientID != "" {
			body["recipient_id"] = recipientID
			body["handoff_note"] = "Check the running process"
		}
		r := testutil.JSONRequest("POST", path+"/"+root+"/"+action, body)
		r.Header.Set("Authorization", "Bearer "+token)
		r.Header.Set("Idempotency-Key", uuid.NewString())
		res := testutil.Call(t, router.ServeHTTP, r).Want(status)
		if status != 200 {
			return ""
		}
		var response struct {
			Operation struct {
				ID string `json:"id"`
			} `json:"operation"`
		}
		res.JSON(&response)
		return response.Operation.ID
	}
	read := func(token, filter string, count int) map[string]any {
		t.Helper()
		var result struct {
			Items []map[string]any `json:"items"`
		}
		passwordCall(t, "GET", path+"?operation_id="+root+filter, nil, token, testHandler.AdminOperationInbox).Want(200).JSON(&result)
		if len(result.Items) != count {
			t.Fatalf("filter %q returned %d items, want %d", filter, len(result.Items), count)
		}
		if count == 0 {
			return nil
		}
		return result.Items[0]
	}
	claim := write(login.Token, "claim", nil, "", 200)
	write(login.Token, "offer", claim, "bad-id", 400)
	offer := write(login.Token, "offer", claim, recipient.User.ID, 200)
	const mine = "&assignment=mine"
	read(login.Token, mine+"&review=offer", 1)
	read(other.Token, mine, 0)
	if row := read(other.Token, "", 1); row["handoff_note"] != nil || len(row["allowed_actions"].([]any)) != 0 {
		t.Fatal("unrelated responder saw handover details or controls")
	}
	if row := read(recipient.Token, mine, 1); row["handoff_note"] != "Check the running process" || row["own_operation"] != false || row["handoff_peer_name"] == nil || len(row["allowed_actions"].([]any)) != 2 {
		t.Fatal("designated responder is missing note, party or controls")
	}
	passwordCall(t, "GET", path+"?assignment=other", nil, login.Token, testHandler.AdminOperationInbox).Want(400)
	ret := write(recipient.Token, "return", offer, "", 200)
	read(recipient.Token, mine, 0)
	read(login.Token, mine+"&review=return", 1)
	offer = write(login.Token, "offer", ret, recipient.User.ID, 200)
	write(recipient.Token, "accept", offer, "", 200)
	read(login.Token, mine, 0)
	read(recipient.Token, mine+"&review=accept", 1)
	dbfx.Exec(t, "UPDATE admin_operation SET confirmation='confirmed', state='succeeded', version=version+1 WHERE id=$1", root)
	if row := read(recipient.Token, "", 1); row["category"] != "confirmed" || len(row["allowed_actions"].([]any)) != 0 {
		t.Fatal("late acknowledgement did not supersede review controls")
	}
}
