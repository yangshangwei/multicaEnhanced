package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func TestTaskCodeReviewPR_GitHubCreateAndUpdateWithMirror(t *testing.T) {
	f := newTaskCodeReviewFixture(t)
	var revoked atomic.Int32
	var createdOpen atomic.Bool

	sourceGitHubServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "POST /app/installations/777111/access_tokens":
			var scope struct {
				Repositories []string          `json:"repositories"`
				Permissions  map[string]string `json:"permissions"`
			}
			if err := json.NewDecoder(r.Body).Decode(&scope); err != nil {
				t.Errorf("decode token scope: %v", err)
			}
			if !reflect.DeepEqual(scope.Repositories, []string{"demo"}) ||
				scope.Permissions["pull_requests"] != "write" ||
				scope.Permissions["contents"] != "read" {
				t.Errorf("unexpected PR token scope: %+v", scope)
			}
			writeJSON(w, http.StatusCreated, map[string]string{"token": "ghs_pr_write_token"})
		case "DELETE /installation/token":
			revoked.Add(1)
			w.WriteHeader(http.StatusNoContent)
		case "GET /repos/acme/demo":
			writeJSON(w, http.StatusOK, map[string]any{"default_branch": "main"})
		case "GET /repos/acme/demo/branches":
			writeJSON(w, http.StatusOK, []map[string]any{
				{"name": "main"},
				{"name": "feat/review-pr"},
			})
		case "GET /repos/acme/demo/pulls":
			if !createdOpen.Load() {
				writeJSON(w, http.StatusOK, []any{})
				return
			}
			writeJSON(w, http.StatusOK, []map[string]any{
				{
					"number":     42,
					"title":      "Old PR title",
					"body":       "Old body",
					"state":      "open",
					"draft":      false,
					"html_url":   "https://github.com/acme/demo/pull/42",
					"created_at": time.Now().UTC().Format(time.RFC3339),
					"updated_at": time.Now().UTC().Format(time.RFC3339),
					"head":       map[string]any{"ref": "feat/review-pr", "sha": "abc1234"},
					"base":       map[string]any{"ref": "main"},
					"user":       map[string]any{"login": "bot"},
				},
			})
		case "POST /repos/acme/demo/pulls":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("decode create PR body: %v", err)
			}
			if body["head"] != "feat/review-pr" || body["base"] != "main" {
				t.Errorf("unexpected create PR payload: %+v", body)
			}
			createdOpen.Store(true)
			writeJSON(w, http.StatusCreated, map[string]any{
				"number":        42,
				"title":         body["title"],
				"body":          body["body"],
				"state":         "open",
				"draft":         body["draft"],
				"html_url":      "https://github.com/acme/demo/pull/42",
				"created_at":    time.Now().UTC().Format(time.RFC3339),
				"updated_at":    time.Now().UTC().Format(time.RFC3339),
				"additions":     12,
				"deletions":     2,
				"changed_files": 1,
				"head":          map[string]any{"ref": "feat/review-pr", "sha": "abc1234"},
				"base":          map[string]any{"ref": "main"},
				"user":          map[string]any{"login": "bot"},
			})
		case "PATCH /repos/acme/demo/pulls/42":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("decode patch PR body: %v", err)
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"number":        42,
				"title":         body["title"],
				"body":          body["body"],
				"state":         "open",
				"draft":         false,
				"html_url":      "https://github.com/acme/demo/pull/42",
				"created_at":    time.Now().UTC().Format(time.RFC3339),
				"updated_at":    time.Now().UTC().Add(time.Second).Format(time.RFC3339),
				"additions":     12,
				"deletions":     2,
				"changed_files": 1,
				"head":          map[string]any{"ref": "feat/review-pr", "sha": "abc1234"},
				"base":          map[string]any{"ref": "main"},
				"user":          map[string]any{"login": "bot"},
			})
		default:
			t.Errorf("unexpected GitHub request: %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	})

	pem, _ := generateTestRSAKeyPEM(t)
	t.Setenv("GITHUB_APP_ID", "9999")
	t.Setenv("GITHUB_APP_PRIVATE_KEY", string(pem))

	dbfx.Insert(t, "github_installation", testutil.Cols{
		"workspace_id":    testWorkspaceID,
		"installation_id": 777111,
		"account_login":   "acme",
	})
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM issue_pull_request WHERE issue_id = $1`, f.issueID)
		_, _ = testPool.Exec(context.Background(), `DELETE FROM github_pull_request WHERE workspace_id = $1 AND repo_owner = 'acme' AND repo_name = 'demo'`, testWorkspaceID)
	})

	f.report(t, protocol.TaskCodeReviewReport{
		ExecutionMode:   protocol.CodeReviewExecutionModeWorktree,
		GitBranch:       "feat/review-pr",
		RemoteURL:       "git@github.com:acme/demo.git",
		BaseBranch:      "main",
		RelativeWorkDir: "demo",
		BaseTreeOID:     "1111111111111111111111111111111111111111",
		CurrentTreeOID:  "2222222222222222222222222222222222222222",
		AttributionMode: protocol.CodeReviewAttributionIsolatedWorktree,
		IsFinal:         true,
		TotalFiles:      1,
		TotalAdditions:  12,
		TotalDeletions:  2,
		SnapshotSeq:     1,
		Files: []protocol.TaskCodeReviewFileReport{
			{Path: "main.go", Status: protocol.CodeReviewFileStatusModified, Additions: 12, Deletions: 2, Patch: "@@ -1 +1 @@\n+x\n"},
		},
	}).Want(http.StatusOK)

	// 1. PR context detects GitHub provider, pushed branch, suggested title/body.
	ctxReq := testutil.WithURLParams(
		newRequest(http.MethodGet, "/api/tasks/"+f.taskID+"/code-review/pr-context", nil),
		"taskId", f.taskID,
	)
	var prCtx protocol.TaskCodeReviewPRContextResponse
	testutil.Call(t, testHandler.GetTaskCodeReviewPRContext, ctxReq).Want(http.StatusOK).JSON(&prCtx)
	if prCtx.Provider != "github" || !prCtx.CredentialsConfigured || !prCtx.BranchPushed || prCtx.RepoLabel != "acme/demo" {
		t.Fatalf("unexpected PR context: %+v", prCtx)
	}
	if !strings.Contains(prCtx.SuggestedBody, "## Code Review Summary") {
		t.Fatalf("expected review summary in suggested body, got %q", prCtx.SuggestedBody)
	}

	// 2. Create PR.
	createReq := testutil.WithURLParams(
		newRequest(http.MethodPost, "/api/tasks/"+f.taskID+"/code-review/pull-request", protocol.CreateOrUpdateTaskCodeReviewPRRequest{
			BaseBranch:     "main",
			Title:          "feat: review PR",
			Body:           prCtx.SuggestedBody,
			Draft:          true,
			PushBranch:     false,
			UpdateExisting: true,
		}),
		"taskId", f.taskID,
	)
	var createResp protocol.CreateOrUpdateTaskCodeReviewPRResponse
	testutil.Call(t, testHandler.CreateOrUpdateTaskCodeReviewPR, createReq).Want(http.StatusOK).JSON(&createResp)
	if createResp.Action != "created" || createResp.PullRequest.Number != 42 || !createResp.PullRequest.Draft {
		t.Fatalf("unexpected create PR response: %+v", createResp)
	}

	// 3. Verify PR is immediately linked to the issue.
	listReq := testutil.WithURLParams(
		newRequest(http.MethodGet, "/api/issues/"+f.issueID+"/pull-requests", nil),
		"id", f.issueID,
	)
	var listResp struct {
		PullRequests []GitHubPullRequestResponse `json:"pull_requests"`
	}
	testutil.Call(t, testHandler.ListPullRequestsForIssue, listReq).Want(http.StatusOK).JSON(&listResp)
	if len(listResp.PullRequests) != 1 || listResp.PullRequests[0].Number != 42 {
		t.Fatalf("expected linked PR #42 on issue, got %+v", listResp.PullRequests)
	}

	// 4. Calling again with update_existing=true updates PR #42.
	updateReq := testutil.WithURLParams(
		newRequest(http.MethodPost, "/api/tasks/"+f.taskID+"/code-review/pull-request", protocol.CreateOrUpdateTaskCodeReviewPRRequest{
			BaseBranch:     "main",
			Title:          "feat: updated PR title",
			Body:           "Updated body",
			Draft:          false,
			PushBranch:     false,
			UpdateExisting: true,
		}),
		"taskId", f.taskID,
	)
	var updateResp protocol.CreateOrUpdateTaskCodeReviewPRResponse
	testutil.Call(t, testHandler.CreateOrUpdateTaskCodeReviewPR, updateReq).Want(http.StatusOK).JSON(&updateResp)
	if updateResp.Action != "updated" || updateResp.PullRequest.Title != "feat: updated PR title" {
		t.Fatalf("unexpected update PR response: %+v", updateResp)
	}

	if revoked.Load() != 3 {
		t.Fatalf("expected 3 installation tokens revoked, got %d", revoked.Load())
	}
}

func TestTaskCodeReviewPR_GitLabMRAndDaemonPushRoundtrip(t *testing.T) {
	withVCSBox(t)
	f := newTaskCodeReviewFixture(t)

	// Mark runtime online and give task a durable workdir so push capability is enabled.
	_, err := testPool.Exec(context.Background(), `UPDATE agent_runtime SET status = 'online' WHERE id = $1`, f.runtimeID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = testPool.Exec(context.Background(), `UPDATE agent_task_queue SET durable_work_dir = '/tmp/local-repo', branch_name = 'feat/gitlab-mr' WHERE id = $1`, f.taskID)
	if err != nil {
		t.Fatal(err)
	}

	const expectedToken = "glpat-mr-write-token"
	var mrCreated atomic.Bool
	glServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("PRIVATE-TOKEN") != expectedToken {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		escaped := r.URL.EscapedPath()
		switch r.Method + " " + escaped {
		case "GET /api/v4/projects/team%2Fservice":
			writeJSON(w, http.StatusOK, map[string]any{"default_branch": "main"})
		case "GET /api/v4/projects/team%2Fservice/repository/branches":
			writeJSON(w, http.StatusOK, []map[string]any{{"name": "main"}})
		case "GET /api/v4/projects/team%2Fservice/repository/branches/feat%2Fgitlab-mr":
			http.Error(w, "not found", http.StatusNotFound)
		case "GET /api/v4/projects/team%2Fservice/merge_requests":
			writeJSON(w, http.StatusOK, []any{})
		case "POST /api/v4/projects/team%2Fservice/merge_requests":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("decode create MR body: %v", err)
			}
			if body["source_branch"] != "feat/gitlab-mr" || body["target_branch"] != "main" {
				t.Errorf("unexpected create MR payload: %+v", body)
			}
			mrCreated.Store(true)
			writeJSON(w, http.StatusCreated, map[string]any{
				"iid":           17,
				"title":         body["title"],
				"description":   body["description"],
				"state":         "opened",
				"draft":         true,
				"web_url":       "https://gitlab.local/team/service/-/merge_requests/17",
				"source_branch": "feat/gitlab-mr",
				"target_branch": "main",
				"sha":           "deadbeef1234",
				"created_at":    time.Now().UTC().Format(time.RFC3339),
				"updated_at":    time.Now().UTC().Format(time.RFC3339),
				"author":        map[string]any{"username": "gl-bot"},
			})
		default:
			t.Errorf("unexpected GitLab request: %s %s", r.Method, escaped)
			http.NotFound(w, r)
		}
	}))
	defer glServer.Close()

	insertTestGitLabConnection(t, testWorkspaceID, glServer.URL, expectedToken)
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM daemon_git_push_request WHERE task_id = $1`, f.taskID)
		_, _ = testPool.Exec(context.Background(), `DELETE FROM issue_vcs_pull_request WHERE issue_id = $1`, f.issueID)
		_, _ = testPool.Exec(context.Background(), `DELETE FROM vcs_pull_request WHERE workspace_id = $1`, testWorkspaceID)
	})

	f.report(t, protocol.TaskCodeReviewReport{
		ExecutionMode:   protocol.CodeReviewExecutionModeWorktree,
		GitBranch:       "feat/gitlab-mr",
		RemoteURL:       glServer.URL + "/team/service.git",
		BaseBranch:      "main",
		RelativeWorkDir: "service",
		BaseTreeOID:     "1111111111111111111111111111111111111111",
		CurrentTreeOID:  "2222222222222222222222222222222222222222",
		AttributionMode: protocol.CodeReviewAttributionIsolatedWorktree,
		IsFinal:         true,
		TotalFiles:      1,
		TotalAdditions:  5,
		TotalDeletions:  0,
		SnapshotSeq:     1,
		Files: []protocol.TaskCodeReviewFileReport{
			{Path: "svc.go", Status: protocol.CodeReviewFileStatusAdded, Additions: 5, Patch: "@@ -0,0 +1,5 @@\n+svc\n"},
		},
	}).Want(http.StatusOK)

	// Verify PR context reports branch_pushed=false and can_push_from_daemon=true.
	ctxReq := testutil.WithURLParams(
		newRequest(http.MethodGet, "/api/tasks/"+f.taskID+"/code-review/pr-context", nil),
		"taskId", f.taskID,
	)
	var prCtx protocol.TaskCodeReviewPRContextResponse
	testutil.Call(t, testHandler.GetTaskCodeReviewPRContext, ctxReq).Want(http.StatusOK).JSON(&prCtx)
	if prCtx.Provider != "gitlab" || !prCtx.CredentialsConfigured || prCtx.BranchPushed || !prCtx.CanPushFromDaemon {
		t.Fatalf("unexpected GitLab PR context: %+v", prCtx)
	}

	// Simulate daemon heartbeat claiming the pending push request and completing it asynchronously.
	doneDaemon := make(chan struct{})
	go func() {
		defer close(doneDaemon)
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) {
			hbReq := testutil.JSONRequest(http.MethodPost, "/api/daemon/heartbeat", map[string]any{
				"runtime_id":            f.runtimeID,
				"supports_batch_import": true,
			})
			hbReq.Header.Set("Authorization", "Bearer "+f.token)
			wrappedHB := middleware.DaemonAuth(testHandler.Queries, nil, nil, nil)(http.HandlerFunc(testHandler.DaemonHeartbeat))
			rec := httptest.NewRecorder()
			wrappedHB.ServeHTTP(rec, hbReq)
			if rec.Code == http.StatusOK {
				var hb protocol.DaemonHeartbeatAckPayload
				if json.Unmarshal(rec.Body.Bytes(), &hb) == nil && len(hb.PendingGitPushes) == 1 {
					pushReq := hb.PendingGitPushes[0]
					completeReq := testutil.WithURLParams(
						testutil.JSONRequest(http.MethodPost, "/api/daemon/runtimes/"+f.runtimeID+"/git-push/"+pushReq.ID+"/complete", protocol.DaemonGitPushResultPayload{
							Status:    "completed",
							HeadSHA:   "deadbeef1234",
							RemoteURL: glServer.URL + "/team/service.git",
						}),
						"runtimeId", f.runtimeID,
						"requestId", pushReq.ID,
					)
					completeReq.Header.Set("Authorization", "Bearer "+f.token)
					wrappedComplete := middleware.DaemonAuth(testHandler.Queries, nil, nil, nil)(http.HandlerFunc(testHandler.CompleteDaemonGitPush))
					cRec := httptest.NewRecorder()
					wrappedComplete.ServeHTTP(cRec, completeReq)
					return
				}
			}
			time.Sleep(50 * time.Millisecond)
		}
	}()

	createReq := testutil.WithURLParams(
		newRequest(http.MethodPost, "/api/tasks/"+f.taskID+"/code-review/pull-request", protocol.CreateOrUpdateTaskCodeReviewPRRequest{
			BaseBranch:     "main",
			Title:          "feat: gitlab mr",
			Body:           prCtx.SuggestedBody,
			Draft:          true,
			PushBranch:     true,
			UpdateExisting: true,
		}),
		"taskId", f.taskID,
	)
	var createResp protocol.CreateOrUpdateTaskCodeReviewPRResponse
	testutil.Call(t, testHandler.CreateOrUpdateTaskCodeReviewPR, createReq).Want(http.StatusOK).JSON(&createResp)
	<-doneDaemon

	if !createResp.Pushed || createResp.Action != "created" || createResp.PullRequest.Provider != "gitlab" || createResp.PullRequest.Number != 17 {
		t.Fatalf("unexpected GitLab MR response: %+v", createResp)
	}
	if !strings.HasPrefix(createResp.PullRequest.Title, "Draft:") {
		t.Fatalf("expected Draft: prefix on GitLab MR title, got %q", createResp.PullRequest.Title)
	}
	if !mrCreated.Load() {
		t.Fatalf("expected GitLab MR endpoint to be invoked")
	}

	// Verify the MR is mirrored & linked to the issue immediately.
	listReq := testutil.WithURLParams(
		newRequest(http.MethodGet, "/api/issues/"+f.issueID+"/pull-requests", nil),
		"id", f.issueID,
	)
	var listResp struct {
		PullRequests []GitHubPullRequestResponse `json:"pull_requests"`
	}
	testutil.Call(t, testHandler.ListPullRequestsForIssue, listReq).Want(http.StatusOK).JSON(&listResp)
	if len(listResp.PullRequests) != 1 || listResp.PullRequests[0].Provider != "gitlab" || listResp.PullRequests[0].Number != 17 {
		t.Fatalf("expected linked GitLab MR !17 on issue, got %+v", listResp.PullRequests)
	}

	// Ensure unrelated random repo_url cannot bypass allowlist (SSRF protection).
	ssrfReq := testutil.WithURLParams(
		newRequest(http.MethodPost, "/api/tasks/"+f.taskID+"/code-review/pull-request", protocol.CreateOrUpdateTaskCodeReviewPRRequest{
			RepoURL:        "http://169.254.169.254/internal/repo.git",
			BaseBranch:     "main",
			Title:          "ssrf test",
			Body:           "body",
			PushBranch:     false,
			UpdateExisting: false,
		}),
		"taskId", f.taskID,
	)
	_ = uuid.NewString()
	// Since repo_url is ignored when not in allowlist, it still targets the bound GitLab URL (not 169.254.169.254).
	testutil.Call(t, testHandler.CreateOrUpdateTaskCodeReviewPR, ssrfReq).Want(http.StatusOK)
}

func TestDispatchAndAwaitDaemonGitPush_CancelMarksPendingCancelled(t *testing.T) {
	f := newTaskCodeReviewFixture(t)
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM daemon_git_push_request WHERE task_id = $1`, f.taskID)
	})

	wsUUID := mustTestUUID(t, testWorkspaceID)
	userUUID := mustTestUUID(t, testUserID)
	task := db.AgentTaskQueue{
		ID:        mustTestUUID(t, f.taskID),
		RuntimeID: mustTestUUID(t, f.runtimeID),
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	type result struct {
		headSHA string
		errCode string
		errMsg  string
	}
	resCh := make(chan result, 1)
	go func() {
		sha, code, msg := testHandler.dispatchAndAwaitDaemonGitPush(
			ctx, wsUUID, task, userUUID, f.daemonID, "/tmp/cancel-repo", "", "feat/cancel-me",
		)
		resCh <- result{headSHA: sha, errCode: code, errMsg: msg}
	}()

	// Wait until the pending push request row is persisted, then cancel the caller context.
	var reqID pgtype.UUID
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		err := testPool.QueryRow(context.Background(),
			`SELECT id FROM daemon_git_push_request WHERE task_id = $1 AND branch_name = 'feat/cancel-me'`,
			f.taskID,
		).Scan(&reqID)
		if err == nil && reqID.Valid {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if !reqID.Valid {
		t.Fatalf("timed out waiting for pending daemon_git_push_request row")
	}

	cancel()
	res := <-resCh
	if res.errCode != "cancelled" {
		t.Fatalf("expected cancelled error code, got %+v", res)
	}

	row, err := testHandler.Queries.GetDaemonGitPushRequestByID(context.Background(), reqID)
	if err != nil {
		t.Fatalf("GetDaemonGitPushRequestByID: %v", err)
	}
	if row.Status != "failed" || row.ErrorCode != "cancelled" {
		t.Fatalf("expected pending push row to be marked failed/cancelled, got status=%q error_code=%q", row.Status, row.ErrorCode)
	}

	// Ensure daemon claiming pending pushes will never pick up the cancelled ghost request.
	claimed, err := testHandler.Queries.ClaimPendingDaemonGitPushRequests(context.Background(), db.ClaimPendingDaemonGitPushRequestsParams{
		RuntimeID: task.RuntimeID,
		Limit:     10,
	})
	if err != nil {
		t.Fatalf("ClaimPendingDaemonGitPushRequests: %v", err)
	}
	if len(claimed) != 0 {
		t.Fatalf("expected 0 claimed requests after cancellation, got %d", len(claimed))
	}
}

func TestDispatchAndAwaitDaemonGitPush_ReusesActiveInFlightRequest(t *testing.T) {
	f := newTaskCodeReviewFixture(t)
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM daemon_git_push_request WHERE task_id = $1`, f.taskID)
	})

	wsUUID := mustTestUUID(t, testWorkspaceID)
	userUUID := mustTestUUID(t, testUserID)
	task := db.AgentTaskQueue{
		ID:        mustTestUUID(t, f.taskID),
		RuntimeID: mustTestUUID(t, f.runtimeID),
	}

	existingID := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	_, err := testHandler.Queries.CreateDaemonGitPushRequest(context.Background(), db.CreateDaemonGitPushRequestParams{
		ID:          existingID,
		WorkspaceID: wsUUID,
		DaemonID:    f.daemonID,
		RuntimeID:   task.RuntimeID,
		TaskID:      task.ID,
		LocalPath:   "/tmp/dedup-repo",
		RepoPath:    "svc",
		BranchName:  "feat/dedup",
		RemoteName:  "origin",
		RequestedBy: userUUID,
	})
	if err != nil {
		t.Fatalf("CreateDaemonGitPushRequest: %v", err)
	}

	// A reusing caller cancelling mid-wait must NOT cancel the original pending request.
	cancelCtx, cancel := context.WithCancel(context.Background())
	reusedCancelCode := make(chan string, 1)
	go func() {
		_, code, _ := testHandler.dispatchAndAwaitDaemonGitPush(
			cancelCtx, wsUUID, task, userUUID, f.daemonID, "/tmp/dedup-repo", "svc", "feat/dedup",
		)
		reusedCancelCode <- code
	}()
	time.Sleep(80 * time.Millisecond)
	cancel()
	if cancelCode := <-reusedCancelCode; cancelCode != "cancelled" {
		t.Fatalf("expected cancelled when reused caller cancels, got %q", cancelCode)
	}
	stillPending, err := testHandler.Queries.GetDaemonGitPushRequestByID(context.Background(), existingID)
	if err != nil {
		t.Fatalf("GetDaemonGitPushRequestByID: %v", err)
	}
	if stillPending.Status != "pending" {
		t.Fatalf("expected reused caller cancel to leave original request pending, got %q", stillPending.Status)
	}

	// Another caller waiting on the same branch reuses existingID and receives its completion.
	go func() {
		time.Sleep(80 * time.Millisecond)
		_, _ = testHandler.Queries.CompleteDaemonGitPushRequest(context.Background(), db.CompleteDaemonGitPushRequestParams{
			ID:        existingID,
			RuntimeID: task.RuntimeID,
			Status:    "completed",
			HeadSha:   "cafebabe1234",
			RemoteUrl: "https://github.com/acme/svc.git",
		})
	}()

	headSHA, errCode, errMsg := testHandler.dispatchAndAwaitDaemonGitPush(
		context.Background(), wsUUID, task, userUUID, f.daemonID, "/tmp/dedup-repo", "svc", "feat/dedup",
	)
	if errCode != "" || headSHA != "cafebabe1234" {
		t.Fatalf("expected reused request completion with cafebabe1234, got sha=%q code=%q msg=%q", headSHA, errCode, errMsg)
	}

	var count int
	if err := testPool.QueryRow(context.Background(),
		`SELECT count(*) FROM daemon_git_push_request WHERE task_id = $1 AND branch_name = 'feat/dedup'`,
		f.taskID,
	).Scan(&count); err != nil {
		t.Fatalf("count daemon_git_push_request: %v", err)
	}
	if count != 1 {
		t.Fatalf("expected exactly 1 deduplicated push request row, got %d", count)
	}
}

func mustTestUUID(t *testing.T, s string) pgtype.UUID {
	t.Helper()
	parsed, err := uuid.Parse(s)
	if err != nil {
		t.Fatalf("parse uuid %q: %v", s, err)
	}
	return pgtype.UUID{Bytes: parsed, Valid: true}
}
