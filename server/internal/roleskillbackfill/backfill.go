// Package roleskillbackfill backfills newly added built-in role skills onto
// existing workspace agents created from matching role templates.
package roleskillbackfill

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/multica-ai/multica/server/internal/service"
	skillpkg "github.com/multica-ai/multica/server/internal/skill"
	"github.com/multica-ai/multica/server/internal/util"
)

const (
	// VisualArchitectureSkillName is the embedded role skill backfilled onto
	// existing workspace agents whose role template now carries it by default.
	VisualArchitectureSkillName = "multica-visual-architecture"

	roleSkillOriginType = "builtin_role_skill"
)

// Result summarizes the work performed by a backfill pass.
type Result struct {
	WorkspacesVisited int
	SkillsCreated     int
	BindingsCreated   int
}

// Options configures a role-skill backfill run. Zero values are production-safe.
type Options struct {
	Logger *slog.Logger
}

// TemplateKeysForSkill returns every built-in agent role template key whose
// default RoleSkills includes skillName, in registry order.
func TemplateKeysForSkill(skillName string) []string {
	var keys []string
	for _, tpl := range service.AllAgentRoleTemplates() {
		if slices.Contains(tpl.RoleSkills, skillName) {
			keys = append(keys, tpl.Key)
		}
	}
	return keys
}

// BackfillVisualArchitecture materializes multica-visual-architecture (if
// absent) in every workspace that has live user agents created from a role
// template carrying that skill, and attaches the skill to those agents when no
// binding exists yet.
//
// Invariants:
//   - Existing workspace copies of the skill are reused as-is, never overwritten.
//   - Existing agent_skill rows (including enabled = false) are preserved via
//     ON CONFLICT DO NOTHING, respecting owner preferences.
//   - Archived agents and system carriers (kind != 'user') are skipped.
//   - Safe to re-run: a second pass performs zero writes.
func BackfillVisualArchitecture(ctx context.Context, pool *pgxpool.Pool, opts Options) (Result, error) {
	return BackfillRoleSkill(ctx, pool, VisualArchitectureSkillName, opts)
}

// BackfillRoleSkill materializes skillName and binds it onto existing live
// template agents whose role template lists skillName in RoleSkills.
func BackfillRoleSkill(ctx context.Context, pool *pgxpool.Pool, skillName string, opts Options) (Result, error) {
	log := opts.Logger
	if log == nil {
		log = slog.Default()
	}

	roleSkill, ok := service.RoleSkillTemplateByName(skillName)
	if !ok {
		return Result{}, fmt.Errorf("role skill %q is not embedded in this binary", skillName)
	}
	templateKeys := TemplateKeysForSkill(skillName)
	if len(templateKeys) == 0 {
		return Result{}, nil
	}

	// Find workspaces with at least one live template agent missing a binding to
	// this skill. Reading first keeps already-migrated databases at a single
	// read-only query with zero write transactions.
	wsRows, err := pool.Query(ctx, `
		SELECT DISTINCT a.workspace_id
		FROM agent a
		WHERE a.kind = 'user'
		  AND a.archived_at IS NULL
		  AND a.template_key = ANY($1::text[])
		  AND NOT EXISTS (
		      SELECT 1
		      FROM agent_skill ask
		      JOIN skill s ON s.id = ask.skill_id
		      WHERE ask.agent_id = a.id
		        AND s.workspace_id = a.workspace_id
		        AND s.name = $2
		  )
		ORDER BY a.workspace_id
	`, templateKeys, roleSkill.Name)
	if err != nil {
		return Result{}, fmt.Errorf("list workspaces for role skill backfill %q: %w", roleSkill.Name, err)
	}
	var workspaceIDs []pgtype.UUID
	for wsRows.Next() {
		var wsID pgtype.UUID
		if err := wsRows.Scan(&wsID); err != nil {
			wsRows.Close()
			return Result{}, fmt.Errorf("scan workspace id for role skill backfill %q: %w", roleSkill.Name, err)
		}
		workspaceIDs = append(workspaceIDs, wsID)
	}
	if err := wsRows.Err(); err != nil {
		wsRows.Close()
		return Result{}, fmt.Errorf("iterate workspaces for role skill backfill %q: %w", roleSkill.Name, err)
	}
	wsRows.Close()

	var result Result
	for _, wsID := range workspaceIDs {
		createdSkill, createdBindings, err := backfillWorkspace(ctx, pool, wsID, roleSkill, templateKeys)
		if err != nil {
			return result, fmt.Errorf("backfill role skill %q in workspace %s: %w", roleSkill.Name, util.UUIDToString(wsID), err)
		}
		result.WorkspacesVisited++
		if createdSkill {
			result.SkillsCreated++
		}
		result.BindingsCreated += createdBindings
	}

	log.Info("role skill backfill complete",
		"skill", roleSkill.Name,
		"workspaces", result.WorkspacesVisited,
		"skills_created", result.SkillsCreated,
		"bindings_created", result.BindingsCreated)
	return result, nil
}

type targetAgent struct {
	id      pgtype.UUID
	ownerID pgtype.UUID
}

func backfillWorkspace(
	ctx context.Context,
	pool *pgxpool.Pool,
	wsID pgtype.UUID,
	roleSkill service.RoleSkillTemplate,
	templateKeys []string,
) (createdSkill bool, createdBindings int, err error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return false, 0, err
	}
	defer tx.Rollback(ctx)

	// Share the same per-workspace advisory lock as agent_template.go so
	// concurrent role-skill materialization cannot race on (workspace_id, name).
	if _, err := tx.Exec(ctx,
		`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
		"role-skill:"+util.UUIDToString(wsID),
	); err != nil {
		return false, 0, err
	}

	rows, err := tx.Query(ctx, `
		SELECT a.id, a.owner_id
		FROM agent a
		WHERE a.workspace_id = $1
		  AND a.kind = 'user'
		  AND a.archived_at IS NULL
		  AND a.template_key = ANY($2::text[])
		  AND NOT EXISTS (
		      SELECT 1
		      FROM agent_skill ask
		      JOIN skill s ON s.id = ask.skill_id
		      WHERE ask.agent_id = a.id
		        AND s.workspace_id = a.workspace_id
		        AND s.name = $3
		  )
		ORDER BY a.id
	`, wsID, templateKeys, roleSkill.Name)
	if err != nil {
		return false, 0, err
	}
	var targets []targetAgent
	for rows.Next() {
		var target targetAgent
		if err := rows.Scan(&target.id, &target.ownerID); err != nil {
			rows.Close()
			return false, 0, err
		}
		targets = append(targets, target)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return false, 0, err
	}
	rows.Close()

	if len(targets) == 0 {
		return false, 0, tx.Commit(ctx)
	}

	var creatorID pgtype.UUID
	for _, target := range targets {
		if target.ownerID.Valid {
			creatorID = target.ownerID
			break
		}
	}

	var skillID pgtype.UUID
	err = tx.QueryRow(ctx, `
		SELECT id
		FROM skill
		WHERE workspace_id = $1 AND name = $2
	`, wsID, roleSkill.Name).Scan(&skillID)
	if errors.Is(err, pgx.ErrNoRows) {
		configJSON, marshalErr := json.Marshal(skillpkg.NormalizePresentation(map[string]any{
			"origin": map[string]any{
				"type":    roleSkillOriginType,
				"name":    roleSkill.Name,
				"version": roleSkill.Version,
			},
			"presentation": map[string]any{
				"category": roleSkill.Category,
				"icon":     roleSkill.Icon,
			},
		}))
		if marshalErr != nil {
			return false, 0, marshalErr
		}
		if err := tx.QueryRow(ctx, `
			INSERT INTO skill (workspace_id, name, description, content, config, created_by)
			VALUES ($1, $2, $3, $4, $5, $6)
			RETURNING id
		`, wsID,
			util.SanitizeTextForPostgres(roleSkill.Name),
			util.SanitizeTextForPostgres(roleSkill.Description),
			util.SanitizeTextForPostgres(roleSkill.Content),
			configJSON,
			creatorID,
		).Scan(&skillID); err != nil {
			return false, 0, err
		}
		for _, file := range roleSkill.Files {
			if skillpkg.IsReservedContentPath(file.Path) {
				continue
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO skill_file (skill_id, path, content)
				VALUES ($1, $2, $3)
				ON CONFLICT (skill_id, path) DO UPDATE SET
				    content = EXCLUDED.content,
				    updated_at = now()
			`, skillID,
				util.SanitizeTextForPostgres(file.Path),
				util.SanitizeTextForPostgres(file.Content),
			); err != nil {
				return false, 0, err
			}
		}
		createdSkill = true
	} else if err != nil {
		return false, 0, err
	}

	for _, target := range targets {
		tag, err := tx.Exec(ctx, `
			WITH locked_agent AS MATERIALIZED (
			    SELECT id FROM agent WHERE id = $1::uuid FOR UPDATE
			)
			INSERT INTO agent_skill (agent_id, skill_id)
			SELECT id, $2::uuid FROM locked_agent
			ON CONFLICT DO NOTHING
		`, target.id, skillID)
		if err != nil {
			return false, 0, err
		}
		if tag.RowsAffected() > 0 {
			createdBindings++
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return false, 0, err
	}
	return createdSkill, createdBindings, nil
}
