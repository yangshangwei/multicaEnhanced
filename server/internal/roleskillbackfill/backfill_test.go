package roleskillbackfill

import (
	"context"
	"os"
	"slices"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/multica-ai/multica/server/internal/service"
)

func testDatabaseURL(t *testing.T) string {
	t.Helper()
	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		dbURL = "postgres://multica:multica@localhost:5432/multica?sslmode=disable"
	}
	return dbURL
}

func openTestPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, testDatabaseURL(t))
	if err != nil {
		t.Skipf("database unavailable: %v", err)
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		t.Skipf("database ping failed: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func TestTemplateKeysForSkill_VisualArchitecture(t *testing.T) {
	got := TemplateKeysForSkill(VisualArchitectureSkillName)
	want := []string{
		"product-analyst",
		"architect",
		"implementer",
		"diagnostician",
		"technical-writer",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("TemplateKeysForSkill(%q) = %v, want %v", VisualArchitectureSkillName, got, want)
	}
}

func TestBackfillVisualArchitecture_MaterializesAndPreservesExistingCopies(t *testing.T) {
	pool := openTestPool(t)
	ctx := context.Background()

	userID := uuid.NewString()
	wsFresh := uuid.NewString()
	wsExisting := uuid.NewString()
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM agent_skill WHERE agent_id IN (SELECT id FROM agent WHERE workspace_id IN ($1, $2))`, wsFresh, wsExisting)
		_, _ = pool.Exec(ctx, `DELETE FROM skill_file WHERE skill_id IN (SELECT id FROM skill WHERE workspace_id IN ($1, $2))`, wsFresh, wsExisting)
		_, _ = pool.Exec(ctx, `DELETE FROM skill WHERE workspace_id IN ($1, $2)`, wsFresh, wsExisting)
		_, _ = pool.Exec(ctx, `DELETE FROM agent WHERE workspace_id IN ($1, $2)`, wsFresh, wsExisting)
		_, _ = pool.Exec(ctx, `DELETE FROM workspace WHERE id IN ($1, $2)`, wsFresh, wsExisting)
		_, _ = pool.Exec(ctx, `DELETE FROM "user" WHERE id = $1`, userID)
	})

	if _, err := pool.Exec(ctx, `INSERT INTO "user" (id, email, name) VALUES ($1, $2, 'Backfill Tester')`, userID, "backfill-"+userID+"@example.com"); err != nil {
		t.Fatalf("insert user: %v", err)
	}
	for _, ws := range []struct {
		id   string
		slug string
	}{
		{wsFresh, "backfill-fresh-" + wsFresh[:8]},
		{wsExisting, "backfill-existing-" + wsExisting[:8]},
	} {
		if _, err := pool.Exec(ctx, `INSERT INTO workspace (id, name, slug) VALUES ($1, $2, $3)`, ws.id, ws.slug, ws.slug); err != nil {
			t.Fatalf("insert workspace %s: %v", ws.slug, err)
		}
	}

	insertAgent := func(wsID, name, templateKey string, archived bool) string {
		id := uuid.NewString()
		archivedSQL := "NULL"
		if archived {
			archivedSQL = "now()"
		}
		_, err := pool.Exec(ctx, `
			INSERT INTO agent (id, workspace_id, name, instructions, runtime_mode, owner_id, template_key, template_version, autonomy_level, archived_at)
			VALUES ($1, $2, $3, 'test instructions', 'local', $4, $5, 1, 'contributor', `+archivedSQL+`)
		`, id, wsID, name, userID, templateKey)
		if err != nil {
			t.Fatalf("insert agent %s: %v", name, err)
		}
		return id
	}

	// Fresh workspace: all 5 target roles + 3 non-target/archived/custom agents.
	paID := insertAgent(wsFresh, "Product Analyst", "product-analyst", false)
	archID := insertAgent(wsFresh, "Architect", "architect", false)
	implID := insertAgent(wsFresh, "Implementer", "implementer", false)
	diagID := insertAgent(wsFresh, "Diagnostician", "diagnostician", false)
	writerID := insertAgent(wsFresh, "Technical Writer", "technical-writer", false)
	reviewerID := insertAgent(wsFresh, "Code Reviewer", "code-reviewer", false)
	customID := insertAgent(wsFresh, "Custom Agent", "", false)
	archivedID := insertAgent(wsFresh, "Archived Architect", "architect", true)

	// Existing workspace: already has a customized copy of multica-visual-architecture
	// and one agent with enabled = false plus one agent missing the binding.
	existingSkillID := uuid.NewString()
	const customDesc = "Workspace custom visual architecture"
	const customBody = "# Team Custom Visual Architecture"
	if _, err := pool.Exec(ctx, `
		INSERT INTO skill (id, workspace_id, name, description, content, config, created_by)
		VALUES ($1, $2, $3, $4, $5, '{"team_note":"keep"}'::jsonb, $6)
	`, existingSkillID, wsExisting, VisualArchitectureSkillName, customDesc, customBody, userID); err != nil {
		t.Fatalf("insert existing skill: %v", err)
	}
	disabledArchID := insertAgent(wsExisting, "Disabled Architect", "architect", false)
	if _, err := pool.Exec(ctx, `INSERT INTO agent_skill (agent_id, skill_id, enabled) VALUES ($1, $2, false)`, disabledArchID, existingSkillID); err != nil {
		t.Fatalf("insert disabled binding: %v", err)
	}
	missingImplID := insertAgent(wsExisting, "Missing Implementer", "implementer", false)

	res, err := BackfillVisualArchitecture(ctx, pool, Options{})
	if err != nil {
		t.Fatalf("BackfillVisualArchitecture failed: %v", err)
	}
	if res.WorkspacesVisited < 2 || res.SkillsCreated < 1 || res.BindingsCreated < 6 {
		t.Fatalf("unexpected backfill result: %+v", res)
	}

	// Verify wsFresh materialized the embedded skill with metadata and supporting files.
	tpl, ok := service.RoleSkillTemplateByName(VisualArchitectureSkillName)
	if !ok {
		t.Fatal("embedded multica-visual-architecture missing")
	}
	var freshSkillID, gotDesc, gotBody, gotOriginType, gotCategory, gotIcon string
	var gotVersion int32
	if err := pool.QueryRow(ctx, `
		SELECT id::text, description, content,
		       config->'origin'->>'type', (config->'origin'->>'version')::int,
		       config->'presentation'->>'category', config->'presentation'->>'icon'
		FROM skill
		WHERE workspace_id = $1 AND name = $2
	`, wsFresh, VisualArchitectureSkillName).Scan(&freshSkillID, &gotDesc, &gotBody, &gotOriginType, &gotVersion, &gotCategory, &gotIcon); err != nil {
		t.Fatalf("read materialized skill: %v", err)
	}
	if gotDesc != tpl.Description || gotBody != tpl.Content || gotOriginType != roleSkillOriginType || gotVersion != tpl.Version || gotCategory != "design" || gotIcon != "workflow" {
		t.Errorf("materialized skill mismatch: origin=%s v%d presentation=%s/%s", gotOriginType, gotVersion, gotCategory, gotIcon)
	}
	var fileCount int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM skill_file WHERE skill_id = $1`, freshSkillID).Scan(&fileCount); err != nil {
		t.Fatalf("count skill_file: %v", err)
	}
	if fileCount != len(tpl.Files) {
		t.Errorf("skill_file count = %d, want %d", fileCount, len(tpl.Files))
	}

	// Verify all 5 target roles in wsFresh received an enabled binding.
	for _, id := range []string{paID, archID, implID, diagID, writerID} {
		var enabled bool
		if err := pool.QueryRow(ctx, `SELECT enabled FROM agent_skill WHERE agent_id = $1 AND skill_id = $2`, id, freshSkillID).Scan(&enabled); err != nil {
			t.Errorf("target agent %s missing binding: %v", id, err)
		} else if !enabled {
			t.Errorf("target agent %s binding disabled, want enabled", id)
		}
	}

	// Verify non-target, custom, and archived agents were untouched.
	for _, id := range []string{reviewerID, customID, archivedID} {
		var count int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM agent_skill WHERE agent_id = $1 AND skill_id = $2`, id, freshSkillID).Scan(&count); err != nil {
			t.Fatalf("check non-target agent %s: %v", id, err)
		}
		if count != 0 {
			t.Errorf("non-target agent %s unexpectedly bound to visual architecture", id)
		}
	}

	// Verify wsExisting preserved customized skill content and disabled binding,
	// while attaching the existing skill to missingImplID.
	var keptDesc, keptBody string
	if err := pool.QueryRow(ctx, `SELECT description, content FROM skill WHERE id = $1`, existingSkillID).Scan(&keptDesc, &keptBody); err != nil {
		t.Fatalf("read existing skill: %v", err)
	}
	if keptDesc != customDesc || keptBody != customBody {
		t.Errorf("existing customized skill was overwritten: desc=%q body=%q", keptDesc, keptBody)
	}
	var disabledStillFalse bool
	if err := pool.QueryRow(ctx, `SELECT enabled FROM agent_skill WHERE agent_id = $1 AND skill_id = $2`, disabledArchID, existingSkillID).Scan(&disabledStillFalse); err != nil {
		t.Fatalf("read disabled binding: %v", err)
	}
	if disabledStillFalse {
		t.Error("disabled agent_skill binding was flipped back to enabled")
	}
	var missingNowEnabled bool
	if err := pool.QueryRow(ctx, `SELECT enabled FROM agent_skill WHERE agent_id = $1 AND skill_id = $2`, missingImplID, existingSkillID).Scan(&missingNowEnabled); err != nil || !missingNowEnabled {
		t.Errorf("missing implementer binding = %t (err=%v), want enabled", missingNowEnabled, err)
	}

	// Second pass must be a complete no-op for our workspaces.
	res2, err := BackfillVisualArchitecture(ctx, pool, Options{})
	if err != nil {
		t.Fatalf("second BackfillVisualArchitecture failed: %v", err)
	}
	if res2.WorkspacesVisited != 0 || res2.SkillsCreated != 0 || res2.BindingsCreated != 0 {
		t.Errorf("second pass was not a no-op: %+v", res2)
	}
}
