package handler

import (
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// The totals cover the entire installation, including executions whose
// bindings have disappeared. Runtime evidence has its own, separate row cap.
type adminInstallationEvidence struct {
	lifecycle, admission                    string
	admissionVersion, inflight, unconfirmed int64
	unattributed                            bool
	runtimes                                []adminInstallationRuntimeEvidence
}

type adminInstallationMaintenance struct {
	State            string  `json:"state"`
	ReasonCode       string  `json:"reason_code"`
	InflightCount    *int64  `json:"inflight_count"`
	UnconfirmedCount *int64  `json:"unconfirmed_count"`
	ObservedAt       string  `json:"observed_at"`
	HeartbeatAt      *string `json:"heartbeat_at"`
}

// Cache liveness is keyed by runtime, which can predate the current binding.
// Require an authorized database observation within the binding's lifetime.
func maintenanceHeartbeat(now time.Time, runtime adminInstallationRuntimeEvidence) pgtype.Timestamptz {
	var latest pgtype.Timestamptz
	if !runtime.Authorized || !runtime.AuthenticatedAt.Valid {
		return latest
	}
	eligible := func(seen pgtype.Timestamptz) bool {
		return seen.Valid && !seen.Time.Before(runtime.AuthenticatedAt.Time) &&
			!seen.Time.After(now) && seen.Time.After(now.Add(-service.RuntimeClaimFreshnessSeconds*time.Second))
	}
	if eligible(runtime.BindingSeen) {
		latest = runtime.BindingSeen
	}
	if runtime.Status == "online" && eligible(runtime.LastSeen) {
		latest = installationLatest(latest, runtime.LastSeen)
	}
	return latest
}

func installationMaintenance(row db.ListAdminInstallationsRow, now time.Time, evidence adminInstallationEvidence, storeOK, truncated bool) adminInstallationMaintenance {
	result := adminInstallationMaintenance{State: "unknown", ReasonCode: "evidence_incomplete", ObservedAt: now.Format(time.RFC3339Nano)}
	if evidence.admissionVersion != row.AdmissionVersion || evidence.admission != row.Admission || evidence.lifecycle != row.Lifecycle {
		return result
	}
	if !evidence.unattributed && !truncated {
		result.InflightCount = &evidence.inflight
	}
	result.UnconfirmedCount = &evidence.unconfirmed
	if truncated {
		return result
	}
	if !storeOK {
		result.ReasonCode = "liveness_unavailable"
		return result
	}
	var heartbeat pgtype.Timestamptz
	var matched int64
	missingHeartbeat := false
	for _, runtime := range evidence.runtimes {
		if evidence.inflight == 0 {
			heartbeat = installationLatest(heartbeat, maintenanceHeartbeat(now, runtime))
			continue
		}
		if runtime.MatchedInflight == 0 {
			continue
		}
		matched += runtime.MatchedInflight
		seen := maintenanceHeartbeat(now, runtime)
		// Every affected runtime must be accounted for. The oldest of their
		// latest observations determines how long we can rely on this result.
		if !seen.Valid {
			missingHeartbeat = true
		} else if !heartbeat.Valid || seen.Time.Before(heartbeat.Time) {
			heartbeat = seen
		}
	}
	if evidence.unattributed || matched != evidence.inflight {
		result.ReasonCode = "execution_unverified"
		return result
	}
	if missingHeartbeat || !heartbeat.Valid {
		result.ReasonCode = "heartbeat_unverified"
		return result
	}
	result.HeartbeatAt = timestampToNanoPtr(heartbeat)
	switch {
	case evidence.unconfirmed > 0:
		result.ReasonCode = "cancellation_unconfirmed"
	case evidence.inflight > 0:
		result.State, result.ReasonCode = "waiting", "inflight"
	default:
		result.State, result.ReasonCode = "ready", "drained"
	}
	return result
}
