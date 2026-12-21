package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/admission"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
	"github.com/multica-ai/multica/server/pkg/protocol"
	"github.com/multica-ai/multica/server/pkg/redact"
)

const (
	ForkActivePolicyCancelAndFork = "cancel_and_fork"
	ForkActivePolicyQueueBehind   = "queue_behind"

	BranchAdoptionCandidate = "candidate"
	BranchAdoptionAdopted   = "adopted"
	BranchAdoptionArchived  = "archived"

	ForkSessionModeNativeFork     = "native_fork"
	ForkSessionModeContextRebuild = "context_rebuild"

	maxSteeringPromptBytes    = 16 * 1024
	maxForkContextSummaryByte = 12 * 1024
	maxForkContextMessages    = 120
)

var (
	ErrForkInvalidPolicy      = errors.New("active_run_policy must be cancel_and_fork or queue_behind")
	ErrForkTargetAgentBad     = errors.New("target agent not available in this workspace")
	ErrForkIssueNotFound      = errors.New("issue not found")
	ErrForkSourceNotFound     = errors.New("source task does not belong to this issue")
	ErrForkCheckpointNotFound = errors.New("checkpoint does not belong to this source task")
	ErrForkSteeringTooLong    = errors.New("steering_prompt exceeds maximum length")
	ErrAdoptTaskNotFound      = errors.New("task does not belong to this issue")
	ErrAdoptTaskNotEligible   = errors.New("cannot adopt a task that has not started or has no branch lineage")
)

// ForkTaskParams describes a human-initiated intermediate-node fork retry.
type ForkTaskParams struct {
	IssueID         pgtype.UUID
	SourceTaskID    pgtype.UUID
	CheckpointID    pgtype.UUID // Optional; reserved for Phase 2 step checkpoints.
	TargetAgentID   pgtype.UUID // Optional; defaults to source task's agent.
	SteeringPrompt  string
	ActiveRunPolicy string
	ActorUserID     pgtype.UUID
	CanInvoke       func(agent db.Agent) bool
}

// ForkTaskResult returns the newly enqueued fork task, the updated source task,
// and any active task ID cancelled under cancel_and_fork.
type ForkTaskResult struct {
	Task            *db.AgentTaskQueue
	SourceTask      *db.AgentTaskQueue
	CancelledTaskID pgtype.UUID
}

// AdoptBranchResult returns the newly adopted task and all sibling tasks
// archived in the same atomic transaction.
type AdoptBranchResult struct {
	AdoptedTask   *db.AgentTaskQueue
	ArchivedTasks []db.AgentTaskQueue
}

// ForkTask creates a new execution branch from sourceTask on issueID, preserving
// the source task read-only while honoring per-(issue, agent) serialization and
// fail-closed target agent invocation checks.
func (s *TaskService) ForkTask(ctx context.Context, params ForkTaskParams) (*ForkTaskResult, error) {
	if err := admission.Check(ctx, s.Queries, params.IssueID); err != nil {
		return nil, err
	}
	policy := strings.TrimSpace(params.ActiveRunPolicy)
	if policy == "" {
		policy = ForkActivePolicyCancelAndFork
	}
	if policy != ForkActivePolicyCancelAndFork && policy != ForkActivePolicyQueueBehind {
		return nil, ErrForkInvalidPolicy
	}

	steering := strings.TrimSpace(util.SanitizeTextForPostgres(params.SteeringPrompt))
	if len(steering) > maxSteeringPromptBytes {
		return nil, ErrForkSteeringTooLong
	}

	issue, err := s.Queries.GetIssue(ctx, params.IssueID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrForkIssueNotFound
		}
		return nil, fmt.Errorf("load issue: %w", err)
	}
	sourceTask, err := s.Queries.GetAgentTask(ctx, params.SourceTaskID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrForkSourceNotFound
		}
		return nil, fmt.Errorf("load source task: %w", err)
	}
	if !sourceTask.IssueID.Valid || sourceTask.IssueID != issue.ID {
		return nil, ErrForkSourceNotFound
	}

	targetAgentID := sourceTask.AgentID
	switchingAgent := false
	if params.TargetAgentID.Valid && params.TargetAgentID != sourceTask.AgentID {
		targetAgentID = params.TargetAgentID
		switchingAgent = true
	}

	targetAgent, err := s.Queries.GetAgent(ctx, targetAgentID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrForkTargetAgentBad
		}
		return nil, fmt.Errorf("load target agent: %w", err)
	}
	if targetAgent.WorkspaceID != issue.WorkspaceID || targetAgent.ArchivedAt.Valid || !targetAgent.RuntimeID.Valid {
		return nil, ErrForkTargetAgentBad
	}

	// Fail closed BEFORE cancelling or mutating anything (MUL-4525).
	if params.CanInvoke != nil && !params.CanInvoke(targetAgent) {
		return nil, ErrRerunInvokeNotAllowed
	}

	baseCommit, baseBranch := s.resolveSourceGitBaseline(ctx, sourceTask)
	if params.CheckpointID.Valid {
		cp, err := s.Queries.GetTaskCheckpoint(ctx, params.CheckpointID)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, ErrForkCheckpointNotFound
			}
			return nil, fmt.Errorf("load checkpoint: %w", err)
		}
		if cp.TaskID != sourceTask.ID || cp.WorkspaceID != issue.WorkspaceID {
			return nil, ErrForkCheckpointNotFound
		}
		if cp.Status == protocol.CheckpointStatusAvailable && isValidGitHexOID(strings.TrimSpace(cp.GitSnapshotSha)) {
			baseCommit = strings.TrimSpace(cp.GitSnapshotSha)
			// Clear the post-drift task branch so missing local checkpoint refs
			// fail closed with fork_baseline_missing instead of silently checking
			// out the drifted terminal branch.
			baseBranch = ""
		} else {
			// Context-only, expired, or snapshot-less checkpoint: do not silently
			// check out the post-drift terminal task branch/commit.
			baseCommit = ""
			baseBranch = ""
		}
	}
	forkRootID := sourceTask.ID
	if sourceTask.ForkRootTaskID.Valid {
		forkRootID = sourceTask.ForkRootTaskID
	}

	// Inherit trigger comment context when keeping the same workflow provenance.
	var (
		triggerCommentID    = sourceTask.TriggerCommentID
		coalescedCommentIDs = append([]pgtype.UUID{}, sourceTask.CoalescedCommentIds...)
	)
	if !triggerCommentID.Valid && len(coalescedCommentIDs) > 0 {
		if promoted, rem, perr := s.promoteNewestSurvivingComment(ctx, coalescedCommentIDs); perr == nil {
			triggerCommentID, coalescedCommentIDs = promoted, rem
		}
	}

	var (
		createdTask     db.AgentTaskQueue
		updatedSource   db.AgentTaskQueue
		cancelEffects   []*TaskCancellationEffects
		cancelledPend   []db.AgentTaskQueue
		cancelledActive pgtype.UUID
	)

	runForkTx := func(q *db.Queries) error {
		if _, err := q.LockIssueRowForFork(ctx, issue.ID); err != nil {
			return fmt.Errorf("lock issue for fork: %w", err)
		}

		// Clear pending (not-yet-started) tasks for (issue, targetAgent) so
		// idx_one_pending_task_per_issue_agent_v2 never collides with the fork.
		pending, cerr := q.CancelPendingTasksByIssueAndAgent(ctx, db.CancelPendingTasksByIssueAndAgentParams{
			IssueID: issue.ID,
			AgentID: targetAgent.ID,
		})
		if cerr != nil {
			return fmt.Errorf("cancel pending tasks for target agent: %w", cerr)
		}
		cancelledPend = append(cancelledPend, pending...)

		// Same-agent active runs follow D2 serialization policy. Cross-agent forks
		// deliberately leave the original agent's active run untouched for parallel A/B.
		if !switchingAgent && policy == ForkActivePolicyCancelAndFork {
			actives, aerr := q.ListActiveTasksByIssueAndAgent(ctx, db.ListActiveTasksByIssueAndAgentParams{
				IssueID: issue.ID,
				AgentID: targetAgent.ID,
			})
			if aerr != nil {
				return fmt.Errorf("list active tasks for fork: %w", aerr)
			}
			for _, active := range actives {
				eff, err := s.CancelTaskInTx(ctx, q, active.ID, CancelTaskOptions{UserInitiated: true})
				if err != nil {
					return fmt.Errorf("cancel active task before fork: %w", err)
				}
				if eff.Changed {
					cancelEffects = append(cancelEffects, eff)
					if !cancelledActive.Valid {
						cancelledActive = active.ID
					}
				}
			}
		}

		var err error
		updatedSource, err = q.MarkSourceTaskForkCandidate(ctx, db.MarkSourceTaskForkCandidateParams{
			ID:             sourceTask.ID,
			ForkRootTaskID: forkRootID,
		})
		if err != nil {
			return fmt.Errorf("mark source task candidate: %w", err)
		}

		existingForks, err := q.CountForkTasksByIssue(ctx, issue.ID)
		if err != nil {
			return fmt.Errorf("count fork tasks: %w", err)
		}
		forkLabel := fmt.Sprintf("Fork #%d", existingForks+1)

		summary := forkLabel
		if steering != "" {
			summary = truncateRunes(steering, 140)
		}
		originatorSource := pgtype.Text{String: "direct_human", Valid: params.ActorUserID.Valid}

		createdTask, err = q.CreateForkAgentTask(ctx, db.CreateForkAgentTaskParams{
			AgentID:                targetAgent.ID,
			RuntimeID:              targetAgent.RuntimeID,
			IssueID:                issue.ID,
			Priority:               sourceTask.Priority,
			TriggerCommentID:       triggerCommentID,
			CoalescedCommentIds:    coalescedCommentIDs,
			TriggerSummary:         pgtype.Text{String: summary, Valid: true},
			IsLeaderTask:           pgtype.Bool{Bool: !switchingAgent && sourceTask.IsLeaderTask, Valid: true},
			HandoffNote:            sourceTask.HandoffNote,
			SquadID:                squadIDForFork(switchingAgent, sourceTask.SquadID),
			OriginatorUserID:       params.ActorUserID,
			AccountableUserID:      params.ActorUserID,
			OriginatorSource:       originatorSource,
			ForkedFromTaskID:       sourceTask.ID,
			ForkedFromCheckpointID: params.CheckpointID,
			ForkRootTaskID:         forkRootID,
			ForkBranchLabel:        forkLabel,
			SteeringPrompt:         steering,
			ForkBaseCommit:         baseCommit,
			ForkBaseBranch:         baseBranch,
			ID:                     dbid.NewV7(),
		})
		if err != nil {
			return fmt.Errorf("create fork task: %w", err)
		}
		return nil
	}

	if s.TxStarter != nil {
		tx, err := s.TxStarter.Begin(ctx)
		if err != nil {
			return nil, fmt.Errorf("begin fork tx: %w", err)
		}
		defer tx.Rollback(ctx)
		if err := runForkTx(s.Queries.WithTx(tx)); err != nil {
			return nil, err
		}
		if err := tx.Commit(ctx); err != nil {
			return nil, fmt.Errorf("commit fork tx: %w", err)
		}
	} else {
		if err := runForkTx(s.Queries); err != nil {
			return nil, err
		}
	}

	// Post-commit side effects: cancellations, status reconciliation, and queue wakeup.
	for _, eff := range cancelEffects {
		s.ApplyCancellationEffects(ctx, eff)
	}
	for _, t := range cancelledPend {
		s.captureTaskCancelled(ctx, t)
		s.ReconcileAgentStatus(ctx, t.AgentID)
		s.broadcastTaskEvent(ctx, protocol.EventTaskCancelled, t)
	}
	s.broadcastTaskEvent(ctx, protocol.EventTaskQueued, createdTask)
	s.notifyTaskAvailable(createdTask)

	slog.Info("fork task enqueued",
		"task_id", util.UUIDToString(createdTask.ID),
		"source_task_id", util.UUIDToString(sourceTask.ID),
		"fork_root_task_id", util.UUIDToString(forkRootID),
		"issue_id", util.UUIDToString(issue.ID),
		"target_agent_id", util.UUIDToString(targetAgent.ID),
		"switching_agent", switchingAgent,
		"fork_branch_label", createdTask.ForkBranchLabel,
		"fork_base_commit", baseCommit,
		"fork_base_branch", baseBranch,
	)

	return &ForkTaskResult{
		Task:            &createdTask,
		SourceTask:      &updatedSource,
		CancelledTaskID: cancelledActive,
	}, nil
}

// AdoptTaskBranch performs a control-plane atomic adoption of taskID on issueID:
// marks taskID as 'adopted', archives all sibling candidate/adopted/fork-tree tasks
// on the same issue, and broadcasts realtime updates without mutating local git checkouts.
func (s *TaskService) AdoptTaskBranch(ctx context.Context, issueID, taskID, actorUserID pgtype.UUID) (*AdoptBranchResult, error) {
	issue, err := s.Queries.GetIssue(ctx, issueID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrForkIssueNotFound
		}
		return nil, fmt.Errorf("load issue: %w", err)
	}

	var (
		adopted  db.AgentTaskQueue
		archived []db.AgentTaskQueue
	)

	runAdoptTx := func(q *db.Queries) error {
		if _, err := q.LockIssueRowForFork(ctx, issue.ID); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrForkIssueNotFound
			}
			return fmt.Errorf("lock issue for adopt: %w", err)
		}
		target, err := q.GetAgentTask(ctx, taskID)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrAdoptTaskNotFound
			}
			return fmt.Errorf("load target task: %w", err)
		}
		if !target.IssueID.Valid || target.IssueID != issue.ID {
			return ErrAdoptTaskNotFound
		}
		if target.Status == "queued" || target.Status == "dispatched" || target.Status == "waiting_local_directory" {
			return ErrAdoptTaskNotEligible
		}

		adopted, err = q.AdoptIssueTaskBranch(ctx, db.AdoptIssueTaskBranchParams{
			ID:              target.ID,
			AdoptedByUserID: actorUserID,
			IssueID:         issue.ID,
		})
		if err != nil {
			return fmt.Errorf("adopt issue task branch: %w", err)
		}
		archived, err = q.ArchiveSiblingBranchTasks(ctx, db.ArchiveSiblingBranchTasksParams{
			IssueID: issue.ID,
			ID:      target.ID,
		})
		if err != nil {
			return fmt.Errorf("archive sibling branch tasks: %w", err)
		}
		return nil
	}

	if s.TxStarter != nil {
		tx, err := s.TxStarter.Begin(ctx)
		if err != nil {
			return nil, fmt.Errorf("begin adopt tx: %w", err)
		}
		defer tx.Rollback(ctx)
		if err := runAdoptTx(s.Queries.WithTx(tx)); err != nil {
			return nil, err
		}
		if err := tx.Commit(ctx); err != nil {
			return nil, fmt.Errorf("commit adopt tx: %w", err)
		}
	} else {
		if err := runAdoptTx(s.Queries); err != nil {
			return nil, err
		}
	}

	s.broadcastTaskEvent(ctx, protocol.EventTaskBranchAdopted, adopted)
	for _, t := range archived {
		s.broadcastTaskEvent(ctx, protocol.EventTaskBranchAdopted, t)
	}

	slog.Info("fork branch adopted",
		"issue_id", util.UUIDToString(issue.ID),
		"adopted_task_id", util.UUIDToString(adopted.ID),
		"archived_count", len(archived),
	)

	return &AdoptBranchResult{
		AdoptedTask:   &adopted,
		ArchivedTasks: archived,
	}, nil
}

// BuildForkContextSummary synthesizes a bounded, redacted summary of sourceTaskID's
// recorded task_message timeline (up to maxSeq when valid, or the full task in Phase 1).
func (s *TaskService) BuildForkContextSummary(ctx context.Context, sourceTaskID pgtype.UUID, maxSeq pgtype.Int4) string {
	rows, err := s.Queries.ListTaskMessagesForForkContext(ctx, db.ListTaskMessagesForForkContextParams{
		TaskID: sourceTaskID,
		MaxSeq: maxSeq,
		Limit:  maxForkContextMessages,
	})
	if err != nil || len(rows) == 0 {
		return ""
	}

	var b strings.Builder
	for _, row := range rows {
		var line string
		// Always redact raw message payloads BEFORE truncating snippets so secret
		// tokens near the truncation boundary are never sliced mid-pattern.
		switch row.Type {
		case "tool_use":
			toolName := strings.TrimSpace(redact.Text(row.Tool.String))
			if toolName == "" {
				toolName = "tool"
			}
			line = fmt.Sprintf("- [seq #%d] Tool `%s`: %s", row.Seq, toolName, compactSnippet(redact.Text(row.Content.String), 180))
		case "tool_result":
			out := compactSnippet(redact.Text(row.Output.String), 180)
			if out == "" {
				continue
			}
			line = fmt.Sprintf("  - Result: %s", out)
		case "text", "assistant", "output":
			txt := compactSnippet(redact.Text(row.Content.String), 260)
			if txt == "" {
				continue
			}
			line = fmt.Sprintf("- [seq #%d] %s", row.Seq, txt)
		case "error":
			txt := compactSnippet(redact.Text(row.Content.String), 220)
			if txt == "" {
				continue
			}
			line = fmt.Sprintf("- [seq #%d] Error: %s", row.Seq, txt)
		default:
			continue
		}
		redacted := redact.Text(line)
		if b.Len()+len(redacted)+1 > maxForkContextSummaryByte {
			b.WriteString("\n... (later execution transcript truncated for prompt budget)")
			break
		}
		if b.Len() > 0 {
			b.WriteByte('\n')
		}
		b.WriteString(redacted)
	}
	return b.String()
}

func (s *TaskService) resolveSourceGitBaseline(ctx context.Context, source db.AgentTaskQueue) (commitSHA, branchName string) {
	if source.BranchName.Valid {
		branchName = strings.TrimSpace(source.BranchName.String)
	}
	if len(source.Result) > 0 {
		var payload struct {
			LocalWorktreeCandidate *struct {
				Commit string `json:"commit"`
			} `json:"local_worktree_candidate"`
		}
		if err := json.Unmarshal(source.Result, &payload); err == nil && payload.LocalWorktreeCandidate != nil {
			if candidate := strings.TrimSpace(payload.LocalWorktreeCandidate.Commit); isValidGitHexOID(candidate) {
				commitSHA = candidate
			}
		}
	}
	if branchName == "" {
		if review, err := s.Queries.GetTaskCodeReviewByTaskID(ctx, source.ID); err == nil && strings.TrimSpace(review.GitBranch) != "" {
			branchName = strings.TrimSpace(review.GitBranch)
		}
	}
	return commitSHA, branchName
}

func isValidGitHexOID(s string) bool {
	if len(s) != 40 && len(s) != 64 {
		return false
	}
	nonZero := false
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
		if c != '0' {
			nonZero = true
		}
	}
	return nonZero
}

func squadIDForFork(switchingAgent bool, sourceSquadID pgtype.UUID) pgtype.UUID {
	if switchingAgent {
		return pgtype.UUID{}
	}
	return sourceSquadID
}

func truncateRunes(s string, maxRunes int) string {
	r := []rune(s)
	if len(r) <= maxRunes {
		return s
	}
	return string(r[:maxRunes-1]) + "…"
}

func compactSnippet(s string, maxRunes int) string {
	clean := strings.Join(strings.Fields(strings.TrimSpace(s)), " ")
	if clean == "" {
		return ""
	}
	return truncateRunes(clean, maxRunes)
}
