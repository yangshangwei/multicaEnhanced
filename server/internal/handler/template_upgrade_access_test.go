package handler

import (
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
)

// A held workspace lock is contention, not a missing role. Reporting it as
// "human workspace administrator required" sent administrators to check a
// permission they already had instead of retrying.
func TestTemplateUpgradeLockBusyIsRetryable(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	holder, err := testPool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer holder.Rollback(t.Context())
	if _, err := holder.Exec(t.Context(), "SELECT id FROM workspace WHERE id=$1 FOR UPDATE", testWorkspaceID); err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		name string
		call http.HandlerFunc
		req  *http.Request
	}{
		{"check", testHandler.CheckTemplateUpgrades, upgradeRequest("GET", nil)},
		{"history", testHandler.TemplateUpgradeHistory, upgradeRequest("GET", nil)},
		{"apply", testHandler.ApplyTemplateUpgrades, upgradeRequest("POST", map[string]any{"confirmed": true, "changes": []any{
			map[string]any{"kind": "agent", "id": uuid.NewString(), "revision": "r", "action": "upgrade"},
		}})},
	} {
		t.Run(tc.name, func(t *testing.T) {
			out := testutil.Call(t, tc.call, tc.req).Want(http.StatusConflict).Map()
			if out["error"] != "artifact_authority_busy" {
				t.Fatalf("lock contention reported as %v, want artifact_authority_busy", out)
			}
		})
	}
}

// A member without the owner/admin role is still a permission refusal.
func TestTemplateUpgradeMemberRoleDenied(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	user := dbfx.User(t, "Template upgrade member", "template-member-"+uuid.NewString()+"@example.invalid")
	dbfx.Member(t, testWorkspaceID, user, "member")
	r := newRequest("GET", "/api/template-upgrades", nil)
	r.Header.Set("X-User-ID", user)
	r = r.WithContext(auth.WithAuthenticatedPrincipal(r.Context(), auth.AuthenticatedPrincipal{Kind: auth.CredentialJWT, UserID: user, ExpiresAt: time.Now().Add(time.Hour)}))
	out := testutil.Call(t, testHandler.CheckTemplateUpgrades, r).Want(http.StatusForbidden).Map()
	if out["error"] != "human workspace administrator required" {
		t.Fatalf("member refusal = %v", out)
	}
}

// Built-in skill files come from fs.WalkDir order; saved files are sorted by
// path. An unchanged skill must not read as customized because the two
// orders differ.
func TestTemplateItemClassifyIgnoresLatestFileOrder(t *testing.T) {
	files := []service.AgentSkillFileData{{Path: "b.md", Content: "two"}, {Path: "a.md", Content: "one"}}
	item := templateItem{
		Kind: "skill", Key: "multica-unlisted-order-probe", OriginVersion: 1, LatestVersion: 1,
		Current: templateBundle{Content: "body", Description: "desc", Files: []service.AgentSkillFileData{files[1], files[0]}},
		Latest:  templateBundle{Content: "body", Description: "desc", Files: files},
	}
	item.classify()
	if item.State != "current" {
		t.Fatalf("identical bundle in a different file order classified as %q, want current", item.State)
	}
	if files[0].Path != "b.md" {
		t.Fatal("classify reordered the caller's built-in file slice")
	}
}
