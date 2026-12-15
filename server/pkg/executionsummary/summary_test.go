package executionsummary

import (
	"testing"
	"time"
)

func TestBuild_SingleAgentStagesAndAction(t *testing.T) {
	now := time.Date(2026, 12, 15, 8, 10, 0, 0, time.UTC)
	started := now.Add(-6 * time.Minute)
	lastMsg := now.Add(-30 * time.Second)

	tasks := []TaskRow{
		{
			TaskID:      "t-1",
			IssueID:     "issue-single",
			IssueStatus: "in_progress",
			AgentID:     "agent-codex",
			Status:      "running",
			StartedAt:   &started,
			CreatedAt:   started,
		},
	}
	meta := map[string]RunningMessageMeta{
		"t-1": {
			LastMessageAt: &lastMsg,
			LastType:      "tool_use",
			LastTool:      "Bash",
			LastInput:     []byte(`{"command":"pnpm test --filter @multica/core"}`),
			HasWrite:      true,
			HasCommand:    true,
		},
	}
	agents := map[string]AgentInfo{
		"agent-codex": {ID: "agent-codex", Name: "Codex"},
	}

	summaries := Build(tasks, meta, agents, nil, now)
	if len(summaries) != 1 {
		t.Fatalf("expected 1 summary, got %d", len(summaries))
	}
	s := summaries[0]
	if s.Mode != "single" {
		t.Fatalf("expected single mode, got %q", s.Mode)
	}
	if s.StageIndex != 2 || s.StageKind != "verify" || s.StageTotal != 4 {
		t.Fatalf("unexpected stage: index=%d kind=%q total=%d", s.StageIndex, s.StageKind, s.StageTotal)
	}
	if s.CurrentAction != "pnpm test --filter @multica/core" {
		t.Fatalf("unexpected current_action: %q", s.CurrentAction)
	}
	if s.LastActivityAt == nil || *s.LastActivityAt != lastMsg.Format(time.RFC3339) {
		t.Fatalf("expected last_activity_at=%s, got %v", lastMsg.Format(time.RFC3339), s.LastActivityAt)
	}
}

func TestBuild_FeatureSquadReworkAndSkip(t *testing.T) {
	now := time.Date(2026, 12, 15, 8, 20, 0, 0, time.UTC)
	t0 := now.Add(-14 * time.Minute)
	t1 := now.Add(-12 * time.Minute)
	t2 := now.Add(-8 * time.Minute)
	t3 := now.Add(-6 * time.Minute)
	t4 := now.Add(-4 * time.Minute)
	t5 := now.Add(-3 * time.Minute)

	squads := map[string]SquadInfo{
		"sq-fd": {
			ID:          "sq-fd",
			Name:        "Feature Delivery Squad",
			LeaderID:    "a-lead",
			TemplateKey: "feature-delivery",
			Members: []SquadMember{
				{MemberID: "a-rev", Role: "Code Review"},
				{MemberID: "a-dev", Role: "Implementer"},
				{MemberID: "a-pm", Role: "Product Analyst"},
				{MemberID: "a-qa", Role: "QA Engineer"},
				{MemberID: "a-arch", Role: "Architect"},
			},
		},
	}
	agents := map[string]AgentInfo{
		"a-lead": {ID: "a-lead", Name: "Lead", TemplateKey: "feature-delivery-lead"},
		"a-pm":   {ID: "a-pm", Name: "PM", TemplateKey: "product-analyst"},
		"a-arch": {ID: "a-arch", Name: "Arch", TemplateKey: "architect"},
		"a-dev":  {ID: "a-dev", Name: "Dev", TemplateKey: "implementer"},
		"a-qa":   {ID: "a-qa", Name: "QA", TemplateKey: "qa-engineer"},
		"a-rev":  {ID: "a-rev", Name: "Rev", TemplateKey: "code-reviewer"},
	}
	tasks := []TaskRow{
		{TaskID: "1", IssueID: "i-1", IssueStatus: "in_progress", AssigneeType: "squad", AssigneeID: "sq-fd", AgentID: "a-pm", Status: "completed", CreatedAt: t0, StartedAt: &t0, CompletedAt: &t1},
		{TaskID: "2", IssueID: "i-1", IssueStatus: "in_progress", AssigneeType: "squad", AssigneeID: "sq-fd", AgentID: "a-dev", Status: "completed", CreatedAt: t1, StartedAt: &t1, CompletedAt: &t2},
		{TaskID: "3", IssueID: "i-1", IssueStatus: "in_progress", AssigneeType: "squad", AssigneeID: "sq-fd", AgentID: "a-qa", Status: "completed", CreatedAt: t2, StartedAt: &t2, CompletedAt: &t3},
		{TaskID: "4", IssueID: "i-1", IssueStatus: "in_progress", AssigneeType: "squad", AssigneeID: "sq-fd", AgentID: "a-rev", Status: "completed", CreatedAt: t3, StartedAt: &t3, CompletedAt: &t4},
		{TaskID: "5", IssueID: "i-1", IssueStatus: "in_progress", AssigneeType: "squad", AssigneeID: "sq-fd", AgentID: "a-dev", Status: "running", CreatedAt: t5, StartedAt: &t5},
	}

	summaries := Build(tasks, nil, agents, squads, now)
	if len(summaries) != 1 {
		t.Fatalf("expected 1 summary, got %d", len(summaries))
	}
	s := summaries[0]
	if s.Mode != "squad" || s.IsCustomOrder {
		t.Fatalf("expected built-in squad mode, got mode=%q custom=%v", s.Mode, s.IsCustomOrder)
	}
	if s.Attention != "rework" || s.ReworkCount != 1 || s.ActiveRound != 2 {
		t.Fatalf("unexpected rework state: attention=%q rework=%d round=%d", s.Attention, s.ReworkCount, s.ActiveRound)
	}
	wantRoles := []string{"a-pm", "a-arch", "a-dev", "a-qa", "a-rev"}
	wantStatuses := []string{"done", "skipped", "active", "needs_retest", "returned"}
	if len(s.Roles) != len(wantRoles) {
		t.Fatalf("expected %d roles, got %d", len(wantRoles), len(s.Roles))
	}
	for i := range wantRoles {
		if s.Roles[i].AgentID != wantRoles[i] || s.Roles[i].Status != wantStatuses[i] {
			t.Fatalf("role[%d]: got (%s, %s), want (%s, %s)", i, s.Roles[i].AgentID, s.Roles[i].Status, wantRoles[i], wantStatuses[i])
		}
	}
}

func TestBuild_CustomSquadDynamicOrderAndEscalation(t *testing.T) {
	now := time.Date(2026, 12, 15, 8, 30, 0, 0, time.UTC)
	t1 := now.Add(-10 * time.Minute)
	t2 := now.Add(-8 * time.Minute)
	t3 := now.Add(-6 * time.Minute)
	t4 := now.Add(-4 * time.Minute)
	t5 := now.Add(-2 * time.Minute)

	squads := map[string]SquadInfo{
		"sq-custom": {
			ID:       "sq-custom",
			Name:     "Growth Squad",
			LeaderID: "c-lead",
			Members: []SquadMember{
				{MemberID: "c-ops", Role: "Rollout"},
				{MemberID: "c-fe", Role: "Frontend"},
				{MemberID: "c-data", Role: "Analytics"},
			},
		},
	}
	agents := map[string]AgentInfo{
		"c-lead": {ID: "c-lead", Name: "Lead"},
		"c-ops":  {ID: "c-ops", Name: "Ops"},
		"c-fe":   {ID: "c-fe", Name: "FE"},
		"c-data": {ID: "c-data", Name: "Data"},
	}
	tasks := []TaskRow{
		{TaskID: "1", IssueID: "i-c", IssueStatus: "in_progress", AssigneeType: "squad", AssigneeID: "sq-custom", AgentID: "c-data", Status: "completed", CreatedAt: t1, StartedAt: &t1, CompletedAt: &t2},
		{TaskID: "2", IssueID: "i-c", IssueStatus: "in_progress", AssigneeType: "squad", AssigneeID: "sq-custom", AgentID: "c-fe", Status: "completed", CreatedAt: t2, StartedAt: &t2, CompletedAt: &t3},
		{TaskID: "3", IssueID: "i-c", IssueStatus: "in_progress", AssigneeType: "squad", AssigneeID: "sq-custom", AgentID: "c-data", Status: "completed", CreatedAt: t3, StartedAt: &t3, CompletedAt: &t4},
		{TaskID: "4", IssueID: "i-c", IssueStatus: "in_progress", AssigneeType: "squad", AssigneeID: "sq-custom", AgentID: "c-fe", Status: "completed", CreatedAt: t4, StartedAt: &t4, CompletedAt: &t5},
		{TaskID: "5", IssueID: "i-c", IssueStatus: "in_progress", AssigneeType: "squad", AssigneeID: "sq-custom", AgentID: "c-data", Status: "running", CreatedAt: t5, StartedAt: &t5},
	}

	summaries := Build(tasks, nil, agents, squads, now)
	if len(summaries) != 1 {
		t.Fatalf("expected 1 summary, got %d", len(summaries))
	}
	s := summaries[0]
	if !s.IsCustomOrder {
		t.Fatalf("expected custom dynamic order")
	}
	wantRoles := []string{"c-data", "c-fe", "c-ops"}
	for i, want := range wantRoles {
		if s.Roles[i].AgentID != want {
			t.Fatalf("role[%d] got %s, want %s", i, s.Roles[i].AgentID, want)
		}
	}
	if s.Roles[2].Status != "upcoming" {
		t.Fatalf("expected idle custom member to remain upcoming, got %q", s.Roles[2].Status)
	}
	if s.ReworkCount != 2 || s.Attention != "rework_limit" {
		t.Fatalf("expected rework_limit after 2 backward returns, got count=%d attention=%q", s.ReworkCount, s.Attention)
	}
}

func TestCompactRoleLabelPrefersAgentNameOverResponsibilitySentences(t *testing.T) {
	cases := []struct {
		role     string
		fallback string
		want     string
	}{
		{"在隔离分支上实现改动和测试", "实现工程师", "实现工程师"},
		{"确定技术方案、边界和兼容性", "架构师", "架构师"},
		{"安全审查：判断可达风险、威胁模型", "安全审查员（试点）", "安全审查"},
		{"架构设计", "架构师", "架构设计"},
		{"Frontend Lead", "Agent A", "Frontend Lead"},
		{"Verify changes with real evidence", "QA Engineer", "QA Engineer"},
	}
	for _, tc := range cases {
		if got := compactRoleLabel(tc.role, tc.fallback); got != tc.want {
			t.Errorf("compactRoleLabel(%q, %q) = %q, want %q", tc.role, tc.fallback, got, tc.want)
		}
	}
}
