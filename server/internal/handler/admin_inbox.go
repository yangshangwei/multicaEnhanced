package handler

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func (h *Handler) AdminOperationInbox(w http.ResponseWriter, r *http.Request) {
	actor, ok := h.requirePlatformAccess(w, r, false)
	if !ok {
		return
	}
	p, err := ParseAdminListQuery(r, AdminListScope{Resource: "operation-inbox", ActorID: uuidToString(actor.UserID), OrganizationID: uuidToString(actor.OrganizationID)}, []string{"category", "review", "operation_id", "assignment"}, time.Now())
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	category, review := p.Filters["category"], p.Filters["review"]
	if !adminContains([]string{"", "pending", "overdue", "unavailable", "failed"}, category) || !adminContains([]string{"", "unclaimed", "claim", "handoff", "review", "offer", "accept", "return"}, review) ||
		!adminContains([]string{"", "mine"}, p.Filters["assignment"]) {
		adminServiceError(w, r, adminQueryError())
		return
	}
	if review != "" && review != "unclaimed" {
		review = "operation." + review
	}
	if id := p.Filters["operation_id"]; id != "" {
		if _, err = uuid.Parse(id); err != nil {
			adminServiceError(w, r, adminQueryError())
			return
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	params := db.ListAdminInboxParams{
		OrganizationID: actor.OrganizationID, AsOf: adminTimestamp(p.AsOf),
		Mine:           p.Filters["assignment"] == "mine",
		CategoryFilter: category, ReviewFilter: review, OperationID: adminFilterID(p.Filters["operation_id"]),
		TimeFrom: adminOptionalTimestamp(p.From), AfterTime: adminOptionalTimestamp(p.AfterTime),
		AfterID: adminFilterID(p.AfterID), PageLimit: p.Limit + 1,
	}
	if service.PlatformRoleAllows(actor.Role, service.PlatformActionReview) {
		params.ViewerID = actor.UserID
	}
	if p.Filters["time_to"] != "" {
		params.TimeTo = adminTimestamp(p.To)
	}
	rows, err := h.Queries.ListAdminInbox(ctx, params)
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	var cursor *string
	if len(rows) > int(p.Limit) {
		rows = rows[:p.Limit]
		last := rows[len(rows)-1]
		token, e := p.Cursor(last.AcceptedAt.Time, uuidToString(last.ID))
		if e != nil {
			adminServiceError(w, r, e)
			return
		}
		cursor = &token
	}
	items := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		actions := service.AdminInboxActions(actor, row.ReviewerID, row.HandoffPeerID, row.ReviewKind, row.Confirmation)
		progress := strings.TrimPrefix(row.ReviewKind, "operation.")
		if progress == "" {
			progress = "unclaimed"
		}
		// The inbox has no access to request keys, payload hashes, private reasons,
		// business titles or task logs. Only the actor may open the original receipt.
		items = append(items, map[string]any{
			"id": uuidToString(row.ID), "category": row.Category, "version": strconv.FormatInt(row.Version, 10),
			"target_id": uuidToString(row.TargetID), "target_kind": row.TargetKind, "installation_id": uuidToPtr(row.TargetInstallationID),
			"kind": row.Kind, "state": row.State, "confirmation": row.Confirmation, "result_code": row.ResultCode,
			"accepted_at": timestampToString(row.AcceptedAt), "ack_deadline": timestampToPtr(row.AckDeadline),
			"actor_name": adminOptionalText(row.ActorName), "own_operation": row.ActorID == actor.UserID,
			"review": progress, "review_id": uuidToPtr(row.ReviewID), "reviewer_name": adminOptionalText(row.ReviewerName),
			"reviewed_at": timestampToPtr(row.ReviewedAt), "allowed_actions": actions,
			"handoff_peer_name": adminOptionalText(row.HandoffPeerName), "handoff_note": adminOptionalText(row.HandoffNote),
		})
	}
	writeJSON(w, 200, map[string]any{"items": items, "next_cursor": cursor, "scope": uuidToString(actor.OrganizationID), "as_of": p.AsOf.Format(time.RFC3339Nano), "data_quality": "complete"})
}

func (h *Handler) AdminReviewOperation(w http.ResponseWriter, r *http.Request) {
	actor, ok := h.requirePlatformAction(w, r, service.PlatformActionReview)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "operation id")
	if !ok {
		return
	}
	key, ok := parseUUIDOrBadRequest(w, r.Header.Get("Idempotency-Key"), "idempotency key")
	if !ok {
		return
	}
	var body struct {
		ExpectedVersion  string  `json:"expected_version"`
		ExpectedReviewID *string `json:"expected_review_id"`
		Reason           string  `json:"reason"`
		RecipientID      *string `json:"recipient_id"`
		HandoffNote      string  `json:"handoff_note"`
	}
	if !passwordDecode(w, r, &body) {
		return
	}
	version, err := strconv.ParseInt(body.ExpectedVersion, 10, 64)
	if err != nil || version < 1 {
		adminError(w, r, 400, "invalid_request", "A valid operation version is required")
		return
	}
	p := service.AdminInboxReviewParams{OrganizationID: actor.OrganizationID, OperationID: id, IdempotencyKey: key, Action: chi.URLParam(r, "action"), Reason: body.Reason, ExpectedVersion: version, RequestID: adminRequestID(r)}
	if body.RecipientID != nil {
		p.RecipientID, ok = parseUUIDOrBadRequest(w, *body.RecipientID, "recipient id")
		if !ok {
			return
		}
	}
	p.HandoffNote = body.HandoffNote
	if body.ExpectedReviewID != nil {
		p.ExpectedReviewID, err = util.ParseUUID(*body.ExpectedReviewID)
		if err != nil {
			adminError(w, r, 400, "invalid_request", "A valid preceding review ID is required")
			return
		}
	}
	op, err := h.platformAdminService().ReviewInboxOperation(r.Context(), p)
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	writeJSON(w, 200, map[string]any{"operation": adminOperationResponse(op), "target": map[string]string{"id": uuidToString(id)}})
}
