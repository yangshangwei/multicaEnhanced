package handler

import (
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func sourceGitLabPublicServer(t *testing.T, serve http.HandlerFunc) {
	t.Helper()
	server := httptest.NewServer(serve)
	old := gitlabAPIBase
	gitlabAPIBase = server.URL + "/api/v4"
	t.Cleanup(func() {
		server.Close()
		gitlabAPIBase = old
	})
}

func insertTestGitLabConnection(t *testing.T, workspaceID, instanceURL, accessToken string) string {
	t.Helper()
	tokenEnc, err := testHandler.sealVCSSecret(accessToken)
	if err != nil {
		t.Fatalf("seal token: %v", err)
	}
	secretEnc, err := testHandler.sealVCSSecret("webhook-secret")
	if err != nil {
		t.Fatalf("seal webhook secret: %v", err)
	}
	return dbfx.Insert(t, "vcs_connection", testutil.Cols{
		"workspace_id":             workspaceID,
		"provider":                 "gitlab",
		"instance_url":             instanceURL,
		"account_login":            "gl-bot",
		"access_token_encrypted":   tokenEnc,
		"webhook_secret_encrypted": secretEnc,
	})
}

func TestProjectResourceCodeGitLabSelfHosted(t *testing.T) {
	withVCSBox(t)

	const expectedToken = "glpat-self-hosted-secret"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("PRIVATE-TOKEN") != expectedToken {
			t.Errorf("expected PRIVATE-TOKEN header, got %q", r.Header.Get("PRIVATE-TOKEN"))
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		escaped := r.URL.EscapedPath()
		switch escaped {
		case "/gitlab/api/v4/projects/team%2Fplatform%2Fservice":
			writeJSON(w, http.StatusOK, map[string]any{
				"name":           "Service",
				"path":           "service",
				"default_branch": "main",
			})
		case "/gitlab/api/v4/projects/team%2Fplatform%2Fservice/repository/tree":
			if r.URL.Query().Get("recursive") == "true" {
				if r.URL.Query().Get("page") == "1" {
					w.Header().Set("X-Next-Page", "2")
					writeJSON(w, http.StatusOK, []map[string]any{
						{"name": "README.md", "type": "blob", "path": "docs/README.md"},
						{"name": "docs", "type": "tree", "path": "docs"},
					})
					return
				}
				writeJSON(w, http.StatusOK, []map[string]any{
					{"name": "other.go", "type": "blob", "path": "cmd/other.go"},
				})
				return
			}
			if r.URL.Query().Get("path") != "src" || r.URL.Query().Get("ref") != "release/v1" {
				t.Errorf("unexpected tree query: %s", r.URL.RawQuery)
			}
			writeJSON(w, http.StatusOK, []map[string]any{
				{"name": "app.go", "type": "blob", "path": "src/app.go"},
				{"name": "pkg", "type": "tree", "path": "src/pkg"},
			})
		case "/gitlab/api/v4/projects/team%2Fplatform%2Fservice/repository/files/src%2Fapp.go":
			if r.URL.Query().Get("ref") != "release/v1" {
				t.Errorf("unexpected file ref: %q", r.URL.Query().Get("ref"))
			}
			content := "package main\nfunc main() {}\n"
			writeJSON(w, http.StatusOK, map[string]any{
				"file_path": "src/app.go",
				"size":      len(content),
				"encoding":  "base64",
				"content":   base64.StdEncoding.EncodeToString([]byte(content)),
				"ref":       "release/v1",
			})
		case "/gitlab/api/v4/projects/team%2Fplatform%2Fservice/repository/branches":
			writeJSON(w, http.StatusOK, []map[string]any{
				{"name": "main", "default": true, "commit": map[string]string{"id": "1111111aaaa"}},
				{"name": "release/v1", "default": false, "commit": map[string]string{"id": "2222222bbbb"}},
			})
		case "/gitlab/api/v4/projects/team%2Fplatform%2Fservice/repository/commits":
			if r.URL.Query().Get("ref_name") != "release/v1" || r.URL.Query().Get("per_page") != "5" {
				t.Errorf("unexpected commits query: %s", r.URL.RawQuery)
			}
			writeJSON(w, http.StatusOK, []map[string]any{
				{
					"id":            "abcdef1234567890",
					"short_id":      "abcdef1",
					"message":       "feat: add gitlab browsing",
					"author_name":   "Ada",
					"authored_date": "2026-12-20T01:00:00Z",
				},
			})
		case "/gitlab/api/v4/projects/team%2Fplatform%2Fservice/repository/commits/abcdef1/diff":
			writeJSON(w, http.StatusOK, []map[string]any{
				{
					"old_path":     "src/app.go",
					"new_path":     "src/app.go",
					"diff":         "@@ -1,2 +1,3 @@\n package main\n-func old() {}\n+func main() {}\n+func extra() {}\n",
					"new_file":     false,
					"renamed_file": false,
					"deleted_file": false,
				},
				{
					"old_path":     "logo.png",
					"new_path":     "logo.png",
					"diff":         "Binary files /dev/null and b/logo.png differ\n",
					"new_file":     true,
					"renamed_file": false,
					"deleted_file": false,
				},
			})
		case "/gitlab/api/v4/projects/team%2Fplatform%2Fservice/repository/compare":
			if r.URL.Query().Get("from") != "main" || r.URL.Query().Get("to") != "release/v1" {
				t.Errorf("unexpected compare query: %s", r.URL.RawQuery)
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"diffs": []map[string]any{
					{
						"old_path":     "old.txt",
						"new_path":     "new.txt",
						"diff":         "@@ -1 +1 @@\n-old\n+new\n",
						"renamed_file": true,
					},
				},
			})
		default:
			t.Errorf("unexpected GitLab request: %s?%s", escaped, r.URL.RawQuery)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	instanceURL := server.URL + "/gitlab"
	insertTestGitLabConnection(t, testWorkspaceID, instanceURL, expectedToken)

	project := dbfx.Project(t, "Self-hosted GitLab")
	resource := sourceResource(t, project, "github_repo", githubRepoRef{
		URL: instanceURL + "/team/platform/service.git",
		Ref: "release/v1",
	})

	get := func(fn http.HandlerFunc, endpoint string) *testutil.Response {
		t.Helper()
		return testutil.Call(t, fn, sourceRequest(project, resource, endpoint)).Want(http.StatusOK)
	}

	inspect := get(testHandler.InspectProjectResourceCode, "inspect").Map()
	if inspect["kind"] != "github_repo" || inspect["root_name"] != "service" ||
		inspect["default_branch"] != "main" || inspect["current_branch"] != "release/v1" ||
		inspect["availability"] != "accessible" {
		t.Fatalf("unexpected inspect response: %v", inspect)
	}

	var tree struct {
		Entries []sourceTreeEntry `json:"entries"`
	}
	get(testHandler.ListProjectResourceCodeTree, "tree?path=src").JSON(&tree)
	if len(tree.Entries) != 2 || tree.Entries[0].Kind != "file" || tree.Entries[1].Kind != "dir" {
		t.Fatalf("unexpected tree response: %+v", tree)
	}

	file := get(testHandler.GetProjectResourceCodeFile, "file?path="+url.QueryEscape("src/app.go")).Map()
	if file["content"] != "package main\nfunc main() {}\n" || file["line_count"] != float64(2) {
		t.Fatalf("unexpected file response: %v", file)
	}

	var search struct {
		Matches   []sourceTreeEntry `json:"matches"`
		Truncated bool              `json:"truncated"`
	}
	get(testHandler.SearchProjectResourceCode, "search?q=readme").JSON(&search)
	if len(search.Matches) != 1 || search.Matches[0].Path != "docs/README.md" || search.Truncated {
		t.Fatalf("unexpected search response: %+v", search)
	}

	var branches struct {
		Branches []map[string]any `json:"branches"`
	}
	get(testHandler.ListProjectResourceCodeBranches, "branches").JSON(&branches)
	if len(branches.Branches) != 2 || branches.Branches[0]["is_default"] != true || branches.Branches[1]["is_current"] != true {
		t.Fatalf("unexpected branches response: %+v", branches)
	}

	var commits struct {
		Commits []map[string]string `json:"commits"`
	}
	get(testHandler.ListProjectResourceCodeCommits, "commits?limit=5").JSON(&commits)
	if len(commits.Commits) != 1 || commits.Commits[0]["short_sha"] != "abcdef1" || commits.Commits[0]["author"] != "Ada" {
		t.Fatalf("unexpected commits response: %+v", commits)
	}

	var diff struct {
		Files []map[string]any `json:"files"`
	}
	get(testHandler.GetProjectResourceCodeDiff, "diff?ref=abcdef1").JSON(&diff)
	if len(diff.Files) != 2 || diff.Files[0]["additions"] != float64(2) || diff.Files[0]["deletions"] != float64(1) || diff.Files[1]["is_binary"] != true {
		t.Fatalf("unexpected commit diff: %+v", diff)
	}

	get(testHandler.GetProjectResourceCodeDiff, "diff?base=main").JSON(&diff)
	if len(diff.Files) != 1 || diff.Files[0]["status"] != "renamed" || diff.Files[0]["old_path"] != "old.txt" {
		t.Fatalf("unexpected compare diff: %+v", diff)
	}

	// Verify SSH clone URL also matches the configured self-hosted GitLab hostname.
	parsedInst, _ := url.Parse(instanceURL)
	sshResource := sourceResource(t, project, "github_repo", githubRepoRef{
		URL: "git@" + parsedInst.Hostname() + ":team/platform/service.git",
	})
	sshInspect := testutil.Call(t, testHandler.InspectProjectResourceCode, sourceRequest(project, sshResource, "inspect")).Want(http.StatusOK).Map()
	if sshInspect["default_branch"] != "main" {
		t.Fatalf("unexpected SSH inspect response: %v", sshInspect)
	}
}

func TestProjectResourceCodeGitLabPublicFallbackAndSecurity(t *testing.T) {
	sourceGitLabPublicServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("PRIVATE-TOKEN") != "" {
			t.Errorf("expected anonymous gitlab.com request, got token")
		}
		switch r.URL.EscapedPath() {
		case "/api/v4/projects/open%2Fdemo":
			writeJSON(w, http.StatusOK, map[string]any{
				"path":           "demo",
				"default_branch": "main",
			})
		case "/api/v4/projects/open%2Fdemo/repository/files/hello.txt":
			if r.URL.Query().Get("ref") != "main" {
				t.Errorf("expected resolved default branch ref=main, got %q", r.URL.Query().Get("ref"))
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"file_path": "hello.txt",
				"size":      5,
				"encoding":  "base64",
				"content":   base64.StdEncoding.EncodeToString([]byte("hello")),
				"ref":       "main",
			})
		case "/api/v4/projects/open%2Fdemo/repository/files/limited.txt":
			w.Header().Set("Retry-After", "60")
			w.WriteHeader(http.StatusTooManyRequests)
		case "/api/v4/projects/open%2Fdemo/repository/files/redirect.txt":
			http.Redirect(w, r, "http://127.0.0.1/secret", http.StatusFound)
		case "/api/v4/projects/private%2Frepo":
			http.NotFound(w, r)
		default:
			t.Errorf("unexpected gitlab.com request: %s", r.URL.EscapedPath())
			http.NotFound(w, r)
		}
	})

	project := dbfx.Project(t, "Public GitLab & SSRF")

	// 1. Public gitlab.com works anonymously and resolves default branch for file reads.
	pubRes := sourceResource(t, project, "github_repo", githubRepoRef{URL: "https://gitlab.com/open/demo"})
	inspect := testutil.Call(t, testHandler.InspectProjectResourceCode, sourceRequest(project, pubRes, "inspect")).Want(http.StatusOK).Map()
	if inspect["default_branch"] != "main" || inspect["root_name"] != "demo" {
		t.Fatalf("unexpected public gitlab.com inspect: %v", inspect)
	}
	file := testutil.Call(t, testHandler.GetProjectResourceCodeFile, sourceRequest(project, pubRes, "file?path=hello.txt")).Want(http.StatusOK).Map()
	if file["content"] != "hello" {
		t.Fatalf("unexpected public gitlab.com file: %v", file)
	}

	// 2. Rate limit & redirect blocking.
	limited := testutil.Call(t, testHandler.GetProjectResourceCodeFile, sourceRequest(project, pubRes, "file?path=limited.txt")).Want(http.StatusTooManyRequests).Map()
	if limited["code"] != "rate_limited" {
		t.Fatalf("expected rate_limited, got %v", limited)
	}
	redir := testutil.Call(t, testHandler.GetProjectResourceCodeFile, sourceRequest(project, pubRes, "file?path=redirect.txt")).Want(http.StatusBadGateway).Map()
	if redir["code"] != "remote_error" {
		t.Fatalf("expected remote_error on redirect, got %v", redir)
	}

	// 3. Private gitlab.com returning 404 anonymously maps to remote_auth_required.
	privRes := sourceResource(t, project, "github_repo", githubRepoRef{URL: "https://gitlab.com/private/repo"})
	privErr := testutil.Call(t, testHandler.InspectProjectResourceCode, sourceRequest(project, privRes, "inspect")).Want(http.StatusForbidden).Map()
	if privErr["code"] != "remote_auth_required" {
		t.Fatalf("expected remote_auth_required for private gitlab.com, got %v", privErr)
	}

	// 4. SSRF guard: unconfigured internal host is rejected with 422 unsupported_remote_provider
	// without making any outbound HTTP request.
	ssrfServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("SSRF guard failed: unconfigured host received request %s", r.URL.Path)
	}))
	defer ssrfServer.Close()

	unconfigured := sourceResource(t, project, "github_repo", githubRepoRef{URL: ssrfServer.URL + "/internal/repo"})
	unsupported := testutil.Call(t, testHandler.InspectProjectResourceCode, sourceRequest(project, unconfigured, "inspect")).Want(http.StatusUnprocessableEntity).Map()
	if unsupported["code"] != "unsupported_remote_provider" {
		t.Fatalf("expected unsupported_remote_provider, got %v", unsupported)
	}

	// 5. Cross-workspace GitLab connection must never be used by this workspace.
	withVCSBox(t)
	otherWS := dbfx.Insert(t, "workspace", testutil.Cols{"name": "Other WS", "slug": "other-ws-gl-src"})
	insertTestGitLabConnection(t, otherWS, ssrfServer.URL, "other-ws-token")
	crossErr := testutil.Call(t, testHandler.InspectProjectResourceCode, sourceRequest(project, unconfigured, "inspect")).Want(http.StatusUnprocessableEntity).Map()
	if crossErr["code"] != "unsupported_remote_provider" || strings.Contains(crossErr["error"].(string), "other-ws-token") {
		t.Fatalf("cross-workspace connection leaked: %v", crossErr)
	}
}

func TestCountUnifiedDiffLines(t *testing.T) {
	patch := strings.Join([]string{
		"--- a/main.c",
		"+++ b/main.c",
		"@@ -1,3 +1,3 @@",
		" int i = 0;",
		"---i;",
		"+++i;",
		"--- deleted sql comment",
		"+++ added triple plus",
	}, "\n")
	add, del := countUnifiedDiffLines(patch)
	if add != 2 || del != 2 {
		t.Fatalf("expected additions=2 deletions=2, got additions=%d deletions=%d", add, del)
	}
}

func TestProjectResourceCodeGitLabContentSearch(t *testing.T) {
	withVCSBox(t)

	const token = "glpat-content-search"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("PRIVATE-TOKEN") != token {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if r.URL.EscapedPath() != "/api/v4/projects/team%2Fservice/search" {
			t.Errorf("unexpected GitLab search path: %s", r.URL.EscapedPath())
			http.NotFound(w, r)
			return
		}
		if r.URL.Query().Get("scope") != "blobs" || r.URL.Query().Get("search") != "RunTask" || r.URL.Query().Get("ref") != "dev" {
			t.Errorf("unexpected GitLab search query: %s", r.URL.RawQuery)
		}
		writeJSON(w, http.StatusOK, []map[string]any{
			{
				"basename":  "worker.go",
				"path":      "pkg/worker.go",
				"filename":  "pkg/worker.go",
				"ref":       "dev",
				"startline": 40,
				"data":      "// comment\nfunc runTask(ctx context.Context) error {\n  return nil\n}\n",
			},
			{
				"basename":  "bad.go",
				"path":      "../escape.go",
				"startline": 1,
				"data":      "RunTask",
			},
		})
	}))
	defer server.Close()

	insertTestGitLabConnection(t, testWorkspaceID, server.URL, token)
	project := dbfx.Project(t, "GitLab Content Search")
	resource := sourceResource(t, project, "github_repo", githubRepoRef{URL: server.URL + "/team/service.git", Ref: "dev"})

	var res struct {
		Mode      string                     `json:"mode"`
		Truncated bool                       `json:"truncated"`
		Matches   []sourceContentSearchMatch `json:"matches"`
	}
	testutil.Call(
		t,
		testHandler.SearchProjectResourceCode,
		sourceRequest(project, resource, "search?q=RunTask&mode=content"),
	).Want(http.StatusOK).JSON(&res)
	if res.Mode != "content" || res.Truncated || len(res.Matches) != 1 {
		t.Fatalf("unexpected GitLab content search response: %+v", res)
	}
	m := res.Matches[0]
	if m.Path != "pkg/worker.go" || m.Line != 41 || m.Preview != "func runTask(ctx context.Context) error {" {
		t.Fatalf("unexpected GitLab match: %+v", m)
	}
	if m.MatchStart == nil || *m.MatchStart != 5 || m.MatchEnd == nil || *m.MatchEnd != 12 {
		t.Fatalf("unexpected GitLab match span: %+v", m)
	}
}
