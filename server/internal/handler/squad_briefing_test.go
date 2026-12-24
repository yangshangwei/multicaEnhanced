package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestSquadOperatingProtocolChecksDelegationReceipts(t *testing.T) {
	for _, ownsStatus := range []bool{true, false} {
		compact := strings.Join(strings.Fields(squadOperatingProtocolFor(ownsStatus)), " ")
		for _, want := range []string{
			"--output json",
			"trigger_outcomes",
			"target_type",
			"target_id",
			"exact UUID from the live roster",
			"queued",
			"coalesced",
			"deferred",
			"not proof that work started or completed",
			"blocked, missing, malformed, unknown, or contradictory",
			"record `failed`",
			"handled subset",
			"Do not repost",
			"first check whether the comment was saved",
			"reading that comment cannot recover its original dispatch receipt",
			"--idempotency-key <key>",
			"delegation_receipt",
			"multica issue comment receipt <issue-id> <key>",
			"same agent and originator with current authority",
			"missing receipt never permits a new key",
			"never completion",
			"explicit agent/squad mentions only",
			"empty target list does not guarantee implicit follow-up routing",
			"runtime_observation",
			"not current availability",
			"offline runtime may queue work to wait",
			"unbound/unusable runtimes are refused",
			"Recovery never recomputes the historical observation",
			"executing_squad_id",
			"receipt checked and evaluation recorded",
		} {
			if !strings.Contains(compact, want) {
				t.Errorf("owns_status=%v: missing receipt contract %q", ownsStatus, want)
			}
		}
	}
}

// TestSquadOperatingProtocolRecordsAgainstTheTurnsIssue locks the recording
// contract the protocol teaches (MUL-6622 / GH #7487): record against the issue
// this turn runs on — squad assignment of that issue is irrelevant — and, when
// the call fails, leave a trace WITHOUT breaking one-comment-per-turn. The
// conditional matters: on the `action` path a delegation comment already exists,
// so an unconditional "post a comment on failure" would demand a second one.
func TestSquadOperatingProtocolRecordsAgainstTheTurnsIssue(t *testing.T) {
	for _, ownsStatus := range []bool{true, false} {
		compact := strings.Join(strings.Fields(squadOperatingProtocolFor(ownsStatus)), " ")
		for _, want := range []string{
			"Record it against the issue THIS turn is running on",
			"It does not need to be assigned to your squad",
			"without breaking the one-comment-per-turn rule",
			"ONLY if you have not already commented this turn",
			"do not add a second one",
			"never post a second comment just to report the error",
		} {
			if !strings.Contains(compact, want) {
				t.Errorf("owns_status=%v: expected squad operating protocol to contain %q\n--- protocol ---\n%s",
					ownsStatus, want, compact)
			}
		}
	}
}

// TestSquadOperatingProtocolOwnsParentStatus locks the parent-issue status
// contract: first dispatch moves todo→in_progress and stays there; only a
// later confirmation of overall completion may advance to in_review; done is
// left to humans / integrations.
func TestSquadOperatingProtocolOwnsParentStatus(t *testing.T) {
	protocol := squadOperatingProtocolFor(true)
	compact := strings.Join(strings.Fields(protocol), " ")
	for _, want := range []string{
		"Own the parent issue status",
		"move the parent to `in_progress`",
		"successful dispatch is not completion",
		"multica issue status <issue-id> in_review",
		"Leave `done` to a human reviewer",
	} {
		if !strings.Contains(compact, want) {
			t.Errorf("expected squad operating protocol to contain %q\n--- protocol ---\n%s", want, protocol)
		}
	}
}

// TestSquadOperatingProtocolScopesParentStatusOwnership is the guard for the
// MUL-5156 review finding: the briefing is injected on every leader path,
// including an @squad mention on an issue assigned to someone else. Status
// ownership must not ride along — a guest leader gets an explicit prohibition
// instead of the grant, so the model never has to infer the boundary.
func TestSquadOperatingProtocolScopesParentStatusOwnership(t *testing.T) {
	guest := squadOperatingProtocolFor(false)
	compactGuest := strings.Join(strings.Fields(guest), " ")

	for _, want := range []string{
		"Do NOT change this issue's status",
		"not assigned to your squad",
		"never run `multica issue status` on it",
	} {
		if !strings.Contains(compactGuest, want) {
			t.Errorf("expected guest-leader protocol to contain %q\n--- protocol ---\n%s", want, guest)
		}
	}
	// The grant must be entirely absent — not merely qualified.
	for _, forbidden := range []string{
		"Own the parent issue status",
		"multica issue status <issue-id> in_review",
	} {
		if strings.Contains(compactGuest, forbidden) {
			t.Errorf("guest-leader protocol must not contain status grant %q\n--- protocol ---\n%s", forbidden, guest)
		}
	}

	// Everything that is not the status responsibility is identical, so a
	// guest leader still coordinates, delegates, and records activity.
	owner := squadOperatingProtocolFor(true)
	for _, shared := range []string{
		"## Squad Operating Protocol",
		"Delegate by @mention",
		"Record your evaluation",
		"Stop after dispatching",
		"Never both for the same work.",
	} {
		if !strings.Contains(owner, shared) || !strings.Contains(guest, shared) {
			t.Errorf("expected %q in both protocol variants", shared)
		}
	}

	// Both variants must keep the protocol header. The daemon no longer
	// derives IsSquadLeader from it (MUL-5811 — it reads is_leader_task /
	// squad_id off the claim), but it is still the section title the leader
	// rules in the brief and the per-turn prompt refer to by name.
	if !strings.Contains(guest, "## Squad Operating Protocol") {
		t.Error("guest-leader protocol lost its section header")
	}
}

// TestSquadOperatingProtocolWarnsAgainstDualTrigger locks in the rule
// added for #3033: the protocol must tell the squad leader that a `todo`
// child issue with an agent assignee already fires that agent, so they
// must not also @mention the same agent on the parent issue for the
// same work. Asserts behavior, not exact wording — keep the substrings
// narrow so harmless rewording doesn't break the test.
func TestSquadOperatingProtocolWarnsAgainstDualTrigger(t *testing.T) {
	protocol := squadOperatingProtocolFor(true)
	compact := strings.Join(strings.Fields(protocol), " ")
	for _, want := range []string{
		"--status todo` and an agent assignee already fires that agent automatically",
		"Never both for the same work.",
	} {
		if !strings.Contains(compact, want) {
			t.Errorf("expected squad operating protocol to contain %q\n--- protocol ---\n%s", want, protocol)
		}
	}
}

// seedSquadForBriefing creates a squad with the seeded test agent as
// leader. Returns the loaded db.Squad and a cleanup-registered ID.
func seedSquadForBriefing(t *testing.T, leaderID string, name, instructions string) db.Squad {
	t.Helper()
	ctx := context.Background()

	var squadID string
	if err := testPool.QueryRow(ctx, `
		INSERT INTO squad (workspace_id, name, description, leader_id, creator_id, instructions)
		VALUES ($1, $2, '', $3, $4, $5)
		RETURNING id
	`, testWorkspaceID, name, leaderID, testUserID, instructions).Scan(&squadID); err != nil {
		t.Fatalf("create squad: %v", err)
	}
	t.Cleanup(func() {
		testPool.Exec(ctx, `DELETE FROM squad WHERE id = $1`, squadID)
	})

	uuid := util.MustParseUUID(squadID)
	squad, err := testHandler.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{
		ID:          uuid,
		WorkspaceID: util.MustParseUUID(testWorkspaceID),
	})
	if err != nil {
		t.Fatalf("load squad: %v", err)
	}
	return squad
}

func addAgentMember(t *testing.T, squadID pgtype.UUID, agentID, role string) {
	t.Helper()
	if _, err := testHandler.Queries.AddSquadMember(context.Background(), db.AddSquadMemberParams{
		SquadID:    squadID,
		MemberType: "agent",
		MemberID:   util.MustParseUUID(agentID),
		Role:       role,
	}); err != nil {
		t.Fatalf("add agent member: %v", err)
	}
}

func addHumanMember(t *testing.T, squadID pgtype.UUID, userID, role string) {
	t.Helper()
	if _, err := testHandler.Queries.AddSquadMember(context.Background(), db.AddSquadMemberParams{
		SquadID:    squadID,
		MemberType: "member",
		MemberID:   util.MustParseUUID(userID),
		Role:       role,
	}); err != nil {
		t.Fatalf("add human member: %v", err)
	}
}

// seededLeaderAgent loads the first seeded agent in the test workspace.
func seededLeaderAgent(t *testing.T) (id, name string) {
	t.Helper()
	if err := testPool.QueryRow(context.Background(), `
		SELECT id, name FROM agent WHERE workspace_id = $1 ORDER BY created_at ASC LIMIT 1
	`, testWorkspaceID).Scan(&id, &name); err != nil {
		t.Fatalf("load seeded agent: %v", err)
	}
	return id, name
}

// seededHumanMember returns the (member_row_id, user_id, user_name) of the
// test fixture's human member in the workspace.
func seededHumanMember(t *testing.T) (memberID, userID, userName string) {
	t.Helper()
	if err := testPool.QueryRow(context.Background(), `
		SELECT m.id, u.id, u.name
		FROM member m JOIN "user" u ON u.id = m.user_id
		WHERE m.workspace_id = $1 ORDER BY m.created_at ASC LIMIT 1
	`, testWorkspaceID).Scan(&memberID, &userID, &userName); err != nil {
		t.Fatalf("load seeded member: %v", err)
	}
	return
}

func TestBuildSquadLeaderBriefing_FullSquad(t *testing.T) {
	ctx := context.Background()
	leaderID, leaderName := seededLeaderAgent(t)

	squad := seedSquadForBriefing(t, leaderID, "Full Squad", "Always write tests.")

	helper1 := createHandlerTestAgent(t, "Helper One", []byte("[]"))
	helper2 := createHandlerTestAgent(t, "Helper Two", []byte("[]"))
	addAgentMember(t, squad.ID, helper1, "implementer")
	addAgentMember(t, squad.ID, helper2, "")

	memberRowID, userID, userName := seededHumanMember(t)
	_ = memberRowID
	addHumanMember(t, squad.ID, userID, "reviewer")

	out := buildSquadLeaderBriefing(ctx, testHandler.Queries, squad, true)

	for _, want := range []string{
		"## Squad Operating Protocol",
		"## Squad Roster",
		"Leader (you):",
		leaderName,
		"## Squad Instructions (Full Squad)",
		"Always write tests.",
		"`[@Helper One](mention://agent/" + helper1 + ")`",
		"`[@Helper Two](mention://agent/" + helper2 + ")`",
		`role: "implementer"`,
		`role: "reviewer"`,
		"`[@" + userName + "](mention://member/" + userID + ")`",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("expected briefing to contain %q\n--- briefing ---\n%s", want, out)
		}
	}

	// Helper Two has no role — must NOT render an empty role: "" segment.
	if strings.Contains(out, `Helper Two — agent, role: ""`) {
		t.Errorf("expected empty role to be omitted, got: %s", out)
	}
}

// assignSkillToAgent creates a workspace skill and attaches it to the agent.
func assignSkillToAgent(t *testing.T, agentID, skillName string) {
	t.Helper()
	ctx := context.Background()
	var skillID string
	if err := testPool.QueryRow(ctx, `
		INSERT INTO skill (workspace_id, name, description, content, created_by)
		VALUES ($1, $2, '', '', $3)
		RETURNING id
	`, testWorkspaceID, skillName, testUserID).Scan(&skillID); err != nil {
		t.Fatalf("create skill %s: %v", skillName, err)
	}
	t.Cleanup(func() {
		if _, err := testPool.Exec(ctx, `DELETE FROM agent_skill WHERE agent_id = $1 AND skill_id = $2`, agentID, skillID); err != nil {
			t.Errorf("cleanup agent skill %s/%s: %v", agentID, skillName, err)
		}
		if _, err := testPool.Exec(ctx, `DELETE FROM skill WHERE id = $1`, skillID); err != nil {
			t.Errorf("cleanup skill %s: %v", skillName, err)
		}
	})
	if _, err := testPool.Exec(ctx,
		`INSERT INTO agent_skill (agent_id, skill_id) VALUES ($1, $2)`,
		agentID, skillID,
	); err != nil {
		t.Fatalf("assign skill %s to agent: %v", skillName, err)
	}
}

// TestBuildSquadLeaderBriefing_MemberSkillsInRoster locks in the delegation
// fix: an agent member's assigned skills appear in the leader roster so the
// leader can route by capability. Agents with no skills get an explicit
// marker; human members never carry a skills segment.
func TestBuildSquadLeaderBriefing_MemberSkillsInRoster(t *testing.T) {
	ctx := context.Background()
	leaderID, _ := seededLeaderAgent(t)
	squad := seedSquadForBriefing(t, leaderID, "Skilled Squad", "")

	skilled := createHandlerTestAgent(t, "Skilled Bot", []byte("[]"))
	addAgentMember(t, squad.ID, skilled, "backend")
	// ListAgentSkillNamesByAgentIDs orders by name ASC → "polars" before "stat…".
	assignSkillToAgent(t, skilled, "polars")
	assignSkillToAgent(t, skilled, "statistical-analysis")

	plain := createHandlerTestAgent(t, "Plain Bot", []byte("[]"))
	addAgentMember(t, squad.ID, plain, "")

	memberRowID, userID, userName := seededHumanMember(t)
	_ = memberRowID
	addHumanMember(t, squad.ID, userID, "reviewer")

	out := buildSquadLeaderBriefing(ctx, testHandler.Queries, squad, true)

	if !strings.Contains(out, "skills: polars, statistical-analysis") {
		t.Errorf("expected skilled member skills in roster, got:\n%s", out)
	}
	if !strings.Contains(out, "Plain Bot — agent — no skills assigned") {
		t.Errorf("expected no-skills marker for skill-less agent, got:\n%s", out)
	}
	if strings.Contains(out, userName+" — member (human), role: \"reviewer\" — skills:") ||
		strings.Contains(out, userName+" — member (human), role: \"reviewer\" — no skills") {
		t.Errorf("human member must not render a skills segment, got:\n%s", out)
	}
}

func TestBuildSquadLeaderBriefing_OnlyLeader(t *testing.T) {
	ctx := context.Background()
	leaderID, _ := seededLeaderAgent(t)
	squad := seedSquadForBriefing(t, leaderID, "Solo Squad", "")

	out := buildSquadLeaderBriefing(ctx, testHandler.Queries, squad, true)
	if !strings.Contains(out, "Members: (none — you are the only member of this squad)") {
		t.Errorf("expected lone-leader fallback line, got:\n%s", out)
	}
	// No user instructions → no Squad Instructions section.
	if strings.Contains(out, "## Squad Instructions") {
		t.Errorf("expected no Squad Instructions section when empty, got:\n%s", out)
	}
}

func TestBuildSquadLeaderBriefing_SkipsArchivedAgent(t *testing.T) {
	ctx := context.Background()
	leaderID, _ := seededLeaderAgent(t)
	squad := seedSquadForBriefing(t, leaderID, "Archive Squad", "")

	archived := createHandlerTestAgent(t, "Retired Bot", []byte("[]"))
	addAgentMember(t, squad.ID, archived, "")
	if _, err := testPool.Exec(ctx,
		`UPDATE agent SET archived_at = now(), archived_by = $1 WHERE id = $2`,
		testUserID, archived,
	); err != nil {
		t.Fatalf("archive agent: %v", err)
	}

	out := buildSquadLeaderBriefing(ctx, testHandler.Queries, squad, true)
	if strings.Contains(out, "Retired Bot") {
		t.Errorf("archived agent should not appear in roster:\n%s", out)
	}
	if strings.Contains(out, archived) {
		t.Errorf("archived agent UUID should not appear in roster:\n%s", out)
	}
}

// TestBuildSquadLeaderBriefing_MentionsRoundTrip is the contract test
// guaranteeing every emitted mention markdown string parses back through
// util.ParseMentions to its (type, id). If this ever breaks, the leader's
// dispatch comments will silently fail to trigger anyone.
func TestBuildSquadLeaderBriefing_MentionsRoundTrip(t *testing.T) {
	ctx := context.Background()
	leaderID, _ := seededLeaderAgent(t)
	squad := seedSquadForBriefing(t, leaderID, "Mention Round Trip", "")

	helper := createHandlerTestAgent(t, "Round Trip Bot", []byte("[]"))
	addAgentMember(t, squad.ID, helper, "")

	memberRowID, userID, _ := seededHumanMember(t)
	_ = memberRowID
	addHumanMember(t, squad.ID, userID, "")

	out := buildSquadLeaderBriefing(ctx, testHandler.Queries, squad, true)
	mentions := util.ParseMentions(out)

	wantIDs := map[string]string{
		leaderID: "agent",
		helper:   "agent",
		userID:   "member",
	}
	got := make(map[string]string, len(mentions))
	for _, m := range mentions {
		got[m.ID] = m.Type
	}
	for id, kind := range wantIDs {
		if got[id] != kind {
			t.Errorf("expected %s mention for id %s, got %q (all parsed: %#v)", kind, id, got[id], mentions)
		}
	}
}

// claimAndDecodeAgent runs ClaimTaskByRuntime for the given runtime and
// returns the agent block of the response. Fails the test on non-200.
func claimAndDecodeAgent(t *testing.T, runtimeID string) *TaskAgentData {
	t.Helper()
	// The shared runtime may be older than the claim freshness window in a full suite.
	// Simulate the daemon heartbeat that precedes a live runtime's claim.
	dbfx.Exec(t, `UPDATE agent_runtime SET status='online', last_seen_at=now() WHERE id=$1`, runtimeID)
	w := httptest.NewRecorder()
	req := newDaemonTokenRequest("POST", "/api/daemon/runtimes/"+runtimeID+"/claim", nil, testWorkspaceID, "test-claim-squad-briefing")
	req = withURLParam(req, "runtimeId", runtimeID)
	testHandler.ClaimTaskByRuntime(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("ClaimTaskByRuntime: %d %s", w.Code, w.Body.String())
	}
	var resp struct {
		Task *struct {
			Agent *TaskAgentData `json:"agent"`
		} `json:"task"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if resp.Task == nil || resp.Task.Agent == nil {
		t.Fatalf("expected task.agent in response, got: %s", w.Body.String())
	}
	return resp.Task.Agent
}

// queueSquadIssueTaskFor creates an issue assigned to the squad and a queued
// task for the given (agentID, runtimeID). Returns the issue + task IDs.
func queueSquadIssueTaskFor(t *testing.T, squadID, agentID, runtimeID string, issueNumber int) (issueID, taskID string) {
	t.Helper()
	ctx := context.Background()
	if err := testPool.QueryRow(ctx, `
INSERT INTO issue (
workspace_id, title, status, priority, creator_id, creator_type,
assignee_type, assignee_id, number, position
) VALUES ($1, 'Squad briefing claim test', 'todo', 'medium', $2, 'member',
'squad', $3, $4, 0)
RETURNING id
`, testWorkspaceID, testUserID, squadID, issueNumber).Scan(&issueID); err != nil {
		t.Fatalf("create squad-assigned issue: %v", err)
	}
	t.Cleanup(func() { testPool.Exec(ctx, `DELETE FROM issue WHERE id = $1`, issueID) })

	if err := testPool.QueryRow(ctx, `
INSERT INTO agent_task_queue (agent_id, runtime_id, issue_id, status, priority, is_leader_task, squad_id)
VALUES ($1, $2, $3, 'queued', 0,
        ($1::uuid = (SELECT leader_id FROM squad WHERE id = $4::uuid)),
        $4::uuid)
RETURNING id
`, agentID, runtimeID, issueID, squadID).Scan(&taskID); err != nil {
		t.Fatalf("queue task: %v", err)
	}
	t.Cleanup(func() { testPool.Exec(ctx, `DELETE FROM agent_task_queue WHERE id = $1`, taskID) })
	return
}

// TestClaimTask_LeaderGetsBriefing — when the squad leader claims a task on
// a squad-assigned issue, the response's agent.instructions must include
// the Operating Protocol + Roster + user instructions.
func TestClaimTask_LeaderGetsBriefing(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	// Claim readiness belongs to this test, not the suite's aging heartbeat.
	runtimeID := dbfx.Runtime(t, "Briefing leader runtime")
	leaderID := dbfx.Agent(t, "Briefing leader", runtimeID)

	squad := seedSquadForBriefing(t, leaderID, "Briefing Claim Squad", "Be terse.")

	helper := dbfx.Agent(t, "Briefing Helper", dbfx.Runtime(t, "Briefing helper runtime"))
	addAgentMember(t, squad.ID, helper, "implementer")

	queueSquadIssueTaskFor(t, util.UUIDToString(squad.ID), leaderID, runtimeID, 95001)

	agent := claimAndDecodeAgent(t, runtimeID)
	for _, want := range []string{
		"## Squad Operating Protocol",
		"## Squad Roster",
		"Leader (you):",
		"## Squad Instructions (Briefing Claim Squad)",
		"Be terse.",
		"`[@Briefing Helper](mention://agent/" + helper + ")`",
	} {
		if !strings.Contains(agent.Instructions, want) {
			t.Errorf("expected agent.instructions to contain %q\n--- instructions ---\n%s", want, agent.Instructions)
		}
	}
}

// TestClaimTask_NonLeaderGetsNoBriefing — when a non-leader squad member
// claims a task on a squad-assigned issue, NO briefing is injected.
func TestClaimTask_NonLeaderGetsNoBriefing(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	leaderID := dbfx.Agent(t, "Non-Leader Squad leader", dbfx.Runtime(t, "Non-Leader Squad leader runtime"))

	squad := seedSquadForBriefing(t, leaderID, "Non-Leader Squad", "Squad guidance.")

	// Create a second agent (NOT the leader) with its own runtime so the
	// claim path picks its task without ambiguity.
	helperRuntime := dbfx.Runtime(t, "Non Leader Helper runtime")
	helperID := dbfx.Agent(t, "Non Leader Helper", helperRuntime)
	addAgentMember(t, squad.ID, helperID, "")

	queueSquadIssueTaskFor(t, util.UUIDToString(squad.ID), helperID, helperRuntime, 95002)

	agent := claimAndDecodeAgent(t, helperRuntime)
	for _, mustNot := range []string{
		"Squad Operating Protocol",
		"Squad Roster",
		"Squad Instructions (Non-Leader Squad)",
	} {
		if strings.Contains(agent.Instructions, mustNot) {
			t.Errorf("non-leader claim should NOT contain %q\n--- instructions ---\n%s", mustNot, agent.Instructions)
		}
	}
}

func TestClaimTask_BriefingFixturesDoNotUseExpiredSuiteRuntime(t *testing.T) {
	var previous pgtype.Timestamptz
	dbfx.QueryRow(t, "SELECT last_seen_at FROM agent_runtime WHERE id=$1", testRuntimeID).Scan(&previous)
	dbfx.Exec(t, "UPDATE agent_runtime SET last_seen_at=now()-interval '10 minutes' WHERE id=$1", testRuntimeID)
	dbfx.Cleanup(t, "UPDATE agent_runtime SET last_seen_at=$2 WHERE id=$1", testRuntimeID, previous)
	t.Run("leader", TestClaimTask_LeaderGetsBriefing)
	t.Run("non-leader", TestClaimTask_NonLeaderGetsNoBriefing)
}

// Avoid "imported and not used: pgtype" if helpers above are the only users.
var _ pgtype.UUID

func TestSquadOperatingProtocolNeverSubstitutesLeaderForMissingMember(t *testing.T) {
	for _, ownsStatus := range []bool{false, true} {
		body := strings.Join(strings.Fields(squadOperatingProtocolFor(ownsStatus)), " ")
		if strings.Contains(body, "unless the squad has no") || !strings.Contains(body, "Do NOT do the implementation work yourself") || !strings.Contains(body, "request human help") {
			t.Errorf("owns_status=%v: unavailable members must not authorize leader implementation", ownsStatus)
		}
	}
}

type queryCountingDBTX struct {
	inner db.DBTX
	count atomic.Int64
}

func (c *queryCountingDBTX) Exec(ctx context.Context, sql string, args ...interface{}) (pgconn.CommandTag, error) {
	c.count.Add(1)
	return c.inner.Exec(ctx, sql, args...)
}

func (c *queryCountingDBTX) Query(ctx context.Context, sql string, args ...interface{}) (pgx.Rows, error) {
	c.count.Add(1)
	return c.inner.Query(ctx, sql, args...)
}

func (c *queryCountingDBTX) QueryRow(ctx context.Context, sql string, args ...interface{}) pgx.Row {
	c.count.Add(1)
	return c.inner.QueryRow(ctx, sql, args...)
}

func (c *queryCountingDBTX) SendBatch(ctx context.Context, b *pgx.Batch) pgx.BatchResults {
	c.count.Add(1)
	return c.inner.SendBatch(ctx, b)
}

func TestBuildSquadRoster_UsesBatchQueriesInsteadOfNPlusOne(t *testing.T) {
	ctx := context.Background()
	leaderID, leaderName := seededLeaderAgent(t)
	squad := seedSquadForBriefing(t, leaderID, "Batch Roster Squad", "")

	// Seed 5 agent members (including 1 archived) + 1 human member.
	// With N+1 queries this would issue 1 (leader) + 1 (members) + 1 (skills) + 6 (per-member) = 9 queries.
	// With batched queries it must stay O(1) <= 4 queries regardless of squad size.
	a1 := createHandlerTestAgent(t, "Batch Dev One", []byte("[]"))
	a2 := createHandlerTestAgent(t, "Batch Dev Two", []byte("[]"))
	a3 := createHandlerTestAgent(t, "Batch QA", []byte("[]"))
	a4 := createHandlerTestAgent(t, "Batch Security", []byte("[]"))
	archived := createHandlerTestAgent(t, "Batch Archived", []byte("[]"))
	if _, err := testPool.Exec(ctx,
		`UPDATE agent SET archived_at = now(), archived_by = $1 WHERE id = $2`,
		testUserID, archived,
	); err != nil {
		t.Fatalf("archive agent: %v", err)
	}
	assignSkillToAgent(t, a1, "golang")
	assignSkillToAgent(t, a3, "playwright")

	addAgentMember(t, squad.ID, a1, "backend")
	addAgentMember(t, squad.ID, a2, "")
	addAgentMember(t, squad.ID, a3, "qa")
	addAgentMember(t, squad.ID, a4, "security")
	addAgentMember(t, squad.ID, archived, "legacy")

	_, humanUserID, humanName := seededHumanMember(t)
	addHumanMember(t, squad.ID, humanUserID, "reviewer")

	counter := &queryCountingDBTX{inner: testPool}
	countingQ := db.New(counter)

	out := buildSquadRoster(ctx, countingQ, squad)
	if got := counter.count.Load(); got > 4 {
		t.Fatalf("buildSquadRoster issued %d DB queries (expected <= 4 batched queries, no N+1)", got)
	}

	for _, want := range []string{
		"Leader (you):\n- " + leaderName,
		"Batch Dev One — agent, role: \"backend\" — skills: golang",
		"Batch Dev Two — agent — no skills assigned",
		"Batch QA — agent, role: \"qa\" — skills: playwright",
		"Batch Security — agent, role: \"security\" — no skills assigned",
		humanName + " — member (human), role: \"reviewer\"",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("expected roster to contain %q\n--- roster ---\n%s", want, out)
		}
	}
	if strings.Contains(out, "Batch Archived") {
		t.Errorf("archived agent must be omitted from roster:\n%s", out)
	}
}
