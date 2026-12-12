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
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
	"github.com/multica-ai/multica/server/pkg/protocol"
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
	settled []pgtype.UUID    // issues that need nothing further from this event
	pending []prBlockedIssue // transient refusals, retried while the window lasts
	blocked []prBlockedIssue // final refusals, each left a notice
	retry   time.Duration    // provider wait (Retry-After) or a lookup backoff
	reason  string           // last refusal code, recorded on the row
	failed  bool             // the event could not be authenticated
	pr      string           // owner/repo#number, named in notices
}

type prBlockedIssue struct {
	issue  db.Issue
	reason string
}

func (r prWebhookResult) retryable() bool { return r.retry > 0 || len(r.pending) > 0 }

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
	retry := result.retryable() && !result.failed && time.Now().Before(delivery.DeadlineAt.Time)
	exhausted := result.retryable() && !result.failed && !retry
	if exhausted {
		// The window is over: report what kept each issue from completing.
		const prefix = "webhook_retry_window_exhausted:"
		for _, p := range result.pending {
			p.reason = prefix + p.reason
			result.blocked = append(result.blocked, p)
		}
		result.pending = nil
		result.reason = prefix + result.reason
	}
	for _, b := range result.blocked {
		if !settled[b.issue.ID] {
			w.h.notePRAutoCompleteBlocked(ctx, b.issue, result.pr, b.reason)
			result.settled = append(result.settled, b.issue.ID)
		}
	}
	ids := append([]pgtype.UUID{}, delivery.SettledIssueIds...)
	for _, id := range result.settled {
		if !settled[id] {
			settled[id] = true
			ids = append(ids, id)
		}
	}
	reason := pgtype.Text{String: result.reason, Valid: result.reason != ""}
	if retry {
		_, err = w.h.Queries.RetryClaimedPRWebhookDelivery(ctx, db.RetryClaimedPRWebhookDeliveryParams{
			ID: delivery.ID, LeaseToken: delivery.LeaseToken, LastError: reason, SettledIssueIds: ids,
			AvailableAt: pgtype.Timestamptz{Time: time.Now().Add(prWebhookBackoff(delivery.Attempts, result.retry)), Valid: true},
		})
	} else {
		status := "done"
		if result.failed || exhausted || len(result.blocked) > 0 {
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

// add records one issue's completion outcome. Success and permanent
// refusals settle the issue for this event; a transient refusal keeps the
// delivery queued so the next attempt runs the issue again.
func (r *prWebhookResult) add(issue db.Issue, err error) {
	if err == nil {
		r.settled = append(r.settled, issue.ID)
		return
	}
	reason := prAdvanceReason(err)
	if wait, retryable := prAdvanceRetry(err); retryable {
		r.pending = append(r.pending, prBlockedIssue{issue: issue, reason: reason})
		if wait > r.retry {
			r.retry = wait
		}
		r.reason = reason
		return
	}
	r.blocked = append(r.blocked, prBlockedIssue{issue: issue, reason: reason})
	r.reason = reason
}

// merge folds one workspace's outcome into the delivery's.
func (r *prWebhookResult) merge(other prWebhookResult) {
	r.settled = append(r.settled, other.settled...)
	r.pending = append(r.pending, other.pending...)
	r.blocked = append(r.blocked, other.blocked...)
	if other.retry > 0 && (r.retry == 0 || other.retry > r.retry) {
		r.retry = other.retry
	}
	if other.reason != "" {
		r.reason = other.reason
	}
	r.failed = r.failed || other.failed
	if r.pr == "" {
		r.pr = other.pr
	}
}

// prAdvanceReason is the refusal code recorded for an operator.
func prAdvanceReason(err error) string {
	var refusal service.DeliveryCompletionError
	if errors.As(err, &refusal) {
		return refusal.Code
	}
	var postgres *pgconn.PgError
	if errors.As(err, &postgres) {
		return "database_" + postgres.Code
	}
	return "completion_error"
}

// prAdvanceRetry decides whether a completion refusal can succeed later
// without anyone acting. Throttling, an unavailable check refresh and
// errors outside the completion contract (lock contention, connection loss,
// shutdown) retry; a missing row does not. Denials, conflicts (including a changed PR head) and
// other client errors are final: this event can never complete the issue.
func prAdvanceRetry(err error) (time.Duration, bool) {
	var limited service.FeatureDeliveryChecksRateLimited
	if errors.As(err, &limited) {
		return limited.RetryAfter, true
	}
	var pending *service.FeatureDeliveryRefreshRequired
	if errors.As(err, &pending) {
		return 0, true
	}
	var refusal service.DeliveryCompletionError
	if errors.As(err, &refusal) {
		return 0, refusal.Status >= 500
	}
	// A row that vanished (the issue was deleted) will not come back.
	return 0, !errors.Is(err, pgx.ErrNoRows)
}

// prWebhookBackoff doubles from 30 seconds up to 30 minutes, and never asks
// for a retry sooner than the provider's own wait.
func prWebhookBackoff(attempts int32, wait time.Duration) time.Duration {
	backoff := prWebhookFirstBackoff
	for i := int32(0); i < attempts && backoff < prWebhookMaxBackoff; i++ {
		backoff *= 2
	}
	backoff = min(backoff, prWebhookMaxBackoff)
	return max(backoff, wait)
}

// notePRAutoCompleteBlocked leaves a durable reason on an issue a merged PR
// should have completed. Like other platform notices it is a system comment
// without mentions, so it wakes no agent and notifies no subscriber.
func (h *Handler) notePRAutoCompleteBlocked(ctx context.Context, issue db.Issue, pr, reason string) {
	content := fmt.Sprintf("A merged pull request (PR `%s`) closes this issue, but automatic completion did not run: `%s`. "+
		"The issue keeps its current status. Mark it done manually after checking the delivery evidence, or redeliver the webhook after fixing the cause.", pr, reason)
	created, err := h.Queries.CreateComment(ctx, db.CreateCommentParams{
		ID:          dbid.NewV7(),
		IssueID:     issue.ID,
		WorkspaceID: issue.WorkspaceID,
		AuthorType:  "system",
		AuthorID:    pgtype.UUID{Valid: true},
		Content:     content,
		Type:        "system",
	})
	if err != nil {
		slog.Warn("pr webhook worker: create blocked-completion notice failed", "error", err, "issue_id", uuidToString(issue.ID))
		return
	}
	comment := created.Comment()
	h.publish(protocol.EventCommentCreated, uuidToString(issue.WorkspaceID), "system", "", map[string]any{
		"comment":             commentToResponse(comment, nil, nil),
		"issue_title":         issue.Title,
		"issue_assignee_type": textToPtr(issue.AssigneeType),
		"issue_assignee_id":   uuidToPtr(issue.AssigneeID),
		"issue_status":        issue.Status,
		"issue_revision":      created.IssueRevision,
	})
}
