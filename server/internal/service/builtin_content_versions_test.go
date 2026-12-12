package service

import (
	"slices"
	"strings"
	"testing"
)

func TestBuiltinContentVersionCurrent(t *testing.T) {
	check := func(kind, key, content, description string, files []AgentSkillFileData, version int32) {
		t.Helper()
		if got := BuiltinContentVersion(kind, key, content, description, files, 0); got != version {
			t.Errorf("%s/%s content = v%d, want v%d independently of provenance", kind, key, got, version)
		}
		if !BuiltinContentMatchesOrigin(kind, key, content, description, files, version) ||
			BuiltinContentMatchesOrigin(kind, key, content, description, files, 0) ||
			BuiltinContentMatchesOrigin(kind, key, content, description, files, version+1) {
			t.Errorf("%s/%s origin mismatch", kind, key)
		}
		if got := BuiltinContentVersion(kind, key, content+"\n", description, files, version); got != 0 {
			t.Errorf("%s/%s accepted an edited trailing newline as v%d", kind, key, got)
		}
	}
	for _, role := range AllAgentRoleTemplates() {
		check("agent", role.Key, role.Instructions(), "", nil, role.Version)
	}
	for _, squad := range SquadTemplates() {
		check("squad", squad.Key, squad.Instructions(), "", nil, squad.Version)
	}
	for _, skill := range RoleSkillTemplates() {
		check("skill", skill.Name, skill.Content, skill.Description, skill.Files, skill.Version)
	}
}

func TestBuiltinContentVersionHistoricalVariants(t *testing.T) {
	// The glossary edit in c6826c0d1 changed both texts without a version bump.
	role, _ := AgentRoleTemplateByKey("product-analyst")
	method, _ := RoleSkillTemplateByName("multica-requirement-clarification")
	for _, tc := range []struct {
		kind, key, current, description string
		version                         int32
	}{
		{"agent", role.Key, role.Instructions(), "", 1},
		{"skill", method.Name, method.Content, method.Description, 3},
	} {
		old := strings.ReplaceAll(tc.current, "工作空间", "工作区")
		if old == tc.current || !BuiltinContentMatchesOrigin(tc.kind, tc.key, old, tc.description, nil, tc.version) {
			t.Errorf("%s early v%d unrecognized", tc.key, tc.version)
		}
		if got := BuiltinContentVersion(tc.kind, tc.key, old, tc.description, nil, 99); got != tc.version {
			t.Errorf("%s historic version = %d", tc.key, got)
		}
		if BuiltinContentMatchesOrigin(tc.kind, tc.key, old, tc.description, nil, tc.version+1) {
			t.Errorf("%s accepted mismatched origin", tc.key)
		}
	}
	// The same instructions were shipped with two distinct creation versions (v2 and v3).
	lead, _ := AgentRoleTemplateByKey("release-lead")
	leadV4 := strings.Replace(lead.Instructions(), "\n\n迁移审查员的结果评论不会唤醒你。部署启用了本小队的平台回传时，审查员执行结束后平台会向原队长发送受控通知；通知不是审查结论，回读审查员的实际结果再决定下一步。未启用时由人类提及小队接回。", "", 1)
	leadV2V3 := strings.Replace(leadV4, "\n| 发布后同一产物的基线、观察窗口与恢复/回滚信号验证 | 可靠性工程师 |", "", 1)
	if leadV4 == lead.Instructions() || leadV2V3 == leadV4 {
		t.Fatal("release lead fixture no longer matches the shipped text")
	}
	if !BuiltinContentMatchesOrigin("agent", lead.Key, leadV2V3, "", nil, 2) ||
		BuiltinContentVersion("agent", lead.Key, leadV2V3, "", nil, 2) != 3 {
		t.Fatal("v2 release lead should match its origin and also v3")
	}
	if !BuiltinContentMatchesOrigin("agent", lead.Key, leadV4, "", nil, 4) || BuiltinContentVersion("agent", lead.Key, leadV4, "", nil, 4) != 4 {
		t.Fatal("v4 release lead copies must stay recognized after the v5 release")
	}
	reviewer, _ := AgentRoleTemplateByKey("code-reviewer")
	if BuiltinContentMatchesOrigin("agent", reviewer.Key, reviewer.Instructions(), "", nil, 2) ||
		BuiltinContentVersion("agent", reviewer.Key, reviewer.Instructions(), "", nil, 2) != 3 {
		t.Fatal("v3 reviewer instructions must not imply v3 provenance")
	}
}

func TestBuiltinContentVersionSkillBundle(t *testing.T) {
	skill, _ := RoleSkillTemplateByName("multica-agent-evaluation")
	check := func(description string, files []AgentSkillFileData) int32 {
		return BuiltinContentVersion("skill", skill.Name, skill.Content, description, files, skill.Version)
	}
	files := slices.Clone(skill.Files)
	files[0].SHA256 = "derived"
	files[0].SizeBytes = 1
	if check(skill.Description, files) != skill.Version || check(skill.Description+" ", files) != 0 || check(skill.Description, nil) != 0 {
		t.Fatal("description and file bodies are authoritative, cached hashes and sizes are not")
	}
	files[0].Content += " "
	if check(skill.Description, files) != 0 {
		t.Fatal("edited supporting file accepted")
	}
	files = append([]AgentSkillFileData{{Path: "z.md", Content: "extra"}}, skill.Files...)
	original := slices.Clone(files)
	if check(skill.Description, files) != 0 || !slices.Equal(files, original) {
		t.Fatal("extra files accepted or reordered in place")
	}
}
