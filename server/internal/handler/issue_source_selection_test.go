package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func TestIssueSourceSelection(t *testing.T) {
	project := dbfx.Project(t, "Source navigation")
	f := newTaskCodeReviewFixture(t)
	dbfx.Exec(t, "UPDATE issue SET project_id = $1 WHERE id = $2", project, f.issueID)
	get := func() map[string]string {
		req := testutil.WithURLParams(newRequest(http.MethodGet, "/api/issues/"+f.issueID+"/source-selection", nil), "id", f.issueID)
		var hint map[string]string
		testutil.Call(t, testHandler.GetIssueSourceSelection, req).Want(http.StatusOK).JSON(&hint)
		return hint
	}
	f.report(t, protocol.TaskCodeReviewReport{
		ExecutionMode:   protocol.CodeReviewExecutionModeInPlace,
		AttributionMode: protocol.CodeReviewAttributionInPlaceWindowNetDiff,
		SnapshotSeq:     1, TotalFiles: 3,
		Files: []protocol.TaskCodeReviewFileReport{
			{Path: "old.ts", Status: "deleted"},
			{Path: "icon.png", Status: "added", IsBinary: true},
			{RepoPath: "apps/backend", Path: "main.go", Status: "modified"},
		},
	}).Want(http.StatusOK)
	sourceResource(t, project, "local_directory", localDirectoryRef{DaemonID: "another-machine", LocalPath: "/other"})
	if hint := get(); hint != nil {
		t.Fatal("expected no hint for an unrelated device")
	}
	resource := sourceResource(t, project, "local_directory", localDirectoryRef{DaemonID: f.daemonID, LocalPath: "/work"})
	hint := get()
	if hint["resource_id"] != resource || hint["repo_path"] != "apps/backend" || hint["path"] != "main.go" || hint["ref"] != "" {
		t.Fatalf("unexpected review selection: %v", hint)
	}
	dbfx.Exec(t, "UPDATE agent_task_queue SET work_dir = '/previous' WHERE id = $1", f.taskID)
	if get() != nil {
		t.Fatal("expected no hint after changing the configured directory")
	}
}
