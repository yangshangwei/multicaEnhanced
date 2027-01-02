package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type AdminInboxReviewParams struct {
	OrganizationID, OperationID, IdempotencyKey, ExpectedReviewID pgtype.UUID
	RecipientID                                                   pgtype.UUID
	HandoffNote                                                   string
	ExpectedVersion                                               int64
	Action, Reason, RequestID                                     string
}

func inboxResultCode(kind string) string {
	switch kind {
	case "operation.claim":
		return "operation_claimed"
	case "operation.handoff":
		return "operation_handed_off"
	case "operation.offer":
		return "operation_offered"
	case "operation.accept":
		return "operation_accepted"
	case "operation.return":
		return "operation_returned"
	case "operation.review":
		return "operation_reviewed"
	}
	return ""
}

// The sender owns a pending handover until the recipient accepts it.
// An explicit return restores the sender, even though the recipient wrote it.
func inboxOwner(reviewer, peer pgtype.UUID, kind string) pgtype.UUID {
	switch kind {
	case "operation.claim", "operation.offer", "operation.accept":
		return reviewer
	case "operation.return":
		return peer
	default:
		return pgtype.UUID{}
	}
}

func AdminInboxActions(actor PlatformAdminIdentity, reviewer, peer pgtype.UUID, reviewKind, confirmation string) []string {
	if confirmation == "confirmed" || !PlatformRoleAllows(actor.Role, PlatformActionReview) {
		return []string{}
	}
	if reviewKind == "operation.offer" {
		switch actor.UserID {
		case peer:
			return []string{"accept", "return"}
		case reviewer:
			return []string{"offer", "handoff", "review"}
		}
		// Only a super administrator may interrupt a named transfer, e.g.
		// if both participants lose their roles before the next shift.
		if actor.Role != PlatformRoleSuperAdmin {
			return []string{}
		}
	}
	if actor.UserID.Valid && actor.UserID == inboxOwner(reviewer, peer, reviewKind) {
		return []string{"offer", "handoff", "review"}
	}
	return []string{"claim"}
}

// ReviewInboxOperation appends a separate receipt and audit event. Never
// modify the root, its acknowledgement deadline or the daemon evidence.
func (s *PlatformAdminService) ReviewInboxOperation(ctx context.Context, p AdminInboxReviewParams) (db.AdminOperation, error) {
	var empty db.AdminOperation
	kind := "operation." + p.Action
	code := inboxResultCode(kind)
	if !p.OrganizationID.Valid || !p.OperationID.Valid || !p.IdempotencyKey.Valid || p.ExpectedVersion < 1 || code == "" {
		return empty, platformError(400, "invalid_request", "A valid operation, action and version are required")
	}
	if err := validateAdminReason(p.Reason, p.RequestID); err != nil {
		return empty, err
	}
	if p.Action == "offer" {
		if !p.RecipientID.Valid || validateAdminReason(p.HandoffNote, p.RequestID) != nil {
			return empty, platformError(400, "invalid_request", "A recipient and a handover note are required")
		}
	} else if p.RecipientID.Valid || p.HandoffNote != "" {
		return empty, platformError(400, "invalid_request", "Only an offer may include handover details")
	}
	reason := strings.TrimSpace(p.Reason)
	note := strings.TrimSpace(p.HandoffNote)
	payload, err := json.Marshal(struct {
		ID, Previous pgtype.UUID
		Version      int64
		Kind, Reason string
		Recipient    *string `json:",omitempty"`
		Note         string  `json:",omitempty"`
	}{p.OperationID, p.ExpectedReviewID, p.ExpectedVersion, kind, reason, util.UUIDToPtr(p.RecipientID), note})
	if err != nil {
		return empty, err
	}
	hash := sha256.Sum256(payload)
	tx, err := s.TxStarter.Begin(ctx)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback(ctx)
	q := db.New(tx)
	recipientMissing := false
	if p.Action == "offer" {
		actor, err := authorizePlatformAdmin(ctx, q, false)
		if err != nil {
			return empty, err
		}
		if err := LockPlatformAdminMutation(ctx, tx, actor.UserID, p.RecipientID); err != nil {
			var unavailable *PlatformAdminError
			if !errors.As(err, &unavailable) || unavailable.Code != "user_not_found" {
				return empty, err
			}
			recipientMissing = true
		}
	}
	op, replayed, err := s.CreateOperationInTx(ctx, tx, db.CreateAdminOperationParams{
		OrganizationID: p.OrganizationID, TargetKind: "operation", TargetID: p.OperationID, Kind: kind, IdempotencyKey: p.IdempotencyKey,
		PayloadHash: hex.EncodeToString(hash[:]), Reason: reason, State: "applied", ResultCode: code,
	})
	if replayed && op.ResultCode == "operation_review_conflict" {
		return op, platformError(409, op.ResultCode, "The operation, reviewer or recipient changed. Refresh before trying again")
	}
	if err != nil || replayed {
		return op, err
	}
	root, err := q.LockAdminInboxRoot(ctx, db.LockAdminInboxRootParams{ID: p.OperationID, OrganizationID: p.OrganizationID})
	if err != nil {
		return empty, err
	}
	previous, err := q.LatestAdminInboxReview(ctx, db.LatestAdminInboxReviewParams{OrganizationID: p.OrganizationID, TargetID: p.OperationID})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return empty, err
	}
	actor, err := authorizePlatformAdmin(ctx, q, false)
	if err != nil {
		return empty, err
	}
	allowed := AdminInboxActions(actor, previous.ActorID, previous.HandoffPeerID, previous.Kind, root.Confirmation)
	state, phase := "succeeded", "applied"
	var conflict error
	finish := db.FinishAdminInboxReviewParams{ID: op.ID, OrganizationID: p.OrganizationID, PreviousAt: previous.AppliedAt}
	if root.Version != p.ExpectedVersion || previous.ID != p.ExpectedReviewID || !slices.Contains(allowed, p.Action) {
		state, phase, code = "failed", "failed", "operation_review_conflict"
		conflict = platformError(409, code, "The operation or its review changed; refresh before trying again")
	} else if p.Action == "offer" {
		to, err := q.GetPlatformAdminAccount(ctx, p.RecipientID)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return empty, err
		}
		if recipientMissing || err != nil || p.RecipientID == actor.UserID || to.OrganizationID != actor.OrganizationID ||
			to.DisabledAt.Valid || to.MustChangePassword || to.SessionVersion <= 0 || !PlatformRoleAllows(to.Role.String, PlatformActionReview) ||
			auth.IsTemporarilyDisabledUser(util.UUIDToString(p.RecipientID), to.Email.String) {
			state, phase, code = "failed", "failed", "operation_review_conflict"
			conflict = platformError(409, code, "The recipient must be another active inbox responder")
		} else {
			finish.HandoffPeerID = p.RecipientID
			finish.HandoffNote = pgtype.Text{String: note, Valid: true}
		}
	} else if p.Action == "accept" || p.Action == "return" {
		// The root lock ties the response to the precise pending offer.
		finish.HandoffPeerID = previous.ActorID
		finish.HandoffNote = previous.HandoffNote
	}
	finish.State, finish.ResultCode = state, code
	op, err = q.FinishAdminInboxReview(ctx, finish)
	if err != nil {
		return empty, err
	}
	snapshot := func(reviewer, peer pgtype.UUID, reviewKind string) []byte {
		owner := inboxOwner(reviewer, peer, reviewKind)
		fields := map[string]any{"version": strconv.FormatInt(root.Version, 10), "state": root.State, "confirmation": root.Confirmation, "assignee_id": util.UUIDToPtr(owner)}
		if reviewKind == "operation.offer" {
			fields["assigned_to"] = util.UUIDToPtr(peer)
		}
		data, _ := json.Marshal(fields)
		return data
	}
	before := snapshot(previous.ActorID, previous.HandoffPeerID, previous.Kind)
	after := before
	if conflict == nil {
		after = snapshot(op.ActorID, finish.HandoffPeerID, op.Kind)
	}
	if err = q.CreateAdminAuditEvent(ctx, db.CreateAdminAuditEventParams{OperationID: op.ID, OrganizationID: op.OrganizationID,
		ActorKind: op.ActorKind, ActorUserID: op.ActorID, TargetKind: op.TargetKind, TargetID: op.TargetID,
		Action: op.Kind, Phase: phase, RequestID: p.RequestID, Reason: op.Reason, BeforeState: before, AfterState: after, ResultCode: op.ResultCode,
	}); err != nil {
		return empty, err
	}
	if err = tx.Commit(ctx); err != nil {
		return empty, err
	}
	return op, conflict
}
