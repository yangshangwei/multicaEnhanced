package handler

import (
	"github.com/multica-ai/multica/server/internal/iteration"
	"github.com/multica-ai/multica/server/internal/testutil"
	"net/url"
	"testing"
)

func TestIterationListKeysetAndScopeBinding(t *testing.T) {
	h := lifecycleHTTPHandler(t)
	lifecycleHTTPCreate(t, h, "List alpha")
	lifecycleHTTPCreate(t, h, "List beta")
	lifecycleHTTPCreate(t, h, "List gamma")
	var page struct {
		Items []iteration.Iteration `json:"items"`
		Next  *string               `json:"next_cursor"`
	}
	testutil.Call(t, h.ListIterations, lifecycleHTTPRequest("GET", "iterations?limit=1&search=List", "", nil)).Want(200).JSON(&page)
	if len(page.Items) != 1 || page.Next == nil {
		t.Fatalf("first page=%+v", page)
	}
	first := page.Items[0].ID
	cursor := *page.Next
	testutil.Call(t, h.ListIterations, lifecycleHTTPRequest("GET", "iterations?limit=1&search=List&cursor="+url.QueryEscape(cursor), "", nil)).Want(200).JSON(&page)
	if len(page.Items) != 1 || page.Items[0].ID == first {
		t.Fatal("keyset repeated first item")
	}
	testutil.Call(t, h.ListIterations, lifecycleHTTPRequest("GET", "iterations?limit=1&search=other&cursor="+url.QueryEscape(cursor), "", nil)).Want(409)
	lifecycleHTTPCreate(t, h, "List added")
	testutil.Call(t, h.ListIterations, lifecycleHTTPRequest("GET", "iterations?limit=1&search=List&cursor="+url.QueryEscape(cursor), "", nil)).Want(409)
	testutil.Call(t, h.ListIterations, lifecycleHTTPRequest("GET", "iterations?from=2026-02-30", "", nil)).Want(400)
	testutil.Call(t, h.ListIterations, lifecycleHTTPRequest("GET", "iterations?status=mystery", "", nil)).Want(400)
}

func TestIterationListProjectScopeUsesCurrentTaskAssignments(t *testing.T) {
	h := lifecycleHTTPHandler(t)
	projectA := dbfx.Project(t, "Iteration list project A")
	projectB := dbfx.Project(t, "Iteration list project B")
	first := lifecycleHTTPCreate(t, h, "Project scope first")
	second := lifecycleHTTPCreate(t, h, "Project scope second")
	other := lifecycleHTTPCreate(t, h, "Project scope other")
	dbfx.Issue(t, "Project A first task", testutil.Cols{"project_id": projectA, "current_iteration_id": first})
	dbfx.Issue(t, "Project A second task", testutil.Cols{"project_id": projectA, "current_iteration_id": second})
	dbfx.Issue(t, "Project B task", testutil.Cols{"project_id": projectB, "current_iteration_id": other})
	dbfx.Issue(t, "Project A unplanned task", testutil.Cols{"project_id": projectA})

	var page struct {
		Items []iteration.Iteration `json:"items"`
	}
	testutil.Call(t, h.ListIterations, lifecycleHTTPRequest("GET", "iterations?project_id="+projectA, "", nil)).Want(200).JSON(&page)
	if len(page.Items) != 2 || page.Items[0].ID == page.Items[1].ID {
		t.Fatalf("project-scoped iterations = %+v, want the two assigned project iterations", page.Items)
	}
	for _, item := range page.Items {
		if item.ID != first && item.ID != second {
			t.Fatalf("project-scoped iterations included unrelated iteration %s", item.ID)
		}
	}
	testutil.Call(t, h.ListIterations, lifecycleHTTPRequest("GET", "iterations?project_id=not-a-uuid", "", nil)).Want(400)
	testutil.Call(t, h.ListIterations, lifecycleHTTPRequest("GET", "iterations?project_id="+projectA+"&project_id="+projectB, "", nil)).Want(400)
}
