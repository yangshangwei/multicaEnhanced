package service

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/llm"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

const (
	KnowledgeStatusDraft    = "draft"
	KnowledgeStatusActive   = "active"
	KnowledgeStatusArchived = "archived"

	KnowledgeOriginManual        = "manual"
	KnowledgeOriginDistillManual = "distill_manual"
	KnowledgeOriginDistillAuto   = "distill_auto"

	KnowledgeSourceManual     = "manual"
	KnowledgeSourceChat       = "chat"
	KnowledgeSourceIssue      = "issue"
	KnowledgeSourceCodeReview = "code_review"

	KnowledgeActionCreate = "create"
	KnowledgeActionMerge  = "merge"

	KnowledgeKindNote   = "note"
	KnowledgeKindCard   = "card"
	KnowledgeKindMemory = "memory"

	MaxKnowledgeFolderDepth          = 5
	MaxKnowledgeFolderNameLen        = 120
	MaxKnowledgeFolderDescriptionLen = 500
	MaxKnowledgeTitleLen             = 240
	MaxKnowledgeSummaryLen           = 1000
	MaxKnowledgeContentBytes         = 128 * 1024
	MaxKnowledgeTags                 = 20
	MaxKnowledgeTagLen               = 48
)

var (
	ErrKnowledgeNotFound       = errors.New("knowledge resource not found")
	ErrKnowledgeValidation     = errors.New("knowledge validation error")
	ErrKnowledgeForbidden      = errors.New("knowledge access denied")
	ErrKnowledgeFolderCycle    = errors.New("folder cannot be moved inside itself or its descendant")
	ErrKnowledgeFolderTooDeep  = errors.New("folder nesting depth exceeds limit")
	ErrKnowledgeMergeTargetBad = errors.New("merge target must be a different active knowledge document")
)

type knowledgeTxStarter interface {
	Begin(ctx context.Context) (pgx.Tx, error)
}

// PersonalKnowledgeService owns the cross-workspace, account-scoped personal
// knowledge base (folders, Markdown documents, pending AI drafts, and
// distillation jobs).
type PersonalKnowledgeService struct {
	Queries   *db.Queries
	TxStarter knowledgeTxStarter
	Bus       *events.Bus
	LLM       *llm.Client
	wakeCh    chan struct{}
}

func NewPersonalKnowledgeService(queries *db.Queries, txStarter knowledgeTxStarter, bus *events.Bus, llmClient *llm.Client) *PersonalKnowledgeService {
	return &PersonalKnowledgeService{
		Queries:   queries,
		TxStarter: txStarter,
		Bus:       bus,
		LLM:       llmClient,
		wakeCh:    make(chan struct{}, 1),
	}
}

func (s *PersonalKnowledgeService) notifyWorker() {
	if s == nil || s.wakeCh == nil {
		return
	}
	select {
	case s.wakeCh <- struct{}{}:
	default:
	}
}

func (s *PersonalKnowledgeService) publishChanged(ownerUserID pgtype.UUID, action, docID, folderID, status string) {
	if s == nil || s.Bus == nil || !ownerUserID.Valid {
		return
	}
	payload := map[string]any{
		"action": action,
	}
	if docID != "" {
		payload["document_id"] = docID
	}
	if folderID != "" {
		payload["folder_id"] = folderID
	}
	if status != "" {
		payload["status"] = status
	}
	s.Bus.Publish(events.Event{
		Type:      protocol.EventPersonalKnowledgeChanged,
		ActorType: "member",
		ActorID:   util.UUIDToString(ownerUserID),
		Payload:   payload,
	})
}

// NormalizeKnowledgeTags trims, lowercases, deduplicates, and caps tag slices.
func NormalizeKnowledgeTags(raw []string) []string {
	if len(raw) == 0 {
		return []string{}
	}
	seen := make(map[string]struct{}, len(raw))
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		tag := strings.ToLower(strings.TrimSpace(util.SanitizeTextForPostgres(item)))
		tag = strings.TrimPrefix(tag, "#")
		tag = strings.TrimSpace(tag)
		if tag == "" {
			continue
		}
		if utf8.RuneCountInString(tag) > MaxKnowledgeTagLen {
			tag = kbTruncateRunes(tag, MaxKnowledgeTagLen)
		}
		if _, dup := seen[tag]; dup {
			continue
		}
		seen[tag] = struct{}{}
		out = append(out, tag)
		if len(out) >= MaxKnowledgeTags {
			break
		}
	}
	return out
}

func kbTruncateRunes(s string, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	return string(runes[:maxRunes])
}

func truncateBytesUTF8(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	for maxBytes > 0 && !utf8.RuneStart(s[maxBytes]) {
		maxBytes--
	}
	return s[:maxBytes]
}

// ValidateKnowledgeFolderTree ensures moving/creating a folder under parentID
// neither introduces a cycle nor exceeds MaxKnowledgeFolderDepth.
func ValidateKnowledgeFolderTree(folders []db.KnowledgeFolder, folderID pgtype.UUID, parentID pgtype.UUID) error {
	if !parentID.Valid {
		return nil
	}
	if folderID.Valid && folderID.Bytes == parentID.Bytes {
		return ErrKnowledgeFolderCycle
	}

	byID := make(map[[16]byte]db.KnowledgeFolder, len(folders))
	children := make(map[[16]byte][][16]byte)
	for _, f := range folders {
		if !f.ID.Valid {
			continue
		}
		byID[f.ID.Bytes] = f
		if f.ParentID.Valid {
			children[f.ParentID.Bytes] = append(children[f.ParentID.Bytes], f.ID.Bytes)
		}
	}

	if _, ok := byID[parentID.Bytes]; !ok {
		return fmt.Errorf("%w: parent folder does not exist", ErrKnowledgeNotFound)
	}

	// Walk upwards from parentID to compute ancestor depth and detect cycles.
	ancestorDepth := 1
	cursor := parentID.Bytes
	visited := map[[16]byte]struct{}{cursor: {}}
	for {
		node, ok := byID[cursor]
		if !ok || !node.ParentID.Valid {
			break
		}
		next := node.ParentID.Bytes
		if folderID.Valid && next == folderID.Bytes {
			return ErrKnowledgeFolderCycle
		}
		if _, seen := visited[next]; seen {
			return ErrKnowledgeFolderCycle
		}
		visited[next] = struct{}{}
		ancestorDepth++
		cursor = next
	}

	// Compute height of the moving subtree (1 for a new leaf folder).
	subtreeHeight := 1
	if folderID.Valid {
		var maxSubtree func(id [16]byte, depth int) int
		maxSubtree = func(id [16]byte, depth int) int {
			best := depth
			for _, child := range children[id] {
				if child == parentID.Bytes {
					return MaxKnowledgeFolderDepth + 100
				}
				if d := maxSubtree(child, depth+1); d > best {
					best = d
				}
			}
			return best
		}
		subtreeHeight = maxSubtree(folderID.Bytes, 1)
		if subtreeHeight > MaxKnowledgeFolderDepth+50 {
			return ErrKnowledgeFolderCycle
		}
	}

	if ancestorDepth+subtreeHeight > MaxKnowledgeFolderDepth {
		return fmt.Errorf("%w (max %d)", ErrKnowledgeFolderTooDeep, MaxKnowledgeFolderDepth)
	}
	return nil
}

// MergeKnowledgeMarkdown combines an existing knowledge note with new distilled
// additions cleanly, avoiding duplicate trailing blocks.
func MergeKnowledgeMarkdown(existing, addition string) string {
	base := strings.TrimSpace(existing)
	add := strings.TrimSpace(addition)
	if add == "" {
		return base
	}
	if base == "" {
		return add
	}
	if strings.Contains(base, add) {
		return base
	}
	combined := base + "\n\n---\n\n" + add
	return truncateBytesUTF8(combined, MaxKnowledgeContentBytes)
}

func validateDocumentFields(title, summary, content string) (string, string, string, error) {
	cleanTitle := strings.TrimSpace(util.SanitizeTextForPostgres(title))
	if cleanTitle == "" {
		return "", "", "", fmt.Errorf("%w: title is required", ErrKnowledgeValidation)
	}
	if utf8.RuneCountInString(cleanTitle) > MaxKnowledgeTitleLen {
		return "", "", "", fmt.Errorf("%w: title exceeds %d characters", ErrKnowledgeValidation, MaxKnowledgeTitleLen)
	}
	cleanSummary := strings.TrimSpace(util.SanitizeTextForPostgres(summary))
	if utf8.RuneCountInString(cleanSummary) > MaxKnowledgeSummaryLen {
		return "", "", "", fmt.Errorf("%w: summary exceeds %d characters", ErrKnowledgeValidation, MaxKnowledgeSummaryLen)
	}
	cleanContent := util.SanitizeTextForPostgres(content)
	if len(cleanContent) > MaxKnowledgeContentBytes {
		return "", "", "", fmt.Errorf("%w: content exceeds %d bytes", ErrKnowledgeValidation, MaxKnowledgeContentBytes)
	}
	return cleanTitle, cleanSummary, cleanContent, nil
}

func validateFolderDescription(raw string) (string, error) {
	clean := strings.TrimSpace(util.SanitizeTextForPostgres(raw))
	if utf8.RuneCountInString(clean) > MaxKnowledgeFolderDescriptionLen {
		return "", fmt.Errorf("%w: folder description exceeds %d characters", ErrKnowledgeValidation, MaxKnowledgeFolderDescriptionLen)
	}
	return clean, nil
}

// ComputeKnowledgeFolderDocCounts rolls up active document counts across each
// folder and all of its descendant subfolders. Cycle-safe against corrupt trees.
func ComputeKnowledgeFolderDocCounts(
	folders []db.KnowledgeFolder,
	directCounts []db.CountActiveKnowledgeDocumentsByFolderRow,
) map[[16]byte]int64 {
	direct := make(map[[16]byte]int64, len(directCounts))
	for _, row := range directCounts {
		if !row.FolderID.Valid {
			continue
		}
		direct[row.FolderID.Bytes] = row.DocCount
	}

	byID := make(map[[16]byte]struct{}, len(folders))
	for _, f := range folders {
		if f.ID.Valid {
			byID[f.ID.Bytes] = struct{}{}
		}
	}

	children := make(map[[16]byte][][16]byte, len(folders))
	for _, f := range folders {
		if !f.ID.Valid || !f.ParentID.Valid || f.ParentID.Bytes == f.ID.Bytes {
			continue
		}
		if _, ok := byID[f.ParentID.Bytes]; !ok {
			continue
		}
		children[f.ParentID.Bytes] = append(children[f.ParentID.Bytes], f.ID.Bytes)
	}

	totals := make(map[[16]byte]int64, len(folders))
	for _, f := range folders {
		if !f.ID.Valid {
			continue
		}
		visited := map[[16]byte]struct{}{f.ID.Bytes: {}}
		stack := [][16]byte{f.ID.Bytes}
		var sum int64
		for len(stack) > 0 {
			curr := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			sum += direct[curr]
			for _, child := range children[curr] {
				if _, seen := visited[child]; seen {
					continue
				}
				visited[child] = struct{}{}
				stack = append(stack, child)
			}
		}
		totals[f.ID.Bytes] = sum
	}
	return totals
}

// --- Folder Operations ---

func (s *PersonalKnowledgeService) ListFolders(ctx context.Context, ownerUserID pgtype.UUID) ([]db.KnowledgeFolder, error) {
	return s.Queries.ListKnowledgeFoldersByOwner(ctx, ownerUserID)
}

// CountActiveDocsByFolder returns the active document count for each folder in
// folders, including documents inside descendant subfolders.
func (s *PersonalKnowledgeService) CountActiveDocsByFolder(
	ctx context.Context,
	ownerUserID pgtype.UUID,
	folders []db.KnowledgeFolder,
) (map[[16]byte]int64, error) {
	if len(folders) == 0 {
		return map[[16]byte]int64{}, nil
	}
	rows, err := s.Queries.CountActiveKnowledgeDocumentsByFolder(ctx, ownerUserID)
	if err != nil {
		return nil, err
	}
	return ComputeKnowledgeFolderDocCounts(folders, rows), nil
}

type CreateFolderInput struct {
	OwnerUserID pgtype.UUID
	ParentID    pgtype.UUID
	Name        string
	Description string
	Position    int32
}

func (s *PersonalKnowledgeService) CreateFolder(ctx context.Context, in CreateFolderInput) (db.KnowledgeFolder, error) {
	name := strings.TrimSpace(util.SanitizeTextForPostgres(in.Name))
	if name == "" || utf8.RuneCountInString(name) > MaxKnowledgeFolderNameLen {
		return db.KnowledgeFolder{}, fmt.Errorf("%w: folder name must be 1-%d characters", ErrKnowledgeValidation, MaxKnowledgeFolderNameLen)
	}
	description, err := validateFolderDescription(in.Description)
	if err != nil {
		return db.KnowledgeFolder{}, err
	}

	var created db.KnowledgeFolder
	runCreate := func(q *db.Queries, useLocks bool) error {
		if in.ParentID.Valid {
			var folders []db.KnowledgeFolder
			var ferr error
			if useLocks {
				folders, ferr = q.ListKnowledgeFoldersByOwnerForUpdate(ctx, in.OwnerUserID)
			} else {
				folders, ferr = q.ListKnowledgeFoldersByOwner(ctx, in.OwnerUserID)
			}
			if ferr != nil {
				return ferr
			}
			if err := ValidateKnowledgeFolderTree(folders, pgtype.UUID{}, in.ParentID); err != nil {
				return err
			}
		}
		var cerr error
		created, cerr = q.CreateKnowledgeFolder(ctx, db.CreateKnowledgeFolderParams{
			OwnerUserID: in.OwnerUserID,
			ParentID:    in.ParentID,
			Name:        name,
			Description: description,
			Position:    in.Position,
		})
		return cerr
	}

	if s.TxStarter != nil && in.ParentID.Valid {
		tx, err := s.TxStarter.Begin(ctx)
		if err != nil {
			return db.KnowledgeFolder{}, err
		}
		defer tx.Rollback(ctx)
		if err := runCreate(s.Queries.WithTx(tx), true); err != nil {
			return db.KnowledgeFolder{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return db.KnowledgeFolder{}, err
		}
	} else {
		if err := runCreate(s.Queries, false); err != nil {
			return db.KnowledgeFolder{}, err
		}
	}

	s.publishChanged(in.OwnerUserID, "folder_created", "", util.UUIDToString(created.ID), "")
	return created, nil
}

type UpdateFolderInput struct {
	OwnerUserID pgtype.UUID
	FolderID    pgtype.UUID
	ParentID    *pgtype.UUID
	Name        *string
	Description *string
	Position    *int32
}

func (s *PersonalKnowledgeService) UpdateFolder(ctx context.Context, in UpdateFolderInput) (db.KnowledgeFolder, error) {
	if in.Name != nil {
		trimmed := strings.TrimSpace(util.SanitizeTextForPostgres(*in.Name))
		if trimmed == "" || utf8.RuneCountInString(trimmed) > MaxKnowledgeFolderNameLen {
			return db.KnowledgeFolder{}, fmt.Errorf("%w: folder name must be 1-%d characters", ErrKnowledgeValidation, MaxKnowledgeFolderNameLen)
		}
	}
	if in.Description != nil {
		if _, err := validateFolderDescription(*in.Description); err != nil {
			return db.KnowledgeFolder{}, err
		}
	}

	var updated db.KnowledgeFolder
	reparentingToFolder := in.ParentID != nil && in.ParentID.Valid
	runUpdate := func(q *db.Queries, useLocks bool) error {
		var existing db.KnowledgeFolder
		var lockedFolders []db.KnowledgeFolder
		var err error
		if useLocks && reparentingToFolder {
			// Lock all owner folders in deterministic id ASC order before reading
			// the target row to avoid AB-BA deadlocks with concurrent reparents or
			// folder deletions.
			lockedFolders, err = q.ListKnowledgeFoldersByOwnerForUpdate(ctx, in.OwnerUserID)
			if err != nil {
				return err
			}
			found := false
			for _, f := range lockedFolders {
				if f.ID.Bytes == in.FolderID.Bytes {
					existing = f
					found = true
					break
				}
			}
			if !found {
				return ErrKnowledgeNotFound
			}
		} else if useLocks {
			existing, err = q.GetKnowledgeFolderByIDAndOwnerForUpdate(ctx, db.GetKnowledgeFolderByIDAndOwnerForUpdateParams{
				ID:          in.FolderID,
				OwnerUserID: in.OwnerUserID,
			})
			if err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return ErrKnowledgeNotFound
				}
				return err
			}
		} else {
			existing, err = q.GetKnowledgeFolderByIDAndOwner(ctx, db.GetKnowledgeFolderByIDAndOwnerParams{
				ID:          in.FolderID,
				OwnerUserID: in.OwnerUserID,
			})
			if err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return ErrKnowledgeNotFound
				}
				return err
			}
		}

		nextParent := existing.ParentID
		if in.ParentID != nil {
			nextParent = *in.ParentID
		}
		nextName := existing.Name
		if in.Name != nil {
			nextName = strings.TrimSpace(util.SanitizeTextForPostgres(*in.Name))
		}
		nextDesc := existing.Description
		if in.Description != nil {
			cleanDesc, err := validateFolderDescription(*in.Description)
			if err != nil {
				return err
			}
			nextDesc = cleanDesc
		}
		nextPos := existing.Position
		if in.Position != nil {
			nextPos = *in.Position
		}

		if reparentingToFolder {
			folders := lockedFolders
			if !useLocks {
				folders, err = q.ListKnowledgeFoldersByOwner(ctx, in.OwnerUserID)
				if err != nil {
					return err
				}
			}
			if err := ValidateKnowledgeFolderTree(folders, in.FolderID, nextParent); err != nil {
				return err
			}
		}

		updated, err = q.UpdateKnowledgeFolder(ctx, db.UpdateKnowledgeFolderParams{
			ID:          in.FolderID,
			OwnerUserID: in.OwnerUserID,
			ParentID:    nextParent,
			Name:        nextName,
			Description: nextDesc,
			Position:    nextPos,
		})
		return err
	}

	if s.TxStarter != nil {
		tx, err := s.TxStarter.Begin(ctx)
		if err != nil {
			return db.KnowledgeFolder{}, err
		}
		defer tx.Rollback(ctx)
		if err := runUpdate(s.Queries.WithTx(tx), true); err != nil {
			return db.KnowledgeFolder{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return db.KnowledgeFolder{}, err
		}
	} else {
		if err := runUpdate(s.Queries, false); err != nil {
			return db.KnowledgeFolder{}, err
		}
	}

	s.publishChanged(in.OwnerUserID, "folder_updated", "", util.UUIDToString(updated.ID), "")
	return updated, nil
}

// DeleteFolder removes a folder and atomically moves its direct child folders
// and documents to its parent (or root) so no notes are lost.
func (s *PersonalKnowledgeService) DeleteFolder(ctx context.Context, ownerUserID, folderID pgtype.UUID) error {
	tx, err := s.TxStarter.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	qtx := s.Queries.WithTx(tx)

	// Lock all owner folders in deterministic id ASC order before reparenting
	// children so DeleteFolder cannot deadlock with concurrent UpdateFolder calls.
	lockedFolders, err := qtx.ListKnowledgeFoldersByOwnerForUpdate(ctx, ownerUserID)
	if err != nil {
		return err
	}
	var existing db.KnowledgeFolder
	found := false
	for _, f := range lockedFolders {
		if f.ID.Bytes == folderID.Bytes {
			existing = f
			found = true
			break
		}
	}
	if !found {
		return ErrKnowledgeNotFound
	}

	if err := qtx.ReparentKnowledgeFolderChildren(ctx, db.ReparentKnowledgeFolderChildrenParams{
		OwnerUserID: ownerUserID,
		ParentID:    folderID,
		ParentID_2:  existing.ParentID,
	}); err != nil {
		return err
	}
	if err := qtx.ReparentKnowledgeDocumentsFolder(ctx, db.ReparentKnowledgeDocumentsFolderParams{
		OwnerUserID: ownerUserID,
		FolderID:    folderID,
		FolderID_2:  existing.ParentID,
	}); err != nil {
		return err
	}
	rows, err := qtx.DeleteKnowledgeFolder(ctx, db.DeleteKnowledgeFolderParams{
		ID:          folderID,
		OwnerUserID: ownerUserID,
	})
	if err != nil {
		return err
	}
	if rows == 0 {
		return ErrKnowledgeNotFound
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.publishChanged(ownerUserID, "folder_deleted", "", util.UUIDToString(folderID), "")
	return nil
}

// --- Document Operations ---

// EscapeKnowledgeLikePattern escapes SQL LIKE metacharacters so user search
// queries match literal `%`, `_`, and `\` characters safely.
func EscapeKnowledgeLikePattern(raw string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return r.Replace(raw)
}

// NormalizeKnowledgeKind validates a knowledge document kind, defaulting empty
// values to "note" for backward compatibility with older clients.
func NormalizeKnowledgeKind(raw string) (string, error) {
	cleaned := strings.ToLower(strings.TrimSpace(raw))
	if cleaned == "" {
		return KnowledgeKindNote, nil
	}
	switch cleaned {
	case KnowledgeKindNote, KnowledgeKindCard, KnowledgeKindMemory:
		return cleaned, nil
	default:
		return "", fmt.Errorf("%w: invalid knowledge kind", ErrKnowledgeValidation)
	}
}

type ListDocumentsFilter struct {
	OwnerUserID       pgtype.UUID
	Status            string // "", "draft", "active", "archived"
	Kind              string // "", "note", "card", "memory"
	FolderID          pgtype.UUID
	UnfiledOnly       bool
	GlobalOnly        bool
	SourceWorkspaceID pgtype.UUID
	Tag               string
	Query             string
	Limit             int32
	Offset            int32
	ExcludeContent    bool
}

func (s *PersonalKnowledgeService) ListDocuments(ctx context.Context, f ListDocumentsFilter) ([]db.KnowledgeDocument, error) {
	docs, _, err := s.ListDocumentsPage(ctx, f)
	return docs, err
}

func (s *PersonalKnowledgeService) ListDocumentsPage(ctx context.Context, f ListDocumentsFilter) ([]db.KnowledgeDocument, bool, error) {
	limit := f.Limit
	if limit <= 0 {
		limit = 50
	}
	if limit > 200 {
		limit = 200
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}
	kind := strings.ToLower(strings.TrimSpace(f.Kind))
	if kind != "" && kind != KnowledgeKindNote && kind != KnowledgeKindCard && kind != KnowledgeKindMemory {
		return nil, false, fmt.Errorf("%w: invalid knowledge kind", ErrKnowledgeValidation)
	}
	tag := strings.ToLower(strings.TrimSpace(f.Tag))
	query := strings.TrimSpace(f.Query)
	lowerQuery := strings.ToLower(query)
	fetchLimit := limit + 1

	mapCatalogRow := func(
		id, ownerUserID, folderID pgtype.UUID,
		docKind, title, summary string,
		tags []string,
		status, origin, sourceType string,
		sourceWorkspaceID, sourceRefID pgtype.UUID,
		sourceTitle, suggestedAction string,
		suggestedTargetDocID pgtype.UUID,
		distillationReason string,
		createdAt, updatedAt, publishedAt pgtype.Timestamptz,
	) db.KnowledgeDocument {
		return db.KnowledgeDocument{
			ID:                   id,
			OwnerUserID:          ownerUserID,
			FolderID:             folderID,
			Kind:                 docKind,
			Title:                title,
			Summary:              summary,
			Content:              "",
			Tags:                 tags,
			Status:               status,
			Origin:               origin,
			SourceType:           sourceType,
			SourceWorkspaceID:    sourceWorkspaceID,
			SourceRefID:          sourceRefID,
			SourceTitle:          sourceTitle,
			SuggestedAction:      suggestedAction,
			SuggestedTargetDocID: suggestedTargetDocID,
			DistillationReason:   distillationReason,
			CreatedAt:            createdAt,
			UpdatedAt:            updatedAt,
			PublishedAt:          publishedAt,
		}
	}

	if query != "" {
		likePattern := "%" + EscapeKnowledgeLikePattern(lowerQuery) + "%"
		if f.ExcludeContent {
			rows, err := s.Queries.SearchKnowledgeDocumentCatalogByOwner(ctx, db.SearchKnowledgeDocumentCatalogByOwnerParams{
				OwnerUserID:       f.OwnerUserID,
				Status:            f.Status,
				Kind:              kind,
				UnfiledOnly:       f.UnfiledOnly,
				FolderID:          f.FolderID,
				GlobalOnly:        f.GlobalOnly,
				SourceWorkspaceID: f.SourceWorkspaceID,
				Tag:               tag,
				LikePattern:       likePattern,
				LowerQuery:        lowerQuery,
				PageLimit:         fetchLimit,
				PageOffset:        offset,
			})
			if err != nil {
				return nil, false, err
			}
			hasMore := int32(len(rows)) > limit
			if hasMore {
				rows = rows[:limit]
			}
			docs := make([]db.KnowledgeDocument, 0, len(rows))
			for _, r := range rows {
				docs = append(docs, mapCatalogRow(
					r.ID, r.OwnerUserID, r.FolderID,
					r.Kind, r.Title, r.Summary, r.Tags,
					r.Status, r.Origin, r.SourceType,
					r.SourceWorkspaceID, r.SourceRefID,
					r.SourceTitle, r.SuggestedAction, r.SuggestedTargetDocID,
					r.DistillationReason, r.CreatedAt, r.UpdatedAt, r.PublishedAt,
				))
			}
			return docs, hasMore, nil
		}

		docs, err := s.Queries.SearchKnowledgeDocumentsByOwner(ctx, db.SearchKnowledgeDocumentsByOwnerParams{
			OwnerUserID:       f.OwnerUserID,
			Status:            f.Status,
			Kind:              kind,
			UnfiledOnly:       f.UnfiledOnly,
			FolderID:          f.FolderID,
			GlobalOnly:        f.GlobalOnly,
			SourceWorkspaceID: f.SourceWorkspaceID,
			Tag:               tag,
			LikePattern:       likePattern,
			LowerQuery:        lowerQuery,
			PageLimit:         fetchLimit,
			PageOffset:        offset,
		})
		if err != nil {
			return nil, false, err
		}
		hasMore := int32(len(docs)) > limit
		if hasMore {
			docs = docs[:limit]
		}
		return docs, hasMore, nil
	}

	if f.ExcludeContent {
		rows, err := s.Queries.ListKnowledgeDocumentCatalogByOwner(ctx, db.ListKnowledgeDocumentCatalogByOwnerParams{
			OwnerUserID:       f.OwnerUserID,
			Status:            f.Status,
			Kind:              kind,
			UnfiledOnly:       f.UnfiledOnly,
			FolderID:          f.FolderID,
			GlobalOnly:        f.GlobalOnly,
			SourceWorkspaceID: f.SourceWorkspaceID,
			Tag:               tag,
			PageLimit:         fetchLimit,
			PageOffset:        offset,
		})
		if err != nil {
			return nil, false, err
		}
		hasMore := int32(len(rows)) > limit
		if hasMore {
			rows = rows[:limit]
		}
		docs := make([]db.KnowledgeDocument, 0, len(rows))
		for _, r := range rows {
			docs = append(docs, mapCatalogRow(
				r.ID, r.OwnerUserID, r.FolderID,
				r.Kind, r.Title, r.Summary, r.Tags,
				r.Status, r.Origin, r.SourceType,
				r.SourceWorkspaceID, r.SourceRefID,
				r.SourceTitle, r.SuggestedAction, r.SuggestedTargetDocID,
				r.DistillationReason, r.CreatedAt, r.UpdatedAt, r.PublishedAt,
			))
		}
		return docs, hasMore, nil
	}

	docs, err := s.Queries.ListKnowledgeDocumentsByOwner(ctx, db.ListKnowledgeDocumentsByOwnerParams{
		OwnerUserID:       f.OwnerUserID,
		Status:            f.Status,
		Kind:              kind,
		UnfiledOnly:       f.UnfiledOnly,
		FolderID:          f.FolderID,
		GlobalOnly:        f.GlobalOnly,
		SourceWorkspaceID: f.SourceWorkspaceID,
		Tag:               tag,
		PageLimit:         fetchLimit,
		PageOffset:        offset,
	})
	if err != nil {
		return nil, false, err
	}
	hasMore := int32(len(docs)) > limit
	if hasMore {
		docs = docs[:limit]
	}
	return docs, hasMore, nil
}

func (s *PersonalKnowledgeService) GetDocument(ctx context.Context, ownerUserID, docID pgtype.UUID) (db.KnowledgeDocument, error) {
	doc, err := s.Queries.GetKnowledgeDocumentByIDAndOwner(ctx, db.GetKnowledgeDocumentByIDAndOwnerParams{
		ID:          docID,
		OwnerUserID: ownerUserID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return db.KnowledgeDocument{}, ErrKnowledgeNotFound
		}
		return db.KnowledgeDocument{}, err
	}
	return doc, nil
}

type DocumentCounts struct {
	Active              int64 `json:"active"`
	Draft               int64 `json:"draft"`
	Archived            int64 `json:"archived"`
	LLMConfigured       bool  `json:"llm_configured"`
	DistillationQueued  int64 `json:"distillation_queued"`
	DistillationRunning int64 `json:"distillation_running"`
	DistillationFailed  int64 `json:"distillation_failed"`
}

func (s *PersonalKnowledgeService) GetDocumentCounts(ctx context.Context, ownerUserID pgtype.UUID) (DocumentCounts, error) {
	rows, err := s.Queries.CountKnowledgeDocumentsByOwnerStatus(ctx, ownerUserID)
	if err != nil {
		return DocumentCounts{}, err
	}
	out := DocumentCounts{
		LLMConfigured: s.LLM != nil && s.LLM.Enabled(),
	}
	for _, r := range rows {
		switch r.Status {
		case KnowledgeStatusActive:
			out.Active = r.DocCount
		case KnowledgeStatusDraft:
			out.Draft = r.DocCount
		case KnowledgeStatusArchived:
			out.Archived = r.DocCount
		}
	}
	jobRows, err := s.Queries.CountKnowledgeDistillationJobsByOwnerStatus(ctx, ownerUserID)
	if err != nil {
		return DocumentCounts{}, err
	}
	for _, jr := range jobRows {
		switch jr.Status {
		case KnowledgeDistillationStatusQueued:
			out.DistillationQueued = jr.JobCount
		case KnowledgeDistillationStatusRunning:
			out.DistillationRunning = jr.JobCount
		case KnowledgeDistillationStatusFailed:
			out.DistillationFailed = jr.JobCount
		}
	}
	return out, nil
}

func (s *PersonalKnowledgeService) ListTags(ctx context.Context, ownerUserID pgtype.UUID, status string) ([]db.ListKnowledgeTagsByOwnerRow, error) {
	return s.Queries.ListKnowledgeTagsByOwner(ctx, db.ListKnowledgeTagsByOwnerParams{
		OwnerUserID: ownerUserID,
		Column2:     status,
	})
}

type CreateDocumentInput struct {
	OwnerUserID        pgtype.UUID
	FolderID           pgtype.UUID
	Kind               string
	Title              string
	Summary            string
	Content            string
	Tags               []string
	Status             string
	Origin             string
	SourceType         string
	SourceWorkspaceID  pgtype.UUID
	SourceRefID        pgtype.UUID
	SourceTitle        string
	SuggestedAction    string
	SuggestedTargetDoc pgtype.UUID
	DistillationReason string
}

func (s *PersonalKnowledgeService) ensureFolderOwned(ctx context.Context, ownerUserID, folderID pgtype.UUID) error {
	if !folderID.Valid {
		return nil
	}
	_, err := s.Queries.GetKnowledgeFolderByIDAndOwner(ctx, db.GetKnowledgeFolderByIDAndOwnerParams{
		ID:          folderID,
		OwnerUserID: ownerUserID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("%w: folder not found", ErrKnowledgeNotFound)
		}
		return err
	}
	return nil
}

func (s *PersonalKnowledgeService) prepareCreateDocumentParams(ctx context.Context, q *db.Queries, in CreateDocumentInput, useLocks bool) (db.CreateKnowledgeDocumentParams, error) {
	title, summary, content, err := validateDocumentFields(in.Title, in.Summary, in.Content)
	if err != nil {
		return db.CreateKnowledgeDocumentParams{}, err
	}

	kind, err := NormalizeKnowledgeKind(in.Kind)
	if err != nil {
		return db.CreateKnowledgeDocumentParams{}, err
	}
	status := in.Status
	if status == "" {
		status = KnowledgeStatusActive
	}
	if status != KnowledgeStatusActive && status != KnowledgeStatusDraft && status != KnowledgeStatusArchived {
		return db.CreateKnowledgeDocumentParams{}, fmt.Errorf("%w: invalid status", ErrKnowledgeValidation)
	}
	origin := in.Origin
	if origin == "" {
		origin = KnowledgeOriginManual
	}
	if origin != KnowledgeOriginManual && origin != KnowledgeOriginDistillManual && origin != KnowledgeOriginDistillAuto {
		return db.CreateKnowledgeDocumentParams{}, fmt.Errorf("%w: invalid origin", ErrKnowledgeValidation)
	}
	sourceType := in.SourceType
	if sourceType == "" {
		sourceType = KnowledgeSourceManual
	}
	if sourceType != KnowledgeSourceManual && sourceType != KnowledgeSourceChat && sourceType != KnowledgeSourceIssue && sourceType != KnowledgeSourceCodeReview {
		return db.CreateKnowledgeDocumentParams{}, fmt.Errorf("%w: invalid source_type", ErrKnowledgeValidation)
	}
	suggestedAction := in.SuggestedAction
	if suggestedAction == "" {
		suggestedAction = KnowledgeActionCreate
	}
	if suggestedAction != KnowledgeActionCreate && suggestedAction != KnowledgeActionMerge {
		return db.CreateKnowledgeDocumentParams{}, fmt.Errorf("%w: invalid suggested_action", ErrKnowledgeValidation)
	}

	// Lock folder before any document row to match DeleteFolder's lock order.
	if in.FolderID.Valid {
		var ferr error
		if useLocks {
			_, ferr = q.GetKnowledgeFolderByIDAndOwnerForUpdate(ctx, db.GetKnowledgeFolderByIDAndOwnerForUpdateParams{
				ID:          in.FolderID,
				OwnerUserID: in.OwnerUserID,
			})
		} else {
			_, ferr = q.GetKnowledgeFolderByIDAndOwner(ctx, db.GetKnowledgeFolderByIDAndOwnerParams{
				ID:          in.FolderID,
				OwnerUserID: in.OwnerUserID,
			})
		}
		if ferr != nil {
			if errors.Is(ferr, pgx.ErrNoRows) {
				return db.CreateKnowledgeDocumentParams{}, fmt.Errorf("%w: folder not found", ErrKnowledgeNotFound)
			}
			return db.CreateKnowledgeDocumentParams{}, ferr
		}
	}

	if in.SuggestedTargetDoc.Valid {
		var derr error
		if useLocks {
			_, derr = q.GetKnowledgeDocumentByIDAndOwnerForUpdate(ctx, db.GetKnowledgeDocumentByIDAndOwnerForUpdateParams{
				ID:          in.SuggestedTargetDoc,
				OwnerUserID: in.OwnerUserID,
			})
		} else {
			_, derr = q.GetKnowledgeDocumentByIDAndOwner(ctx, db.GetKnowledgeDocumentByIDAndOwnerParams{
				ID:          in.SuggestedTargetDoc,
				OwnerUserID: in.OwnerUserID,
			})
		}
		if derr != nil {
			if errors.Is(derr, pgx.ErrNoRows) {
				return db.CreateKnowledgeDocumentParams{}, fmt.Errorf("%w: suggested target document not found", ErrKnowledgeValidation)
			}
			return db.CreateKnowledgeDocumentParams{}, derr
		}
	}

	tags := NormalizeKnowledgeTags(in.Tags)

	var publishedAt pgtype.Timestamptz
	if status == KnowledgeStatusActive {
		publishedAt = pgtype.Timestamptz{Time: time.Now().UTC(), Valid: true}
	}

	return db.CreateKnowledgeDocumentParams{
		OwnerUserID:          in.OwnerUserID,
		FolderID:             in.FolderID,
		Kind:                 kind,
		Title:                title,
		Summary:              summary,
		Content:              content,
		Tags:                 tags,
		Status:               status,
		Origin:               origin,
		SourceType:           sourceType,
		SourceWorkspaceID:    in.SourceWorkspaceID,
		SourceRefID:          in.SourceRefID,
		SourceTitle:          kbTruncateRunes(strings.TrimSpace(util.SanitizeTextForPostgres(in.SourceTitle)), MaxKnowledgeTitleLen),
		SuggestedAction:      suggestedAction,
		SuggestedTargetDocID: in.SuggestedTargetDoc,
		DistillationReason:   kbTruncateRunes(strings.TrimSpace(util.SanitizeTextForPostgres(in.DistillationReason)), MaxKnowledgeSummaryLen),
		PublishedAt:          publishedAt,
	}, nil
}

func (s *PersonalKnowledgeService) CreateDocument(ctx context.Context, in CreateDocumentInput) (db.KnowledgeDocument, error) {
	var doc db.KnowledgeDocument
	run := func(q *db.Queries, useLocks bool) error {
		params, err := s.prepareCreateDocumentParams(ctx, q, in, useLocks)
		if err != nil {
			return err
		}
		created, err := q.CreateKnowledgeDocument(ctx, params)
		if err != nil {
			return err
		}
		doc = created
		return nil
	}

	if s.TxStarter != nil && (in.FolderID.Valid || in.SuggestedTargetDoc.Valid) {
		tx, err := s.TxStarter.Begin(ctx)
		if err != nil {
			return db.KnowledgeDocument{}, err
		}
		defer tx.Rollback(ctx)
		if err := run(s.Queries.WithTx(tx), true); err != nil {
			return db.KnowledgeDocument{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return db.KnowledgeDocument{}, err
		}
	} else {
		if err := run(s.Queries, false); err != nil {
			return db.KnowledgeDocument{}, err
		}
	}

	action := "document_created"
	if doc.Status == KnowledgeStatusDraft {
		action = "draft_created"
	}
	s.publishChanged(in.OwnerUserID, action, util.UUIDToString(doc.ID), util.UUIDToString(doc.FolderID), doc.Status)
	return doc, nil
}

// CreateDistilledDraftAndCompleteJob inserts a distilled draft document and
// marks its background distillation job completed in a single transaction so a
// crash between writes cannot duplicate drafts on stale-job requeue.
func (s *PersonalKnowledgeService) CreateDistilledDraftAndCompleteJob(ctx context.Context, jobID pgtype.UUID, in CreateDocumentInput) (db.KnowledgeDocument, error) {
	var doc db.KnowledgeDocument
	run := func(q *db.Queries, useLocks bool) error {
		params, err := s.prepareCreateDocumentParams(ctx, q, in, useLocks)
		if err != nil {
			return err
		}
		created, err := q.CreateKnowledgeDocument(ctx, params)
		if err != nil {
			return err
		}
		if _, err := q.CompleteKnowledgeDistillationJob(ctx, db.CompleteKnowledgeDistillationJobParams{
			ID:               jobID,
			Status:           KnowledgeDistillationStatusCompleted,
			ResultDocumentID: created.ID,
		}); err != nil {
			return err
		}
		doc = created
		return nil
	}

	if s.TxStarter != nil {
		tx, err := s.TxStarter.Begin(ctx)
		if err != nil {
			return db.KnowledgeDocument{}, err
		}
		defer tx.Rollback(ctx)
		if err := run(s.Queries.WithTx(tx), true); err != nil {
			return db.KnowledgeDocument{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return db.KnowledgeDocument{}, err
		}
	} else {
		if err := run(s.Queries, false); err != nil {
			return db.KnowledgeDocument{}, err
		}
	}

	s.publishChanged(in.OwnerUserID, "draft_created", util.UUIDToString(doc.ID), util.UUIDToString(doc.FolderID), doc.Status)
	return doc, nil
}

type UpdateDocumentInput struct {
	OwnerUserID pgtype.UUID
	DocID       pgtype.UUID
	FolderID    *pgtype.UUID
	Kind        *string
	Title       *string
	Summary     *string
	Content     *string
	Tags        *[]string
	Status      *string
}

func (s *PersonalKnowledgeService) UpdateDocument(ctx context.Context, in UpdateDocumentInput) (db.KnowledgeDocument, error) {
	var updated db.KnowledgeDocument
	run := func(q *db.Queries, useLocks bool) error {
		// Lock target folder before locking the document to preserve the global
		// folder -> document lock order used by DeleteFolder.
		if in.FolderID != nil && in.FolderID.Valid {
			var ferr error
			if useLocks {
				_, ferr = q.GetKnowledgeFolderByIDAndOwnerForUpdate(ctx, db.GetKnowledgeFolderByIDAndOwnerForUpdateParams{
					ID:          *in.FolderID,
					OwnerUserID: in.OwnerUserID,
				})
			} else {
				_, ferr = q.GetKnowledgeFolderByIDAndOwner(ctx, db.GetKnowledgeFolderByIDAndOwnerParams{
					ID:          *in.FolderID,
					OwnerUserID: in.OwnerUserID,
				})
			}
			if ferr != nil {
				if errors.Is(ferr, pgx.ErrNoRows) {
					return fmt.Errorf("%w: folder not found", ErrKnowledgeNotFound)
				}
				return ferr
			}
		}

		var existing db.KnowledgeDocument
		var err error
		if useLocks {
			existing, err = q.GetKnowledgeDocumentByIDAndOwnerForUpdate(ctx, db.GetKnowledgeDocumentByIDAndOwnerForUpdateParams{
				ID:          in.DocID,
				OwnerUserID: in.OwnerUserID,
			})
		} else {
			existing, err = q.GetKnowledgeDocumentByIDAndOwner(ctx, db.GetKnowledgeDocumentByIDAndOwnerParams{
				ID:          in.DocID,
				OwnerUserID: in.OwnerUserID,
			})
		}
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrKnowledgeNotFound
			}
			return err
		}

		nextFolder := existing.FolderID
		if in.FolderID != nil {
			nextFolder = *in.FolderID
		}
		nextKind := existing.Kind
		if in.Kind != nil {
			k, kerr := NormalizeKnowledgeKind(*in.Kind)
			if kerr != nil {
				return kerr
			}
			nextKind = k
		}
		if nextKind == "" {
			nextKind = KnowledgeKindNote
		}
		nextTitle := existing.Title
		if in.Title != nil {
			nextTitle = *in.Title
		}
		nextSummary := existing.Summary
		if in.Summary != nil {
			nextSummary = *in.Summary
		}
		nextContent := existing.Content
		if in.Content != nil {
			nextContent = *in.Content
		}
		cleanTitle, cleanSummary, cleanContent, err := validateDocumentFields(nextTitle, nextSummary, nextContent)
		if err != nil {
			return err
		}
		nextTags := existing.Tags
		if in.Tags != nil {
			nextTags = NormalizeKnowledgeTags(*in.Tags)
		}
		if nextTags == nil {
			nextTags = []string{}
		}

		if in.Status != nil && *in.Status != existing.Status {
			targetStatus := *in.Status
			if targetStatus != KnowledgeStatusActive && targetStatus != KnowledgeStatusArchived && targetStatus != KnowledgeStatusDraft {
				return fmt.Errorf("%w: invalid status", ErrKnowledgeValidation)
			}
			updated, err = q.UpdateKnowledgeDocumentWithStatus(ctx, db.UpdateKnowledgeDocumentWithStatusParams{
				ID:          in.DocID,
				OwnerUserID: in.OwnerUserID,
				FolderID:    nextFolder,
				Kind:        nextKind,
				Title:       cleanTitle,
				Summary:     cleanSummary,
				Content:     cleanContent,
				Tags:        nextTags,
				Status:      targetStatus,
			})
		} else {
			updated, err = q.UpdateKnowledgeDocument(ctx, db.UpdateKnowledgeDocumentParams{
				ID:          in.DocID,
				OwnerUserID: in.OwnerUserID,
				FolderID:    nextFolder,
				Kind:        nextKind,
				Title:       cleanTitle,
				Summary:     cleanSummary,
				Content:     cleanContent,
				Tags:        nextTags,
			})
		}
		return err
	}

	if s.TxStarter != nil {
		tx, err := s.TxStarter.Begin(ctx)
		if err != nil {
			return db.KnowledgeDocument{}, err
		}
		defer tx.Rollback(ctx)
		if err := run(s.Queries.WithTx(tx), true); err != nil {
			return db.KnowledgeDocument{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return db.KnowledgeDocument{}, err
		}
	} else {
		if err := run(s.Queries, false); err != nil {
			return db.KnowledgeDocument{}, err
		}
	}

	s.publishChanged(in.OwnerUserID, "document_updated", util.UUIDToString(updated.ID), util.UUIDToString(updated.FolderID), updated.Status)
	return updated, nil
}

type PublishDraftInput struct {
	OwnerUserID pgtype.UUID
	DraftID     pgtype.UUID
	FolderID    *pgtype.UUID
	Kind        *string
	Title       *string
	Summary     *string
	Content     *string
	Tags        *[]string
}

// PublishDraft promotes a pending draft document into the active knowledge base.
func (s *PersonalKnowledgeService) PublishDraft(ctx context.Context, in PublishDraftInput) (db.KnowledgeDocument, error) {
	var published db.KnowledgeDocument
	run := func(q *db.Queries, useLocks bool) error {
		if in.FolderID != nil && in.FolderID.Valid {
			var ferr error
			if useLocks {
				_, ferr = q.GetKnowledgeFolderByIDAndOwnerForUpdate(ctx, db.GetKnowledgeFolderByIDAndOwnerForUpdateParams{
					ID:          *in.FolderID,
					OwnerUserID: in.OwnerUserID,
				})
			} else {
				_, ferr = q.GetKnowledgeFolderByIDAndOwner(ctx, db.GetKnowledgeFolderByIDAndOwnerParams{
					ID:          *in.FolderID,
					OwnerUserID: in.OwnerUserID,
				})
			}
			if ferr != nil {
				if errors.Is(ferr, pgx.ErrNoRows) {
					return fmt.Errorf("%w: folder not found", ErrKnowledgeNotFound)
				}
				return ferr
			}
		}

		var existing db.KnowledgeDocument
		var err error
		if useLocks {
			existing, err = q.GetKnowledgeDocumentByIDAndOwnerForUpdate(ctx, db.GetKnowledgeDocumentByIDAndOwnerForUpdateParams{
				ID:          in.DraftID,
				OwnerUserID: in.OwnerUserID,
			})
		} else {
			existing, err = q.GetKnowledgeDocumentByIDAndOwner(ctx, db.GetKnowledgeDocumentByIDAndOwnerParams{
				ID:          in.DraftID,
				OwnerUserID: in.OwnerUserID,
			})
		}
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrKnowledgeNotFound
			}
			return err
		}

		nextFolder := existing.FolderID
		if in.FolderID != nil {
			nextFolder = *in.FolderID
		}
		nextKind := existing.Kind
		if in.Kind != nil {
			k, kerr := NormalizeKnowledgeKind(*in.Kind)
			if kerr != nil {
				return kerr
			}
			nextKind = k
		}
		if nextKind == "" {
			nextKind = KnowledgeKindNote
		}
		nextTitle := existing.Title
		if in.Title != nil {
			nextTitle = *in.Title
		}
		nextSummary := existing.Summary
		if in.Summary != nil {
			nextSummary = *in.Summary
		}
		nextContent := existing.Content
		if in.Content != nil {
			nextContent = *in.Content
		}
		cleanTitle, cleanSummary, cleanContent, err := validateDocumentFields(nextTitle, nextSummary, nextContent)
		if err != nil {
			return err
		}
		nextTags := existing.Tags
		if in.Tags != nil {
			nextTags = NormalizeKnowledgeTags(*in.Tags)
		}
		if nextTags == nil {
			nextTags = []string{}
		}

		published, err = q.PublishKnowledgeDocument(ctx, db.PublishKnowledgeDocumentParams{
			ID:          in.DraftID,
			OwnerUserID: in.OwnerUserID,
			FolderID:    nextFolder,
			Kind:        nextKind,
			Title:       cleanTitle,
			Summary:     cleanSummary,
			Content:     cleanContent,
			Tags:        nextTags,
		})
		return err
	}

	if s.TxStarter != nil {
		tx, err := s.TxStarter.Begin(ctx)
		if err != nil {
			return db.KnowledgeDocument{}, err
		}
		defer tx.Rollback(ctx)
		if err := run(s.Queries.WithTx(tx), true); err != nil {
			return db.KnowledgeDocument{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return db.KnowledgeDocument{}, err
		}
	} else {
		if err := run(s.Queries, false); err != nil {
			return db.KnowledgeDocument{}, err
		}
	}

	s.publishChanged(in.OwnerUserID, "draft_published", util.UUIDToString(published.ID), util.UUIDToString(published.FolderID), published.Status)
	return published, nil
}

type MergeDraftInput struct {
	OwnerUserID  pgtype.UUID
	DraftID      pgtype.UUID
	TargetDocID  pgtype.UUID
	DraftSummary *string
	DraftContent *string
	DraftTags    *[]string
}

// MergeDraft merges a pending draft into an existing active knowledge document
// and deletes the consumed draft in a single transaction. It always preserves
// the target document's title and existing content, appending the draft body
// cleanly instead of overwriting.
func (s *PersonalKnowledgeService) MergeDraft(ctx context.Context, in MergeDraftInput) (db.KnowledgeDocument, error) {
	if in.DraftID.Bytes == in.TargetDocID.Bytes {
		return db.KnowledgeDocument{}, ErrKnowledgeMergeTargetBad
	}

	tx, err := s.TxStarter.Begin(ctx)
	if err != nil {
		return db.KnowledgeDocument{}, err
	}
	defer tx.Rollback(ctx)
	qtx := s.Queries.WithTx(tx)

	// Lock both rows in deterministic UUID order to avoid AB-BA deadlocks and
	// eliminate TOCTOU races with concurrent edits to either document.
	var draft, target db.KnowledgeDocument
	lockDoc := func(id pgtype.UUID) (db.KnowledgeDocument, error) {
		d, lerr := qtx.GetKnowledgeDocumentByIDAndOwnerForUpdate(ctx, db.GetKnowledgeDocumentByIDAndOwnerForUpdateParams{
			ID:          id,
			OwnerUserID: in.OwnerUserID,
		})
		if lerr != nil {
			if errors.Is(lerr, pgx.ErrNoRows) {
				return db.KnowledgeDocument{}, ErrKnowledgeNotFound
			}
			return db.KnowledgeDocument{}, lerr
		}
		return d, nil
	}
	if bytes.Compare(in.DraftID.Bytes[:], in.TargetDocID.Bytes[:]) < 0 {
		if draft, err = lockDoc(in.DraftID); err != nil {
			return db.KnowledgeDocument{}, err
		}
		if target, err = lockDoc(in.TargetDocID); err != nil {
			return db.KnowledgeDocument{}, err
		}
	} else {
		if target, err = lockDoc(in.TargetDocID); err != nil {
			return db.KnowledgeDocument{}, err
		}
		if draft, err = lockDoc(in.DraftID); err != nil {
			return db.KnowledgeDocument{}, err
		}
	}
	if draft.Status != KnowledgeStatusDraft {
		return db.KnowledgeDocument{}, fmt.Errorf("%w: only draft documents can be merged", ErrKnowledgeValidation)
	}
	if target.Status != KnowledgeStatusActive {
		return db.KnowledgeDocument{}, ErrKnowledgeMergeTargetBad
	}

	nextTitle := target.Title
	nextSummary := target.Summary
	if strings.TrimSpace(nextSummary) == "" {
		if in.DraftSummary != nil && strings.TrimSpace(*in.DraftSummary) != "" {
			nextSummary = *in.DraftSummary
		} else if strings.TrimSpace(draft.Summary) != "" {
			nextSummary = draft.Summary
		}
	}

	additionContent := draft.Content
	if in.DraftContent != nil {
		additionContent = *in.DraftContent
	}
	baseContent := strings.TrimSpace(util.SanitizeTextForPostgres(target.Content))
	addContent := strings.TrimSpace(util.SanitizeTextForPostgres(additionContent))
	if baseContent != "" && addContent != "" && !strings.Contains(baseContent, addContent) &&
		len(baseContent)+len("\n\n---\n\n")+len(addContent) > MaxKnowledgeContentBytes {
		return db.KnowledgeDocument{}, fmt.Errorf("%w: merged content exceeds %d bytes", ErrKnowledgeValidation, MaxKnowledgeContentBytes)
	}
	nextContent := MergeKnowledgeMarkdown(baseContent, addContent)
	cleanTitle, cleanSummary, cleanContent, err := validateDocumentFields(nextTitle, nextSummary, nextContent)
	if err != nil {
		return db.KnowledgeDocument{}, err
	}

	additionTags := draft.Tags
	if in.DraftTags != nil {
		additionTags = *in.DraftTags
	}
	combined := append(append([]string{}, target.Tags...), additionTags...)
	nextTags := NormalizeKnowledgeTags(combined)

	targetKind := target.Kind
	if targetKind == "" {
		targetKind = KnowledgeKindNote
	}
	updated, err := qtx.UpdateKnowledgeDocument(ctx, db.UpdateKnowledgeDocumentParams{
		ID:          target.ID,
		OwnerUserID: in.OwnerUserID,
		FolderID:    target.FolderID,
		Kind:        targetKind,
		Title:       cleanTitle,
		Summary:     cleanSummary,
		Content:     cleanContent,
		Tags:        nextTags,
	})
	if err != nil {
		return db.KnowledgeDocument{}, err
	}
	if err := qtx.ClearKnowledgeDocumentSuggestedTarget(ctx, db.ClearKnowledgeDocumentSuggestedTargetParams{
		OwnerUserID:          in.OwnerUserID,
		SuggestedTargetDocID: draft.ID,
	}); err != nil {
		return db.KnowledgeDocument{}, err
	}
	if _, err := qtx.DeleteKnowledgeDocument(ctx, db.DeleteKnowledgeDocumentParams{
		ID:          draft.ID,
		OwnerUserID: in.OwnerUserID,
	}); err != nil {
		return db.KnowledgeDocument{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return db.KnowledgeDocument{}, err
	}

	s.publishChanged(in.OwnerUserID, "draft_merged", util.UUIDToString(updated.ID), util.UUIDToString(updated.FolderID), updated.Status)
	return updated, nil
}

func (s *PersonalKnowledgeService) DeleteDocument(ctx context.Context, ownerUserID, docID pgtype.UUID) error {
	tx, err := s.TxStarter.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	qtx := s.Queries.WithTx(tx)

	if err := qtx.ClearKnowledgeDocumentSuggestedTarget(ctx, db.ClearKnowledgeDocumentSuggestedTargetParams{
		OwnerUserID:          ownerUserID,
		SuggestedTargetDocID: docID,
	}); err != nil {
		return err
	}
	rows, err := qtx.DeleteKnowledgeDocument(ctx, db.DeleteKnowledgeDocumentParams{
		ID:          docID,
		OwnerUserID: ownerUserID,
	})
	if err != nil {
		return err
	}
	if rows == 0 {
		return ErrKnowledgeNotFound
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.publishChanged(ownerUserID, "document_deleted", util.UUIDToString(docID), "", "")
	return nil
}
