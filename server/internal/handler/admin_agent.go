package handler

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func (h *Handler) AdminAgents(w http.ResponseWriter, r *http.Request) {
	h.readAdminAgents(w, r, false)
}

func (h *Handler) AdminAgent(w http.ResponseWriter, r *http.Request) {
	h.readAdminAgents(w, r, true)
}

func (h *Handler) readAdminAgents(w http.ResponseWriter, r *http.Request, detail bool) {
	identity, ok := h.requirePlatformAccess(w, r, false)
	if !ok {
		return
	}
	filters := []string{"q", "workspace_id", "include_archived"}
	var agentID, workspaceID pgtype.UUID
	if detail {
		agentID, ok = parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "agent id")
		if !ok {
			return
		}
		filters = nil
	}
	scope := AdminListScope{Resource: "agents", ActorID: uuidToString(identity.UserID), OrganizationID: uuidToString(identity.OrganizationID), Window: 31 * 24 * time.Hour}
	p, err := ParseAdminListQuery(r, scope, filters, time.Now().UTC())
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	params := r.URL.Query()
	search := p.Filters["q"]
	archive, hasArchive := p.Filters["include_archived"]
	if (detail && (params.Has("cursor") || params.Has("limit"))) || (hasArchive && archive != "true" && archive != "false") ||
		len(search) > 128 || strings.ContainsRune(search, 0) {
		adminServiceError(w, r, adminQueryError())
		return
	}
	if value, present := p.Filters["workspace_id"]; present {
		workspaceID, ok = parseUUIDOrBadRequest(w, value, "workspace id")
		if !ok {
			return
		}
	}
	if p.Filters["time_from"] == "" {
		p.From = p.To.Add(-24 * time.Hour)
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	rows, err := h.Queries.ListAdminAgents(ctx, db.ListAdminAgentsParams{
		ActorID: identity.UserID, OrganizationID: identity.OrganizationID, DeploymentID: adminFilterID(auth.ManagedDeploymentID()),
		AgentID: agentID, WorkspaceID: workspaceID, Search: search, IncludeArchived: detail || archive == "true",
		AsOf: adminTimestamp(p.AsOf), TimeFrom: adminTimestamp(p.From), TimeTo: adminTimestamp(p.To),
		AfterTime: adminOptionalTime(p.AfterTime), AfterID: adminFilterID(p.AfterID), PageLimit: p.Limit + 1,
	})
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	response := map[string]any{"scope": scope.OrganizationID, "as_of": p.AsOf.Format(time.RFC3339Nano), "window": adminWindow(p), "data_quality": "complete"}
	if len(rows) > int(p.Limit) {
		rows = rows[:p.Limit]
		last := rows[len(rows)-1]
		cursor, err := p.Cursor(last.CreatedAt.Time, uuidToString(last.ID))
		if err != nil {
			adminServiceError(w, r, err)
			return
		}
		response["next_cursor"] = cursor
	} else if !detail {
		response["next_cursor"] = nil
	}
	items := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		if row.MissingTasks > 0 || row.RunSamples < row.Completed+row.Failed || row.ReportedTasks+row.MissingTasks != row.Completed+row.Failed+row.Cancelled {
			response["data_quality"] = "partial"
		}
		items = append(items, adminAgentResponse(row))
	}
	if detail {
		if len(items) == 0 {
			adminError(w, r, 404, "admin_not_found", "The agent was not found")
			return
		}
		response["agent"] = items[0]
	} else {
		response["items"] = items
	}
	writeJSON(w, 200, response)
}

func adminAgentResponse(row db.ListAdminAgentsRow) map[string]any {
	var last map[string]any
	if row.FailureID.Valid {
		code := "unknown"
		if adminContains(adminFailureCodes, row.FailureReason.String) {
			code = row.FailureReason.String
		}
		last = map[string]any{"id": uuidToString(row.FailureID), "completed_at": timestampToNanoPtr(row.FailedAt), "code": code}
	}
	var model *string
	if adminModelID.MatchString(row.Model) {
		model = &row.Model
	}
	return map[string]any{
		"id": uuidToString(row.ID), "name": adminOptionalText(row.AgentName), "archived": row.Archived,
		"workspace_id": uuidToString(row.WorkspaceID), "workspace_name": adminOptionalText(row.WorkspaceName), "workspace_slug": adminOptionalText(row.WorkspaceSlug),
		"model": model, "runtime_id": uuidToPtr(row.RuntimeID), "runtime_label": textToPtr(row.RuntimeLabel), "provider": textToPtr(row.Provider), "installation_id": uuidToPtr(row.InstallationID),
		"completed": row.Completed, "failed": row.Failed, "cancelled": row.Cancelled, "success_rate": adminRatio(row.Completed, row.Completed+row.Failed),
		"run_seconds":  map[string]any{"samples": row.RunSamples, "p50": adminDuration(row.RunP50), "p95": adminDuration(row.RunP95)},
		"last_failure": last,
		"usage": map[string]any{
			"reported_tasks": row.ReportedTasks, "missing_tasks": row.MissingTasks, "unpriced_tasks": row.UnpricedTasks,
			"reported_cost_usd_ticks": adminOptionalText(row.ReportedCostTicks),
			"input_tokens":            adminReportedCount(row.InputTokens, row.ReportedTasks), "output_tokens": adminReportedCount(row.OutputTokens, row.ReportedTasks),
			"cache_read_tokens": adminReportedCount(row.CacheReadTokens, row.ReportedTasks), "cache_write_tokens": adminReportedCount(row.CacheWriteTokens, row.ReportedTasks),
			"total_tokens": adminReportedCount(row.InputTokens+row.OutputTokens+row.CacheReadTokens+row.CacheWriteTokens, row.ReportedTasks),
		},
	}
}
