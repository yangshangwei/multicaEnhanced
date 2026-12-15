package executionsummary

import (
	"encoding/json"
	"path"
	"regexp"
	"sort"
	"strings"
	"time"
)

// RoleStatus is one compact role dot in the board/list micro-progress strip.
type RoleStatus struct {
	AgentID    string `json:"agent_id"`
	RoleLabel  string `json:"role_label"`
	Status     string `json:"status"`
	DurationMs int64  `json:"duration_ms"`
}

// Summary is a compact per-issue live execution projection designed for
// workspace-wide board cards and issue list rows (one query per workspace).
type Summary struct {
	IssueID          string       `json:"issue_id"`
	Mode             string       `json:"mode"`
	Status           string       `json:"status"`
	Attention        string       `json:"attention"`
	StartedAt        *string      `json:"started_at,omitempty"`
	LastActivityAt   *string      `json:"last_activity_at,omitempty"`
	TotalDurationMs  int64        `json:"total_duration_ms"`
	ActiveAgentID    string       `json:"active_agent_id,omitempty"`
	ActiveAgentName  string       `json:"active_agent_name,omitempty"`
	ActiveRoleLabel  string       `json:"active_role_label,omitempty"`
	StageIndex       int          `json:"stage_index"`
	StageTotal       int          `json:"stage_total"`
	StageKind        string       `json:"stage_kind,omitempty"`
	CurrentAction    string       `json:"current_action,omitempty"`
	SquadID          string       `json:"squad_id,omitempty"`
	SquadName        string       `json:"squad_name,omitempty"`
	SquadTemplateKey string       `json:"squad_template_key,omitempty"`
	IsCustomOrder    bool         `json:"is_custom_order,omitempty"`
	ReworkCount      int          `json:"rework_count,omitempty"`
	ActiveRound      int          `json:"active_round,omitempty"`
	Roles            []RoleStatus `json:"roles,omitempty"`
}

// TaskRow carries the minimal task columns needed to derive a summary.
type TaskRow struct {
	TaskID        string
	IssueID       string
	IssueStatus   string
	AssigneeType  string
	AssigneeID    string
	AgentID       string
	Status        string
	DispatchedAt  *time.Time
	StartedAt     *time.Time
	CompletedAt   *time.Time
	CreatedAt     time.Time
	FailureReason string
}

// AgentInfo carries the minimal agent metadata used for role and label resolution.
type AgentInfo struct {
	ID          string
	Name        string
	TemplateKey string
}

// SquadMember is an agent seat in a squad roster.
type SquadMember struct {
	MemberID string
	Role     string
}

// SquadInfo describes an active squad and its agent roster.
type SquadInfo struct {
	ID          string
	Name        string
	LeaderID    string
	TemplateKey string
	Members     []SquadMember
}

// RunningMessageMeta summarizes the latest persisted message and coarse tool
// phase flags for an actively running task without loading bulky outputs.
type RunningMessageMeta struct {
	LastMessageAt *time.Time
	LastType      string
	LastTool      string
	LastContent   string
	LastInput     []byte
	HasWrite      bool
	HasCommand    bool
	HasDeliver    bool
}

var builtinSquadRoleOrder = map[string][]string{
	"feature-delivery": {
		"product-analyst",
		"architect",
		"implementer",
		"qa-engineer",
		"code-reviewer",
	},
	"bug-fix": {
		"product-analyst",
		"qa-engineer",
		"diagnostician",
		"implementer",
		"code-reviewer",
	},
	"review-gate": {
		"code-reviewer",
		"qa-engineer",
	},
}

var (
	planToolRe    = regexp.MustCompile(`(?i)(todo|update_plan|write_todos|task_plan)`)
	roleColonRe   = regexp.MustCompile(`[：:]`)
	roleSentenceP = regexp.MustCompile(`[，,。.;；、]`)
	cjkRe         = regexp.MustCompile(`[\p{Han}]`)
)

func isActiveStatus(status string) bool {
	switch status {
	case "queued", "dispatched", "waiting_local_directory", "running":
		return true
	default:
		return false
	}
}

func taskDurationMs(task TaskRow, now time.Time) int64 {
	start := task.CreatedAt
	if task.StartedAt != nil {
		start = *task.StartedAt
	} else if task.DispatchedAt != nil {
		start = *task.DispatchedAt
	}
	end := now
	if !isActiveStatus(task.Status) && task.CompletedAt != nil {
		end = *task.CompletedAt
	}
	ms := end.Sub(start).Milliseconds()
	if ms < 0 {
		return 0
	}
	return ms
}

func compactRoleLabel(roleText, fallback string) string {
	cleaned := strings.TrimSpace(roleText)
	if cleaned == "" {
		return fallback
	}
	// Explicit "Label: description" / "标签：描述" prefix format.
	if loc := roleColonRe.FindStringIndex(cleaned); loc != nil && loc[0] > 0 {
		prefix := strings.TrimSpace(cleaned[:loc[0]])
		prefixRunes := []rune(prefix)
		maxLen := 16
		if cjkRe.MatchString(prefix) {
			maxLen = 8
		}
		if len(prefixRunes) >= 2 && len(prefixRunes) <= maxLen && !roleSentenceP.MatchString(prefix) {
			return prefix
		}
	}
	if roleSentenceP.MatchString(cleaned) {
		return fallback
	}
	if cjkRe.MatchString(cleaned) {
		n := len([]rune(cleaned))
		if n >= 2 && n <= 6 {
			return cleaned
		}
		return fallback
	}
	words := strings.Fields(cleaned)
	if len([]rune(cleaned)) >= 2 && len([]rune(cleaned)) <= 16 && len(words) <= 2 {
		return cleaned
	}
	return fallback
}

func truncateText(raw string, maxRunes int) string {
	collapsed := strings.Join(strings.Fields(raw), " ")
	runes := []rune(collapsed)
	if len(runes) <= maxRunes {
		return collapsed
	}
	return string(runes[:maxRunes-1]) + "…"
}

func shortPath(raw string) string {
	trimmed := strings.TrimSpace(strings.ReplaceAll(raw, "\\", "/"))
	if trimmed == "" {
		return ""
	}
	clean := path.Clean(trimmed)
	segs := strings.Split(strings.Trim(clean, "/"), "/")
	if len(segs) <= 2 {
		return strings.Join(segs, "/")
	}
	return strings.Join(segs[len(segs)-2:], "/")
}

func extractAction(meta RunningMessageMeta) string {
	if meta.LastType == "tool_use" && !planToolRe.MatchString(meta.LastTool) {
		var input map[string]any
		if len(meta.LastInput) > 0 {
			_ = json.Unmarshal(meta.LastInput, &input)
		}
		if cmd, ok := input["command"].(string); ok && strings.TrimSpace(cmd) != "" {
			return truncateText(cmd, 56)
		}
		for _, key := range []string{"file_path", "path", "target_file", "filename"} {
			if fp, ok := input[key].(string); ok && strings.TrimSpace(fp) != "" {
				sp := shortPath(fp)
				if sp != "" {
					if meta.LastTool != "" {
						return truncateText(meta.LastTool+" "+sp, 56)
					}
					return truncateText(sp, 56)
				}
			}
		}
		if pat, ok := input["pattern"].(string); ok && strings.TrimSpace(pat) != "" {
			return truncateText(meta.LastTool+" "+pat, 56)
		}
		if meta.LastTool != "" {
			return truncateText(meta.LastTool, 56)
		}
	}
	if meta.LastType == "text" && strings.TrimSpace(meta.LastContent) != "" {
		return truncateText(meta.LastContent, 56)
	}
	return ""
}

func deriveSingleStage(taskStatus string, meta RunningMessageMeta) (int, string) {
	if taskStatus == "completed" {
		return 3, "deliver"
	}
	if meta.HasDeliver && (meta.HasWrite || meta.HasCommand) && meta.LastType == "text" {
		return 3, "deliver"
	}
	if meta.HasCommand {
		return 2, "verify"
	}
	if meta.HasWrite {
		return 1, "implement"
	}
	return 0, "explore"
}

func resolveSquad(
	assigneeType string,
	assigneeID string,
	tasks []TaskRow,
	squads map[string]SquadInfo,
) *SquadInfo {
	if assigneeType == "squad" && assigneeID != "" {
		if sq, ok := squads[assigneeID]; ok {
			return &sq
		}
	}
	if len(tasks) < 2 {
		return nil
	}
	agentSet := make(map[string]struct{}, len(tasks))
	for _, t := range tasks {
		agentSet[t.AgentID] = struct{}{}
	}
	if len(agentSet) < 2 {
		return nil
	}
	var best *SquadInfo
	bestOverlap := 1
	for _, sq := range squads {
		memberSet := map[string]struct{}{sq.LeaderID: {}}
		for _, m := range sq.Members {
			memberSet[m.MemberID] = struct{}{}
		}
		overlap := 0
		for aid := range agentSet {
			if _, ok := memberSet[aid]; ok {
				overlap++
			}
		}
		if overlap > bestOverlap {
			bestOverlap = overlap
			copySq := sq
			best = &copySq
		}
	}
	return best
}

func formatRFC3339Ptr(t *time.Time) *string {
	if t == nil || t.IsZero() {
		return nil
	}
	s := t.UTC().Format(time.RFC3339)
	return &s
}

// Build computes compact board/list progress projections from pre-fetched task,
// running message, agent, and squad metadata.
func Build(
	tasks []TaskRow,
	runningMeta map[string]RunningMessageMeta,
	agents map[string]AgentInfo,
	squads map[string]SquadInfo,
	now time.Time,
) []Summary {
	if len(tasks) == 0 {
		return []Summary{}
	}

	byIssue := make(map[string][]TaskRow)
	issueOrder := make([]string, 0)
	for _, t := range tasks {
		if _, exists := byIssue[t.IssueID]; !exists {
			issueOrder = append(issueOrder, t.IssueID)
		}
		byIssue[t.IssueID] = append(byIssue[t.IssueID], t)
	}

	out := make([]Summary, 0, len(issueOrder))
	for _, issueID := range issueOrder {
		issueTasks := byIssue[issueID]
		sort.Slice(issueTasks, func(i, j int) bool {
			if !issueTasks[i].CreatedAt.Equal(issueTasks[j].CreatedAt) {
				return issueTasks[i].CreatedAt.Before(issueTasks[j].CreatedAt)
			}
			return issueTasks[i].TaskID < issueTasks[j].TaskID
		})

		first := issueTasks[0]
		squad := resolveSquad(first.AssigneeType, first.AssigneeID, issueTasks, squads)

		if squad != nil {
			if summary, ok := buildSquadSummary(issueID, first.IssueStatus, *squad, issueTasks, runningMeta, agents, now); ok {
				out = append(out, summary)
			}
			continue
		}

		if summary, ok := buildSingleSummary(issueID, issueTasks, runningMeta, agents, now); ok {
			out = append(out, summary)
		}
	}

	return out
}

func buildSingleSummary(
	issueID string,
	tasks []TaskRow,
	runningMeta map[string]RunningMessageMeta,
	agents map[string]AgentInfo,
	now time.Time,
) (Summary, bool) {
	var focus *TaskRow
	for i := len(tasks) - 1; i >= 0; i-- {
		if isActiveStatus(tasks[i].Status) {
			t := tasks[i]
			focus = &t
			break
		}
	}
	if focus == nil {
		last := tasks[len(tasks)-1]
		if last.Status != "failed" {
			return Summary{}, false
		}
		focus = &last
	}

	agent := agents[focus.AgentID]
	meta := runningMeta[focus.TaskID]
	stageIdx, stageKind := deriveSingleStage(focus.Status, meta)

	attention := "none"
	if focus.Status == "failed" {
		attention = "failed"
	} else if focus.Status == "waiting_local_directory" {
		attention = "waiting_directory"
	}

	startTime := focus.CreatedAt
	if focus.StartedAt != nil {
		startTime = *focus.StartedAt
	} else if focus.DispatchedAt != nil {
		startTime = *focus.DispatchedAt
	}
	lastActivity := &startTime
	if meta.LastMessageAt != nil {
		lastActivity = meta.LastMessageAt
	} else if focus.CompletedAt != nil {
		lastActivity = focus.CompletedAt
	}

	return Summary{
		IssueID:         issueID,
		Mode:            "single",
		Status:          focus.Status,
		Attention:       attention,
		StartedAt:       formatRFC3339Ptr(&startTime),
		LastActivityAt:  formatRFC3339Ptr(lastActivity),
		TotalDurationMs: taskDurationMs(*focus, now),
		ActiveAgentID:   focus.AgentID,
		ActiveAgentName: agent.Name,
		StageIndex:      stageIdx,
		StageTotal:      4,
		StageKind:       stageKind,
		CurrentAction:   extractAction(meta),
	}, true
}

func buildSquadSummary(
	issueID string,
	issueStatus string,
	squad SquadInfo,
	tasks []TaskRow,
	runningMeta map[string]RunningMessageMeta,
	agents map[string]AgentInfo,
	now time.Time,
) (Summary, bool) {
	firstRunByAgent := make(map[string]time.Time)
	for _, t := range tasks {
		if _, ok := firstRunByAgent[t.AgentID]; !ok {
			firstRunByAgent[t.AgentID] = t.CreatedAt
		}
	}

	type rosterEntry struct {
		role  string
		order int
	}
	rosterMeta := make(map[string]rosterEntry)
	orderedCandidates := make([]string, 0, len(squad.Members))
	for idx, m := range squad.Members {
		if m.MemberID == squad.LeaderID {
			continue
		}
		if _, exists := rosterMeta[m.MemberID]; exists {
			continue
		}
		rosterMeta[m.MemberID] = rosterEntry{role: m.Role, order: idx}
		orderedCandidates = append(orderedCandidates, m.MemberID)
	}
	for _, t := range tasks {
		if t.AgentID == squad.LeaderID {
			continue
		}
		if _, exists := rosterMeta[t.AgentID]; !exists {
			rosterMeta[t.AgentID] = rosterEntry{order: len(orderedCandidates) + 1000}
			orderedCandidates = append(orderedCandidates, t.AgentID)
		}
	}

	builtinOrder, hasBuiltinOrder := builtinSquadRoleOrder[squad.TemplateKey]
	isCustomOrder := !hasBuiltinOrder

	builtinIdx := func(agentID string) int {
		if !hasBuiltinOrder {
			return -1
		}
		tpl := agents[agentID].TemplateKey
		if tpl == "" {
			return -1
		}
		for i, key := range builtinOrder {
			if key == tpl {
				return i
			}
		}
		return -1
	}

	sort.SliceStable(orderedCandidates, func(i, j int) bool {
		aID, bID := orderedCandidates[i], orderedCandidates[j]
		if hasBuiltinOrder {
			ai, bi := builtinIdx(aID), builtinIdx(bID)
			if ai != -1 && bi != -1 && ai != bi {
				return ai < bi
			}
			if ai != -1 && bi == -1 {
				return true
			}
			if ai == -1 && bi != -1 {
				return false
			}
		}
		aFirst, aRan := firstRunByAgent[aID]
		bFirst, bRan := firstRunByAgent[bID]
		if aRan && bRan && !aFirst.Equal(bFirst) {
			return aFirst.Before(bFirst)
		}
		if aRan && !bRan {
			return true
		}
		if !aRan && bRan {
			return false
		}
		return rosterMeta[aID].order < rosterMeta[bID].order
	})

	roleIndex := make(map[string]int, len(orderedCandidates))
	for idx, aid := range orderedCandidates {
		roleIndex[aid] = idx
	}

	type turnRecord struct {
		task     TaskRow
		agentID  string
		isRework bool
		round    int
		status   string
		duration int64
	}

	workerTasks := make([]TaskRow, 0, len(tasks))
	var leaderDurationMs int64
	for _, t := range tasks {
		if t.AgentID == squad.LeaderID {
			leaderDurationMs += taskDurationMs(t, now)
			continue
		}
		workerTasks = append(workerTasks, t)
	}

	occurrence := make(map[string]int)
	turns := make([]turnRecord, 0, len(workerTasks))
	totalReturns := 0
	var lastReturnFromAgent string
	lastReturnToIndex := -1

	for _, t := range workerTasks {
		round := occurrence[t.AgentID] + 1
		occurrence[t.AgentID] = round
		isRework := round > 1

		currIdx := roleIndex[t.AgentID]
		if isRework && len(turns) > 0 {
			prev := &turns[len(turns)-1]
			prevIdx := roleIndex[prev.agentID]
			if prev.agentID != t.AgentID && currIdx < prevIdx {
				totalReturns++
				lastReturnFromAgent = prev.agentID
				lastReturnToIndex = currIdx
				if prev.status == "done" {
					prev.status = "returned"
				}
			}
		}

		st := "done"
		if isActiveStatus(t.Status) {
			st = "active"
		} else if t.Status == "failed" {
			st = "failed"
		} else if t.Status == "cancelled" {
			st = "cancelled"
		}

		turns = append(turns, turnRecord{
			task:     t,
			agentID:  t.AgentID,
			isRework: isRework,
			round:    round,
			status:   st,
			duration: taskDurationMs(t, now),
		})
	}

	var activeTask *TaskRow
	var activeTurn *turnRecord
	for i := len(turns) - 1; i >= 0; i-- {
		if turns[i].status == "active" {
			activeTurn = &turns[i]
			t := turns[i].task
			activeTask = &t
			break
		}
	}
	if activeTask == nil {
		for i := len(tasks) - 1; i >= 0; i-- {
			if isActiveStatus(tasks[i].Status) {
				t := tasks[i]
				activeTask = &t
				break
			}
		}
	}

	var latestTurn *turnRecord
	if len(turns) > 0 {
		latestTurn = &turns[len(turns)-1]
	}

	if lastReturnToIndex >= 0 && latestTurn != nil && latestTurn.isRework {
		for i := range turns {
			if &turns[i] == latestTurn {
				continue
			}
			idx := roleIndex[turns[i].agentID]
			if idx > lastReturnToIndex && turns[i].status == "done" && turns[i].agentID != lastReturnFromAgent {
				turns[i].status = "needs_retest"
			}
		}
	}

	maxExecutedIdx := -1
	for aid := range firstRunByAgent {
		if idx, ok := roleIndex[aid]; ok && idx > maxExecutedIdx {
			maxExecutedIdx = idx
		}
	}

	roles := make([]RoleStatus, 0, len(orderedCandidates))
	var workerDurationMs int64
	for idx, aid := range orderedCandidates {
		var lastForRole *turnRecord
		var roleDur int64
		for i := range turns {
			if turns[i].agentID != aid {
				continue
			}
			lastForRole = &turns[i]
			roleDur += turns[i].duration
		}
		workerDurationMs += roleDur

		status := "upcoming"
		if lastForRole != nil {
			switch lastForRole.status {
			case "active":
				status = "active"
			case "failed":
				status = "failed"
			case "returned":
				status = "returned"
			case "needs_retest":
				status = "needs_retest"
			default:
				status = "done"
			}
		} else if !isCustomOrder && maxExecutedIdx > idx {
			status = "skipped"
		}

		agentName := agents[aid].Name
		if agentName == "" {
			agentName = "Agent"
		}
		roles = append(roles, RoleStatus{
			AgentID:    aid,
			RoleLabel:  compactRoleLabel(rosterMeta[aid].role, agentName),
			Status:     status,
			DurationMs: roleDur,
		})
	}

	hasWaitingDir := false
	for _, t := range tasks {
		if t.Status == "waiting_local_directory" {
			hasWaitingDir = true
			break
		}
	}
	latestFailed := latestTurn != nil && latestTurn.status == "failed"

	attention := "none"
	switch {
	case totalReturns >= 2:
		attention = "rework_limit"
	case latestFailed:
		attention = "failed"
	case hasWaitingDir:
		attention = "waiting_directory"
	case totalReturns > 0 && activeTurn != nil && activeTurn.isRework:
		attention = "rework"
	}

	overallStatus := "completed"
	if activeTask != nil {
		overallStatus = activeTask.Status
	} else if latestFailed {
		overallStatus = "failed"
	}

	// Keep settled cards quiet unless the squad is actively running, needs
	// attention, or awaiting review in in_review.
	if overallStatus == "completed" && attention == "none" && issueStatus != "in_review" {
		return Summary{}, false
	}

	focusTask := activeTask
	if focusTask == nil && latestTurn != nil {
		t := latestTurn.task
		focusTask = &t
	}

	var activeAgentID, activeAgentName, activeRoleLabel, currentAction string
	var stageIdx int
	var stageKind string
	var startedAt, lastActivity *time.Time
	if focusTask != nil {
		activeAgentID = focusTask.AgentID
		activeAgentName = agents[focusTask.AgentID].Name
		if focusTask.AgentID == squad.LeaderID {
			activeRoleLabel = activeAgentName
		} else {
			activeRoleLabel = compactRoleLabel(rosterMeta[focusTask.AgentID].role, activeAgentName)
		}
		meta := runningMeta[focusTask.TaskID]
		stageIdx, stageKind = deriveSingleStage(focusTask.Status, meta)
		currentAction = extractAction(meta)
		st := focusTask.CreatedAt
		if focusTask.StartedAt != nil {
			st = *focusTask.StartedAt
		} else if focusTask.DispatchedAt != nil {
			st = *focusTask.DispatchedAt
		}
		startedAt = &st
		lastActivity = &st
		if meta.LastMessageAt != nil {
			lastActivity = meta.LastMessageAt
		} else if focusTask.CompletedAt != nil {
			lastActivity = focusTask.CompletedAt
		}
	}

	activeRound := 0
	if activeTurn != nil {
		activeRound = activeTurn.round
	}

	return Summary{
		IssueID:          issueID,
		Mode:             "squad",
		Status:           overallStatus,
		Attention:        attention,
		StartedAt:        formatRFC3339Ptr(startedAt),
		LastActivityAt:   formatRFC3339Ptr(lastActivity),
		TotalDurationMs:  leaderDurationMs + workerDurationMs,
		ActiveAgentID:    activeAgentID,
		ActiveAgentName:  activeAgentName,
		ActiveRoleLabel:  activeRoleLabel,
		StageIndex:       stageIdx,
		StageTotal:       4,
		StageKind:        stageKind,
		CurrentAction:    currentAction,
		SquadID:          squad.ID,
		SquadName:        squad.Name,
		SquadTemplateKey: squad.TemplateKey,
		IsCustomOrder:    isCustomOrder,
		ReworkCount:      totalReturns,
		ActiveRound:      activeRound,
		Roles:            roles,
	}, true
}
