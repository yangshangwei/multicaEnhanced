package handler

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/integrations/ghsnapshot"
	"github.com/multica-ai/multica/server/internal/service"
)

type prSnapshotManager interface {
	Enabled() bool
	Start(context.Context)
	Enqueue(int64, string, string, int32)
	MaybeEnqueueOnView(int64, string, string, int32, time.Time, bool)
	RefreshForDelivery(context.Context, pgtype.UUID, string, time.Time) error
}

// Each attempt owns its transaction. Only the explicit, pre-commit evidence
// refusal is retryable here. Never retry a write whose outcome is unknown.
func (h *Handler) withDeliveryRefresh(ctx context.Context, attempt func(context.Context) error) error {
	err := attempt(ctx)
	var pending *service.FeatureDeliveryRefreshRequired
	if !errors.As(err, &pending) {
		return err
	}
	unavailable := service.DeliveryCompletionError{Status: http.StatusServiceUnavailable, Code: "feature_delivery_checks_unavailable"}
	if h.PRRefresh == nil {
		return unavailable
	}
	refreshCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err = h.PRRefresh.RefreshForDelivery(refreshCtx, pending.PRID, pending.Head, pending.ObservedAt); err != nil {
		var limited *ghsnapshot.RateLimitError
		switch {
		case errors.As(err, &limited):
			return service.FeatureDeliveryChecksRateLimited{RetryAfter: limited.RetryAfter}
		case errors.Is(err, ghsnapshot.ErrDeliveryHeadChanged):
			return service.DeliveryCompletionError{Status: http.StatusConflict, Code: "feature_delivery_checks_head_changed"}
		}
		return unavailable
	}
	return attempt(service.WithFeatureDeliveryRefresh(ctx, pending))
}

func deliveryCheckRecovery(code string) string {
	switch code {
	case "feature_delivery_checks_stale":
		return "Refresh the PR checks and retry this transition."
	case "feature_delivery_checks_unavailable":
		return "Check GitHub App access or wait for the service to recover, then retry this transition."
	case "feature_delivery_checks_rate_limited":
		return "GitHub is rate limiting check refreshes. Wait for the Retry-After interval, then retry this transition."
	case "feature_delivery_checks_pending":
		return "Wait for all required checks to finish, then retry."
	case "feature_delivery_checks_missing":
		return "Link the candidate PR and run every required check for its current commit."
	case "feature_delivery_checks_failed":
		return "Fix or rerun failed, skipped or neutral checks. Each required job must succeed."
	case "feature_delivery_issue_changed", "feature_delivery_checks_head_changed":
		return "Reload the issue and verify the current candidate, QA, review and PR head before retrying."
	case "feature_delivery_checks_unverified":
		return "Verify the configured repository, unique PR link and complete check details."
	default:
		return ""
	}
}
