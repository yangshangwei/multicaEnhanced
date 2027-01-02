package service

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const (
	telemetryPageSize      = 200
	telemetryEvidenceLimit = 2000
)

// A negative observation requires an uninterrupted interval on every expected
// receiver. A slow or restarting receiver must not turn silence into downtime.
func (s *InstallationTelemetry) coverage(receivers []db.InstallationTelemetryReceiver, now time.Time) (time.Time, bool) {
	if len(receivers) != len(s.replicas) {
		return time.Time{}, false
	}
	cutoff := now
	var start time.Time
	for i, r := range receivers {
		if r.ReplicaID != s.replicas[i] || !slices.Equal(r.ExpectedReplicas, s.replicas) ||
			!r.ReceivedThrough.Valid || !r.ContinuousSince.Valid || r.ReceivedThrough.Time.After(now) ||
			r.ReceivedThrough.Time.Before(now.Add(-12*time.Second)) {
			return time.Time{}, false
		}
		if r.ReceivedThrough.Time.Before(cutoff) {
			cutoff = r.ReceivedThrough.Time
		}
		if r.ContinuousSince.Time.After(start) {
			start = r.ContinuousSince.Time
		}
	}
	return cutoff, !cutoff.Before(now.Truncate(time.Minute)) && !start.After(cutoff.Add(-telemetryFreshness))
}

func classifyInstallationTelemetry(rows []db.ListInstallationTelemetryEvidenceRow, now, cutoff time.Time, complete, truncated bool, alive map[string]bool, storeOK bool) (string, string) {
	reason := ""
	authorized := false
	for _, r := range rows {
		if !r.Authorized || auth.IsTemporarilyDisabledUser(util.UUIDToString(r.PrincipalUserID), r.PrincipalEmail) {
			continue
		}
		authorized = true
		if !r.HeartbeatAt.Valid || !r.AuthenticatedAt.Valid || r.HeartbeatAt.Time.Before(r.AuthenticatedAt.Time) {
			reason = "heartbeat_missing"
			continue
		}
		seen := r.HeartbeatAt.Time
		if seen.After(now) {
			reason = "clock_invalid"
			continue
		}
		// A single positive receipt proves reachability, even if evidence
		// about other bindings or the optional liveness store is absent.
		if seen.After(now.Add(-telemetryFreshness)) {
			return "reachable", "heartbeat_recent"
		}
		if seen.After(cutoff.Add(-telemetryFreshness)) {
			reason = "monitoring_incomplete"
			continue
		}
		// A registration or an old runtime's Redis key cannot establish
		// epoch-specific reachability, but a contradiction vetoes a negative.
		if alive[util.UUIDToString(r.RuntimeID)] ||
			(r.RuntimeSeenAt.Valid && r.RuntimeSeenAt.Time.After(cutoff.Add(-telemetryFreshness))) ||
			(r.BindingSeenAt.Valid && r.BindingSeenAt.Time.After(cutoff.Add(-telemetryFreshness))) {
			reason = "conflicting_evidence"
		}
	}
	switch {
	case truncated:
		return "unknown", "evidence_incomplete"
	case !authorized:
		return "unknown", "no_authorized_binding"
	case !complete:
		return "unknown", "monitoring_incomplete"
	case !storeOK:
		return "unknown", "liveness_unavailable"
	case reason != "":
		return "unknown", reason
	default:
		return "unreachable", "heartbeat_stale"
	}
}

func (s *InstallationTelemetry) runScans(ctx context.Context, scans <-chan pgtype.UUID) {
	for {
		select {
		case <-ctx.Done():
			return
		case org := <-scans:
			for {
				batchCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
				more, err := s.scanBatch(batchCtx, org)
				cancel()
				if err != nil && ctx.Err() == nil {
					slog.Warn("installation telemetry scan incomplete")
				}
				if !more || err != nil || ctx.Err() != nil {
					break
				}
			}
		}
	}
}

func (s *InstallationTelemetry) scanBatch(ctx context.Context, org pgtype.UUID) (bool, error) {
	owner := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	lease, err := s.queries.LeaseInstallationTelemetryScan(ctx, db.LeaseInstallationTelemetryScanParams{
		OrganizationID: org, DeploymentID: s.deployment, LeaseOwner: owner,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	rows, err := s.queries.ListInstallationTelemetryTargets(ctx, db.ListInstallationTelemetryTargetsParams{
		OrganizationID: org, DeploymentID: s.deployment, CursorID: lease.CursorID, ScanMinute: lease.ScanMinute, BatchLimit: telemetryPageSize + 1,
	})
	if err != nil {
		return false, err
	}
	more := len(rows) > telemetryPageSize
	done := db.CompleteInstallationTelemetryBatchParams{
		OrganizationID: org, DeploymentID: s.deployment, LeaseOwner: owner, ScanMinute: lease.ScanMinute, ScanComplete: !more,
	}
	if more {
		rows = rows[:telemetryPageSize]
		done.CursorID = rows[len(rows)-1].ID
	}
	active := db.RecordInstallationTelemetryBatchParams{
		OrganizationID: org, DeploymentID: s.deployment, Minute: lease.ScanMinute, ObservedAt: lease.ObservedAt,
	}
	retired := db.RecordInstallationTelemetryRetirementsParams{
		OrganizationID: org, DeploymentID: s.deployment, ObservedAt: lease.ObservedAt,
	}
	for _, target := range rows {
		switch target.Lifecycle {
		case "active":
			active.InstallationIds = append(active.InstallationIds, target.ID)
		case "retired":
			retired.InstallationIds = append(retired.InstallationIds, target.ID)
		}
	}
	if len(active.InstallationIds) > 0 {
		if err := s.observeBatch(ctx, &active); err != nil {
			return false, err
		}
	}
	// Never hold a transaction while querying Redis. Commit the cursor and
	// samples together only if this batch still owns this exact minute.
	err = WithRuntimeResourceTransaction(ctx, s.tx, s.queries, func(q *db.Queries) error {
		if len(active.InstallationIds) > 0 {
			if err := q.RecordInstallationTelemetryBatch(ctx, active); err != nil {
				return err
			}
		}
		if len(retired.InstallationIds) > 0 {
			if err := q.RecordInstallationTelemetryRetirements(ctx, retired); err != nil {
				return err
			}
		}
		n, err := q.CompleteInstallationTelemetryBatch(ctx, done)
		if err != nil {
			return err
		}
		if n != 1 {
			return errors.New("installation telemetry scan lease expired")
		}
		return nil
	})
	return more, err
}

func (s *InstallationTelemetry) observeBatch(ctx context.Context, p *db.RecordInstallationTelemetryBatchParams) error {
	receivers, err := s.queries.ListInstallationTelemetryReceivers(ctx, db.ListInstallationTelemetryReceiversParams{
		OrganizationID: p.OrganizationID, DeploymentID: s.deployment,
	})
	if err != nil {
		return err
	}
	cutoff, complete := s.coverage(receivers, p.ObservedAt.Time)
	evidence, err := s.queries.ListInstallationTelemetryEvidence(ctx, db.ListInstallationTelemetryEvidenceParams{
		OrganizationID: p.OrganizationID, DeploymentID: s.deployment, InstallationIds: p.InstallationIds,
	})
	if err != nil {
		return err
	}
	groups := make(map[pgtype.UUID][]db.ListInstallationTelemetryEvidenceRow)
	runtimes := make([]string, 0, len(evidence))
	for _, row := range evidence {
		groups[row.InstallationID] = append(groups[row.InstallationID], row)
		if row.RuntimeID.Valid && row.Authorized {
			runtimes = append(runtimes, util.UUIDToString(row.RuntimeID))
		}
	}
	var alive map[string]bool
	ok := true
	if s.liveness != nil && s.liveness.Available() && len(runtimes) > 0 {
		alive, ok = s.liveness.IsAliveBatch(ctx, runtimes)
	}
	for _, id := range p.InstallationIds {
		status, reason := classifyInstallationTelemetry(groups[id], p.ObservedAt.Time, cutoff, complete, len(evidence) > telemetryEvidenceLimit, alive, ok)
		p.Statuses = append(p.Statuses, status)
		p.Reasons = append(p.Reasons, reason)
	}
	return nil
}
