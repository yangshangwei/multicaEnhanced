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
	"strings"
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
	prWebhookPollInterval    = time.Second
	prWebhookMaxPollInterval = 15 * time.Second
	prWebhookConcurrency     = 2
	prWebhookRetentionDays  = 7
	prWebhookCleanupEvery   = time.Hour
	prWebhookFirstBackoff   = 30 * time.Second
	prWebhookMaxBackoff     = 30 * time.Minute
	prWebhookSignatureError = "webhook_signature_invalid"
	// The lease outlives the attempt deadline, so an attempt is abandoned
	// before another worker can reclaim the row and run it a second time.
	prWebhookLease          = 2 * time.Minute
	prWebhookAttemptTimeout = 90 * time.Second
	// A blocked-completion notice that cannot be written keeps the delivery
	// queued past its window for at most this long.
	prWebhookNoticeGrace = time.Hour
)

// prWebhookHeaders lists, per provider, the request headers the verifier and
// parser read. Only these are stored with the raw body. Gitea shares the
// Forgejo adapter and its headers.
var prWebhookHeaders = map[string][]string{
	"github":  {"X-GitHub-Event", "X-GitHub-Delivery", "X-Hub-Signature-256"},
	"forgejo": {"X-Gitea-Event", "X-Gitea-Delivery", "X-Gitea-Signature"},
	"gitea":   {"X-Gitea-Event", "X-Gitea-Delivery", "X-Gitea-Signature"},
	"gitlab":  {"X-Gitlab-Event", "X-Gitlab-Event-UUID", "X-Gitlab-Token"},
}

// GitLab authenticates a webhook by sending the connection's secret itself.
// The queue keeps only a digest of that token, and a stored GitLab event is
// verified against the same digest of the current secret.
const prWebhookGitLabToken = "X-Gitlab-Token"

func prWebhookTokenDigest(token string) string {
	sum := sha256.Sum256([]byte(token))
	return "sha256:" + hex.EncodeToString(sum[:])
}

// prWebhookStoredSecret is the value a stored event of provider is verified
// against. An empty secret stays empty, so it still never verifies.
func prWebhookStoredSecret(provider, secret string) string {
	if provider == "gitlab" && secret != "" {
		return prWebhookTokenDigest(secret)
	}
	return secret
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
	names, ok := prWebhookHeaders[in.provider]
	if !ok {
		// Storing no headers would fail every later verification.
		return fmt.Errorf("pr webhook: no stored headers for provider %q", in.provider)
	}
	kept := map[string]string{}
	for _, name := range names {
		if value := in.headers.Get(name); value != "" {
			if in.provider == "gitlab" && name == prWebhookGitLabToken {
				value = prWebhookTokenDigest(value)
			}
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
	interval := prWebhookPollInterval
	timer := time.NewTimer(interval)
	defer timer.Stop()
	for {
		worked, err := w.ProcessNext(ctx)
		if err != nil && !errors.Is(err, context.Canceled) {
			slog.Error("pr webhook worker: process delivery", "error", err)
		}
		if worked {
			interval = prWebhookPollInterval
			continue
		}
		timer.Reset(interval)
		select {
		case <-ctx.Done():
			return
		case <-w.notify:
			interval = prWebhookPollInterval
		case <-timer.C:
			if interval < prWebhookMaxPollInterval {
				interval = min(interval*2, prWebhookMaxPollInterval)
			}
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
	blocked []prBlockedIssue // final refusals, each to be left a notice
	retry   time.Duration    // provider wait (Retry-After) or a lookup backoff
	reason  string           // event-level cause (lookup failure, bad signature)
	failed  bool             // the event could not be authenticated
	pr      string           // owner/repo#number, named in notices
}

type prBlockedIssue struct {
	issue  db.Issue
	reason string
}

func (r prWebhookResult) retryable() bool { return r.retry > 0 || len(r.pending) > 0 }

// retryLater asks for the whole event to run again, for a cause that is not
// tied to one issue's completion.
func (r *prWebhookResult) retryLater(reason string) {
	r.retry = max(r.retry, prWebhookFirstBackoff)
	r.reason = reason
}

func (w *PRWebhookWorker) ProcessNext(ctx context.Context) (bool, error) {
	delivery, err := w.h.Queries.ClaimQueuedPRWebhookDelivery(ctx, int32(prWebhookLease/time.Second))
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("claim pr webhook delivery: %w", err)
	}
	// The attempt, notices included, must finish while this worker still holds
	// the lease; the outcome write below uses the caller's context.
	attemptCtx, cancel := context.WithTimeout(ctx, prWebhookAttemptTimeout)
	defer cancel()
	settled := map[pgtype.UUID]bool{}
	for _, id := range delivery.SettledIssueIds {
		settled[id] = true
	}
	var result prWebhookResult
	switch delivery.Kind {
	case "github":
		result = w.h.processGitHubPullRequestDelivery(attemptCtx, delivery, settled)
	default:
		result = w.h.processVCSPullRequestDelivery(attemptCtx, delivery, settled)
	}
	now := time.Now()
	retry := result.retryable() && !result.failed && now.Before(delivery.DeadlineAt.Time)
	exhausted := result.retryable() && !result.failed && !retry
	if exhausted {
		// The window is over: report what kept each issue from completing.
		const prefix = "webhook_retry_window_exhausted:"
		for _, p := range result.pending {
			p.reason = prefix + p.reason
			result.blocked = append(result.blocked, p)
		}
		result.pending = nil
		if result.reason != "" {
			result.reason = prefix + result.reason
		}
	}
	// An issue settles on a final refusal only once its notice exists. A
	// notice that could not be written runs the event again, so the issue
	// either completes on a later attempt or gets its notice then.
	var noted, unnoted []string
	for _, b := range result.blocked {
		if settled[b.issue.ID] {
			continue
		}
		if err := w.h.notePRAutoCompleteBlocked(attemptCtx, b.issue, result.pr, b.reason); err != nil {
			slog.Warn("pr webhook worker: create blocked-completion notice failed", "error", err, "issue_id", uuidToString(b.issue.ID), "delivery_id", uuidToString(delivery.ID))
			unnoted = append(unnoted, "notice_failed:"+b.reason)
			continue
		}
		noted = append(noted, b.reason)
		result.settled = append(result.settled, b.issue.ID)
	}
	if len(unnoted) > 0 && now.Before(delivery.DeadlineAt.Time.Add(prWebhookNoticeGrace)) {
		retry = true
	}
	ids := append([]pgtype.UUID{}, delivery.SettledIssueIds...)
	for _, id := range result.settled {
		if !settled[id] {
			settled[id] = true
			ids = append(ids, id)
		}
	}
	// Record every cause, not just the issue that ran last.
	var reasons []string
	switch {
	case result.failed:
		reasons = []string{result.reason}
	case retry:
		reasons = unnoted
		for _, p := range result.pending {
			reasons = append(reasons, p.reason)
		}
		reasons = append(reasons, result.reason)
	default:
		reasons = append(append(unnoted, noted...), result.reason)
		if len(unnoted) > 0 {
			slog.Error("pr webhook worker: blocked-completion notice still missing after the retry window", "delivery_id", uuidToString(delivery.ID), "reasons", strings.Join(unnoted, ","))
		}
	}
	joined := joinPRWebhookReasons(reasons)
	reason := pgtype.Text{String: joined, Valid: joined != ""}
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

// joinPRWebhookReasons lists each distinct cause once, in the order seen.
func joinPRWebhookReasons(reasons []string) string {
	seen := map[string]bool{}
	out := make([]string, 0, len(reasons))
	for _, r := range reasons {
		if r != "" && !seen[r] {
			seen[r] = true
			out = append(out, r)
		}
	}
	return strings.Join(out, ",")
}

// add records one issue's completion outcome. Success settles the issue for
// this event; a transient refusal keeps the delivery queued so the next
// attempt runs the issue again; a final refusal leaves a notice.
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
		return
	}
	r.blocked = append(r.blocked, prBlockedIssue{issue: issue, reason: reason})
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
	if service.IsDeliveryCompletionBusy(err) {
		return "delivery_completion_busy"
	}
	var refusal service.DeliveryCompletionError
	if errors.As(err, &refusal) {
		return refusal.Code
	}
	var artifact service.ArtifactError
	if errors.As(err, &artifact) {
		return artifact.Code
	}
	var postgres *pgconn.PgError
	if errors.As(err, &postgres) {
		return "database_" + postgres.Code
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return "attempt_timeout"
	}
	return "completion_error"
}

// prAdvanceRetry decides whether a completion refusal can succeed later
// without anyone acting. Throttling, an unavailable check refresh, lock
// contention or a serialization failure inside the completion, and errors
// outside the completion contract (connection loss, shutdown, the attempt
// deadline) retry; a missing row does not. Denials, conflicts (including a
// changed PR head) and other client errors are final: this event can never
// complete the issue.
func prAdvanceRetry(err error) (time.Duration, bool) {
	var limited service.FeatureDeliveryChecksRateLimited
	if errors.As(err, &limited) {
		return limited.RetryAfter, true
	}
	var pending *service.FeatureDeliveryRefreshRequired
	if errors.As(err, &pending) {
		return 0, true
	}
	if service.IsDeliveryCompletionBusy(err) {
		return 0, true
	}
	var refusal service.DeliveryCompletionError
	if errors.As(err, &refusal) {
		return 0, refusal.Status >= 500
	}
	var artifact service.ArtifactError
	if errors.As(err, &artifact) {
		return 0, artifact.Code == "artifact_authority_busy" || artifact.Status >= 500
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
func (h *Handler) notePRAutoCompleteBlocked(ctx context.Context, issue db.Issue, pr, reason string) error {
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
		// CreateComment matches no row while another writer holds the issue
		// (lock_ordinary_issue_write is NOWAIT); the caller retries.
		return err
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
	return nil
}
