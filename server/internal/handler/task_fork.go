package handler

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// ForkTaskRequest is the JSON payload for POST /api/issues/{id}/tasks/{taskId}/fork.
type ForkTaskRequest struct {
	SteeringPrompt  string `json:"steering_prompt"`
	TargetAgentID   string `json:"target_agent_id,omitempty"`
	ActiveRunPolicy string `json:"active_run_policy,omitempty"`
	CheckpointID    string `json:"checkpoint_id,omitempty"`
}

// ForkTaskResponse wraps the newly created fork task and optional cancellation metadata.
type ForkTaskResponse struct {
	Task            AgentTaskResponse  `json:"task"`
	SourceTask      *AgentTaskResponse `json:"source_task,omitempty"`
	CancelledTaskID string             `json:"cancelled_task_id,omitempty"`
}

// AdoptBranchResponse is returned by POST /api/issues/{id}/tasks/{taskId}/adopt-branch.
type AdoptBranchResponse struct {
	AdoptedTask     AgentTaskResponse `json:"adopted_task"`
	ArchivedTaskIDs []string          `json:"archived_task_ids"`
}

// ForkTask creates a new execution branch starting from an existing task node on an issue.
func (h *Handler) ForkTask(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	issue, ok := h.loadIssueForUser(w, r, id)
	if !ok {
		return
	}
	workspaceID := uuidToString(issue.WorkspaceID)
	if !h.requireAgentAutonomy(w, r, workspaceID, service.AutonomyContributor, "fork execution tasks") {
		return
	}

	sourceTaskID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "taskId"), "taskId")
	if !ok {
		return
	}

	var req ForkTaskRequest
	if r.ContentLength != 0 {
		bodyReader := http.MaxBytesReader(w, r.Body, 1<<20)
		if err := json.NewDecoder(bodyReader).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
			var maxBytesErr *http.MaxBytesError
			if errors.As(err, &maxBytesErr) {
				writeError(w, http.StatusRequestEntityTooLarge, "request body too large")
				return
			}
			writeError(w, http.StatusBadRequest, "invalid request body")
			return
		}
	}

	var targetAgentID pgtype.UUID
	if req.TargetAgentID != "" {
		parsed, ok := parseUUIDOrBadRequest(w, req.TargetAgentID, "target_agent_id")
		if !ok {
			return
		}
		targetAgentID = parsed
	}
	var checkpointID pgtype.UUID
	if req.CheckpointID != "" {
		parsed, ok := parseUUIDOrBadRequest(w, req.CheckpointID, "checkpoint_id")
		if !ok {
			return
		}
		checkpointID = parsed
	}

	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	actorType, actorID := h.resolveActor(r, userID, workspaceID)
	actorUserID := memberActorUserID(actorType, actorID)
	originatorUserID := h.invokeOriginatorFromRequest(r, actorType, actorID)
	canInvoke := func(agent db.Agent) bool {
		return h.canInvokeAgent(r.Context(), agent, actorType, actorID, originatorUserID, workspaceID)
	}

	result, err := h.TaskService.ForkTask(r.Context(), service.ForkTaskParams{
		IssueID:         issue.ID,
		SourceTaskID:    sourceTaskID,
		CheckpointID:    checkpointID,
		TargetAgentID:   targetAgentID,
		SteeringPrompt:  req.SteeringPrompt,
		ActiveRunPolicy: req.ActiveRunPolicy,
		ActorUserID:     actorUserID,
		CanInvoke:       canInvoke,
	})
	if writeIssueAdmissionError(w, err) {
		return
	}
	if errors.Is(err, service.ErrRerunInvokeNotAllowed) {
		h.writeDispatchBlocked(w, http.StatusForbidden, ReasonInvocationNotAllowed)
		return
	}
	if errors.Is(err, service.ErrForkSourceNotFound) || errors.Is(err, service.ErrForkIssueNotFound) || errors.Is(err, service.ErrForkCheckpointNotFound) {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if errors.Is(err, service.ErrForkInvalidPolicy) || errors.Is(err, service.ErrForkTargetAgentBad) || errors.Is(err, service.ErrForkSteeringTooLong) {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err != nil {
		slog.Error("fork task failed", "issue_id", id, "source_task_id", chi.URLParam(r, "taskId"), "error", err)
		writeError(w, http.StatusInternalServerError, "failed to fork task")
		return
	}

	taskResp := taskToResponse(*result.Task, workspaceID)
	attrs := []*TaskAttribution{taskResp.Attribution}
	var sourceResp *AgentTaskResponse
	if result.SourceTask != nil {
		sr := taskToResponse(*result.SourceTask, workspaceID)
		sourceResp = &sr
		attrs = append(attrs, sr.Attribution)
	}
	h.hydrateTaskAttributions(r.Context(), attrs)

	writeJSON(w, http.StatusCreated, ForkTaskResponse{
		Task:            taskResp,
		SourceTask:      sourceResp,
		CancelledTaskID: uuidToString(result.CancelledTaskID),
	})
}

// AdoptTaskBranch marks a task's branch as the adopted primary deliverable for the
// issue and archives all sibling candidate branches in one atomic transaction.
func (h *Handler) AdoptTaskBranch(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	issue, ok := h.loadIssueForUser(w, r, id)
	if !ok {
		return
	}
	workspaceID := uuidToString(issue.WorkspaceID)
	if !h.requireAgentAutonomy(w, r, workspaceID, service.AutonomyContributor, "adopt execution branches") {
		return
	}

	taskID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "taskId"), "taskId")
	if !ok {
		return
	}
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	actorType, actorID := h.resolveActor(r, userID, workspaceID)
	actorUserID := memberActorUserID(actorType, actorID)

	result, err := h.TaskService.AdoptTaskBranch(r.Context(), issue.ID, taskID, actorUserID)
	if errors.Is(err, service.ErrAdoptTaskNotFound) || errors.Is(err, service.ErrForkIssueNotFound) {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if errors.Is(err, service.ErrAdoptTaskNotEligible) {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	if err != nil {
		slog.Error("adopt branch failed", "issue_id", id, "task_id", chi.URLParam(r, "taskId"), "error", err)
		writeError(w, http.StatusInternalServerError, "failed to adopt branch")
		return
	}

	h.notifyTaskDecisionGateResolved(r.Context(), issue.WorkspaceID, *result.AdoptedTask, &issue, actorType, actorID, "branch_adopted")

	adoptedResp := taskToResponse(*result.AdoptedTask, workspaceID)
	h.hydrateTaskAttributions(r.Context(), []*TaskAttribution{adoptedResp.Attribution})
	archivedIDs := make([]string, 0, len(result.ArchivedTasks))
	for _, t := range result.ArchivedTasks {
		archivedIDs = append(archivedIDs, uuidToString(t.ID))
	}

	writeJSON(w, http.StatusOK, AdoptBranchResponse{
		AdoptedTask:     adoptedResp,
		ArchivedTaskIDs: archivedIDs,
	})
}
