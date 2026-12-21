package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type KnowledgeFolderResponse struct {
	ID        string  `json:"id"`
	ParentID  *string `json:"parent_id"`
	Name      string  `json:"name"`
	Position  int32   `json:"position"`
	CreatedAt string  `json:"created_at"`
	UpdatedAt string  `json:"updated_at"`
}

type KnowledgeDocumentResponse struct {
	ID                   string   `json:"id"`
	FolderID             *string  `json:"folder_id"`
	Title                string   `json:"title"`
	Summary              string   `json:"summary"`
	Content              string   `json:"content"`
	Tags                 []string `json:"tags"`
	Status               string   `json:"status"`
	Origin               string   `json:"origin"`
	SourceType           string   `json:"source_type"`
	SourceWorkspaceID    *string  `json:"source_workspace_id"`
	SourceRefID          *string  `json:"source_ref_id"`
	SourceTitle          string   `json:"source_title"`
	SuggestedAction      string   `json:"suggested_action"`
	SuggestedTargetDocID *string  `json:"suggested_target_doc_id"`
	DistillationReason   string   `json:"distillation_reason"`
	CreatedAt            string   `json:"created_at"`
	UpdatedAt            string   `json:"updated_at"`
	PublishedAt          *string  `json:"published_at"`
}

type KnowledgeTagResponse struct {
	Tag   string `json:"tag"`
	Count int64  `json:"count"`
}

func knowledgeFolderToResponse(f db.KnowledgeFolder) KnowledgeFolderResponse {
	return KnowledgeFolderResponse{
		ID:        uuidToString(f.ID),
		ParentID:  uuidToPtr(f.ParentID),
		Name:      f.Name,
		Position:  f.Position,
		CreatedAt: timestampToString(f.CreatedAt),
		UpdatedAt: timestampToString(f.UpdatedAt),
	}
}

func knowledgeDocumentToResponse(d db.KnowledgeDocument) KnowledgeDocumentResponse {
	tags := d.Tags
	if tags == nil {
		tags = []string{}
	}
	return KnowledgeDocumentResponse{
		ID:                   uuidToString(d.ID),
		FolderID:             uuidToPtr(d.FolderID),
		Title:                d.Title,
		Summary:              d.Summary,
		Content:              d.Content,
		Tags:                 tags,
		Status:               d.Status,
		Origin:               d.Origin,
		SourceType:           d.SourceType,
		SourceWorkspaceID:    uuidToPtr(d.SourceWorkspaceID),
		SourceRefID:          uuidToPtr(d.SourceRefID),
		SourceTitle:          d.SourceTitle,
		SuggestedAction:      d.SuggestedAction,
		SuggestedTargetDocID: uuidToPtr(d.SuggestedTargetDocID),
		DistillationReason:   d.DistillationReason,
		CreatedAt:            timestampToString(d.CreatedAt),
		UpdatedAt:            timestampToString(d.UpdatedAt),
		PublishedAt:          timestampToPtr(d.PublishedAt),
	}
}

func writeKnowledgeServiceError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, service.ErrKnowledgeNotFound):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, service.ErrKnowledgeForbidden):
		writeError(w, http.StatusForbidden, err.Error())
	case errors.Is(err, service.ErrKnowledgeValidation),
		errors.Is(err, service.ErrKnowledgeFolderCycle),
		errors.Is(err, service.ErrKnowledgeFolderTooDeep),
		errors.Is(err, service.ErrKnowledgeMergeTargetBad):
		writeError(w, http.StatusBadRequest, err.Error())
	default:
		writeError(w, http.StatusInternalServerError, "personal knowledge operation failed")
	}
}

func isTaskTokenCaller(r *http.Request) bool {
	return r.Header.Get("X-Actor-Source") == "task_token"
}

func parseOptionalNullableUUID(raw *string) (pgtype.UUID, error) {
	if raw == nil || strings.TrimSpace(*raw) == "" {
		return pgtype.UUID{}, nil
	}
	return util.ParseUUID(strings.TrimSpace(*raw))
}

// --- Folders ---

func (h *Handler) ListPersonalKnowledgeFolders(w http.ResponseWriter, r *http.Request) {
	userIDStr, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ownerUUID, err := util.ParseUUID(userIDStr)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	folders, err := h.PersonalKnowledgeService.ListFolders(r.Context(), ownerUUID)
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	out := make([]KnowledgeFolderResponse, 0, len(folders))
	for _, f := range folders {
		out = append(out, knowledgeFolderToResponse(f))
	}
	writeJSON(w, http.StatusOK, map[string]any{"folders": out})
}

type createKnowledgeFolderRequest struct {
	ParentID *string `json:"parent_id"`
	Name     string  `json:"name"`
	Position int32   `json:"position"`
}

func (h *Handler) CreatePersonalKnowledgeFolder(w http.ResponseWriter, r *http.Request) {
	userIDStr, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ownerUUID, err := util.ParseUUID(userIDStr)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	var req createKnowledgeFolderRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	parentUUID, err := parseOptionalNullableUUID(req.ParentID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid parent_id")
		return
	}
	folder, err := h.PersonalKnowledgeService.CreateFolder(r.Context(), service.CreateFolderInput{
		OwnerUserID: ownerUUID,
		ParentID:    parentUUID,
		Name:        req.Name,
		Position:    req.Position,
	})
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, knowledgeFolderToResponse(folder))
}

type updateKnowledgeFolderRequest struct {
	ParentID NullableUUIDField `json:"parent_id"`
	Name     *string           `json:"name"`
	Position *int32            `json:"position"`
}

// NullableUUIDField distinguishes between an omitted JSON key and an explicit
// null/string value so PATCH can clear parent_id or folder_id back to root.
type NullableUUIDField struct {
	Set   bool
	Value pgtype.UUID
}

func (f *NullableUUIDField) UnmarshalJSON(data []byte) error {
	f.Set = true
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "null" || trimmed == `""` {
		f.Value = pgtype.UUID{}
		return nil
	}
	var s string
	if err := json.Unmarshal(data, &s); err != nil {
		return err
	}
	s = strings.TrimSpace(s)
	if s == "" {
		f.Value = pgtype.UUID{}
		return nil
	}
	parsed, err := util.ParseUUID(s)
	if err != nil {
		return err
	}
	f.Value = parsed
	return nil
}

func (h *Handler) UpdatePersonalKnowledgeFolder(w http.ResponseWriter, r *http.Request) {
	userIDStr, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ownerUUID, err := util.ParseUUID(userIDStr)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	folderUUID, err := util.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid folder id")
		return
	}
	var req updateKnowledgeFolderRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	var parentPtr *pgtype.UUID
	if req.ParentID.Set {
		v := req.ParentID.Value
		parentPtr = &v
	}
	folder, err := h.PersonalKnowledgeService.UpdateFolder(r.Context(), service.UpdateFolderInput{
		OwnerUserID: ownerUUID,
		FolderID:    folderUUID,
		ParentID:    parentPtr,
		Name:        req.Name,
		Position:    req.Position,
	})
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, knowledgeFolderToResponse(folder))
}

func (h *Handler) DeletePersonalKnowledgeFolder(w http.ResponseWriter, r *http.Request) {
	userIDStr, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ownerUUID, err := util.ParseUUID(userIDStr)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	folderUUID, err := util.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid folder id")
		return
	}
	if err := h.PersonalKnowledgeService.DeleteFolder(r.Context(), ownerUUID, folderUUID); err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// --- Documents ---

func (h *Handler) ListPersonalKnowledgeDocuments(w http.ResponseWriter, r *http.Request) {
	userIDStr, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ownerUUID, err := util.ParseUUID(userIDStr)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}

	q := r.URL.Query()
	status := strings.TrimSpace(q.Get("status"))
	if isTaskTokenCaller(r) {
		// Agent runtimes may only query active, confirmed knowledge notes.
		status = service.KnowledgeStatusActive
	} else if status != "" && status != service.KnowledgeStatusActive && status != service.KnowledgeStatusDraft && status != service.KnowledgeStatusArchived {
		writeError(w, http.StatusBadRequest, "invalid status filter")
		return
	}

	var folderUUID pgtype.UUID
	unfiledOnly := false
	rawFolder := strings.TrimSpace(q.Get("folder_id"))
	if rawFolder == "unfiled" {
		unfiledOnly = true
	} else if rawFolder != "" {
		parsed, err := util.ParseUUID(rawFolder)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid folder_id")
			return
		}
		folderUUID = parsed
	}

	limit := int32(50)
	if rawLimit := strings.TrimSpace(q.Get("limit")); rawLimit != "" {
		if n, err := strconv.Atoi(rawLimit); err == nil && n > 0 {
			limit = int32(n)
		}
	}
	offset := int32(0)
	if rawOffset := strings.TrimSpace(q.Get("offset")); rawOffset != "" {
		if n, err := strconv.Atoi(rawOffset); err == nil && n >= 0 {
			offset = int32(n)
		}
	}

	docs, err := h.PersonalKnowledgeService.ListDocuments(r.Context(), service.ListDocumentsFilter{
		OwnerUserID: ownerUUID,
		Status:      status,
		FolderID:    folderUUID,
		UnfiledOnly: unfiledOnly,
		Tag:         q.Get("tag"),
		Query:       q.Get("q"),
		Limit:       limit,
		Offset:      offset,
	})
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}

	out := make([]KnowledgeDocumentResponse, 0, len(docs))
	for _, d := range docs {
		out = append(out, knowledgeDocumentToResponse(d))
	}
	writeJSON(w, http.StatusOK, map[string]any{"documents": out})
}

func (h *Handler) GetPersonalKnowledgeDocument(w http.ResponseWriter, r *http.Request) {
	userIDStr, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ownerUUID, err := util.ParseUUID(userIDStr)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	docUUID, err := util.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid document id")
		return
	}
	doc, err := h.PersonalKnowledgeService.GetDocument(r.Context(), ownerUUID, docUUID)
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	if isTaskTokenCaller(r) && doc.Status != service.KnowledgeStatusActive {
		writeError(w, http.StatusNotFound, service.ErrKnowledgeNotFound.Error())
		return
	}
	writeJSON(w, http.StatusOK, knowledgeDocumentToResponse(doc))
}

type createKnowledgeDocumentRequest struct {
	FolderID           *string  `json:"folder_id"`
	Title              string   `json:"title"`
	Summary            string   `json:"summary"`
	Content            string   `json:"content"`
	Tags               []string `json:"tags"`
	Status             string   `json:"status"`
	Origin             string   `json:"origin"`
	SourceType         string   `json:"source_type"`
	SourceWorkspaceID  *string  `json:"source_workspace_id"`
	SourceRefID        *string  `json:"source_ref_id"`
	SourceTitle        string   `json:"source_title"`
	SuggestedAction    string   `json:"suggested_action"`
	SuggestedTargetDoc *string  `json:"suggested_target_doc_id"`
	DistillationReason string   `json:"distillation_reason"`
}

func (h *Handler) CreatePersonalKnowledgeDocument(w http.ResponseWriter, r *http.Request) {
	userIDStr, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ownerUUID, err := util.ParseUUID(userIDStr)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	var req createKnowledgeDocumentRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	folderUUID, err := parseOptionalNullableUUID(req.FolderID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid folder_id")
		return
	}
	sourceWSUUID, err := parseOptionalNullableUUID(req.SourceWorkspaceID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid source_workspace_id")
		return
	}
	sourceRefUUID, err := parseOptionalNullableUUID(req.SourceRefID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid source_ref_id")
		return
	}
	suggestedTargetUUID, err := parseOptionalNullableUUID(req.SuggestedTargetDoc)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid suggested_target_doc_id")
		return
	}

	doc, err := h.PersonalKnowledgeService.CreateDocument(r.Context(), service.CreateDocumentInput{
		OwnerUserID:        ownerUUID,
		FolderID:           folderUUID,
		Title:              req.Title,
		Summary:            req.Summary,
		Content:            req.Content,
		Tags:               req.Tags,
		Status:             req.Status,
		Origin:             req.Origin,
		SourceType:         req.SourceType,
		SourceWorkspaceID:  sourceWSUUID,
		SourceRefID:        sourceRefUUID,
		SourceTitle:        req.SourceTitle,
		SuggestedAction:    req.SuggestedAction,
		SuggestedTargetDoc: suggestedTargetUUID,
		DistillationReason: req.DistillationReason,
	})
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, knowledgeDocumentToResponse(doc))
}

type updateKnowledgeDocumentRequest struct {
	FolderID NullableUUIDField `json:"folder_id"`
	Title    *string           `json:"title"`
	Summary  *string           `json:"summary"`
	Content  *string           `json:"content"`
	Tags     *[]string         `json:"tags"`
	Status   *string           `json:"status"`
}

func (h *Handler) UpdatePersonalKnowledgeDocument(w http.ResponseWriter, r *http.Request) {
	userIDStr, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ownerUUID, err := util.ParseUUID(userIDStr)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	docUUID, err := util.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid document id")
		return
	}
	var req updateKnowledgeDocumentRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	var folderPtr *pgtype.UUID
	if req.FolderID.Set {
		v := req.FolderID.Value
		folderPtr = &v
	}
	doc, err := h.PersonalKnowledgeService.UpdateDocument(r.Context(), service.UpdateDocumentInput{
		OwnerUserID: ownerUUID,
		DocID:       docUUID,
		FolderID:    folderPtr,
		Title:       req.Title,
		Summary:     req.Summary,
		Content:     req.Content,
		Tags:        req.Tags,
		Status:      req.Status,
	})
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, knowledgeDocumentToResponse(doc))
}

func (h *Handler) DeletePersonalKnowledgeDocument(w http.ResponseWriter, r *http.Request) {
	userIDStr, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ownerUUID, err := util.ParseUUID(userIDStr)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	docUUID, err := util.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid document id")
		return
	}
	if err := h.PersonalKnowledgeService.DeleteDocument(r.Context(), ownerUUID, docUUID); err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type publishKnowledgeDraftRequest struct {
	FolderID NullableUUIDField `json:"folder_id"`
	Title    *string           `json:"title"`
	Summary  *string           `json:"summary"`
	Content  *string           `json:"content"`
	Tags     *[]string         `json:"tags"`
}

func (h *Handler) PublishPersonalKnowledgeDraft(w http.ResponseWriter, r *http.Request) {
	userIDStr, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ownerUUID, err := util.ParseUUID(userIDStr)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	draftUUID, err := util.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid document id")
		return
	}
	var req publishKnowledgeDraftRequest
	if r.Body != nil && r.ContentLength != 0 {
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid request body")
			return
		}
	}
	var folderPtr *pgtype.UUID
	if req.FolderID.Set {
		v := req.FolderID.Value
		folderPtr = &v
	}
	doc, err := h.PersonalKnowledgeService.PublishDraft(r.Context(), service.PublishDraftInput{
		OwnerUserID: ownerUUID,
		DraftID:     draftUUID,
		FolderID:    folderPtr,
		Title:       req.Title,
		Summary:     req.Summary,
		Content:     req.Content,
		Tags:        req.Tags,
	})
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, knowledgeDocumentToResponse(doc))
}

type mergeKnowledgeDraftRequest struct {
	TargetDocumentID string    `json:"target_document_id"`
	Title            *string   `json:"title"`
	Summary          *string   `json:"summary"`
	Content          *string   `json:"content"`
	Tags             *[]string `json:"tags"`
}

func (h *Handler) MergePersonalKnowledgeDraft(w http.ResponseWriter, r *http.Request) {
	userIDStr, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ownerUUID, err := util.ParseUUID(userIDStr)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	draftUUID, err := util.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid document id")
		return
	}
	var req mergeKnowledgeDraftRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	targetUUID, err := util.ParseUUID(strings.TrimSpace(req.TargetDocumentID))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid target_document_id")
		return
	}
	doc, err := h.PersonalKnowledgeService.MergeDraft(r.Context(), service.MergeDraftInput{
		OwnerUserID:   ownerUUID,
		DraftID:       draftUUID,
		TargetDocID:   targetUUID,
		MergedTitle:   req.Title,
		MergedSummary: req.Summary,
		MergedContent: req.Content,
		MergedTags:    req.Tags,
	})
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, knowledgeDocumentToResponse(doc))
}

func (h *Handler) ListPersonalKnowledgeTags(w http.ResponseWriter, r *http.Request) {
	userIDStr, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ownerUUID, err := util.ParseUUID(userIDStr)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	status := strings.TrimSpace(r.URL.Query().Get("status"))
	if isTaskTokenCaller(r) {
		status = service.KnowledgeStatusActive
	}
	rows, err := h.PersonalKnowledgeService.ListTags(r.Context(), ownerUUID, status)
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	out := make([]KnowledgeTagResponse, 0, len(rows))
	for _, row := range rows {
		out = append(out, KnowledgeTagResponse{Tag: row.Tag, Count: row.DocCount})
	}
	writeJSON(w, http.StatusOK, map[string]any{"tags": out})
}

func (h *Handler) GetPersonalKnowledgeCounts(w http.ResponseWriter, r *http.Request) {
	userIDStr, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ownerUUID, err := util.ParseUUID(userIDStr)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	counts, err := h.PersonalKnowledgeService.GetDocumentCounts(r.Context(), ownerUUID)
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, counts)
}

type distillKnowledgeRequest struct {
	SourceType        string `json:"source_type"`
	SourceWorkspaceID string `json:"source_workspace_id"`
	SourceRefID       string `json:"source_ref_id"`
}

func (h *Handler) DistillPersonalKnowledge(w http.ResponseWriter, r *http.Request) {
	userIDStr, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ownerUUID, err := util.ParseUUID(userIDStr)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	var req distillKnowledgeRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	wsUUID, err := util.ParseUUID(strings.TrimSpace(req.SourceWorkspaceID))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid source_workspace_id")
		return
	}
	refUUID, err := util.ParseUUID(strings.TrimSpace(req.SourceRefID))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid source_ref_id")
		return
	}

	result, err := h.PersonalKnowledgeService.DistillPreview(r.Context(), ownerUUID, strings.TrimSpace(req.SourceType), wsUUID, refUUID)
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

// maybeEnqueuePersonalKnowledgeForIssueDone schedules background personal
// knowledge distillation when an issue enters a done-category status.
func (h *Handler) maybeEnqueuePersonalKnowledgeForIssueDone(actorType, actorID, statusCategory string, issue db.Issue) {
	if h.PersonalKnowledgeService == nil || h.LLM == nil || !h.LLM.Enabled() {
		return
	}
	if statusCategory != "done" && issue.Status != "done" {
		return
	}

	var targetUser pgtype.UUID
	switch {
	case actorType == "member" && actorID != "":
		if parsed, err := util.ParseUUID(actorID); err == nil {
			targetUser = parsed
		}
	case issue.AssigneeType.Valid && issue.AssigneeType.String == "member" && issue.AssigneeID.Valid:
		targetUser = issue.AssigneeID
	case issue.CreatorType == "member" && issue.CreatorID.Valid:
		targetUser = issue.CreatorID
	}
	if !targetUser.Valid {
		return
	}

	go func(owner, ws, issueID pgtype.UUID) {
		bgCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		h.PersonalKnowledgeService.MaybeEnqueueIssueDistillation(bgCtx, owner, ws, issueID)
	}(targetUser, issue.WorkspaceID, issue.ID)
}

// populateReferencedPersonalKnowledge resolves explicit
// [Title](mention://knowledge/<uuid>) links from the triggering input of a
// claimed task. Only active notes owned by the human initiator (falling back to
// the runtime owner) are loaded so private knowledge never leaks across users.
func (h *Handler) populateReferencedPersonalKnowledge(ctx context.Context, task *db.AgentTaskQueue, runtime db.AgentRuntime, resp *AgentTaskResponse) {
	if h == nil || h.Queries == nil || resp == nil {
		return
	}

	var texts []string
	if resp.ChatMessage != "" {
		texts = append(texts, resp.ChatMessage)
	}
	if resp.TriggerCommentContent != "" {
		texts = append(texts, resp.TriggerCommentContent)
	}
	for _, c := range resp.CoalescedComments {
		if c.Content != "" {
			texts = append(texts, c.Content)
		}
	}
	if resp.QuickCreatePrompt != "" {
		texts = append(texts, resp.QuickCreatePrompt)
	}
	if task != nil && task.IssueID.Valid {
		if issue, err := h.Queries.GetIssue(ctx, task.IssueID); err == nil && issue.Description.Valid && issue.Description.String != "" {
			texts = append(texts, issue.Description.String)
		}
	}

	seen := make(map[string]struct{})
	var docUUIDs []pgtype.UUID
	for _, text := range texts {
		for _, m := range util.ParseMentions(text) {
			if m.Type != "knowledge" {
				continue
			}
			if _, ok := seen[m.ID]; ok {
				continue
			}
			parsed, err := util.ParseUUID(m.ID)
			if err != nil {
				continue
			}
			seen[m.ID] = struct{}{}
			docUUIDs = append(docUUIDs, parsed)
			if len(docUUIDs) >= 10 {
				break
			}
		}
		if len(docUUIDs) >= 10 {
			break
		}
	}
	if len(docUUIDs) == 0 {
		return
	}

	var ownerUUID pgtype.UUID
	if resp.InitiatorType == "member" && resp.InitiatorID != "" {
		if parsed, err := util.ParseUUID(resp.InitiatorID); err == nil {
			ownerUUID = parsed
		}
	}
	if !ownerUUID.Valid && runtime.OwnerID.Valid {
		ownerUUID = runtime.OwnerID
	}
	if !ownerUUID.Valid {
		return
	}

	docs, err := h.Queries.ListActiveKnowledgeDocumentsByIDsAndOwner(ctx, db.ListActiveKnowledgeDocumentsByIDsAndOwnerParams{
		OwnerUserID: ownerUUID,
		Ids:         docUUIDs,
	})
	if err != nil || len(docs) == 0 {
		return
	}

	items := make([]ReferencedKnowledgeItem, 0, len(docs))
	for _, doc := range docs {
		tags := doc.Tags
		if tags == nil {
			tags = []string{}
		}
		items = append(items, ReferencedKnowledgeItem{
			ID:      uuidToString(doc.ID),
			Title:   doc.Title,
			Summary: doc.Summary,
			Content: doc.Content,
			Tags:    tags,
		})
	}
	resp.ReferencedKnowledge = items
}

// maybeEnqueuePersonalKnowledgeForCodeReview schedules background personal
// knowledge distillation after a human submits a code review.
func (h *Handler) maybeEnqueuePersonalKnowledgeForCodeReview(reviewerID, workspaceID, taskID pgtype.UUID) {
	if h.PersonalKnowledgeService == nil || h.LLM == nil || !h.LLM.Enabled() || !reviewerID.Valid {
		return
	}
	go func() {
		bgCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		h.PersonalKnowledgeService.MaybeEnqueueCodeReviewDistillation(bgCtx, reviewerID, workspaceID, taskID)
	}()
}
