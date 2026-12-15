package handler

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type CollaborationWorkbenchItem struct {
	ID              string     `json:"id"`
	Title           string     `json:"title"`
	Status          string     `json:"status"`
	StatusCategory  string     `json:"status_category"`
	Priority        string     `json:"priority"`
	Revision        string     `json:"collaboration_revision"`
	UpdatedAt       time.Time  `json:"updated_at"`
	PinnedAt        *time.Time `json:"pinned_at"`
	SnoozedUntil    *time.Time `json:"snoozed_until"`
	SnoozeNote      string     `json:"snooze_note"`
	RemindedAt      *time.Time `json:"reminded_at"`
	ArchivedAt      *time.Time `json:"archived_at"`
	SourceWorkspace struct {
		ID         string `json:"id"`
		Name       string `json:"name"`
		Identifier string `json:"identifier"`
	} `json:"source_workspace"`
	Handler CollaborationAccountSummary `json:"handler"`
}

type CollaborationWorkbenchResponse struct {
	Items         []CollaborationWorkbenchItem `json:"items"`
	Total         int64                        `json:"total"`
	SnoozedCount  int64                        `json:"snoozed_count"`
	ArchivedCount int64                        `json:"archived_count"`
	NextCursor    *string                      `json:"next_cursor"`
}

type CollaborationWorkbenchTriageResponse struct {
	IssueID      string     `json:"issue_id"`
	PinnedAt     *time.Time `json:"pinned_at"`
	SnoozedUntil *time.Time `json:"snoozed_until"`
	SnoozeNote   string     `json:"snooze_note"`
	RemindedAt   *time.Time `json:"reminded_at"`
	ArchivedAt   *time.Time `json:"archived_at"`
}

type collaborationWorkbenchCursor struct {
	UpdatedAt    time.Time  `json:"updated_at"`
	PinnedAt     *time.Time `json:"pinned_at,omitempty"`
	SnoozedUntil *time.Time `json:"snoozed_until,omitempty"`
	ArchivedAt   *time.Time `json:"archived_at,omitempty"`
	ID           string     `json:"id"`
}

func optionalTimestamptzPtr(ts pgtype.Timestamptz) *time.Time {
	if !ts.Valid {
		return nil
	}
	t := ts.Time
	return &t
}

func workbenchTriageResponse(participant db.IssueParticipant) CollaborationWorkbenchTriageResponse {
	return CollaborationWorkbenchTriageResponse{
		IssueID:      uuidToString(participant.IssueID),
		PinnedAt:     optionalTimestamptzPtr(participant.WorkbenchPinnedAt),
		SnoozedUntil: optionalTimestamptzPtr(participant.WorkbenchSnoozedUntil),
		SnoozeNote:   participant.WorkbenchSnoozeNote,
		RemindedAt:   optionalTimestamptzPtr(participant.WorkbenchRemindedAt),
		ArchivedAt:   optionalTimestamptzPtr(participant.WorkbenchArchivedAt),
	}
}

func (h *Handler) GetCollaborationWorkbench(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	input := service.CollaborationWorkbenchQuery{
		View:   r.URL.Query().Get("view"),
		Filter: r.URL.Query().Get("filter"),
		Limit:  50,
	}
	if input.View == "" {
		input.View = "current"
	}
	if value := r.URL.Query().Get("limit"); value != "" {
		limit, err := strconv.Atoi(value)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid limit")
			return
		}
		input.Limit = limit
	}
	if value := r.URL.Query().Get("cursor"); value != "" {
		if len(value) > 512 {
			writeError(w, http.StatusBadRequest, "invalid cursor")
			return
		}
		data, err := base64.RawURLEncoding.DecodeString(value)
		var cursor collaborationWorkbenchCursor
		if err != nil || json.Unmarshal(data, &cursor) != nil {
			writeError(w, http.StatusBadRequest, "invalid cursor")
			return
		}
		id, err := util.ParseUUID(cursor.ID)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid cursor")
			return
		}
		input.CursorID = id
		if !cursor.UpdatedAt.IsZero() {
			input.CursorUpdatedAt = pgtype.Timestamptz{Time: cursor.UpdatedAt, Valid: true}
		}
		if cursor.PinnedAt != nil && !cursor.PinnedAt.IsZero() {
			input.CursorPinnedAt = pgtype.Timestamptz{Time: *cursor.PinnedAt, Valid: true}
		}
		if cursor.SnoozedUntil != nil && !cursor.SnoozedUntil.IsZero() {
			input.CursorSnoozedUntil = pgtype.Timestamptz{Time: *cursor.SnoozedUntil, Valid: true}
		}
		if cursor.ArchivedAt != nil && !cursor.ArchivedAt.IsZero() {
			input.CursorArchivedAt = pgtype.Timestamptz{Time: *cursor.ArchivedAt, Valid: true}
		}
	}
	r.Header.Del("X-Workspace-ID")
	r.Header.Del("X-Workspace-Slug")
	svc := service.NewCollaborationService(h.Queries, h.TxStarter, h.IssueService)
	page, err := svc.ListWorkbench(r.Context(), input)
	if err != nil {
		writeCollaborationError(w, err)
		return
	}
	out := CollaborationWorkbenchResponse{
		Items:         make([]CollaborationWorkbenchItem, 0, len(page.Items)),
		Total:         page.Total,
		SnoozedCount:  page.SnoozedCount,
		ArchivedCount: page.ArchivedCount,
	}
	for _, row := range page.Items {
		item := CollaborationWorkbenchItem{
			ID:             uuidToString(row.ID),
			Title:          row.Title,
			Status:         row.Status,
			StatusCategory: row.StatusCategory,
			Priority:       row.Priority,
			Revision:       strconv.FormatInt(row.Revision, 10),
			UpdatedAt:      row.UpdatedAt.Time,
			PinnedAt:       optionalTimestamptzPtr(row.PinnedAt),
			SnoozedUntil:   optionalTimestamptzPtr(row.SnoozedUntil),
			SnoozeNote:     row.SnoozeNote,
			RemindedAt:     optionalTimestamptzPtr(row.RemindedAt),
			ArchivedAt:     optionalTimestamptzPtr(row.ArchivedAt),
			Handler: CollaborationAccountSummary{
				UserID:    uuidToString(row.HandlerUserID),
				Name:      row.HandlerName,
				AvatarURL: row.HandlerAvatarUrl,
				External:  row.HandlerExternal,
			},
		}
		item.SourceWorkspace.ID, item.SourceWorkspace.Name = uuidToString(row.SourceWorkspaceID), row.SourceName
		item.SourceWorkspace.Identifier = fmt.Sprintf("%s-%d", util.ResolveIssuePrefix(row.SourcePrefix, row.SourceName), row.Number)
		out.Items = append(out.Items, item)
	}
	if page.HasMore {
		last := out.Items[len(out.Items)-1]
		data, err := json.Marshal(collaborationWorkbenchCursor{
			UpdatedAt:    last.UpdatedAt,
			PinnedAt:     last.PinnedAt,
			SnoozedUntil: last.SnoozedUntil,
			ArchivedAt:   last.ArchivedAt,
			ID:           last.ID,
		})
		if err != nil {
			writeCollaborationError(w, err)
			return
		}
		cursor := base64.RawURLEncoding.EncodeToString(data)
		out.NextCursor = &cursor
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *Handler) SetCollaborationWorkbenchPin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	r.Header.Del("X-Workspace-ID")
	r.Header.Del("X-Workspace-Slug")
	issueID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "issueId"), "issue_id")
	if !ok {
		return
	}
	var body struct {
		Pinned *bool `json:"pinned"`
	}
	if !decodeCollaborationWorkflowBody(w, r, &body) {
		return
	}
	if body.Pinned == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"code": "invalid_workbench_request", "error": "Invalid pin request"})
		return
	}
	svc := service.NewCollaborationService(h.Queries, h.TxStarter, h.IssueService)
	updated, err := svc.SetWorkbenchPin(r.Context(), issueID, *body.Pinned)
	if err != nil {
		writeCollaborationError(w, err)
		return
	}
	h.publish("collaboration:workbench_changed", "", "member", uuidToString(updated.UserID), nil)
	writeJSON(w, http.StatusOK, workbenchTriageResponse(updated))
}

func (h *Handler) SnoozeCollaborationWorkbenchIssue(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	r.Header.Del("X-Workspace-ID")
	r.Header.Del("X-Workspace-Slug")
	issueID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "issueId"), "issue_id")
	if !ok {
		return
	}
	var body struct {
		SnoozedUntil string `json:"snoozed_until"`
		Note         string `json:"note"`
	}
	if !decodeCollaborationWorkflowBody(w, r, &body) {
		return
	}
	until, err := time.Parse(time.RFC3339Nano, body.SnoozedUntil)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"code": "invalid_snooze_time", "error": "Invalid snooze time"})
		return
	}
	svc := service.NewCollaborationService(h.Queries, h.TxStarter, h.IssueService)
	updated, err := svc.SnoozeWorkbenchIssue(r.Context(), issueID, until, body.Note)
	if err != nil {
		writeCollaborationError(w, err)
		return
	}
	h.publish("collaboration:workbench_changed", "", "member", uuidToString(updated.UserID), nil)
	writeJSON(w, http.StatusOK, workbenchTriageResponse(updated))
}

func (h *Handler) UnsnoozeCollaborationWorkbenchIssue(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	r.Header.Del("X-Workspace-ID")
	r.Header.Del("X-Workspace-Slug")
	issueID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "issueId"), "issue_id")
	if !ok {
		return
	}
	svc := service.NewCollaborationService(h.Queries, h.TxStarter, h.IssueService)
	updated, err := svc.UnsnoozeWorkbenchIssue(r.Context(), issueID)
	if err != nil {
		writeCollaborationError(w, err)
		return
	}
	h.publish("collaboration:workbench_changed", "", "member", uuidToString(updated.UserID), nil)
	writeJSON(w, http.StatusOK, workbenchTriageResponse(updated))
}

func (h *Handler) SetCollaborationWorkbenchArchive(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	r.Header.Del("X-Workspace-ID")
	r.Header.Del("X-Workspace-Slug")
	issueID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "issueId"), "issue_id")
	if !ok {
		return
	}
	var body struct {
		Archived *bool `json:"archived"`
	}
	if !decodeCollaborationWorkflowBody(w, r, &body) {
		return
	}
	if body.Archived == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"code": "invalid_workbench_request", "error": "Invalid archive request"})
		return
	}
	svc := service.NewCollaborationService(h.Queries, h.TxStarter, h.IssueService)
	updated, err := svc.SetWorkbenchArchive(r.Context(), issueID, *body.Archived)
	if err != nil {
		writeCollaborationError(w, err)
		return
	}
	h.publish("collaboration:workbench_changed", "", "member", uuidToString(updated.UserID), nil)
	writeJSON(w, http.StatusOK, workbenchTriageResponse(updated))
}

func (h *Handler) expireCollaborationWorkbenchSnoozesOnce(ctx context.Context) error {
	rows, err := h.Queries.ExpireDueCollaborationWorkbenchSnoozes(ctx)
	if err != nil {
		return err
	}
	seen := make(map[string]struct{}, len(rows))
	for _, row := range rows {
		userID := uuidToString(row.UserID)
		if _, ok := seen[userID]; ok {
			continue
		}
		seen[userID] = struct{}{}
		h.publish("collaboration:workbench_changed", "", "member", userID, nil)
	}
	return nil
}

// RunCollaborationWorkbenchSnoozes periodically wakes collaboration workbench
// tasks whose snooze deadline has passed and broadcasts workbench_changed.
func (h *Handler) RunCollaborationWorkbenchSnoozes(ctx context.Context) {
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		if err := h.expireCollaborationWorkbenchSnoozesOnce(ctx); err != nil {
			slog.WarnContext(ctx, "collaboration workbench snooze expiry deferred", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
