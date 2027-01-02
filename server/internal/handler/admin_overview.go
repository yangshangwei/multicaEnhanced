package handler

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func adminWindow(p AdminListQuery) map[string]string {
	return map[string]string{"time_from": p.From.Format(time.RFC3339Nano), "time_to": p.To.Format(time.RFC3339Nano), "timezone": p.Timezone}
}
func adminRatio(numerator, denominator int64) *float64 {
	if denominator == 0 {
		return nil
	}
	value := float64(numerator) / float64(denominator)
	return &value
}
func adminDuration(value float64) *float64 {
	if value < 0 {
		return nil
	}
	return &value
}
func adminReportedCount(value, reported int64) *int64 {
	if reported == 0 {
		return nil
	}
	return &value
}

func adminOverviewExecutionMetrics(row db.GetAdminOverviewExecutionsRow) (map[string]any, map[string]any, string) {
	unknownQueue := row.FinishedCount - row.QueueSamples - row.QueueLowerBoundSamples
	quality := "complete"
	if row.UnknownStatus > 0 || row.MissingTasks > 0 || unknownQueue > 0 || row.QueueLowerBoundSamples > 0 || row.Unfinished != row.Queued+row.Dispatched+row.Running+row.WaitingLocalDirectory+row.Deferred {
		quality = "partial"
	}
	executions := map[string]any{"completed": row.Completed, "failed": row.Failed, "cancelled": row.Cancelled, "unfinished": row.Unfinished, "queued": row.Queued, "dispatched": row.Dispatched, "running": row.Running, "waiting_local_directory": row.WaitingLocalDirectory, "deferred": row.Deferred, "success_rate": adminRatio(row.Completed, row.Completed+row.Failed), "snapshot": "current", "time_basis": "finished",
		"queue_seconds": map[string]any{"p50": adminDuration(row.QueueP50), "p95": adminDuration(row.QueueP95), "samples": row.QueueSamples, "lower_bound_samples": row.QueueLowerBoundSamples, "unknown_samples": unknownQueue},
		"run_seconds":   map[string]any{"p50": adminDuration(row.RunP50), "p95": adminDuration(row.RunP95), "samples": row.RunSamples}}
	usageQuality := "complete"
	if row.MissingTasks > 0 {
		usageQuality = "partial"
	}
	if row.ReportedTasks == 0 {
		usageQuality = "unknown"
	}
	usage := map[string]any{"input_tokens": adminReportedCount(row.InputTokens, row.ReportedTasks), "output_tokens": adminReportedCount(row.OutputTokens, row.ReportedTasks), "cache_read_tokens": adminReportedCount(row.CacheReadTokens, row.ReportedTasks), "cache_write_tokens": adminReportedCount(row.CacheWriteTokens, row.ReportedTasks), "total_tokens": adminReportedCount(row.InputTokens+row.OutputTokens+row.CacheReadTokens+row.CacheWriteTokens, row.ReportedTasks), "missing_tasks": row.MissingTasks, "unpriced_tasks": row.UnpricedTasks, "quality": usageQuality, "billing": "tokens_only"}
	return executions, usage, quality
}

func (h *Handler) overviewInstallationReadiness(ctx context.Context, identity service.PlatformAdminIdentity, deployment pgtype.UUID, asOf time.Time, stats map[string]any) (bool, error) {
	installations, err := h.Queries.ListAdminOverviewInstallations(ctx, db.ListAdminOverviewInstallationsParams{OrganizationID: identity.OrganizationID, DeploymentID: deployment})
	if err != nil {
		return false, err
	}
	if len(installations) > 10000 {
		return false, nil
	}
	totals := map[string]int64{"daemon_reachable": 0, "daemon_unreachable": 0, "ready": 0, "blocked": 0, "stopped": 0, "client_inactive": 0, "client_unknown": 0, "daemon_unknown": 0, "readiness_unknown": 0}
	if len(installations) == 0 {
		for k, v := range totals {
			stats[k] = v
		}
		return true, nil
	}
	evidence, err := h.Queries.ListAdminOverviewEvidence(ctx, db.ListAdminOverviewEvidenceParams{OrganizationID: identity.OrganizationID, DeploymentID: deployment, AsOf: adminTimestamp(asOf)})
	if err != nil {
		return false, err
	}
	if len(evidence) > 10000 {
		return false, nil
	}
	grouped := map[string][]adminInstallationRuntimeEvidence{}
	ids := []string{}
	for _, row := range evidence {
		key := uuidToString(row.InstallationID)
		grouped[key] = append(grouped[key], adminInstallationRuntimeEvidence{RuntimeID: uuidToString(row.RuntimeID), BindingID: uuidToString(row.BindingID), WorkspaceID: uuidToString(row.WorkspaceID), PrincipalID: uuidToString(row.PrincipalUserID), Provider: row.Provider, Status: row.RuntimeStatus, OfflineCode: row.OfflineCode, Capability: row.CapabilityVersion, Authorized: row.Authorized && !auth.IsTemporarilyDisabledUser(uuidToString(row.PrincipalUserID), row.PrincipalEmail), LastSeen: row.LastSeenAt, BindingSeen: row.BindingSeenAt})
		if row.RuntimeID.Valid {
			ids = append(ids, uuidToString(row.RuntimeID))
		}
	}
	configured := h.LivenessStore != nil && h.LivenessStore.Available()
	storeOK := !configured
	alive := map[string]bool{}
	if configured {
		alive, storeOK = h.LivenessStore.IsAliveBatch(ctx, ids)
	}
	for _, installation := range installations {
		client, daemon, execution := installationAxes(asOf, installation.Lifecycle, installation.Admission, installation.ClientSeenAt, grouped[uuidToString(installation.ID)], alive, configured, storeOK)
		switch client.State {
		case "inactive":
			totals["client_inactive"]++
		case "unknown":
			totals["client_unknown"]++
		}
		switch daemon.State {
		case "reachable":
			totals["daemon_reachable"]++
		case "unreachable":
			totals["daemon_unreachable"]++
		default:
			totals["daemon_unknown"]++
		}
		switch execution.State {
		case "ready":
			totals["ready"]++
		case "stopped":
			totals["stopped"]++
		case "environment_unavailable", "no_permission":
			totals["blocked"]++
		default:
			totals["readiness_unknown"]++
		}
	}
	for k, v := range totals {
		stats[k] = v
	}
	// Keep legacy all-or-unknown totals. New issue counts describe only proven
	// cases and display their unobserved population next to them.
	if totals["daemon_unknown"] > 0 {
		stats["daemon_reachable"] = nil
	}
	if totals["readiness_unknown"] > 0 {
		stats["ready"] = nil
	}
	if !storeOK {
		stats["daemon_unreachable"] = nil
		stats["blocked"] = nil
	}
	return totals["daemon_unknown"]+totals["readiness_unknown"]+totals["client_unknown"] == 0, nil
}

type adminTrendBucket struct {
	From      time.Time `json:"time_from"`
	To        time.Time `json:"time_to"`
	Completed int64     `json:"completed"`
	Failed    int64     `json:"failed"`
}

type adminFailureComparison struct {
	Today     adminTrendBucket `json:"today"`
	Yesterday adminTrendBucket `json:"yesterday"`
}

func (h *Handler) adminDailyFailures(ctx context.Context, org pgtype.UUID, local, dayStart time.Time) (*adminFailureComparison, error) {
	// An elapsed 24-hour offset would shift the comparison across DST.
	// Omit comparisons for skipped wall times and empty midnight windows.
	previous := local.AddDate(0, 0, -1)
	start := time.Date(previous.Year(), previous.Month(), previous.Day(), 0, 0, 0, 0, local.Location()).UTC()
	if previous.Hour() != local.Hour() || previous.Minute() != local.Minute() ||
		!previous.After(start) || previous.After(dayStart) || !local.After(dayStart) {
		return nil, nil
	}
	row, err := h.Queries.GetAdminFailureComparison(ctx, db.GetAdminFailureComparisonParams{
		OrganizationID: org, TodayStart: adminTimestamp(dayStart), AsOf: adminTimestamp(local.UTC()),
		YesterdayStart: adminTimestamp(start), YesterdayEnd: adminTimestamp(previous.UTC()),
	})
	if err != nil {
		return nil, err
	}
	return &adminFailureComparison{
		Today:     adminTrendBucket{From: dayStart, To: local.UTC(), Completed: row.TodayCompleted, Failed: row.TodayFailed},
		Yesterday: adminTrendBucket{From: start, To: previous.UTC(), Completed: row.YesterdayCompleted, Failed: row.YesterdayFailed},
	}, nil
}

type adminFailureRank struct {
	Kind  string  `json:"kind"`
	Key   string  `json:"key"`
	Label *string `json:"label"`
	Count int64   `json:"count"`
}

func (h *Handler) adminTrend(ctx context.Context, org pgtype.UUID, p AdminListQuery) ([]adminTrendBucket, error) {
	step := 24 * time.Hour
	if p.To.Sub(p.From) <= 24*time.Hour {
		step = time.Hour
	}
	rows, err := h.Queries.ListAdminOutcomeTrend(ctx, db.ListAdminOutcomeTrendParams{OrganizationID: org, TimeFrom: adminTimestamp(p.From), TimeTo: adminTimestamp(p.To), AsOf: adminTimestamp(p.AsOf), Seconds: int32(step / time.Second)})
	if err != nil {
		return nil, err
	}
	buckets := make([]adminTrendBucket, 0, 31)
	for start := p.From; start.Before(p.To); start = start.Add(step) {
		end := start.Add(step)
		if end.After(p.To) {
			end = p.To
		}
		buckets = append(buckets, adminTrendBucket{From: start, To: end})
	}
	for _, row := range rows {
		if row.Bucket >= 0 && int(row.Bucket) < len(buckets) {
			buckets[row.Bucket].Completed = row.Completed
			buckets[row.Bucket].Failed = row.Failed
		}
	}
	return buckets, nil
}

func (h *Handler) AdminOverview(w http.ResponseWriter, r *http.Request) {
	identity, ok := h.requirePlatformAccess(w, r, false)
	if !ok {
		return
	}
	p, err := ParseAdminListQuery(r, AdminListScope{Resource: "overview", ActorID: uuidToString(identity.UserID), OrganizationID: uuidToString(identity.OrganizationID), Window: 31 * 24 * time.Hour}, []string{"range"}, time.Now().UTC())
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	if preset, ok := p.Filters["range"]; ok {
		width := map[string]time.Duration{"24h": 24 * time.Hour, "7d": 7 * 24 * time.Hour, "30d": 30 * 24 * time.Hour}[preset]
		if width == 0 || r.URL.Query().Has("time_from") || r.URL.Query().Has("time_to") {
			adminServiceError(w, r, adminQueryError())
			return
		}
		p.From = p.AsOf.Add(-width)
	}
	if p.AfterID != "" {
		adminServiceError(w, r, adminQueryError())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	thresholds, err := service.LoadAdminAlertThresholds(ctx, h.Queries, identity.OrganizationID)
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	queueMinutes, runMinutes := thresholds.Queue.Minutes, thresholds.Run.Minutes
	outcomes, err := h.Queries.GetAdminOverviewExecutions(ctx, db.GetAdminOverviewExecutionsParams{QueueMinutes: queueMinutes, RunMinutes: runMinutes, OrganizationID: identity.OrganizationID, TimeFrom: adminTimestamp(p.From), TimeTo: adminTimestamp(p.To), AsOf: adminTimestamp(p.AsOf)})
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	deployment := adminFilterID(auth.ManagedDeploymentID())
	counts, err := h.Queries.GetAdminOverviewCounts(ctx, db.GetAdminOverviewCountsParams{TimeFrom: adminTimestamp(p.From), TimeTo: adminTimestamp(p.To), OrganizationID: identity.OrganizationID, DeploymentID: deployment, AsOf: adminTimestamp(p.AsOf)})
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	executions, usage, quality := adminOverviewExecutionMetrics(outcomes)
	installations := map[string]any{"total": nil, "retired": nil, "client_active": nil, "daemon_reachable": nil, "ready": nil, "unassociated": nil}
	if !deployment.Valid {
		quality = "partial"
		installations["reason_code"] = "deployment_unconfigured"
	} else {
		installations = map[string]any{"total": counts.Installations, "retired": counts.Retired, "client_active": counts.ClientActive, "daemon_reachable": nil, "ready": nil, "unassociated": counts.Unassociated}
		complete, err := h.overviewInstallationReadiness(ctx, identity, deployment, p.AsOf, installations)
		if err != nil {
			adminServiceError(w, r, err)
			return
		}
		if !complete {
			quality = "partial"
		}
	}
	zone, _ := time.LoadLocation(p.Timezone) // validated by ParseAdminListQuery
	local := p.AsOf.In(zone)
	dayStart := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, zone).UTC()
	activity, err := h.Queries.GetAdminExecutionActivity(ctx, db.GetAdminExecutionActivityParams{OrganizationID: identity.OrganizationID, DayStart: adminTimestamp(dayStart), AsOf: adminTimestamp(p.AsOf)})
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	comparison, err := h.adminDailyFailures(ctx, identity.OrganizationID, local, dayStart)
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	ranks := []adminFailureRank{}
	if outcomes.Failed > 0 {
		rows, err := h.Queries.ListAdminFailureRanks(ctx, db.ListAdminFailureRanksParams{
			OrganizationID: identity.OrganizationID, ActorID: identity.UserID, DeploymentID: deployment,
			TimeFrom: adminTimestamp(p.From), TimeTo: adminTimestamp(p.To), AsOf: adminTimestamp(p.AsOf), KnownReasons: adminFailureCodes,
		})
		if err != nil {
			adminServiceError(w, r, err)
			return
		}
		for _, row := range rows {
			ranks = append(ranks, adminFailureRank{Kind: row.Kind, Key: row.FilterValue, Label: adminOptionalText(row.Label), Count: row.Failures})
		}
	}
	trend, err := h.adminTrend(ctx, identity.OrganizationID, p)
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	inbox, err := h.Queries.GetAdminInboxCounts(ctx, db.GetAdminInboxCountsParams{OrganizationID: identity.OrganizationID, AsOf: adminTimestamp(p.AsOf)})
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	executions["queue_minutes"] = queueMinutes
	executions["run_minutes"] = runMinutes
	executions["long_queue"] = outcomes.LongQueue
	executions["long_run"] = outcomes.LongRun
	executions["uncertain_queue"] = outcomes.UncertainQueue
	executions["longest_wait"] = adminDuration(outcomes.LongestWait)
	impact := map[string]int64{"agents": outcomes.AffectedAgents, "workspaces": outcomes.AffectedWorkspaces, "users": outcomes.AffectedUsers, "unattributed": outcomes.FailedWithoutUser}
	writeJSON(w, 200, map[string]any{"scope": uuidToString(identity.OrganizationID), "as_of": p.AsOf.Format(time.RFC3339Nano), "window": adminWindow(p), "rule_version": strconv.FormatInt(thresholds.Version, 10), "data_quality": quality,
		"installations": installations, "executions": executions, "usage": usage,
		"activity": activity, "day_start": dayStart, "impact": impact, "trend": trend, "inbox": inbox,
		"failure_comparison": comparison, "failure_ranks": ranks,
		"reported_cost_usd_ticks": adminOptionalText(outcomes.ReportedCostTicks),
		"alerts":                  map[string]int64{"critical": counts.AlertsCritical, "open": counts.AlertsOpen, "acknowledged": counts.AlertsAcknowledged, "resolved": counts.AlertsResolved, "closed": counts.AlertsClosed}})
}
