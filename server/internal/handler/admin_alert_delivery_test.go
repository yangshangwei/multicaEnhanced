package handler

import (
	"net/url"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestAdminAlertDeliveryPage(t *testing.T) {
	login := adminHandlerSetup(t)
	org, err := testHandler.Queries.GetInternalOrganization(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	alertID := uuid.NewString()
	insert := func(orgID, channel, event string, at time.Time) string {
		return dbfx.Insert(t, "admin_alert_delivery", testutil.Cols{"organization_id": orgID, "alert_id": alertID, "channel": channel, "event": event, "rule": "queue_timeout", "severity": "warning", "observed_at": at, "created_at": at})
	}
	now := time.Now()
	older := insert(uuidToString(org.ID), "webhook", "opened", now.Add(-2*time.Minute))
	newer := insert(uuidToString(org.ID), "webhook", "recovered", now.Add(-time.Minute))
	insert(uuid.NewString(), "webhook", "opened", now.Add(-time.Second))
	insert(uuidToString(org.ID), "email", "opened", now.Add(-time.Second))
	var page struct {
		Items  []map[string]any `json:"items"`
		Cursor *string          `json:"next_cursor"`
	}
	base := "/api/admin/alert-deliveries?channel=webhook&limit=1&alert_id=" + alertID
	read := func(path string) *testutil.Response {
		return passwordCall(t, "GET", path, nil, login.Token, testHandler.AdminAlertDeliveries)
	}
	read(base).Want(200).JSON(&page)
	if len(page.Items) != 1 || page.Items[0]["id"] != newer || page.Cursor == nil {
		t.Fatal("pagination or organization isolation failed")
	}
	if page.Items[0]["group_id"] != nil || page.Items[0]["group_size"] != nil {
		t.Fatal("standalone notifications must not report a group")
	}
	for _, key := range []string{"lease_token", "lease_until", "address", "url", "subject_id", "organization_id", "issue_id"} {
		if _, found := page.Items[0][key]; found {
			t.Fatal("unexpected private field", key)
		}
	}
	cursor := url.QueryEscape(*page.Cursor)
	read(base + "&cursor=" + cursor).Want(200).JSON(&page)
	if len(page.Items) != 1 || page.Items[0]["id"] != older || page.Cursor != nil {
		t.Fatal("pagination lost deliveries")
	}
	read(base + "&cursor=" + cursor + "&status=failed").Want(400)
	read(base + "&channel=webhook").Want(400)
	read(base + "&status=bad").Want(400)
	read("/api/admin/alert-deliveries?alert_id=bad").Want(400)
	until := now.UTC().Truncate(time.Second).Add(5*time.Minute + 123456*time.Microsecond)
	dbfx.Exec(t, `INSERT INTO admin_alert_detector_state (organization_id,rule,silence_version,silenced_until)
		VALUES ($1,'queue_timeout',2,$2)
		ON CONFLICT (organization_id,rule) DO UPDATE SET silence_version=2,silenced_until=excluded.silenced_until`, org.ID, until)
	dbfx.Cleanup(t, "UPDATE admin_alert_detector_state SET silence_version=1,silenced_until=NULL WHERE organization_id=$1 AND rule='queue_timeout'", org.ID)
	groupID := uuid.NewString()
	dbfx.Exec(t, "UPDATE admin_alert_delivery SET attempts=1,issue_id=$2,group_id=$3,group_size=2 WHERE id=$1", older, uuid.NewString(), groupID)
	dbfx.Exec(t, "UPDATE admin_alert_delivery SET status='suppressed',finished_at=now() WHERE id=$1", newer)
	read(base + "&status=queued").Want(200).JSON(&page)
	if len(page.Items) != 1 || page.Items[0]["id"] != older || page.Items[0]["silenced_until"] != until.Format(time.RFC3339Nano) || page.Items[0]["retry_at"] != nil {
		t.Fatal("a held retry must show the silence deadline instead of the retry schedule")
	}
	if _, leaked := page.Items[0]["issue_id"]; leaked || page.Items[0]["group_id"] != groupID || page.Items[0]["group_size"] != float64(2) || page.Items[0]["alert_id"] != alertID {
		t.Fatal("the filtered event must retain its full group size and alert without exposing the issue")
	}
	read(base + "&status=suppressed").Want(200).JSON(&page)
	if len(page.Items) != 1 || page.Items[0]["id"] != newer || page.Items[0]["finished_at"] == nil || page.Items[0]["silenced_until"] != nil {
		t.Fatal("suppressed events must be filterable and final")
	}
	dbfx.Exec(t, "UPDATE platform_role_binding SET role='platform_observer' WHERE user_id=$1", login.User.ID)
	read(base).Want(200)
	dbfx.Exec(t, "DELETE FROM platform_role_binding WHERE user_id=$1", login.User.ID)
	read(base).Want(403)
}

func TestAdminAlertDeliveryEscalationHistory(t *testing.T) {
	login := adminHandlerSetup(t)
	org, err := testHandler.Queries.GetInternalOrganization(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	config := testHandler.AdminReadConfig
	t.Cleanup(func() { testHandler.AdminReadConfig = config })
	delay := int32(15)
	testHandler.AdminReadConfig.AlertChannels = []string{"escalation"}
	testHandler.AdminReadConfig.AlertEscalationMinutes = &delay
	now := time.Now().UTC().Truncate(time.Microsecond)
	due := now.Add(15 * time.Minute)
	alertID := uuid.NewString()
	id := dbfx.Insert(t, "admin_alert_delivery", testutil.Cols{"organization_id": org.ID, "alert_id": alertID, "channel": "escalation", "event": "escalated", "rule": "run_timeout", "severity": "warning", "observed_at": now, "available_at": due})
	path := "/api/admin/alert-deliveries?channel=escalation&alert_id=" + alertID
	read := func() map[string]any {
		t.Helper()
		var page struct {
			Items   []map[string]any `json:"items"`
			Minutes int32            `json:"escalation_minutes"`
		}
		passwordCall(t, "GET", path, nil, login.Token, testHandler.AdminAlertDeliveries).Want(200).JSON(&page)
		if page.Minutes != delay || len(page.Items) != 1 || page.Items[0]["id"] != id || page.Items[0]["event"] != "escalated" {
			t.Fatal("missing on-call channel configuration or event")
		}
		return page.Items[0]
	}
	item := read()
	if item["scheduled_at"] != due.Format(time.RFC3339Nano) || item["retry_at"] != nil {
		t.Fatal("first escalation deadline confused with retry")
	}
	for _, k := range []string{"escalation_stopped", "pending_recovery_at", "address", "url", "lease_token"} {
		if _, ok := item[k]; ok {
			t.Fatal("leaked internal field", k)
		}
	}
	dbfx.Exec(t, "UPDATE admin_alert_delivery SET attempts=1,last_error='server_error' WHERE id=$1", id)
	if item = read(); item["scheduled_at"] != nil || item["retry_at"] == nil {
		t.Fatal("retry must replace the initial schedule")
	}
}
