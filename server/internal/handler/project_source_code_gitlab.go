package handler

import (
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/integrations/vcs"
)

// Overridable in tests to redirect public gitlab.com requests to an httptest server.
var gitlabAPIBase = "https://gitlab.com/api/v4"

const gitlabAPIResponseLimit = 16 << 20

var errGitLabSourceUpstream = projectErr(http.StatusBadGateway, "remote_error", "could not read repository from GitLab")

var scpGitCloneURL = regexp.MustCompile(`^(?:[^@/\s]+@)?([A-Za-z0-9.-]+):(.+)$`)

type parsedGitCloneURL struct {
	isSSH    bool
	host     string // lowercase host[:port] with default HTTP/HTTPS ports stripped
	hostname string // lowercase hostname without port
	repoPath string // slash-separated path without leading/trailing slash or .git
}

func normalizeHTTPHost(u *url.URL) string {
	hostname := strings.ToLower(u.Hostname())
	port := u.Port()
	if port == "" || (u.Scheme == "http" && port == "80") || (u.Scheme == "https" && port == "443") {
		return hostname
	}
	return net.JoinHostPort(hostname, port)
}

func normalizeGitRepoPath(raw string) (string, bool) {
	trimmed := strings.Trim(strings.TrimSpace(raw), "/")
	trimmed = strings.TrimSuffix(trimmed, ".git")
	if trimmed == "" || !validSourcePath(trimmed) {
		return "", false
	}
	parts := strings.Split(trimmed, "/")
	if len(parts) < 2 {
		return "", false
	}
	for _, seg := range parts {
		if seg == "" || seg == "." || seg == ".." {
			return "", false
		}
	}
	return trimmed, true
}

func parseGenericGitCloneURL(rawURL string) (parsedGitCloneURL, bool) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return parsedGitCloneURL{}, false
	}
	if !strings.Contains(trimmed, "://") {
		m := scpGitCloneURL.FindStringSubmatch(trimmed)
		if m == nil {
			return parsedGitCloneURL{}, false
		}
		repoPath, ok := normalizeGitRepoPath(m[2])
		if !ok {
			return parsedGitCloneURL{}, false
		}
		hostname := strings.ToLower(m[1])
		return parsedGitCloneURL{
			isSSH:    true,
			host:     hostname,
			hostname: hostname,
			repoPath: repoPath,
		}, true
	}

	u, err := url.Parse(trimmed)
	if err != nil || u.Hostname() == "" {
		return parsedGitCloneURL{}, false
	}
	scheme := strings.ToLower(u.Scheme)
	var isSSH bool
	switch scheme {
	case "http", "https":
		isSSH = false
	case "ssh", "git":
		isSSH = true
	default:
		return parsedGitCloneURL{}, false
	}
	repoPath, ok := normalizeGitRepoPath(u.Path)
	if !ok {
		return parsedGitCloneURL{}, false
	}
	hostname := strings.ToLower(u.Hostname())
	host := hostname
	if !isSSH {
		host = normalizeHTTPHost(u)
	}
	return parsedGitCloneURL{
		isSSH:    isSSH,
		host:     host,
		hostname: hostname,
		repoPath: repoPath,
	}, true
}

func matchGitLabInstance(parsed parsedGitCloneURL, instanceURL string) (string, bool) {
	inst, err := url.Parse(vcs.NormalizeInstanceURL(instanceURL))
	if err != nil || inst.Hostname() == "" {
		return "", false
	}
	instHostname := strings.ToLower(inst.Hostname())
	if parsed.isSSH {
		if parsed.hostname != instHostname {
			return "", false
		}
	} else {
		if parsed.host != normalizeHTTPHost(inst) {
			return "", false
		}
	}

	projectPath := parsed.repoPath
	instPrefix := strings.Trim(inst.Path, "/")
	if instPrefix != "" {
		prefixSlash := instPrefix + "/"
		if strings.HasPrefix(projectPath, prefixSlash) {
			projectPath = strings.TrimPrefix(projectPath, prefixSlash)
		} else if !parsed.isSSH {
			return "", false
		}
	}
	normalized, ok := normalizeGitRepoPath(projectPath)
	if !ok {
		return "", false
	}
	return normalized, true
}

type gitlabSource struct {
	client        *http.Client
	endpoint      string // <instance>/api/v4/projects/<escaped-project-path>
	token         string
	resourceID    string
	repo          string
	ref           string
	path          string
	cachedDefault string
}

func (h *Handler) resolveGitLabSourceProvider(
	ctx context.Context,
	workspaceID pgtype.UUID,
	resourceID, rawURL, sourceRef, sourcePath string,
) (*gitlabSource, bool, error) {
	parsed, ok := parseGenericGitCloneURL(rawURL)
	if !ok {
		return nil, false, nil
	}

	if h.isVCSAvailable() {
		connections, err := h.Queries.ListVCSConnectionsByWorkspace(ctx, workspaceID)
		if err != nil {
			return nil, false, projectErr(http.StatusInternalServerError, "internal_error", "failed to load VCS connections")
		}
		for _, conn := range connections {
			if conn.Provider != string(vcs.KindGitLab) {
				continue
			}
			projectPath, matched := matchGitLabInstance(parsed, conn.InstanceUrl)
			if !matched {
				continue
			}
			if !h.isVCSConfigured() {
				return nil, false, projectErr(http.StatusForbidden, "remote_auth_required", "GitLab connection credentials are unavailable")
			}
			token, err := h.openVCSSecret(conn.AccessTokenEncrypted)
			if err != nil || strings.TrimSpace(token) == "" {
				return nil, false, projectErr(http.StatusForbidden, "remote_auth_required", "GitLab connection credentials could not be opened")
			}
			apiBase := strings.TrimRight(vcs.NormalizeInstanceURL(conn.InstanceUrl), "/") + "/api/v4"
			return newGitLabSource(apiBase, projectPath, token, resourceID, sourceRef, sourcePath), true, nil
		}
	}

	// Anonymous public fallback is strictly limited to gitlab.com to prevent SSRF
	// against arbitrary unconfigured internal hosts.
	if parsed.hostname == "gitlab.com" && (parsed.isSSH || parsed.host == "gitlab.com") {
		return newGitLabSource(strings.TrimRight(gitlabAPIBase, "/"), parsed.repoPath, "", resourceID, sourceRef, sourcePath), true, nil
	}

	return nil, false, nil
}

func newGitLabSource(apiBase, projectPath, token, resourceID, sourceRef, sourcePath string) *gitlabSource {
	return &gitlabSource{
		client:     newSourceHTTPClient(),
		endpoint:   apiBase + "/projects/" + url.PathEscape(projectPath),
		token:      token,
		resourceID: resourceID,
		repo:       path.Base(projectPath),
		ref:        sourceRef,
		path:       sourcePath,
	}
}

func (s *gitlabSource) get(ctx context.Context, suffix string, out any) error {
	_, err := s.getPage(ctx, suffix, out)
	return err
}

// getPage fetches a GitLab REST v4 JSON resource and returns whether X-Next-Page
// indicates a subsequent page. Callers build every URL from the bound project
// endpoint and never follow redirects or arbitrary Link URLs.
func (s *gitlabSource) getPage(ctx context.Context, suffix string, out any) (bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.endpoint+suffix, nil)
	if err != nil {
		return false, errGitLabSourceUpstream
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Multica")
	if s.token != "" {
		req.Header.Set("PRIVATE-TOKEN", s.token)
	}

	resp, err := s.client.Do(req)
	if err != nil {
		return false, errGitLabSourceUpstream
	}
	defer resp.Body.Close()

	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusTooManyRequests:
		return false, projectErr(http.StatusTooManyRequests, "rate_limited", "GitLab rate limit exceeded")
	case http.StatusForbidden, http.StatusUnauthorized, http.StatusNotFound:
		if resp.StatusCode == http.StatusForbidden &&
			(resp.Header.Get("RateLimit-Remaining") == "0" || resp.Header.Get("X-RateLimit-Remaining") == "0" || resp.Header.Get("Retry-After") != "") {
			return false, projectErr(http.StatusTooManyRequests, "rate_limited", "GitLab rate limit exceeded")
		}
		if resp.StatusCode == http.StatusNotFound && (suffix != "" || s.token != "") {
			return false, projectErr(http.StatusNotFound, "not_found", "GitLab resource not found")
		}
		return false, projectErr(http.StatusForbidden, "remote_auth_required", "repository unavailable, check GitLab connection access")
	case http.StatusBadRequest, http.StatusUnprocessableEntity, http.StatusConflict:
		return false, projectErr(http.StatusUnprocessableEntity, "invalid_ref", "repository is empty or reference is unavailable")
	default:
		return false, errGitLabSourceUpstream
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, gitlabAPIResponseLimit+1))
	if err != nil || int64(len(body)) > gitlabAPIResponseLimit || json.Unmarshal(body, out) != nil {
		return false, errGitLabSourceUpstream
	}
	nextPage := strings.TrimSpace(resp.Header.Get("X-Next-Page"))
	return nextPage != "" && nextPage != "0", nil
}

type gitlabProjectInfo struct {
	Name          string `json:"name"`
	Path          string `json:"path"`
	DefaultBranch string `json:"default_branch"`
}

func (s *gitlabSource) projectInfo(ctx context.Context) (gitlabProjectInfo, error) {
	var info gitlabProjectInfo
	if err := s.get(ctx, "", &info); err != nil {
		return info, err
	}
	if info.DefaultBranch != "" {
		s.cachedDefault = info.DefaultBranch
	}
	return info, nil
}

func (s *gitlabSource) defaultBranch(ctx context.Context) (string, error) {
	if s.cachedDefault != "" {
		return s.cachedDefault, nil
	}
	info, err := s.projectInfo(ctx)
	if err != nil {
		return "", err
	}
	if info.DefaultBranch == "" {
		return "", projectErr(http.StatusUnprocessableEntity, "invalid_ref", "repository is empty or has no default branch")
	}
	return info.DefaultBranch, nil
}

func (s *gitlabSource) inspect(ctx context.Context) (any, error) {
	info, err := s.projectInfo(ctx)
	if err != nil {
		return nil, err
	}
	if info.DefaultBranch == "" {
		return nil, projectErr(http.StatusUnprocessableEntity, "invalid_ref", "repository is empty or has no default branch")
	}
	rootName := cmp.Or(info.Path, info.Name, s.repo)
	return map[string]any{
		"resource_id": s.resourceID, "kind": "github_repo", "availability": "accessible",
		"is_git_repo": true, "is_parent_directory": false, "sub_repos": []string{},
		"root_name": rootName, "default_branch": info.DefaultBranch, "current_branch": cmp.Or(s.ref, info.DefaultBranch),
	}, nil
}

type gitlabTreeItem struct {
	Name string `json:"name"`
	Type string `json:"type"` // "tree" or "blob"
	Path string `json:"path"`
}

func (s *gitlabSource) tree(ctx context.Context) (any, error) {
	entries := make([]sourceTreeEntry, 0)
	truncated := false
	for page := 1; page <= 10; page++ {
		query := url.Values{
			"per_page": {"100"},
			"page":     {strconv.Itoa(page)},
		}
		if s.path != "" {
			query.Set("path", s.path)
		}
		if s.ref != "" {
			query.Set("ref", s.ref)
		}
		var items []gitlabTreeItem
		more, err := s.getPage(ctx, "/repository/tree?"+query.Encode(), &items)
		if err != nil {
			return nil, err
		}
		for _, item := range items {
			if !validSourcePath(item.Path) {
				continue
			}
			var kind string
			switch item.Type {
			case "tree":
				kind = "dir"
			case "blob":
				kind = "file"
			default:
				continue
			}
			entries = append(entries, sourceTreeEntry{Name: item.Name, Path: item.Path, Kind: kind})
		}
		if !more {
			break
		}
		if page == 10 {
			truncated = true
		}
	}
	return map[string]any{"path": s.path, "entries": entries, "truncated": truncated}, nil
}

type gitlabFileResponse struct {
	FilePath string `json:"file_path"`
	Size     int64  `json:"size"`
	Encoding string `json:"encoding"`
	Content  string `json:"content"`
	Ref      string `json:"ref"`
}

func (s *gitlabSource) file(ctx context.Context) (any, error) {
	ref := s.ref
	if ref == "" {
		var err error
		ref, err = s.defaultBranch(ctx)
		if err != nil {
			return nil, err
		}
	}
	var content gitlabFileResponse
	endpoint := "/repository/files/" + url.PathEscape(s.path) + "?ref=" + url.QueryEscape(ref)
	if err := s.get(ctx, endpoint, &content); err != nil {
		return nil, err
	}
	truncated := content.Size > sourceFileLimit
	var data []byte
	if !truncated {
		if content.Encoding != "base64" {
			return nil, errGitLabSourceUpstream
		}
		var err error
		data, err = base64.StdEncoding.DecodeString(content.Content)
		if err != nil || int64(len(data)) != content.Size {
			return nil, errGitLabSourceUpstream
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

func (s *gitlabSource) search(ctx context.Context, queryStr string, mode string) (any, error) {
	if mode == "content" {
		return s.searchContent(ctx, queryStr)
	}
	needle := strings.ToLower(queryStr)
	matches := make([]sourceTreeEntry, 0)
	truncated := false
	for page := 1; page <= 10; page++ {
		query := url.Values{
			"recursive": {"true"},
			"per_page":  {"100"},
			"page":      {strconv.Itoa(page)},
		}
		if s.ref != "" {
			query.Set("ref", s.ref)
		}
		var items []gitlabTreeItem
		more, err := s.getPage(ctx, "/repository/tree?"+query.Encode(), &items)
		if err != nil {
			return nil, err
		}
		for _, item := range items {
			name := cmp.Or(item.Name, path.Base(item.Path))
			if item.Type != "blob" || !strings.Contains(strings.ToLower(name), needle) || !validSourcePath(item.Path) {
				continue
			}
			if len(matches) == sourceSearchLimit {
				truncated = true
				return map[string]any{"query": queryStr, "mode": "filename", "matches": matches, "truncated": truncated}, nil
			}
			matches = append(matches, sourceTreeEntry{Name: name, Path: item.Path, Kind: "file"})
		}
		if !more {
			break
		}
		if page == 10 {
			truncated = true
		}
	}
	return map[string]any{"query": queryStr, "mode": "filename", "matches": matches, "truncated": truncated}, nil
}

type gitlabBlobSearchItem struct {
	Basename  string `json:"basename"`
	Data      string `json:"data"`
	Path      string `json:"path"`
	Filename  string `json:"filename"`
	Ref       string `json:"ref"`
	Startline int    `json:"startline"`
}

func (s *gitlabSource) searchContent(ctx context.Context, queryStr string) (any, error) {
	matches := make([]sourceContentSearchMatch, 0)
	truncated := false
	const maxMatchesPerBlob = 5

	for page := 1; page <= 3; page++ {
		params := url.Values{
			"scope":    {"blobs"},
			"search":   {queryStr},
			"per_page": {"50"},
			"page":     {strconv.Itoa(page)},
		}
		if s.ref != "" {
			params.Set("ref", s.ref)
		}
		var items []gitlabBlobSearchItem
		more, err := s.getPage(ctx, "/search?"+params.Encode(), &items)
		if err != nil {
			return nil, err
		}
		for _, item := range items {
			filePath := cmp.Or(item.Path, item.Filename)
			if !validSourcePath(filePath) {
				continue
			}
			name := path.Base(filePath)
			lines := strings.Split(strings.ReplaceAll(item.Data, "\r\n", "\n"), "\n")
			baseLine := item.Startline
			if baseLine <= 0 {
				baseLine = 1
			}
			addedForBlob := 0
			for idx, rawLine := range lines {
				if addedForBlob >= maxMatchesPerBlob {
					break
				}
				start, end := findCaseInsensitiveRuneSpan(rawLine, queryStr)
				if start < 0 {
					continue
				}
				if len(matches) >= sourceSearchLimit {
					truncated = true
					return map[string]any{
						"query":     queryStr,
						"mode":      "content",
						"matches":   matches,
						"truncated": truncated,
					}, nil
				}
				preview, ms, me := trimContentPreview(rawLine, start, end)
				matches = append(matches, sourceContentSearchMatch{
					Path:       filePath,
					Name:       name,
					Kind:       "file",
					Line:       baseLine + idx,
					Preview:    preview,
					MatchStart: ms,
					MatchEnd:   me,
				})
				addedForBlob++
			}
			if addedForBlob == 0 {
				if len(matches) >= sourceSearchLimit {
					truncated = true
					return map[string]any{
						"query":     queryStr,
						"mode":      "content",
						"matches":   matches,
						"truncated": truncated,
					}, nil
				}
				firstNonEmpty := ""
				for _, rawLine := range lines {
					if strings.TrimSpace(rawLine) != "" {
						firstNonEmpty = rawLine
						break
					}
				}
				preview, _, _ := trimContentPreview(firstNonEmpty, -1, -1)
				matches = append(matches, sourceContentSearchMatch{
					Path:    filePath,
					Name:    name,
					Kind:    "file",
					Line:    baseLine,
					Preview: preview,
				})
			}
		}
		if !more {
			break
		}
		if page == 3 {
			truncated = true
		}
	}

	return map[string]any{
		"query":     queryStr,
		"mode":      "content",
		"matches":   matches,
		"truncated": truncated,
	}, nil
}

func (s *gitlabSource) branches(ctx context.Context) (any, error) {
	type glBranch struct {
		Name    string `json:"name"`
		Default bool   `json:"default"`
		Commit  struct {
			ID string `json:"id"`
		} `json:"commit"`
	}
	rawBranches := make([]glBranch, 0)
	defaultName := ""
	for page := 1; page <= 10; page++ {
		var items []glBranch
		more, err := s.getPage(ctx, "/repository/branches?per_page=100&page="+strconv.Itoa(page), &items)
		if err != nil {
			return nil, err
		}
		for _, item := range items {
			if item.Default && defaultName == "" {
				defaultName = item.Name
			}
			rawBranches = append(rawBranches, item)
		}
		if !more {
			break
		}
	}
	if defaultName == "" && len(rawBranches) > 0 {
		if info, err := s.projectInfo(ctx); err == nil {
			defaultName = info.DefaultBranch
		}
	}
	current := cmp.Or(s.ref, defaultName)
	branches := make([]map[string]any, 0, len(rawBranches))
	for _, item := range rawBranches {
		branches = append(branches, map[string]any{
			"name":       item.Name,
			"sha":        item.Commit.ID,
			"is_current": item.Name == current,
			"is_default": item.Default || (defaultName != "" && item.Name == defaultName),
		})
	}
	return map[string]any{"branches": branches}, nil
}

func (s *gitlabSource) commits(ctx context.Context, limit int) (any, error) {
	var items []struct {
		ID           string `json:"id"`
		ShortID      string `json:"short_id"`
		Title        string `json:"title"`
		Message      string `json:"message"`
		AuthorName   string `json:"author_name"`
		AuthoredDate string `json:"authored_date"`
	}
	query := url.Values{"per_page": {strconv.Itoa(limit)}}
	if s.ref != "" {
		query.Set("ref_name", s.ref)
	}
	if err := s.get(ctx, "/repository/commits?"+query.Encode(), &items); err != nil {
		return nil, err
	}
	commits := make([]map[string]string, 0, len(items))
	for _, item := range items {
		shortSHA := item.ShortID
		if shortSHA == "" {
			shortSHA = item.ID[:min(7, len(item.ID))]
		}
		commits = append(commits, map[string]string{
			"sha":         item.ID,
			"short_sha":   shortSHA,
			"message":     cmp.Or(item.Message, item.Title),
			"author":      item.AuthorName,
			"authored_at": item.AuthoredDate,
		})
	}
	return map[string]any{"commits": commits}, nil
}

type gitlabDiffItem struct {
	OldPath     string `json:"old_path"`
	NewPath     string `json:"new_path"`
	Diff        string `json:"diff"`
	NewFile     bool   `json:"new_file"`
	RenamedFile bool   `json:"renamed_file"`
	DeletedFile bool   `json:"deleted_file"`
	TooLarge    bool   `json:"too_large"`
	Collapsed   bool   `json:"collapsed"`
}

func countUnifiedDiffLines(patch string) (additions, deletions int) {
	if patch == "" {
		return 0, 0
	}
	inHunk := false
	for _, line := range strings.Split(patch, "\n") {
		if strings.HasPrefix(line, "@@") {
			inHunk = true
			continue
		}
		if !inHunk {
			continue
		}
		if strings.HasPrefix(line, "+") {
			additions++
		} else if strings.HasPrefix(line, "-") {
			deletions++
		}
	}
	return additions, deletions
}

func (s *gitlabSource) diff(ctx context.Context, base string) (any, error) {
	head := s.ref
	if head == "" || head == "HEAD" {
		var err error
		head, err = s.defaultBranch(ctx)
		if err != nil {
			return nil, err
		}
	}

	var rawDiffs []gitlabDiffItem
	if base != "" {
		var compare struct {
			Diffs []gitlabDiffItem `json:"diffs"`
		}
		query := url.Values{"from": {base}, "to": {head}}
		if err := s.get(ctx, "/repository/compare?"+query.Encode(), &compare); err != nil {
			return nil, err
		}
		if compare.Diffs == nil {
			return nil, errGitLabSourceUpstream
		}
		rawDiffs = compare.Diffs
	} else {
		for page := 1; page <= 10; page++ {
			var pageItems []gitlabDiffItem
			more, err := s.getPage(ctx, "/repository/commits/"+url.PathEscape(head)+"/diff?per_page=100&page="+strconv.Itoa(page), &pageItems)
			if err != nil {
				return nil, err
			}
			rawDiffs = append(rawDiffs, pageItems...)
			if !more {
				break
			}
		}
	}

	files := make([]map[string]any, 0, len(rawDiffs))
	remainingBytes := 2 << 20
	for _, item := range rawDiffs {
		filePath := cmp.Or(item.NewPath, item.OldPath)
		oldPath := ""
		if item.RenamedFile && item.OldPath != "" && item.OldPath != filePath {
			oldPath = item.OldPath
		}
		if s.path != "" && s.path != filePath && s.path != item.OldPath {
			continue
		}
		status := "modified"
		switch {
		case item.NewFile:
			status = "added"
		case item.DeletedFile:
			status = "deleted"
		case item.RenamedFile:
			status = "renamed"
		}
		patch := item.Diff
		binary := strings.HasPrefix(patch, "Binary files ") ||
			(patch == "" && !item.RenamedFile && !item.TooLarge && !item.Collapsed)
		additions, deletions := 0, 0
		if !binary {
			additions, deletions = countUnifiedDiffLines(patch)
		}
		truncated := item.TooLarge || item.Collapsed || (!binary && len(patch) > min(sourcePatchLimit, remainingBytes))
		if binary || truncated {
			patch = ""
		}
		remainingBytes -= len(patch)
		files = append(files, map[string]any{
			"path":      filePath,
			"old_path":  oldPath,
			"status":    status,
			"additions": additions,
			"deletions": deletions,
			"is_binary": binary,
			"truncated": truncated,
			"patch":     patch,
		})
		if s.path != "" {
			break
		}
	}
	return map[string]any{"repo_path": "", "base_ref": base, "head_ref": head, "files": files}, nil
}
