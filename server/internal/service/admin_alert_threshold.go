package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"math"
	"os"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const maxAdminAlertMinutes = 30 * 24 * 60

// Only the effective minutes and a validation flag may reach the console.
type AdminAlertThreshold struct {
	Minutes int32 `json:"minutes"`
	Invalid bool  `json:"invalid"`
}

func parseAlertThreshold(raw string, fallback int32) AdminAlertThreshold {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return AdminAlertThreshold{Minutes: fallback}
	}
	n, err := strconv.ParseInt(raw, 10, 32)
	if err != nil || n < 1 || n > maxAdminAlertMinutes {
		return AdminAlertThreshold{Minutes: fallback, Invalid: true}
	}
	return AdminAlertThreshold{Minutes: int32(n)}
}

func AdminAlertQueueThreshold() AdminAlertThreshold {
	return parseAlertThreshold(os.Getenv("MULTICA_ADMIN_ALERT_QUEUE_MINUTES"), 5)
}
func AdminAlertRunThreshold() AdminAlertThreshold {
	return parseAlertThreshold(os.Getenv("MULTICA_ADMIN_ALERT_RUN_MINUTES"), 60)
}
func AdminAlertQueueMinutes() int32 { return AdminAlertQueueThreshold().Minutes }
func AdminAlertRunMinutes() int32   { return AdminAlertRunThreshold().Minutes }

type AdminAlertThresholds struct {
	Queue, Run     AdminAlertThreshold
	OfflineMinutes int32
	Version        int64
	Source         string
}

// Read all thresholds from one snapshot. A missing organization or a failed
// lookup is not evidence that the deployment defaults still apply.
func LoadAdminAlertThresholds(ctx context.Context, q *db.Queries, org pgtype.UUID) (AdminAlertThresholds, error) {
	row, err := q.GetAdminAlertThresholds(ctx, org)
	if err != nil {
		return AdminAlertThresholds{}, err
	}
	return effectiveAlertThresholds(row), nil
}

func effectiveAlertThresholds(org db.Organization) AdminAlertThresholds {
	if org.AlertThresholdsVersion == 1 {
		return AdminAlertThresholds{OfflineMinutes: org.AlertOfflineMinutes, Version: 1, Source: "deployment", Queue: AdminAlertQueueThreshold(), Run: AdminAlertRunThreshold()}
	}
	return AdminAlertThresholds{OfflineMinutes: org.AlertOfflineMinutes, Version: org.AlertThresholdsVersion, Source: "organization",
		Queue: AdminAlertThreshold{Minutes: org.AlertQueueMinutes.Int32}, Run: AdminAlertThreshold{Minutes: org.AlertRunMinutes.Int32}}
}

func (v AdminAlertThresholds) snapshot() []byte {
	data, _ := json.Marshal(map[string]any{"version": strconv.FormatInt(v.Version, 10), "queue_minutes": v.Queue.Minutes, "run_minutes": v.Run.Minutes, "offline_minutes": v.OfflineMinutes})
	return data
}

type AdminAlertThresholdChangeParams struct {
	OrganizationID, IdempotencyKey pgtype.UUID
	ExpectedVersion                int64
	QueueMinutes, RunMinutes       int32
	OfflineMinutes                 *int32
	Reason, RequestID              string
}

func (s *PlatformAdminService) ChangeAlertThresholds(ctx context.Context, p AdminAlertThresholdChangeParams) (db.AdminOperation, error) {
	var empty db.AdminOperation
	if !p.OrganizationID.Valid || !p.IdempotencyKey.Valid || p.ExpectedVersion < 1 ||
		p.QueueMinutes < 1 || p.QueueMinutes > maxAdminAlertMinutes || p.RunMinutes < 1 || p.RunMinutes > maxAdminAlertMinutes ||
		p.OfflineMinutes != nil && (*p.OfflineMinutes < 3 || *p.OfflineMinutes > 1439) {
		return empty, platformError(400, "invalid_request", "A valid organization, version, idempotency key and timeout thresholds are required")
	}
	if err := validateAdminReason(p.Reason, p.RequestID); err != nil {
		return empty, err
	}
	reason := strings.TrimSpace(p.Reason)
	payload, err := json.Marshal(struct {
		Version    int64
		Queue, Run int32
		Reason     string
		Offline    *int32 `json:",omitempty"`
	}{p.ExpectedVersion, p.QueueMinutes, p.RunMinutes, reason, p.OfflineMinutes})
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
		OrganizationID: p.OrganizationID, TargetKind: "alert_thresholds", TargetID: p.OrganizationID, Kind: "alert.thresholds", IdempotencyKey: p.IdempotencyKey,
		PayloadHash: hex.EncodeToString(hash[:]), Reason: reason, State: "applied", ResultCode: "alert_thresholds_updated",
	})
	if err != nil {
		return empty, err
	}
	conflict := platformError(409, "alert_thresholds_conflict", "The alert thresholds changed. Refresh the settings before trying again.")
	if replayed {
		if op.ResultCode == "alert_thresholds_conflict" {
			return op, conflict
		}
		return op, nil
	}
	q := db.New(tx)
	current, err := q.LockAdminAlertThresholds(ctx, p.OrganizationID)
	if err != nil {
		return empty, err
	}
	before := effectiveAlertThresholds(current).snapshot()
	after := before
	state, code, phase := "succeeded", op.ResultCode, "applied"
	var outcome error
	if current.AlertThresholdsVersion != p.ExpectedVersion || p.ExpectedVersion == math.MaxInt64 {
		state, code, phase = "failed", "alert_thresholds_conflict", "failed"
		outcome = conflict
	} else {
		var offline pgtype.Int4
		if p.OfflineMinutes != nil {
			offline = pgtype.Int4{Int32: *p.OfflineMinutes, Valid: true}
		}
		updated, err := q.UpdateAdminAlertThresholds(ctx, db.UpdateAdminAlertThresholdsParams{
			OrganizationID: p.OrganizationID, ExpectedVersion: p.ExpectedVersion, QueueMinutes: p.QueueMinutes, RunMinutes: p.RunMinutes, OfflineMinutes: offline,
		})
		if err != nil {
			return empty, err
		}
		after = effectiveAlertThresholds(updated).snapshot()
		if err = q.RestartAdminAlertTimeoutDetectors(ctx, p.OrganizationID); err != nil {
			return empty, err
		}
	}
	op, err = q.FinishAdminAlertThresholdOperation(ctx, db.FinishAdminAlertThresholdOperationParams{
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
