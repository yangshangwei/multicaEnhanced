package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func sourceGitHubServer(t *testing.T, serve http.HandlerFunc) {
	t.Helper()
	t.Setenv("GITHUB_APP_ID", "")
	t.Setenv("GITHUB_APP_PRIVATE_KEY", "")
	server := httptest.NewServer(serve)
	old := githubAPIBase
	githubAPIBase = server.URL
	t.Cleanup(func() {
		server.Close()
		githubAPIBase = old
	})
}

func sourceResource(t *testing.T, project, kind string, ref any) string {
	t.Helper()
	return dbfx.Insert(t, "project_resource", testutil.Cols{
		"project_id": project, "workspace_id": testWorkspaceID, "resource_type": kind, "resource_ref": ref,
	})
}

func sourceRequest(project, resource, endpoint string) *http.Request {
	req := newRequest(http.MethodGet, "/api/projects/"+project+"/resources/"+resource+"/code/"+endpoint, nil)
	return testutil.WithURLParams(req, "id", project, "resourceId", resource)
}

func TestProjectResourceCodeScope(t *testing.T) {
	sourceGitHubServer(t, func(w http.ResponseWriter, r *http.Request) { t.Errorf("unexpected GitHub request: %s", r.URL.Path) })
	project := dbfx.Project(t, "Source boundaries")
	resource := sourceResource(t, project, "github_repo", githubRepoRef{URL: "https://github.com/acme/test"})
	inspect := testHandler.InspectProjectResourceCode
	testutil.Call(t, inspect, sourceRequest(project, "malformed", "inspect")).Want(400)
	other := dbfx.Project(t, "Unrelated project")
	testutil.Call(t, inspect, sourceRequest(other, resource, "inspect")).Want(404)
	req := sourceRequest(project, resource, "inspect")
	req.Header.Set("X-User-ID", "55555555-4444-3333-2222-111111111111")
	testutil.Call(t, inspect, req).Want(404)
	req = sourceRequest(project, resource, "inspect")
	req.Header.Set("X-Workspace-ID", "55555555-4444-3333-2222-111111111111")
	testutil.Call(t, inspect, req).Want(404)
	local := sourceResource(t, project, "local_directory", localDirectoryRef{DaemonID: "computer", LocalPath: "/test"})
	testutil.Call(t, inspect, sourceRequest(project, local, "inspect")).Want(422)
	for _, raw := range []string{"https://github.com.example.org/acme/repo", "https://github.com/../repo", "https://github.com/org/..", "https://github.com/acme/repo/extra"} {
		unsupported := sourceResource(t, project, "github_repo", githubRepoRef{URL: raw})
		result := testutil.Call(t, inspect, sourceRequest(project, unsupported, "inspect")).Want(422).Map()
		if result["code"] != "unsupported_remote_provider" {
			t.Fatalf("unsupported host %q: %v", raw, result)
		}
	}
	for _, p := range []string{"", "/root", "../file", "a/../b", "./x", "C:/repo/file", "dir\\file", "some\x00path"} {
		testutil.Call(t, testHandler.GetProjectResourceCodeFile, sourceRequest(project, resource, "file?path="+url.QueryEscape(p))).Want(400)
	}
	for _, query := range []string{"ref=..", "ref=a%2F..%2Fb", "base=..", "ref=one...two", "base=other%3Afork"} {
		testutil.Call(t, testHandler.GetProjectResourceCodeDiff, sourceRequest(project, resource, "diff?"+query)).Want(400)
	}
	testutil.Call(t, testHandler.ListProjectResourceCodeCommits, sourceRequest(project, resource, "commits?limit=101")).Want(400)
	testutil.Call(t, testHandler.SearchProjectResourceCode, sourceRequest(project, resource, "search?q=%20")).Want(400)
}

func TestProjectResourceCodePublicRepository(t *testing.T) {
	sourceGitHubServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.Header.Get("Authorization") != "" {
			t.Error("expected anonymous read")
		}
		switch r.URL.Path {
		case "/repos/Acme/Repo":
			writeJSON(w, 200, githubRepoInfo{DefaultBranch: "main"})
		case "/repos/Acme/Repo/contents/src":
			if r.URL.Query().Get("ref") != "release/v2" || r.Header.Get("Accept") != "application/vnd.github.object+json" {
				t.Error("missing bound ref or contents media type")
			}
			_, _ = w.Write([]byte(`{"type":"dir","entries":[{"name":"Read Me.md","path":"src/Read Me.md","size":6,"type":"file"},{"name":"test","path":"src/test","type":"dir"}]}`))
		case "/repos/Acme/Repo/contents/src/测试 #1.go":
			if r.URL.Query().Get("ref") != "feature/test" {
				t.Error("explicit ref lost")
			}
			_, _ = w.Write([]byte(`{"type":"file","encoding":"base64","size":6,"content":"YQpiYmJj"}`))
		case "/repos/Acme/Repo/git/trees/release/v2":
			if r.URL.Query().Get("recursive") != "1" {
				t.Error("expected recursive tree")
			}
			_, _ = w.Write([]byte(`{"tree":[{"type":"blob","path":"src/Read Me.md"},{"type":"blob","path":"read/no.txt"},{"type":"tree","path":"read"}],"truncated":true}`))
		case "/repos/Acme/Repo/branches":
			_, _ = w.Write([]byte(`[{"name":"main","commit":{"sha":"abc1234"}},{"name":"release/v2","commit":{"sha":"abc1235"}}]`))
		case "/repos/Acme/Repo/commits":
			if r.URL.Query().Get("sha") != "release/v2" || r.URL.Query().Get("per_page") != "2" {
				t.Error("incorrect commit parameters")
			}
			_, _ = w.Write([]byte(`[{"sha":"abcdef123456","commit":{"message":"New file","author":{"name":"Lin","date":"2026-12-17T12:00:00Z"}}}]`))
		case "/repos/Acme/Repo/commits/abcdef1", "/repos/Acme/Repo/compare/main...release/v2":
			_, _ = w.Write([]byte(`{"files":[{"filename":"old.go","status":"removed","deletions":1,"patch":"@@ -1 +0,0 @@\n-old"},{"filename":"logo.png","status":"added"}]}`))
		default:
			t.Errorf("unexpected path: %s", r.URL.Path)
			http.NotFound(w, r)
		}
	})
	project := dbfx.Project(t, "Public source")
	resource := sourceResource(t, project, "github_repo", githubRepoRef{URL: "git@github.com:Acme/Repo.git", Ref: "release/v2"})
	get := func(handler http.HandlerFunc, endpoint string) *testutil.Response {
		t.Helper()
		return testutil.Call(t, handler, sourceRequest(project, resource, endpoint)).Want(200)
	}
	inspect := get(testHandler.InspectProjectResourceCode, "inspect").Map()
	if inspect["root_name"] != "Repo" || inspect["current_branch"] != "release/v2" || inspect["default_branch"] != "main" || inspect["availability"] != "accessible" || inspect["resource_id"] != resource {
		t.Errorf("inspect: %v", inspect)
	}
	var tree struct{ Entries []sourceTreeEntry }
	get(testHandler.ListProjectResourceCodeTree, "tree?path=src").JSON(&tree)
	if len(tree.Entries) != 2 || tree.Entries[0].Path != "src/Read Me.md" || tree.Entries[1].Kind != "dir" {
		t.Errorf("tree: %+v", tree)
	}
	file := get(testHandler.GetProjectResourceCodeFile, "file?path="+url.QueryEscape("src/测试 #1.go")+"&ref=feature%2Ftest").Map()
	if file["content"] != "a\nbbbc" || file["line_count"] != float64(2) || file["path"] != "src/测试 #1.go" {
		t.Errorf("file: %v", file)
	}
	var search struct {
		Matches   []sourceTreeEntry
		Truncated bool
	}
	get(testHandler.SearchProjectResourceCode, "search?q=read").JSON(&search)
	if len(search.Matches) != 1 || search.Matches[0].Name != "Read Me.md" || !search.Truncated {
		t.Errorf("search: %+v", search)
	}
	var branches struct{ Branches []map[string]any }
	get(testHandler.ListProjectResourceCodeBranches, "branches").JSON(&branches)
	if len(branches.Branches) != 2 || branches.Branches[0]["is_default"] != true || branches.Branches[1]["is_current"] != true {
		t.Errorf("branches: %v", branches)
	}
	var commits struct{ Commits []map[string]string }
	get(testHandler.ListProjectResourceCodeCommits, "commits?limit=2").JSON(&commits)
	if len(commits.Commits) != 1 || commits.Commits[0]["short_sha"] != "abcdef1" || commits.Commits[0]["author"] != "Lin" {
		t.Errorf("commits: %v", commits)
	}
	var diff struct{ Files []map[string]any }
	get(testHandler.GetProjectResourceCodeDiff, "diff?ref=abcdef1&path=old.go").JSON(&diff)
	if len(diff.Files) != 1 || diff.Files[0]["status"] != "deleted" || diff.Files[0]["patch"] != "@@ -1 +0,0 @@\n-old" {
		t.Errorf("commit diff: %v", diff)
	}
	get(testHandler.GetProjectResourceCodeDiff, "diff?base=main").JSON(&diff)
	if len(diff.Files) != 2 || diff.Files[1]["is_binary"] != true {
		t.Errorf("compare: %v", diff)
	}
}

func TestProjectResourceCodeInstallation(t *testing.T) {
	var revoked atomic.Int32
	sourceGitHubServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "POST /app/installations/912345/access_tokens":
			var scope struct {
				Repositories []string          `json:"repositories"`
				Permissions  map[string]string `json:"permissions"`
			}
			if err := json.NewDecoder(r.Body).Decode(&scope); err != nil || !reflect.DeepEqual(scope.Repositories, []string{"app"}) || !reflect.DeepEqual(scope.Permissions, map[string]string{"contents": "read", "metadata": "read"}) {
				t.Error("expected single-repository read scope")
			}
			writeJSON(w, 201, map[string]string{"token": "temporary-installation"})
		case "GET /repos/Acme/app":
			if r.Header.Get("Authorization") != "Bearer temporary-installation" {
				t.Error("missing installation authorization")
			}
			writeJSON(w, 200, githubRepoInfo{DefaultBranch: "prod"})
		case "GET /repos/Acme/app/contents/file.txt":
			http.Error(w, "private detail", 403)
		case "DELETE /installation/token":
			if r.Header.Get("Authorization") != "Bearer temporary-installation" {
				t.Error("missing revoke authorization")
			}
			revoked.Add(1)
			w.WriteHeader(204)
		default:
			t.Errorf("unexpected GitHub request: %s", r.URL.Path)
			http.NotFound(w, r)
		}
	})
	pem, _ := generateTestRSAKeyPEM(t)
	t.Setenv("GITHUB_APP_ID", "8888")
	t.Setenv("GITHUB_APP_PRIVATE_KEY", string(pem))
	dbfx.Insert(t, "github_installation", testutil.Cols{"workspace_id": testWorkspaceID, "installation_id": 912344, "account_login": "other-owner"})
	dbfx.Insert(t, "github_installation", testutil.Cols{"workspace_id": testWorkspaceID, "installation_id": 912345, "account_login": "acme"})
	project := dbfx.Project(t, "Bound repository")
	resource := sourceResource(t, project, "github_repo", githubRepoRef{URL: "ssh://git@github.com/Acme/app.git"})
	response := testutil.Call(t, testHandler.InspectProjectResourceCode, sourceRequest(project, resource, "inspect")).Want(200)
	if !strings.Contains(response.Header().Get("Cache-Control"), "no-store") || response.Map()["current_branch"] != "prod" {
		t.Error("missing private cache policy or default branch")
	}
	failure := testutil.Call(t, testHandler.GetProjectResourceCodeFile, sourceRequest(project, resource, "file?path=file.txt")).Want(403)
	if failure.Map()["code"] != "remote_auth_required" || strings.Contains(failure.Body.String(), "private detail") {
		t.Error("unexpected upstream error disclosure")
	}
	if revoked.Load() != 2 {
		t.Errorf("expected revocation on success and error, got %d", revoked.Load())
	}
}

func TestProjectResourceCodeFileBoundaries(t *testing.T) {
	sourceGitHubServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/org/repo/contents/binary":
			_, _ = w.Write([]byte(`{"type":"file","size":3,"content":"YQBi","encoding":"base64"}`))
		case "/repos/org/repo/contents/large":
			_, _ = w.Write([]byte(`{"type":"file","size":1048577,"content":"","encoding":"none"}`))
		case "/repos/org/repo/contents/invalid":
			_, _ = w.Write([]byte(`{"type":"file","size":123,"content":"YQ==","encoding":"base64"}`))
		case "/repos/org/repo/contents/redirect":
			http.Redirect(w, r, "/repos/other/hidden", 301)
		case "/repos/org/repo/contents/limited":
			w.Header().Set("X-RateLimit-Remaining", "0")
			w.WriteHeader(403)
		case "/repos/org/repo/contents/missing", "/repos/org/repo":
			http.NotFound(w, r)
		default:
			t.Errorf("unexpected GitHub request: %s", r.URL.Path)
			http.NotFound(w, r)
		}
	})
	project := dbfx.Project(t, "Boundaries")
	resource := sourceResource(t, project, "github_repo", githubRepoRef{URL: "https://github.com/org/repo"})
	for _, tc := range []struct {
		path   string
		status int
		code   string
	}{
		{"binary", 200, "is_binary"}, {"large", 200, "truncated"}, {"invalid", 502, "remote_error"},
		{"redirect", 502, "remote_error"}, {"limited", 429, "rate_limited"}, {"missing", 404, "not_found"},
	} {
		result := testutil.Call(t, testHandler.GetProjectResourceCodeFile, sourceRequest(project, resource, "file?path="+tc.path)).Want(tc.status).Map()
		if tc.status == 200 {
			if result[tc.code] != true || result["content"] != "" {
				t.Errorf("unexpected %s response: %v", tc.path, result)
			}
		} else if result["code"] != tc.code {
			t.Errorf("%s: %v", tc.path, result)
		}
	}
	result := testutil.Call(t, testHandler.InspectProjectResourceCode, sourceRequest(project, resource, "inspect")).Want(403).Map()
	if result["code"] != "remote_auth_required" {
		t.Errorf("missing repository authorization hint: %v", result)
	}
}

func TestProjectResourceCodePagination(t *testing.T) {
	sourceGitHubServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/org/repo":
			writeJSON(w, 200, githubRepoInfo{DefaultBranch: "main"})
		case "/repos/org/repo/branches":
			if r.URL.Query().Get("page") == "2" {
				_, _ = w.Write([]byte(`[{"name":"main"}]`))
				return
			}
			w.Header().Set("Link", `</repos/other/repo/branches?page=2>; rel="next"`)
			_, _ = w.Write([]byte(`[{"name":"abc"}]`))
		case "/repos/org/repo/commits/HEAD":
			if r.URL.Query().Get("page") == "2" {
				_, _ = w.Write([]byte(`{"files":[{"filename":"last.go","previous_filename":"old.go","status":"renamed"}]}`))
				return
			}
			w.Header().Set("Link", `</repos/other/repo/commits/HEAD?page=2>; rel="next"`)
			_, _ = w.Write([]byte(`{"files":[{"filename":"a.go","status":"modified"}]}`))
		default:
			t.Errorf("unexpected GitHub request: %s", r.URL.Path)
			http.NotFound(w, r)
		}
	})
	project := dbfx.Project(t, "Paged source")
	resource := sourceResource(t, project, "github_repo", githubRepoRef{URL: "https://github.com/org/repo"})
	var branches struct{ Branches []map[string]any }
	testutil.Call(t, testHandler.ListProjectResourceCodeBranches, sourceRequest(project, resource, "branches")).Want(200).JSON(&branches)
	if len(branches.Branches) != 2 || branches.Branches[1]["is_current"] != true {
		t.Errorf("incomplete branch list: %v", branches)
	}
	var diff struct{ Files []map[string]any }
	testutil.Call(t, testHandler.GetProjectResourceCodeDiff, sourceRequest(project, resource, "diff?path=old.go")).Want(200).JSON(&diff)
	if len(diff.Files) != 1 || diff.Files[0]["path"] != "last.go" || diff.Files[0]["is_binary"] != false {
		t.Errorf("missing rename in later commit page: %v", diff)
	}
}

func TestProjectResourceCodeGitHubContentSearch(t *testing.T) {
	// 1. Invalid mode or too-short content query returns 400.
	sourceGitHubServer(t, func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("unexpected GitHub request: %s", r.URL.Path)
	})
	project := dbfx.Project(t, "Content search validation")
	resource := sourceResource(t, project, "github_repo", githubRepoRef{URL: "https://github.com/acme/demo"})
	testutil.Call(t, testHandler.SearchProjectResourceCode, sourceRequest(project, resource, "search?q=ab&mode=regex")).Want(400)
	testutil.Call(t, testHandler.SearchProjectResourceCode, sourceRequest(project, resource, "search?q=a&mode=content")).Want(400)
	// Anonymous content search requires GitHub App authorization.
	anonErr := testutil.Call(t, testHandler.SearchProjectResourceCode, sourceRequest(project, resource, "search?q=needle&mode=content")).Want(403).Map()
	if anonErr["code"] != "remote_auth_required" {
		t.Fatalf("expected remote_auth_required, got %v", anonErr)
	}

	// 2. Authenticated content search queries /search/code and flags non-default ref.
	var revoked atomic.Int32
	sourceGitHubServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "POST /app/installations/991001/access_tokens":
			writeJSON(w, 201, map[string]string{"token": "content-search-token"})
		case "GET /repos/acme/demo":
			writeJSON(w, 200, githubRepoInfo{DefaultBranch: "main"})
		case "GET /search/code":
			if r.Header.Get("Accept") != "application/vnd.github.text-match+json" {
				t.Errorf("expected text-match accept header, got %q", r.Header.Get("Accept"))
			}
			q := r.URL.Query().Get("q")
			if !strings.Contains(q, `"hello world"`) || !strings.Contains(q, "repo:acme/demo") {
				t.Errorf("unexpected code search query: %q", q)
			}
			writeJSON(w, 200, map[string]any{
				"total_count":        1,
				"incomplete_results": false,
				"items": []map[string]any{
					{
						"name":       "greet.ts",
						"path":       "src/greet.ts",
						"repository": map[string]string{"full_name": "acme/demo"},
						"text_matches": []map[string]any{
							{
								"fragment": "export function greet() {\n  return 'Hello World';\n}",
								"matches":  []map[string]any{{"text": "Hello World"}},
							},
						},
					},
					{
						"name":       "leak.ts",
						"path":       "src/leak.ts",
						"repository": map[string]string{"full_name": "other/repo"},
					},
				},
			})
		case "DELETE /installation/token":
			revoked.Add(1)
			w.WriteHeader(204)
		default:
			t.Errorf("unexpected GitHub request: %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	})
	pem, _ := generateTestRSAKeyPEM(t)
	t.Setenv("GITHUB_APP_ID", "8888")
	t.Setenv("GITHUB_APP_PRIVATE_KEY", string(pem))
	dbfx.Insert(t, "github_installation", testutil.Cols{"workspace_id": testWorkspaceID, "installation_id": 991001, "account_login": "acme"})

	var res struct {
		Query     string                     `json:"query"`
		Mode      string                     `json:"mode"`
		RefNote   string                     `json:"ref_note"`
		Truncated bool                       `json:"truncated"`
		Matches   []sourceContentSearchMatch `json:"matches"`
	}
	testutil.Call(
		t,
		testHandler.SearchProjectResourceCode,
		sourceRequest(project, resource, "search?q="+url.QueryEscape("hello world")+"&mode=content&ref=feature/branch"),
	).Want(200).JSON(&res)
	if res.Mode != "content" || res.RefNote != "default_branch_only" || len(res.Matches) != 1 {
		t.Fatalf("unexpected content search response: %+v", res)
	}
	if res.Matches[0].Path != "src/greet.ts" || res.Matches[0].Preview != "return 'Hello World';" {
		t.Fatalf("unexpected match: %+v", res.Matches[0])
	}
	if res.Matches[0].MatchStart == nil || *res.Matches[0].MatchStart != 8 || res.Matches[0].MatchEnd == nil || *res.Matches[0].MatchEnd != 19 {
		t.Fatalf("unexpected match span: %+v", res.Matches[0])
	}
	if revoked.Load() != 1 {
		t.Errorf("expected token revocation, got %d", revoked.Load())
	}
}

func TestEscapeGitHubCodeSearchQueryAndUTF16MatchOffsets(t *testing.T) {
	// Backslashes must be escaped BEFORE quotes so a trailing slash cannot escape the closing quote.
	if got := escapeGitHubCodeSearchQuery(`foo\`); got != `"foo\\"` {
		t.Fatalf("escapeGitHubCodeSearchQuery trailing slash = %q, want %q", got, `"foo\\"`)
	}
	if got := escapeGitHubCodeSearchQuery(`a\" repo:other/repo`); got != `"a\\\" repo:other/repo"` {
		t.Fatalf("escapeGitHubCodeSearchQuery slash+quote = %q, want %q", got, `"a\\\" repo:other/repo"`)
	}
	if got := escapeGitHubCodeSearchQuery("line1\nline2\r\x00"); got != `"line1 line2 "` {
		t.Fatalf("escapeGitHubCodeSearchQuery control chars = %q, want %q", got, `"line1 line2 "`)
	}

	// Emoji 🚀 occupies 1 rune in Go but 2 UTF-16 code units in JavaScript.
	line := "  const msg = \"🚀 hello target\";"
	rs, re := findCaseInsensitiveRuneSpan(line, "target")
	preview, ms, me := trimContentPreview(line, rs, re)
	if ms == nil || me == nil {
		t.Fatalf("expected non-nil match offsets for preview %q", preview)
	}
	// Preview after trimming leading spaces: `const msg = "🚀 hello target";`
	// `const msg = "` = 13 UTF-16 units, `🚀` = 2 UTF-16 units, ` hello ` = 7 UTF-16 units => start = 22, end = 28.
	if *ms != 22 || *me != 28 {
		t.Fatalf("expected UTF-16 offsets [22, 28] for %q, got [%d, %d]", preview, *ms, *me)
	}
}
