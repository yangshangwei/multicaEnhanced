package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/integrations/vcs"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

const (
	daemonGitPushPollInterval = 250 * time.Millisecond
	daemonGitPushWaitTimeout  = 50 * time.Second
)

// CompleteDaemonGitPush receives the outcome of a controlled git push executed
// by a daemon runtime (POST /api/daemon/runtimes/{runtimeId}/git-push/{requestId}/complete).
func (h *Handler) CompleteDaemonGitPush(w http.ResponseWriter, r *http.Request) {
	runtimeID := chi.URLParam(r, "runtimeId")
	rt, ok := h.requireDaemonRuntimeAccess(w, r, runtimeID)
	if !ok {
		return
	}
	requestUUID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "requestId"), "requestId")
	if !ok {
		return
	}

	var body protocol.DaemonGitPushResultPayload
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid git push result payload")
		return
	}
	status := strings.TrimSpace(body.Status)
	if status != "completed" && status != "failed" {
		writeError(w, http.StatusBadRequest, "status must be completed or failed")
		return
	}

	_, err := h.Queries.CompleteDaemonGitPushRequest(r.Context(), db.CompleteDaemonGitPushRequestParams{
		ID:           requestUUID,
		RuntimeID:    rt.ID,
		Status:       status,
		HeadSha:      stripNUL(strings.TrimSpace(body.HeadSHA)),
		RemoteUrl:    stripNUL(strings.TrimSpace(body.RemoteURL)),
		ErrorCode:    stripNUL(strings.TrimSpace(body.ErrorCode)),
		ErrorMessage: stripNUL(truncateUTF8(strings.TrimSpace(body.ErrorMessage), 1000)),
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeJSON(w, http.StatusOK, map[string]string{"status": "ignored"})
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to record git push result")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

type resolvedPRProviderTarget struct {
	provider              string // "github" | "gitlab" | "unsupported"
	remoteURL             string
	repoLabel             string
	githubOwner           string
	githubRepo            string
	githubInstallationID  int64
	gitlabConn            *db.VcsConnection
	gitlabAPIBase         string
	gitlabProjectPath     string
	gitlabToken           string
	credentialsConfigured bool
	unavailableReason     string
}

type prPushCapability struct {
	canPush   bool
	localPath string
	daemonID  string
	reason    string
}

// GetTaskCodeReviewPRContext resolves the VCS target, branch push status,
// existing open PR/MR, and suggested title/body for creating or updating a
// GitHub PR or GitLab MR from the Code Review dialog.
func (h *Handler) GetTaskCodeReviewPRContext(w http.ResponseWriter, r *http.Request) {
	taskID := chi.URLParam(r, "taskId")
	task, wsID, ok := h.requireTaskReadAccess(w, r, taskID)
	if !ok {
		return
	}
	wsUUID, ok := parseUUIDOrBadRequest(w, wsID, "workspace_id")
	if !ok {
		return
	}

	ctx := r.Context()
	requestedRepoPath := strings.TrimSpace(r.URL.Query().Get("repo_path"))

	review, hasReview := h.loadOptionalTaskCodeReview(ctx, task.ID, wsUUID)
	var issue *db.Issue
	if task.IssueID.Valid {
		if loaded, err := h.Queries.GetIssue(ctx, task.IssueID); err == nil {
			issue = &loaded
		}
	}

	branchName, remoteURL, baseBranch, effectiveRepoPath, invalidRepoPath := h.resolveTaskPRMetadata(ctx, task, review, hasReview, issue, requestedRepoPath, "")
	if invalidRepoPath {
		writeError(w, http.StatusBadRequest, "repo_path does not match any repository recorded for this review")
		return
	}
	pushCap := h.resolveTaskPushCapability(ctx, task, review, hasReview, branchName, baseBranch)
	target := h.resolveTaskPRProvider(ctx, wsUUID, remoteURL)

	resp := protocol.TaskCodeReviewPRContextResponse{
		Provider:              target.provider,
		RemoteURL:             target.remoteURL,
		RepoLabel:             target.repoLabel,
		RepoPath:              effectiveRepoPath,
		BranchName:            branchName,
		BaseBranch:            baseBranch,
		Branches:              []string{},
		CanPushFromDaemon:     pushCap.canPush,
		PushUnavailableReason: pushCap.reason,
		CredentialsConfigured: target.credentialsConfigured,
		UnavailableReason:     target.unavailableReason,
	}

	// Build suggested title, body, and review summary snippet.
	suggestedTitle, suggestedBody, summarySnippet := h.buildSuggestedPRMetadata(ctx, wsUUID, task, review, hasReview, issue)
	resp.SuggestedTitle = suggestedTitle
	resp.SuggestedBody = suggestedBody
	resp.ReviewSummarySnippet = summarySnippet

	if target.provider == "github" && target.credentialsConfigured {
		h.hydrateGitHubPRContext(ctx, &resp, target, branchName)
	} else if target.provider == "gitlab" && target.credentialsConfigured {
		h.hydrateGitLabPRContext(ctx, &resp, target, branchName)
	}

	if resp.BaseBranch == "" && resp.DefaultBranch != "" {
		resp.BaseBranch = resp.DefaultBranch
	}
	if resp.BaseBranch == "" {
		resp.BaseBranch = "main"
	}
	if len(resp.Branches) == 0 && resp.BaseBranch != "" {
		resp.Branches = []string{resp.BaseBranch}
	}

	if branchName == "" && resp.UnavailableReason == "" {
		resp.UnavailableReason = "branch_missing"
	} else if isDisallowedPRSourceBranch(branchName, resp.DefaultBranch) && resp.UnavailableReason == "" {
		resp.UnavailableReason = "default_branch_cannot_open_pr"
	}

	writeJSON(w, http.StatusOK, resp)
}

// CreateOrUpdateTaskCodeReviewPR optionally pushes the task's local branch via
// the owning daemon, creates or updates a GitHub PR or GitLab MR, persists the
// PR row + issue link immediately, and broadcasts pull_request:updated.
func (h *Handler) CreateOrUpdateTaskCodeReviewPR(w http.ResponseWriter, r *http.Request) {
	taskID := chi.URLParam(r, "taskId")
	task, member, wsUUID, wsID, ok := h.requireHumanTaskCodeReviewActor(w, r, taskID)
	if !ok {
		return
	}

	var req protocol.CreateOrUpdateTaskCodeReviewPRRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid pull request payload")
		return
	}

	title := strings.TrimSpace(req.Title)
	if title == "" {
		writeError(w, http.StatusBadRequest, "title is required")
		return
	}
	if len(title) > 256 {
		title = truncateUTF8(title, 256)
	}
	bodyText := strings.TrimSpace(req.Body)

	ctx := r.Context()
	review, hasReview := h.loadOptionalTaskCodeReview(ctx, task.ID, wsUUID)
	var issue *db.Issue
	if task.IssueID.Valid {
		if loaded, err := h.Queries.GetIssue(ctx, task.IssueID); err == nil {
			issue = &loaded
		}
	}

	branchName, remoteURL, defaultBase, effectiveRepoPath, invalidRepoPath := h.resolveTaskPRMetadata(
		ctx, task, review, hasReview, issue, strings.TrimSpace(req.RepoPath), strings.TrimSpace(req.RepoURL),
	)
	if invalidRepoPath {
		writeError(w, http.StatusBadRequest, "repo_path does not match any repository recorded for this review")
		return
	}
	if branchName == "" {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
			"code":  "branch_missing",
			"error": "task does not have a Git branch name",
		})
		return
	}

	baseBranch := strings.TrimSpace(req.BaseBranch)
	if baseBranch == "" {
		baseBranch = defaultBase
	}
	if baseBranch == "" {
		baseBranch = "main"
	}
	if isDisallowedPRSourceBranch(branchName, baseBranch) {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
			"code":  "default_branch_cannot_open_pr",
			"error": "cannot create a pull request from the target or default branch",
		})
		return
	}

	target := h.resolveTaskPRProvider(ctx, wsUUID, remoteURL)
	if target.provider == "unsupported" || !target.credentialsConfigured {
		code := target.unavailableReason
		if code == "" {
			code = "vcs_not_configured"
		}
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
			"code":  code,
			"error": prUnavailableReasonMessage(code),
		})
		return
	}

	pushed := false
	pushedHeadSHA := ""
	if req.PushBranch {
		pushCap := h.resolveTaskPushCapability(ctx, task, review, hasReview, branchName, baseBranch)
		if !pushCap.canPush {
			writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
				"code":  pushCap.reason,
				"error": prUnavailableReasonMessage(pushCap.reason),
			})
			return
		}
		headSHA, pushErrCode, pushErrMsg := h.dispatchAndAwaitDaemonGitPush(
			ctx, wsUUID, task, member.UserID, pushCap.daemonID, pushCap.localPath, effectiveRepoPath, branchName,
		)
		if pushErrCode != "" {
			writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
				"code":  pushErrCode,
				"error": pushErrMsg,
			})
			return
		}
		pushed = true
		pushedHeadSHA = headSHA
	}

	switch target.provider {
	case "github":
		h.executeGitHubCreateOrUpdatePR(w, r, wsUUID, wsID, member, issue, target, branchName, baseBranch, title, bodyText, req.Draft, req.UpdateExisting, pushed, pushedHeadSHA)
	case "gitlab":
		h.executeGitLabCreateOrUpdateMR(w, r, wsUUID, wsID, member, issue, target, branchName, baseBranch, title, bodyText, req.Draft, req.UpdateExisting, pushed, pushedHeadSHA)
	default:
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
			"code":  "unsupported_remote_provider",
			"error": "only GitHub and configured GitLab repositories are supported",
		})
	}
}

func (h *Handler) loadOptionalTaskCodeReview(ctx context.Context, taskID, wsUUID pgtype.UUID) (db.TaskCodeReview, bool) {
	review, err := h.Queries.GetTaskCodeReviewByTaskAndWorkspace(ctx, db.GetTaskCodeReviewByTaskAndWorkspaceParams{
		TaskID:      taskID,
		WorkspaceID: wsUUID,
	})
	if err != nil {
		return db.TaskCodeReview{}, false
	}
	return review, true
}

func (h *Handler) resolveTaskPRMetadata(
	ctx context.Context,
	task db.AgentTaskQueue,
	review db.TaskCodeReview,
	hasReview bool,
	issue *db.Issue,
	requestedRepoPath string,
	requestedRepoURL string,
) (branchName, remoteURL, baseBranch, repoPath string, invalidRepoPath bool) {
	allowedURLs := make(map[string]string) // normalized lower -> original

	if hasReview {
		var repos []protocol.TaskCodeReviewRepoSummary
		if len(review.Repos) > 0 {
			_ = json.Unmarshal(review.Repos, &repos)
		}
		if requestedRepoPath != "" {
			matched := false
			for _, repo := range repos {
				if repo.RepoPath == requestedRepoPath {
					repoPath = repo.RepoPath
					branchName = strings.TrimSpace(repo.GitBranch)
					remoteURL = strings.TrimSpace(repo.RemoteURL)
					baseBranch = strings.TrimSpace(repo.BaseBranch)
					matched = true
					break
				}
			}
			if !matched {
				return "", "", "", "", true
			}
		}
		if branchName == "" {
			branchName = strings.TrimSpace(review.GitBranch)
		}
		if remoteURL == "" {
			remoteURL = strings.TrimSpace(review.RemoteUrl)
		}
		if baseBranch == "" {
			baseBranch = strings.TrimSpace(review.BaseBranch)
		}
		if remoteURL != "" {
			allowedURLs[strings.ToLower(remoteURL)] = remoteURL
		}
		for _, repo := range repos {
			if u := strings.TrimSpace(repo.RemoteURL); u != "" {
				allowedURLs[strings.ToLower(u)] = u
				if remoteURL == "" {
					remoteURL = u
					if repoPath == "" {
						repoPath = repo.RepoPath
					}
					if branchName == "" {
						branchName = strings.TrimSpace(repo.GitBranch)
					}
					if baseBranch == "" {
						baseBranch = strings.TrimSpace(repo.BaseBranch)
					}
				}
			}
		}
	} else if requestedRepoPath != "" {
		return "", "", "", "", true
	}

	if branchName == "" && task.BranchName.Valid {
		branchName = strings.TrimSpace(task.BranchName.String)
	}

	// Collect project github_repo / remote resources as fallback and SSRF allowlist.
	if issue != nil && issue.ProjectID.Valid {
		if resources, err := h.Queries.ListProjectResourcesInWorkspace(ctx, db.ListProjectResourcesInWorkspaceParams{
			ProjectID:   issue.ProjectID,
			WorkspaceID: issue.WorkspaceID,
		}); err == nil {
			for _, res := range resources {
				if res.ResourceType != "github_repo" {
					continue
				}
				var ref struct {
					URL string `json:"url"`
				}
				if json.Unmarshal(res.ResourceRef, &ref) == nil && strings.TrimSpace(ref.URL) != "" {
					u := strings.TrimSpace(ref.URL)
					allowedURLs[strings.ToLower(u)] = u
					if remoteURL == "" {
						remoteURL = u
					}
				}
			}
		}
	}

	// Only accept an explicit repo_url if it is in the task/project allowlist.
	if requestedRepoURL != "" {
		if canonical, ok := allowedURLs[strings.ToLower(requestedRepoURL)]; ok {
			remoteURL = canonical
		}
	}

	return branchName, remoteURL, baseBranch, repoPath, false
}

func (h *Handler) resolveTaskPushCapability(
	ctx context.Context,
	task db.AgentTaskQueue,
	review db.TaskCodeReview,
	hasReview bool,
	branchName string,
	baseBranch string,
) prPushCapability {
	if branchName == "" {
		return prPushCapability{reason: "branch_missing"}
	}
	if isDisallowedPRSourceBranch(branchName, baseBranch) {
		return prPushCapability{reason: "default_branch_cannot_open_pr"}
	}
	if hasReview && review.ExecutionMode == protocol.CodeReviewExecutionModeInPlace {
		return prPushCapability{reason: "in_place_no_branch_commit"}
	}

	localPath := ""
	if task.DurableWorkDir.Valid && strings.TrimSpace(task.DurableWorkDir.String) != "" {
		localPath = strings.TrimSpace(task.DurableWorkDir.String)
	} else if task.WorkDir.Valid && strings.TrimSpace(task.WorkDir.String) != "" {
		localPath = strings.TrimSpace(task.WorkDir.String)
	}
	if localPath == "" {
		return prPushCapability{reason: "local_path_unavailable"}
	}

	if !task.RuntimeID.Valid {
		return prPushCapability{reason: "daemon_offline"}
	}
	rt, err := h.getAgentRuntime(ctx, "task_code_review_pr", task.RuntimeID)
	if err != nil || rt.Status != "online" {
		return prPushCapability{reason: "daemon_offline"}
	}
	return prPushCapability{
		canPush:   true,
		localPath: localPath,
		daemonID:  rt.DaemonID.String,
	}
}

func (h *Handler) resolveTaskPRProvider(ctx context.Context, wsUUID pgtype.UUID, rawURL string) resolvedPRProviderTarget {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return resolvedPRProviderTarget{
			provider:          "unsupported",
			unavailableReason: "remote_url_missing",
		}
	}

	// 1. GitHub repository.
	if parts := githubCloneURL.FindStringSubmatch(trimmed); parts != nil && validSourcePath(strings.TrimSuffix(parts[2], ".git")) {
		owner := parts[1]
		repo := strings.TrimSuffix(parts[2], ".git")
		target := resolvedPRProviderTarget{
			provider:  "github",
			remoteURL: trimmed,
			repoLabel: owner + "/" + repo,
			githubOwner: owner,
			githubRepo:  repo,
		}
		if !isGitHubRepositoryBrowseConfigured() {
			target.unavailableReason = "github_app_not_configured"
			return target
		}
		installations, err := h.Queries.ListGitHubInstallationsByWorkspace(ctx, wsUUID)
		if err != nil {
			target.unavailableReason = "github_installation_lookup_failed"
			return target
		}
		for _, inst := range installations {
			if strings.EqualFold(inst.AccountLogin, owner) {
				target.githubInstallationID = inst.InstallationID
				target.credentialsConfigured = true
				return target
			}
		}
		target.unavailableReason = "github_installation_missing"
		return target
	}

	// 2. Configured GitLab VCS connection (strictly allowlisted by workspace vcs_connection).
	if parsed, ok := parseGenericGitCloneURL(trimmed); ok && h.isVCSAvailable() {
		connections, err := h.Queries.ListVCSConnectionsByWorkspace(ctx, wsUUID)
		if err == nil {
			for idx := range connections {
				conn := connections[idx]
				if conn.Provider != string(vcs.KindGitLab) {
					continue
				}
				projectPath, matched := matchGitLabInstance(parsed, conn.InstanceUrl)
				if !matched {
					continue
				}
				target := resolvedPRProviderTarget{
					provider:          "gitlab",
					remoteURL:         trimmed,
					repoLabel:         projectPath,
					gitlabConn:        &conn,
					gitlabAPIBase:     strings.TrimRight(vcs.NormalizeInstanceURL(conn.InstanceUrl), "/") + "/api/v4",
					gitlabProjectPath: projectPath,
				}
				if !h.isVCSConfigured() {
					target.unavailableReason = "gitlab_credentials_unavailable"
					return target
				}
				token, openErr := h.openVCSSecret(conn.AccessTokenEncrypted)
				if openErr != nil || strings.TrimSpace(token) == "" {
					target.unavailableReason = "gitlab_credentials_unavailable"
					return target
				}
				target.gitlabToken = token
				target.credentialsConfigured = true
				return target
			}
		}
		if parsed.hostname == "gitlab.com" {
			return resolvedPRProviderTarget{
				provider:          "gitlab",
				remoteURL:         trimmed,
				repoLabel:         parsed.repoPath,
				unavailableReason: "gitlab_connection_missing",
			}
		}
	}

	return resolvedPRProviderTarget{
		provider:          "unsupported",
		remoteURL:         trimmed,
		unavailableReason: "unsupported_remote_provider",
	}
}

func (h *Handler) buildSuggestedPRMetadata(
	ctx context.Context,
	wsUUID pgtype.UUID,
	task db.AgentTaskQueue,
	review db.TaskCodeReview,
	hasReview bool,
	issue *db.Issue,
) (title, body, summarySnippet string) {
	identifier := ""
	if issue != nil {
		if ws, err := h.Queries.GetWorkspace(ctx, wsUUID); err == nil && ws.IssuePrefix != "" {
			identifier = fmt.Sprintf("%s-%d", ws.IssuePrefix, issue.Number)
		}
		if identifier != "" {
			title = fmt.Sprintf("%s: %s", identifier, strings.TrimSpace(issue.Title))
		} else {
			title = strings.TrimSpace(issue.Title)
		}
	}
	if title == "" {
		branch := ""
		if hasReview && review.GitBranch != "" {
			branch = review.GitBranch
		} else if task.BranchName.Valid {
			branch = task.BranchName.String
		}
		if branch != "" {
			title = branch
		} else {
			title = "Code changes"
		}
	}

	var reviewLines []string
	if hasReview && review.UnavailableReason == "" {
		totalFiles := int(review.TotalFiles)
		totalAdd := int(review.TotalAdditions)
		totalDel := int(review.TotalDeletions)
		if review.CumulativeAvailable && review.CumulativeTotalFiles > 0 {
			totalFiles = int(review.CumulativeTotalFiles)
			totalAdd = int(review.CumulativeTotalAdditions)
			totalDel = int(review.CumulativeTotalDeletions)
		}
		reviewLines = append(reviewLines, fmt.Sprintf("- Changed files: %d (+%d / -%d)", totalFiles, totalAdd, totalDel))
		if review.ReviewStatus != "" && review.ReviewStatus != protocol.CodeReviewStatusPending {
			reviewLines = append(reviewLines, fmt.Sprintf("- Code Review verdict: `%s`", review.ReviewStatus))
		}
		if strings.TrimSpace(review.ReviewSummary) != "" {
			reviewLines = append(reviewLines, fmt.Sprintf("- Review summary: %s", strings.TrimSpace(review.ReviewSummary)))
		}
		if comments, err := h.Queries.ListTaskCodeReviewCommentsByTask(ctx, db.ListTaskCodeReviewCommentsByTaskParams{
			WorkspaceID: wsUUID,
			TaskID:      task.ID,
		}); err == nil && len(comments) > 0 {
			resolvedCount := 0
			openCount := 0
			for _, c := range comments {
				if c.Status == protocol.CodeReviewCommentStatusResolved {
					resolvedCount++
				} else {
					openCount++
				}
			}
			reviewLines = append(reviewLines, fmt.Sprintf("- Inline review comments: %d resolved, %d open", resolvedCount, openCount))
		}
	}

	if len(reviewLines) > 0 {
		summarySnippet = "## Code Review Summary\n" + strings.Join(reviewLines, "\n")
	}

	var bodyParts []string
	if identifier != "" {
		bodyParts = append(bodyParts, fmt.Sprintf("Closes %s", identifier))
	}
	if summarySnippet != "" {
		bodyParts = append(bodyParts, summarySnippet)
	}
	body = strings.Join(bodyParts, "\n\n")
	return title, body, summarySnippet
}

func (h *Handler) dispatchAndAwaitDaemonGitPush(
	ctx context.Context,
	wsUUID pgtype.UUID,
	task db.AgentTaskQueue,
	requestedBy pgtype.UUID,
	daemonID string,
	localPath string,
	repoPath string,
	branchName string,
) (headSHA, errCode, errMsg string) {
	const remoteName = "origin"

	var reqUUID pgtype.UUID
	reused := false

	existing, err := h.Queries.GetActiveDaemonGitPushRequest(ctx, db.GetActiveDaemonGitPushRequestParams{
		WorkspaceID: wsUUID,
		RuntimeID:   task.RuntimeID,
		LocalPath:   localPath,
		RepoPath:    repoPath,
		BranchName:  branchName,
		RemoteName:  remoteName,
	})
	if err == nil {
		reqUUID = existing.ID
		reused = true
		if existing.Status == "pending" {
			h.requestDaemonPendingWork(uuidToString(task.RuntimeID), protocol.PendingWorkKindGitPush)
		}
	} else if !errors.Is(err, pgx.ErrNoRows) {
		if ctx.Err() != nil {
			return "", "cancelled", "request cancelled while waiting for daemon git push"
		}
		return "", "push_enqueue_failed", "failed to inspect active git push requests"
	} else {
		reqUUID = pgtype.UUID{Bytes: uuid.New(), Valid: true}
		_, err = h.Queries.CreateDaemonGitPushRequest(ctx, db.CreateDaemonGitPushRequestParams{
			ID:          reqUUID,
			WorkspaceID: wsUUID,
			DaemonID:    daemonID,
			RuntimeID:   task.RuntimeID,
			TaskID:      task.ID,
			LocalPath:   localPath,
			RepoPath:    repoPath,
			BranchName:  branchName,
			RemoteName:  remoteName,
			RequestedBy: requestedBy,
		})
		if err != nil {
			return "", "push_enqueue_failed", "failed to enqueue git push request"
		}
		h.requestDaemonPendingWork(uuidToString(task.RuntimeID), protocol.PendingWorkKindGitPush)
	}

	deadline := time.NewTimer(daemonGitPushWaitTimeout)
	defer deadline.Stop()
	ticker := time.NewTicker(daemonGitPushPollInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			if !reused {
				cancelCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
				_ = h.Queries.CancelPendingDaemonGitPushRequest(cancelCtx, db.CancelPendingDaemonGitPushRequestParams{
					ID:           reqUUID,
					ErrorMessage: "request cancelled while waiting for daemon git push",
				})
				cancel()
			}
			return "", "cancelled", "request cancelled while waiting for daemon git push"
		case <-deadline.C:
			timeoutCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			_ = h.Queries.FailTimedOutDaemonGitPushRequest(timeoutCtx, db.FailTimedOutDaemonGitPushRequestParams{
				ID:           reqUUID,
				ErrorMessage: "timed out waiting for daemon to push branch",
			})
			cancel()
			return "", "push_timeout", "timed out waiting for daemon to push branch"
		case <-ticker.C:
			row, err := h.Queries.GetDaemonGitPushRequestByID(ctx, reqUUID)
			if err != nil {
				continue
			}
			switch row.Status {
			case "completed":
				return row.HeadSha, "", ""
			case "failed":
				code := row.ErrorCode
				if code == "" {
					code = "push_failed"
				}
				msg := row.ErrorMessage
				if msg == "" {
					msg = prUnavailableReasonMessage(code)
				}
				return "", code, msg
			}
		}
	}
}

// ── GitHub PR Client ────────────────────────────────────────────────────────

func githubInstallationPRToken(
	ctx context.Context,
	client *http.Client,
	installationID int64,
	repository string,
) (string, int, error) {
	appJWT, err := signGitHubAppJWT(time.Now())
	if err != nil {
		return "", 0, err
	}
	if appJWT == "" {
		return "", 0, errors.New("github App JWT credentials unavailable")
	}

	scope := map[string]any{
		"repositories": []string{repository},
		"permissions": map[string]string{
			"metadata":      "read",
			"contents":      "read",
			"pull_requests": "write",
		},
	}
	body, err := json.Marshal(scope)
	if err != nil {
		return "", 0, err
	}
	tokenEndpoint := fmt.Sprintf(
		"%s/app/installations/%d/access_tokens",
		strings.TrimRight(githubAPIBase, "/"),
		installationID,
	)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, tokenEndpoint, bytes.NewReader(body))
	if err != nil {
		return "", 0, err
	}
	setGitHubAPIHeaders(req, appJWT)
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return "", 0, fmt.Errorf("create installation PR token: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, githubAPIResponseLimit))
		return "", resp.StatusCode, fmt.Errorf("create installation PR token: github status %d", resp.StatusCode)
	}
	var tokenBody struct {
		Token string `json:"token"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, githubAPIResponseLimit)).Decode(&tokenBody); err != nil {
		return "", resp.StatusCode, err
	}
	if tokenBody.Token == "" {
		return "", resp.StatusCode, errors.New("github returned an empty installation token")
	}
	return tokenBody.Token, resp.StatusCode, nil
}

type githubPRPayload struct {
	Number       int    `json:"number"`
	Title        string `json:"title"`
	Body         string `json:"body"`
	State        string `json:"state"`
	Draft        bool   `json:"draft"`
	HTMLURL      string `json:"html_url"`
	CreatedAt    string `json:"created_at"`
	UpdatedAt    string `json:"updated_at"`
	Additions    int    `json:"additions"`
	Deletions    int    `json:"deletions"`
	ChangedFiles int    `json:"changed_files"`
	User         struct {
		Login     string `json:"login"`
		AvatarURL string `json:"avatar_url"`
	} `json:"user"`
	Head struct {
		Ref string `json:"ref"`
		SHA string `json:"sha"`
	} `json:"head"`
	Base struct {
		Ref string `json:"ref"`
	} `json:"base"`
}

func (h *Handler) hydrateGitHubPRContext(
	ctx context.Context,
	resp *protocol.TaskCodeReviewPRContextResponse,
	target resolvedPRProviderTarget,
	branchName string,
) {
	client := newSourceHTTPClient()
	token, status, err := githubInstallationPRToken(ctx, client, target.githubInstallationID, target.githubRepo)
	if err != nil {
		if status == http.StatusForbidden || status == http.StatusUnprocessableEntity {
			resp.CredentialsConfigured = false
			resp.UnavailableReason = "github_pr_permission_required"
			return
		}
		resp.UnavailableReason = "github_api_error"
		return
	}
	defer revokeGitHubInstallationToken(client, token)

	apiBase := strings.TrimRight(githubAPIBase, "/")
	repoEndpoint := apiBase + "/repos/" + url.PathEscape(target.githubOwner) + "/" + url.PathEscape(target.githubRepo)

	// 1. Default branch.
	var repoMeta struct {
		DefaultBranch string `json:"default_branch"`
	}
	if code, err := doGitHubJSON(ctx, client, token, http.MethodGet, repoEndpoint, nil, &repoMeta); err == nil && code == http.StatusOK {
		resp.DefaultBranch = repoMeta.DefaultBranch
		if resp.BaseBranch == "" {
			resp.BaseBranch = repoMeta.DefaultBranch
		}
	}

	// 2. Branch list (first 30).
	var branches []struct {
		Name string `json:"name"`
	}
	if code, err := doGitHubJSON(ctx, client, token, http.MethodGet, repoEndpoint+"/branches?per_page=30", nil, &branches); err == nil && code == http.StatusOK {
		seen := make(map[string]struct{}, len(branches))
		for _, b := range branches {
			if b.Name == "" {
				continue
			}
			if _, ok := seen[b.Name]; !ok {
				seen[b.Name] = struct{}{}
				resp.Branches = append(resp.Branches, b.Name)
			}
			if branchName != "" && b.Name == branchName {
				resp.BranchPushed = true
			}
		}
	}

	// 3. Exact branch existence check when not in first 30.
	if branchName != "" && !resp.BranchPushed {
		branchURL := repoEndpoint + "/branches/" + url.PathEscape(branchName)
		if code, err := doGitHubJSON(ctx, client, token, http.MethodGet, branchURL, nil, nil); err == nil && code == http.StatusOK {
			resp.BranchPushed = true
		}
	}

	// 4. Existing open PR for head=owner:branch.
	if branchName != "" {
		headParam := url.QueryEscape(target.githubOwner + ":" + branchName)
		var prs []githubPRPayload
		if code, err := doGitHubJSON(ctx, client, token, http.MethodGet, repoEndpoint+"/pulls?state=open&head="+headParam, nil, &prs); err == nil && code == http.StatusOK && len(prs) > 0 {
			pr := prs[0]
			resp.ExistingPR = &protocol.TaskCodeReviewExistingPR{
				Provider:   "github",
				Number:     pr.Number,
				Title:      pr.Title,
				Body:       pr.Body,
				State:      prStateFromGitHub(pr.State, pr.Draft),
				Draft:      pr.Draft,
				HTMLURL:    pr.HTMLURL,
				BaseBranch: pr.Base.Ref,
				HeadBranch: pr.Head.Ref,
			}
			resp.BranchPushed = true
		}
	}
}

func (h *Handler) executeGitHubCreateOrUpdatePR(
	w http.ResponseWriter,
	r *http.Request,
	wsUUID pgtype.UUID,
	wsID string,
	member db.Member,
	issue *db.Issue,
	target resolvedPRProviderTarget,
	branchName, baseBranch, title, bodyText string,
	draft, updateExisting, pushed bool,
	pushedHeadSHA string,
) {
	ctx := r.Context()
	client := newSourceHTTPClient()
	token, status, err := githubInstallationPRToken(ctx, client, target.githubInstallationID, target.githubRepo)
	if err != nil {
		if status == http.StatusForbidden || status == http.StatusUnprocessableEntity {
			writeJSON(w, http.StatusForbidden, map[string]any{
				"code":  "github_pr_permission_required",
				"error": prUnavailableReasonMessage("github_pr_permission_required"),
			})
			return
		}
		writeJSON(w, http.StatusBadGateway, map[string]any{
			"code":  "github_api_error",
			"error": "failed to authenticate with GitHub App installation",
		})
		return
	}
	defer revokeGitHubInstallationToken(client, token)

	apiBase := strings.TrimRight(githubAPIBase, "/")
	repoEndpoint := apiBase + "/repos/" + url.PathEscape(target.githubOwner) + "/" + url.PathEscape(target.githubRepo)

	// Check if an open PR already exists for this branch.
	var existing *githubPRPayload
	headParam := url.QueryEscape(target.githubOwner + ":" + branchName)
	var openPRs []githubPRPayload
	if code, err := doGitHubJSON(ctx, client, token, http.MethodGet, repoEndpoint+"/pulls?state=open&head="+headParam, nil, &openPRs); err == nil && code == http.StatusOK && len(openPRs) > 0 {
		existing = &openPRs[0]
	}

	var resultPR githubPRPayload
	action := "created"
	if existing != nil {
		if !updateExisting {
			writeJSON(w, http.StatusConflict, map[string]any{
				"code":  "pr_already_exists",
				"error": fmt.Sprintf("an open pull request (#%d) already exists for branch %s", existing.Number, branchName),
			})
			return
		}
		action = "updated"
		patchBody := map[string]any{
			"title": title,
			"body":  bodyText,
			"base":  baseBranch,
		}
		code, err := doGitHubJSON(ctx, client, token, http.MethodPatch, fmt.Sprintf("%s/pulls/%d", repoEndpoint, existing.Number), patchBody, &resultPR)
		if err != nil || code < 200 || code >= 300 {
			writeGitHubPRError(w, code, err)
			return
		}
	} else {
		createBody := map[string]any{
			"title": title,
			"body":  bodyText,
			"head":  branchName,
			"base":  baseBranch,
			"draft": draft,
		}
		code, err := doGitHubJSON(ctx, client, token, http.MethodPost, repoEndpoint+"/pulls", createBody, &resultPR)
		if err != nil || code < 200 || code >= 300 {
			writeGitHubPRError(w, code, err)
			return
		}
	}

	headSHA := strings.TrimSpace(resultPR.Head.SHA)
	if headSHA == "" {
		headSHA = pushedHeadSHA
	}
	now := time.Now().UTC()
	createdAt := parseISOOrNow(resultPR.CreatedAt, now)
	updatedAt := parseISOOrNow(resultPR.UpdatedAt, now)
	prState := prStateFromGitHub(resultPR.State, resultPR.Draft)

	// Persist immediately into github_pull_request + issue_pull_request and broadcast.
	savedPRRow, upsertErr := h.Queries.UpsertGitHubPullRequest(ctx, db.UpsertGitHubPullRequestParams{
		WorkspaceID:         wsUUID,
		InstallationID:      target.githubInstallationID,
		RepoOwner:           target.githubOwner,
		RepoName:            target.githubRepo,
		PrNumber:            int32(resultPR.Number),
		Title:               resultPR.Title,
		State:               prState,
		HtmlUrl:             resultPR.HTMLURL,
		Branch:              pgtype.Text{String: branchName, Valid: true},
		AuthorLogin:         pgtype.Text{String: resultPR.User.Login, Valid: resultPR.User.Login != ""},
		AuthorAvatarUrl:     pgtype.Text{String: resultPR.User.AvatarURL, Valid: resultPR.User.AvatarURL != ""},
		PrCreatedAt:         pgtype.Timestamptz{Time: createdAt, Valid: true},
		PrUpdatedAt:         pgtype.Timestamptz{Time: updatedAt, Valid: true},
		HeadSha:             headSHA,
		Additions:           int32(resultPR.Additions),
		Deletions:           int32(resultPR.Deletions),
		ChangedFiles:        int32(resultPR.ChangedFiles),
		ClearMergeableState: pgtype.Bool{Bool: true, Valid: true},
	})
	var savedPR db.GithubPullRequest
	if upsertErr == nil {
		savedPR = db.GithubPullRequest(savedPRRow)
	} else {
		if existingRow, getErr := h.Queries.GetGitHubPullRequest(ctx, db.GetGitHubPullRequestParams{
			WorkspaceID: wsUUID,
			RepoOwner:   target.githubOwner,
			RepoName:    target.githubRepo,
			PrNumber:    int32(resultPR.Number),
		}); getErr == nil {
			savedPR = existingRow
			upsertErr = nil
		}
	}
	if upsertErr == nil {
		linkedIDs := []string{}
		if issue != nil {
			if linkErr := h.Queries.LinkIssueToPullRequest(ctx, db.LinkIssueToPullRequestParams{
				IssueID:             issue.ID,
				PullRequestID:       savedPR.ID,
				LinkedByType:        pgtype.Text{String: "member", Valid: true},
				LinkedByID:          member.UserID,
				CloseIntent:         true,
				ReferenceOnly:       false,
				PreserveCloseIntent: false,
			}); linkErr != nil {
				slog.Warn("code review PR link failed", "error", linkErr)
			} else {
				linkedIDs = append(linkedIDs, uuidToString(issue.ID))
			}
		}
		h.publish(protocol.EventPullRequestUpdated, wsID, "member", uuidToString(member.UserID), map[string]any{
			"pull_request":     githubPullRequestToResponse(savedPR, h.PRRefresh.Enabled()),
			"linked_issue_ids": linkedIDs,
		})
	} else {
		slog.Warn("code review GitHub PR mirror upsert failed", "error", upsertErr)
	}

	writeJSON(w, http.StatusOK, protocol.CreateOrUpdateTaskCodeReviewPRResponse{
		Action:  action,
		Pushed:  pushed,
		HeadSHA: headSHA,
		PullRequest: protocol.TaskCodeReviewExistingPR{
			Provider:   "github",
			Number:     resultPR.Number,
			Title:      resultPR.Title,
			Body:       resultPR.Body,
			State:      prState,
			Draft:      resultPR.Draft,
			HTMLURL:    resultPR.HTMLURL,
			BaseBranch: resultPR.Base.Ref,
			HeadBranch: resultPR.Head.Ref,
		},
	})
}

func doGitHubJSON(
	ctx context.Context,
	client *http.Client,
	token, method, endpoint string,
	payload any,
	out any,
) (int, error) {
	var bodyReader io.Reader
	if payload != nil {
		raw, err := json.Marshal(payload)
		if err != nil {
			return 0, err
		}
		bodyReader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, bodyReader)
	if err != nil {
		return 0, err
	}
	setGitHubAPIHeaders(req, token)
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, githubAPIResponseLimit))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return resp.StatusCode, fmt.Errorf("github api %d: %s", resp.StatusCode, extractRemoteErrorMessage(data))
	}
	if out != nil && len(data) > 0 {
		if err := json.Unmarshal(data, out); err != nil {
			return resp.StatusCode, err
		}
	}
	return resp.StatusCode, nil
}

func writeGitHubPRError(w http.ResponseWriter, statusCode int, err error) {
	msg := "failed to create or update GitHub pull request"
	if err != nil {
		msg = err.Error()
	}
	switch statusCode {
	case http.StatusForbidden:
		writeJSON(w, http.StatusForbidden, map[string]any{
			"code":  "github_pr_permission_required",
			"error": prUnavailableReasonMessage("github_pr_permission_required"),
		})
	case http.StatusUnprocessableEntity:
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
			"code":  "github_pr_validation_failed",
			"error": msg,
		})
	default:
		writeJSON(w, http.StatusBadGateway, map[string]any{
			"code":  "github_api_error",
			"error": msg,
		})
	}
}

// ── GitLab MR Client ────────────────────────────────────────────────────────

type gitlabMRPayload struct {
	IID          int    `json:"iid"`
	Title        string `json:"title"`
	Description  string `json:"description"`
	State        string `json:"state"`
	Draft        bool   `json:"draft"`
	WorkInProg   bool   `json:"work_in_progress"`
	WebURL       string `json:"web_url"`
	SourceBranch string `json:"source_branch"`
	TargetBranch string `json:"target_branch"`
	SHA          string `json:"sha"`
	CreatedAt    string `json:"created_at"`
	UpdatedAt    string `json:"updated_at"`
	Author       struct {
		Username  string `json:"username"`
		AvatarURL string `json:"avatar_url"`
	} `json:"author"`
}

func (h *Handler) hydrateGitLabPRContext(
	ctx context.Context,
	resp *protocol.TaskCodeReviewPRContextResponse,
	target resolvedPRProviderTarget,
	branchName string,
) {
	client := newSourceHTTPClient()
	projectEndpoint := target.gitlabAPIBase + "/projects/" + url.PathEscape(target.gitlabProjectPath)

	// 1. Default branch.
	var proj struct {
		DefaultBranch string `json:"default_branch"`
	}
	if code, err := doGitLabJSON(ctx, client, target.gitlabToken, http.MethodGet, projectEndpoint, nil, &proj); err == nil && code == http.StatusOK {
		resp.DefaultBranch = proj.DefaultBranch
		if resp.BaseBranch == "" {
			resp.BaseBranch = proj.DefaultBranch
		}
	} else if code == http.StatusUnauthorized || code == http.StatusForbidden {
		resp.CredentialsConfigured = false
		resp.UnavailableReason = "gitlab_mr_permission_required"
		return
	}

	// 2. Branch list.
	var branches []struct {
		Name string `json:"name"`
	}
	if code, err := doGitLabJSON(ctx, client, target.gitlabToken, http.MethodGet, projectEndpoint+"/repository/branches?per_page=30", nil, &branches); err == nil && code == http.StatusOK {
		for _, b := range branches {
			if b.Name == "" {
				continue
			}
			resp.Branches = append(resp.Branches, b.Name)
			if branchName != "" && b.Name == branchName {
				resp.BranchPushed = true
			}
		}
	}

	// 3. Exact branch existence check.
	if branchName != "" && !resp.BranchPushed {
		branchURL := projectEndpoint + "/repository/branches/" + url.PathEscape(branchName)
		if code, err := doGitLabJSON(ctx, client, target.gitlabToken, http.MethodGet, branchURL, nil, nil); err == nil && code == http.StatusOK {
			resp.BranchPushed = true
		}
	}

	// 4. Existing open MR for source_branch.
	if branchName != "" {
		mrURL := projectEndpoint + "/merge_requests?state=opened&source_branch=" + url.QueryEscape(branchName)
		var mrs []gitlabMRPayload
		if code, err := doGitLabJSON(ctx, client, target.gitlabToken, http.MethodGet, mrURL, nil, &mrs); err == nil && code == http.StatusOK && len(mrs) > 0 {
			mr := mrs[0]
			isDraft := mr.Draft || mr.WorkInProg || strings.HasPrefix(strings.ToLower(strings.TrimSpace(mr.Title)), "draft:")
			resp.ExistingPR = &protocol.TaskCodeReviewExistingPR{
				Provider:   "gitlab",
				Number:     mr.IID,
				Title:      mr.Title,
				Body:       mr.Description,
				State:      prStateFromGitLab(mr.State, isDraft),
				Draft:      isDraft,
				HTMLURL:    mr.WebURL,
				BaseBranch: mr.TargetBranch,
				HeadBranch: mr.SourceBranch,
			}
			resp.BranchPushed = true
		}
	}
}

func (h *Handler) executeGitLabCreateOrUpdateMR(
	w http.ResponseWriter,
	r *http.Request,
	wsUUID pgtype.UUID,
	wsID string,
	member db.Member,
	issue *db.Issue,
	target resolvedPRProviderTarget,
	branchName, baseBranch, title, bodyText string,
	draft, updateExisting, pushed bool,
	pushedHeadSHA string,
) {
	ctx := r.Context()
	client := newSourceHTTPClient()
	projectEndpoint := target.gitlabAPIBase + "/projects/" + url.PathEscape(target.gitlabProjectPath)

	mrTitle := title
	if draft && !strings.HasPrefix(strings.ToLower(mrTitle), "draft:") {
		mrTitle = "Draft: " + mrTitle
	} else if !draft {
		mrTitle = strings.TrimSpace(strings.TrimPrefix(strings.TrimPrefix(mrTitle, "Draft:"), "draft:"))
	}

	var existing *gitlabMRPayload
	mrListURL := projectEndpoint + "/merge_requests?state=opened&source_branch=" + url.QueryEscape(branchName)
	var openMRs []gitlabMRPayload
	if code, err := doGitLabJSON(ctx, client, target.gitlabToken, http.MethodGet, mrListURL, nil, &openMRs); err == nil && code == http.StatusOK && len(openMRs) > 0 {
		existing = &openMRs[0]
	}

	var resultMR gitlabMRPayload
	action := "created"
	if existing != nil {
		if !updateExisting {
			writeJSON(w, http.StatusConflict, map[string]any{
				"code":  "pr_already_exists",
				"error": fmt.Sprintf("an open merge request (!%d) already exists for branch %s", existing.IID, branchName),
			})
			return
		}
		action = "updated"
		updateBody := map[string]any{
			"title":         mrTitle,
			"description":   bodyText,
			"target_branch": baseBranch,
		}
		code, err := doGitLabJSON(ctx, client, target.gitlabToken, http.MethodPut, fmt.Sprintf("%s/merge_requests/%d", projectEndpoint, existing.IID), updateBody, &resultMR)
		if err != nil || code < 200 || code >= 300 {
			writeGitLabMRError(w, code, err)
			return
		}
	} else {
		createBody := map[string]any{
			"source_branch": branchName,
			"target_branch": baseBranch,
			"title":         mrTitle,
			"description":   bodyText,
		}
		code, err := doGitLabJSON(ctx, client, target.gitlabToken, http.MethodPost, projectEndpoint+"/merge_requests", createBody, &resultMR)
		if err != nil || code < 200 || code >= 300 {
			writeGitLabMRError(w, code, err)
			return
		}
	}

	headSHA := strings.TrimSpace(resultMR.SHA)
	if headSHA == "" {
		headSHA = pushedHeadSHA
	}
	isDraft := resultMR.Draft || resultMR.WorkInProg || strings.HasPrefix(strings.ToLower(strings.TrimSpace(resultMR.Title)), "draft:")
	mrState := prStateFromGitLab(resultMR.State, isDraft)
	now := time.Now().UTC()
	createdAt := parseISOOrNow(resultMR.CreatedAt, now)
	updatedAt := parseISOOrNow(resultMR.UpdatedAt, now)

	repoOwner, repoName := splitVCSOwnerRepo(target.gitlabProjectPath)
	if target.gitlabConn != nil {
		savedMR, upsertErr := h.Queries.UpsertVCSPullRequest(ctx, db.UpsertVCSPullRequestParams{
			WorkspaceID:     wsUUID,
			ConnectionID:    target.gitlabConn.ID,
			Provider:        string(vcs.KindGitLab),
			RepoOwner:       repoOwner,
			RepoName:        repoName,
			PrNumber:        int32(resultMR.IID),
			Title:           resultMR.Title,
			State:           mrState,
			HtmlUrl:         resultMR.WebURL,
			Branch:          pgtype.Text{String: branchName, Valid: true},
			AuthorLogin:     pgtype.Text{String: resultMR.Author.Username, Valid: resultMR.Author.Username != ""},
			AuthorAvatarUrl: pgtype.Text{String: resultMR.Author.AvatarURL, Valid: resultMR.Author.AvatarURL != ""},
			PrCreatedAt:     pgtype.Timestamptz{Time: createdAt, Valid: true},
			PrUpdatedAt:     pgtype.Timestamptz{Time: updatedAt, Valid: true},
			HeadSha:         headSHA,
		})
		if upsertErr == nil {
			linkedIDs := []string{}
			if issue != nil {
				if linkErr := h.Queries.LinkIssueToVCSPullRequest(ctx, db.LinkIssueToVCSPullRequestParams{
					IssueID:             issue.ID,
					PullRequestID:       savedMR.ID,
					LinkedByType:        pgtype.Text{String: "member", Valid: true},
					LinkedByID:          member.UserID,
					CloseIntent:         true,
					ReferenceOnly:       false,
					PreserveCloseIntent: false,
				}); linkErr != nil {
					slog.Warn("code review GitLab MR link failed", "error", linkErr)
				} else {
					linkedIDs = append(linkedIDs, uuidToString(issue.ID))
				}
			}
			h.publish(protocol.EventPullRequestUpdated, wsID, "member", uuidToString(member.UserID), map[string]any{
				"pull_request":     vcsPullRequestToResponse(savedMR),
				"linked_issue_ids": linkedIDs,
			})
		} else {
			slog.Warn("code review GitLab MR mirror upsert failed", "error", upsertErr)
		}
	}

	writeJSON(w, http.StatusOK, protocol.CreateOrUpdateTaskCodeReviewPRResponse{
		Action:  action,
		Pushed:  pushed,
		HeadSHA: headSHA,
		PullRequest: protocol.TaskCodeReviewExistingPR{
			Provider:   "gitlab",
			Number:     resultMR.IID,
			Title:      resultMR.Title,
			Body:       resultMR.Description,
			State:      mrState,
			Draft:      isDraft,
			HTMLURL:    resultMR.WebURL,
			BaseBranch: resultMR.TargetBranch,
			HeadBranch: resultMR.SourceBranch,
		},
	})
}

func doGitLabJSON(
	ctx context.Context,
	client *http.Client,
	token, method, endpoint string,
	payload any,
	out any,
) (int, error) {
	var bodyReader io.Reader
	if payload != nil {
		raw, err := json.Marshal(payload)
		if err != nil {
			return 0, err
		}
		bodyReader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, bodyReader)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Multica")
	if token != "" {
		req.Header.Set("PRIVATE-TOKEN", token)
	}
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, gitlabAPIResponseLimit))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return resp.StatusCode, fmt.Errorf("gitlab api %d: %s", resp.StatusCode, extractRemoteErrorMessage(data))
	}
	if out != nil && len(data) > 0 {
		if err := json.Unmarshal(data, out); err != nil {
			return resp.StatusCode, err
		}
	}
	return resp.StatusCode, nil
}

func writeGitLabMRError(w http.ResponseWriter, statusCode int, err error) {
	msg := "failed to create or update GitLab merge request"
	if err != nil {
		msg = err.Error()
	}
	switch statusCode {
	case http.StatusUnauthorized, http.StatusForbidden:
		writeJSON(w, http.StatusForbidden, map[string]any{
			"code":  "gitlab_mr_permission_required",
			"error": prUnavailableReasonMessage("gitlab_mr_permission_required"),
		})
	case http.StatusConflict, http.StatusBadRequest, http.StatusUnprocessableEntity:
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
			"code":  "gitlab_mr_validation_failed",
			"error": msg,
		})
	default:
		writeJSON(w, http.StatusBadGateway, map[string]any{
			"code":  "gitlab_api_error",
			"error": msg,
		})
	}
}

func isDisallowedPRSourceBranch(branch, targetOrDefault string) bool {
	b := strings.TrimSpace(branch)
	if b == "" || strings.HasPrefix(b, "detached@") {
		return true
	}
	lower := strings.ToLower(b)
	if lower == "main" || lower == "master" {
		return true
	}
	if targetOrDefault != "" && strings.EqualFold(b, strings.TrimSpace(targetOrDefault)) {
		return true
	}
	return false
}

func prStateFromGitHub(state string, draft bool) string {
	if draft && strings.EqualFold(state, "open") {
		return "draft"
	}
	if strings.EqualFold(state, "open") {
		return "open"
	}
	return strings.ToLower(strings.TrimSpace(state))
}

func prStateFromGitLab(state string, draft bool) string {
	switch strings.ToLower(strings.TrimSpace(state)) {
	case "opened", "open":
		if draft {
			return "draft"
		}
		return "open"
	case "merged":
		return "merged"
	default:
		return "closed"
	}
}

func parseISOOrNow(raw string, fallback time.Time) time.Time {
	if trimmed := strings.TrimSpace(raw); trimmed != "" {
		if t, err := time.Parse(time.RFC3339Nano, trimmed); err == nil {
			return t.UTC()
		}
		if t, err := time.Parse(time.RFC3339, trimmed); err == nil {
			return t.UTC()
		}
	}
	return fallback
}

func splitVCSOwnerRepo(projectPath string) (string, string) {
	trimmed := strings.Trim(strings.TrimSpace(projectPath), "/")
	idx := strings.LastIndex(trimmed, "/")
	if idx <= 0 || idx >= len(trimmed)-1 {
		return trimmed, trimmed
	}
	return trimmed[:idx], trimmed[idx+1:]
}

func extractRemoteErrorMessage(body []byte) string {
	var obj map[string]any
	if err := json.Unmarshal(body, &obj); err == nil {
		if msg, ok := obj["message"].(string); ok && strings.TrimSpace(msg) != "" {
			return strings.TrimSpace(msg)
		}
		if arr, ok := obj["message"].([]any); ok && len(arr) > 0 {
			parts := make([]string, 0, len(arr))
			for _, item := range arr {
				if s, ok := item.(string); ok && s != "" {
					parts = append(parts, s)
				}
			}
			if len(parts) > 0 {
				return strings.Join(parts, "; ")
			}
		}
		if errStr, ok := obj["error"].(string); ok && strings.TrimSpace(errStr) != "" {
			return strings.TrimSpace(errStr)
		}
	}
	trimmed := strings.TrimSpace(string(body))
	if len(trimmed) > 200 {
		return trimmed[:200]
	}
	return trimmed
}

func prUnavailableReasonMessage(code string) string {
	switch code {
	case "remote_url_missing":
		return "repository remote URL is unavailable for this execution"
	case "github_app_not_configured":
		return "GitHub App is not configured on this server"
	case "github_installation_missing":
		return "workspace does not have a GitHub App installation for this repository owner"
	case "github_pr_permission_required":
		return "GitHub App installation lacks Pull Requests write permission"
	case "gitlab_connection_missing", "gitlab_credentials_unavailable":
		return "workspace does not have a configured GitLab connection with an access token for this host"
	case "gitlab_mr_permission_required":
		return "GitLab access token lacks API write scope to create or update merge requests"
	case "unsupported_remote_provider":
		return "only GitHub and configured GitLab repositories are supported"
	case "daemon_offline":
		return "owning daemon is offline; push the branch manually or bring the daemon online"
	case "in_place_no_branch_commit":
		return "direct-edit executions do not commit to a feature branch automatically"
	case "default_branch_cannot_open_pr":
		return "cannot open a pull request from the default or target branch"
	case "branch_missing":
		return "no Git branch is associated with this task"
	default:
		return "unable to create or update pull request"
	}
}
