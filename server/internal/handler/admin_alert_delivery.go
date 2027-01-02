package handler

import (
	"context"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func (h *Handler) AdminAlertDeliveries(w http.ResponseWriter, r *http.Request) {
	actor, ok := h.requirePlatformAccess(w, r, false)
	if !ok {
		return
	}
	p, err := ParseAdminListQuery(r, AdminListScope{Resource: "alert-deliveries", ActorID: uuidToString(actor.UserID), OrganizationID: uuidToString(actor.OrganizationID), Window: 31 * 24 * time.Hour},
		[]string{"status", "channel", "alert_id"}, time.Now().UTC())
	if err != nil || !adminContains([]string{"", "queued", "delivered", "failed", "suppressed"}, p.Filters["status"]) ||
		!adminContains([]string{"", "webhook", "wecom", "dingtalk", "feishu", "email", "escalation"}, p.Filters["channel"]) {
		adminServiceError(w, r, adminQueryError())
		return
	}
	var alertID pgtype.UUID
	if value := p.Filters["alert_id"]; value != "" {
		alertID, ok = parseUUIDOrBadRequest(w, value, "alert id")
		if !ok {
			return
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	rows, err := h.Queries.ListAdminAlertDeliveries(ctx, db.ListAdminAlertDeliveriesParams{
		OrganizationID: actor.OrganizationID, TimeFrom: adminTimestamp(p.From), TimeTo: adminTimestamp(p.To), AsOf: adminTimestamp(p.AsOf),
		Status: p.Filters["status"], Channel: p.Filters["channel"], AlertID: alertID, AfterTime: adminOptionalTime(p.AfterTime), AfterID: adminFilterID(p.AfterID), PageLimit: p.Limit + 1,
	})
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	var next *string
	if len(rows) > int(p.Limit) {
		rows = rows[:p.Limit]
		last := rows[len(rows)-1]
		cursor, err := p.Cursor(last.CreatedAt.Time, uuidToString(last.ID))
		if err != nil {
			adminServiceError(w, r, err)
			return
		}
		next = &cursor
	}
	items := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		var retryAt, scheduledAt *string
		if row.Event == "escalated" && row.Status == "queued" && row.Attempts == 0 {
			row.AvailableAt.Time = row.AvailableAt.Time.UTC()
			scheduledAt = timestampToNanoPtr(row.AvailableAt)
		}
		if row.Status == "queued" && row.Attempts > 0 && !row.LeaseUntil.Valid && !row.SilencedUntil.Valid {
			retryAt = timestampToPtr(row.AvailableAt)
		}
		row.SilencedUntil.Time = row.SilencedUntil.Time.UTC()
		items = append(items, map[string]any{
			"id": uuidToString(row.ID), "alert_id": uuidToString(row.AlertID), "channel": row.Channel, "event": row.Event,
			"group_id": uuidToPtr(row.GroupID), "group_size": int4ToPtr(row.GroupSize),
			"rule": row.Rule, "severity": row.Severity, "observed_at": timestampToString(row.ObservedAt), "status": row.Status,
			"attempts": row.Attempts, "error_code": textToPtr(row.LastError), "retry_at": retryAt, "finished_at": timestampToPtr(row.FinishedAt),
			"silenced_until": timestampToNanoPtr(row.SilencedUntil), "scheduled_at": scheduledAt,
		})
	}
	config := h.AdminReadConfig
	writeJSON(w, 200, map[string]any{
		"scope": uuidToString(actor.OrganizationID), "as_of": p.AsOf.Format(time.RFC3339Nano), "window": adminWindow(p), "data_quality": "complete",
		"escalation_minutes": config.AlertEscalationMinutes,
		"items":              items, "next_cursor": next, "channels": append([]string{}, config.AlertChannels...), "invalid_channels": append([]string{}, config.InvalidAlertChannels...),
	})
}
