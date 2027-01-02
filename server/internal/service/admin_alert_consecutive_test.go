package service

import (
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func scanConsecutive(t *testing.T, f *adminAlertFixture, at time.Time) {
	t.Helper()
	f.alerts.Now = func() time.Time { return at }
	if err := f.alerts.ScanRule(t.Context(), AdminAlertConsecutiveFailures); err != nil {
		t.Fatal(err)
	}
}

func seedConsecutiveFailures(t *testing.T, f *adminAlertFixture, agent string, latest time.Time, issue string) {
	t.Helper()
	for i := range 3 {
		cols := testutil.Cols{"runtime_id": f.runtime, "status": "failed", "completed_at": latest.Add(-time.Duration(i) * time.Second)}
		if issue != "" {
			cols["issue_id"] = issue
		}
		f.fx.Task(t, agent, cols)
	}
}

func TestAdminAlertConsecutiveWindowAndEvidence(t *testing.T) {
	f := adminAlertEscalationFixture(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	agent := util.UUIDToString(f.agent)
	f.fx.Exec(t, "UPDATE admin_alert_channel SET activated_at=$1", now.Add(-time.Minute))
	task := func(number int, status string, at any) string {
		t.Helper()
		return f.fx.Task(t, agent, testutil.Cols{
			"id": fmt.Sprintf("00000000-0000-4000-8000-%012d", number), "runtime_id": f.runtime,
			"status": status, "completed_at": at,
		})
	}
	task(1, "failed", now.Add(-24*time.Hour-time.Microsecond))
	latest := now.Add(-time.Minute)
	newer := task(4, "failed", latest)
	older := task(3, "failed", latest)
	task(5, "cancelled", latest.Add(time.Second))
	task(6, "failed", nil)
	task(7, "failed", now)
	task(8, "failed", now.Add(time.Second))
	f.task(t, "running")
	scanConsecutive(t, f, now)
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert") != 0 {
		t.Fatal("two eligible failures opened an alert")
	}
	first := task(2, "failed", now.Add(-24*time.Hour))
	scanConsecutive(t, f, now)
	alert, err := f.alerts.Queries.GetLatestAdminAlert(t.Context(), db.GetLatestAdminAlertParams{
		OrganizationID: f.org, Fingerprint: alertFingerprint(AdminAlertConsecutiveFailures, f.agent),
	})
	if err != nil || alert.SubjectKind != "agent" || alert.SubjectID != f.agent || alert.Status != "open" || alert.Severity != "warning" {
		t.Fatal("expected one warning for the agent at the inclusive lower bound", err)
	}
	if _, err := f.alerts.Mutate(adminTestContext(f.actor, 1), f.mutation(alert, "close")); err == nil {
		t.Fatal("manually closed an unresolved streak")
	}
	if _, err := f.alerts.Mutate(adminTestContext(f.actor, 1), f.mutation(alert, "acknowledge")); err != nil {
		t.Fatal(err)
	}
	scanConsecutive(t, f, now.Add(2*time.Second))
	scanConsecutive(t, f, now.Add(3*time.Second))
	if f.fx.Count(t, `SELECT count(*) FROM admin_alert WHERE id=$1 AND status='acknowledged' AND condition_active
		AND occurrence_count=1 AND failure_task_ids=ARRAY[$2,$3,$4]::uuid[] AND streak_failed_at=$5`, alert.ID, newer, older, first, latest) != 1 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery") != 2 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE channel='escalation' AND status='suppressed' AND attempts=0") != 1 {
		t.Fatal("later failures replaced the opening evidence, duplicated delivery or rearmed escalation")
	}

	// The alert remains active when its window has elapsed or its evidence disappears.
	f.fx.Exec(t, "DELETE FROM agent_task_queue WHERE agent_id=$1", f.agent)
	later := now.Add(26 * time.Hour)
	task(9, "cancelled", later.Add(-time.Minute))
	task(10, "completed", nil)
	task(11, "completed", later.Add(time.Hour))
	scanConsecutive(t, f, later)
	f.fx.Exec(t, "UPDATE organization_workspace SET organization_id=$1", randomAccountKey())
	success := task(12, "completed", later.Add(-time.Second))
	scanConsecutive(t, f, later.Add(time.Second))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE condition_active AND status='acknowledged'") != 1 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_detector_state WHERE source_state='unknown' AND cycle_unknown_count=1") != 1 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE event='recovered'") != 0 {
		t.Fatal("missing or out-of-scope success was treated as recovery")
	}
	f.fx.Exec(t, "UPDATE organization_workspace SET organization_id=$1", f.org)
	scanConsecutive(t, f, later.Add(2*time.Second))
	scanConsecutive(t, f, later.Add(3*time.Second))
	if f.fx.Count(t, `SELECT count(*) FROM admin_alert WHERE id=$1 AND status='resolved' AND NOT condition_active
		AND resolution_code='agent_succeeded' AND related_task_id=$2 AND streak_succeeded_at=$3`, alert.ID, success, later.Add(-time.Second)) != 1 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE channel='webhook' AND event='recovered'") != 1 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE channel='escalation' AND event='recovered'") != 0 {
		t.Fatal("trusted success did not resolve the original alert exclusively on the opened channel")
	}
}

func TestAdminAlertConsecutiveSuccessBetweenScans(t *testing.T) {
	f := adminAlertDeliveryFixture(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	agent := util.UUIDToString(f.agent)
	f.fx.Exec(t, "UPDATE admin_alert_channel SET activated_at=$1", now.Add(-time.Hour))
	seedConsecutiveFailures(t, f, agent, now.Add(-time.Minute), "")
	scanConsecutive(t, f, now)
	success := f.fx.Task(t, agent, testutil.Cols{"status": "completed", "completed_at": now})
	seedConsecutiveFailures(t, f, agent, now.Add(3*time.Second), "")
	scanConsecutive(t, f, now.Add(4*time.Second))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE status='open' AND streak_failed_at=$1", now.Add(3*time.Second)) != 1 {
		t.Fatal("reopening required another detector cycle after a valid new streak")
	}
	scanConsecutive(t, f, now.Add(5*time.Second))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE status='resolved' AND related_task_id=$1", success) != 1 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE status='open' AND streak_failed_at=$1", now.Add(3*time.Second)) != 1 ||
		f.fx.Count(t, "SELECT count(DISTINCT alert_id) FROM admin_alert_delivery WHERE event='opened'") != 2 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE event='recovered'") != 1 {
		t.Fatal("a new streak hid the intervening recovery or recycled the previous alert")
	}
}

func TestAdminAlertConsecutiveActivationAndSilence(t *testing.T) {
	f := adminAlertEscalationFixture(t)
	now := time.Now().UTC().Truncate(time.Microsecond)
	agent := util.UUIDToString(f.agent)
	seedConsecutiveFailures(t, f, agent, now.Add(-time.Hour), "")
	scanConsecutive(t, f, now)
	success := f.fx.Task(t, agent, testutil.Cols{"status": "completed", "completed_at": now})
	scanConsecutive(t, f, now.Add(time.Second))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE status='resolved'") != 1 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery") != 0 {
		t.Fatal("channel activation discarded historical evidence or sent a historical opening or recovery")
	}
	// A retained recovery must still separate episodes after source retention.
	f.fx.Exec(t, "DELETE FROM agent_task_queue WHERE id=$1", success)
	muteDeliveryRule(t, f, AdminAlertConsecutiveFailures)
	seedConsecutiveFailures(t, f, agent, now.Add(4*time.Second), "")
	scanConsecutive(t, f, now.Add(4*time.Second))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert") != 1 {
		t.Fatal("the detector reused a pre-recovery failure for a new episode")
	}
	scanConsecutive(t, f, now.Add(5*time.Second))
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET available_at=now()")
	for _, channel := range f.alerts.deliveryChannels {
		if rows, err := f.alerts.Queries.ClaimAdminAlertDelivery(t.Context(), channel); err != nil || len(rows) != 0 {
			t.Fatal("silenced streak became claimable", channel, err)
		}
	}
	f.fx.Task(t, agent, testutil.Cols{"status": "completed", "completed_at": now.Add(6 * time.Second)})
	scanConsecutive(t, f, now.Add(7*time.Second))
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE status='suppressed' AND attempts=0") != 3 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert_delivery WHERE status='queued'") != 0 {
		t.Fatal("a muted opening, recovery or pending escalation remained sendable")
	}
}

func TestAdminAlertConsecutiveIssueAttribution(t *testing.T) {
	f := adminAlertDeliveryFixture(t)
	f.alerts.groupByIssue = true
	fx := testutil.New(f.pool, util.UUIDToString(f.workspace), util.UUIDToString(f.actor))
	issue := fx.Issue(t, "Shared issue")
	now := time.Now().UTC().Truncate(time.Microsecond)
	f.fx.Exec(t, "UPDATE admin_alert_channel SET activated_at=$1", now.Add(-time.Hour))
	interrupted := fx.Agent(t, "Interrupted", util.UUIDToString(f.runtime))
	seedConsecutiveFailures(t, f, interrupted, now.Add(-time.Minute), issue)
	fx.Task(t, interrupted, testutil.Cols{"status": "completed", "completed_at": now.Add(-time.Second)})
	for _, name := range []string{"First", "Second"} {
		agent := fx.Agent(t, name, util.UUIDToString(f.runtime))
		seedConsecutiveFailures(t, f, agent, now.Add(-time.Minute), issue)
	}
	agent := util.UUIDToString(f.agent)
	seedConsecutiveFailures(t, f, agent, now.Add(-time.Minute), issue)
	f.fx.Task(t, agent, testutil.Cols{"status": "failed", "completed_at": now.Add(-time.Second), "issue_id": fx.Issue(t, "Different issue")})
	f.alerts.Now = func() time.Time { return now }
	done := make(chan error, 2)
	for range cap(done) {
		go func() { done <- f.alerts.ScanRule(t.Context(), AdminAlertConsecutiveFailures) }()
	}
	if err := errors.Join(<-done, <-done); err != nil {
		t.Fatal(err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM admin_alert") != 3 ||
		f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE subject_id=$1", interrupted) != 0 {
		t.Fatal("concurrent scans duplicated alerts or replayed a historical streak")
	}
	if f.fx.Count(t, `SELECT count(*) FROM admin_alert_delivery d JOIN admin_alert a ON a.id=d.alert_id
		WHERE a.subject_id=$1 AND d.issue_id IS NULL AND d.available_at=d.created_at`, f.agent) != 1 {
		t.Fatal("one of several issues was used to route a mixed streak")
	}
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET available_at=now() WHERE issue_id=$1", issue)
	f.fx.Exec(t, "UPDATE admin_alert_delivery SET available_at=now()+interval '1 hour' WHERE issue_id IS NULL")
	rows, err := f.alerts.Queries.ClaimAdminAlertDelivery(t.Context(), "webhook")
	if err != nil || len(rows) != 2 || !rows[0].GroupID.Valid || rows[0].GroupID != rows[1].GroupID || rows[0].AlertID == rows[1].AlertID {
		t.Fatal("two agent alerts with the same proven issue should share one delivery", err)
	}
}

func TestAdminAlertConsecutiveBoundedCycle(t *testing.T) {
	f := newAdminAlertFixture(t)
	fx := testutil.New(f.pool, util.UUIDToString(f.workspace), util.UUIDToString(f.actor))
	now := time.Now().UTC().Truncate(time.Microsecond)
	for i := 0; i <= adminAlertBatchSize; i++ {
		agent := fx.Agent(t, fmt.Sprintf("Agent %d", i), util.UUIDToString(f.runtime))
		seedConsecutiveFailures(t, f, agent, now.Add(-24*time.Hour+2*time.Second), "")
	}
	scanConsecutive(t, f, now)
	if n := f.fx.Count(t, "SELECT count(*) FROM admin_alert"); n != adminAlertBatchSize {
		t.Fatalf("first batch opened %d alerts", n)
	}
	// The oldest failure will have aged out if the second page moves the horizon.
	scanConsecutive(t, f, now.Add(time.Minute))
	if n := f.fx.Count(t, "SELECT count(*) FROM admin_alert WHERE condition_active"); n != adminAlertBatchSize+1 {
		t.Fatalf("fixed cycle missed its last agent, got %d alerts", n)
	}
}
