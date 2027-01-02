package handler

import (
	"context"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type telemetryGap struct {
	From   time.Time `json:"time_from"`
	To     time.Time `json:"time_to"`
	Reason string    `json:"reason_code"`
}

type resourceMetric struct {
	Value      *float64   `json:"value"`
	ReceivedAt *time.Time `json:"received_at"`
	Samples    int64      `json:"samples"`
	Coverage   *float64   `json:"coverage"`
}

type telemetrySummary struct {
	Expected      int64                      `json:"expected"`
	Reachable     int64                      `json:"reachable"`
	Unreachable   int64                      `json:"unreachable"`
	Unknown       int64                      `json:"unknown"`
	Missing       int64                      `json:"missing"`
	OnlineRate    *float64                   `json:"online_rate"`
	Coverage      *float64                   `json:"coverage"`
	GapCount      int                        `json:"gap_count"`
	GapsTruncated bool                       `json:"gaps_truncated"`
	Gaps          []telemetryGap             `json:"gaps"`
	Resources     map[string]*resourceMetric `json:"resources,omitempty"`
}

func parseTelemetryWindow(r *http.Request, actor service.PlatformAdminIdentity, now time.Time) (AdminListQuery, error) {
	scope := AdminListScope{Resource: "installation_telemetry", ActorID: uuidToString(actor.UserID), OrganizationID: uuidToString(actor.OrganizationID), Window: 31 * 24 * time.Hour}
	p, err := ParseAdminListQuery(r, scope, []string{"range"}, now)
	if err != nil {
		return p, err
	}
	q := r.URL.Query()
	if q.Has("cursor") || q.Has("limit") || q.Has("timezone") && q.Get("timezone") == "" || p.To.After(now) {
		return p, adminQueryError()
	}
	if q.Has("time_from") || q.Has("time_to") {
		if q.Get("time_from") == "" || q.Get("time_to") == "" || q.Has("range") {
			return p, adminQueryError()
		}
		return p, nil
	}
	width := 24 * time.Hour
	if q.Has("range") {
		width *= map[string]time.Duration{"24h": 1, "7d": 7, "30d": 30}[q.Get("range")]
	}
	if width == 0 {
		return p, adminQueryError()
	}
	p.To = p.AsOf.Truncate(time.Minute)
	p.From = p.To.Add(-width)
	return p, nil
}

// Count only full UTC minutes. Missing samples after first enablement remain
// in the denominator, including gaps across collector restarts.
func telemetryWindow(p AdminListQuery, meta db.GetInstallationTelemetryWindowRow) (AdminListQuery, bool) {
	if !meta.MonitoringStartedAt.Valid {
		return AdminListQuery{}, false
	}
	for _, bound := range []time.Time{meta.CreatedAt.Time, meta.MonitoringStartedAt.Time} {
		if bound.After(p.From) {
			p.From = bound.UTC()
		}
	}
	if meta.RetiredAt.Valid && meta.RetiredAt.Time.Before(p.To) {
		p.To = meta.RetiredAt.Time.UTC()
	}
	p.From = p.From.Add(time.Minute - time.Nanosecond).Truncate(time.Minute)
	p.To = p.To.Truncate(time.Minute)
	if !p.From.Before(p.To) {
		return AdminListQuery{}, false
	}
	return p, true
}

func (h *Handler) AdminInstallationTelemetry(w http.ResponseWriter, r *http.Request) {
	actor, deployment, ok := h.installationReadScope(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "installation id")
	if !ok {
		return
	}
	p, err := parseTelemetryWindow(r, actor, time.Now().UTC())
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	meta, err := h.Queries.GetInstallationTelemetryWindow(ctx, db.GetInstallationTelemetryWindowParams{
		OrganizationID: actor.OrganizationID, DeploymentID: deployment, InstallationID: id,
	})
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	window, hasWindow := telemetryWindow(p, meta)
	var effective map[string]string
	var rows []db.InstallationTelemetry
	if hasWindow {
		effective = adminWindow(window)
		rows, err = h.Queries.ListInstallationTelemetry(ctx, db.ListInstallationTelemetryParams{
			OrganizationID: actor.OrganizationID, DeploymentID: deployment, InstallationID: id,
			TimeFrom: adminTimestamp(window.From), TimeTo: adminTimestamp(window.To),
		})
		if err != nil {
			adminServiceError(w, r, err)
			return
		}
	}
	summary := summarizeTelemetry(window, rows, service.CanReadInstallationResources(actor.Role))
	quality := "complete"
	if !hasWindow {
		quality = "unknown"
	} else if summary.Missing+summary.Unknown > 0 || !window.From.Equal(p.From) || !window.To.Equal(p.To) || meta.Lifecycle == "retired" && !meta.RetiredAt.Valid {
		quality = "partial"
	}
	writeJSON(w, http.StatusOK, struct {
		telemetrySummary
		Scope               pgtype.UUID       `json:"scope"`
		DeploymentID        pgtype.UUID       `json:"deployment_id"`
		InstallationID      pgtype.UUID       `json:"installation_id"`
		AsOf                time.Time         `json:"as_of"`
		DataQuality         string            `json:"data_quality"`
		IntervalSeconds     int               `json:"interval_seconds"`
		Window              map[string]string `json:"window"`
		EffectiveWindow     map[string]string `json:"effective_window"`
		MonitoringStartedAt *string           `json:"monitoring_started_at"`
		RetiredAt           *string           `json:"retired_at"`
	}{
		telemetrySummary: summary, Scope: actor.OrganizationID, DeploymentID: deployment, InstallationID: id,
		AsOf: p.AsOf, DataQuality: quality, IntervalSeconds: 60, Window: adminWindow(p), EffectiveWindow: effective,
		MonitoringStartedAt: util.TimestampToNanoPtr(meta.MonitoringStartedAt), RetiredAt: util.TimestampToNanoPtr(meta.RetiredAt),
	})
}

// Traverse the same bounded result once for counts, gaps and latest values.
// The page limit applies to the gap list only, never to the totals.
func summarizeTelemetry(window AdminListQuery, rows []db.InstallationTelemetry, resources bool) telemetrySummary {
	s := telemetrySummary{Expected: int64(window.To.Sub(window.From) / time.Minute), Gaps: []telemetryGap{}}
	if resources {
		s.Resources = map[string]*resourceMetric{"cpu_busy_ratio": {}, "memory_used_ratio": {}, "disk_available_bytes": {}, "network_rx_bytes_per_second": {}, "network_tx_bytes_per_second": {}}
	}
	i := len(rows) - 1
	lastReason := ""
	for to := window.To; to.After(window.From); to = to.Add(-time.Minute) {
		from := to.Add(-time.Minute)
		var row db.InstallationTelemetry
		if i >= 0 && rows[i].Minute.Time.Equal(from) {
			row = rows[i]
			i--
			if resources && row.ResourceReceivedAt.Valid {
				at := row.ResourceReceivedAt.Time.UTC()
				s.Resources["cpu_busy_ratio"].record(at, row.CpuBusyRatio.Float64, row.CpuBusyRatio.Valid)
				s.Resources["memory_used_ratio"].record(at, row.MemoryUsedRatio.Float64, row.MemoryUsedRatio.Valid)
				s.Resources["disk_available_bytes"].record(at, float64(row.DiskAvailableBytes.Int64), row.DiskAvailableBytes.Valid)
				s.Resources["network_rx_bytes_per_second"].record(at, float64(row.NetworkRxBytesPerSecond.Int64), row.NetworkRxBytesPerSecond.Valid)
				s.Resources["network_tx_bytes_per_second"].record(at, float64(row.NetworkTxBytesPerSecond.Int64), row.NetworkTxBytesPerSecond.Valid)
			}
		}
		reason := ""
		switch row.Status {
		case "reachable":
			s.Reachable++
		case "unreachable":
			s.Unreachable++
		case "":
			s.Missing++
			reason = "not_sampled"
		default:
			s.Unknown++
			reason = row.Reason
			if reason == "" {
				reason = "evidence_incomplete"
			}
		}
		if reason != "" {
			if reason != lastReason {
				s.GapCount++
				if len(s.Gaps) < 100 {
					s.Gaps = append(s.Gaps, telemetryGap{from, to, reason})
				} else {
					s.GapsTruncated = true
				}
			} else if !s.GapsTruncated {
				s.Gaps[len(s.Gaps)-1].From = from
			}
		}
		lastReason = reason
	}
	valid := s.Reachable + s.Unreachable
	s.OnlineRate = adminRatio(s.Reachable, valid)
	s.Coverage = adminRatio(valid, s.Expected)
	for _, metric := range s.Resources {
		metric.Coverage = adminRatio(metric.Samples, s.Expected)
	}
	return s
}

func (m *resourceMetric) record(at time.Time, value float64, valid bool) {
	if !valid {
		return
	}
	if m.Samples == 0 {
		m.Value = &value
		m.ReceivedAt = &at
	}
	m.Samples++
}
