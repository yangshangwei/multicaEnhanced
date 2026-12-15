package service

import (
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/agentconfig"
	"github.com/multica-ai/multica/server/internal/skill"
	"gopkg.in/yaml.v3"
)

// The registry is content, and content is what this feature is. These tests pin the
// invariants a release must not break: the roster's size and shape, the sections
// every role prompt has to carry, and the fact that every skill and leader a
// template names actually exists in this binary.

// TestAgentRoleTemplates_ListedRosterIsFourteen pins the product decision. New listed
// roles must address distinct work rather than duplicate a role for each stack.
func TestAgentRoleTemplates_ListedRosterIsFourteen(t *testing.T) {
	listed := AgentRoleTemplates()
	if len(listed) != 14 {
		names := make([]string, 0, len(listed))
		for _, template := range listed {
			names = append(names, template.Key)
		}
		t.Fatalf("listed roster = %d templates (%s), want 14", len(listed), strings.Join(names, ", "))
	}
	want := []string{
		"product-analyst", "architect", "implementer", "qa-engineer",
		"diagnostician", "code-reviewer", "security-reviewer", "release-engineer",
		"technical-writer", "progress-reporter", "reliability-engineer", "agent-evaluator",
		"experience-validation-engineer", "migration-reviewer",
	}
	for i, key := range want {
		if listed[i].Key != key {
			t.Errorf("listed[%d].Key = %q, want %q (order is product-controlled)", i, listed[i].Key, key)
		}
	}
}

func TestAgentRoleTemplates_WorkloadBackedSpecialistsAreListed(t *testing.T) {
	want := map[string]struct {
		autonomy AutonomyLevel
		skill    string
	}{
		"experience-validation-engineer": {autonomy: AutonomyContributor, skill: "multica-experience-validation"},
		"migration-reviewer":             {autonomy: AutonomyObserver, skill: "multica-migration-review"},
	}
	for key, expected := range want {
		template, ok := AgentRoleTemplateByKey(key)
		if !ok || !template.Listed {
			t.Errorf("workload-backed role %q is not listed", key)
			continue
		}
		if template.Autonomy != expected.autonomy || !slices.Equal(template.RoleSkills, []string{expected.skill}) {
			t.Errorf("%s policy = %s/%v, want %s/%v", key, template.Autonomy, template.RoleSkills, expected.autonomy, []string{expected.skill})
		}
	}
}

// TestAgentRoleTemplates_UnlistedAreSquadLeaders keeps the picker and the squad
// flow from drifting: an unlisted template exists only because a squad template
// names it as a leader, and leading requires Coordinator.
func TestAgentRoleTemplates_UnlistedAreSquadLeaders(t *testing.T) {
	leaderKeys := map[string]bool{}
	for _, squad := range SquadTemplates() {
		leaderKeys[squad.LeaderTemplateKey] = true
	}
	for _, template := range AllAgentRoleTemplates() {
		if template.Listed {
			continue
		}
		if !leaderKeys[template.Key] {
			t.Errorf("template %q is unlisted but no squad template leads with it — it would be unreachable", template.Key)
		}
		if template.Autonomy != AutonomyCoordinator {
			t.Errorf("squad leader %q autonomy = %q, want coordinator: routing means creating sub-issues and mentioning members", template.Key, template.Autonomy)
		}
	}
}

// TestAgentRoleTemplates_AutonomyDefaults pins the roster's policy mapping. These
// defaults are the product's claim about which roles can act unsupervised, so a
// change here should be a deliberate edit rather than a side effect.
func TestAgentRoleTemplates_AutonomyDefaults(t *testing.T) {
	want := map[string]AutonomyLevel{
		"product-analyst":                AutonomyObserver,
		"architect":                      AutonomyObserver,
		"implementer":                    AutonomyContributor,
		"qa-engineer":                    AutonomyContributor,
		"diagnostician":                  AutonomyContributor,
		"code-reviewer":                  AutonomyObserver,
		"security-reviewer":              AutonomyObserver,
		"release-engineer":               AutonomyOperator,
		"technical-writer":               AutonomyContributor,
		"progress-reporter":              AutonomyContributor,
		"reliability-engineer":           AutonomyContributor,
		"agent-evaluator":                AutonomyObserver,
		"experience-validation-engineer": AutonomyContributor,
		"migration-reviewer":             AutonomyObserver,
	}
	for key, expected := range want {
		template, ok := AgentRoleTemplateByKey(key)
		if !ok {
			t.Fatalf("template %q is missing from the roster", key)
		}
		if template.Autonomy != expected {
			t.Errorf("%s autonomy = %q, want %q", key, template.Autonomy, expected)
		}
	}
	// Exactly one Operator in the first roster: production access is the privilege
	// this feature is most likely to over-grant by accident.
	operators := 0
	for _, template := range AllAgentRoleTemplates() {
		if template.Autonomy == AutonomyOperator {
			operators++
		}
	}
	if operators != 1 {
		t.Errorf("%d templates default to operator, want exactly 1 (release-engineer)", operators)
	}
}

// TestAgentRoleTemplates_InstructionsCarryTheContract is the content check. Each
// role prompt has to answer the six questions the plan requires of a template —
// what it does, what it must not do, what it reads, what it emits, what "done"
// means, and when to escalate. A prompt missing one of those is why teams end up
// rewriting an agent from scratch.
func TestAgentRoleTemplates_InstructionsCarryTheContract(t *testing.T) {
	required := []string{
		"## 不负责的事项",
		"## 完成标准",
		"## 需要人工介入的情况",
	}
	// A working role lists responsibilities; a squad leader's equivalent is its
	// routing table. Either satisfies "this prompt says what the role does" — an
	// exact heading match here would only push the leaders into a section name that
	// reads wrong for them.
	statesWhatItDoes := []string{"## 职责", "## 如何分配工作"}
	for _, template := range AllAgentRoleTemplates() {
		instructions := template.Instructions()
		if strings.TrimSpace(instructions) == "" {
			t.Errorf("%s: INSTRUCTIONS.md is empty or unreadable", template.Key)
			continue
		}
		for _, heading := range required {
			if !strings.Contains(instructions, heading) {
				t.Errorf("%s: instructions are missing %q", template.Key, heading)
			}
		}
		if !containsAny(instructions, statesWhatItDoes) {
			t.Errorf("%s: instructions have neither %q nor %q", template.Key, statesWhatItDoes[0], statesWhatItDoes[1])
		}
		// Squad leaders describe inputs and output through the routing table and the
		// squad's own policy, so only the working roles carry these two.
		if template.Listed {
			for _, heading := range []string{"## 输入", "## 交付格式"} {
				if !strings.Contains(instructions, heading) {
					t.Errorf("%s: instructions are missing %q", template.Key, heading)
				}
			}
		}
		if strings.Contains(instructions, "{{") {
			t.Errorf("%s: instructions contain an unsubstituted placeholder; role prompts are copied verbatim", template.Key)
		}
	}
}

// TestAgentRoleTemplates_RoleSkillsExist catches the failure that would otherwise
// only surface as a 500 during agent creation: a template naming a skill this
// binary does not embed.
func TestAgentRoleTemplates_RoleSkillsExist(t *testing.T) {
	for _, template := range AllAgentRoleTemplates() {
		if len(template.RoleSkills) > 2 {
			// The stated mitigation for prompt bloat: at most two default skills
			// per role (primary method plus cross-cutting visual architecture).
			t.Errorf("%s attaches %d default skills; the roster caps this at 2", template.Key, len(template.RoleSkills))
		}
		for _, name := range template.RoleSkills {
			skill, ok := RoleSkillTemplateByName(name)
			if !ok {
				t.Errorf("%s names role skill %q, which is not embedded", template.Key, name)
				continue
			}
			if !strings.HasPrefix(skill.Name, "multica-") {
				t.Errorf("role skill %q must keep the multica- prefix so it cannot collide with a user's own skill", skill.Name)
			}
			if strings.TrimSpace(skill.Description) == "" {
				t.Errorf("role skill %q has no frontmatter description; the workspace row would show an empty summary", skill.Name)
			}
			if skill.Version < 1 {
				t.Errorf("role skill %q version = %d, want >= 1", skill.Name, skill.Version)
			}
		}
	}
}

func TestAgentRoleTemplates_DefaultRoleSkills(t *testing.T) {
	want := map[string][]string{
		"product-analyst":                {"multica-requirement-clarification", "multica-visual-architecture"},
		"architect":                      {"multica-architecture-decision-record", "multica-visual-architecture"},
		"implementer":                    {"multica-implementation", "multica-visual-architecture"},
		"qa-engineer":                    {"multica-test-report"},
		"diagnostician":                  {"multica-debugging", "multica-visual-architecture"},
		"code-reviewer":                  {"multica-code-review"},
		"security-reviewer":              {"multica-security-review"},
		"release-engineer":               {"multica-release-check"},
		"technical-writer":               {"multica-documentation-change", "multica-visual-architecture"},
		"progress-reporter":              {"multica-progress-report"},
		"reliability-engineer":           {"multica-reliability-engineering"},
		"agent-evaluator":                {"multica-agent-evaluation"},
		"experience-validation-engineer": {"multica-experience-validation"},
		"migration-reviewer":             {"multica-migration-review"},
		"feature-delivery-lead":          {"multica-requirement-clarification"},
		"discovery-lead":                 {"multica-requirement-clarification"},
		"bug-fix-lead":                   nil,
		"review-gate-lead":               nil,
		"docs-lead":                      nil,
		"maintenance-lead":               nil,
		"security-remediation-lead":      nil,
		"release-lead":                   nil,
		"incident-lead":                  {"multica-incident-learning"},
	}
	templates := AllAgentRoleTemplates()
	if len(templates) != len(want) {
		t.Fatalf("roster has %d templates, skill mapping covers %d", len(templates), len(want))
	}
	for _, template := range templates {
		expected, ok := want[template.Key]
		if !ok {
			t.Errorf("%s has no expected default skill mapping", template.Key)
			continue
		}
		if !slices.Equal(template.RoleSkills, expected) {
			t.Errorf("%s role skills = %v, want %v", template.Key, template.RoleSkills, expected)
		}
	}
}

func TestLifecycleLeaderSkillsCarryPostActionBoundaries(t *testing.T) {
	// release-lead delegates post-release canary verification to reliability-engineer
	// (which owns multica-reliability-engineering); incident-lead retains multica-incident-learning.
	releaseLead, ok := AgentRoleTemplateByKey("release-lead")
	if !ok {
		t.Fatal("role release-lead is missing")
	}
	if len(releaseLead.RoleSkills) != 0 {
		t.Fatalf("release-lead skills = %v, want nil (delegates rollout verification to reliability-engineer)", releaseLead.RoleSkills)
	}
	for _, text := range []string{"同一产物", "观察窗口", "回滚", "可靠性工程师"} {
		if !strings.Contains(releaseLead.Instructions(), text) {
			t.Errorf("release-lead instructions missing %q", text)
		}
	}
	reliability, ok := RoleSkillTemplateByName("multica-reliability-engineering")
	if !ok {
		t.Fatal("multica-reliability-engineering is missing")
	}
	for _, text := range []string{"approved_digest", "artifact_digest", "observation_window", "rollback_approved", "lifecycle-handoff"} {
		if !strings.Contains(reliability.Content, text) {
			t.Errorf("multica-reliability-engineering missing rollout contract %q", text)
		}
	}

	incidentLead, ok := AgentRoleTemplateByKey("incident-lead")
	if !ok {
		t.Fatal("role incident-lead is missing")
	}
	if len(incidentLead.RoleSkills) != 1 {
		t.Fatalf("incident-lead skills = %v, want exactly one lifecycle skill", incidentLead.RoleSkills)
	}
	incidentSkill, ok := RoleSkillTemplateByName(incidentLead.RoleSkills[0])
	if !ok {
		t.Fatalf("incident-lead skill %q is missing", incidentLead.RoleSkills[0])
	}
	body := incidentLead.Instructions() + "\n" + incidentSkill.Content
	for _, text := range []string{"预防", "unknown", "止血"} {
		if !strings.Contains(body, text) {
			t.Errorf("incident-lead lifecycle contract missing %q", text)
		}
	}
}

func TestAgentRoleTemplate_ProgressReporterDefaults(t *testing.T) {
	template, ok := AgentRoleTemplateByKey("progress-reporter")
	if !ok {
		t.Fatal("progress-reporter template missing from the roster")
	}
	if !template.Listed || template.Version != 2 || template.MaxConcurrentTasks != 6 {
		t.Errorf("reporter defaults = listed:%t version:%d concurrency:%d, want true, 2, 6", template.Listed, template.Version, template.MaxConcurrentTasks)
	}
	if template.DefaultName != "Progress Reporter" || template.Title("zh") != "进展报告员" {
		t.Errorf("reporter names = %q / %q, want Progress Reporter / 进展报告员", template.DefaultName, template.Title("zh"))
	}
}

func TestRoleSkillTemplates_RosterIsSixteen(t *testing.T) {
	want := []string{
		"multica-agent-evaluation", "multica-architecture-decision-record", "multica-code-review",
		"multica-debugging", "multica-documentation-change", "multica-experience-validation",
		"multica-implementation", "multica-incident-learning", "multica-migration-review",
		"multica-progress-report",
		"multica-release-check", "multica-reliability-engineering",
		"multica-requirement-clarification",
		"multica-security-review", "multica-test-report",
		"multica-visual-architecture",
	}
	templates := RoleSkillTemplates()
	if len(templates) != len(want) {
		t.Fatalf("role skill roster = %d, want %d", len(templates), len(want))
	}
	for i, name := range want {
		if templates[i].Name != name {
			t.Errorf("role skill[%d] = %q, want %q", i, templates[i].Name, name)
		}
	}
}

// Reporting content is the feature's executable policy. Keep the role and its
// reusable method aligned on evidence, scope, and permitted writes.
func TestProgressReporter_EvidenceAndCloseoutContract(t *testing.T) {
	role, ok := AgentRoleTemplateByKey("progress-reporter")
	if !ok {
		t.Fatal("progress-reporter template missing from the roster")
	}
	skill, ok := RoleSkillTemplateByName("multica-progress-report")
	if !ok {
		t.Fatal("multica-progress-report skill missing from the registry")
	}
	if skill.Version != 5 {
		t.Errorf("progress report skill version = %d, want 5 after restricting delivery to comments", skill.Version)
	}
	for name, body := range map[string]string{"role": role.Instructions(), "skill": skill.Content} {
		t.Run(name, func(t *testing.T) {
			for _, contract := range []string{
				"日报", "周报", "时区", "截止时间", "分页", "状态变更历史",
				"updated_at", "done", "关闭", "报告任务", "只读", "证据不足",
				"缺失", "评论发表成功", "in_review", "不另建报告任务",
				"临时评论正文文件", "工作目录", "UTF-8", "--content-file",
				"不覆盖已有文件", "删除本次创建的临时文件",
			} {
				if !strings.Contains(body, contract) {
					t.Errorf("missing reporting contract %q", contract)
				}
			}
		})
	}
}

// These defaults must teach the same boundary as the task capability. Otherwise
// a fresh role repeatedly attempts denied writes or mistakes a comment for a
// dispatched follow-up. Saved workspace copies are not changed by this registry.
func TestReadOnlyRoleTemplates_CapabilityDeliveryContract(t *testing.T) {
	cases := []struct {
		key          string
		roleVersion  int32
		skillVersion int32
		scope        []string
	}{
		{"progress-reporter", 2, 5, []string{"当前报告任务所属项目", "未关联项目", "仅当前报告任务"}},
		{"code-reviewer", 3, 3, []string{"仅当前任务", "评论和活动"}},
		{"security-reviewer", 3, 5, []string{"仅当前任务", "评论和活动"}},
		{"migration-reviewer", 4, 3, []string{"仅当前任务", "评论和活动"}},
	}
	for _, tc := range cases {
		t.Run(tc.key, func(t *testing.T) {
			role, ok := AgentRoleTemplateByKey(tc.key)
			if !ok || len(role.RoleSkills) != 1 {
				t.Fatalf("missing role or unique default skill: %s", tc.key)
			}
			skill, ok := RoleSkillTemplateByName(role.RoleSkills[0])
			if !ok {
				t.Fatalf("missing role skill %s", role.RoleSkills[0])
			}
			if role.Version != tc.roleVersion || skill.Version != tc.skillVersion {
				t.Errorf("role/skill versions = %d/%d, want %d/%d for the comment-only policy", role.Version, skill.Version, tc.roleVersion, tc.skillVersion)
			}
			for name, body := range map[string]string{"role": role.Instructions(), "skill": skill.Content} {
				for _, contract := range append(tc.scope, "不修改任务状态", "in_review", "done", "不自动唤醒", "当前任务", "评论") {
					if !strings.Contains(body, contract) {
						t.Errorf("%s is missing capability contract %q", name, contract)
					}
				}
				if tc.key == "progress-reporter" {
					for _, retired := range []string{"才可将当前报告任务设为", "仅更新当前报告任务为", "只允许当前报告任务的评论与 `in_review` 收尾"} {
						if strings.Contains(body, retired) {
							t.Errorf("%s still authorizes retired status writes: %q", name, retired)
						}
					}
				}
			}
		})
	}
}

func TestGovernanceCapabilitiesReuseExistingRoleSkills(t *testing.T) {
	cases := map[string][]string{
		"multica-architecture-decision-record": {"parseWithFallback", "兼容窗口", "插件"},
		"multica-security-review":              {"威胁建模", "信任边界", "供应链", "SBOM"},
		"multica-release-check":                {"artifact digest", "SBOM", "RPO/RTO", "恢复演练"},
		"multica-progress-report":              {"产品结果", "baseline", "观察窗口", "unknown"},
		"multica-reliability-engineering":      {"备份存在", "恢复演练通过", "RPO/RTO"},
	}
	for skillName, markers := range cases {
		skill, ok := RoleSkillTemplateByName(skillName)
		if !ok {
			t.Fatalf("governance skill %q is missing", skillName)
		}
		for _, marker := range markers {
			if !strings.Contains(skill.Content, marker) {
				t.Errorf("%s missing governance contract %q", skillName, marker)
			}
		}
	}
}

// The five governance skills each gained an explicit 失败样例 (failure-example)
// rule during the delivery-governance-recovery work: a missing compatibility
// window, an unverified dependency source, an absent backup/recovery drill,
// failed post-recovery sampling, or a missing product baseline must resolve to
// hold or unknown rather than a passing verdict. That is a material behavior
// change, so each skill's release version has to advance in lockstep — see the
// version rule in .trellis/spec/server/builtin-templates.md.
func TestGovernanceSkills_FailureExampleContracts(t *testing.T) {
	cases := map[string]struct {
		version  int32
		keywords []string
	}{
		"multica-architecture-decision-record": {6, []string{"失败样例", "旧客户端", "兼容窗口", "hold"}},
		"multica-release-check":                {5, []string{"失败样例", "备份", "恢复演练", "RPO", "hold"}},
		"multica-security-review":              {5, []string{"失败样例", "信任边界", "供应链", "hold"}},
		"multica-progress-report":              {5, []string{"失败样例", "baseline", "观察窗口", "unknown", "补证建议", "报告员不自行创建业务任务"}},
		"multica-reliability-engineering":      {3, []string{"失败样例", "恢复演练", "unknown"}},
	}
	for skillName, want := range cases {
		t.Run(skillName, func(t *testing.T) {
			skill, ok := RoleSkillTemplateByName(skillName)
			if !ok {
				t.Fatalf("governance skill %q is missing from the registry", skillName)
			}
			// The failure-example rule is a material behavior change; the release
			// version identifies newly materialized skills; existing copies stay intact.
			if skill.Version != want.version {
				t.Errorf("%s version = %d, want %d for the current release", skillName, skill.Version, want.version)
			}
			for _, marker := range want.keywords {
				if !strings.Contains(skill.Content, marker) {
					t.Errorf("%s missing failure-example contract %q", skillName, marker)
				}
			}
		})
	}
}

// Debugging content is the feature's executable policy. Keep the role and its
// reusable method aligned on evidence grading and the no-fix boundary, and keep
// the skill explicit about where it stops relative to its neighbours.
func TestDiagnostician_EvidenceContract(t *testing.T) {
	role, ok := AgentRoleTemplateByKey("diagnostician")
	if !ok {
		t.Fatal("diagnostician template missing from the roster")
	}
	if !role.Listed || role.Version != 2 || role.MaxConcurrentTasks != 6 {
		t.Errorf("diagnostician defaults = listed:%t version:%d concurrency:%d, want true, 2, 6", role.Listed, role.Version, role.MaxConcurrentTasks)
	}
	for _, other := range AgentRoleTemplates() {
		if other.Key != role.Key && other.AvatarEmoji == role.AvatarEmoji {
			t.Errorf("diagnostician avatar must differ from %s", other.Key)
		}
	}
	skill, ok := RoleSkillTemplateByName("multica-debugging")
	if !ok {
		t.Fatal("multica-debugging skill missing from the registry")
	}
	if skill.Version != 3 {
		t.Errorf("debugging skill version = %d, want 3", skill.Version)
	}
	// Method and evidence grading travel with both the role and the skill:
	// reproduce, minimize, hypothesize, verify, and grade every conclusion as
	// confirmed, suspected, or not found — while shipping no fix and touching
	// no production data.
	shared := []string{
		"复现", "最小用例", "假设", "插桩", "二分",
		"已确认根因", "疑似", "未查明", "证据",
		"实现工程师", "不负责提交修复", "contributor", "生产",
		"隔离分支", "无修复时失败", "退出码", "已有改动",
	}
	for name, body := range map[string]string{"role": role.Instructions(), "skill": skill.Content} {
		t.Run(name, func(t *testing.T) {
			for _, contract := range shared {
				if !strings.Contains(body, contract) {
					t.Errorf("missing debugging contract %q", contract)
				}
			}
		})
	}
	// R2 lives in the reusable method: the skill itself must draw the line
	// against the verification and review skills it is most easily confused with.
	for _, boundary := range []string{"multica-test-report", "multica-code-review"} {
		if !strings.Contains(skill.Content, boundary) {
			t.Errorf("debugging skill missing neighbour boundary %q", boundary)
		}
	}
}

func TestReliabilityAndAgentEvaluator_EvidenceContracts(t *testing.T) {
	cases := map[string][]string{
		"reliability-engineer": {
			"multica-reliability-engineering", "SLO", "错误预算", "容量", "恢复",
			"unknown", "生产操作", "人工审批",
		},
		"agent-evaluator": {
			"multica-agent-evaluation", "正确性", "安全性", "成本", "延迟", "漂移",
			"脱敏", "unknown", "线上配置", "人工介入",
		},
	}
	for roleKey, markers := range cases {
		role, ok := AgentRoleTemplateByKey(roleKey)
		if !ok {
			t.Fatalf("%s template missing from the roster", roleKey)
		}
		if len(role.RoleSkills) != 1 {
			t.Fatalf("%s default skills = %v, want exactly one", roleKey, role.RoleSkills)
		}
		skill, ok := RoleSkillTemplateByName(role.RoleSkills[0])
		if !ok {
			t.Fatalf("%s role skill %q missing from the registry", roleKey, role.RoleSkills[0])
		}
		for _, marker := range markers {
			if !strings.Contains(role.Instructions(), marker) && !strings.Contains(skill.Content, marker) {
				t.Errorf("%s role and skill are missing evidence contract %q", roleKey, marker)
			}
		}
	}
}

func TestObserverReviewers_HandEvidenceGapsToAuthorizedOwners(t *testing.T) {
	for _, tc := range []struct {
		roleKey     string
		fromSkill   bool
		forbidden   string
		prohibition string
	}{
		{"migration-reviewer", false, "并创建补证任务", "审查员不自行创建任务"},
		{"architect", true, "并创建兼容性修复任务", "架构师不自行创建任务"},
	} {
		t.Run(tc.roleKey, func(t *testing.T) {
			role, ok := AgentRoleTemplateByKey(tc.roleKey)
			if !ok || role.Autonomy != AutonomyObserver {
				t.Fatalf("%s must remain an Observer", tc.roleKey)
			}
			body := role.Instructions()
			if tc.fromSkill {
				skill, ok := RoleSkillTemplateByName("multica-architecture-decision-record")
				if !ok {
					t.Fatal("ADR skill is missing")
				}
				body = skill.Content
			}
			if strings.Contains(body, tc.forbidden) {
				t.Errorf("Observer contract still requires forbidden action %q", tc.forbidden)
			}
			for _, marker := range []string{"当前任务评论", "证据缺口", "建议任务", "负责人", "验收条件", "有创建权限", "创建", tc.prohibition} {
				if !strings.Contains(body, marker) {
					t.Errorf("%s evidence handoff is missing %q", tc.roleKey, marker)
				}
			}
		})
	}
}

func TestExperienceAndMigration_EvidenceContracts(t *testing.T) {
	cases := map[string][]string{
		"experience-validation-engineer": {"multica-experience-validation", "可访问性", "跨端", "unknown", "截图", "结果风险"},
		"migration-reviewer":             {"multica-migration-review", "兼容窗口", "校验", "重试", "回滚", "unknown"},
	}
	for roleKey, markers := range cases {
		role, ok := AgentRoleTemplateByKey(roleKey)
		if !ok {
			t.Fatalf("%s template missing from the roster", roleKey)
		}
		skill, ok := RoleSkillTemplateByName(role.RoleSkills[0])
		if !ok {
			t.Fatalf("%s role skill missing from the registry", roleKey)
		}
		body := role.Instructions() + "\n" + skill.Content
		for _, marker := range markers {
			if !strings.Contains(body, marker) {
				t.Errorf("%s role and skill are missing evidence contract %q", roleKey, marker)
			}
		}
	}
}

// Compare complete bundles with their sources without requiring a particular
// role to carry domain-specific reference material.
func TestRoleSkillTemplates_FilesMatchSource(t *testing.T) {
	for _, skill := range RoleSkillTemplates() {
		t.Run(skill.Name, func(t *testing.T) {
			dir := filepath.Join("builtin_role_skills", skill.Name)
			want := make(map[string]string)
			err := filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
				if err != nil || entry.IsDir() {
					return err
				}
				relative, err := filepath.Rel(dir, path)
				if err != nil {
					return err
				}
				content, err := os.ReadFile(path)
				if err != nil {
					return err
				}
				want[filepath.ToSlash(relative)] = string(content)
				return nil
			})
			if err != nil {
				t.Fatalf("read skill source bundle: %v", err)
			}
			if skill.Content != want["SKILL.md"] {
				t.Error("template content differs from source SKILL.md")
			}
			delete(want, "SKILL.md")
			if len(skill.Files) != len(want) {
				t.Errorf("template has %d supporting files, source has %d", len(skill.Files), len(want))
			}
			for _, file := range skill.Files {
				content, ok := want[file.Path]
				if !ok {
					t.Errorf("unexpected or duplicate supporting file %q", file.Path)
					continue
				}
				if file.Content != content {
					t.Errorf("supporting file %q differs from source", file.Path)
				}
				delete(want, file.Path)
			}
			for path := range want {
				t.Errorf("template is missing supporting file %q", path)
			}
		})
	}
}

// TestRoleSkillTemplates_EveryEmbeddedSkillIsRegistered walks the embedded
// directory rather than the version map, so a skill added on disk without a version
// fails here instead of silently never materializing.
func TestRoleSkillTemplates_EveryEmbeddedSkillIsRegistered(t *testing.T) {
	entries, err := os.ReadDir(filepath.Join("builtin_role_skills"))
	if err != nil {
		t.Fatalf("read builtin_role_skills: %v", err)
	}
	onDisk := 0
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		onDisk++
		if _, ok := RoleSkillTemplateByName(entry.Name()); !ok {
			t.Errorf("builtin_role_skills/%s is embedded but has no entry in builtinRoleSkillVersions, so nothing can attach it", entry.Name())
		}
	}
	if loaded := len(RoleSkillTemplates()); loaded != onDisk {
		t.Errorf("RoleSkillTemplates() returned %d skills, %d directories on disk", loaded, onDisk)
	}
}

// TestAgentRoleTemplates_LocalizedCopyIsComplete keeps the picker from showing an
// English label inside an otherwise translated screen.
func TestAgentRoleTemplates_LocalizedCopyIsComplete(t *testing.T) {
	for _, template := range AllAgentRoleTemplates() {
		for _, language := range TemplateLanguages {
			if strings.TrimSpace(template.Titles[language]) == "" {
				t.Errorf("%s has no %s title", template.Key, language)
			}
			if strings.TrimSpace(template.Descriptions[language]) == "" {
				t.Errorf("%s has no %s description", template.Key, language)
			}
		}
		// Built-in roles share the blank-agent default; tuning is per agent.
		if template.MaxConcurrentTasks != agentconfig.DefaultMaxConcurrentTasks {
			t.Errorf("%s max_concurrent_tasks = %d, want the agent default %d", template.Key, template.MaxConcurrentTasks, agentconfig.DefaultMaxConcurrentTasks)
		}
		if strings.TrimSpace(template.AvatarEmoji) == "" {
			t.Errorf("%s has no avatar emoji", template.Key)
		}
	}
}

// TestAgentRoleTemplate_FallsBackToEnglish pins the unsupported-locale behaviour the
// API relies on instead of returning a 400 for picker copy.
func TestAgentRoleTemplate_FallsBackToEnglish(t *testing.T) {
	template, ok := AgentRoleTemplateByKey("implementer")
	if !ok {
		t.Fatal("implementer template missing")
	}
	if got := template.Title("de"); got != template.Titles["en"] {
		t.Errorf("Title(\"de\") = %q, want the English title %q", got, template.Titles["en"])
	}
	if got := template.Title("zh"); got != template.Titles["zh"] {
		t.Errorf("Title(\"zh\") = %q, want %q", got, template.Titles["zh"])
	}
}

// TestAgentRoleTemplateByKey_RejectsUnknown covers the API's validation path.
func TestAgentRoleTemplateByKey_RejectsUnknown(t *testing.T) {
	if _, ok := AgentRoleTemplateByKey("frontend-engineer"); ok {
		t.Error("AgentRoleTemplateByKey accepted a key that is not in the roster")
	}
	if _, ok := AgentRoleTemplateByKey(""); ok {
		t.Error("AgentRoleTemplateByKey accepted an empty key")
	}
}

func containsAny(body string, candidates []string) bool {
	for _, candidate := range candidates {
		if strings.Contains(body, candidate) {
			return true
		}
	}
	return false
}

// TestRoleSkillTemplates_PresentationDefaults pins the category/icon each role
// skill declares in its frontmatter `metadata` block. These seed
// config.presentation on materialization, so a missing or misspelled value
// would silently file a role skill under "other" with the generic icon.
func TestRoleSkillTemplates_PresentationDefaults(t *testing.T) {
	want := map[string][2]string{
		"multica-requirement-clarification":       {"research", "message-circle-question"},
		"multica-architecture-decision-record":    {"design", "landmark"},
		"multica-code-review":                     {"quality", "git-pull-request"},
		"multica-security-review":                 {"quality", "shield-check"},
		"multica-test-report":                     {"quality", "flask-conical"},
		"multica-debugging":                       {"quality", "microscope"},
		"multica-release-check":                   {"operations", "rocket"},
		"multica-documentation-change":            {"writing", "book-open"},
		"multica-progress-report":                 {"writing", "chart-no-axes-column"},
		"multica-reliability-engineering":         {"operations", "server"},
		"multica-agent-evaluation":                {"quality", "bot"},
		"multica-experience-validation":           {"quality", "globe"},
		"multica-implementation":               {"engineering", "code"},
		"multica-incident-learning":            {"quality", "repeat"},
		"multica-migration-review":             {"operations", "database"},
		"multica-visual-architecture":          {"design", "workflow"},
	}
	templates := RoleSkillTemplates()
	if len(templates) != len(want) {
		t.Fatalf("got %d role skills, want %d", len(templates), len(want))
	}
	for _, tpl := range templates {
		exp, ok := want[tpl.Name]
		if !ok {
			t.Errorf("unexpected role skill %q", tpl.Name)
			continue
		}
		if tpl.Category != exp[0] || tpl.Icon != exp[1] {
			t.Errorf("%s: category/icon = %q/%q, want %q/%q", tpl.Name, tpl.Category, tpl.Icon, exp[0], exp[1])
		}
		if !skill.IsCategory(tpl.Category) || !skill.IsIconName(tpl.Icon) {
			t.Errorf("%s: category %q or icon %q is not on the whitelist", tpl.Name, tpl.Category, tpl.Icon)
		}
	}
}

// Local security repair is an explicit bounded exception in both role and
// attached method; retaining a blanket stop in either would strand the squad.
func TestSecurityRepair_LocalRoleAndSkillBoundary(t *testing.T) {
	for _, pair := range []struct {
		role, skill             string
		roleVersion, skillVer int32
	}{{"qa-engineer", "multica-test-report", 3, 3}, {"diagnostician", "multica-debugging", 2, 3}} {
		role, _ := AgentRoleTemplateByKey(pair.role)
		skill, _ := RoleSkillTemplateByName(pair.skill)
		if role.Version != pair.roleVersion || skill.Version != pair.skillVer {
			t.Errorf("%s/%s versions = %d/%d, want %d/%d", pair.role, pair.skill, role.Version, skill.Version, pair.roleVersion, pair.skillVer)
		}
		for name, body := range map[string]string{pair.role: role.Instructions(), pair.skill: skill.Content} {
			t.Run(name, func(t *testing.T) {
				for _, marker := range []string{"已授权", "非生产", "本地测试夹具", "合成数据", "不出站", "真实凭据", "客户", "超出"} {
					if !strings.Contains(body, marker) {
						t.Errorf("missing scoped-security boundary %q", marker)
					}
				}
				for _, obsolete := range []string{"失败涉及数据丢失、安全缺陷或凭据泄露：报告后停止调查", "缺陷涉及数据丢失、权限或安全问题。报告后停止", "失败看起来涉及数据丢失、权限漏洞或安全缺陷。"} {
					if strings.Contains(body, obsolete) {
						t.Errorf("blanket security stop remains: %s", obsolete)
					}
				}
			})
		}
	}
}

// Members receive their own role and skills, not the squad leader's policy.
// Each role must therefore explain its own handoff, even with a reused skill.
func TestFeatureDeliveryTemplates_CandidateHandoffs(t *testing.T) {
	for _, tc := range []struct {
		key     string
		version int32
		markers []string
	}{
		{"feature-delivery-lead", 2, []string{"小队规则", "不能自己代做", "不代替", "in_review", "done"}},
		{"implementer", 3, []string{"候选提交", "基线", "待确认", "必改项", "不自行关闭"}},
		{"qa-engineer", 3, []string{"候选提交", "文件树", "停止", "独立", "退出码", "验收标准", "Delivery verification target", "multica-working-on-issues"}},
		{"code-reviewer", 3, []string{"候选提交", "审查基线", "完整差异", "必改项编号", "复审", "无法确认", "Delivery verification target", "multica-working-on-issues"}},
	} {
		t.Run(tc.key, func(t *testing.T) {
			role, ok := AgentRoleTemplateByKey(tc.key)
			if !ok || role.Version != tc.version {
				t.Errorf("expected %s v%d, got v%d", tc.key, tc.version, role.Version)
			}
			for _, marker := range tc.markers {
				if !strings.Contains(role.Instructions(), marker) {
					t.Errorf("missing %q", marker)
				}
			}
			if tc.key == "feature-delivery-lead" && strings.Contains(role.Instructions(), "除非两项工作确实相互独立") {
				t.Error("lead still permits concurrent work contrary to the squad policy")
			}
		})
	}
	squad, ok := SquadTemplateByKey("feature-delivery")
	if !ok || squad.Version != 3 {
		t.Errorf("expected feature-delivery v3, got v%d", squad.Version)
	}
	for _, marker := range []string{"每轮只交给一位成员", "同一候选提交", "旧结论作废", "审查员明确关闭", "复审", "误报", "新的候选提交", "独立审查均通过", "两次", "证据不足", "in_progress", "in_review", "done"} {
		if !strings.Contains(squad.Instructions(), marker) {
			t.Errorf("missing squad policy %q", marker)
		}
	}
	for name, markers := range map[string][]string{
		"multica-test-report": {"候选提交", "实际提交", "文件树", "退出码", "跳过", "原始输出"},
		"multica-code-review": {"审查基线", "候选提交", "必改项编号", "复审", "未关闭"},
	} {
		t.Run(name, func(t *testing.T) {
			skill, ok := RoleSkillTemplateByName(name)
			if !ok || skill.Version != 3 {
				t.Errorf("expected %s v3, got v%d", name, skill.Version)
			}
			for _, marker := range markers {
				if !strings.Contains(skill.Content, marker) {
					t.Errorf("missing %q", marker)
				}
			}
		})
	}
}

func TestMigrationReview_NoRepoSpecificRules(t *testing.T) {
	role, ok := AgentRoleTemplateByKey("migration-reviewer")
	if !ok {
		t.Fatal("migration-reviewer missing")
	}
	skill, ok := RoleSkillTemplateByName("multica-migration-review")
	if !ok {
		t.Fatal("multica-migration-review missing")
	}
	for name, body := range map[string]string{"role": role.Instructions(), "skill": skill.Content} {
		for _, leaked := range []string{"CREATE INDEX CONCURRENTLY", "无外键/级联", "不新增外键或级联动作"} {
			if strings.Contains(body, leaked) {
				t.Errorf("%s still contains repo-specific rule %q", name, leaked)
			}
		}
	}
}

func TestSpecialistGateRoles_DeliveryVerificationContract(t *testing.T) {
	for _, tc := range []struct {
		roleKey, skillName string
	}{
		{"security-reviewer", "multica-security-review"},
		{"migration-reviewer", "multica-migration-review"},
		{"experience-validation-engineer", "multica-experience-validation"},
		{"agent-evaluator", "multica-agent-evaluation"},
	} {
		role, ok := AgentRoleTemplateByKey(tc.roleKey)
		if !ok {
			t.Fatalf("role %q missing", tc.roleKey)
		}
		skill, ok := RoleSkillTemplateByName(tc.skillName)
		if !ok {
			t.Fatalf("skill %q missing", tc.skillName)
		}
		for kind, body := range map[string]string{"role": role.Instructions(), "skill": skill.Content} {
			for _, marker := range []string{"Delivery verification target", "multica-delivery", "multica-working-on-issues"} {
				if !strings.Contains(body, marker) {
					t.Errorf("%s (%s) missing %q", tc.roleKey, kind, marker)
				}
			}
		}
	}
}

func TestVisualArchitectureSkill_Contract(t *testing.T) {
	tpl, ok := RoleSkillTemplateByName("multica-visual-architecture")
	if !ok {
		t.Fatal("multica-visual-architecture skill missing from registry")
	}
	if tpl.Version != 1 {
		t.Errorf("version = %d, want 1", tpl.Version)
	}
	if len(tpl.Description) == 0 || len(tpl.Description) > maxDescriptionChars {
		t.Errorf("description length = %d, want (0, %d]", len(tpl.Description), maxDescriptionChars)
	}

	// Verify strict YAML frontmatter (Codex compatibility).
	rest, ok := strings.CutPrefix(tpl.Content, "---\n")
	if !ok {
		t.Fatal("SKILL.md must start with --- frontmatter")
	}
	end := strings.Index(rest, "\n---")
	if end < 0 {
		t.Fatal("SKILL.md frontmatter missing closing ---")
	}
	var fm map[string]any
	if err := yaml.Unmarshal([]byte(rest[:end]), &fm); err != nil {
		t.Fatalf("SKILL.md frontmatter is not valid YAML: %v", err)
	}

	// Verify key authoring and renderer guardrails stay present.
	for _, marker := range []string{
		"触发边界", "图型选型映射", "代码事实锚定", "htmlLabels: false",
		`sandbox="allow-scripts"`, "references/mermaid-guardrails.md", "references/html-template.md",
	} {
		if !strings.Contains(tpl.Content, marker) {
			t.Errorf("SKILL.md missing contract marker %q", marker)
		}
	}

	// Verify both supporting reference files are bundled.
	gotFiles := make(map[string]bool, len(tpl.Files))
	for _, f := range tpl.Files {
		gotFiles[f.Path] = true
	}
	for _, wantPath := range []string{"references/mermaid-guardrails.md", "references/html-template.md"} {
		if !gotFiles[wantPath] {
			t.Errorf("missing bundled reference file %q", wantPath)
		}
	}
}
