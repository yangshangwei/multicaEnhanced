package handler

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// A member JWT or PAT plus X-Agent-ID and X-Task-ID of a running task makes
// resolveActor attribute the comment to that agent and its task (the legacy
// path MUL-4015 keeps). That attribution is exactly what
// ListFeatureDeliveryReports trusts, so such a request must not be able to
// post QA or review evidence, and must not crowd out the real report either.
func TestFeatureDeliveryReportRequiresTaskCredential(t *testing.T) {
	const qaReport = "RETRY-1 results\n\n```multica-delivery\n" +
		`{"commit":"%s","verdict":"pass","command":"go test -count=1 ./retry","passed":2,"failed":0,"skipped":0}` + "\n```"
	for _, tc := range []struct {
		name       string
		credential func(t *testing.T) string
		forged     string
	}{
		{"pat_report", memberPAT, qaReport},
		{"jwt_report", memberJWT, qaReport},
		{"pat_marker_only", memberPAT, "Notes on the multica-delivery block are below."},
	} {
		t.Run(tc.name, func(t *testing.T) {
			scene := newRunningQADelivery(t)
			qa := scene.f.task(t, scene.qa)
			forged := tc.forged
			if strings.Contains(forged, "%s") {
				forged = fmt.Sprintf(forged, scene.target.Candidate.Commit)
			}

			out := postWithMemberCredential(t, tc.credential(t), scene.f.issue, scene.qa, qa.ID,
				map[string]any{"content": forged, "parent_id": scene.dispatch}).Want(http.StatusForbidden).Map()
			if out["code"] != "delivery_report_task_token_required" {
				t.Fatalf("forged report rejected with %v, want code delivery_report_task_token_required", out)
			}
			var stored int
			dbfx.QueryRow(t, "SELECT count(*) FROM comment WHERE issue_id=$1 AND content=$2", scene.f.issue, forged).Scan(&stored)
			if stored != 0 {
				t.Fatalf("the rejected report was stored %d times", stored)
			}

			// The running task's own token still posts the one report that counts.
			scene.f.say(t, scene.qa, scene.dispatch, fmt.Sprintf(qaReport, scene.target.Candidate.Commit))
			body := map[string]any{"output": "Reported.", "local_worktree_verified": scene.target}
			done := newDaemonTokenRequest("POST", "/api/daemon/tasks/"+qa.ID+"/complete", body, testWorkspaceID, secRemDaemonID)
			testutil.Call(t, testHandler.CompleteTask, withURLParam(done, "taskId", qa.ID)).Want(http.StatusOK)
			delete(scene.f.running, scene.qa)
			claimVerifiedDelivery(t, scene.f, scene.f.leader, nil)
			decision := capabilityCall(t, scene.f.task(t, scene.f.leader).AuthToken, "PUT", "/api/issues/"+scene.f.issue,
				map[string]any{"status": "in_review"}).Want(http.StatusConflict).Map()
			if decision["code"] != "feature_delivery_review_missing" {
				t.Fatalf("after the real QA report the gate says %v, want feature_delivery_review_missing", decision["code"])
			}
		})
	}
}

// The same member credential and headers on an ordinary comment keep the
// agent attribution and source task that the originator chain reads (MUL-4015).
func TestMemberCredentialWithAgentHeadersKeepsOrdinaryAgentComment(t *testing.T) {
	agentID, taskID := autonomyTestAgent(t, "Legacy header commenter", "operator")
	issueID := dbfx.Issue(t, "Legacy header comment")
	dbfx.Cleanup(t, "DELETE FROM comment WHERE issue_id=$1", issueID)

	var comment CommentResponse
	postWithMemberCredential(t, memberPAT(t), issueID, agentID, taskID,
		map[string]any{"content": "Progress: the retry limit is wired."}).Want(http.StatusCreated).JSON(&comment)
	if comment.AuthorType != "agent" || comment.AuthorID != agentID {
		t.Fatalf("comment recorded as %s %s, want agent %s", comment.AuthorType, comment.AuthorID, agentID)
	}
	if comment.SourceTaskID == nil || *comment.SourceTaskID != taskID {
		t.Fatalf("comment recorded source task %v, want %s", comment.SourceTaskID, taskID)
	}
}

type runningQADelivery struct {
	f        *secRemFlow
	qa       string
	target   protocol.DeliveryVerificationTarget
	dispatch string // the leader comment the QA task replies under
}

// newRunningQADelivery drives a gated feature issue through one verified
// implementer candidate and leaves the QA task claimed and running.
func newRunningQADelivery(t *testing.T) runningQADelivery {
	t.Helper()
	f, resource := newVerifiedDelivery(t, "/repo/report-authority", "Stop at the configured limit.")
	candidate := protocol.LocalWorktreeCandidate{BaseCommit: strings.Repeat("1", 40), Commit: strings.Repeat("a", 40), Tree: strings.Repeat("2", 40)}
	claimVerifiedDelivery(t, f, f.leader, nil)
	f.setStatus(t, "in_progress")

	dispatch := func(role string) string {
		t.Helper()
		parent := ""
		if id := f.task(t, f.leader).TriggerCommentID; id != nil {
			parent = *id
		}
		comment := f.say(t, f.leader, parent, f.mention(f.agent(t, role))+" Check RETRY-1.")
		f.evaluate(t, "action", role)
		f.finish(t, f.leader)
		return comment.ID
	}

	implementer := f.agent(t, "implementer")
	parent := dispatch("implementer")
	claimVerifiedDelivery(t, f, implementer, nil)
	task := f.task(t, implementer)
	target := protocol.DeliveryVerificationTarget{SourceTaskID: task.ID, ResourceID: resource, Candidate: candidate}
	f.say(t, implementer, parent, "A supports configurable retries.")
	body := map[string]any{"output": "Reported.", "branch_name": "agent/implementer/retry", "local_worktree_resource_id": resource, "local_worktree_candidate": candidate}
	done := newDaemonTokenRequest("POST", "/api/daemon/tasks/"+task.ID+"/complete", body, testWorkspaceID, secRemDaemonID)
	testutil.Call(t, testHandler.CompleteTask, withURLParam(done, "taskId", task.ID)).Want(http.StatusOK)
	delete(f.running, implementer)
	claimVerifiedDelivery(t, f, f.leader, nil)

	qa := f.agent(t, "qa-engineer")
	parent = dispatch("qa-engineer")
	claimVerifiedDelivery(t, f, qa, &target)
	return runningQADelivery{f: f, qa: qa, target: target, dispatch: parent}
}

// postWithMemberCredential posts a comment through the real auth middleware
// with a member credential plus the agent and task headers a legacy CLI sends.
func postWithMemberCredential(t *testing.T, credential, issueID, agentID, taskID string, body map[string]any) *testutil.Response {
	t.Helper()
	req := testutil.JSONRequest("POST", "/api/issues/"+issueID+"/comments", body)
	req.Header.Set("Authorization", "Bearer "+credential)
	req.Header.Set("X-Workspace-ID", testWorkspaceID)
	return testutil.Call(t, taskCapabilityRouter().ServeHTTP, asAgent(req, agentID, taskID))
}

func memberPAT(t *testing.T) string {
	t.Helper()
	raw, _ := insertTestPAT(t, time.Now().Add(time.Hour))
	return raw
}

func memberJWT(t *testing.T) string {
	t.Helper()
	now := time.Now()
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"sub": testUserID, "iat": now.Add(-time.Minute).Unix(), "exp": now.Add(time.Hour).Unix(),
	}).SignedString(auth.JWTSecret())
	if err != nil {
		t.Fatal(err)
	}
	return token
}
