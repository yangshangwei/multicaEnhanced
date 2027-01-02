package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type AdminAlertSilence struct {
	Rule          string  `json:"rule"`
	Version       string  `json:"version"`
	SilencedUntil *string `json:"silenced_until"`
}

func alertSilence(rule string, version int64, until pgtype.Timestamptz) AdminAlertSilence {
	until.Time = until.Time.UTC()
	return AdminAlertSilence{Rule: rule, Version: strconv.FormatInt(version, 10), SilencedUntil: util.TimestampToNanoPtr(until)}
}

// A detector may not have run yet. Reading its default must not create a scan
// checkpoint. Expiry is evaluated against the same database clock as delivery.
func LoadAdminAlertSilences(ctx context.Context, q *db.Queries, org pgtype.UUID) ([]AdminAlertSilence, error) {
	rows, err := q.ListAdminAlertSilences(ctx, org)
	if err != nil {
		return nil, err
	}
	byRule := make(map[string]AdminAlertSilence, len(rows))
	for _, row := range rows {
		if !row.SilencedUntil.Time.After(row.AsOf.Time) {
			row.SilencedUntil = pgtype.Timestamptz{}
		}
		byRule[row.Rule] = alertSilence(row.Rule, row.SilenceVersion, row.SilencedUntil)
	}
	rules := AdminAlertRules()
	out := make([]AdminAlertSilence, 0, len(rules))
	for _, rule := range rules {
		silence, ok := byRule[rule]
		if !ok {
			silence = AdminAlertSilence{Rule: rule, Version: "1"}
		}
		out = append(out, silence)
	}
	return out, nil
}

type AdminAlertSilenceChangeParams struct {
	OrganizationID, IdempotencyKey pgtype.UUID
	Rule                           string
	ExpectedVersion                int64
	DurationMinutes                int32
	Reason, RequestID              string
}

func (s *PlatformAdminService) ChangeAlertSilence(ctx context.Context, p AdminAlertSilenceChangeParams) (db.AdminOperation, error) {
	var empty db.AdminOperation
	if !p.OrganizationID.Valid || !p.IdempotencyKey.Valid || !alertRuleValid(p.Rule) || p.ExpectedVersion < 1 ||
		p.DurationMinutes < 0 || p.DurationMinutes > 24*60 {
		return empty, platformError(400, "invalid_request", "A valid organization, rule, version, idempotency key and silence duration are required")
	}
	if err := validateAdminReason(p.Reason, p.RequestID); err != nil {
		return empty, err
	}
	reason := strings.TrimSpace(p.Reason)
	// Hash the requested duration, never a calculated deadline. A replay must
	// recover the original result even after the silence expired.
	payload, err := json.Marshal(struct {
		Rule            string
		Version         int64
		DurationMinutes int32
		Reason          string
	}{p.Rule, p.ExpectedVersion, p.DurationMinutes, reason})
	if err != nil {
		return empty, err
	}
	hash := sha256.Sum256(payload)
	code := "alert_silenced"
	if p.DurationMinutes == 0 {
		code = "alert_silence_cleared"
	}
	tx, err := s.TxStarter.Begin(ctx)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback(ctx)
	op, replayed, err := s.CreateOperationInTx(ctx, tx, db.CreateAdminOperationParams{
		OrganizationID: p.OrganizationID, TargetKind: "alert_silence", TargetID: p.OrganizationID, Kind: "alert.silence",
		IdempotencyKey: p.IdempotencyKey, PayloadHash: hex.EncodeToString(hash[:]), Reason: reason, State: "applied", ResultCode: code,
	})
	if err != nil {
		return empty, err
	}
	conflict := platformError(409, "alert_silence_conflict", "The silence changed or expired. Refresh the settings before trying again.")
	if replayed {
		if op.ResultCode == "alert_silence_conflict" {
			return op, conflict
		}
		return op, nil
	}
	q := db.New(tx)
	if err := q.EnsureAdminAlertDetector(ctx, db.EnsureAdminAlertDetectorParams{OrganizationID: p.OrganizationID, Rule: p.Rule}); err != nil {
		return empty, err
	}
	current, err := q.LockAdminAlertSilence(ctx, db.LockAdminAlertSilenceParams{OrganizationID: p.OrganizationID, Rule: p.Rule})
	if err != nil {
		return empty, err
	}
	before, _ := json.Marshal(alertSilence(p.Rule, current.SilenceVersion, current.SilencedUntil))
	after := before
	state, phase := "succeeded", "applied"
	var outcome error
	updated, err := q.UpdateAdminAlertSilence(ctx, db.UpdateAdminAlertSilenceParams{
		OrganizationID: p.OrganizationID, Rule: p.Rule, ExpectedVersion: p.ExpectedVersion, DurationMinutes: p.DurationMinutes,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		state, phase, code, outcome = "failed", "failed", "alert_silence_conflict", conflict
	} else if err != nil {
		return empty, err
	} else {
		after, _ = json.Marshal(alertSilence(p.Rule, updated.SilenceVersion, updated.SilencedUntil))
	}
	op, err = q.FinishAdminAlertSilenceOperation(ctx, db.FinishAdminAlertSilenceOperationParams{
		ID: op.ID, OrganizationID: p.OrganizationID, State: state, ResultCode: code,
	})
	if err != nil {
		return empty, err
	}
	if err = q.CreateAdminAuditEvent(ctx, db.CreateAdminAuditEventParams{
		OperationID: op.ID, OrganizationID: op.OrganizationID, ActorKind: op.ActorKind, ActorUserID: op.ActorID,
		TargetKind: op.TargetKind, TargetID: op.TargetID, Action: op.Kind, Phase: phase, RequestID: p.RequestID,
		Reason: op.Reason, BeforeState: before, AfterState: after, ResultCode: op.ResultCode,
	}); err != nil {
		return empty, err
	}
	if err = tx.Commit(ctx); err != nil {
		return empty, err
	}
	return op, outcome
}
