package handler

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/metrics"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// Missing measurements stay NULL. Reject an entire malformed report without
// ever allowing it to affect the independent daemon heartbeat.
func resourceSampleParams(sample protocol.InstallationResourceSample, now time.Time) (db.InsertInstallationResourceSampleParams, bool) {
	var p db.InsertInstallationResourceSampleParams
	if sample.Version != 1 || sample.Minute != now.Truncate(time.Minute).Unix() {
		return p, false
	}
	p.Minute = adminTimestamp(time.Unix(sample.Minute, 0).UTC())
	for _, item := range []struct {
		value  *float64
		target *pgtype.Float8
	}{
		{sample.CPUBusyRatio, &p.CpuBusyRatio}, {sample.MemoryUsedRatio, &p.MemoryUsedRatio},
	} {
		if item.value != nil {
			if !(*item.value >= 0 && *item.value <= 1) {
				return p, false
			}
			*item.target = pgtype.Float8{Float64: *item.value, Valid: true}
		}
	}
	for _, item := range []struct {
		value  *int64
		target *pgtype.Int8
	}{
		{sample.DiskAvailableBytes, &p.DiskAvailableBytes}, {sample.NetworkRXBytesPerSecond, &p.NetworkRxBytesPerSecond}, {sample.NetworkTXBytesPerSecond, &p.NetworkTxBytesPerSecond},
	} {
		if item.value != nil {
			if *item.value < 0 || *item.value > 1<<53-1 {
				return p, false
			}
			*item.target = pgtype.Int8{Int64: *item.value, Valid: true}
		}
	}
	return p, p.CpuBusyRatio.Valid || p.MemoryUsedRatio.Valid || p.DiskAvailableBytes.Valid || p.NetworkRxBytesPerSecond.Valid || p.NetworkTxBytesPerSecond.Valid
}

func (h *Handler) ReportInstallationResourceSample(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	source, ok := auth.PasswordSessionFromContext(r.Context())
	if !h.InstallationTelemetry.ResourcesEnabled() || !ok || source.Kind != "daemon_token" || source.BindingID == "" {
		writeError(w, http.StatusForbidden, "resource sampling is not available")
		return
	}
	rt, ok := h.requireDaemonRuntimeAccess(w, r, chi.URLParam(r, "runtimeId"))
	if !ok {
		return
	}
	var sample protocol.InstallationResourceSample
	if !passwordDecode(w, r, &sample) {
		return
	}
	if sample.BindingEpoch != strconv.FormatInt(source.BindingEpoch, 10) {
		writeError(w, http.StatusForbidden, "resource sample binding changed")
		return
	}
	p, ok := resourceSampleParams(sample, time.Now())
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid resource sample")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	var written int64
	err := service.WithRuntimeResourceTransaction(ctx, h.TxStarter, h.Queries, func(q *db.Queries) error {
		lookup := h.runtimeLookup(metrics.RuntimeLookupSourceDaemonAPI)
		lookup.Queries = q
		binding, err := service.LockManagedRuntime(ctx, lookup, rt)
		if err != nil {
			return err
		}
		if !binding.ID.Valid || binding.BindingEpoch != source.BindingEpoch {
			return service.ErrManagedRuntimeSource
		}
		installation, err := q.GetManagedInstallation(ctx, binding.InstallationID)
		if err != nil {
			return err
		}
		p.OrganizationID, p.DeploymentID, p.InstallationID = installation.OrganizationID, installation.DeploymentID, installation.ID
		p.BindingID, p.BindingEpoch = binding.ID, binding.BindingEpoch
		p.TokenHash = auth.HashToken(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
		written, err = q.InsertInstallationResourceSample(ctx, p)
		return err
	})
	if err != nil {
		if !managedRuntimeError(w, err) {
			writeError(w, http.StatusServiceUnavailable, "resource sampling unavailable")
		}
		return
	}
	if written != 1 {
		writeError(w, http.StatusConflict, "resource sample is no longer eligible")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
