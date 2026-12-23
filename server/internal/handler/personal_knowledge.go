package handler

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/attribution"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/daemon/execenv"
	obsmetrics "github.com/multica-ai/multica/server/internal/metrics"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type KnowledgeFolderResponse struct {
	ID            string  `json:"id"`
	ParentID      *string `json:"parent_id"`
	Name          string  `json:"name"`
	Description   string  `json:"description"`
	DocumentCount int64   `json:"document_count"`
	Position      int32   `json:"position"`
	CreatedAt     string  `json:"created_at"`
	UpdatedAt     string  `json:"updated_at"`
}

type KnowledgeDocumentResponse struct {
	ID                   string   `json:"id"`
	FolderID             *string  `json:"folder_id"`
	Kind                 string   `json:"kind"`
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

type KnowledgeDistillationJobResponse struct {
	ID                 string  `json:"id"`
	SourceType         string  `json:"source_type"`
	SourceWorkspaceID  string  `json:"source_workspace_id"`
	SourceRefID        string  `json:"source_ref_id"`
	SourceMessageCount int32   `json:"source_message_count"`
	TriggerMode        string  `json:"trigger_mode"`
	Status             string  `json:"status"`
	ResultDocumentID   *string `json:"result_document_id"`
	ErrorCode          string  `json:"error_code"`
	CreatedAt          string  `json:"created_at"`
	UpdatedAt          string  `json:"updated_at"`
	CompletedAt        *string `json:"completed_at"`
}

func knowledgeDistillationJobToResponse(j db.KnowledgeDistillationJob) KnowledgeDistillationJobResponse {
	return KnowledgeDistillationJobResponse{
		ID:                 uuidToString(j.ID),
		SourceType:         j.SourceType,
		SourceWorkspaceID:  uuidToString(j.SourceWorkspaceID),
		SourceRefID:        uuidToString(j.SourceRefID),
		SourceMessageCount: j.SourceMessageCount,
		TriggerMode:        j.TriggerMode,
		Status:             j.Status,
		ResultDocumentID:   uuidToPtr(j.ResultDocumentID),
		ErrorCode:          j.ErrorCode,
		CreatedAt:          timestampToString(j.CreatedAt),
		UpdatedAt:          timestampToString(j.UpdatedAt),
		CompletedAt:        timestampToPtr(j.CompletedAt),
	}
}

func knowledgeFolderToResponse(f db.KnowledgeFolder, docCount int64) KnowledgeFolderResponse {
	return KnowledgeFolderResponse{
		ID:            uuidToString(f.ID),
		ParentID:      uuidToPtr(f.ParentID),
		Name:          f.Name,
		Description:   f.Description,
		DocumentCount: docCount,
		Position:      f.Position,
		CreatedAt:     timestampToString(f.CreatedAt),
		UpdatedAt:     timestampToString(f.UpdatedAt),
	}
}

func knowledgeDocumentToResponse(d db.KnowledgeDocument) KnowledgeDocumentResponse {
	tags := d.Tags
	if tags == nil {
		tags = []string{}
	}
	kind := d.Kind
	if kind == "" {
		kind = service.KnowledgeKindNote
	}
	return KnowledgeDocumentResponse{
		ID:                   uuidToString(d.ID),
		FolderID:             uuidToPtr(d.FolderID),
		Kind:                 kind,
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

// resolveTaskKnowledgeInitiator returns the verified direct human initiator of
// a task and reports whether the task runs in a shared/group channel audience.
// It fails closed for agent-triggered, autopilot, owner-fallback, or group runs
// so personal knowledge never leaks across users or into group chats.
func (h *Handler) resolveTaskKnowledgeInitiator(ctx context.Context, task *db.AgentTaskQueue, workspaceID pgtype.UUID) (pgtype.UUID, bool, error) {
	if h == nil || h.Queries == nil || task == nil {
		return pgtype.UUID{}, false, nil
	}
	// Autopilot runs (including create_issue runs that also carry an IssueID)
	// are never directly human-initiated and must fail closed.
	if task.AutopilotRunID.Valid {
		return pgtype.UUID{}, false, nil
	}

	if task.ChatSessionID.Valid {
		delivery, err := h.Queries.GetChannelTaskDelivery(ctx, task.ID)
		if err == nil {
			if execenv.AudienceOf(delivery.ChannelType, delivery.ChatType) != execenv.ChatAudienceDirect {
				return pgtype.UUID{}, true, nil
			}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return pgtype.UUID{}, false, err
		}

		if task.OriginatorSource.Valid && task.OriginatorSource.String != string(attribution.SourceDirectHuman) {
			return pgtype.UUID{}, false, nil
		}
		if task.InitiatorUserID.Valid {
			return task.InitiatorUserID, false, nil
		}
		if task.OriginatorUserID.Valid && task.OriginatorSource.Valid && task.OriginatorSource.String == string(attribution.SourceDirectHuman) {
			return task.OriginatorUserID, false, nil
		}
		return pgtype.UUID{}, false, nil
	}

	if task.IssueID.Valid {
		if task.TriggerCommentID.Valid {
			comment, err := h.Queries.GetCommentInWorkspace(ctx, db.GetCommentInWorkspaceParams{
				ID:          task.TriggerCommentID,
				WorkspaceID: workspaceID,
			})
			if err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return pgtype.UUID{}, false, nil
				}
				return pgtype.UUID{}, false, err
			}
			if comment.AuthorType == "member" && comment.AuthorID.Valid {
				return comment.AuthorID, false, nil
			}
			return pgtype.UUID{}, false, nil
		}

		if task.OriginatorSource.Valid {
			if task.OriginatorSource.String == string(attribution.SourceDirectHuman) && task.OriginatorUserID.Valid {
				return task.OriginatorUserID, false, nil
			}
			return pgtype.UUID{}, false, nil
		}
		if task.InitiatorUserID.Valid {
			return task.InitiatorUserID, false, nil
		}
		return pgtype.UUID{}, false, nil
	}

	if task.Context != nil {
		var qc service.QuickCreateContext
		if json.Unmarshal(task.Context, &qc) == nil && qc.Type == service.QuickCreateContextType {
			if qc.WorkspaceID != "" && workspaceID.Valid && qc.WorkspaceID != uuidToString(workspaceID) {
				return pgtype.UUID{}, false, nil
			}
			if task.OriginatorSource.Valid && task.OriginatorSource.String != string(attribution.SourceDirectHuman) {
				return pgtype.UUID{}, false, nil
			}
			if qc.RequesterID != "" {
				if parsed, err := util.ParseUUID(qc.RequesterID); err == nil {
					return parsed, false, nil
				}
			}
			if task.OriginatorUserID.Valid {
				return task.OriginatorUserID, false, nil
			}
		}
	}

	return pgtype.UUID{}, false, nil
}

// collectInitiatorTaskInputs gathers initiator-authored texts for explicit
// mention extraction plus task context texts (including issue title) for
// same-owner automatic knowledge suggestion in a single pass.
func (h *Handler) collectInitiatorTaskInputs(ctx context.Context, task *db.AgentTaskQueue, workspaceID, initiatorUUID pgtype.UUID) (mentionTexts []string, suggestTexts []string) {
	if h == nil || h.Queries == nil || task == nil || !initiatorUUID.Valid {
		return nil, nil
	}

	if task.ChatSessionID.Valid {
		var msgs []db.ChatMessage
		var err error
		if task.ChatInputTaskID.Valid {
			msgs, err = h.Queries.ListChatInputMessages(ctx, task.ChatInputTaskID)
		} else if legacy, lerr := h.Queries.ListChatMessagesForLegacyTask(ctx, task.ChatSessionID); lerr == nil {
			msgs = trailingUserMessages(legacy)
		} else {
			err = lerr
		}
		if err == nil {
			for _, msg := range msgs {
				if msg.Role != "" && msg.Role != "user" {
					continue
				}
				if strings.TrimSpace(msg.Content) != "" {
					mentionTexts = append(mentionTexts, msg.Content)
					suggestTexts = append(suggestTexts, msg.Content)
				}
			}
		}
	}

	if task.IssueID.Valid {
		seenComment := make(map[[16]byte]struct{})
		commentIDs := make([]pgtype.UUID, 0, 1+len(task.CoalescedCommentIds))
		appendCommentID := func(commentID pgtype.UUID) {
			if !commentID.Valid {
				return
			}
			if _, dup := seenComment[commentID.Bytes]; dup {
				return
			}
			seenComment[commentID.Bytes] = struct{}{}
			commentIDs = append(commentIDs, commentID)
		}
		appendCommentID(task.TriggerCommentID)
		for _, cid := range task.CoalescedCommentIds {
			appendCommentID(cid)
		}
		if len(commentIDs) > 0 {
			comments, err := h.Queries.ListCommentsInWorkspaceByIDs(ctx, db.ListCommentsInWorkspaceByIDsParams{
				WorkspaceID: workspaceID,
				Ids:         commentIDs,
			})
			if err == nil {
				byID := make(map[[16]byte]db.Comment, len(comments))
				for _, c := range comments {
					byID[c.ID.Bytes] = c
				}
				// Preserve trigger + coalesced comment order when collecting mentions.
				for _, cid := range commentIDs {
					comment, ok := byID[cid.Bytes]
					if !ok {
						continue
					}
					if comment.AuthorType == "member" && comment.AuthorID.Valid && comment.AuthorID.Bytes == initiatorUUID.Bytes && comment.Content != "" {
						mentionTexts = append(mentionTexts, comment.Content)
						suggestTexts = append(suggestTexts, comment.Content)
					}
				}
			}
		}
		if issue, err := h.Queries.GetIssueInWorkspace(ctx, db.GetIssueInWorkspaceParams{
			ID:          task.IssueID,
			WorkspaceID: workspaceID,
		}); err == nil {
			if strings.TrimSpace(issue.Title) != "" {
				suggestTexts = append(suggestTexts, issue.Title)
			}
			if issue.Description.Valid && strings.TrimSpace(issue.Description.String) != "" {
				suggestTexts = append(suggestTexts, issue.Description.String)
				if issue.DescriptionUpdatedBy.Valid && issue.DescriptionUpdatedBy.Bytes == initiatorUUID.Bytes {
					mentionTexts = append(mentionTexts, issue.Description.String)
				}
			}
		}
	}

	if !task.IssueID.Valid && !task.ChatSessionID.Valid && !task.AutopilotRunID.Valid && task.Context != nil {
		var qc service.QuickCreateContext
		if json.Unmarshal(task.Context, &qc) == nil && qc.Type == service.QuickCreateContextType && qc.Prompt != "" {
			mentionTexts = append(mentionTexts, qc.Prompt)
			suggestTexts = append(suggestTexts, qc.Prompt)
		}
	}

	return mentionTexts, suggestTexts
}

func extractMentionedKnowledgeIDs(texts []string) []pgtype.UUID {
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
				return docUUIDs
			}
		}
	}
	return docUUIDs
}

// collectInitiatorReferencedKnowledgeIDs extracts explicit
// mention://knowledge/<uuid> document IDs authored by initiatorUUID within the
// triggering inputs of task.
func (h *Handler) collectInitiatorReferencedKnowledgeIDs(ctx context.Context, task *db.AgentTaskQueue, workspaceID, initiatorUUID pgtype.UUID) []pgtype.UUID {
	mentionTexts, _ := h.collectInitiatorTaskInputs(ctx, task, workspaceID, initiatorUUID)
	return extractMentionedKnowledgeIDs(mentionTexts)
}

// resolveKnowledgeReadAccess enforces caller isolation for personal knowledge
// read endpoints across human tokens, cloud_pat, and task_token credentials.
// For task_token callers:
//   - Group / shared IM channels and non-human-initiated runs are denied (403).
//   - When the task initiator matches the runtime owner, active knowledge
//     documents/folders/tags of that owner are accessible.
//   - When another workspace member initiated the task on the owner's runtime,
//     collection/search endpoints return 403, while GET /documents/{id} allows
//     only active documents explicitly @-referenced by that initiator in this
//     task's inputs.
func (h *Handler) resolveKnowledgeReadAccess(w http.ResponseWriter, r *http.Request, requestedDocID pgtype.UUID) (pgtype.UUID, bool, bool) {
	userIDStr, ok := requireUserID(w, r)
	if !ok {
		return pgtype.UUID{}, false, false
	}
	tokenOwnerUUID, err := util.ParseUUID(userIDStr)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return pgtype.UUID{}, false, false
	}

	if !isMachineCredentialActor(r) {
		return tokenOwnerUUID, false, true
	}

	actorSource := r.Header.Get("X-Actor-Source")
	if actorSource == "cloud_pat" {
		return tokenOwnerUUID, true, true
	}

	// task_token path: fail closed unless the bound task proves safe access.
	var taskID, tokenWSID pgtype.UUID
	if verified, hasVerified := auth.VerifiedTaskTokenFromContext(r.Context()); hasVerified {
		taskID = verified.TaskID
		tokenWSID = verified.WorkspaceID
	} else {
		if rawTaskID := strings.TrimSpace(r.Header.Get("X-Task-ID")); rawTaskID != "" {
			if parsed, perr := util.ParseUUID(rawTaskID); perr == nil {
				taskID = parsed
			}
		}
		if rawWSID := strings.TrimSpace(r.Header.Get("X-Workspace-ID")); rawWSID != "" {
			if parsed, perr := util.ParseUUID(rawWSID); perr == nil {
				tokenWSID = parsed
			}
		}
	}
	if !taskID.Valid || !tokenWSID.Valid {
		writeError(w, http.StatusForbidden, "personal knowledge access requires a valid task context")
		return pgtype.UUID{}, false, false
	}

	task, err := h.Queries.GetAgentTask(r.Context(), taskID)
	if err != nil {
		writeError(w, http.StatusForbidden, "personal knowledge access denied for unknown task")
		return pgtype.UUID{}, false, false
	}
	if task.RuntimeID.Valid {
		rt, rtErr := h.getAgentRuntime(r.Context(), obsmetrics.RuntimeLookupSourceTask, task.RuntimeID)
		if rtErr != nil || rt.WorkspaceID.Bytes != tokenWSID.Bytes || !rt.OwnerID.Valid || rt.OwnerID.Bytes != tokenOwnerUUID.Bytes {
			writeError(w, http.StatusForbidden, "personal knowledge access denied for mismatched runtime context")
			return pgtype.UUID{}, false, false
		}
	}
	if task.IssueID.Valid {
		if _, ierr := h.Queries.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{
			ID:          task.IssueID,
			WorkspaceID: tokenWSID,
		}); ierr != nil {
			writeError(w, http.StatusForbidden, "personal knowledge access denied for task scope")
			return pgtype.UUID{}, false, false
		}
	}
	if task.ChatSessionID.Valid {
		cs, cerr := h.Queries.GetChatSession(r.Context(), task.ChatSessionID)
		if cerr != nil || cs.WorkspaceID.Bytes != tokenWSID.Bytes {
			writeError(w, http.StatusForbidden, "personal knowledge access denied for task scope")
			return pgtype.UUID{}, false, false
		}
	}

	initiatorUUID, sharedAudience, err := h.resolveTaskKnowledgeInitiator(r.Context(), &task, tokenWSID)
	if err != nil {
		writeError(w, http.StatusForbidden, "personal knowledge access denied")
		return pgtype.UUID{}, false, false
	}
	if sharedAudience {
		writeError(w, http.StatusForbidden, "personal knowledge is unavailable in group or shared channel conversations")
		return pgtype.UUID{}, false, false
	}
	if !initiatorUUID.Valid {
		writeError(w, http.StatusForbidden, "personal knowledge is only accessible for tasks directly initiated by a workspace member")
		return pgtype.UUID{}, false, false
	}

	if initiatorUUID.Bytes == tokenOwnerUUID.Bytes {
		return tokenOwnerUUID, true, true
	}

	if !requestedDocID.Valid {
		writeError(w, http.StatusForbidden, "personal knowledge search is unavailable because this task was not initiated by the runtime owner")
		return pgtype.UUID{}, false, false
	}

	allowedIDs := h.collectInitiatorReferencedKnowledgeIDs(r.Context(), &task, tokenWSID, initiatorUUID)
	for _, allowed := range allowedIDs {
		if allowed.Bytes == requestedDocID.Bytes {
			return initiatorUUID, true, true
		}
	}

	writeError(w, http.StatusForbidden, "personal knowledge document is not accessible for this task")
	return pgtype.UUID{}, false, false
}

func parseOptionalNullableUUID(raw *string) (pgtype.UUID, error) {
	if raw == nil || strings.TrimSpace(*raw) == "" {
		return pgtype.UUID{}, nil
	}
	return util.ParseUUID(strings.TrimSpace(*raw))
}

// --- Folders ---

func (h *Handler) ListPersonalKnowledgeFolders(w http.ResponseWriter, r *http.Request) {
	ownerUUID, _, ok := h.resolveKnowledgeReadAccess(w, r, pgtype.UUID{})
	if !ok {
		return
	}
	folders, err := h.PersonalKnowledgeService.ListFolders(r.Context(), ownerUUID)
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	docCounts, err := h.PersonalKnowledgeService.CountActiveDocsByFolder(r.Context(), ownerUUID, folders)
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	out := make([]KnowledgeFolderResponse, 0, len(folders))
	for _, f := range folders {
		out = append(out, knowledgeFolderToResponse(f, docCounts[f.ID.Bytes]))
	}
	writeJSON(w, http.StatusOK, map[string]any{"folders": out})
}

type createKnowledgeFolderRequest struct {
	ParentID    *string `json:"parent_id"`
	Name        string  `json:"name"`
	Description string  `json:"description"`
	Position    int32   `json:"position"`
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
		Description: req.Description,
		Position:    req.Position,
	})
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, knowledgeFolderToResponse(folder, 0))
}

type updateKnowledgeFolderRequest struct {
	ParentID    NullableUUIDField `json:"parent_id"`
	Name        *string           `json:"name"`
	Description *string           `json:"description"`
	Position    *int32            `json:"position"`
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
		Description: req.Description,
		Position:    req.Position,
	})
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	var docCount int64
	folders, lerr := h.PersonalKnowledgeService.ListFolders(r.Context(), ownerUUID)
	if lerr != nil {
		slog.WarnContext(r.Context(), "personal knowledge: failed to list folders for doc count after update", "error", lerr)
	} else {
		counts, cerr := h.PersonalKnowledgeService.CountActiveDocsByFolder(r.Context(), ownerUUID, folders)
		if cerr != nil {
			slog.WarnContext(r.Context(), "personal knowledge: failed to compute folder doc count after update", "error", cerr)
		} else {
			docCount = counts[folder.ID.Bytes]
		}
	}
	writeJSON(w, http.StatusOK, knowledgeFolderToResponse(folder, docCount))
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
	ownerUUID, activeOnly, ok := h.resolveKnowledgeReadAccess(w, r, pgtype.UUID{})
	if !ok {
		return
	}

	q := r.URL.Query()
	status := strings.TrimSpace(q.Get("status"))
	if activeOnly {
		// Machine credentials may only query active, confirmed knowledge notes.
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

	kind := strings.TrimSpace(strings.ToLower(q.Get("kind")))
	if kind != "" && kind != service.KnowledgeKindNote && kind != service.KnowledgeKindCard && kind != service.KnowledgeKindMemory {
		writeError(w, http.StatusBadRequest, "invalid kind filter")
		return
	}

	globalOnly := false
	var sourceWSUUID pgtype.UUID
	rawScope := strings.TrimSpace(strings.ToLower(q.Get("scope")))
	switch rawScope {
	case "", "all":
	case "global":
		globalOnly = true
	default:
		writeError(w, http.StatusBadRequest, "invalid scope filter")
		return
	}
	if rawSourceWS := strings.TrimSpace(q.Get("source_workspace_id")); rawSourceWS != "" {
		parsed, err := util.ParseUUID(rawSourceWS)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid source_workspace_id")
			return
		}
		sourceWSUUID = parsed
	}

	excludeContent := false
	if rawInclude := strings.TrimSpace(strings.ToLower(q.Get("include_content"))); rawInclude == "false" || rawInclude == "0" {
		excludeContent = true
	}

	docs, hasMore, err := h.PersonalKnowledgeService.ListDocumentsPage(r.Context(), service.ListDocumentsFilter{
		OwnerUserID:       ownerUUID,
		Status:            status,
		Kind:              kind,
		FolderID:          folderUUID,
		UnfiledOnly:       unfiledOnly,
		GlobalOnly:        globalOnly,
		SourceWorkspaceID: sourceWSUUID,
		Tag:               q.Get("tag"),
		Query:             q.Get("q"),
		Limit:             limit,
		Offset:            offset,
		ExcludeContent:    excludeContent,
	})
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}

	out := make([]KnowledgeDocumentResponse, 0, len(docs))
	for _, d := range docs {
		out = append(out, knowledgeDocumentToResponse(d))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"documents": out,
		"has_more":  hasMore,
	})
}

func (h *Handler) GetPersonalKnowledgeDocument(w http.ResponseWriter, r *http.Request) {
	docUUID, err := util.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid document id")
		return
	}
	ownerUUID, activeOnly, ok := h.resolveKnowledgeReadAccess(w, r, docUUID)
	if !ok {
		return
	}
	doc, err := h.PersonalKnowledgeService.GetDocument(r.Context(), ownerUUID, docUUID)
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	if activeOnly && doc.Status != service.KnowledgeStatusActive {
		writeError(w, http.StatusNotFound, service.ErrKnowledgeNotFound.Error())
		return
	}
	writeJSON(w, http.StatusOK, knowledgeDocumentToResponse(doc))
}

type createKnowledgeDocumentRequest struct {
	FolderID           *string  `json:"folder_id"`
	Kind               string   `json:"kind"`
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
		Kind:               req.Kind,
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
	Kind     *string           `json:"kind"`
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
		Kind:        req.Kind,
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
	Kind     *string           `json:"kind"`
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
		Kind:        req.Kind,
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
		OwnerUserID:  ownerUUID,
		DraftID:      draftUUID,
		TargetDocID:  targetUUID,
		DraftSummary: req.Summary,
		DraftContent: req.Content,
		DraftTags:    req.Tags,
	})
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, knowledgeDocumentToResponse(doc))
}

func (h *Handler) ListPersonalKnowledgeTags(w http.ResponseWriter, r *http.Request) {
	ownerUUID, activeOnly, ok := h.resolveKnowledgeReadAccess(w, r, pgtype.UUID{})
	if !ok {
		return
	}
	status := strings.TrimSpace(r.URL.Query().Get("status"))
	if activeOnly {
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

	sourceType := strings.TrimSpace(req.SourceType)
	if !h.authorizeDistillSource(w, r, ownerUUID, sourceType, wsUUID, refUUID) {
		return
	}

	result, err := h.PersonalKnowledgeService.DistillPreview(r.Context(), ownerUUID, sourceType, wsUUID, refUUID)
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (h *Handler) ListPersonalKnowledgeDistillationJobs(w http.ResponseWriter, r *http.Request) {
	userIDStr, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ownerUUID, ok := parseUUIDOrBadRequest(w, userIDStr, "user_id")
	if !ok {
		return
	}
	q := r.URL.Query()
	status := strings.TrimSpace(q.Get("status"))
	limit := int32(50)
	if rawLimit := strings.TrimSpace(q.Get("limit")); rawLimit != "" {
		if parsed, err := strconv.Atoi(rawLimit); err == nil && parsed > 0 {
			limit = int32(parsed)
		}
	}
	offset := int32(0)
	if rawOffset := strings.TrimSpace(q.Get("offset")); rawOffset != "" {
		if parsed, err := strconv.Atoi(rawOffset); err == nil && parsed >= 0 {
			offset = int32(parsed)
		}
	}

	jobs, err := h.PersonalKnowledgeService.ListDistillationJobs(r.Context(), ownerUUID, status, limit, offset)
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	out := make([]KnowledgeDistillationJobResponse, 0, len(jobs))
	for _, job := range jobs {
		out = append(out, knowledgeDistillationJobToResponse(job))
	}
	writeJSON(w, http.StatusOK, map[string]any{"jobs": out})
}

func (h *Handler) RetryPersonalKnowledgeDistillationJob(w http.ResponseWriter, r *http.Request) {
	userIDStr, ok := requireUserID(w, r)
	if !ok {
		return
	}
	ownerUUID, ok := parseUUIDOrBadRequest(w, userIDStr, "user_id")
	if !ok {
		return
	}
	jobUUID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "id")
	if !ok {
		return
	}

	existing, err := h.PersonalKnowledgeService.GetDistillationJob(r.Context(), ownerUUID, jobUUID)
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	if !h.authorizeDistillSource(w, r, ownerUUID, existing.SourceType, existing.SourceWorkspaceID, existing.SourceRefID) {
		return
	}

	job, err := h.PersonalKnowledgeService.RetryDistillationJob(r.Context(), ownerUUID, jobUUID)
	if err != nil {
		writeKnowledgeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, knowledgeDistillationJobToResponse(job))
}

// authorizeDistillSource enforces fine-grained source access controls matching
// the canonical read endpoints (workspace membership, collaboration isolation,
// private agent visibility, and private chat ownership) before distillation.
func (h *Handler) authorizeDistillSource(w http.ResponseWriter, r *http.Request, ownerUUID pgtype.UUID, sourceType string, wsUUID, refUUID pgtype.UUID) bool {
	if _, err := h.Queries.GetMemberByUserAndWorkspace(r.Context(), db.GetMemberByUserAndWorkspaceParams{
		UserID:      ownerUUID,
		WorkspaceID: wsUUID,
	}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusForbidden, service.ErrKnowledgeForbidden.Error())
		} else {
			writeError(w, http.StatusInternalServerError, "failed to verify workspace membership")
		}
		return false
	}

	authReq := r.Clone(r.Context())
	authReq.Method = http.MethodGet
	authReq.Header = r.Header.Clone()
	authReq.Header.Set("X-Workspace-ID", uuidToString(wsUUID))

	switch sourceType {
	case service.KnowledgeSourceChat:
		session, err := h.Queries.GetChatSession(r.Context(), refUUID)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeError(w, http.StatusNotFound, service.ErrKnowledgeNotFound.Error())
			} else {
				writeError(w, http.StatusInternalServerError, "failed to load chat session")
			}
			return false
		}
		if session.WorkspaceID.Bytes != wsUUID.Bytes {
			writeError(w, http.StatusNotFound, service.ErrKnowledgeNotFound.Error())
			return false
		}
		if session.CreatorID.Bytes != ownerUUID.Bytes {
			writeError(w, http.StatusForbidden, service.ErrKnowledgeForbidden.Error())
			return false
		}
		if session.IsAgentIntro {
			writeError(w, http.StatusForbidden, service.ErrKnowledgeForbidden.Error())
			return false
		}
		if binding, berr := h.Queries.GetChannelChatSessionBindingBySessionAny(r.Context(), session.ID); berr == nil {
			if execenv.AudienceOf(binding.ChannelType, binding.ChatType) != execenv.ChatAudienceDirect {
				writeError(w, http.StatusForbidden, service.ErrKnowledgeForbidden.Error())
				return false
			}
		} else if !errors.Is(berr, pgx.ErrNoRows) {
			writeError(w, http.StatusInternalServerError, "failed to verify chat channel binding")
			return false
		}
		agent, aerr := h.Queries.GetAgentInWorkspace(r.Context(), db.GetAgentInWorkspaceParams{
			ID:          session.AgentID,
			WorkspaceID: wsUUID,
		})
		if aerr != nil {
			if errors.Is(aerr, pgx.ErrNoRows) {
				writeError(w, http.StatusNotFound, service.ErrKnowledgeNotFound.Error())
			} else {
				writeError(w, http.StatusInternalServerError, "failed to load chat agent")
			}
			return false
		}
		if agent.SystemKey.Valid && strings.HasPrefix(agent.SystemKey.String, "agent_builder:") {
			writeError(w, http.StatusForbidden, service.ErrKnowledgeForbidden.Error())
			return false
		}
		if !h.canAccessPrivateAgent(r.Context(), agent, "member", uuidToString(ownerUUID), uuidToString(wsUUID)) {
			writeError(w, http.StatusForbidden, service.ErrKnowledgeForbidden.Error())
			return false
		}
		if _, perr := h.Queries.GetPublicChatSessionInWorkspace(r.Context(), db.GetPublicChatSessionInWorkspaceParams{
			ID:          session.ID,
			WorkspaceID: wsUUID,
		}); perr != nil {
			if errors.Is(perr, pgx.ErrNoRows) {
				writeError(w, http.StatusNotFound, service.ErrKnowledgeNotFound.Error())
			} else {
				writeError(w, http.StatusInternalServerError, "failed to verify chat session visibility")
			}
			return false
		}
		return true

	case service.KnowledgeSourceIssue:
		_, ok := h.loadIssueForUser(w, authReq, uuidToString(refUUID))
		return ok

	case service.KnowledgeSourceCodeReview:
		_, _, ok := h.requireTaskReadAccess(w, authReq, uuidToString(refUUID))
		return ok

	default:
		writeError(w, http.StatusBadRequest, "unsupported source_type")
		return false
	}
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
// claimed task. Only active notes owned by the verified direct human initiator
// (never falling back to runtime.OwnerID, and never in group/shared channels)
// are loaded so private knowledge cannot leak across users.
func (h *Handler) populateReferencedPersonalKnowledge(ctx context.Context, task *db.AgentTaskQueue, runtime db.AgentRuntime, resp *AgentTaskResponse) {
	if h == nil || h.Queries == nil || task == nil || resp == nil {
		return
	}
	if execenv.AudienceOf(resp.ChatChannelType, resp.ChatType) != execenv.ChatAudienceDirect {
		return
	}

	wsUUID := runtime.WorkspaceID
	if parsedWS, err := util.ParseUUID(resp.WorkspaceID); err == nil {
		wsUUID = parsedWS
	}

	initiatorUUID, sharedAudience, err := h.resolveTaskKnowledgeInitiator(ctx, task, wsUUID)
	if err != nil || sharedAudience || !initiatorUUID.Valid {
		return
	}

	mentionTexts, suggestTexts := h.collectInitiatorTaskInputs(ctx, task, wsUUID, initiatorUUID)
	docUUIDs := extractMentionedKnowledgeIDs(mentionTexts)
	if len(docUUIDs) > 0 {
		docs, err := h.Queries.ListActiveKnowledgeDocumentsByIDsAndOwner(ctx, db.ListActiveKnowledgeDocumentsByIDsAndOwnerParams{
			OwnerUserID: initiatorUUID,
			Ids:         docUUIDs,
		})
		if err == nil && len(docs) > 0 {
			items := make([]ReferencedKnowledgeItem, 0, len(docs))
			for _, doc := range docs {
				tags := doc.Tags
				if tags == nil {
					tags = []string{}
				}
				items = append(items, ReferencedKnowledgeItem{
					ID:      uuidToString(doc.ID),
					Kind:    doc.Kind,
					Title:   doc.Title,
					Summary: doc.Summary,
					Content: doc.Content,
					Tags:    tags,
				})
			}
			resp.ReferencedKnowledge = items
		}
	}

	// Automatic lightweight pointer suggestions are strictly same-owner only:
	// cross-user invocations never receive automatic personal knowledge pointers.
	if h.PersonalKnowledgeService != nil &&
		runtime.OwnerID.Valid &&
		initiatorUUID.Bytes == runtime.OwnerID.Bytes &&
		len(suggestTexts) > 0 {
		suggested, err := h.PersonalKnowledgeService.SuggestKnowledgeForTask(
			ctx,
			initiatorUUID,
			suggestTexts,
			docUUIDs,
			service.DefaultMaxSuggestedKnowledge,
		)
		if err == nil && len(suggested) > 0 {
			out := make([]SuggestedKnowledgeItem, 0, len(suggested))
			for _, item := range suggested {
				out = append(out, SuggestedKnowledgeItem{
					ID:      item.ID,
					Kind:    item.Kind,
					Title:   item.Title,
					Summary: item.Summary,
					Tags:    item.Tags,
				})
			}
			resp.SuggestedKnowledge = out
		}
	}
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
