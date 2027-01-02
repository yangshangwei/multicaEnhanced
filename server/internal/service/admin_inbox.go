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
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type AdminInboxReviewParams struct {
	OrganizationID, OperationID, IdempotencyKey, ExpectedReviewID pgtype.UUID
	ExpectedVersion                                               int64
	Action, Reason, RequestID                                     string
}

func inboxResultCode(kind string) string {
	switch kind {
	case "operation.claim":
		return "operation_claimed"
	case "operation.handoff":
		return "operation_handed_off"
	case "operation.review":
		return "operation_reviewed"
	}
	return ""
}

// A new shift may take over a claim whose previous owner is no longer
// available. Only the current owner can hand it back or record a review.
func AdminInboxActions(actor, reviewer pgtype.UUID, reviewKind, confirmation string) []string {
	if confirmation == "confirmed" {
		return []string{}
	}
	if reviewKind == "operation.claim" && actor.Valid && actor == reviewer {
		return []string{"handoff", "review"}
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
	reason := strings.TrimSpace(p.Reason)
	payload, err := json.Marshal(struct {
		ID, Previous pgtype.UUID
		Version      int64
		Kind, Reason string
	}{p.OperationID, p.ExpectedReviewID, p.ExpectedVersion, kind, reason})
	if err != nil {
		return empty, err
	}
	hash := sha256.Sum256(payload)
	tx, err := s.TxStarter.Begin(ctx)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback(ctx)
	op, replayed, err := s.CreateOperationInTx(ctx, tx, db.CreateAdminOperationParams{
		OrganizationID: p.OrganizationID, TargetKind: "operation", TargetID: p.OperationID, Kind: kind, IdempotencyKey: p.IdempotencyKey,
		PayloadHash: hex.EncodeToString(hash[:]), Reason: reason, State: "applied", ResultCode: code,
	})
	if err != nil || replayed {
		return op, err
	}
	q := db.New(tx)
	root, err := q.LockAdminInboxRoot(ctx, db.LockAdminInboxRootParams{ID: p.OperationID, OrganizationID: p.OrganizationID})
	if err != nil {
		return empty, err
	}
	previous, err := q.LatestAdminInboxReview(ctx, db.LatestAdminInboxReviewParams{OrganizationID: p.OrganizationID, TargetID: p.OperationID})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return empty, err
	}
	allowed := AdminInboxActions(op.ActorID, previous.ActorID, previous.Kind, root.Confirmation)
	state, phase := "succeeded", "applied"
	var conflict error
	if root.Version != p.ExpectedVersion || previous.ID != p.ExpectedReviewID || !slices.Contains(allowed, p.Action) {
		state, phase, code = "failed", "failed", "operation_review_conflict"
		conflict = platformError(409, code, "The operation or its review changed; refresh before trying again")
	}
	op, err = q.FinishAdminInboxReview(ctx, db.FinishAdminInboxReviewParams{ID: op.ID, OrganizationID: p.OrganizationID, State: state, ResultCode: code, PreviousAt: previous.AppliedAt})
	if err != nil {
		return empty, err
	}
	snapshot := func(reviewer pgtype.UUID, reviewKind string) []byte {
		if reviewKind != "operation.claim" {
			reviewer = pgtype.UUID{}
		}
		data, _ := json.Marshal(map[string]any{"version": strconv.FormatInt(root.Version, 10), "state": root.State, "confirmation": root.Confirmation, "assignee_id": util.UUIDToPtr(reviewer)})
		return data
	}
	before := snapshot(previous.ActorID, previous.Kind)
	after := before
	if conflict == nil {
		after = snapshot(op.ActorID, op.Kind)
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
