package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestAppendIssueTableSearchFilter(t *testing.T) {
	for _, tc := range []struct {
		name  string
		query string
		want  []any
	}{
		{name: "empty"},
		{name: "whitespace", query: " \t\n "},
		{name: "partial number", query: "479", want: []any{"%479%", "mul", "%479%"}},
		{name: "mixed identifier", query: " mUl-4797 ", want: []any{"%mul-4797%", "mul", "%mul-4797%"}},
		{name: "title words", query: " Release  Train ", want: []any{"%release%", "%train%", "mul", "%release  train%"}},
		{name: "literal operators", query: `A%_\B`, want: []any{`%a\%\_\\b%`, "mul", `%a\%\_\\b%`}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var args []any
			addArg := func(value any) string {
				args = append(args, value)
				return "$" + strconv.Itoa(len(args))
			}
			where := appendIssueTableSearchFilter([]string{"authorized"}, addArg, tc.query, "MUL")
			if !reflect.DeepEqual(args, tc.want) {
				t.Fatalf("bound search arguments = %#v, want %#v", args, tc.want)
			}
			if len(tc.want) == 0 {
				if !reflect.DeepEqual(where, []string{"authorized"}) {
					t.Fatalf("empty search changed membership: %v", where)
				}
				return
			}
			if len(where) != 2 || !strings.Contains(where[1], "i.number::text") || strings.Contains(where[1], "i.number =") {
				t.Fatalf("search lacks a visible-identifier substring predicate: %v", where)
			}
		})
	}
}

func newIssueSearchFixture(t *testing.T, prefix, name string) *testutil.Fixture {
	t.Helper()
	workspaceID := dbfx.Insert(t, "workspace", testutil.Cols{
		"name": name, "slug": fmt.Sprintf("issue-search-%d", time.Now().UnixNano()), "issue_prefix": prefix,
	})
	dbfx.Insert(t, "member", testutil.Cols{"workspace_id": workspaceID, "user_id": testUserID, "role": "owner"})
	return testutil.New(testPool, workspaceID, testUserID)
}

func issueSearchRequest(fixture *testutil.Fixture, method, path string, body any) *http.Request {
	req := newRequest(method, path, body)
	req.Header.Set("X-Workspace-ID", fixture.WorkspaceID)
	return req
}

func issueSearchRows(t *testing.T, h *Handler, fixture *testutil.Fixture, query issueTableQuerySpec, page issueTablePageRequest) issueTableRowsResponse {
	t.Helper()
	var response issueTableRowsResponse
	testutil.Call(t, h.ListIssueTableRows, issueSearchRequest(fixture, http.MethodPost, "/api/issues/table/rows", issueTableRowsRequest{
		Query: query, Group: issueTableGroupSpec{Kind: "none"}, Page: page,
	})).Want(http.StatusOK).JSON(&response)
	return response
}

func TestIssueTableSearchLiteralFields(t *testing.T) {
	fixture := newIssueSearchFixture(t, "MUL", "Search workspace")
	first := fixture.Issue(t, "Repair session retry", testutil.Cols{"number": 4797})
	second := fixture.Issue(t, "Improve budget summary", testutil.Cols{"number": 2479})
	other := fixture.Issue(t, "Unrelated task", testutil.Cols{"number": 4700})
	chinese := fixture.Issue(t, "修复登录失败后的重试策略", testutil.Cols{"number": 5001})
	words := fixture.Issue(t, "Release the next Train", testutil.Cols{"number": 5002})
	percent := fixture.Issue(t, "Keep 100% coverage", testutil.Cols{"number": 5003})
	underscore := fixture.Issue(t, "Keep snake_case", testutil.Cols{"number": 5004})
	backslash := fixture.Issue(t, `Keep path\name`, testutil.Cols{"number": 5005})
	description := fixture.Issue(t, "Only description mentions the phrase", testutil.Cols{"number": 5006, "description": "description-only-token"})
	foreign := newIssueSearchFixture(t, "MUL", "Foreign search workspace")
	foreign.Issue(t, "Foreign task", testutil.Cols{"number": 1479})

	for _, tc := range []struct {
		name  string
		query string
		want  []string
	}{
		{name: "numeric substring", query: "479", want: []string{first, second}},
		{name: "full identifier", query: " mUl-4797 ", want: []string{first}},
		{name: "prefix fragment", query: "UL-47", want: []string{first, other}},
		{name: "prefix only", query: "mul-", want: []string{first, second, other, chinese, words, percent, underscore, backslash, description}},
		{name: "wrong prefix", query: "WRONG-4797"},
		{name: "Chinese title", query: " 登录 ", want: []string{chinese}},
		{name: "unordered title words", query: "TRAIN Release", want: []string{words}},
		{name: "percent is literal", query: "%", want: []string{percent}},
		{name: "underscore is literal", query: "_", want: []string{underscore}},
		{name: "backslash is literal", query: `\`, want: []string{backslash}},
		{name: "description is excluded", query: "description-only-token"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			query := issueTableQuerySpec{Scope: issueTableScope{Kind: "workspace"}, Search: tc.query, Sort: issueTableSortRequest{Field: "position", Direction: "asc"}}
			rows := issueSearchRows(t, testHandler, fixture, query, issueTablePageRequest{Limit: 100})
			got := make([]string, 0, len(rows.Rows))
			for _, row := range rows.Rows {
				got = append(got, row.Issue.ID)
			}
			var list struct {
				Issues []IssueResponse `json:"issues"`
				Total  int64           `json:"total"`
			}
			testutil.Call(t, testHandler.ListIssues, issueSearchRequest(fixture, http.MethodGet, "/api/issues?limit=100&q="+url.QueryEscape(tc.query), nil)).Want(http.StatusOK).JSON(&list)
			listed := make([]string, 0, len(list.Issues))
			for _, issue := range list.Issues {
				listed = append(listed, issue.ID)
			}
			sort.Strings(tc.want)
			sort.Strings(got)
			sort.Strings(listed)
			if fmt.Sprint(got) != fmt.Sprint(tc.want) || rows.Total != int64(len(tc.want)) {
				t.Fatalf("canonical search %q: ids=%v total=%d, want ids=%v total=%d", tc.query, got, rows.Total, tc.want, len(tc.want))
			}
			if fmt.Sprint(listed) != fmt.Sprint(tc.want) || list.Total != int64(len(tc.want)) {
				t.Fatalf("ordinary search %q: ids=%v total=%d, want ids=%v total=%d", tc.query, listed, list.Total, tc.want, len(tc.want))
			}
		})
	}

	legacy := newIssueSearchFixture(t, "", "Legacy workspace")
	legacyID := legacy.Issue(t, "Legacy identifier", testutil.Cols{"number": 4797})
	rows := issueSearchRows(t, testHandler, legacy, issueTableQuerySpec{Scope: issueTableScope{Kind: "workspace"}, Search: "leg-479", Sort: issueTableSortRequest{Field: "position", Direction: "asc"}}, issueTablePageRequest{Limit: 100})
	if rows.Total != 1 || rows.Rows[0].Issue.ID != legacyID || rows.Rows[0].Issue.Identifier != "LEG-4797" {
		t.Fatalf("legacy effective identifier did not match response: %#v", rows)
	}
}

func TestIssueTableSearchScopesAndPagination(t *testing.T) {
	fixture := newIssueSearchFixture(t, "MUL", "Search scope workspace")
	otherUser := fixture.Insert(t, "user", testutil.Cols{"name": "Other search member", "email": fmt.Sprintf("search-%d@example.com", time.Now().UnixNano())})
	fixture.Insert(t, "member", testutil.Cols{"workspace_id": fixture.WorkspaceID, "user_id": otherUser, "role": "member"})
	assigned := fixture.Issue(t, "Assigned retry", testutil.Cols{"number": 4797, "position": 1, "status": "todo", "creator_id": otherUser, "assignee_type": "member", "assignee_id": testUserID})
	created := fixture.Issue(t, "Created summary", testutil.Cols{"number": 2479, "position": 2, "status": "in_progress", "assignee_type": "member", "assignee_id": otherUser})
	unrelated := fixture.Issue(t, "Other member's task", testutil.Cols{"number": 4794, "position": 3, "status": "in_progress", "creator_id": otherUser, "assignee_type": "member", "assignee_id": otherUser})
	fixture.Issue(t, "Outside searched membership", testutil.Cols{"number": 4700, "position": 4})
	query := issueTableQuerySpec{Scope: issueTableScope{Kind: "workspace"}, Search: "479", Sort: issueTableSortRequest{Field: "position", Direction: "asc"}}
	first := issueSearchRows(t, testHandler, fixture, query, issueTablePageRequest{Limit: 1})
	if first.Total != 3 || len(first.Rows) != 1 || first.NextCursor == nil {
		t.Fatalf("searched head is not a paged three-task window: %#v", first)
	}
	seen := []string{first.Rows[0].Issue.ID}
	for cursor := first.NextCursor; cursor != nil; {
		page := issueSearchRows(t, testHandler, fixture, query, issueTablePageRequest{Limit: 1, Cursor: cursor})
		if page.Total != 0 || len(page.Rows) != 1 {
			t.Fatalf("searched continuation has unexpected membership: %#v", page)
		}
		seen = append(seen, page.Rows[0].Issue.ID)
		if len(seen) > 3 {
			t.Fatal("search pagination did not terminate")
		}
		cursor = page.NextCursor
	}
	if !reflect.DeepEqual(seen, []string{assigned, created, unrelated}) {
		t.Fatalf("paged searched IDs=%v", seen)
	}

	for _, tc := range []struct {
		relation string
		want     []string
	}{{"assigned", []string{assigned}}, {"created", []string{created}}, {"any", []string{assigned, created}}} {
		my := query
		my.Scope = issueTableScope{Kind: "my", Relation: tc.relation}
		rows := issueSearchRows(t, testHandler, fixture, my, issueTablePageRequest{Limit: 100})
		got := make([]string, 0, len(rows.Rows))
		for _, row := range rows.Rows {
			got = append(got, row.Issue.ID)
		}
		if !reflect.DeepEqual(got, tc.want) || rows.Total != int64(len(tc.want)) {
			t.Fatalf("My Issues %s IDs=%v total=%d, want %v", tc.relation, got, rows.Total, tc.want)
		}
	}
	filtered := query
	filtered.Filters.Statuses = []string{"todo"}
	rows := issueSearchRows(t, testHandler, fixture, filtered, issueTablePageRequest{Limit: 100})
	if rows.Total != 1 || len(rows.Rows) != 1 || rows.Rows[0].Issue.ID != assigned {
		t.Fatalf("status did not intersect search: %#v", rows)
	}
	var groups issueTableGroupsResponse
	testutil.Call(t, testHandler.ListIssueTableGroups, issueSearchRequest(fixture, http.MethodPost, "/api/issues/table/groups", issueTableGroupsRequest{Query: query, Group: issueTableGroupSpec{Kind: "status"}, Page: issueTablePageRequest{Limit: 100}})).Want(http.StatusOK).JSON(&groups)
	counts := map[string]int64{}
	for _, group := range groups.Groups {
		counts[group.Value.Status] = group.Count
	}
	if groups.Total != 3 || counts["todo"] != 1 || counts["in_progress"] != 2 {
		t.Fatalf("searched groups do not share membership: %#v", groups)
	}
	lookupCalls := 0
	h := *testHandler
	h.TxStarter = issueSearchPrefixTxStarter{inner: testHandler.TxStarter, lookups: &lookupCalls}
	var facets issueTableFacetsResponse
	testutil.Call(t, h.ListIssueTableFacets, issueSearchRequest(fixture, http.MethodPost, "/api/issues/table/facets", issueTableFacetsRequest{Query: filtered, Facets: []issueTableFacetSpec{{Kind: "status"}, {Kind: "priority"}}})).Want(http.StatusOK).JSON(&facets)
	if facets.Total != 1 || lookupCalls != 1 {
		t.Fatalf("facet search total=%d prefix reads=%d, want 1/1", facets.Total, lookupCalls)
	}
	statusCounts := map[string]int64{}
	for _, facet := range facets.Facets {
		if facet.Kind == "status" {
			for _, value := range facet.Values {
				statusCounts[value.Key] = value.Count
			}
		}
	}
	if statusCounts["todo"] != 1 || statusCounts["in_progress"] != 2 {
		t.Fatalf("status facet removed search membership: %#v", facets)
	}
}

type issueSearchPrefixTxStarter struct {
	inner       txStarter
	lookups     *int
	lookupError error
	afterLookup func()
}

func (starter issueSearchPrefixTxStarter) Begin(ctx context.Context) (pgx.Tx, error) {
	tx, err := starter.inner.Begin(ctx)
	if err != nil {
		return nil, err
	}
	return &issueSearchPrefixTx{Tx: tx, starter: starter}, nil
}

type issueSearchPrefixTx struct {
	pgx.Tx
	starter issueSearchPrefixTxStarter
}

func (tx *issueSearchPrefixTx) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row {
	if strings.Contains(sql, "name: GetWorkspace :one") {
		*tx.starter.lookups++
		if tx.starter.lookupError != nil {
			return issueSearchFailedRow{tx.starter.lookupError}
		}
		return issueSearchPrefixRow{Row: tx.Tx.QueryRow(ctx, sql, args...), afterLookup: tx.starter.afterLookup}
	}
	return tx.Tx.QueryRow(ctx, sql, args...)
}

type issueSearchFailedRow struct{ err error }

func (row issueSearchFailedRow) Scan(...any) error { return row.err }

type issueSearchPrefixRow struct {
	pgx.Row
	afterLookup func()
}

func (row issueSearchPrefixRow) Scan(dest ...any) error {
	if err := row.Row.Scan(dest...); err != nil {
		return err
	}
	if row.afterLookup != nil {
		row.afterLookup()
	}
	return nil
}

func TestIssueTableSearchUsesSnapshotPrefix(t *testing.T) {
	fixture := newIssueSearchFixture(t, "MUL", "Snapshot search workspace")
	issueID := fixture.Issue(t, "Snapshot identity", testutil.Cols{"number": 4797})
	lookupCalls := 0
	h := *testHandler
	h.TxStarter = issueSearchPrefixTxStarter{inner: testHandler.TxStarter, lookups: &lookupCalls, afterLookup: func() {
		fixture.Exec(t, "UPDATE workspace SET issue_prefix = 'NEW' WHERE id = $1", fixture.WorkspaceID)
	}}
	rows := issueSearchRows(t, &h, fixture, issueTableQuerySpec{Scope: issueTableScope{Kind: "workspace"}, Search: "mul-47", Sort: issueTableSortRequest{Field: "position", Direction: "asc"}}, issueTablePageRequest{Limit: 100})
	if lookupCalls != 1 || rows.Total != 1 || len(rows.Rows) != 1 || rows.Rows[0].Issue.ID != issueID || rows.Rows[0].Issue.Identifier != "MUL-4797" {
		t.Fatalf("searched response changed its snapshot identifier: reads=%d response=%#v", lookupCalls, rows)
	}
}

func TestIssueTableSearchPrefixLookupFailure(t *testing.T) {
	fixture := newIssueSearchFixture(t, "MUL", "Search lookup workspace")
	lookupCalls := 0
	h := *testHandler
	h.TxStarter = issueSearchPrefixTxStarter{inner: testHandler.TxStarter, lookups: &lookupCalls, lookupError: errors.New("synthetic workspace read failure")}
	request := issueTableRowsRequest{Query: issueTableQuerySpec{Scope: issueTableScope{Kind: "workspace"}, Search: "479"}, Group: issueTableGroupSpec{Kind: "none"}, Page: issueTablePageRequest{Limit: 100}}
	testutil.Call(t, h.ListIssueTableRows, issueSearchRequest(fixture, http.MethodPost, "/api/issues/table/rows", request)).Want(http.StatusInternalServerError)
	if lookupCalls != 1 {
		t.Fatalf("searched prefix reads=%d, want 1", lookupCalls)
	}
	lookupCalls = 0
	request.Query.Search = ""
	testutil.Call(t, h.ListIssueTableRows, issueSearchRequest(fixture, http.MethodPost, "/api/issues/table/rows", request)).Want(http.StatusOK)
	if lookupCalls != 0 {
		t.Fatalf("unsearched window introduced %d authoritative prefix reads", lookupCalls)
	}
}
