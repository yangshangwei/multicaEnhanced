package handler

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// These are saved workspace inputs for the next claim. Runtime policies,
// task-specific briefings and globally injected skills are not editable here.
type templateBundle struct {
	Content     string                       `json:"content"`
	Description string                       `json:"description,omitempty"`
	Files       []service.AgentSkillFileData `json:"files,omitempty"`
}
type templateBinding struct {
	ID      string `json:"id"`
	Key     string `json:"key"`
	Enabled bool   `json:"enabled"`
}
type templateItem struct {
	Kind           string            `json:"kind"`
	ID             string            `json:"id"`
	Name           string            `json:"name"`
	Key            string            `json:"key"`
	OriginVersion  int32             `json:"origin_version"`
	ContentVersion int32             `json:"content_version"`
	LatestVersion  int32             `json:"latest_version"`
	State          string            `json:"state"`
	Revision       string            `json:"revision"`
	Current        templateBundle    `json:"current"`
	Latest         templateBundle    `json:"latest"`
	AutonomyLevel  string            `json:"autonomy_level,omitempty"`
	Capability     string            `json:"capability,omitempty"`
	Bindings       []templateBinding `json:"bindings,omitempty"`
	Warnings       []string          `json:"warnings,omitempty"`
	updated        pgtype.Timestamptz
	appliedDigest  string
}

func templateDigest(v any) string {
	// Inputs consist only of typed JSON strings, integers, booleans and slices.
	raw, _ := json.Marshal(v)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func (item *templateItem) classify() {
	// PostgreSQL collation can differ from the binary ordering used by Go.
	byPath := func(a, b service.AgentSkillFileData) int { return strings.Compare(a.Path, b.Path) }
	slices.SortFunc(item.Current.Files, byPath)
	// Built-in files keep fs.WalkDir order; compare in the same order as the
	// saved copy. Sort a clone so a shared template slice is never reordered.
	item.Latest.Files = slices.Clone(item.Latest.Files)
	slices.SortFunc(item.Latest.Files, byPath)
	c := item.Current
	item.ContentVersion = service.BuiltinContentVersion(item.Kind, item.Key, c.Content, c.Description, c.Files, item.OriginVersion)
	switch {
	case item.OriginVersion <= 0 || item.OriginVersion > item.LatestVersion:
		item.State = "unverified"
	case c.Content == item.Latest.Content && c.Description == item.Latest.Description && slices.Equal(c.Files, item.Latest.Files):
		item.State = "current"
	case item.ContentVersion > 0 && item.appliedDigest != "" && templateDigest(c) == item.appliedDigest:
		item.State = "upgradeable"
	case service.BuiltinContentMatchesOrigin(item.Kind, item.Key, c.Content, c.Description, c.Files, item.OriginVersion):
		item.State = "upgradeable"
	default:
		item.State = "customized"
	}
	slices.SortFunc(item.Bindings, func(a, b templateBinding) int { return strings.Compare(a.ID, b.ID) })
	slices.Sort(item.Warnings)
	item.Revision = ""
	item.Revision = templateDigest([]any{item, instructionsUpdateTimestamp(item.updated)})
}

func templateInventory(ctx context.Context, q *db.Queries, ws pgtype.UUID) ([]templateItem, error) {
	releases, err := q.ListAppliedTemplateDigests(ctx, ws)
	if err != nil {
		return nil, err
	}
	type identity struct{ kind, id, key string }
	applied := map[identity]string{}
	for _, r := range releases {
		applied[identity{r.Kind, uuidToString(r.TargetID), r.TemplateKey}] = r.AfterDigest
	}
	agents, err := q.ListAgents(ctx, ws)
	if err != nil {
		return nil, err
	}
	squads, err := q.ListSquads(ctx, ws)
	if err != nil {
		return nil, err
	}
	members, err := q.ListSquadMemberPreviewRows(ctx, ws)
	if err != nil {
		return nil, err
	}
	links, err := q.ListAgentSkillsByWorkspace(ctx, ws)
	if err != nil {
		return nil, err
	}
	var names []string
	for _, t := range service.RoleSkillTemplates() {
		names = append(names, t.Name)
	}
	skills, err := q.ListTemplateSkills(ctx, db.ListTemplateSkillsParams{WorkspaceID: ws, Names: names})
	if err != nil {
		return nil, err
	}
	var ids []pgtype.UUID
	for _, s := range skills {
		ids = append(ids, s.ID)
	}
	files, err := q.ListSkillFilesBySkillIDs(ctx, ids)
	if err != nil {
		return nil, err
	}
	attachments := map[pgtype.UUID][]service.AgentSkillFileData{}
	for _, f := range files {
		attachments[f.SkillID] = append(attachments[f.SkillID], service.AgentSkillFileData{Path: f.Path, Content: f.Content})
	}
	byAgent, bySkill, rosters := map[pgtype.UUID][]templateBinding{}, map[pgtype.UUID][]templateBinding{}, map[pgtype.UUID][]templateBinding{}
	roles := map[pgtype.UUID]string{}
	for _, a := range agents {
		roles[a.ID] = a.TemplateKey
	}
	for _, b := range links {
		role, active := roles[b.AgentID]
		if !active {
			continue
		}
		byAgent[b.AgentID] = append(byAgent[b.AgentID], templateBinding{uuidToString(b.ID), b.Name, b.Enabled})
		bySkill[b.ID] = append(bySkill[b.ID], templateBinding{uuidToString(b.AgentID), role, b.Enabled})
	}
	for _, m := range members {
		if m.MemberType != "agent" {
			continue
		}
		key, active := roles[m.MemberID]
		rosters[m.SquadID] = append(rosters[m.SquadID], templateBinding{uuidToString(m.MemberID), key, active})
	}
	items := make([]templateItem, 0, len(agents)+len(squads)+len(skills))
	for _, s := range skills {
		var cfg struct {
			Source struct{ Name string } `json:"template_source"`
			Origin struct {
				Type, Name string
				Version    int32
			}
		}
		var origin int32
		key := s.Name
		informational := false
		if json.Unmarshal(s.Config, &cfg) == nil {
			if cfg.Origin.Type == roleSkillOriginType && cfg.Origin.Name == s.Name {
				origin = cfg.Origin.Version
			} else if cfg.Origin.Type == roleSkillOriginType && cfg.Origin.Name != "" {
				key, informational = cfg.Origin.Name, true
			} else if cfg.Source.Name != "" {
				key, informational = cfg.Source.Name, true
			}
		}
		t, ok := service.RoleSkillTemplateByName(key)
		if !ok {
			continue
		}
		item := templateItem{Kind: "skill", ID: uuidToString(s.ID), Key: key, Name: s.Name, OriginVersion: origin, LatestVersion: t.Version,
			Current: templateBundle{s.Content, s.Description, attachments[s.ID]}, Latest: templateBundle{t.Content, t.Description, t.Files}, updated: s.UpdatedAt, Bindings: bySkill[s.ID]}
		if informational {
			item.Warnings = append(item.Warnings, "informational_source")
		}
		if len(item.Bindings) > 1 {
			item.Warnings = append(item.Warnings, "shared_skill")
		}
		items = append(items, item)
	}
	for _, a := range agents {
		t, ok := service.AgentRoleTemplateByKey(a.TemplateKey)
		if !ok {
			continue
		}
		item := templateItem{Kind: "agent", ID: uuidToString(a.ID), Key: t.Key, Name: a.Name, OriginVersion: a.TemplateVersion, LatestVersion: t.Version,
			Current: templateBundle{Content: a.Instructions}, Latest: templateBundle{Content: t.Instructions()}, updated: a.UpdatedAt,
			AutonomyLevel: a.AutonomyLevel, Capability: auth.TaskCapabilityProfile(t.Key, a.TemplateVersion), Bindings: byAgent[a.ID]}
		if item.Capability != auth.TaskCapabilityProfile(t.Key, t.Version) {
			item.Warnings = append(item.Warnings, "creation_capability_differs")
		}
		for _, name := range t.RoleSkills {
			if !slices.ContainsFunc(item.Bindings, func(b templateBinding) bool { return b.Key == name && b.Enabled }) {
				item.Warnings = append(item.Warnings, "skill_missing_or_disabled:"+name)
			}
		}
		items = append(items, item)
	}
	for _, s := range squads {
		t, ok := service.SquadTemplateByKey(s.TemplateKey)
		if !ok {
			continue
		}
		item := templateItem{Kind: "squad", ID: uuidToString(s.ID), Key: t.Key, Name: s.Name, OriginVersion: s.TemplateVersion, LatestVersion: t.Version,
			Current: templateBundle{Content: s.Instructions}, Latest: templateBundle{Content: t.Instructions()}, updated: s.UpdatedAt, Bindings: rosters[s.ID]}
		if roles[s.LeaderID] != t.LeaderTemplateKey {
			item.Warnings = append(item.Warnings, "leader_mismatch")
		}
		for _, key := range t.TemplateKeys() {
			if !slices.ContainsFunc(item.Bindings, func(b templateBinding) bool { return b.Key == key && b.Enabled }) {
				item.Warnings = append(item.Warnings, "role_missing:"+key)
			}
		}
		items = append(items, item)
	}
	for i := range items {
		item := &items[i]
		item.appliedDigest = applied[identity{item.Kind, item.ID, item.Key}]
		item.classify()
	}
	return items, nil
}
