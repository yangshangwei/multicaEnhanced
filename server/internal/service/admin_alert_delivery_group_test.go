package service

import (
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Use the real observation transaction so every execution in this scan gets
// the same database timestamp, even across a wall-clock window boundary.
func observeIssueExecutions(t *testing.T, f *adminAlertFixture, issue string, count int) []db.AdminAlert {
	t.Helper()
	fx := testutil.New(f.pool, util.UUIDToString(f.workspace), util.UUIDToString(f.actor))
	observations := make([]alertObservation, count)
	for i := range observations {
		agent := fx.Agent(t, "Private agent "+uuid.NewString(), util.UUIDToString(f.runtime))
		task := fx.Task(t, agent, testutil.Cols{"issue_id": issue, "runtime_id": f.runtime})
		observations[i] = alertObservation{Rule: AdminAlertQueueTimeout, SubjectID: util.MustParseUUID(task), Condition: "problem", ObservedAt: time.Now()}
	}
	tx, err := f.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(t.Context())
	rows, err := f.alerts.applyObservations(t.Context(), db.New(tx), f.org, observations)
	if err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	return rows
}

func TestAdminAlertDeliveryGroupLeaseAndRecovery(t *testing.T) {
	f := adminAlertDeliveryFixture(t)
	f.alerts.groupByIssue = true
	q := f.alerts.Queries
	fx := testutil.New(f.pool, util.UUIDToString(f.workspace), util.UUIDToString(f.actor))
	issue := fx.Issue(t, "Private issue")
	alerts := observeIssueExecutions(t, f, issue, 2)
	f.observe(t, AdminAlertQueueTimeout, alerts[0].SubjectID, "problem", time.Now().Add(time.Second))
	if f.fx.Count(t, `SELECT count(*) FROM admin_alert_delivery WHERE issue_id=$1 AND attempts=0
		AND available_at=date_bin(interval '15 seconds',created_at,timestamptz 'epoch')+interval '15 seconds'`, issue) != 2 {
		t.Fatal("missing issue attribution, window or event deduplication")
	}
	// The opening owns the grouping scope, including after a task disappears.
	f.fx.Exec(t, "UPDATE agent_task_queue SET issue_id=NULL")
	for _, a := range alerts {
		f.observe(t, AdminAlertQueueTimeout, a.SubjectID, "healthy", time.Now().Add(2*time.Second))
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE issue_id=$1 AND event='recovered'", issue) != 2 {
		t.Fatal("lost recovery attribution")
	}
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET available_at=now()+interval '1 minute'")
	claim := func(want int) []db.ClaimAdminAlertDeliveryRow {
		t.Helper()
		rows, err := q.ClaimAdminAlertDelivery(t.Context(), "webhook")
		if err != nil || len(rows) != want {
			t.Fatalf("claimed %d, want %d: %v", len(rows), want, err)
		}
		return rows
	}
	claim(0)
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET available_at=now()")
	first := claim(2)
	if first[0].Event != "opened" || first[1].Event != "opened" || !first[0].GroupID.Valid ||
		first[0].GroupID != first[1].GroupID || first[0].LeaseToken != first[1].LeaseToken {
		t.Fatal("opening was split or mixed with recovery")
	}
	claim(0)
	ack := db.SettleAdminAlertDeliveryParams{OrganizationID: f.org, AlertIds: []pgtype.UUID{first[0].AlertID},
		Channel: "webhook", Event: "opened", LeaseToken: first[0].LeaseToken, Result: "delivered"}
	if n, err := q.SettleAdminAlertDelivery(t.Context(), ack); err != nil || n != 0 {
		t.Fatal("partial acknowledgement applied", n, err)
	}
	ack.AlertIds = append(ack.AlertIds, first[1].AlertID)
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET lease_until=now()-interval '1 second' WHERE event='opened'")
	retry := claim(2)
	for i, row := range retry {
		if row.ID != first[i].ID || row.GroupID != first[i].GroupID || row.LeaseToken == ack.LeaseToken || row.Attempts != 2 {
			t.Fatal("takeover changed retry identity or order")
		}
	}
	if n, err := q.SettleAdminAlertDelivery(t.Context(), ack); err != nil || n != 0 {
		t.Fatal("stale lease acknowledged", n, err)
	}
	ack.LeaseToken = retry[0].LeaseToken
	if n, err := q.SettleAdminAlertDelivery(t.Context(), ack); err != nil || n != 2 {
		t.Fatal("could not acknowledge group", n, err)
	}
	recovered := claim(2)
	if recovered[0].GroupID == first[0].GroupID || recovered[0].Event != "recovered" || recovered[1].Event != "recovered" {
		t.Fatal("recovery did not form a separate group")
	}
}

func TestAdminAlertDeliveryGroupSilenceAndConcurrentClaim(t *testing.T) {
	f := adminAlertDeliveryFixture(t)
	f.alerts.groupByIssue = true
	fx := testutil.New(f.pool, util.UUIDToString(f.workspace), util.UUIDToString(f.actor))
	issue := fx.Issue(t, "Maintenance")
	alerts := observeIssueExecutions(t, f, issue, 3)
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET available_at=now()")
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srv.Close()
	dest := adminAlertDestination{channel: "webhook", address: srv.URL}
	done := make(chan error, 8)
	for range cap(done) {
		go func() { _, err := dest.processNext(t.Context(), f.alerts.Queries); done <- err }()
	}
	for range cap(done) {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	if calls.Load() != 1 || f.fx.Count(t, `SELECT count(*) FROM admin_alert_delivery
		WHERE group_size=3 AND status='queued' AND attempts=1 AND last_error='server_error'`) != 3 {
		t.Fatal("concurrent senders split the batch or lost its failure", calls.Load())
	}
	muteDeliveryRule(t, f, AdminAlertQueueTimeout)
	f.observe(t, AdminAlertQueueTimeout, alerts[0].SubjectID, "healthy", time.Now().Add(time.Second))
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET available_at=now()")
	if work, err := dest.processNext(t.Context(), f.alerts.Queries); err != nil || work {
		t.Fatal("muted retry", err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE alert_id=$1 AND status='suppressed'", alerts[0].ID) != 2 {
		t.Fatal("one resolved member should suppress its own opening and recovery")
	}
	f.fx.Exec(t, "UPDATE admin_alert_detector_state SET silenced_until=now() WHERE rule='queue_timeout'")
	rows, err := f.alerts.Queries.ClaimAdminAlertDelivery(t.Context(), "webhook")
	if err != nil || len(rows) != 2 || rows[0].GroupSize.Int32 != 2 || rows[0].Attempts != 2 ||
		f.fx.Count(t, "SELECT count(DISTINCT group_id) FROM admin_alert_delivery") != 2 {
		t.Fatal("a changed envelope must use a new ID and preserve attempts", err)
	}

	// If only one member survives the next silence, its original event ID
	// becomes the single-event idempotency key again.
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET lease_until=now()-interval '1 second' WHERE lease_token=$1", rows[0].LeaseToken)
	f.fx.Exec(t, "UPDATE admin_alert_detector_state SET silenced_until=now()+interval '1 minute' WHERE rule='queue_timeout'")
	f.observe(t, AdminAlertQueueTimeout, alerts[1].SubjectID, "healthy", time.Now().Add(time.Second))
	f.fx.Exec(t, "UPDATE admin_alert_detector_state SET silenced_until=now() WHERE rule='queue_timeout'")
	last, err := f.alerts.Queries.ClaimAdminAlertDelivery(t.Context(), "webhook")
	if err != nil || len(last) != 1 || last[0].GroupID.Valid || last[0].GroupSize.Valid || last[0].Attempts != 3 ||
		last[0].AlertID != alerts[2].ID || (last[0].ID != rows[0].ID && last[0].ID != rows[1].ID) {
		t.Fatal("single remaining retry lost its event or retained a stale group", err)
	}
	// Even with an identical deadline and routing key, a new opening cannot
	// join an envelope that was already sent as a singleton.
	fresh := observeIssueExecutions(t, f, issue, 1)
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET lease_until=now()-interval '1 second' WHERE lease_token=$1", last[0].LeaseToken)
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET available_at=now() WHERE status='queued'")
	retry, err := f.alerts.Queries.ClaimAdminAlertDelivery(t.Context(), "webhook")
	if err != nil || len(retry) != 1 || retry[0].ID != last[0].ID || retry[0].GroupID.Valid || retry[0].Attempts != 4 {
		t.Fatal("single retry acquired a fresh event", err)
	}
	next, err := f.alerts.Queries.ClaimAdminAlertDelivery(t.Context(), "webhook")
	if err != nil || len(next) != 1 || next[0].AlertID != fresh[0].ID || next[0].GroupID.Valid || next[0].Attempts != 1 {
		t.Fatal("fresh event did not retain its own first attempt", err)
	}
}

func TestAdminAlertDeliveryGroupScopeAndLimit(t *testing.T) {
	f := adminAlertDeliveryFixture(t)
	fx := testutil.New(f.pool, util.UUIDToString(f.workspace), util.UUIDToString(f.actor))
	issue := fx.Issue(t, "First")
	observeIssueExecutions(t, f, issue, 1)
	f.alerts.groupByIssue = true
	f.observe(t, AdminAlertQueueTimeout, f.task(t, "queued"), "problem", time.Now())
	f.observe(t, AdminAlertInstallationUnreachable, f.agent, "problem", time.Now())
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE issue_id IS NULL AND available_at=created_at") != 3 {
		t.Fatal("disabled, unattributed or critical event was delayed")
	}
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET available_at=now()+interval '1 hour'")
	if err := f.alerts.Queries.EnableAdminAlertChannel(t.Context(), db.EnableAdminAlertChannelParams{OrganizationID: f.org, Channel: "email"}); err != nil {
		t.Fatal(err)
	}
	f.alerts.deliveryChannels = []string{"webhook", "email"}
	alerts := observeIssueExecutions(t, f, issue, 13)
	observeIssueExecutions(t, f, fx.Issue(t, "Second"), 2)
	f.observe(t, AdminAlertRunTimeout, alerts[0].SubjectID, "problem", time.Now())
	// Make one alert from the first issue belong to an earlier window.
	f.fx.Exec(t, `UPDATE admin_alert_delivery SET available_at=CASE WHEN alert_id=$1 THEN now()-interval '15 seconds' ELSE now() END
		WHERE issue_id IS NOT NULL`, alerts[0].ID)
	seen := map[pgtype.UUID]bool{}
	sizes := map[int]int{}
	for {
		rows, err := f.alerts.Queries.ClaimAdminAlertDelivery(t.Context(), "webhook")
		if err != nil {
			t.Fatal(err)
		}
		if len(rows) == 0 {
			break
		}
		sizes[len(rows)]++
		for _, row := range rows {
			if seen[row.ID] || row.GroupID.Valid != (len(rows) > 1) || row.Channel != "webhook" ||
				row.Rule != rows[0].Rule || (row.AlertID == alerts[0].ID && len(rows) != 1) {
				t.Fatal("mixed channels, rules or windows, or a duplicate claim")
			}
			seen[row.ID] = true
		}
	}
	if len(seen) != 16 || sizes[10] != 1 || sizes[2] != 2 || sizes[1] != 2 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE channel='email' AND attempts>0") != 0 ||
		f.fx.Count(t, `SELECT count(*) FROM (SELECT group_id FROM admin_alert_delivery WHERE group_id IS NOT NULL
			GROUP BY group_id HAVING count(DISTINCT issue_id)>1) mixed`) != 0 {
		t.Fatalf("incorrect group boundaries: %v", sizes)
	}
}
