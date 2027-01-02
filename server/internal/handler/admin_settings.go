package handler

import (
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/service"
)

// AdminReadConfig contains only the deployment settings this read API exposes.
// Nil retention values mean unconfigured; no value schedules deletion.
type AdminReadConfig struct {
	Configured                    bool
	AuthMode                      string
	RegistrationEnabled           bool
	RegistrationPolicy            string
	ManagedInstallationsEnabled   bool
	WorkspaceCreationEnabled      bool
	ConfirmedOperationsDays       *int
	AlertsDays                    *int
	AggregateNotificationsEnabled bool
	AlertChannels                 []string
	InvalidAlertChannels          []string
	AlertEscalationMinutes        *int32
	AuditDays                     *int
	// CollaborationMemoryMaxBytes is the effective shared-context byte limit.
	CollaborationMemoryMaxBytes int
}

func positiveAdminDays(value *int) *int {
	if value == nil || *value < 1 {
		return nil
	}
	return value
}
func (h *Handler) AdminSettings(w http.ResponseWriter, r *http.Request) {
	identity, ok := h.requirePlatformAccess(w, r, false)
	if !ok {
		return
	}
	if r.URL.RawQuery != "" {
		adminServiceError(w, r, adminQueryError())
		return
	}
	config := h.AdminReadConfig
	thresholds, err := service.LoadAdminAlertThresholds(r.Context(), h.Queries, identity.OrganizationID)
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	actions := []string{}
	if service.PlatformRoleAllows(identity.Role, service.PlatformActionConfigureAlerts) {
		actions = append(actions, service.PlatformActionConfigureAlerts)
	}
	silences, err := service.LoadAdminAlertSilences(r.Context(), h.Queries, identity.OrganizationID)
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	type silenceSetting struct {
		service.AdminAlertSilence
		AllowedActions []string `json:"allowed_actions"`
	}
	settings := make([]silenceSetting, 0, len(silences))
	for _, silence := range silences {
		settings = append(settings, silenceSetting{silence, actions})
	}
	configuration := map[string]any{"auth_mode": nil, "registration_enabled": nil, "registration_policy": nil, "managed_installations_enabled": nil, "workspace_creation_enabled": nil, "collaboration_memory_max_bytes": nil, "read_only": true, "source": "unknown"}
	quality := "unknown"
	if config.Configured {
		configuration = map[string]any{"auth_mode": config.AuthMode, "registration_enabled": config.RegistrationEnabled, "registration_policy": config.RegistrationPolicy, "managed_installations_enabled": config.ManagedInstallationsEnabled, "workspace_creation_enabled": config.WorkspaceCreationEnabled,
			"collaboration_memory_max_bytes": service.EffectiveCollaborationMemoryMaxBytes(config.CollaborationMemoryMaxBytes), "read_only": true, "source": "deployment"}
		configuration["queue_timeout"] = thresholds.Queue
		configuration["run_timeout"] = thresholds.Run
		quality = "complete"
		if thresholds.Queue.Invalid || thresholds.Run.Invalid {
			quality = "partial"
		}
	}
	operations, alerts, audit := positiveAdminDays(config.ConfirmedOperationsDays), positiveAdminDays(config.AlertsDays), positiveAdminDays(config.AuditDays)
	policy := "configured"
	if operations == nil || alerts == nil || audit == nil {
		policy = "unknown"
		if quality == "complete" {
			quality = "partial"
		}
	}
	writeJSON(w, 200, map[string]any{"scope": uuidToString(identity.OrganizationID), "as_of": time.Now().UTC().Format(time.RFC3339Nano), "data_quality": quality, "configuration": configuration,
		"alert_silences": settings, "aggregate_notifications_enabled": config.AggregateNotificationsEnabled,
		"alert_thresholds": map[string]any{
			"source": thresholds.Source, "version": strconv.FormatInt(thresholds.Version, 10),
			"queue_minutes": thresholds.Queue.Minutes, "run_minutes": thresholds.Run.Minutes, "offline_minutes": thresholds.OfflineMinutes,
			"allowed_actions": actions,
		},
		"retention": map[string]any{"confirmed_operations_days": operations, "alerts_days": alerts, "audit_days": audit, "automatic_deletion_enabled": false, "policy_source": policy}, "refresh_intervals_seconds": map[string]int{"list": 15, "detail": 5}})
}

type alertSettingsInput struct {
	OrganizationID  string `json:"organization_id"`
	ExpectedVersion string `json:"expected_version"`
	Reason          string `json:"reason"`
}

func (h *Handler) decodeAlertSettings(w http.ResponseWriter, r *http.Request, body any) (service.PlatformAdminIdentity, pgtype.UUID, bool) {
	actor, ok := h.requirePlatformAction(w, r, service.PlatformActionConfigureAlerts)
	if !ok {
		return actor, pgtype.UUID{}, false
	}
	if r.URL.RawQuery != "" {
		adminServiceError(w, r, adminQueryError())
		return actor, pgtype.UUID{}, false
	}
	key, ok := parseUUIDOrBadRequest(w, r.Header.Get("Idempotency-Key"), "idempotency key")
	return actor, key, ok && passwordDecode(w, r, body)
}

func (body alertSettingsInput) scopedVersion(w http.ResponseWriter, r *http.Request, actor service.PlatformAdminIdentity) (int64, bool) {
	org, ok := parseUUIDOrBadRequest(w, body.OrganizationID, "organization id")
	if !ok {
		return 0, false
	}
	if org != actor.OrganizationID {
		adminError(w, r, http.StatusForbidden, "admin_scope_forbidden", "The organization is outside the administrative scope")
		return 0, false
	}
	version, err := strconv.ParseInt(body.ExpectedVersion, 10, 64)
	if err != nil || version < 1 || strconv.FormatInt(version, 10) != body.ExpectedVersion {
		adminError(w, r, http.StatusBadRequest, "invalid_request", "A valid alert settings version is required")
		return 0, false
	}
	return version, true
}

func (h *Handler) AdminChangeAlertThresholds(w http.ResponseWriter, r *http.Request) {
	var body struct {
		alertSettingsInput
		QueueMinutes   int32  `json:"queue_minutes"`
		RunMinutes     int32  `json:"run_minutes"`
		OfflineMinutes *int32 `json:"offline_minutes"`
	}
	actor, key, ok := h.decodeAlertSettings(w, r, &body)
	if !ok {
		return
	}
	version, ok := body.scopedVersion(w, r, actor)
	if !ok {
		return
	}
	op, err := h.platformAdminService().ChangeAlertThresholds(r.Context(), service.AdminAlertThresholdChangeParams{
		OrganizationID: actor.OrganizationID, IdempotencyKey: key, ExpectedVersion: version,
		QueueMinutes: body.QueueMinutes, RunMinutes: body.RunMinutes, OfflineMinutes: body.OfflineMinutes, Reason: body.Reason, RequestID: adminRequestID(r),
	})
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"operation": adminOperationResponse(op), "target": map[string]string{"id": uuidToString(actor.OrganizationID)}})
}

func (h *Handler) AdminChangeAlertSilence(w http.ResponseWriter, r *http.Request) {
	var body struct {
		alertSettingsInput
		Rule            string `json:"rule"`
		DurationMinutes *int32 `json:"duration_minutes"`
	}
	actor, key, ok := h.decodeAlertSettings(w, r, &body)
	if !ok {
		return
	}
	version, ok := body.scopedVersion(w, r, actor)
	if !ok {
		return
	}
	// Only an explicit zero can end a silence before its deadline.
	if body.DurationMinutes == nil {
		adminError(w, r, http.StatusBadRequest, "invalid_request", "A silence duration is required")
		return
	}
	op, err := h.platformAdminService().ChangeAlertSilence(r.Context(), service.AdminAlertSilenceChangeParams{
		OrganizationID: actor.OrganizationID, IdempotencyKey: key, ExpectedVersion: version,
		Rule: body.Rule, DurationMinutes: *body.DurationMinutes, Reason: body.Reason, RequestID: adminRequestID(r),
	})
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"operation": adminOperationResponse(op), "target": map[string]string{"id": uuidToString(actor.OrganizationID)}})
}
