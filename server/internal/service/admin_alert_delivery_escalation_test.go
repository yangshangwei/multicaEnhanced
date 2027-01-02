package service

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func adminAlertEscalationFixture(t *testing.T) *adminAlertFixture {
	t.Helper()
	f := adminAlertDeliveryFixture(t)
	if err := f.alerts.Queries.EnableAdminAlertChannel(t.Context(), db.EnableAdminAlertChannelParams{OrganizationID: f.org, Channel: "escalation"}); err != nil {
		t.Fatal(err)
	}
	f.alerts.deliveryChannels = append(f.alerts.deliveryChannels, "escalation")
	f.alerts.escalationMinutes = 1
	return f
}

func TestAdminAlertDeliveryEscalationScheduleAndRecovery(t *testing.T) {
	f := adminAlertEscalationFixture(t)
	now := time.Now()
	task := f.task(t, "queued")
	alert := f.observe(t, AdminAlertQueueTimeout, task, "problem", now)
	f.observe(t, AdminAlertQueueTimeout, task, "problem", now.Add(time.Second))
	assign := f.mutation(alert, "assign")
	assign.AssigneeID = f.actor
	assigned, err := f.alerts.Mutate(adminTestContext(f.actor, 1), assign)
	if err != nil {
		t.Fatal(err)
	}
	if f.fx.Count(t, `SELECT count(*) FROM admin_alert_delivery WHERE channel='escalation' AND alert_id=$1
		AND event='escalated' AND status='queued' AND attempts=0 AND available_at=created_at+interval '1 minute'`, alert.ID) != 1 {
		t.Fatal("rescan or assignment changed the pending escalation")
	}
	type event struct {
		ID      string `json:"event_id"`
		AlertID string `json:"alert_id"`
		Event   string `json:"event"`
	}
	received := make(chan event, 4)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var e event
		if err := json.NewDecoder(r.Body).Decode(&e); err != nil || e.ID == "" || e.ID != r.Header.Get("Idempotency-Key") {
			t.Error("invalid escalation payload or idempotency key", err)
		}
		received <- e
		if len(received) == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
	}))
	defer srv.Close()
	dest := adminAlertDestination{channel: "escalation", address: srv.URL}
	process := func(want bool) {
		t.Helper()
		if work, err := dest.processNext(t.Context(), f.alerts.Queries); err != nil || work != want {
			t.Fatalf("expected work=%t, got %t, err=%v", want, work, err)
		}
	}
	process(false)
	muteDeliveryRule(t, f, AdminAlertQueueTimeout)
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET available_at=now() WHERE channel='escalation'")
	process(false)
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE channel='escalation' AND attempts=0") != 1 {
		t.Fatal("waiting for the deadline or silence consumed an attempt")
	}
	f.fx.Exec(t, "UPDATE admin_alert_detector_state SET silenced_until=now() WHERE rule='queue_timeout'")
	process(true)
	process(false)
	if f.fx.Count(t, `SELECT count(*) FROM admin_alert_delivery WHERE channel='escalation' AND status='queued'
		AND attempts=1 AND available_at>now() AND last_error='server_error'`) != 1 {
		t.Fatal("503 did not schedule a bounded retry")
	}
	f.fx.Exec(t, "UPDATE admin_alert_detector_state SET silenced_until=now()+interval '1 minute' WHERE rule='queue_timeout'")
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET available_at=now() WHERE channel='escalation'")
	process(false)
	f.fx.Exec(t, "UPDATE admin_alert_detector_state SET silenced_until=now() WHERE rule='queue_timeout'")
	process(true)
	if _, err := f.alerts.Mutate(adminTestContext(f.actor, 1), f.mutation(assigned.Target, "acknowledge")); err != nil {
		t.Fatal(err)
	}
	process(false)
	f.observe(t, AdminAlertQueueTimeout, task, "healthy", now.Add(2*time.Second))
	f.observe(t, AdminAlertQueueTimeout, task, "healthy", now.Add(3*time.Second))
	process(true)
	process(false)
	if len(received) != 3 {
		t.Fatal("expected one retry and a single recovery")
	}
	first, retry, recovery := <-received, <-received, <-received
	if first.Event != "escalated" || first.AlertID != util.UUIDToString(alert.ID) || retry != first ||
		recovery.Event != "recovered" || recovery.ID == first.ID || recovery.AlertID != first.AlertID {
		t.Fatal("escalation lost event identity or recovery scope")
	}
}

func TestAdminAlertDeliveryEscalationCancellationAndRejection(t *testing.T) {
	f := adminAlertEscalationFixture(t)
	now := time.Now()
	ack := f.observe(t, AdminAlertQueueTimeout, f.task(t, "queued"), "problem", now)
	if _, err := f.alerts.Mutate(adminTestContext(f.actor, 1), f.mutation(ack, "acknowledge")); err != nil {
		t.Fatal(err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE alert_id=$1 AND channel='escalation' AND status='suppressed'", ack.ID) != 1 {
		t.Fatal("confirmation left an escalation queued")
	}
	f.observe(t, AdminAlertQueueTimeout, ack.SubjectID, "healthy", now.Add(time.Second))
	run := f.task(t, "running")
	f.observe(t, AdminAlertRunTimeout, run, "problem", now)
	f.observe(t, AdminAlertRunTimeout, run, "healthy", now.Add(time.Second))
	f.fx.Exec(t, "UPDATE admin_alert_channel SET activated_at=now()-interval '2 minutes'")
	failed := f.task(t, "failed")
	if err := f.alerts.ScanRule(t.Context(), AdminAlertExecutionFailed); err != nil {
		t.Fatal(err)
	}
	closeFailure := f.mutation(f.observe(t, AdminAlertExecutionFailed, failed, "problem", time.Now().Add(time.Second)), "close")
	closeFailure.ResolutionCode = "handled"
	if _, err := f.alerts.Mutate(adminTestContext(f.actor, 1), closeFailure); err != nil {
		t.Fatal(err)
	}
	if f.fx.Count(t, `SELECT count(*) FROM admin_alert_delivery WHERE channel='escalation'
		AND event='escalated' AND status='suppressed' AND attempts=0 AND finished_at IS NOT NULL`) != 3 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE channel='webhook' AND event='opened' AND status='queued'") != 3 {
		t.Fatal("acknowledgement, recovery and closure must cancel only the pending escalations")
	}
	f.observe(t, AdminAlertInstallationUnreachable, f.agent, "problem", now)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer srv.Close()
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET available_at=now() WHERE channel='escalation'")
	dest := adminAlertDestination{channel: "escalation", address: srv.URL}
	if work, err := dest.processNext(t.Context(), f.alerts.Queries); err != nil || !work {
		t.Fatal("expected the remaining escalation", err)
	}
	f.observe(t, AdminAlertInstallationUnreachable, f.agent, "healthy", now.Add(time.Second))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE channel='escalation' AND status='failed' AND last_error='rejected'") != 1 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE channel='escalation' AND status IN ('queued','delivered')") != 0 {
		t.Fatal("a canceled or rejected escalation must never send a recovery")
	}
}

func TestAdminAlertDeliveryEscalationPartialGroupRetry(t *testing.T) {
	f := adminAlertEscalationFixture(t)
	f.alerts.groupByIssue = true
	fx := testutil.New(f.pool, util.UUIDToString(f.workspace), util.UUIDToString(f.actor))
	alerts := observeIssueExecutions(t, f, fx.Issue(t, "On call"), 2)
	if f.fx.Count(t, `SELECT count(*) FROM admin_alert_delivery WHERE channel='escalation'
		AND available_at=date_bin(interval '15 seconds',created_at,timestamptz 'epoch')+interval '75 seconds'`) != 2 {
		t.Fatal("group deadline must include the escalation delay")
	}
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET available_at=now() WHERE channel='escalation'")
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srv.Close()
	dest := adminAlertDestination{channel: "escalation", address: srv.URL}
	done := make(chan error, 2)
	for range cap(done) {
		go func() { _, err := dest.processNext(t.Context(), f.alerts.Queries); done <- err }()
	}
	for range cap(done) {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	if calls.Load() != 1 || f.fx.Count(t, `SELECT count(*) FROM admin_alert_delivery WHERE channel='escalation'
		AND status='queued' AND attempts=1 AND group_size=2 AND last_error='server_error'`) != 2 {
		t.Fatal("concurrent workers split the escalation or lost its retry")
	}
	if _, err := f.alerts.Mutate(adminTestContext(f.actor, 1), f.mutation(alerts[0], "acknowledge")); err != nil {
		t.Fatal(err)
	}
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET available_at=now() WHERE channel='escalation'")
	retry, err := f.alerts.Queries.ClaimAdminAlertDelivery(t.Context(), "escalation")
	if err != nil || len(retry) != 1 || retry[0].AlertID != alerts[1].ID || retry[0].Attempts != 2 || retry[0].GroupID.Valid ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE alert_id=$1 AND channel='escalation' AND attempts=1 AND status='suppressed'", alerts[0].ID) != 1 {
		t.Fatal("a partial acknowledgement must leave only the outstanding member to retry", err)
	}
}

func TestAdminAlertDeliveryEscalationConfiguration(t *testing.T) {
	const endpoint = "https://oncall.example.invalid/receive"
	for _, tc := range []struct {
		address, delay string
		minutes        int32
		invalid        bool
	}{
		{"", "1", 0, false}, {endpoint, "", 15, false}, {endpoint, " 1 ", 1, false},
		{endpoint, "43200", 43200, false}, {endpoint, "0", 0, true},
		{endpoint, "43201", 0, true}, {endpoint, "1.5", 0, true}, {endpoint, "bad", 0, true},
		{"https://user@oncall.example.invalid", "5", 0, true},
	} {
		values := map[string]string{
			"MULTICA_ADMIN_ALERT_WEBHOOK_URL":        "http://127.0.0.1/regular",
			"MULTICA_ADMIN_ALERT_ESCALATION_URL":     tc.address,
			"MULTICA_ADMIN_ALERT_ESCALATION_MINUTES": tc.delay,
		}
		channels, invalid, delay := adminAlertDestinations(func(key string) string { return values[key] }, nil)
		if delay != tc.minutes || (len(invalid) != 0) != tc.invalid || (tc.invalid && invalid[0] != "escalation") ||
			len(channels) == 0 || channels[0].channel != "webhook" || (len(channels) == 2) != (tc.minutes > 0) ||
			(tc.minutes > 0 && (channels[1].channel != "escalation" || channels[1].address != endpoint)) {
			t.Fatalf("unexpected channel configuration for delay %q", tc.delay)
		}
	}
}

func TestAdminAlertDeliveryEscalationInFlight(t *testing.T) {
	f := adminAlertEscalationFixture(t)
	q := f.alerts.Queries
	for _, tc := range []struct {
		name, outcome        string
		acknowledge, recover bool
		want                 string
	}{
		{"recovered before acceptance", "delivered", false, true, "delivered"},
		{"acknowledged then recovered", "delivered", true, true, "delivered"},
		{"acknowledged before 503", "queued", true, false, "suppressed"},
		{"recovered before 503", "queued", false, true, "suppressed"},
		{"lost response after recovery", "expired", false, true, "suppressed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			now := time.Now()
			task := f.task(t, "queued")
			alert := f.observe(t, AdminAlertQueueTimeout, task, "problem", now)
			f.fx.Exec(t, "UPDATE admin_alert_delivery SET available_at=now() WHERE alert_id=$1 AND channel='escalation'", alert.ID)
			items, err := q.ClaimAdminAlertDelivery(t.Context(), "escalation")
			if err != nil || len(items) != 1 || items[0].AlertID != alert.ID {
				t.Fatal("failed to lease escalation", err)
			}
			if tc.acknowledge {
				if _, err := f.alerts.Mutate(adminTestContext(f.actor, 1), f.mutation(alert, "acknowledge")); err != nil {
					t.Fatal(err)
				}
			}
			if tc.recover {
				resolved := f.observe(t, AdminAlertQueueTimeout, task, "healthy", now.Add(time.Second))
				if _, err := f.alerts.Mutate(adminTestContext(f.actor, 1), f.mutation(resolved, "close")); err != nil {
					t.Fatal(err)
				}
			}
			if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE channel='escalation' AND alert_id=$1 AND event='recovered'", alert.ID) != 0 {
				t.Fatal("recovery published before channel acceptance")
			}
			settle := db.SettleAdminAlertDeliveryParams{OrganizationID: f.org, AlertIds: []pgtype.UUID{alert.ID}, Channel: "escalation", Event: "escalated", LeaseToken: items[0].LeaseToken, Result: tc.outcome}
			wantRows := int64(1)
			if tc.outcome == "expired" {
				f.fx.Exec(t, "UPDATE admin_alert_delivery SET lease_until=now()-interval '1 second' WHERE id=$1", items[0].ID)
				settle.Result = "delivered"
				wantRows = 0
			}
			if n, err := q.SettleAdminAlertDelivery(t.Context(), settle); err != nil || n != wantRows {
				t.Fatal("unexpected lease result", n, err)
			}
			next, err := q.ClaimAdminAlertDelivery(t.Context(), "escalation")
			if err != nil {
				t.Fatal(err)
			}
			if tc.want == "delivered" {
				if len(next) != 1 || next[0].Event != "recovered" || next[0].AlertID != alert.ID || next[0].ID == items[0].ID {
					t.Fatal("accepted escalation lost its recovery")
				}
				settle.Event, settle.LeaseToken = "recovered", next[0].LeaseToken
				if n, err := q.SettleAdminAlertDelivery(t.Context(), settle); err != nil || n != 1 {
					t.Fatal("recovery lost its lease", err)
				}
			} else if len(next) != 0 {
				t.Fatal("unsuccessful escalation retried or sent a recovery after cancellation")
			}
			if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE id=$1 AND status=$2 AND attempts=1 AND lease_until IS NULL AND NOT escalation_stopped AND pending_recovery_at IS NULL", items[0].ID, tc.want) != 1 {
				t.Fatal("in-flight escalation did not finish cleanly")
			}
		})
	}
}

func TestAdminAlertDeliveryEscalationGroupRecoveryRace(t *testing.T) {
	f := adminAlertEscalationFixture(t)
	f.alerts.groupByIssue = true
	q := f.alerts.Queries
	fx := testutil.New(f.pool, util.UUIDToString(f.workspace), util.UUIDToString(f.actor))
	issue := fx.Issue(t, "Recovery during delivery")
	alerts := observeIssueExecutions(t, f, issue, 10)
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET available_at=now() WHERE channel='escalation'")
	items, err := q.ClaimAdminAlertDelivery(t.Context(), "escalation")
	if err != nil || len(items) != len(alerts) {
		t.Fatal("failed to lease complete escalation group", err)
	}
	// The detector encounters alerts in reverse receipt order. Both paths
	// must serialize on the same set of deliveries even if the response wins.
	var ids []pgtype.UUID
	var observations []alertObservation
	for _, item := range items {
		ids = append(ids, item.AlertID)
		for _, a := range alerts {
			if a.ID == item.AlertID {
				observations = append(observations, alertObservation{
					Rule: a.Rule, SubjectID: a.SubjectID, Condition: "healthy", ObservedAt: time.Now().Add(time.Second), ResolutionCode: "queue_left",
				})
			}
		}
	}
	slices.Reverse(observations)
	tx, err := f.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(t.Context())
	done := make(chan error, 1)
	go func() {
		_, err := f.alerts.applyObservations(t.Context(), db.New(tx), f.org, observations)
		if err == nil {
			err = tx.Commit(t.Context())
		} else {
			_ = tx.Rollback(t.Context())
		}
		done <- err
	}()
	n, err := q.SettleAdminAlertDelivery(t.Context(), db.SettleAdminAlertDeliveryParams{
		OrganizationID: f.org, AlertIds: ids, Channel: "escalation", Event: "escalated", LeaseToken: items[0].LeaseToken, Result: "delivered",
	})
	if scanErr := <-done; scanErr != nil || err != nil || n != int64(len(ids)) {
		t.Fatal("scan and receipt must both complete", scanErr, err, n)
	}
	if f.fx.Count(t, `SELECT count(*) FROM admin_alert_delivery WHERE channel='escalation' AND issue_id=$1
	    AND event='recovered' AND status='queued' AND attempts=0`, issue) != len(ids) {
		t.Fatal("each accepted member must have exactly one recovery")
	}
}
