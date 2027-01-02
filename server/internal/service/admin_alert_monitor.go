package service

import (
	"context"
	"encoding/json"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/taskfailure"
)

const (
	failureRateWindow  = 15 * time.Minute
	failureRateMinimum = 20
)

type offlineEvidence struct {
	LastSeenAt     time.Time `json:"last_seen_at"`
	OfflineMinutes int32     `json:"offline_minutes"`
}

type criticalWindow struct {
	WindowFrom time.Time `json:"window_from"`
	WindowTo   time.Time `json:"window_to"`
	Total      int64     `json:"total"`
	Failed     int64     `json:"failed"`
}

type failureRateEvidence struct {
	CriticalWindow *criticalWindow `json:"critical_window,omitempty"`
	WindowFrom     time.Time       `json:"window_from"`
	WindowTo       time.Time       `json:"window_to"`
	db.GetAdminFailureRateRow
}

type capacityEvidence struct {
	Queued         int64     `json:"queued"`
	OldestQueuedAt time.Time `json:"oldest_queued_at"`
	Reason         string    `json:"reason"`
}

// Only expose fields from the matching opening snapshot. Never forward
// arbitrary stored JSON or raw task diagnostics to other administrators.
func AdminAlertTriggerEvidence(alert db.AdminAlert) any {
	if !alert.FirstSeenAt.Valid || len(alert.TriggerEvidence) == 0 {
		return nil
	}
	// Postgres stores microseconds, whereas the scan clock has nanoseconds.
	opening := alert.FirstSeenAt.Time.Add(time.Microsecond)
	switch alert.Rule {
	case AdminAlertInstallationOffline:
		var evidence offlineEvidence
		if json.Unmarshal(alert.TriggerEvidence, &evidence) == nil && !evidence.LastSeenAt.IsZero() && evidence.OfflineMinutes >= 3 && evidence.OfflineMinutes <= 1439 && evidence.LastSeenAt.Add(time.Duration(evidence.OfflineMinutes)*time.Minute).Before(opening) {
			return evidence
		}
	case AdminAlertFailureRate:
		var evidence failureRateEvidence
		if json.Unmarshal(alert.TriggerEvidence, &evidence) == nil && evidence.WindowFrom.Before(evidence.WindowTo) && evidence.WindowTo.Before(opening) &&
			evidence.Total >= failureRateMinimum && evidence.Failed >= 0 && evidence.Failed <= evidence.Total &&
			evidence.PreviousFailed >= 0 && evidence.PreviousFailed <= evidence.PreviousTotal &&
			evidence.AffectedWorkspaces >= 0 && evidence.AffectedWorkspaces <= evidence.Failed {
			if w := evidence.CriticalWindow; w != nil && (w.Total < failureRateMinimum || w.Failed < 0 || w.Failed > w.Total || w.Failed*100 < 40*w.Total ||
				!w.WindowFrom.Before(w.WindowTo) || !w.WindowTo.After(evidence.WindowTo) || w.WindowTo.After(alert.LastSeenAt.Time.Add(time.Microsecond))) {
				evidence.CriticalWindow = nil
			}
			if !slices.Contains(taskfailure.AllReasons(), taskfailure.Reason(evidence.TopFailureCode)) {
				evidence.TopFailureCode = "unknown"
			}
			return evidence
		}
	case AdminAlertCapacityShortage:
		var evidence capacityEvidence
		if json.Unmarshal(alert.TriggerEvidence, &evidence) == nil && evidence.Queued > 0 && !evidence.OldestQueuedAt.IsZero() && evidence.OldestQueuedAt.Before(opening) {
			switch evidence.Reason {
			case "concurrency_full", "runtime_unavailable", "admission_stopped", "no_runtime", "serialization", "permission_unavailable", "reserved":
				return evidence
			}
		}
	}
	return nil
}

func offlineObservation(row db.ListAdminAlertInstallationCandidatesRow, bindings []db.ListAdminAlertInstallationEvidenceRow, alive map[string]bool, now time.Time, minutes int32) alertObservation {
	obs := alertObservation{Rule: AdminAlertInstallationOffline, SubjectID: row.SubjectID, ObservedAt: now}
	if row.Lifecycle != "active" {
		return obs
	}
	var latest time.Time
	incomplete := false
	for _, b := range bindings {
		if !b.Authorized || auth.IsTemporarilyDisabledUser(util.UUIDToString(b.PrincipalUserID), b.PrincipalEmail) {
			continue
		}
		// The runtime identity can outlive a binding. A pre-bind heartbeat
		// cannot establish connectivity for the current installation.
		var seen time.Time
		for _, ts := range []pgtype.Timestamptz{b.BindingSeenAt, b.RuntimeSeenAt} {
			if !ts.Valid || !b.AuthenticatedAt.Valid || ts.Time.Before(b.AuthenticatedAt.Time) {
				continue
			}
			if ts.Time.After(now) {
				incomplete = true
				continue
			}
			if ts.Time.After(seen) {
				seen = ts.Time
			}
		}
		if seen.IsZero() {
			incomplete = true
			continue
		}
		if seen.After(latest) {
			latest = seen
		}
		if seen.After(now.Add(-time.Duration(RuntimeClaimFreshnessSeconds)*time.Second)) ||
			b.RuntimeID.Valid && alive[util.UUIDToString(b.RuntimeID)] {
			obs.Condition, obs.ResolutionCode = "healthy", "daemon_reachable"
			return obs
		}
	}
	// Admission changes or a drained queue are never a positive heartbeat.
	// The critical in-flight detector owns new incidents while work is at risk.
	if row.Admission != "accepting" || row.InflightCount > 0 {
		return obs
	}
	if incomplete {
		obs.Condition = "unknown"
		return obs
	}
	if !latest.IsZero() && !latest.After(now.Add(-time.Duration(minutes)*time.Minute)) {
		obs.Condition = "problem"
		obs.Evidence = offlineEvidence{LastSeenAt: latest.UTC(), OfflineMinutes: minutes}
	}
	return obs
}

func (s *AdminAlertService) failureRateBatch(ctx context.Context, org pgtype.UUID, now time.Time) (alertScanBatch, error) {
	batch := alertScanBatch{Complete: true}
	from := now.Add(-failureRateWindow)
	reasons := taskfailure.AllReasons()
	codes := make([]string, len(reasons))
	for i, reason := range reasons {
		codes[i] = string(reason)
	}
	row, err := s.Queries.GetAdminFailureRate(ctx, db.GetAdminFailureRateParams{
		OrganizationID: org, KnownCodes: codes, WindowFrom: cancellationTimestamp(from),
		WindowTo: cancellationTimestamp(now), PreviousFrom: cancellationTimestamp(from.Add(-failureRateWindow)),
	})
	if err != nil {
		return batch, err
	}
	// A successful scan with insufficient traffic is not a broken detector.
	// Leave the previous condition unchanged until both windows are conclusive.
	if row.Total < failureRateMinimum {
		return batch, nil
	}
	obs := alertObservation{Rule: AdminAlertFailureRate, SubjectID: org, ObservedAt: now}
	if row.Failed*100 >= 20*row.Total {
		obs.Condition = "problem"
		obs.Critical = row.Failed*100 >= 40*row.Total
		obs.Evidence = failureRateEvidence{WindowFrom: from, WindowTo: now, GetAdminFailureRateRow: row}
	} else if row.PreviousTotal >= failureRateMinimum && row.PreviousFailed*100 < 20*row.PreviousTotal {
		obs.Condition, obs.ResolutionCode = "healthy", "failure_rate_normal"
	} else {
		return batch, nil
	}
	batch.Observations = []alertObservation{obs}
	return batch, nil
}

func (s *AdminAlertService) capacityBatch(ctx context.Context, org pgtype.UUID, state db.AdminAlertDetectorState, now, horizon time.Time, minutes int32) (alertScanBatch, error) {
	batch := alertScanBatch{}
	deployment, err := util.ParseUUID(s.DeploymentID)
	if err != nil {
		return batch, errAdminAlertDeployment
	}
	cutoff := horizon.Add(-time.Duration(minutes) * time.Minute)
	disabledIDs, disabledEmails := auth.TemporarilyDisabledUsers()
	rows, err := s.Queries.ListAdminCapacityCandidates(ctx, db.ListAdminCapacityCandidatesParams{
		OrganizationID: org, DeploymentID: deployment, ObservedAt: cancellationTimestamp(now),
		TemporarilyDisabledUserIds: disabledIDs, TemporarilyDisabledUserEmails: disabledEmails,
		Cutoff: cancellationTimestamp(cutoff), CursorID: state.CursorID, BatchLimit: adminAlertBatchSize,
		FreshSince: cancellationTimestamp(now.Add(-time.Duration(RuntimeClaimFreshnessSeconds) * time.Second)),
	})
	if err != nil {
		return batch, err
	}
	for _, row := range rows {
		batch.CursorID, batch.CursorTime = row.SubjectID, cancellationTimestamp(horizon)
		obs := alertObservation{Rule: AdminAlertCapacityShortage, SubjectID: row.SubjectID, ObservedAt: now}
		switch {
		case row.Queued == 0:
			obs.Condition, obs.ResolutionCode = "healthy", "queue_drained"
		case row.Available:
			obs.Condition, obs.ResolutionCode = "healthy", "capacity_available"
		case row.Uncertain || !row.OldestQueuedAt.Valid:
			batch.Unknown++
			continue
		case row.OldestQueuedAt.Time.After(cutoff):
			// A newer queue or a raised wait threshold does not prove recovery.
			continue
		default:
			obs.Condition = "problem"
			obs.Evidence = capacityEvidence{Queued: row.Queued, OldestQueuedAt: row.OldestQueuedAt.Time.UTC(), Reason: row.OldestReason}
		}
		batch.Observations = append(batch.Observations, obs)
	}
	batch.Complete = len(rows) < adminAlertBatchSize
	return batch, nil
}
