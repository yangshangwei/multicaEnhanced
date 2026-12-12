package handler

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/auth"
	skillpkg "github.com/multica-ai/multica/server/internal/skill"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func upgradeRequest(method string, body any) *http.Request {
	r := newRequest(method, "/api/template-upgrades", body)
	return r.WithContext(auth.WithAuthenticatedPrincipal(r.Context(), auth.AuthenticatedPrincipal{Kind: auth.CredentialJWT, UserID: testUserID, ExpiresAt: time.Now().Add(time.Hour)}))
}

func inspectTemplates(t *testing.T) map[string]templateItem {
	t.Helper()
	var response struct {
		Items []templateItem `json:"items"`
	}
	testutil.Call(t, testHandler.CheckTemplateUpgrades, upgradeRequest("GET", nil)).Want(200).JSON(&response)
	byKey := map[string]templateItem{}
	for _, item := range response.Items {
		byKey[item.Key] = item
	}
	return byKey
}

func upgradeChange(item templateItem, action string) map[string]any {
	return map[string]any{"id": item.ID, "kind": item.Kind, "revision": item.Revision, "action": action}
}

func applyUpgrades(t *testing.T, want int, changes ...map[string]any) *testutil.Response {
	t.Helper()
	return testutil.Call(t, testHandler.ApplyTemplateUpgrades, upgradeRequest("POST", map[string]any{"confirmed": true, "changes": changes})).Want(want)
}

func TestTemplateUpgradeBatch(t *testing.T) {
	squad := staffSquad(t, "feature-delivery", nil)
	dbfx.Cleanup(t, "DELETE FROM template_upgrade WHERE workspace_id=$1", testWorkspaceID)
	old, err := os.ReadFile("testdata/template_upgrade/implementer-v1.md")
	if err != nil {
		t.Fatal(err)
	}
	legacy := strings.TrimRight(string(old), "\n")
	dbfx.Exec(t, "UPDATE agent SET template_version=1,instructions=$1 WHERE workspace_id=$2 AND template_key='implementer'", legacy, testWorkspaceID)
	dbfx.Exec(t, "UPDATE agent SET template_version=1,instructions='local reviewer' WHERE workspace_id=$1 AND template_key='code-reviewer'", testWorkspaceID)
	dbfx.Exec(t, "UPDATE squad SET instructions='local policy' WHERE id=$1", squad.Squad.ID)
	before := inspectTemplates(t)
	impl, review, team := before["implementer"], before["code-reviewer"], before["feature-delivery"]
	if impl.State != "upgradeable" || impl.ContentVersion != 1 || impl.LatestVersion != 3 || review.State != "customized" || review.Capability != "" || team.State != "customized" || len(team.Bindings) != 6 {
		t.Fatalf("unexpected inventory: %s %d %d %s %s %d", impl.State, impl.ContentVersion, impl.LatestVersion, review.State, team.State, len(team.Bindings))
	}
	next := upgradeChange(impl, "upgrade")
	testutil.Call(t, testHandler.ApplyTemplateUpgrades, upgradeRequest("POST", map[string]any{"changes": []any{next}})).Want(400)
	applyUpgrades(t, 409, next, upgradeChange(team, "upgrade"))
	if got := inspectTemplates(t)["implementer"].Current.Content; got != legacy {
		t.Fatal("partial batch committed")
	}
	merge := upgradeChange(review, "merge")
	merge["merged"] = map[string]string{"content": review.Latest.Content + "\nlocal reviewer"}
	policy := upgradeChange(team, "merge")
	policy["merged"] = map[string]string{"content": team.Latest.Content + "\nlocal policy"}
	var saved struct{ History []templateReceipt }
	applyUpgrades(t, 200, next, merge, policy).JSON(&saved)
	if len(saved.History) != 3 {
		t.Fatal("missing durable receipts")
	}
	applyUpgrades(t, 409, next)
	after := inspectTemplates(t)
	if after["implementer"].State != "current" || after["implementer"].OriginVersion != 1 || after["code-reviewer"].OriginVersion != 1 || after["code-reviewer"].Capability != "" || !strings.Contains(after["feature-delivery"].Current.Content, "local policy") {
		t.Fatal("lost local rule or changed creation authority")
	}
	var log struct{ History []templateReceipt }
	testutil.Call(t, testHandler.TemplateUpgradeHistory, upgradeRequest("GET", nil)).Want(200).JSON(&log)
	if len(log.History) != 3 {
		t.Fatal("history unavailable")
	}
	undo := upgradeChange(after["implementer"], "rollback")
	for _, entry := range log.History {
		if entry.TargetID == impl.ID {
			undo["history_id"] = entry.ID
		}
	}
	applyUpgrades(t, 200, undo)
	applyUpgrades(t, 409, undo)
	if inspectTemplates(t)["implementer"].Current.Content != legacy {
		t.Fatal("snapshot did not restore original bytes")
	}
}

func TestTemplateUpgradeSkillConflict(t *testing.T) {
	staffSquad(t, "feature-delivery", nil)
	dbfx.Cleanup(t, "DELETE FROM template_upgrade WHERE workspace_id=$1", testWorkspaceID)
	// The lead and the product analyst share this method in the feature-delivery roster.
	const key = "multica-requirement-clarification"
	item := inspectTemplates(t)[key]
	if item.State != "current" || len(item.Bindings) != 2 || !item.Bindings[0].Enabled || !item.Bindings[1].Enabled || !slices.Contains(item.Warnings, "shared_skill") {
		t.Fatal("missing active role skill")
	}
	dbfx.Exec(t, "UPDATE skill SET config='{}',content='team' WHERE id=$1", item.ID)
	item = inspectTemplates(t)[key]
	if item.State != "unverified" {
		t.Fatal("same name is not provenance")
	}
	applyUpgrades(t, 409, upgradeChange(item, "upgrade"))
	merge := upgradeChange(item, "merge")
	merge["merged"] = map[string]string{"content": "merged"}
	dbfx.Insert(t, "skill_file", testutil.Cols{"skill_id": item.ID, "path": "references/team.md", "content": "retain"})
	applyUpgrades(t, 409, merge)
	item = inspectTemplates(t)[key]
	merge["revision"] = item.Revision
	applyUpgrades(t, 200, merge)
	skills, err := testHandler.TaskService.LoadAgentSkills(t.Context(), parseUUID(item.Bindings[0].ID))
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, s := range skills {
		if s.Name == key {
			found = s.Content == "merged" && len(s.Files) == 1 && s.Files[0].Content == "retain"
		}
	}
	if !found {
		t.Fatal("runtime did not receive the merged bundle")
	}
	dbfx.Exec(t, "UPDATE agent_skill SET enabled=false WHERE skill_id=$1", item.ID)
	agent := inspectTemplates(t)["product-analyst"]
	if len(agent.Warnings) == 0 {
		t.Fatal("disabled skill hidden")
	}
	if auth.TaskCapabilityProfile(agent.Key, agent.OriginVersion) != agent.Capability {
		t.Fatal("capability mismatch")
	}
}

func TestTemplateUpgradeHumanOnly(t *testing.T) {
	for _, kind := range []auth.CredentialKind{auth.CredentialTask, auth.CredentialCloud} {
		r := upgradeRequest("GET", nil)
		r = r.WithContext(auth.WithAuthenticatedPrincipal(r.Context(), auth.AuthenticatedPrincipal{Kind: kind, UserID: testUserID}))
		testutil.Call(t, testHandler.CheckTemplateUpgrades, r).Want(403)
	}
}

func TestTemplateUpgradeConcurrentEditors(t *testing.T) {
	staffSquad(t, "feature-delivery", nil)
	dbfx.Cleanup(t, "DELETE FROM template_upgrade WHERE workspace_id=$1", testWorkspaceID)
	item := inspectTemplates(t)["qa-engineer"]
	results := make(chan int, 2)
	for _, text := range []string{"first edit", "second edit"} {
		change := upgradeChange(item, "merge")
		change["merged"] = map[string]string{"content": text}
		r := upgradeRequest("POST", map[string]any{"confirmed": true, "changes": []any{change}})
		go func() { w := httptest.NewRecorder(); testHandler.ApplyTemplateUpgrades(w, r); results <- w.Code }()
	}
	codes := []int{<-results, <-results}
	slices.Sort(codes)
	if !slices.Equal(codes, []int{200, 409}) || dbfx.Count(t, "SELECT count(*) FROM template_upgrade WHERE target_id=$1", item.ID) != 1 {
		t.Fatalf("expected exactly one winner, got %v", codes)
	}
}

func TestTemplateUpgradeRefusesConflictingConfirmation(t *testing.T) {
	r := upgradeRequest("POST", nil)
	r.Body = io.NopCloser(strings.NewReader(`{"confirmed":false,"Confirmed":true,"changes":[{"kind":"agent","action":"upgrade","id":"126d6d42-e5ea-4ee6-b161-570d9f3d4f6f","revision":"x"}]}`))
	testutil.Call(t, testHandler.ApplyTemplateUpgrades, r).Want(400)
}

func TestTemplateUpgradeSkillHistoryAndSource(t *testing.T) {
	const key = "multica-test-report"
	dbfx.Cleanup(t, "DELETE FROM template_upgrade WHERE workspace_id=$1", testWorkspaceID)
	legacy, err := os.ReadFile("testdata/template_upgrade/test-report-v2.md")
	if err != nil {
		t.Fatal(err)
	}
	description := skillpkg.ParseSkillFrontmatterMeta(string(legacy)).Description
	id := dbfx.Insert(t, "skill", testutil.Cols{"workspace_id": testWorkspaceID, "name": key, "description": description, "content": string(legacy), "config": `{"origin":{"type":"builtin_role_skill","name":"multica-test-report","version":2},"team_note":"retain"}`, "created_by": testUserID})
	old := inspectTemplates(t)[key]
	if old.State != "upgradeable" || old.ContentVersion != 2 {
		t.Fatal("pristine historical bundle not recognized")
	}
	var result struct{ History []templateReceipt }
	applyUpgrades(t, 200, upgradeChange(old, "upgrade")).JSON(&result)
	current := inspectTemplates(t)[key]
	if current.OriginVersion != 2 || current.ContentVersion != 3 || current.Revision != result.History[0].Revision || dbfx.Count(t, "SELECT count(*) FROM skill WHERE id=$1 AND config->>'team_note'='retain'", id) != 1 {
		t.Fatal("updated metadata or inconsistent receipt")
	}
	undo := upgradeChange(current, "rollback")
	undo["history_id"] = result.History[0].ID
	applyUpgrades(t, 200, undo)
	if inspectTemplates(t)[key].Current.Content != string(legacy) {
		t.Fatal("rollback changed original bytes")
	}
	dbfx.Exec(t, "UPDATE skill SET name='custom-tests',config=$2 WHERE id=$1", id, `{"template_source":{"name":"multica-test-report","version":2}}`)
	custom := inspectTemplates(t)[key]
	if custom.ID != id || custom.State != "unverified" || custom.ContentVersion != 2 || !slices.Contains(custom.Warnings, "informational_source") {
		t.Fatal("renamed copy should be visible for comparison but never trusted as an official original")
	}
	applyUpgrades(t, 409, upgradeChange(custom, "upgrade"))
}

func TestTemplateUpgradeRecognizesPreviouslyAppliedRelease(t *testing.T) {
	const key = "multica-test-report"
	legacy, err := os.ReadFile("testdata/template_upgrade/test-report-v2.md")
	if err != nil {
		t.Fatal(err)
	}
	description := skillpkg.ParseSkillFrontmatterMeta(string(legacy)).Description
	id := dbfx.Insert(t, "skill", testutil.Cols{"workspace_id": testWorkspaceID, "name": key, "description": description, "content": string(legacy), "config": `{"origin":{"type":"builtin_role_skill","name":"multica-test-report","version":1}}`, "created_by": testUserID})
	if inspectTemplates(t)[key].State != "customized" {
		t.Fatal("unexpected v2 content on v1 origin needs confirmation")
	}
	dbfx.Insert(t, "template_upgrade", testutil.Cols{"workspace_id": testWorkspaceID, "actor_id": testUserID, "kind": "skill", "target_id": id, "template_key": key, "action": "upgrade", "before_content": `{"content":"earlier"}`, "after_digest": templateDigest(templateBundle{Content: string(legacy), Description: description}), "revision": "v2-receipt"})
	next := inspectTemplates(t)[key]
	if next.State != "upgradeable" || next.OriginVersion != 1 || next.ContentVersion != 2 {
		t.Fatal("confirmed v2 copy on v1 origin must be eligible for v3")
	}
	dbfx.Exec(t, "UPDATE skill SET content=content || ' local changes' WHERE id=$1", id)
	if inspectTemplates(t)[key].State != "customized" {
		t.Fatal("history cannot authorize a subsequent edit")
	}
}
