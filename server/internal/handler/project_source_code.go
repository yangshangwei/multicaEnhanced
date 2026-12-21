package handler

import (
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const (
	sourceFileLimit   = 1 << 20
	sourceSearchLimit = 100
	sourcePatchLimit  = 256 << 10
)

// Only the owner and repository from a bound clone URL reach the API. The
// origin is fixed, including for SSH-style resources and renamed repositories.
var githubCloneURL = regexp.MustCompile(`(?i)^(?:(?:https?|git|ssh)://(?:git@)?github\.com/|(?:git@)?github\.com:)([a-z0-9_-]+)/([a-z0-9_.-]+)/?$`)

func validSourcePath(value string) bool {
	return value != "." && fs.ValidPath(value) && !strings.ContainsAny(value, "\\\x00") && !isAbsoluteLocalPath(value)
}

func validSourceRef(value string) bool {
	return value == "" || (len(value) <= 1024 && validSourcePath(value) &&
		!strings.HasPrefix(value, "-") && !strings.ContainsAny(value, " ~^:?*[\t\n\r") &&
		!strings.Contains(value, "..") && !strings.Contains(value, "@{"))
}

type remoteSourceProvider interface {
	inspect(ctx context.Context) (any, error)
	tree(ctx context.Context) (any, error)
	file(ctx context.Context) (any, error)
	search(ctx context.Context, query string) (any, error)
	branches(ctx context.Context) (any, error)
	commits(ctx context.Context, limit int) (any, error)
	diff(ctx context.Context, base string) (any, error)
}

type githubSource struct {
	client     *http.Client
	endpoint   string
	token      string
	resourceID string
	repo       string
	ref        string
	path       string
}

func newSourceHTTPClient() *http.Client {
	return &http.Client{
		Timeout: 15 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

// Share authorization and token lifetime across all read operations, including
// early returns and cancellation while the Git host is serving the requested object.
func (h *Handler) serveProjectSource(w http.ResponseWriter, r *http.Request, read func(context.Context, remoteSourceProvider) (any, error)) {
	w.Header().Set("Cache-Control", "private, no-store")
	project, ok := h.loadProjectForResource(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	if _, ok := h.workspaceMember(w, r, uuidToString(project.WorkspaceID)); !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "resourceId"), "resource id")
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	resource, err := h.Queries.GetProjectResourceInWorkspace(ctx, db.GetProjectResourceInWorkspaceParams{ID: id, WorkspaceID: project.WorkspaceID})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusInternalServerError, "failed to load project resource")
		return
	}
	if err != nil || resource.ProjectID != project.ID {
		writeErrorCode(w, http.StatusNotFound, "not_found", "project resource not found")
		return
	}
	var ref githubRepoRef
	if resource.ResourceType != "github_repo" || json.Unmarshal(resource.ResourceRef, &ref) != nil {
		writeErrorCode(w, http.StatusUnprocessableEntity, "unsupported_remote_provider", "expected a remote Git repository")
		return
	}
	query := r.URL.Query()
	sourceRef := cmp.Or(query.Get("ref"), ref.Ref)
	sourcePath := query.Get("path")
	if (sourcePath != "" && !validSourcePath(sourcePath)) || !validSourceRef(sourceRef) || !validSourceRef(query.Get("base")) {
		writeErrorCode(w, http.StatusBadRequest, "invalid_request", "invalid repository path or reference")
		return
	}

	provider, cleanup, err := h.resolveRemoteSourceProvider(ctx, project.WorkspaceID, uuidToString(resource.ID), ref.URL, sourceRef, sourcePath)
	if err != nil {
		writeProjectAPIError(w, err)
		return
	}
	if cleanup != nil {
		defer cleanup()
	}

	result, err := read(ctx, provider)
	if err != nil {
		writeProjectAPIError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (h *Handler) resolveRemoteSourceProvider(
	ctx context.Context,
	workspaceID pgtype.UUID,
	resourceID, rawURL, sourceRef, sourcePath string,
) (remoteSourceProvider, func(), error) {
	if parts := githubCloneURL.FindStringSubmatch(rawURL); parts != nil && validSourcePath(strings.TrimSuffix(parts[2], ".git")) {
		owner, repo := parts[1], strings.TrimSuffix(parts[2], ".git")
		source := &githubSource{
			client:     newSourceHTTPClient(),
			endpoint:   strings.TrimRight(githubAPIBase, "/") + "/repos/" + owner + "/" + repo,
			resourceID: resourceID,
			repo:       repo,
			ref:        sourceRef,
			path:       sourcePath,
		}
		var cleanup func()
		if isGitHubRepositoryBrowseConfigured() {
			installations, err := h.Queries.ListGitHubInstallationsByWorkspace(ctx, workspaceID)
			if err != nil {
				return nil, nil, projectErr(http.StatusInternalServerError, "internal_error", "failed to load GitHub installations")
			}
			for _, installation := range installations {
				if !strings.EqualFold(installation.AccountLogin, owner) {
					continue
				}
				token, err := githubInstallationReadToken(ctx, source.client, installation.InstallationID, repo)
				if err == nil {
					source.token = token
					cleanup = func() { revokeGitHubInstallationToken(source.client, token) }
					break
				}
				// A repository outside the installation may still be public.
			}
		}
		return source, cleanup, nil
	}

	if source, ok, err := h.resolveGitLabSourceProvider(ctx, workspaceID, resourceID, rawURL, sourceRef, sourcePath); err != nil {
		return nil, nil, err
	} else if ok {
		return source, nil, nil
	}

	return nil, nil, projectErr(http.StatusUnprocessableEntity, "unsupported_remote_provider", "only GitHub and configured GitLab repositories are supported")
}

var errSourceUpstream = projectErr(http.StatusBadGateway, "remote_error", "could not read repository from GitHub")

func (s *githubSource) get(ctx context.Context, endpoint string, out any) error {
	_, err := s.getPage(ctx, endpoint, out)
	return err
}

// Read only the pagination signal. The caller builds each subsequent request
// from the original bound repository, never a URL supplied by a Link header.
func (s *githubSource) getPage(ctx context.Context, endpoint string, out any) (bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.endpoint+endpoint, nil)
	if err != nil {
		return false, errSourceUpstream
	}
	setGitHubAPIHeaders(req, s.token)
	if strings.HasPrefix(endpoint, "/contents") {
		// Object media returns the size but omits the payload for files over 1 MB.
		req.Header.Set("Accept", "application/vnd.github.object+json")
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return false, errSourceUpstream
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusForbidden, http.StatusTooManyRequests, http.StatusUnauthorized, http.StatusNotFound:
		if resp.StatusCode == http.StatusTooManyRequests || (resp.StatusCode == http.StatusForbidden &&
			(resp.Header.Get("X-RateLimit-Remaining") == "0" || resp.Header.Get("Retry-After") != "")) {
			return false, projectErr(http.StatusTooManyRequests, "rate_limited", "GitHub rate limit exceeded")
		}
		if resp.StatusCode == http.StatusNotFound && (endpoint != "" || s.token != "") {
			return false, projectErr(http.StatusNotFound, "not_found", "GitHub resource not found")
		}
		return false, projectErr(http.StatusForbidden, "remote_auth_required", "repository unavailable, check GitHub App access")
	case http.StatusUnprocessableEntity, http.StatusConflict:
		return false, projectErr(http.StatusUnprocessableEntity, "invalid_ref", "repository is empty or reference is unavailable")
	default:
		return false, errSourceUpstream
	}
	limit := int64(githubAPIResponseLimit)
	if strings.HasPrefix(endpoint, "/git/trees/") {
		// Recursive trees can contain 100,000 entries with metadata and URLs.
		limit = 32 << 20
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || int64(len(body)) > limit || json.Unmarshal(body, out) != nil {
		return false, errSourceUpstream
	}
	return strings.Contains(resp.Header.Get("Link"), `rel="next"`), nil
}

func (h *Handler) InspectProjectResourceCode(w http.ResponseWriter, r *http.Request) {
	h.serveProjectSource(w, r, func(ctx context.Context, p remoteSourceProvider) (any, error) {
		return p.inspect(ctx)
	})
}

func (s *githubSource) inspect(ctx context.Context) (any, error) {
	var info githubRepoInfo
	if err := s.get(ctx, "", &info); err != nil {
		return nil, err
	}
	if info.DefaultBranch == "" {
		return nil, errSourceUpstream
	}
	return map[string]any{
		"resource_id": s.resourceID, "kind": "github_repo", "availability": "accessible",
		"is_git_repo": true, "is_parent_directory": false, "sub_repos": []string{},
		"root_name": s.repo, "default_branch": info.DefaultBranch, "current_branch": cmp.Or(s.ref, info.DefaultBranch),
	}, nil
}

type sourceTreeEntry struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Kind string `json:"kind"`
	Size int64  `json:"size"`
}

type githubSourceContent struct {
	Type     string `json:"type"`
	Content  string `json:"content"`
	Encoding string `json:"encoding"`
	Size     int64  `json:"size"`
	Entries  []struct {
		Name string `json:"name"`
		Path string `json:"path"`
		Type string `json:"type"`
		Size int64  `json:"size"`
	} `json:"entries"`
}

func (s *githubSource) contents(ctx context.Context, kind string) (githubSourceContent, error) {
	var content githubSourceContent
	endpoint := buildRawGitHubURL("/contents", s.path)
	if s.ref != "" {
		endpoint += "?ref=" + url.QueryEscape(s.ref)
	}
	if err := s.get(ctx, endpoint, &content); err != nil {
		return content, err
	}
	if content.Type != kind {
		return content, projectErr(http.StatusUnprocessableEntity, "invalid_path", "repository entry has an unexpected type")
	}
	return content, nil
}

func (h *Handler) ListProjectResourceCodeTree(w http.ResponseWriter, r *http.Request) {
	h.serveProjectSource(w, r, func(ctx context.Context, p remoteSourceProvider) (any, error) {
		return p.tree(ctx)
	})
}

func (s *githubSource) tree(ctx context.Context) (any, error) {
	content, err := s.contents(ctx, "dir")
	if err != nil {
		return nil, err
	}
	if content.Entries == nil {
		return nil, errSourceUpstream
	}
	entries := make([]sourceTreeEntry, 0, len(content.Entries))
	for _, item := range content.Entries {
		if (item.Type != "dir" && item.Type != "file") || !validSourcePath(item.Path) {
			continue
		}
		entries = append(entries, sourceTreeEntry{Name: item.Name, Path: item.Path, Kind: item.Type, Size: item.Size})
	}
	// The contents endpoint stops at 1,000 entries and has no pagination.
	return map[string]any{"path": s.path, "entries": entries, "truncated": len(content.Entries) >= 1000}, nil
}

func (h *Handler) GetProjectResourceCodeFile(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Get("path") == "" {
		writeErrorCode(w, http.StatusBadRequest, "invalid_request", "path is required")
		return
	}
	h.serveProjectSource(w, r, func(ctx context.Context, p remoteSourceProvider) (any, error) {
		return p.file(ctx)
	})
}

func (s *githubSource) file(ctx context.Context) (any, error) {
	content, err := s.contents(ctx, "file")
	if err != nil {
		return nil, err
	}
	truncated := content.Size > sourceFileLimit
	var data []byte
	if !truncated {
		if content.Encoding != "base64" {
			return nil, errSourceUpstream
		}
		data, err = base64.StdEncoding.DecodeString(content.Content)
		if err != nil || int64(len(data)) != content.Size {
			return nil, errSourceUpstream
		}
	}
	binary := bytes.IndexByte(data, 0) >= 0 || !utf8.Valid(data)
	if binary {
		data = nil
	}
	lines := bytes.Count(data, []byte("\n"))
	if len(data) > 0 && data[len(data)-1] != '\n' {
		lines++
	}
	return map[string]any{
		"path": s.path, "ref": s.ref, "content": string(data), "encoding": "utf-8",
		"size": content.Size, "line_count": lines, "is_binary": binary, "truncated": truncated,
	}, nil
}

func (h *Handler) SearchProjectResourceCode(w http.ResponseWriter, r *http.Request) {
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if query == "" || len(query) > 256 {
		writeErrorCode(w, http.StatusBadRequest, "invalid_request", "invalid filename search")
		return
	}
	h.serveProjectSource(w, r, func(ctx context.Context, p remoteSourceProvider) (any, error) {
		return p.search(ctx, query)
	})
}

func (s *githubSource) search(ctx context.Context, query string) (any, error) {
	var tree githubTreeResponse
	endpoint := "/git/trees/" + url.PathEscape(cmp.Or(s.ref, "HEAD")) + "?recursive=1"
	if err := s.get(ctx, endpoint, &tree); err != nil {
		return nil, err
	}
	if tree.Tree == nil {
		return nil, errSourceUpstream
	}
	needle := strings.ToLower(query)
	matches := make([]sourceTreeEntry, 0)
	for _, item := range tree.Tree {
		name := path.Base(item.Path)
		if item.Type != "blob" || !strings.Contains(strings.ToLower(name), needle) || !validSourcePath(item.Path) {
			continue
		}
		if len(matches) == sourceSearchLimit {
			tree.Truncated = true
			break
		}
		matches = append(matches, sourceTreeEntry{Name: name, Path: item.Path, Kind: "file", Size: item.Size})
	}
	return map[string]any{"query": query, "matches": matches, "truncated": tree.Truncated}, nil
}

func (h *Handler) ListProjectResourceCodeBranches(w http.ResponseWriter, r *http.Request) {
	h.serveProjectSource(w, r, func(ctx context.Context, p remoteSourceProvider) (any, error) {
		return p.branches(ctx)
	})
}

func (s *githubSource) branches(ctx context.Context) (any, error) {
	var info githubRepoInfo
	if err := s.get(ctx, "", &info); err != nil {
		return nil, err
	}
	var items []struct {
		Name   string `json:"name"`
		Commit struct {
			SHA string `json:"sha"`
		} `json:"commit"`
	}
	branches := make([]map[string]any, 0)
	for page := 1; page <= 10; page++ {
		more, err := s.getPage(ctx, "/branches?per_page=100&page="+strconv.Itoa(page), &items)
		if err != nil {
			return nil, err
		}
		for _, item := range items {
			branches = append(branches, map[string]any{
				"name": item.Name, "sha": item.Commit.SHA,
				"is_current": item.Name == cmp.Or(s.ref, info.DefaultBranch), "is_default": item.Name == info.DefaultBranch,
			})
		}
		if !more {
			break
		}
	}
	return map[string]any{"branches": branches}, nil
}

func (h *Handler) ListProjectResourceCodeCommits(w http.ResponseWriter, r *http.Request) {
	limit, ok := parseGitHubPageParam(w, r, "limit", 30, 1, 100)
	if !ok {
		return
	}
	h.serveProjectSource(w, r, func(ctx context.Context, p remoteSourceProvider) (any, error) {
		return p.commits(ctx, limit)
	})
}

func (s *githubSource) commits(ctx context.Context, limit int) (any, error) {
	var items []struct {
		SHA    string `json:"sha"`
		Commit struct {
			Message string `json:"message"`
			Author  struct {
				Name string `json:"name"`
				Date string `json:"date"`
			} `json:"author"`
		} `json:"commit"`
	}
	query := url.Values{"per_page": {strconv.Itoa(limit)}}
	if s.ref != "" {
		query.Set("sha", s.ref)
	}
	if err := s.get(ctx, "/commits?"+query.Encode(), &items); err != nil {
		return nil, err
	}
	commits := make([]map[string]string, 0, len(items))
	for _, item := range items {
		commits = append(commits, map[string]string{
			"sha": item.SHA, "short_sha": item.SHA[:min(7, len(item.SHA))], "message": item.Commit.Message,
			"author": item.Commit.Author.Name, "authored_at": item.Commit.Author.Date,
		})
	}
	return map[string]any{"commits": commits}, nil
}

func (h *Handler) GetProjectResourceCodeDiff(w http.ResponseWriter, r *http.Request) {
	base := r.URL.Query().Get("base")
	h.serveProjectSource(w, r, func(ctx context.Context, p remoteSourceProvider) (any, error) {
		return p.diff(ctx, base)
	})
}

func (s *githubSource) diff(ctx context.Context, base string) (any, error) {
	head := cmp.Or(s.ref, "HEAD")
	endpoint := "/commits/" + url.PathEscape(head)
	if base != "" {
		endpoint = "/compare/" + url.PathEscape(base) + "..." + url.PathEscape(head)
	}
	type diffPage struct {
		Files []struct {
			Path      string  `json:"filename"`
			OldPath   string  `json:"previous_filename"`
			Status    string  `json:"status"`
			Additions int     `json:"additions"`
			Deletions int     `json:"deletions"`
			Patch     *string `json:"patch"`
		} `json:"files"`
	}
	files := make([]map[string]any, 0)
	remainingBytes := 2 << 20
	// Commit details page through up to 3,000 files. Compare returns all
	// available files on its first page, even when commits span pages.
	for page := 1; page <= 10; page++ {
		var diff diffPage
		more, err := s.getPage(ctx, endpoint+"?page="+strconv.Itoa(page), &diff)
		if err != nil {
			return nil, err
		}
		if diff.Files == nil {
			return nil, errSourceUpstream
		}
		for _, file := range diff.Files {
			if s.path != "" && s.path != file.Path && s.path != file.OldPath {
				continue
			}
			status := file.Status
			switch status {
			case "removed":
				status = "deleted"
			case "added", "renamed", "copied":
			default:
				status = "modified"
			}
			var patch string
			if file.Patch != nil {
				patch = *file.Patch
			}
			// GitHub omits patches for binaries and can omit a large textual
			// patch too. Nonzero textual stats distinguish the latter.
			binary := file.Patch == nil && file.Additions+file.Deletions == 0 && status != "renamed" && status != "copied"
			truncated := len(patch) > min(sourcePatchLimit, remainingBytes) || (file.Patch == nil && file.Additions+file.Deletions > 0)
			if truncated {
				patch = ""
			}
			remainingBytes -= len(patch)
			files = append(files, map[string]any{
				"path": file.Path, "old_path": file.OldPath, "status": status, "additions": file.Additions, "deletions": file.Deletions,
				"is_binary": binary, "truncated": truncated, "patch": patch,
			})
		}
		if !more || base != "" || (s.path != "" && len(files) > 0) {
			break
		}
	}
	return map[string]any{"repo_path": "", "base_ref": base, "head_ref": head, "files": files}, nil
}
