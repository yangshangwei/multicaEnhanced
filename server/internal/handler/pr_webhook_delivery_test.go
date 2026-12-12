package handler

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/events"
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
// signed webhook for that merge from either GitHub or Forgejo.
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
	raw, err := json.Marshal(map[string]any{
		"action": "closed", "installation": map[string]any{"id": s.installation},
		"repository": map[string]any{"name": "widget", "owner": map[string]any{"login": "acme", "username": "acme"}},
		"pull_request": map[string]any{"number": 7, "title": "Fix " + identifier, "body": "Closes " + identifier,
			"state": "closed", "merged": true, "draft": false, "html_url": "https://example.invalid/acme/widget/pull/7",
			"created_at": clock, "updated_at": clock, "merged_at": clock, "closed_at": clock,
			"head": map[string]any{"ref": "fix/" + identifier, "sha": "abc123"},
			"user": map[string]any{"login": "octocat", "username": "octocat"}},
	})
	if err != nil {
		t.Fatal(err)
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
	}
}
