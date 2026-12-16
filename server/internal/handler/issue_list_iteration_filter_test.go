package handler

import (
	"fmt"
	"net/url"
	"sort"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// The iteration picker lists unplanned open work through include_no_iteration;
// the facet must apply before LIMIT and COUNT and compose with the status
// category facet the picker sends alongside it.
func TestListIssues_IncludeNoIterationIsServerSide(t *testing.T) {
	token := fmt.Sprintf("no-iteration-%d", time.Now().UnixNano())
	metadata := fmt.Sprintf(`{"no_iteration_test":%q}`, token)
	planned := dbfx.Insert(t, "iteration", testutil.Cols{"workspace_id": testWorkspaceID, "name": token, "timezone": "UTC", "start_date": "2026-10-15", "end_date": "2026-10-28", "created_by": testUserID})
	unplannedTodo := dbfx.Issue(t, "Unplanned todo", testutil.Cols{"metadata": metadata})
	unplannedDone := dbfx.Issue(t, "Unplanned done", testutil.Cols{"metadata": metadata, "status": "done"})
	dbfx.Issue(t, "Planned todo", testutil.Cols{"metadata": metadata, "current_iteration_id": planned})
	dbfx.Issue(t, "Untriaged todo", testutil.Cols{"metadata": metadata, "admission_status": "pending"})

	list := func(query string) ([]string, int64) {
		t.Helper()
		var out struct {
			Issues []IssueResponse `json:"issues"`
			Total  int64           `json:"total"`
		}
		path := "/api/issues?metadata=" + url.QueryEscape(metadata) + query
		testutil.Call(t, testHandler.ListIssues, newRequest("GET", path, nil)).Want(200).JSON(&out)
		ids := make([]string, 0, len(out.Issues))
		for _, issue := range out.Issues {
			ids = append(ids, issue.ID)
		}
		sort.Strings(ids)
		return ids, out.Total
	}
	for _, tc := range []struct {
		query string
		want  []string
	}{
		{"&include_no_iteration=true", []string{unplannedTodo, unplannedDone}},
		{"&include_no_iteration=true&status_categories=backlog,todo,in_progress,in_review,blocked", []string{unplannedTodo}},
		// One row per page must still count every unplanned match.
		{"&include_no_iteration=true&limit=1", nil},
	} {
		got, total := list(tc.query)
		if tc.want == nil {
			if len(got) != 1 || total != 2 {
				t.Fatalf("query %q returned %d rows with total %d, want 1 row of total 2", tc.query, len(got), total)
			}
			continue
		}
		sort.Strings(tc.want)
		if fmt.Sprint(got) != fmt.Sprint(tc.want) || total != int64(len(tc.want)) {
			t.Fatalf("query %q ids = %v (total %d), want %v", tc.query, got, total, tc.want)
		}
	}
}

func TestListIssues_IterationIDsAreServerSide(t *testing.T) {
	token := fmt.Sprintf("iteration-scope-%d", time.Now().UnixNano())
	metadata := fmt.Sprintf(`{"iteration_scope_test":%q}`, token)
	first := dbfx.Insert(t, "iteration", testutil.Cols{"workspace_id": testWorkspaceID, "name": token + " first", "timezone": "UTC", "start_date": "2026-10-15", "end_date": "2026-10-28", "created_by": testUserID})
	second := dbfx.Insert(t, "iteration", testutil.Cols{"workspace_id": testWorkspaceID, "name": token + " second", "timezone": "UTC", "start_date": "2026-10-29", "end_date": "2026-11-11", "created_by": testUserID})
	other := dbfx.Insert(t, "iteration", testutil.Cols{"workspace_id": testWorkspaceID, "name": token + " other", "timezone": "UTC", "start_date": "2026-11-12", "end_date": "2026-11-25", "created_by": testUserID})
	firstIssue := dbfx.Issue(t, "First iteration task", testutil.Cols{"metadata": metadata, "current_iteration_id": first})
	secondIssue := dbfx.Issue(t, "Second iteration task", testutil.Cols{"metadata": metadata, "current_iteration_id": second})
	unplannedIssue := dbfx.Issue(t, "Unplanned iteration task", testutil.Cols{"metadata": metadata})
	dbfx.Issue(t, "Other iteration task", testutil.Cols{"metadata": metadata, "current_iteration_id": other})
	dbfx.Issue(t, "Pending iteration task", testutil.Cols{"metadata": metadata, "current_iteration_id": first, "admission_status": "pending"})
	dbfx.Cleanup(t, "DELETE FROM issue WHERE metadata @> $1::jsonb", metadata)
	dbfx.Cleanup(t, "DELETE FROM iteration WHERE id = ANY($1::uuid[])", []string{first, second, other})

	list := func(query string) ([]string, int64) {
		t.Helper()
		var out struct {
			Issues []IssueResponse `json:"issues"`
			Total  int64           `json:"total"`
		}
		path := "/api/issues?metadata=" + url.QueryEscape(metadata) + query
		testutil.Call(t, testHandler.ListIssues, newRequest("GET", path, nil)).Want(200).JSON(&out)
		ids := make([]string, 0, len(out.Issues))
		for _, issue := range out.Issues {
			ids = append(ids, issue.ID)
		}
		sort.Strings(ids)
		return ids, out.Total
	}

	for _, tc := range []struct {
		query string
		want  []string
	}{
		{"&iteration_ids=" + first + "," + second, []string{firstIssue, secondIssue}},
		{"&iteration_ids=" + first + "&include_no_iteration=true", []string{firstIssue, unplannedIssue}},
		{"&iteration_ids=&include_no_iteration=true", []string{unplannedIssue}},
		{"&iteration_ids=", []string{}},
	} {
		got, total := list(tc.query)
		sort.Strings(tc.want)
		if fmt.Sprint(got) != fmt.Sprint(tc.want) || total != int64(len(tc.want)) {
			t.Fatalf("query %q ids = %v (total %d), want %v", tc.query, got, total, tc.want)
		}
	}

	got, total := list("&iteration_ids=" + first + "," + second + "&include_no_iteration=true&limit=1")
	if len(got) != 1 || total != 3 {
		t.Fatalf("paged iteration scope returned %d rows with total %d, want 1 row of total 3", len(got), total)
	}
}
