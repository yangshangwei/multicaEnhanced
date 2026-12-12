package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/integrations/ghsnapshot"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
)

// A refresh refused by GitHub throttling tells the caller how long to wait.
// Other refresh failures keep their existing statuses.
func TestFeatureDeliveryRefreshRateLimit(t *testing.T) {
	previous := testHandler.PRRefresh
	t.Cleanup(func() { testHandler.PRRefresh = previous })
	for _, tc := range []struct {
		name, code, retryAfter string
		refresh                error
		status                 int
	}{
		{"rate limited", "feature_delivery_checks_rate_limited", "90", &ghsnapshot.RateLimitError{RetryAfter: 90 * time.Second}, http.StatusTooManyRequests},
		{"wrapped sub-second", "feature_delivery_checks_rate_limited", "2", fmt.Errorf("refresh: %w", &ghsnapshot.RateLimitError{RetryAfter: 1500 * time.Millisecond}), http.StatusTooManyRequests},
		{"zero wait", "feature_delivery_checks_rate_limited", "1", &ghsnapshot.RateLimitError{}, http.StatusTooManyRequests},
		{"outage", "feature_delivery_checks_unavailable", "", errors.New("no GitHub App"), http.StatusServiceUnavailable},
		{"head changed", "feature_delivery_checks_head_changed", "", ghsnapshot.ErrDeliveryHeadChanged, http.StatusConflict},
	} {
		t.Run(tc.name, func(t *testing.T) {
			testHandler.PRRefresh = deliveryRefreshFixture{refresh: func(context.Context, pgtype.UUID, string, time.Time) error { return tc.refresh }}
			err := testHandler.withDeliveryRefresh(t.Context(), func(context.Context) error {
				return &service.FeatureDeliveryRefreshRequired{Head: strings.Repeat("a", 40)}
			})
			res := testutil.Call(t, func(w http.ResponseWriter, _ *http.Request) {
				if !writeIssueDeliveryError(w, err) {
					t.Fatalf("not a delivery refusal: %T %v", err, err)
				}
			}, testutil.JSONRequest("PUT", "/api/issues/rate-limited", nil)).Want(tc.status)
			body := res.Map()
			if body["code"] != tc.code || body["error"] != tc.code {
				t.Fatalf("body %v, want code %s", body, tc.code)
			}
			if got := res.Header().Get("Retry-After"); got != tc.retryAfter {
				t.Fatalf("Retry-After = %q, want %q", got, tc.retryAfter)
			}
			if recovery, _ := body["recovery"].(string); recovery == "" || body["message"] != recovery {
				t.Fatalf("missing recovery step: %v", body)
			}
			status, code, unknown := batchDeliveryFailure(err)
			wantStatus := map[int]int{429: 429, 503: 503, 409: 409}[tc.status]
			wantCode := map[string]string{
				"feature_delivery_checks_rate_limited": "feature_delivery_checks_rate_limited",
				"feature_delivery_checks_unavailable":  "dependency_unavailable",
				"feature_delivery_checks_head_changed": "delivery_completion_conflict",
			}[tc.code]
			if status != wantStatus || code != wantCode || unknown {
				t.Fatalf("batch item = (%d, %s, %v), want (%d, %s, false)", status, code, unknown, wantStatus, wantCode)
			}
		})
	}
}
