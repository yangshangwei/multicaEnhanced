package handler

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// drainPRWebhooks runs the durable PR webhook worker until no delivery is due.
// Tests call it where production relies on the background worker.
func drainPRWebhooks(t *testing.T, h *Handler) {
	t.Helper()
	// Fixtures copy the Handler struct, so bind a worker to the copy that
	// served the request: it carries that test's TxStarter, secrets and fakes.
	worker := NewPRWebhookWorker(h)
	for range 100 {
		worked, err := worker.ProcessNext(context.Background())
		if err != nil {
			t.Fatalf("process PR webhook: %v", err)
		}
		if !worked {
			return
		}
	}
	t.Fatal("PR webhook queue did not drain")
}

// prWebhookScene is one issue that a merged, close-intent PR completes, plus a
// signed webhook for that merge from GitHub or a self-hosted provider
// (Forgejo, Gitea or GitLab).
type prWebhookScene struct {
	provider, issue, connection string
	installation                int64
	secret                      string
}

func newPRWebhookScene(t *testing.T, provider string) *prWebhookScene {
	t.Helper()
	s := &prWebhookScene{provider: provider}
	issue := dbfx.Issue(t, "Merged PR completes this", testutil.Cols{"status": "in_progress"})
	s.issue = issue
	dbfx.Cleanup(t, `DELETE FROM issue_pull_request WHERE issue_id=$1`, issue)
	dbfx.Cleanup(t, `DELETE FROM issue_vcs_pull_request WHERE issue_id=$1`, issue)
	dbfx.Cleanup(t, `DELETE FROM comment WHERE issue_id=$1`, issue)
	dbfx.Cleanup(t, `DELETE FROM activity_log WHERE issue_id=$1`, issue)
	if provider == "github" {
		s.secret = "pr-webhook-" + uuid.NewString()
		t.Setenv("GITHUB_WEBHOOK_SECRET", s.secret)
		s.installation = time.Now().UnixNano()
		dbfx.Insert(t, "github_installation", testutil.Cols{"workspace_id": testWorkspaceID, "installation_id": s.installation, "account_login": "acme", "account_type": "User"})
		dbfx.Cleanup(t, `DELETE FROM github_pull_request WHERE installation_id=$1`, s.installation)
		dbfx.Cleanup(t, `DELETE FROM pr_webhook_delivery WHERE installation_id=$1`, s.installation)
		return s
	}
	box := withVCSBox(t)
	s.secret = vcsTestSecret
	s.connection = seedVCSConnection(t, context.Background(), box, provider, "https://"+uuid.NewString()+".example.invalid")
	dbfx.Cleanup(t, `DELETE FROM vcs_connection WHERE id=$1`, s.connection)
	dbfx.Cleanup(t, `DELETE FROM vcs_pull_request WHERE connection_id=$1`, s.connection)
	dbfx.Cleanup(t, `DELETE FROM pr_webhook_delivery WHERE connection_id=$1`, s.connection)
	return s
}

func (s *prWebhookScene) identifier(t *testing.T) string {
	t.Helper()
	issue := ordinaryDeliveryIssue(t, s.issue)
	return issueToResponse(issue, testHandler.getIssuePrefix(t.Context(), issue.WorkspaceID)).Identifier
}

// request builds the signed merge webhook. The same delivery id twice is a
// redelivery of one event.
func (s *prWebhookScene) request(t *testing.T, deliveryID string) *http.Request {
	t.Helper()
	identifier := s.identifier(t)
	clock := "2026-12-13T00:00:00Z"
	payload := map[string]any{
		"action": "closed", "installation": map[string]any{"id": s.installation},
		"repository": map[string]any{"name": "widget", "owner": map[string]any{"login": "acme", "username": "acme"}},
		"pull_request": map[string]any{"number": 7, "title": "Fix " + identifier, "body": "Closes " + identifier,
			"state": "closed", "merged": true, "draft": false, "html_url": "https://example.invalid/acme/widget/pull/7",
			"created_at": clock, "updated_at": clock, "merged_at": clock, "closed_at": clock,
			"head": map[string]any{"ref": "fix/" + identifier, "sha": "abc123"},
			"user": map[string]any{"login": "octocat", "username": "octocat"}},
	}
	if s.provider == "gitlab" {
		payload = map[string]any{
			"object_kind": "merge_request", "user": map[string]any{"username": "octocat"},
			"project": map[string]any{"path_with_namespace": "acme/widget"},
			"object_attributes": map[string]any{"iid": 7, "title": "Fix " + identifier, "description": "Closes " + identifier,
				"state": "merged", "action": "merge", "source_branch": "fix/" + identifier,
				"url":        "https://example.invalid/acme/widget/-/merge_requests/7",
				"created_at": "2026-12-13 00:00:00 UTC", "updated_at": "2026-12-13 00:00:00 UTC",
				"last_commit": map[string]any{"id": "abc123"}},
		}
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	if s.provider == "gitlab" {
		// GitLab sends the shared secret itself as its whole authentication.
		return vcsWebhookReq(s.connection, map[string]string{"X-Gitlab-Event": "Merge Request Hook", "X-Gitlab-Token": s.secret, "X-Gitlab-Event-UUID": deliveryID}, raw)
	}
	mac := hmac.New(sha256.New, []byte(s.secret))
	mac.Write(raw)
	sig := hex.EncodeToString(mac.Sum(nil))
	if s.provider == "github" {
		return testutil.WithHeaders(testutil.JSONRequest("POST", "/api/webhooks/github", raw), "X-GitHub-Event", "pull_request", "X-Hub-Signature-256", "sha256="+sig, "X-GitHub-Delivery", deliveryID)
	}
	return vcsWebhookReq(s.connection, map[string]string{"X-Gitea-Event": "pull_request", "X-Gitea-Signature": sig, "X-Gitea-Delivery": deliveryID}, raw)
}

func (s *prWebhookScene) serve(h *Handler) http.HandlerFunc {
	if s.provider == "github" {
		return h.HandleGitHubWebhook
	}
	return h.HandleVCSWebhook
}

// countMerges counts merge completions this scene's issue broadcasts.
// Subscriptions cannot be removed, so the counter filters by issue id.
func (s *prWebhookScene) countMerges() func() int {
	var mu sync.Mutex
	n := 0
	testHandler.Bus.Subscribe(protocol.EventIssueUpdated, func(e events.Event) {
		payload, _ := e.Payload.(map[string]any)
		issue, _ := payload["issue"].(IssueResponse)
		if payload["source"] == "github_pr_merged" && issue.ID == s.issue {
			mu.Lock()
			n++
			mu.Unlock()
		}
	})
	return func() int {
		mu.Lock()
		defer mu.Unlock()
		return n
	}
}

func (s *prWebhookScene) status(t *testing.T) string {
	t.Helper()
	return ordinaryDeliveryIssue(t, s.issue).Status
}

func (s *prWebhookScene) deliveries(t *testing.T) int {
	t.Helper()
	if s.provider == "github" {
		return dbfx.Count(t, `SELECT count(*) FROM pr_webhook_delivery WHERE installation_id=$1`, s.installation)
	}
	return dbfx.Count(t, `SELECT count(*) FROM pr_webhook_delivery WHERE connection_id=$1`, s.connection)
}

// blockingTxStarter parks the first status-write transaction until released,
// standing in for any slow completion work (a snapshot refresh, lock waits).
type blockingTxStarter struct {
	base    txStarter
	reached chan struct{}
	release chan struct{}
}

func (b blockingTxStarter) Begin(ctx context.Context) (pgx.Tx, error) {
	select {
	case b.reached <- struct{}{}:
		<-b.release
	default:
	}
	return b.base.Begin(ctx)
}

// GitHub disconnects after ten seconds and never retries on its own. The
// handler must acknowledge before any completion work runs.
func TestPRWebhookAcknowledgesBeforeCompletionWork(t *testing.T) {
	for _, provider := range []string{"github", "forgejo"} {
		t.Run(provider, func(t *testing.T) {
			s := newPRWebhookScene(t, provider)
			gate := blockingTxStarter{base: testHandler.TxStarter, reached: make(chan struct{}), release: make(chan struct{})}
			prior := testHandler.TxStarter
			testHandler.TxStarter = gate
			t.Cleanup(func() { testHandler.TxStarter = prior })
			released := false
			release := func() {
				if !released {
					released = true
					close(gate.release)
				}
			}
			t.Cleanup(release)

			done := make(chan int, 1)
			req := s.request(t, uuid.NewString())
			go func() {
				w := testutil.Call(t, s.serve(testHandler), req)
				done <- w.Code
			}()
			select {
			case code := <-done:
				if code != http.StatusAccepted {
					t.Fatalf("webhook status %d, want 202", code)
				}
			case <-gate.reached:
				release()
				<-done
				t.Fatal("the webhook ran the completion transaction before acknowledging")
			case <-time.After(5 * time.Second):
				t.Fatal("the webhook did not acknowledge")
			}
			if s.status(t) == "done" {
				t.Fatal("the issue completed inside the request")
			}
			release()
			drainPRWebhooks(t, testHandler)
			if got := s.status(t); got != "done" {
				t.Fatalf("issue status after the worker = %s, want done", got)
			}
		})
	}
}

func TestPRWebhookRedeliveryProcessesOnce(t *testing.T) {
	for _, provider := range []string{"github", "forgejo"} {
		t.Run(provider, func(t *testing.T) {
			s := newPRWebhookScene(t, provider)
			merges := s.countMerges()
			id := uuid.NewString()
			testutil.Call(t, s.serve(testHandler), s.request(t, id)).Want(http.StatusAccepted)
			testutil.Call(t, s.serve(testHandler), s.request(t, id)).Want(http.StatusAccepted)
			if n := s.deliveries(t); n != 1 {
				t.Fatalf("redelivery stored %d rows, want 1", n)
			}
			drainPRWebhooks(t, testHandler)
			testutil.Call(t, s.serve(testHandler), s.request(t, id)).Want(http.StatusAccepted)
			drainPRWebhooks(t, testHandler)
			if n := s.deliveries(t); n != 1 {
				t.Fatalf("redelivery after processing stored %d rows, want 1", n)
			}
			if got := s.status(t); got != "done" {
				t.Fatalf("issue status = %s, want done", got)
			}
			if n := merges(); n != 1 {
				t.Fatalf("redelivery completed the issue %d times", n)
			}
		})
	}
}

// githubWebhookThenDrain and vcsWebhookThenDrain serve a webhook and then run
// the PR webhook worker, the way production completes a delivery a moment
// after acknowledging it. They then forget finished deliveries, so a test
// that fires an identical body again (no delivery header, same digest) sees
// it processed again as the synchronous handler used to. Redelivery dedupe
// has its own test above.
func githubWebhookThenDrain(t *testing.T, h *Handler) http.HandlerFunc {
	return webhookThenDrain(t, h, h.HandleGitHubWebhook)
}

func vcsWebhookThenDrain(t *testing.T, h *Handler) http.HandlerFunc {
	return webhookThenDrain(t, h, h.HandleVCSWebhook)
}

func webhookThenDrain(t *testing.T, h *Handler, serve http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var since time.Time
		dbfx.QueryRow(t, `SELECT clock_timestamp()`).Scan(&since)
		serve(w, r)
		drainPRWebhooks(t, h)
		dbfx.Exec(t, `DELETE FROM pr_webhook_delivery WHERE status<>'queued' AND created_at>=$1`, since)
		// A delivery left queued for retry stays for the test to inspect. It
		// goes at cleanup, or a rerun's identical event would be acknowledged
		// as a redelivery of it and never run.
		dbfx.Cleanup(t, `DELETE FROM pr_webhook_delivery WHERE created_at>=$1`, since)
	}
}

// refuseCompletion makes the first n status-write transactions fail with err
// before they start, the way a refused delivery refresh surfaces from
// withDeliveryRefresh. Later attempts run normally.
type refuseCompletion struct {
	base  txStarter
	err   error
	left  *int
	calls *int
}

func (r refuseCompletion) Begin(ctx context.Context) (pgx.Tx, error) {
	*r.calls++
	if *r.left > 0 {
		*r.left--
		return nil, r.err
	}
	return r.base.Begin(ctx)
}

func withRefusedCompletion(t *testing.T, err error, times int) (calls *int) {
	t.Helper()
	left, n := times, 0
	prior := testHandler.TxStarter
	testHandler.TxStarter = refuseCompletion{base: prior, err: err, left: &left, calls: &n}
	t.Cleanup(func() { testHandler.TxStarter = prior })
	return &n
}

func (s *prWebhookScene) delivery(t *testing.T) (status string, attempts int, lastError string, due time.Duration) {
	t.Helper()
	column, value := "installation_id", any(s.installation)
	if s.provider != "github" {
		column, value = "connection_id", s.connection
	}
	var available time.Time
	var reason *string
	dbfx.QueryRow(t, `SELECT status,attempts,last_error,available_at FROM pr_webhook_delivery WHERE `+column+`=$1`, value).Scan(&status, &attempts, &reason, &available)
	if reason != nil {
		lastError = *reason
	}
	return status, attempts, lastError, time.Until(available)
}

func (s *prWebhookScene) makeDue(t *testing.T) {
	t.Helper()
	dbfx.Exec(t, `UPDATE pr_webhook_delivery SET available_at=now() WHERE status='queued' AND (installation_id=$1 OR connection_id::text=$2)`, s.installation, s.connection)
}

func (s *prWebhookScene) notices(t *testing.T) []string {
	t.Helper()
	var raw string
	dbfx.QueryRow(t, `SELECT COALESCE(json_agg(content ORDER BY created_at),'[]')::text FROM comment WHERE issue_id=$1 AND author_type='system'`, s.issue).Scan(&raw)
	var out []string
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestPRWebhookRetriesRateLimitedCompletion(t *testing.T) {
	for _, provider := range []string{"github", "forgejo"} {
		t.Run(provider, func(t *testing.T) {
			s := newPRWebhookScene(t, provider)
			merges := s.countMerges()
			withRefusedCompletion(t, service.FeatureDeliveryChecksRateLimited{RetryAfter: 90 * time.Second}, 1)
			testutil.Call(t, s.serve(testHandler), s.request(t, uuid.NewString())).Want(http.StatusAccepted)
			drainPRWebhooks(t, testHandler)
			status, attempts, reason, due := s.delivery(t)
			if s.status(t) == "done" || status != "queued" || attempts != 1 || reason != "feature_delivery_checks_rate_limited" || due < 85*time.Second {
				t.Fatalf("rate-limited completion: issue=%s row=%s/%d/%s due in %s", s.status(t), status, attempts, reason, due)
			}
			s.makeDue(t)
			drainPRWebhooks(t, testHandler)
			if status, _, _, _ = s.delivery(t); s.status(t) != "done" || status != "done" || merges() != 1 {
				t.Fatalf("retry: issue=%s row=%s merges=%d", s.status(t), status, merges())
			}
			if n := len(s.notices(t)); n != 0 {
				t.Fatalf("a completed retry left %d notices", n)
			}
		})
	}
}

func TestPRWebhookRetryStopsOnRotatedSecret(t *testing.T) {
	for _, provider := range []string{"github", "forgejo"} {
		t.Run(provider, func(t *testing.T) {
			s := newPRWebhookScene(t, provider)
			withRefusedCompletion(t, service.DeliveryCompletionError{Status: http.StatusServiceUnavailable, Code: "feature_delivery_checks_unavailable"}, 1)
			testutil.Call(t, s.serve(testHandler), s.request(t, uuid.NewString())).Want(http.StatusAccepted)
			drainPRWebhooks(t, testHandler)
			if provider == "github" {
				t.Setenv("GITHUB_WEBHOOK_SECRET", "rotated-"+uuid.NewString())
			} else {
				sealed, err := testHandler.VCSSecretBox.Seal([]byte("rotated-" + uuid.NewString()))
				if err != nil {
					t.Fatal(err)
				}
				dbfx.Exec(t, `UPDATE vcs_connection SET webhook_secret_encrypted=$1 WHERE id=$2`, base64.StdEncoding.EncodeToString(sealed), s.connection)
			}
			s.makeDue(t)
			drainPRWebhooks(t, testHandler)
			status, _, reason, _ := s.delivery(t)
			if s.status(t) == "done" || status != "failed" || reason != "webhook_signature_invalid" {
				t.Fatalf("rotated secret: issue=%s row=%s/%s", s.status(t), status, reason)
			}
		})
	}
}

func TestPRWebhookTerminalRefusalLeavesNotice(t *testing.T) {
	s := newPRWebhookScene(t, "github")
	calls := withRefusedCompletion(t, service.DeliveryCompletionError{Status: http.StatusConflict, Code: "feature_delivery_checks_head_changed"}, 5)
	testutil.Call(t, s.serve(testHandler), s.request(t, uuid.NewString())).Want(http.StatusAccepted)
	drainPRWebhooks(t, testHandler)
	s.makeDue(t)
	drainPRWebhooks(t, testHandler)
	status, _, reason, _ := s.delivery(t)
	notices := s.notices(t)
	if s.status(t) == "done" || status != "failed" || reason != "feature_delivery_checks_head_changed" || *calls != 1 {
		t.Fatalf("terminal refusal: issue=%s row=%s/%s attempts=%d", s.status(t), status, reason, *calls)
	}
	if len(notices) != 1 || !strings.Contains(notices[0], "feature_delivery_checks_head_changed") || !strings.Contains(notices[0], "acme/widget#7") {
		t.Fatalf("notices = %q", notices)
	}
}

func TestPRWebhookRetryWindowExhaustedLeavesNotice(t *testing.T) {
	s := newPRWebhookScene(t, "forgejo")
	withRefusedCompletion(t, service.DeliveryCompletionError{Status: http.StatusServiceUnavailable, Code: "feature_delivery_checks_unavailable"}, 100)
	testutil.Call(t, s.serve(testHandler), s.request(t, uuid.NewString())).Want(http.StatusAccepted)
	drainPRWebhooks(t, testHandler)
	if status, _, _, _ := s.delivery(t); status != "queued" || len(s.notices(t)) != 0 {
		t.Fatalf("first refusal ended the delivery: %s", status)
	}
	dbfx.Exec(t, `UPDATE pr_webhook_delivery SET available_at=now(), deadline_at=now()-interval '1 second' WHERE connection_id=$1`, s.connection)
	drainPRWebhooks(t, testHandler)
	status, _, reason, _ := s.delivery(t)
	notices := s.notices(t)
	if s.status(t) == "done" || status != "failed" || reason != "webhook_retry_window_exhausted:feature_delivery_checks_unavailable" {
		t.Fatalf("exhausted window: issue=%s row=%s/%s", s.status(t), status, reason)
	}
	if len(notices) != 1 || !strings.Contains(notices[0], "webhook_retry_window_exhausted") {
		t.Fatalf("notices = %q", notices)
	}
}

func TestPRWebhookCleanupKeepsRecentAndQueuedRows(t *testing.T) {
	install := time.Now().UnixNano()
	insert := func(status, finished, deadline string) string {
		id := uuid.NewString()
		finishedAt := any(nil)
		if finished != "" {
			finishedAt = testutil.Raw("now() - interval '" + finished + "'")
		}
		dbfx.Insert(t, "pr_webhook_delivery", testutil.Cols{"id": id, "kind": "github", "installation_id": install, "event_id": id, "event_digest": "d", "body": []byte("{}"),
			"status": status, "finished_at": finishedAt, "deadline_at": testutil.Raw("now() - interval '" + deadline + "'")})
		dbfx.Cleanup(t, `DELETE FROM pr_webhook_delivery WHERE id=$1`, id)
		return id
	}
	old := insert("done", "8 days", "9 days")
	recent := insert("failed", "1 day", "2 days")
	stranded := insert("queued", "", "8 days")
	pending := insert("queued", "", "1 day")
	if _, err := testHandler.Queries.DeleteExpiredPRWebhookDeliveries(t.Context(), prWebhookRetentionDays); err != nil {
		t.Fatal(err)
	}
	for id, want := range map[string]int{old: 0, recent: 1, stranded: 0, pending: 1} {
		if n := dbfx.Count(t, `SELECT count(*) FROM pr_webhook_delivery WHERE id=$1`, id); n != want {
			t.Errorf("row %s count=%d, want %d", id, n, want)
		}
	}
}

// The notice tells an operator to redeliver after fixing the cause, so a
// redelivery of a failed event must run again; a completed one must not.
func TestPRWebhookRedeliveryRequeuesFailedEvent(t *testing.T) {
	for _, provider := range []string{"github", "forgejo"} {
		t.Run(provider, func(t *testing.T) {
			s := newPRWebhookScene(t, provider)
			merges := s.countMerges()
			withRefusedCompletion(t, service.DeliveryCompletionError{Status: http.StatusConflict, Code: "feature_delivery_checks_head_changed"}, 1)
			id := uuid.NewString()
			testutil.Call(t, s.serve(testHandler), s.request(t, id)).Want(http.StatusAccepted)
			drainPRWebhooks(t, testHandler)
			if status, _, _, _ := s.delivery(t); status != "failed" || s.status(t) == "done" {
				t.Fatalf("refused completion: issue=%s row=%s", s.status(t), status)
			}
			testutil.Call(t, s.serve(testHandler), s.request(t, id)).Want(http.StatusAccepted)
			if status, attempts, reason, _ := s.delivery(t); status != "queued" || attempts != 0 || reason != "" {
				t.Fatalf("redelivered failed event: row=%s/%d/%s, want a fresh queued row", status, attempts, reason)
			}
			drainPRWebhooks(t, testHandler)
			if status, _, _, _ := s.delivery(t); status != "done" || s.status(t) != "done" || merges() != 1 || s.deliveries(t) != 1 {
				t.Fatalf("redelivery after the fix: issue=%s row=%s merges=%d rows=%d", s.status(t), status, merges(), s.deliveries(t))
			}
		})
	}
}

// Gitea shares the Forgejo adapter, and GitLab authenticates by token. Every
// self-hosted provider a connection can name must complete a merged PR from
// its stored delivery.
func TestPRWebhookCompletesForEverySelfHostedProvider(t *testing.T) {
	for _, provider := range []string{"forgejo", "gitea", "gitlab"} {
		t.Run(provider, func(t *testing.T) {
			s := newPRWebhookScene(t, provider)
			testutil.Call(t, s.serve(testHandler), s.request(t, uuid.NewString())).Want(http.StatusAccepted)
			drainPRWebhooks(t, testHandler)
			status, _, reason, _ := s.delivery(t)
			if status != "done" || s.status(t) != "done" {
				t.Fatalf("%s delivery: row=%s/%s issue=%s", provider, status, reason, s.status(t))
			}
		})
	}
}

// The GitLab token is the connection's webhook secret in plaintext. The queue
// may keep a row for days, so it must hold only a digest of the token.
func TestPRWebhookDoesNotStoreGitLabToken(t *testing.T) {
	s := newPRWebhookScene(t, "gitlab")
	testutil.Call(t, s.serve(testHandler), s.request(t, uuid.NewString())).Want(http.StatusAccepted)
	var headers string
	dbfx.QueryRow(t, `SELECT headers::text FROM pr_webhook_delivery WHERE connection_id=$1`, s.connection).Scan(&headers)
	if strings.Contains(headers, s.secret) {
		t.Fatalf("stored headers carry the GitLab token: %s", headers)
	}
	drainPRWebhooks(t, testHandler)
	if status, _, reason, _ := s.delivery(t); status != "done" {
		t.Fatalf("digest-verified delivery: row=%s/%s", status, reason)
	}
}

// A stored GitLab event re-verifies against the current secret, exactly like
// an HMAC provider: rotating the secret ends the retries.
func TestPRWebhookGitLabRetryStopsOnRotatedSecret(t *testing.T) {
	s := newPRWebhookScene(t, "gitlab")
	withRefusedCompletion(t, service.DeliveryCompletionError{Status: http.StatusServiceUnavailable, Code: "feature_delivery_checks_unavailable"}, 1)
	testutil.Call(t, s.serve(testHandler), s.request(t, uuid.NewString())).Want(http.StatusAccepted)
	drainPRWebhooks(t, testHandler)
	sealed, err := testHandler.VCSSecretBox.Seal([]byte("rotated-" + uuid.NewString()))
	if err != nil {
		t.Fatal(err)
	}
	dbfx.Exec(t, `UPDATE vcs_connection SET webhook_secret_encrypted=$1 WHERE id=$2`, base64.StdEncoding.EncodeToString(sealed), s.connection)
	s.makeDue(t)
	drainPRWebhooks(t, testHandler)
	if status, _, reason, _ := s.delivery(t); s.status(t) == "done" || status != "failed" || reason != prWebhookSignatureError {
		t.Fatalf("rotated GitLab secret: issue=%s row=%s/%s", s.status(t), status, reason)
	}
}

// Another writer holding the project row makes the completion's NOWAIT lock
// fail. That clears on its own, so the delivery must stay queued without a
// notice and complete once the lock is gone.
func TestPRWebhookRetriesLockContention(t *testing.T) {
	ctx := context.Background()
	s := newPRWebhookScene(t, "forgejo")
	project := dbfx.Project(t, "PR webhook lock contention")
	dbfx.Exec(t, `UPDATE issue SET project_id=$1 WHERE id=$2`, project, s.issue)
	merges := s.countMerges()
	testutil.Call(t, s.serve(testHandler), s.request(t, uuid.NewString())).Want(http.StatusAccepted)

	holder, err := testPool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = holder.Rollback(ctx) })
	if _, err := holder.Exec(ctx, `SELECT 1 FROM project WHERE id=$1 FOR UPDATE`, project); err != nil {
		t.Fatal(err)
	}
	drainPRWebhooks(t, testHandler)
	status, attempts, reason, _ := s.delivery(t)
	if status != "queued" || attempts != 1 || !strings.HasPrefix(reason, "delivery_completion_busy") || len(s.notices(t)) != 0 || s.status(t) == "done" {
		t.Fatalf("contended attempt: issue=%s row=%s/%d/%s notices=%q", s.status(t), status, attempts, reason, s.notices(t))
	}
	if err := holder.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	s.makeDue(t)
	drainPRWebhooks(t, testHandler)
	if status, _, _, _ = s.delivery(t); status != "done" || s.status(t) != "done" || merges() != 1 {
		t.Fatalf("after the lock cleared: issue=%s row=%s merges=%d", s.status(t), status, merges())
	}
}

// refuseThenHoldIssue refuses every status write with refusal. On the first
// refusal it also has another transaction take the issue row, the way a
// concurrent issue edit would hold it while the worker writes its notice. The
// row is taken only after the pull request is linked, so the attempt reaches
// the notice instead of waiting on the link. The test releases that holder.
type refuseThenHoldIssue struct {
	issue   string
	refusal error
	held    *pgx.Tx
}

func (r refuseThenHoldIssue) Begin(ctx context.Context) (pgx.Tx, error) {
	refusal := r.refusal
	if *r.held != nil {
		return nil, refusal
	}
	tx, err := testPool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `SELECT 1 FROM issue WHERE id=$1 FOR UPDATE`, r.issue); err != nil {
		_ = tx.Rollback(ctx)
		return nil, err
	}
	*r.held = tx
	return nil, refusal
}

// A final refusal settles the issue only once its notice exists; a notice
// that could not be written is retried, never dropped.
func TestPRWebhookRetriesNoticeThatCouldNotBeWritten(t *testing.T) {
	ctx := context.Background()
	s := newPRWebhookScene(t, "github")
	var held pgx.Tx
	prior := testHandler.TxStarter
	testHandler.TxStarter = refuseThenHoldIssue{
		issue:   s.issue,
		refusal: service.DeliveryCompletionError{Status: http.StatusConflict, Code: "feature_delivery_checks_head_changed"},
		held:    &held,
	}
	t.Cleanup(func() {
		testHandler.TxStarter = prior
		if held != nil {
			_ = held.Rollback(ctx)
		}
	})
	testutil.Call(t, s.serve(testHandler), s.request(t, uuid.NewString())).Want(http.StatusAccepted)
	drainPRWebhooks(t, testHandler)
	if held == nil {
		t.Fatal("the refusal did not run")
	}
	status, _, reason, _ := s.delivery(t)
	if status != "queued" || len(s.notices(t)) != 0 || !strings.HasPrefix(reason, "notice_failed") {
		t.Fatalf("lost notice: row=%s/%s notices=%q", status, reason, s.notices(t))
	}
	if err := held.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	s.makeDue(t)
	drainPRWebhooks(t, testHandler)
	status, _, reason, _ = s.delivery(t)
	notices := s.notices(t)
	if status != "failed" || reason != "feature_delivery_checks_head_changed" || len(notices) != 1 || !strings.Contains(notices[0], "feature_delivery_checks_head_changed") || s.status(t) == "done" {
		t.Fatalf("notice retry: issue=%s row=%s/%s notices=%q", s.status(t), status, reason, notices)
	}
	// A finished delivery is not claimed again.
	s.makeDue(t)
	drainPRWebhooks(t, testHandler)
	if n := len(s.notices(t)); n != 1 {
		t.Fatalf("finished delivery wrote %d notices", n)
	}
}

// A notice that cannot be written at the end of the retry window keeps the
// delivery queued past its deadline until the notice lands.
func TestPRWebhookExhaustedWindowRetriesLostNotice(t *testing.T) {
	ctx := context.Background()
	s := newPRWebhookScene(t, "github")
	var held pgx.Tx
	prior := testHandler.TxStarter
	testHandler.TxStarter = refuseThenHoldIssue{
		issue:   s.issue,
		refusal: service.DeliveryCompletionError{Status: http.StatusServiceUnavailable, Code: "feature_delivery_checks_unavailable"},
		held:    &held,
	}
	t.Cleanup(func() {
		testHandler.TxStarter = prior
		if held != nil {
			_ = held.Rollback(ctx)
		}
	})
	testutil.Call(t, s.serve(testHandler), s.request(t, uuid.NewString())).Want(http.StatusAccepted)
	dbfx.Exec(t, `UPDATE pr_webhook_delivery SET deadline_at=now()-interval '1 second' WHERE installation_id=$1`, s.installation)
	drainPRWebhooks(t, testHandler)
	if held == nil {
		t.Fatal("the refusal did not run")
	}
	status, _, reason, _ := s.delivery(t)
	if status != "queued" || reason != "notice_failed:webhook_retry_window_exhausted:feature_delivery_checks_unavailable" || len(s.notices(t)) != 0 {
		t.Fatalf("lost exhausted notice: row=%s/%s notices=%q", status, reason, s.notices(t))
	}
	if err := held.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	s.makeDue(t)
	drainPRWebhooks(t, testHandler)
	status, _, reason, _ = s.delivery(t)
	notices := s.notices(t)
	if status != "failed" || reason != "webhook_retry_window_exhausted:feature_delivery_checks_unavailable" || len(notices) != 1 || !strings.Contains(notices[0], "webhook_retry_window_exhausted") {
		t.Fatalf("notice retry after the window: row=%s/%s notices=%q", status, reason, notices)
	}
}

// The worker abandons an attempt before its lease can expire, so a reclaimed
// delivery is never processed by two workers at once.
func TestPRWebhookAttemptEndsBeforeLease(t *testing.T) {
	if prWebhookAttemptTimeout <= 0 || prWebhookAttemptTimeout >= prWebhookLease {
		t.Fatalf("attempt timeout %s must be positive and shorter than the %s lease", prWebhookAttemptTimeout, prWebhookLease)
	}
	s := newPRWebhookScene(t, "github")
	testutil.Call(t, s.serve(testHandler), s.request(t, uuid.NewString())).Want(http.StatusAccepted)
	// The claim takes the earliest due row, so date this one first.
	dbfx.Exec(t, `UPDATE pr_webhook_delivery SET available_at='2000-01-01' WHERE installation_id=$1`, s.installation)
	claimed, err := testHandler.Queries.ClaimQueuedPRWebhookDelivery(t.Context(), int32(prWebhookLease/time.Second))
	if err != nil {
		t.Fatal(err)
	}
	if !claimed.InstallationID.Valid || claimed.InstallationID.Int64 != s.installation {
		t.Fatalf("claimed another test's delivery %s", uuidToString(claimed.ID))
	}
	var lease float64
	dbfx.QueryRow(t, `SELECT extract(epoch FROM lease_expires_at - now()) FROM pr_webhook_delivery WHERE id=$1`, claimed.ID).Scan(&lease)
	if want := prWebhookLease.Seconds(); lease > want+1 || lease < want-5 {
		t.Fatalf("lease lasts %.0fs, want %.0fs", lease, want)
	}
}

// Disconnecting a provider removes its stored deliveries, including any
// GitLab token digest, with the connection.
func TestDeleteVCSConnectionRemovesStoredDeliveries(t *testing.T) {
	s := newPRWebhookScene(t, "gitlab")
	withRefusedCompletion(t, service.DeliveryCompletionError{Status: http.StatusServiceUnavailable, Code: "feature_delivery_checks_unavailable"}, 1)
	testutil.Call(t, s.serve(testHandler), s.request(t, uuid.NewString())).Want(http.StatusAccepted)
	if n := s.deliveries(t); n != 1 {
		t.Fatalf("stored %d deliveries, want 1", n)
	}
	req := testutil.WithURLParams(newRequest("DELETE", "/api/workspaces/"+testWorkspaceID+"/vcs/connections/"+s.connection, nil), "id", testWorkspaceID, "connectionId", s.connection)
	testutil.Call(t, testHandler.DeleteVCSConnection, req).Want(http.StatusNoContent)
	if n := s.deliveries(t); n != 0 {
		t.Fatalf("disconnect left %d stored deliveries", n)
	}
}
