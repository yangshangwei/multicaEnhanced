package handler

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const (
	prWebhookPollInterval   = time.Second
	prWebhookConcurrency    = 2
	prWebhookRetentionDays  = 7
	prWebhookCleanupEvery   = time.Hour
	prWebhookFirstBackoff   = 30 * time.Second
	prWebhookMaxBackoff     = 30 * time.Minute
	prWebhookSignatureError = "webhook_signature_invalid"
)

// prWebhookHeaders lists, per provider, the request headers the verifier and
// parser read. Only these are stored with the raw body.
var prWebhookHeaders = map[string][]string{
	"github":  {"X-GitHub-Event", "X-GitHub-Delivery", "X-Hub-Signature-256"},
	"forgejo": {"X-Gitea-Event", "X-Gitea-Delivery", "X-Gitea-Signature"},
	"gitlab":  {"X-Gitlab-Event", "X-Gitlab-Event-UUID", "X-Gitlab-Token"},
}

// prWebhookAdmission is one verified pull-request event to persist.
type prWebhookAdmission struct {
	kind           string
	provider       string
	installationID int64
	connectionID   pgtype.UUID
	workspaceID    pgtype.UUID
	eventID        string
	body           []byte
	headers        http.Header
}

// admitPRWebhook stores a verified PR event and wakes the worker. A
// redelivery of a stored event is acknowledged without a second row.
func (h *Handler) admitPRWebhook(ctx context.Context, in prWebhookAdmission) error {
	digest := sha256.Sum256(in.body)
	eventDigest := hex.EncodeToString(digest[:])
	if in.eventID == "" {
		// Some installations omit the provider delivery header. The authenticated
		// raw body still supplies a deterministic original-event identity.
		in.eventID = "sha256:" + eventDigest
	}
	kept := map[string]string{}
	for _, name := range prWebhookHeaders[in.provider] {
		if value := in.headers.Get(name); value != "" {
			kept[name] = value
		}
	}
	headers, err := json.Marshal(kept)
	if err != nil {
		return err
	}
	params := db.AdmitPRWebhookDeliveryParams{Kind: in.kind, EventID: in.eventID, EventDigest: eventDigest, Body: in.body, Headers: headers}
	if in.kind == "github" {
		params.InstallationID = pgtype.Int8{Int64: in.installationID, Valid: true}
	} else {
		params.ConnectionID, params.WorkspaceID = in.connectionID, in.workspaceID
	}
	if _, err = h.Queries.AdmitPRWebhookDelivery(ctx, params); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	h.PRWebhookWorker.Notify()
	return nil
}

// prWebhookHeader rebuilds the stored verifier headers.
func prWebhookHeader(d db.PrWebhookDelivery) http.Header {
	out := http.Header{}
	var kept map[string]string
	if json.Unmarshal(d.Headers, &kept) == nil {
		for name, value := range kept {
			out.Set(name, value)
		}
	}
	return out
}

// PRWebhookWorker owns stored PR webhook processing. Queue and lease both live
// in Postgres, so a restart or another replica reclaims expired rows; the
// in-memory notification only shortens latency.
type PRWebhookWorker struct {
	h      *Handler
	notify chan struct{}
	done   chan struct{}
}

func NewPRWebhookWorker(h *Handler) *PRWebhookWorker {
	return &PRWebhookWorker{h: h, notify: make(chan struct{}, prWebhookConcurrency), done: make(chan struct{})}
}

func (w *PRWebhookWorker) Notify() {
	if w == nil {
		return
	}
	select {
	case w.notify <- struct{}{}:
	default:
	}
}

// Run polls as a recovery sweeper and wakes after local intake. ProcessNext is
// exported to the package so tests drive the queue synchronously.
func (w *PRWebhookWorker) Run(ctx context.Context) {
	if w == nil {
		return
	}
	defer close(w.done)
	if w.h == nil || w.h.Queries == nil {
		return
	}
	var workers sync.WaitGroup
	workers.Add(prWebhookConcurrency + 1)
	for range prWebhookConcurrency {
		go func() {
			defer workers.Done()
			w.runLoop(ctx)
		}()
	}
	go func() {
		defer workers.Done()
		w.cleanupLoop(ctx)
	}()
	workers.Wait()
}

func (w *PRWebhookWorker) runLoop(ctx context.Context) {
	ticker := time.NewTicker(prWebhookPollInterval)
	defer ticker.Stop()
	for {
		worked, err := w.ProcessNext(ctx)
		if err != nil && !errors.Is(err, context.Canceled) {
			slog.Error("pr webhook worker: process delivery", "error", err)
		}
		if worked {
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-w.notify:
		case <-ticker.C:
		}
	}
}

// Raw bodies are kept only as long as a retry or an investigation needs them.
func (w *PRWebhookWorker) cleanupLoop(ctx context.Context) {
	ticker := time.NewTicker(prWebhookCleanupEvery)
	defer ticker.Stop()
	for {
		if removed, err := w.h.Queries.DeleteExpiredPRWebhookDeliveries(ctx, prWebhookRetentionDays); err != nil && !errors.Is(err, context.Canceled) {
			slog.Warn("pr webhook worker: delete expired deliveries", "error", err)
		} else if removed > 0 {
			slog.Info("pr webhook worker: deleted expired deliveries", "count", removed)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (w *PRWebhookWorker) WaitWithTimeout(timeout time.Duration) bool {
	if w == nil {
		return true
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-w.done:
		return true
	case <-timer.C:
		return false
	}
}

// prWebhookResult is what one processing attempt decided for the delivery.
type prWebhookResult struct {
	settled []pgtype.UUID // issues that need nothing further from this event
	retry   time.Duration // >0 keeps the delivery queued
	reason  string        // last refusal code, recorded on the row
	failed  bool          // the event could not be authenticated or an issue was left blocked
}

func (w *PRWebhookWorker) ProcessNext(ctx context.Context) (bool, error) {
	delivery, err := w.h.Queries.ClaimQueuedPRWebhookDelivery(ctx)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("claim pr webhook delivery: %w", err)
	}
	settled := map[pgtype.UUID]bool{}
	for _, id := range delivery.SettledIssueIds {
		settled[id] = true
	}
	var result prWebhookResult
	switch delivery.Kind {
	case "github":
		result = w.h.processGitHubPullRequestDelivery(ctx, delivery, settled)
	default:
		result = w.h.processVCSPullRequestDelivery(ctx, delivery, settled)
	}
	ids := append([]pgtype.UUID{}, delivery.SettledIssueIds...)
	for _, id := range result.settled {
		if !settled[id] {
			settled[id] = true
			ids = append(ids, id)
		}
	}
	reason := pgtype.Text{String: result.reason, Valid: result.reason != ""}
	if result.retry > 0 {
		_, err = w.h.Queries.RetryClaimedPRWebhookDelivery(ctx, db.RetryClaimedPRWebhookDeliveryParams{
			ID: delivery.ID, LeaseToken: delivery.LeaseToken, LastError: reason, SettledIssueIds: ids,
			AvailableAt: pgtype.Timestamptz{Time: time.Now().Add(result.retry), Valid: true},
		})
	} else {
		status := "done"
		if result.failed {
			status = "failed"
		}
		_, err = w.h.Queries.FinishClaimedPRWebhookDelivery(ctx, db.FinishClaimedPRWebhookDeliveryParams{
			ID: delivery.ID, LeaseToken: delivery.LeaseToken, Status: status, LastError: reason, SettledIssueIds: ids,
		})
	}
	if errors.Is(err, pgx.ErrNoRows) {
		// Another worker reclaimed an expired lease; it owns the outcome now.
		slog.Warn("pr webhook worker: lease lost", "delivery_id", uuidToString(delivery.ID))
		return true, nil
	}
	return true, err
}

// add records one issue's completion outcome. Each outcome settles the
// issue for this event: the stored delivery is not re-run for it.
func (r *prWebhookResult) add(issue db.Issue, err error) {
	r.settled = append(r.settled, issue.ID)
	if err != nil {
		r.reason = prAdvanceReason(err)
	}
}

// merge folds one workspace's outcome into the delivery's.
func (r *prWebhookResult) merge(other prWebhookResult) {
	r.settled = append(r.settled, other.settled...)
	if other.retry > 0 && (r.retry == 0 || other.retry > r.retry) {
		r.retry = other.retry
	}
	if other.reason != "" {
		r.reason = other.reason
	}
	r.failed = r.failed || other.failed
}

// prAdvanceReason is the refusal code recorded for an operator.
func prAdvanceReason(err error) string {
	var refusal service.DeliveryCompletionError
	if errors.As(err, &refusal) {
		return refusal.Code
	}
	return "completion_error"
}
