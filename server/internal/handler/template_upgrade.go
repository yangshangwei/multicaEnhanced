package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"path"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/iteration"
	"github.com/multica-ai/multica/server/internal/service"
	skillpkg "github.com/multica-ai/multica/server/internal/skill"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

type templateReceipt struct {
	ID        string `json:"id"`
	ActorID   string `json:"actor_id"`
	TargetID  string `json:"target_id"`
	Kind      string `json:"kind"`
	Key       string `json:"key"`
	Action    string `json:"action"`
	Revision  string `json:"revision"`
	CreatedAt string `json:"created_at"`
}

func receiptForTemplate(row db.ListTemplateUpgradesRow) templateReceipt {
	return templateReceipt{ID: uuidToString(row.ID), ActorID: uuidToString(row.ActorID), TargetID: uuidToString(row.TargetID), Kind: row.Kind, Key: row.TemplateKey, Action: row.Action, Revision: row.Revision, CreatedAt: instructionsUpdateTimestamp(row.CreatedAt)}
}

type templateChange struct {
	Kind      string `json:"kind"`
	ID        string `json:"id"`
	Revision  string `json:"revision"`
	Action    string `json:"action"`
	HistoryID string `json:"history_id"`
	Merged    *struct {
		Content     string                   `json:"content"`
		Description *string                  `json:"description"`
		Files       []CreateSkillFileRequest `json:"files"`
	} `json:"merged"`
	target, history pgtype.UUID
}

func (h *Handler) beginTemplateAccess(w http.ResponseWriter, r *http.Request) (pgx.Tx, db.Member, bool) {
	w.Header().Set("Cache-Control", "no-store")
	p, kind, user, err := artifactPrincipal(r)
	if err != nil || kind != "human" || isMachineCredentialActor(r) {
		writeError(w, 403, "human workspace administrator required")
		return nil, db.Member{}, false
	}
	ws, ok := parseUUIDOrBadRequest(w, h.resolveWorkspaceID(r), "workspace_id")
	if !ok {
		return nil, db.Member{}, false
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, 500, "could not start template transaction")
		return nil, db.Member{}, false
	}
	q := db.New(tx)
	if r.Method == http.MethodGet {
		if _, err = tx.Exec(ctx, "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ"); err != nil {
			tx.Rollback(ctx)
			writeError(w, 500, "could not read template snapshot")
			return nil, db.Member{}, false
		}
	}
	err = artifactFence(ctx, q, ws)
	if err == nil {
		err = artifactCredential(ctx, q, tx, p)
	}
	var members map[string]db.Member
	if err == nil {
		members, err = artifactUsers(ctx, q, ws, user)
	}
	if err == nil && roleAllowed(members[user].Role, "owner", "admin") {
		return tx, members[user], true
	}
	tx.Rollback(ctx)
	writeTemplateAccessError(w, err)
	return nil, db.Member{}, false
}

// writeTemplateAccessError keeps every genuine refusal (revoked or expired
// credential, disabled user, non-member, insufficient role) on the
// administrator message, and reports lock contention and database failures
// with the retryable artifact authority codes instead.
func writeTemplateAccessError(w http.ResponseWriter, err error) {
	var fail artifactFailure
	if err == nil || errors.Is(err, auth.ErrPasswordSession) || errors.As(err, &fail) && fail.status == http.StatusForbidden {
		writeError(w, 403, "human workspace administrator required")
		return
	}
	writeArtifactError(w, err)
}

func (h *Handler) CheckTemplateUpgrades(w http.ResponseWriter, r *http.Request) {
	tx, m, ok := h.beginTemplateAccess(w, r)
	if !ok {
		return
	}
	defer tx.Rollback(r.Context())
	items, err := templateInventory(r.Context(), db.New(tx), m.WorkspaceID)
	if err != nil {
		writeError(w, 500, "could not read templates")
		return
	}
	writeJSON(w, 200, map[string]any{"items": items})
}

func (h *Handler) TemplateUpgradeHistory(w http.ResponseWriter, r *http.Request) {
	tx, m, ok := h.beginTemplateAccess(w, r)
	if !ok {
		return
	}
	defer tx.Rollback(r.Context())
	rows, err := db.New(tx).ListTemplateUpgrades(r.Context(), m.WorkspaceID)
	if err != nil {
		writeError(w, 500, "could not read template history")
		return
	}
	history := make([]templateReceipt, 0, len(rows))
	for _, row := range rows {
		history = append(history, receiptForTemplate(row))
	}
	writeJSON(w, 200, map[string]any{"history": history})
}

func readTemplateChanges(w http.ResponseWriter, r *http.Request) ([]templateChange, bool) {
	var plan struct {
		Confirmed bool             `json:"confirmed"`
		Changes   []templateChange `json:"changes"`
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 8<<20))
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if err != nil || !utf8.Valid(raw) || iteration.ValidateObjectJSON(raw) != nil || d.Decode(&plan) != nil || !plan.Confirmed || len(plan.Changes) == 0 || len(plan.Changes) > 50 {
		writeError(w, 400, "confirm a plan containing 1 to 50 template changes")
		return nil, false
	}
	seen := map[pgtype.UUID]bool{}
	for i := range plan.Changes {
		c := &plan.Changes[i]
		var ok bool
		if c.target, ok = parseUUIDOrBadRequest(w, c.ID, "id"); !ok {
			return nil, false
		}
		valid := c.Action == "upgrade" && c.Merged == nil && c.HistoryID == "" ||
			c.Action == "merge" && c.Merged != nil && strings.TrimSpace(c.Merged.Content) != "" && c.HistoryID == "" ||
			c.Action == "rollback" && c.Merged == nil && c.HistoryID != ""
		if !valid || c.Revision == "" || seen[c.target] || !slices.Contains([]string{"agent", "squad", "skill"}, c.Kind) || (c.Merged != nil && !validTemplateMerge(*c)) {
			writeError(w, 400, "invalid or duplicate template change")
			return nil, false
		}
		if c.Action == "rollback" {
			if c.history, ok = parseUUIDOrBadRequest(w, c.HistoryID, "history_id"); !ok {
				return nil, false
			}
		}
		seen[c.target] = true
	}
	return plan.Changes, true
}

func validTemplateMerge(c templateChange) bool {
	b := c.Merged
	if strings.ContainsRune(b.Content, 0) || (b.Description != nil && strings.ContainsRune(*b.Description, 0)) {
		return false
	}
	if c.Kind != "skill" {
		return b.Files == nil && b.Description == nil
	}
	seen := map[string]bool{}
	for _, f := range b.Files {
		if seen[f.Path] || !validateFilePath(f.Path) || path.Clean(f.Path) != f.Path || f.Path == "." || strings.ContainsAny(f.Path, "\\\x00") || strings.ContainsRune(f.Content, 0) || skillpkg.IsReservedContentPath(f.Path) {
			return false
		}
		seen[f.Path] = true
	}
	return true
}

// Lock in a fixed order, then read the reviewed inputs again under the locks.
// Migration 709 fences file and binding writes on the skill parent row.
func lockTemplateChanges(ctx context.Context, q *db.Queries, ws pgtype.UUID, changes []templateChange) error {
	ids := map[string][]pgtype.UUID{}
	for _, c := range changes {
		ids[c.Kind] = append(ids[c.Kind], c.target)
	}
	if _, err := q.LockTemplateSquads(ctx, db.LockTemplateSquadsParams{WorkspaceID: ws, Ids: ids["squad"]}); err != nil {
		return err
	}
	if _, err := q.LockTemplateAgents(ctx, db.LockTemplateAgentsParams{WorkspaceID: ws, Ids: ids["agent"]}); err != nil {
		return err
	}
	_, err := q.LockTemplateSkills(ctx, db.LockTemplateSkillsParams{WorkspaceID: ws, Ids: ids["skill"]})
	return err
}

var errTemplateConflict = errors.New("template content, source or revision changed; check the current copies before retrying")

func templateReplacement(ctx context.Context, q *db.Queries, ws pgtype.UUID, item templateItem, c templateChange) (templateBundle, error) {
	if item.Revision != c.Revision || item.Kind != c.Kind {
		return templateBundle{}, errTemplateConflict
	}
	switch c.Action {
	case "upgrade":
		if item.State != "upgradeable" || item.Latest.Content == "" {
			return templateBundle{}, errTemplateConflict
		}
		return item.Latest, nil
	case "merge":
		next := item.Current
		next.Content = c.Merged.Content
		if c.Merged.Description != nil {
			next.Description = *c.Merged.Description
		}
		if c.Merged.Files != nil {
			next.Files = nil
			for _, f := range c.Merged.Files {
				next.Files = append(next.Files, service.AgentSkillFileData{Path: f.Path, Content: f.Content})
			}
			slices.SortFunc(next.Files, func(a, b service.AgentSkillFileData) int { return strings.Compare(a.Path, b.Path) })
		}
		return next, nil
	case "rollback":
		before, err := q.GetTemplateUpgrade(ctx, db.GetTemplateUpgradeParams{ID: c.history, WorkspaceID: ws, Kind: c.Kind, TargetID: c.target, TemplateKey: item.Key})
		if err != nil {
			return templateBundle{}, err
		}
		if templateDigest(item.Current) != before.AfterDigest {
			return templateBundle{}, errTemplateConflict
		}
		var next templateBundle
		err = json.Unmarshal(before.BeforeContent, &next)
		return next, err
	}
	return templateBundle{}, errTemplateConflict
}

func writeTemplateContent(ctx context.Context, q *db.Queries, ws, id pgtype.UUID, item templateItem, next templateBundle) (pgtype.Timestamptz, error) {
	body := pgtype.Text{String: next.Content, Valid: true}
	expected := pgtype.Text{String: item.Current.Content, Valid: true}
	switch item.Kind {
	case "agent":
		saved, err := q.UpdateAgent(ctx, db.UpdateAgentParams{ID: id, ExpectedWorkspaceID: ws, Instructions: body, ExpectedInstructions: expected, ExpectedUpdatedAt: item.updated})
		return saved.UpdatedAt, err
	case "squad":
		saved, err := q.UpdateSquad(ctx, db.UpdateSquadParams{ID: id, ExpectedWorkspaceID: ws, Instructions: body, ExpectedInstructions: expected, ExpectedUpdatedAt: item.updated})
		return saved.UpdatedAt, err
	case "skill":
		saved, err := q.UpdateSkill(ctx, db.UpdateSkillParams{ID: id, Content: body, Description: pgtype.Text{String: next.Description, Valid: true}})
		if err != nil {
			return pgtype.Timestamptz{}, err
		}
		var files []CreateSkillFileRequest
		for _, f := range next.Files {
			files = append(files, CreateSkillFileRequest{Path: f.Path, Content: f.Content})
		}
		_, err = replaceSkillFiles(ctx, q, id, files)
		return saved.UpdatedAt, err
	}
	return pgtype.Timestamptz{}, errTemplateConflict
}

func applyTemplateBatch(ctx context.Context, q *db.Queries, m db.Member, changes []templateChange) ([]templateReceipt, error) {
	ws := m.WorkspaceID
	if err := lockTemplateChanges(ctx, q, ws, changes); err != nil {
		return nil, err
	}
	items, err := templateInventory(ctx, q, ws)
	if err != nil {
		return nil, err
	}
	byID := map[string]templateItem{}
	for _, item := range items {
		byID[item.ID] = item
	}
	var receipts []templateReceipt
	for _, c := range changes {
		item := byID[uuidToString(c.target)]
		next, err := templateReplacement(ctx, q, ws, item, c)
		if err != nil {
			return nil, err
		}
		if templateDigest(next) == templateDigest(item.Current) {
			return nil, errTemplateConflict
		}
		snapshot, err := json.Marshal(item.Current)
		if err != nil {
			return nil, err
		}
		item.updated, err = writeTemplateContent(ctx, q, ws, c.target, item, next)
		if err != nil {
			return nil, err
		}
		item.Current = next
		item.classify()
		row, err := q.RecordTemplateUpgrade(ctx, db.RecordTemplateUpgradeParams{WorkspaceID: ws, ActorID: m.UserID, TargetID: c.target, TemplateKey: item.Key, Kind: c.Kind, Action: c.Action, BeforeContent: snapshot, AfterDigest: templateDigest(next), Revision: item.Revision})
		if err != nil {
			return nil, err
		}
		receipts = append(receipts, receiptForTemplate(db.ListTemplateUpgradesRow(row)))
	}
	return receipts, nil
}

func (h *Handler) ApplyTemplateUpgrades(w http.ResponseWriter, r *http.Request) {
	changes, ok := readTemplateChanges(w, r)
	if !ok {
		return
	}
	tx, m, ok := h.beginTemplateAccess(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	defer tx.Rollback(ctx)
	history, err := applyTemplateBatch(ctx, db.New(tx), m, changes)
	if errors.Is(err, errTemplateConflict) || errors.Is(err, pgx.ErrNoRows) || service.IsRuntimeResourceBusy(err) {
		writeError(w, 409, errTemplateConflict.Error())
		return
	}
	if err != nil {
		writeError(w, 500, "could not apply template changes")
		return
	}
	if err = tx.Commit(ctx); err != nil {
		writeError(w, 500, "check template history before retrying")
		return
	}
	for _, change := range changes {
		h.publishTemplateChange(ctx, m, change)
	}
	writeJSON(w, 200, map[string]any{"history": history})
}

// Publish the same projections as ordinary edits, only after the whole batch commits.
func (h *Handler) publishTemplateChange(ctx context.Context, m db.Member, c templateChange) {
	ws, user := uuidToString(m.WorkspaceID), uuidToString(m.UserID)
	switch c.Kind {
	case "agent":
		a, err := h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{WorkspaceID: m.WorkspaceID, ID: c.target})
		if err != nil {
			return
		}
		resp := h.agentToResponse(a)
		if h.enrichAgentResponseWithTargets(ctx, &resp, a.ID) != nil || h.attachAgentSkills(ctx, &resp, a.ID) != nil {
			return
		}
		h.publish(protocol.EventAgentStatus, ws, "member", user, map[string]any{"agent": broadcastAgentResponse(resp)})
	case "squad":
		s, err := h.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{WorkspaceID: m.WorkspaceID, ID: c.target})
		if err != nil {
			return
		}
		if resp, err := h.squadToResponseWithPreview(ctx, s); err == nil {
			h.publish(protocol.EventSquadUpdated, ws, "member", user, map[string]any{"squad": resp})
		}
	case "skill":
		skill, err := h.Queries.GetSkillInWorkspace(ctx, db.GetSkillInWorkspaceParams{WorkspaceID: m.WorkspaceID, ID: c.target})
		if err != nil {
			return
		}
		files, err := h.Queries.ListSkillFiles(ctx, skill.ID)
		if err != nil {
			return
		}
		resp := SkillWithFilesResponse{SkillResponse: skillToResponse(skill), Files: make([]SkillFileResponse, len(files))}
		for i, f := range files {
			resp.Files[i] = skillFileToResponse(f)
		}
		h.publish(protocol.EventSkillUpdated, ws, "member", user, map[string]any{"skill": resp})
	}
}
