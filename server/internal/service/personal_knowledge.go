package service

import (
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
	if in.ParentID.Valid {
		folders, err := s.Queries.ListKnowledgeFoldersByOwner(ctx, in.OwnerUserID)
		if err != nil {
			return db.KnowledgeFolder{}, err
		}
		if err := ValidateKnowledgeFolderTree(folders, pgtype.UUID{}, in.ParentID); err != nil {
			return db.KnowledgeFolder{}, err
		}
	}
	created, err := s.Queries.CreateKnowledgeFolder(ctx, db.CreateKnowledgeFolderParams{
		OwnerUserID: in.OwnerUserID,
		ParentID:    in.ParentID,
		Name:        name,
		Description: description,
		Position:    in.Position,
	})
	if err != nil {
		return db.KnowledgeFolder{}, err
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
	existing, err := s.Queries.GetKnowledgeFolderByIDAndOwner(ctx, db.GetKnowledgeFolderByIDAndOwnerParams{
		ID:          in.FolderID,
		OwnerUserID: in.OwnerUserID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return db.KnowledgeFolder{}, ErrKnowledgeNotFound
		}
		return db.KnowledgeFolder{}, err
	}

	nextParent := existing.ParentID
	if in.ParentID != nil {
		nextParent = *in.ParentID
	}
	nextName := existing.Name
	if in.Name != nil {
		trimmed := strings.TrimSpace(util.SanitizeTextForPostgres(*in.Name))
		if trimmed == "" || utf8.RuneCountInString(trimmed) > MaxKnowledgeFolderNameLen {
			return db.KnowledgeFolder{}, fmt.Errorf("%w: folder name must be 1-%d characters", ErrKnowledgeValidation, MaxKnowledgeFolderNameLen)
		}
		nextName = trimmed
	}
	nextDesc := existing.Description
	if in.Description != nil {
		cleanDesc, err := validateFolderDescription(*in.Description)
		if err != nil {
			return db.KnowledgeFolder{}, err
		}
		nextDesc = cleanDesc
	}
	nextPos := existing.Position
	if in.Position != nil {
		nextPos = *in.Position
	}

	if nextParent.Valid {
		folders, err := s.Queries.ListKnowledgeFoldersByOwner(ctx, in.OwnerUserID)
		if err != nil {
			return db.KnowledgeFolder{}, err
		}
		if err := ValidateKnowledgeFolderTree(folders, in.FolderID, nextParent); err != nil {
			return db.KnowledgeFolder{}, err
		}
	}

	updated, err := s.Queries.UpdateKnowledgeFolder(ctx, db.UpdateKnowledgeFolderParams{
		ID:          in.FolderID,
		OwnerUserID: in.OwnerUserID,
		ParentID:    nextParent,
		Name:        nextName,
		Description: nextDesc,
		Position:    nextPos,
	})
	if err != nil {
		return db.KnowledgeFolder{}, err
	}
	s.publishChanged(in.OwnerUserID, "folder_updated", "", util.UUIDToString(updated.ID), "")
	return updated, nil
}

// DeleteFolder removes a folder and atomically moves its direct child folders
// and documents to its parent (or root) so no notes are lost.
func (s *PersonalKnowledgeService) DeleteFolder(ctx context.Context, ownerUserID, folderID pgtype.UUID) error {
	existing, err := s.Queries.GetKnowledgeFolderByIDAndOwner(ctx, db.GetKnowledgeFolderByIDAndOwnerParams{
		ID:          folderID,
		OwnerUserID: ownerUserID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrKnowledgeNotFound
		}
		return err
	}

	tx, err := s.TxStarter.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	qtx := s.Queries.WithTx(tx)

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

type ListDocumentsFilter struct {
	OwnerUserID pgtype.UUID
	Status      string // "", "draft", "active", "archived"
	FolderID    pgtype.UUID
	UnfiledOnly bool
	Tag         string
	Query       string
	Limit       int32
	Offset      int32
}

func (s *PersonalKnowledgeService) ListDocuments(ctx context.Context, f ListDocumentsFilter) ([]db.KnowledgeDocument, error) {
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
	tag := strings.ToLower(strings.TrimSpace(f.Tag))
	query := strings.TrimSpace(f.Query)
	return s.Queries.ListKnowledgeDocumentsByOwner(ctx, db.ListKnowledgeDocumentsByOwnerParams{
		OwnerUserID: f.OwnerUserID,
		Status:      f.Status,
		UnfiledOnly: f.UnfiledOnly,
		FolderID:    f.FolderID,
		Tag:         tag,
		Query:       query,
		PageLimit:   limit,
		PageOffset:  offset,
	})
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
	Active   int64 `json:"active"`
	Draft    int64 `json:"draft"`
	Archived int64 `json:"archived"`
}

func (s *PersonalKnowledgeService) GetDocumentCounts(ctx context.Context, ownerUserID pgtype.UUID) (DocumentCounts, error) {
	rows, err := s.Queries.CountKnowledgeDocumentsByOwnerStatus(ctx, ownerUserID)
	if err != nil {
		return DocumentCounts{}, err
	}
	var out DocumentCounts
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

func (s *PersonalKnowledgeService) CreateDocument(ctx context.Context, in CreateDocumentInput) (db.KnowledgeDocument, error) {
	title, summary, content, err := validateDocumentFields(in.Title, in.Summary, in.Content)
	if err != nil {
		return db.KnowledgeDocument{}, err
	}
	if err := s.ensureFolderOwned(ctx, in.OwnerUserID, in.FolderID); err != nil {
		return db.KnowledgeDocument{}, err
	}

	status := in.Status
	if status == "" {
		status = KnowledgeStatusActive
	}
	if status != KnowledgeStatusActive && status != KnowledgeStatusDraft && status != KnowledgeStatusArchived {
		return db.KnowledgeDocument{}, fmt.Errorf("%w: invalid status", ErrKnowledgeValidation)
	}
	origin := in.Origin
	if origin == "" {
		origin = KnowledgeOriginManual
	}
	sourceType := in.SourceType
	if sourceType == "" {
		sourceType = KnowledgeSourceManual
	}
	suggestedAction := in.SuggestedAction
	if suggestedAction == "" {
		suggestedAction = KnowledgeActionCreate
	}
	tags := NormalizeKnowledgeTags(in.Tags)

	var publishedAt pgtype.Timestamptz
	if status == KnowledgeStatusActive {
		publishedAt = pgtype.Timestamptz{Time: time.Now().UTC(), Valid: true}
	}

	doc, err := s.Queries.CreateKnowledgeDocument(ctx, db.CreateKnowledgeDocumentParams{
		OwnerUserID:          in.OwnerUserID,
		FolderID:             in.FolderID,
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
	})
	if err != nil {
		return db.KnowledgeDocument{}, err
	}
	action := "document_created"
	if status == KnowledgeStatusDraft {
		action = "draft_created"
	}
	s.publishChanged(in.OwnerUserID, action, util.UUIDToString(doc.ID), util.UUIDToString(doc.FolderID), doc.Status)
	return doc, nil
}

type UpdateDocumentInput struct {
	OwnerUserID pgtype.UUID
	DocID       pgtype.UUID
	FolderID    *pgtype.UUID
	Title       *string
	Summary     *string
	Content     *string
	Tags        *[]string
	Status      *string
}

func (s *PersonalKnowledgeService) UpdateDocument(ctx context.Context, in UpdateDocumentInput) (db.KnowledgeDocument, error) {
	existing, err := s.GetDocument(ctx, in.OwnerUserID, in.DocID)
	if err != nil {
		return db.KnowledgeDocument{}, err
	}

	nextFolder := existing.FolderID
	if in.FolderID != nil {
		nextFolder = *in.FolderID
		if err := s.ensureFolderOwned(ctx, in.OwnerUserID, nextFolder); err != nil {
			return db.KnowledgeDocument{}, err
		}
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
		return db.KnowledgeDocument{}, err
	}
	nextTags := existing.Tags
	if in.Tags != nil {
		nextTags = NormalizeKnowledgeTags(*in.Tags)
	}
	if nextTags == nil {
		nextTags = []string{}
	}

	updated, err := s.Queries.UpdateKnowledgeDocument(ctx, db.UpdateKnowledgeDocumentParams{
		ID:          in.DocID,
		OwnerUserID: in.OwnerUserID,
		FolderID:    nextFolder,
		Title:       cleanTitle,
		Summary:     cleanSummary,
		Content:     cleanContent,
		Tags:        nextTags,
	})
	if err != nil {
		return db.KnowledgeDocument{}, err
	}

	if in.Status != nil && *in.Status != updated.Status {
		targetStatus := *in.Status
		if targetStatus != KnowledgeStatusActive && targetStatus != KnowledgeStatusArchived && targetStatus != KnowledgeStatusDraft {
			return db.KnowledgeDocument{}, fmt.Errorf("%w: invalid status", ErrKnowledgeValidation)
		}
		if existing.Status == KnowledgeStatusDraft && targetStatus == KnowledgeStatusActive {
			updated, err = s.Queries.PublishKnowledgeDocument(ctx, db.PublishKnowledgeDocumentParams{
				ID:          in.DocID,
				OwnerUserID: in.OwnerUserID,
				FolderID:    nextFolder,
				Title:       cleanTitle,
				Summary:     cleanSummary,
				Content:     cleanContent,
				Tags:        nextTags,
			})
		} else {
			updated, err = s.Queries.UpdateKnowledgeDocumentStatus(ctx, db.UpdateKnowledgeDocumentStatusParams{
				ID:          in.DocID,
				OwnerUserID: in.OwnerUserID,
				Status:      targetStatus,
			})
		}
		if err != nil {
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
	Title       *string
	Summary     *string
	Content     *string
	Tags        *[]string
}

// PublishDraft promotes a pending draft document into the active knowledge base.
func (s *PersonalKnowledgeService) PublishDraft(ctx context.Context, in PublishDraftInput) (db.KnowledgeDocument, error) {
	existing, err := s.GetDocument(ctx, in.OwnerUserID, in.DraftID)
	if err != nil {
		return db.KnowledgeDocument{}, err
	}

	nextFolder := existing.FolderID
	if in.FolderID != nil {
		nextFolder = *in.FolderID
		if err := s.ensureFolderOwned(ctx, in.OwnerUserID, nextFolder); err != nil {
			return db.KnowledgeDocument{}, err
		}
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
		return db.KnowledgeDocument{}, err
	}
	nextTags := existing.Tags
	if in.Tags != nil {
		nextTags = NormalizeKnowledgeTags(*in.Tags)
	}
	if nextTags == nil {
		nextTags = []string{}
	}

	published, err := s.Queries.PublishKnowledgeDocument(ctx, db.PublishKnowledgeDocumentParams{
		ID:          in.DraftID,
		OwnerUserID: in.OwnerUserID,
		FolderID:    nextFolder,
		Title:       cleanTitle,
		Summary:     cleanSummary,
		Content:     cleanContent,
		Tags:        nextTags,
	})
	if err != nil {
		return db.KnowledgeDocument{}, err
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
	draft, err := s.GetDocument(ctx, in.OwnerUserID, in.DraftID)
	if err != nil {
		return db.KnowledgeDocument{}, err
	}
	target, err := s.GetDocument(ctx, in.OwnerUserID, in.TargetDocID)
	if err != nil {
		return db.KnowledgeDocument{}, err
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

	tx, err := s.TxStarter.Begin(ctx)
	if err != nil {
		return db.KnowledgeDocument{}, err
	}
	defer tx.Rollback(ctx)
	qtx := s.Queries.WithTx(tx)

	updated, err := qtx.UpdateKnowledgeDocument(ctx, db.UpdateKnowledgeDocumentParams{
		ID:          target.ID,
		OwnerUserID: in.OwnerUserID,
		FolderID:    target.FolderID,
		Title:       cleanTitle,
		Summary:     cleanSummary,
		Content:     cleanContent,
		Tags:        nextTags,
	})
	if err != nil {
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
