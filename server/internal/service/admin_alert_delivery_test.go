package service

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func deliveryTestEvent() db.ClaimAdminAlertDeliveryRow {
	return db.ClaimAdminAlertDeliveryRow{ID: util.MustParseUUID(uuid.NewString()), AlertID: util.MustParseUUID(uuid.NewString()),
		Rule: AdminAlertQueueTimeout, Severity: "warning", Event: "opened", ObservedAt: cancellationTimestamp(time.Now())}
}

func TestAdminAlertDeliveryConfiguration(t *testing.T) {
	s := &AdminAlertService{}
	channels, invalid, err := s.StartDeliveries(t.Context(), func(string) string { return "" }, nil)
	if err != nil || len(channels)+len(invalid) != 0 || s.groupByIssue {
		t.Fatal("delivery must be opt-in")
	}
	for _, flag := range []string{"true", "false", "1", "invalid"} {
		_, _, err := s.StartDeliveries(t.Context(), func(key string) string {
			if key == "MULTICA_ADMIN_ALERT_GROUP_BY_ISSUE" {
				return flag
			}
			return ""
		}, nil)
		if err != nil || s.groupByIssue != (flag == "true") {
			t.Fatalf("unexpected grouping with %q", flag)
		}
	}
	values := map[string]string{"MULTICA_ADMIN_ALERT_WEBHOOK_URL": "http://127.0.0.1:9876/alerts", "MULTICA_ADMIN_ALERT_FEISHU_URL": "ftp://example.invalid/", "MULTICA_ADMIN_ALERT_DINGTALK_URL": "https://example.invalid/#ignored", "MULTICA_ADMIN_ALERT_EMAIL_TO": "ops@example.invalid"}
	config, invalid, _ := adminAlertDestinations(func(key string) string { return values[key] }, nil)
	if len(config) != 1 || config[0].channel != "webhook" || len(invalid) != 3 {
		t.Fatal("invalid destinations or absent SMTP accepted")
	}
}

func TestAdminAlertDeliveryHTTP(t *testing.T) {
	for _, tc := range []struct {
		channel    string
		status     int
		body, want string
	}{
		{"webhook", 204, "", ""}, {"webhook", 429, "", "rate_limited"}, {"webhook", 503, "", "server_error"},
		{"webhook", 400, "private rejection", "rejected"}, {"webhook", 307, "", "rejected"},
		{"dingtalk", 200, `{"errcode":0}`, ""}, {"wecom", 200, `{"errcode":123,"errmsg":"private"}`, "rejected"},
		{"feishu", 200, `{"code":0}`, ""}, {"feishu", 200, `{}`, "invalid_response"}, {"dingtalk", 200, strings.Repeat(" ", 8193), "invalid_response"},
	} {
		t.Run(tc.channel+"_"+tc.want, func(t *testing.T) {
			item := deliveryTestEvent()
			receiver := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/hook" || r.Method != http.MethodPost || r.Header.Get("Idempotency-Key") != util.UUIDToString(item.ID) {
					t.Error("unexpected redirect or missing event key")
				}
				var body map[string]any
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
				}
				switch tc.channel {
				case "webhook":
					if len(body) != 7 || body["alert_id"] != util.UUIDToString(item.AlertID) || body["event_id"] != util.UUIDToString(item.ID) || body["event"] != "opened" {
						t.Error("invalid metadata envelope")
					}
				case "wecom", "dingtalk":
					if body["msgtype"] != "text" || body["text"] == nil {
						t.Error("expected text robot envelope")
					}
				case "feishu":
					if body["msg_type"] != "text" || body["content"] == nil {
						t.Error("expected text robot envelope")
					}
				}
				w.Header().Set("Location", "/private")
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer receiver.Close()
			dest := adminAlertDestination{channel: tc.channel, address: receiver.URL + "/hook"}
			if got := dest.send(t.Context(), []db.ClaimAdminAlertDeliveryRow{item}); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestAdminAlertDeliveryEmail(t *testing.T) {
	srv, cleanup := startTestSMTPServer(t, testSMTPServer{})
	defer cleanup()
	host, port, err := net.SplitHostPort(srv.Addr)
	if err != nil {
		t.Fatal(err)
	}
	destinations, invalid, _ := adminAlertDestinations(func(key string) string {
		if key == "MULTICA_ADMIN_ALERT_EMAIL_TO" {
			return "ops@example.invalid"
		}
		return ""
	}, &EmailService{smtpHost: host, smtpPort: port, fromEmail: "alerts@example.invalid"})
	if len(destinations) != 1 || len(invalid) != 0 || destinations[0].send(t.Context(), []db.ClaimAdminAlertDeliveryRow{deliveryTestEvent()}) != "" {
		t.Fatal("local SMTP relay not used")
	}
	if code := destinations[0].send(t.Context(), deliveryTestGroup("email", 10)); code != "" {
		t.Fatal("grouped mail failed", code)
	}
}

func deliveryTestGroup(channel string, size int) []db.ClaimAdminAlertDeliveryRow {
	group := util.MustParseUUID(uuid.NewString())
	items := make([]db.ClaimAdminAlertDeliveryRow, size)
	for i := range items {
		items[i] = deliveryTestEvent()
		items[i].Channel = channel
		items[i].GroupID = group
		items[i].GroupSize = pgtype.Int4{Int32: int32(size), Valid: true}
	}
	return items
}

func TestAdminAlertDeliveryGroupHTTP(t *testing.T) {
	for _, channel := range []string{"webhook", "wecom", "dingtalk", "feishu"} {
		t.Run(channel, func(t *testing.T) {
			items := deliveryTestGroup(channel, 10)
			groupID := util.UUIDToString(items[0].GroupID)
			receiver := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Idempotency-Key") != groupID {
					t.Error("missing group key")
				}
				if channel == "webhook" {
					var body map[string]any
					if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
						t.Error(err)
						return
					}
					events := make([]any, len(items))
					for i, item := range items {
						alert := util.UUIDToString(item.AlertID)
						events[i] = map[string]any{"event_id": util.UUIDToString(item.ID), "alert_id": alert,
							"path": "/admin/alerts/" + alert, "observed_at": item.ObservedAt.Time.UTC().Format(time.RFC3339Nano)}
					}
					want := map[string]any{"group_id": groupID, "group_size": float64(len(items)), "events": events,
						"event": "opened", "rule": "queue_timeout", "severity": "warning"}
					if !reflect.DeepEqual(body, want) {
						t.Error("unexpected group envelope or member order")
					}
					return
				}
				var body struct {
					Text    struct{ Content string }
					Content struct{ Text string }
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
					return
				}
				text := body.Text.Content
				if channel == "feishu" {
					text = body.Content.Text
				}
				if len(text) > 2048 || !strings.Contains(text, groupID) || !strings.Contains(text, "10 alerts") {
					t.Error("unexpected robot group summary")
				}
				for _, item := range items {
					if !strings.Contains(text, util.UUIDToString(item.ID)) || !strings.Contains(text, "/admin/alerts/"+util.UUIDToString(item.AlertID)) {
						t.Error("missing robot group member")
					}
				}
				_, _ = w.Write([]byte(`{"errcode":0,"code":0}`))
			}))
			defer receiver.Close()
			dest := adminAlertDestination{channel: channel, address: receiver.URL}
			if code := dest.send(t.Context(), items); code != "" {
				t.Fatal("grouped delivery failed", code)
			}
			if code := dest.send(t.Context(), deliveryTestGroup(channel, 11)); code != "rejected" {
				t.Fatal("oversized group accepted")
			}
			mixed := deliveryTestGroup(channel, 2)
			mixed[1].Event = "recovered"
			if code := dest.send(t.Context(), mixed); code != "rejected" {
				t.Fatal("mixed delivery types accepted")
			}
		})
	}
}

func adminAlertDeliveryFixture(t *testing.T) *adminAlertFixture {
	t.Helper()
	f := newAdminAlertFixture(t)
	f.fx.Exec(t, "CREATE TABLE admin_alert_channel (LIKE public.admin_alert_channel INCLUDING ALL)")
	f.fx.Exec(t, "CREATE TABLE admin_alert_delivery (LIKE public.admin_alert_delivery INCLUDING ALL)")
	if err := f.alerts.Queries.EnableAdminAlertChannel(t.Context(), db.EnableAdminAlertChannelParams{OrganizationID: f.org, Channel: "webhook"}); err != nil {
		t.Fatal(err)
	}
	f.alerts.deliveryChannels = []string{"webhook"}
	return f
}

func TestAdminAlertDeliveryOrderedRetryAndRecovery(t *testing.T) {
	f := adminAlertDeliveryFixture(t)
	task := f.task(t, "queued")
	now := time.Now()
	first := f.observe(t, AdminAlertQueueTimeout, task, "problem", now)
	f.observe(t, AdminAlertQueueTimeout, task, "problem", now.Add(time.Second))
	f.observe(t, AdminAlertQueueTimeout, task, "unknown", now.Add(2*time.Second))
	f.observe(t, AdminAlertQueueTimeout, task, "healthy", now.Add(3*time.Second))
	f.observe(t, AdminAlertQueueTimeout, task, "healthy", now.Add(4*time.Second))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE alert_id=$1", first.ID) != 2 {
		t.Fatal("expected exactly one open and one recovery")
	}
	type event struct {
		ID    string `json:"event_id"`
		Event string `json:"event"`
	}
	received := make(chan event, 4)
	receiver := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var data event
		if err := json.NewDecoder(r.Body).Decode(&data); err != nil {
			t.Error(err)
		}
		received <- data
		if len(received) == 1 {
			w.WriteHeader(503)
		}
	}))
	defer receiver.Close()
	dest := adminAlertDestination{channel: "webhook", address: receiver.URL}
	process := func(want bool) {
		t.Helper()
		got, err := dest.processNext(t.Context(), f.alerts.Queries)
		if err != nil || got != want {
			t.Fatalf("processed=%v, err=%v", got, err)
		}
	}
	process(true)
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE event='opened' AND attempts=1 AND status='queued' AND last_error='server_error' AND available_at>now()") != 1 {
		t.Fatal("transient failure not retried")
	}
	process(false)
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET available_at=now() WHERE event='opened'")
	process(true)
	process(true)
	process(false)
	if len(received) != 3 {
		t.Fatal("unexpected number of sends")
	}
	a, b, c := <-received, <-received, <-received
	if a.ID == "" || a != b || a.Event != "opened" || c.Event != "recovered" || a.ID == c.ID {
		t.Fatal("retry identity or recovery ordering changed")
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE status='delivered' AND last_error IS NULL AND finished_at IS NOT NULL") != 2 {
		t.Fatal("missing final outcome")
	}
}

func TestAdminAlertDeliveryRollbackAndExpiry(t *testing.T) {
	f := adminAlertDeliveryFixture(t)
	task := f.task(t, "queued")
	tx, err := f.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(t.Context())
	_, err = f.alerts.applyObservations(t.Context(), db.New(tx), f.org, []alertObservation{{Rule: AdminAlertQueueTimeout, SubjectID: task, Condition: "problem", ObservedAt: time.Now()}})
	if err != nil {
		t.Fatal(err)
	}
	if err = tx.Rollback(t.Context()); err != nil {
		t.Fatal(err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery") != 0 {
		t.Fatal("rollback published a delivery")
	}
	f.observe(t, AdminAlertQueueTimeout, task, "problem", time.Now())
	q := f.alerts.Queries
	leases, err := q.ClaimAdminAlertDelivery(t.Context(), "webhook")
	if err != nil || len(leases) != 1 {
		t.Fatal("expected a single delivery", err)
	}
	lease := leases[0]
	if items, err := q.ClaimAdminAlertDelivery(t.Context(), "webhook"); err != nil || len(items) != 0 {
		t.Fatal("live claim was reused", err)
	}
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET lease_until=now()-interval '1 minute', attempts=5")
	changed, err := q.SettleAdminAlertDelivery(t.Context(), db.SettleAdminAlertDeliveryParams{OrganizationID: f.org, AlertIds: []pgtype.UUID{lease.AlertID}, Event: lease.Event, Channel: lease.Channel, LeaseToken: lease.LeaseToken, Result: "delivered"})
	if err != nil || changed != 0 {
		t.Fatal("expired lease committed", err)
	}
	dest := adminAlertDestination{channel: "webhook"}
	if work, err := dest.processNext(t.Context(), q); err != nil || !work {
		t.Fatal(err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE status='failed' AND last_error='lease_expired'") != 1 {
		t.Fatal("retry bound exceeded")
	}
}

func TestAdminAlertDeliveryHistoricalFailuresAndDisabled(t *testing.T) {
	f := adminAlertDeliveryFixture(t)
	old := f.task(t, "failed")
	if err := f.alerts.ScanRule(t.Context(), AdminAlertExecutionFailed); err != nil {
		t.Fatal(err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE subject_id=$1", old) != 1 || f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery") != 0 {
		t.Fatal("preactivation history paged the operator")
	}
	recent := f.task(t, "failed")
	f.fx.Exec(t, "UPDATE agent_task_queue SET completed_at=now() WHERE id=$1", recent)
	if err := f.alerts.processFailureHints(t.Context(), []pgtype.UUID{recent}); err != nil {
		t.Fatal(err)
	}
	if err := f.alerts.ScanRule(t.Context(), AdminAlertExecutionFailed); err != nil {
		t.Fatal(err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery") != 1 {
		t.Fatal("failure hint and rescan must share one delivery")
	}
	f.alerts.deliveryChannels = nil
	f.observe(t, AdminAlertQueueTimeout, f.task(t, "queued"), "problem", time.Now())
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery") != 1 {
		t.Fatal("disabled channel produced new work")
	}
}

func TestAdminAlertDeliveryIndependentChannels(t *testing.T) {
	f := adminAlertDeliveryFixture(t)
	q := f.alerts.Queries
	f.fx.Exec(t, "UPDATE admin_alert_channel SET activated_at=now()-interval '10 minutes'")
	for _, channel := range []string{"webhook", "wecom"} {
		if err := q.EnableAdminAlertChannel(t.Context(), db.EnableAdminAlertChannelParams{OrganizationID: f.org, Channel: channel}); err != nil {
			t.Fatal(err)
		}
	}
	f.alerts.deliveryChannels = []string{"webhook", "wecom"}
	// This failure is after the initial Webhook activation but before the
	// restart and first WeCom activation. Only the original channel gets it.
	f.task(t, "failed")
	if err := f.alerts.ScanRule(t.Context(), AdminAlertExecutionFailed); err != nil {
		t.Fatal(err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery") != 1 || f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE channel='webhook'") != 1 {
		t.Fatal("restart lost a failure or new channel replayed old data")
	}
	if items, err := q.ClaimAdminAlertDelivery(t.Context(), "wecom"); err != nil || len(items) != 0 {
		t.Fatal("claim crossed channel boundary", err)
	}
	task := f.task(t, "queued")
	alert := f.observe(t, AdminAlertQueueTimeout, task, "problem", time.Now())
	f.observe(t, AdminAlertQueueTimeout, task, "healthy", time.Now().Add(time.Second))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE alert_id=$1", alert.ID) != 4 {
		t.Fatal("each channel must have its own pair of events")
	}
	claimed, err := q.ClaimAdminAlertDelivery(t.Context(), "wecom")
	if err != nil || len(claimed) != 1 || claimed[0].Event != "opened" || claimed[0].AlertID != alert.ID {
		t.Fatal("incorrect first claim", err)
	}
	first := claimed[0]
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET lease_until=now()-interval '1 second' WHERE id=$1", first.ID)
	next, err := q.ClaimAdminAlertDelivery(t.Context(), "wecom")
	if err != nil || len(next) != 1 || next[0].ID != first.ID || next[0].LeaseToken == first.LeaseToken || next[0].Attempts != 2 {
		t.Fatal("reclaim must rotate lease and preserve event ID", err)
	}
	changed, err := q.SettleAdminAlertDelivery(t.Context(), db.SettleAdminAlertDeliveryParams{OrganizationID: f.org, AlertIds: []pgtype.UUID{first.AlertID}, Channel: first.Channel, Event: first.Event, LeaseToken: first.LeaseToken, Result: "delivered"})
	if err != nil || changed != 0 {
		t.Fatal("superseded sender overwrote current lease", err)
	}
	// The retry and recovery of a different channel must remain independent.
	if count := f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE channel='webhook' AND attempts>0"); count != 0 {
		t.Fatal("unrelated channel affected", count)
	}
}

func TestAdminAlertDeliveryRetryLimit(t *testing.T) {
	f := adminAlertDeliveryFixture(t)
	f.observe(t, AdminAlertQueueTimeout, f.task(t, "queued"), "problem", time.Now())
	receiver := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(503) }))
	defer receiver.Close()
	dest := adminAlertDestination{channel: "webhook", address: receiver.URL}
	for attempt := 1; attempt <= 5; attempt++ {
		f.fx.Exec(t, "UPDATE admin_alert_delivery SET available_at=now()")
		if work, err := dest.processNext(t.Context(), f.alerts.Queries); err != nil || !work {
			t.Fatal("failed to deliver attempt", attempt, err)
		}
	}
	if work, err := dest.processNext(t.Context(), f.alerts.Queries); err != nil || work {
		t.Fatal("unbounded delivery attempts", err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE status='failed' AND attempts=5 AND last_error='server_error' AND finished_at IS NOT NULL") != 1 {
		t.Fatal("exhausted delivery was not recorded")
	}
}
