package handler

import (
	"context"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/pkg/executionsummary"
)

// ListWorkspaceIssueExecutionSummaries serves compact per-issue live progress
// summaries for board cards and issue list rows in one workspace-scoped request.
func (h *Handler) ListWorkspaceIssueExecutionSummaries(w http.ResponseWriter, r *http.Request) {
	workspaceID := h.resolveWorkspaceID(r)
	member, ok := h.workspaceMember(w, r, workspaceID)
	if !ok {
		return
	}
	if h.DB == nil {
		writeError(w, http.StatusInternalServerError, "database unavailable")
		return
	}

	actorType, actorID := h.resolveActor(r, requestUserID(r), workspaceID)
	allowed, ok := h.accessibleAgentIDs(r.Context(), workspaceID, actorType, actorID, member.Role)
	if !ok {
		writeError(w, http.StatusInternalServerError, "failed to resolve agent access")
		return
	}

	wsUUID := parseUUID(workspaceID)
	ctx := r.Context()

	tasks, err := h.queryWorkspaceExecutionSummaryTasks(ctx, wsUUID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to query issue execution summaries")
		return
	}

	// Enforce the exact same per-agent access boundary as agent-task-snapshot.
	visibleTasks := make([]executionsummary.TaskRow, 0, len(tasks))
	runningTaskIDs := make([]pgtype.UUID, 0)
	for _, t := range tasks {
		if _, ok := allowed[t.AgentID]; !ok {
			continue
		}
		visibleTasks = append(visibleTasks, t)
		if t.Status == "running" {
			runningTaskIDs = append(runningTaskIDs, parseUUID(t.TaskID))
		}
	}
	if len(visibleTasks) == 0 {
		writeJSON(w, http.StatusOK, []executionsummary.Summary{})
		return
	}

	runningMeta, err := h.queryRunningTaskMessageMeta(ctx, runningTaskIDs)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to query running task progress")
		return
	}

	agents, err := h.queryWorkspaceSummaryAgents(ctx, wsUUID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to query workspace agents")
		return
	}

	squads, err := h.queryWorkspaceSummarySquads(ctx, wsUUID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to query workspace squads")
		return
	}

	summaries := executionsummary.Build(visibleTasks, runningMeta, agents, squads, time.Now().UTC())
	writeJSON(w, http.StatusOK, summaries)
}

func (h *Handler) queryWorkspaceExecutionSummaryTasks(
	ctx context.Context,
	workspaceID pgtype.UUID,
) ([]executionsummary.TaskRow, error) {
	// Candidate issues: every non-triage open issue with an active task OR a
	// recent (7d) run on an in-flight status (in_progress / in_review / blocked).
	const query = `
WITH active_issue_ids AS (
	SELECT DISTINCT atq.issue_id
	FROM agent_task_queue atq
	JOIN agent a ON a.id = atq.agent_id
	JOIN issue i ON i.id = atq.issue_id
	WHERE a.workspace_id = $1
	  AND i.workspace_id = $1
	  AND i.admission_status IN ('not_required', 'accepted')
	  AND atq.status IN ('queued', 'dispatched', 'running', 'waiting_local_directory')
),
recent_issue_ids AS (
	SELECT DISTINCT atq.issue_id
	FROM agent_task_queue atq
	JOIN agent a ON a.id = atq.agent_id
	JOIN issue i ON i.id = atq.issue_id
	WHERE a.workspace_id = $1
	  AND i.workspace_id = $1
	  AND i.admission_status IN ('not_required', 'accepted')
	  AND i.status IN ('in_progress', 'in_review', 'blocked')
	  AND atq.created_at >= NOW() - INTERVAL '7 days'
	LIMIT 200
),
candidate_issues AS (
	SELECT issue_id FROM active_issue_ids
	UNION
	SELECT issue_id FROM recent_issue_ids
)
SELECT
	atq.id,
	atq.issue_id,
	i.status,
	COALESCE(i.assignee_type, ''),
	i.assignee_id,
	atq.agent_id,
	atq.status,
	atq.dispatched_at,
	atq.started_at,
	atq.completed_at,
	atq.created_at,
	COALESCE(atq.failure_reason, '')
FROM candidate_issues ci
JOIN issue i ON i.id = ci.issue_id
JOIN agent_task_queue atq ON atq.issue_id = ci.issue_id
ORDER BY atq.issue_id, atq.created_at ASC, atq.id ASC
`
	rows, err := h.DB.Query(ctx, query, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var result []executionsummary.TaskRow
	for rows.Next() {
		var (
			id, issueID, assigneeID, agentID pgtype.UUID
			issueStatus, assigneeType        string
			status, failureReason            string
			dispatchedAt, startedAt          pgtype.Timestamptz
			completedAt, createdAt           pgtype.Timestamptz
		)
		if err := rows.Scan(
			&id,
			&issueID,
			&issueStatus,
			&assigneeType,
			&assigneeID,
			&agentID,
			&status,
			&dispatchedAt,
			&startedAt,
			&completedAt,
			&createdAt,
			&failureReason,
		); err != nil {
			return nil, err
		}
		row := executionsummary.TaskRow{
			TaskID:        uuidToString(id),
			IssueID:       uuidToString(issueID),
			IssueStatus:   issueStatus,
			AssigneeType:  assigneeType,
			AssigneeID:    uuidToString(assigneeID),
			AgentID:       uuidToString(agentID),
			Status:        status,
			CreatedAt:     createdAt.Time,
			FailureReason: failureReason,
		}
		if dispatchedAt.Valid {
			t := dispatchedAt.Time
			row.DispatchedAt = &t
		}
		if startedAt.Valid {
			t := startedAt.Time
			row.StartedAt = &t
		}
		if completedAt.Valid {
			t := completedAt.Time
			row.CompletedAt = &t
		}
		result = append(result, row)
	}
	return result, rows.Err()
}

func (h *Handler) queryRunningTaskMessageMeta(
	ctx context.Context,
	taskIDs []pgtype.UUID,
) (map[string]executionsummary.RunningMessageMeta, error) {
	out := make(map[string]executionsummary.RunningMessageMeta, len(taskIDs))
	if len(taskIDs) == 0 {
		return out, nil
	}

	// Uses idx_task_message_task_id_seq (task_id, seq) via LATERAL Top-1 and
	// lightweight phase flags without loading bulky tool_result outputs.
	const query = `
SELECT
	tid,
	latest.created_at,
	COALESCE(latest.type, ''),
	COALESCE(latest.tool, ''),
	COALESCE(LEFT(latest.content, 160), ''),
	latest.input,
	EXISTS (
		SELECT 1 FROM task_message tm
		WHERE tm.task_id = tid
		  AND tm.type = 'tool_use'
		  AND (
			tm.input ? 'old_string'
			OR tm.input ? 'content'
			OR tm.input ? 'changes'
			OR COALESCE(tm.tool, '') ~* '\m(write|edit|patch|replace|create_file|apply_patch)\M'
		  )
	) AS has_write,
	EXISTS (
		SELECT 1 FROM task_message tm
		WHERE tm.task_id = tid
		  AND tm.type = 'tool_use'
		  AND (
			tm.input ? 'command'
			OR COALESCE(tm.tool, '') ~* '\m(bash|shell|exec|terminal|run_command)\M'
		  )
	) AS has_command,
	EXISTS (
		SELECT 1 FROM task_message tm
		WHERE tm.task_id = tid
		  AND tm.type = 'text'
		  AND COALESCE(tm.content, '') <> ''
	) AS has_deliver
FROM unnest($1::uuid[]) AS tid
LEFT JOIN LATERAL (
	SELECT created_at, type, tool, content, input
	FROM task_message
	WHERE task_id = tid
	ORDER BY seq DESC
	LIMIT 1
) latest ON TRUE
`
	rows, err := h.DB.Query(ctx, query, taskIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var (
			tid         pgtype.UUID
			lastAt      pgtype.Timestamptz
			lastType    string
			lastTool    string
			lastContent string
			lastInput   []byte
			hasWrite    bool
			hasCommand  bool
			hasDeliver  bool
		)
		if err := rows.Scan(
			&tid,
			&lastAt,
			&lastType,
			&lastTool,
			&lastContent,
			&lastInput,
			&hasWrite,
			&hasCommand,
			&hasDeliver,
		); err != nil {
			return nil, err
		}
		meta := executionsummary.RunningMessageMeta{
			LastType:    lastType,
			LastTool:    lastTool,
			LastContent: lastContent,
			LastInput:   lastInput,
			HasWrite:    hasWrite,
			HasCommand:  hasCommand,
			HasDeliver:  hasDeliver,
		}
		if lastAt.Valid {
			t := lastAt.Time
			meta.LastMessageAt = &t
		}
		out[uuidToString(tid)] = meta
	}
	return out, rows.Err()
}

func (h *Handler) queryWorkspaceSummaryAgents(
	ctx context.Context,
	workspaceID pgtype.UUID,
) (map[string]executionsummary.AgentInfo, error) {
	const query = `
SELECT id, name, COALESCE(template_key, '')
FROM agent
WHERE workspace_id = $1
`
	rows, err := h.DB.Query(ctx, query, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make(map[string]executionsummary.AgentInfo)
	for rows.Next() {
		var id pgtype.UUID
		var name, tplKey string
		if err := rows.Scan(&id, &name, &tplKey); err != nil {
			return nil, err
		}
		sid := uuidToString(id)
		out[sid] = executionsummary.AgentInfo{ID: sid, Name: name, TemplateKey: tplKey}
	}
	return out, rows.Err()
}

func (h *Handler) queryWorkspaceSummarySquads(
	ctx context.Context,
	workspaceID pgtype.UUID,
) (map[string]executionsummary.SquadInfo, error) {
	const squadQuery = `
SELECT id, name, leader_id, COALESCE(template_key, '')
FROM squad
WHERE workspace_id = $1 AND archived_at IS NULL
`
	rows, err := h.DB.Query(ctx, squadQuery, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make(map[string]executionsummary.SquadInfo)
	squadIDs := make([]pgtype.UUID, 0)
	for rows.Next() {
		var id, leaderID pgtype.UUID
		var name, tplKey string
		if err := rows.Scan(&id, &name, &leaderID, &tplKey); err != nil {
			return nil, err
		}
		sid := uuidToString(id)
		out[sid] = executionsummary.SquadInfo{
			ID:          sid,
			Name:        name,
			LeaderID:    uuidToString(leaderID),
			TemplateKey: tplKey,
		}
		squadIDs = append(squadIDs, id)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(squadIDs) == 0 {
		return out, nil
	}

	const memberQuery = `
SELECT squad_id, member_id, COALESCE(role, '')
FROM squad_member
WHERE squad_id = ANY($1::uuid[]) AND member_type = 'agent'
ORDER BY created_at ASC, id ASC
`
	mRows, err := h.DB.Query(ctx, memberQuery, squadIDs)
	if err != nil {
		return nil, err
	}
	defer mRows.Close()

	for mRows.Next() {
		var sqID, memberID pgtype.UUID
		var role string
		if err := mRows.Scan(&sqID, &memberID, &role); err != nil {
			return nil, err
		}
		sid := uuidToString(sqID)
		if sq, ok := out[sid]; ok {
			sq.Members = append(sq.Members, executionsummary.SquadMember{
				MemberID: uuidToString(memberID),
				Role:     role,
			})
			out[sid] = sq
		}
	}
	return out, mRows.Err()
}
