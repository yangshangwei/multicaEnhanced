package service

import (
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func muteDeliveryRule(t *testing.T, f *adminAlertFixture, rule string) {
	t.Helper()
	q := f.alerts.Queries
	if err := q.EnsureAdminAlertDetector(t.Context(), db.EnsureAdminAlertDetectorParams{OrganizationID: f.org, Rule: rule}); err != nil {
		t.Fatal(err)
	}
	if _, err := q.UpdateAdminAlertSilence(t.Context(), db.UpdateAdminAlertSilenceParams{
		OrganizationID: f.org, Rule: rule, ExpectedVersion: 1, DurationMinutes: 60,
	}); err != nil {
		t.Fatal(err)
	}
}

func TestAdminAlertDeliverySilenceExpiry(t *testing.T) {
	f := adminAlertDeliveryFixture(t)
	muteDeliveryRule(t, f, AdminAlertQueueTimeout)
	task := f.task(t, "queued")
	now := time.Now().UTC()
	first := f.observe(t, AdminAlertQueueTimeout, task, "problem", now)
	f.observe(t, AdminAlertQueueTimeout, task, "unknown", now.Add(time.Second))
	later := f.observe(t, AdminAlertQueueTimeout, task, "problem", now.Add(2*time.Second))
	if first.ID != later.ID || !later.LastObservedAt.Time.After(first.LastObservedAt.Time) || !later.ConditionActive {
		t.Fatal("silence must preserve the active episode and its latest evidence")
	}
	q := f.alerts.Queries
	if items, err := q.ClaimAdminAlertDelivery(t.Context(), "webhook"); err != nil || len(items) != 0 {
		t.Fatal("silenced opening was claimable", err)
	}
	other := f.observe(t, AdminAlertRunTimeout, f.task(t, "running"), "problem", now)
	if items, err := q.ClaimAdminAlertDelivery(t.Context(), "webhook"); err != nil || len(items) != 1 || items[0].AlertID != other.ID {
		t.Fatal("a muted rule blocked an unrelated rule", err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE alert_id=$1 AND status='queued' AND attempts=0 AND lease_token IS NULL", first.ID) != 1 {
		t.Fatal("waiting for expiry consumed an attempt")
	}

	// Advance just the database deadline. No detector tick or expiry job is needed.
	f.fx.Exec(t, "UPDATE admin_alert_detector_state SET silenced_until=now() WHERE rule='queue_timeout'")
	var calls atomic.Int32
	receiver := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.WriteHeader(200)
	}))
	defer receiver.Close()
	dest := adminAlertDestination{channel: "webhook", address: receiver.URL}
	done := make(chan error, 2)
	for range 2 {
		go func() {
			_, err := dest.processNext(t.Context(), q)
			done <- err
		}()
	}
	for range 2 {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	f.observe(t, AdminAlertQueueTimeout, task, "problem", now.Add(3*time.Second))
	if work, err := dest.processNext(t.Context(), q); err != nil || work || calls.Load() != 1 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE alert_id=$1 AND status='delivered' AND attempts=1", first.ID) != 1 {
		t.Fatal("expiry created a duplicate or lost the original event", err)
	}
}

func TestAdminAlertDeliverySilenceRecovery(t *testing.T) {
	f := adminAlertDeliveryFixture(t)
	// Only the channel that already delivered the opening needs a recovery.
	if err := f.alerts.Queries.EnableAdminAlertChannel(t.Context(), db.EnableAdminAlertChannelParams{OrganizationID: f.org, Channel: "email"}); err != nil {
		t.Fatal(err)
	}
	f.alerts.deliveryChannels = append(f.alerts.deliveryChannels, "email")
	now := time.Now().UTC()
	task := f.task(t, "queued")
	first := f.observe(t, AdminAlertQueueTimeout, task, "problem", now)
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET attempts=1,status='delivered',finished_at=now() WHERE channel='email'")
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET attempts=1,last_error='server_error' WHERE channel='webhook'")
	muteDeliveryRule(t, f, AdminAlertQueueTimeout)
	q := f.alerts.Queries
	if items, err := q.ClaimAdminAlertDelivery(t.Context(), "webhook"); err != nil || len(items) != 0 {
		t.Fatal("retry was not held", err)
	}
	resolved := f.observe(t, AdminAlertQueueTimeout, task, "healthy", now.Add(time.Second))
	if resolved.Status != "resolved" || resolved.ConditionActive || resolved.ID != first.ID ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE channel='webhook' AND status='suppressed' AND finished_at IS NOT NULL") != 2 {
		t.Fatal("recovery lost evidence or left a stale pair queued")
	}
	if items, err := q.ClaimAdminAlertDelivery(t.Context(), "email"); err != nil || len(items) != 0 {
		t.Fatal("recovery was not held", err)
	}
	if _, err := q.UpdateAdminAlertSilence(t.Context(), db.UpdateAdminAlertSilenceParams{
		OrganizationID: f.org, Rule: AdminAlertQueueTimeout, ExpectedVersion: 2, DurationMinutes: 0,
	}); err != nil {
		t.Fatal(err)
	}
	if items, err := q.ClaimAdminAlertDelivery(t.Context(), "webhook"); err != nil || len(items) != 0 {
		t.Fatal("early release replayed an obsolete opening", err)
	}
	if items, err := q.ClaimAdminAlertDelivery(t.Context(), "email"); err != nil || len(items) != 1 || items[0].Event != "recovered" || items[0].AlertID != first.ID {
		t.Fatal("early release failed to close a previously delivered opening", err)
	}
}

func TestAdminAlertDeliverySilenceClosedFailure(t *testing.T) {
	f := adminAlertDeliveryFixture(t)
	muteDeliveryRule(t, f, AdminAlertExecutionFailed)
	task := f.task(t, "failed")
	f.fx.Exec(t, "UPDATE admin_alert_channel SET activated_at=now()-interval '2 minutes'")
	if err := f.alerts.ScanRule(t.Context(), AdminAlertExecutionFailed); err != nil {
		t.Fatal(err)
	}
	alert := f.observe(t, AdminAlertExecutionFailed, task, "problem", time.Now().Add(time.Second))
	p := f.mutation(alert, "close")
	p.ResolutionCode = "handled"
	if _, err := f.alerts.Mutate(adminTestContext(f.actor, 1), p); err != nil {
		t.Fatal(err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE alert_id=$1 AND status='suppressed' AND attempts=0", alert.ID) != 1 {
		t.Fatal("closing a historical failure left a stale opening queued")
	}
}

func TestAdminAlertDeliverySilenceInFlightOpening(t *testing.T) {
	f := adminAlertDeliveryFixture(t)
	now := time.Now()
	task := f.task(t, "queued")
	f.observe(t, AdminAlertQueueTimeout, task, "problem", now)
	q := f.alerts.Queries
	opens, err := q.ClaimAdminAlertDelivery(t.Context(), "webhook")
	if err != nil || len(opens) != 1 {
		t.Fatal("expected a single delivery", err)
	}
	open := opens[0]
	muteDeliveryRule(t, f, AdminAlertQueueTimeout)
	f.observe(t, AdminAlertQueueTimeout, task, "healthy", now.Add(time.Second))
	// The remote may already have accepted the in-flight send. Keep its
	// lease, event ID and recovery order, even when the response is lost.
	changed, err := q.SettleAdminAlertDelivery(t.Context(), db.SettleAdminAlertDeliveryParams{
		OrganizationID: f.org, AlertIds: []pgtype.UUID{open.AlertID}, Channel: open.Channel, Event: open.Event,
		LeaseToken: open.LeaseToken, Result: "queued",
	})
	if err != nil || changed != 1 {
		t.Fatal("silence revoked a live reservation", err)
	}
	if items, err := q.ClaimAdminAlertDelivery(t.Context(), "webhook"); err != nil || len(items) != 0 {
		t.Fatal("an in-flight retry bypassed the silence", err)
	}
	f.fx.Exec(t, "UPDATE admin_alert_detector_state SET silenced_until=now() WHERE rule='queue_timeout'")
	retry, err := q.ClaimAdminAlertDelivery(t.Context(), "webhook")
	if err != nil || len(retry) != 1 || retry[0].ID != open.ID || retry[0].Attempts != 2 {
		t.Fatal("a lost response must retry the same event before the recovery", err)
	}
}
