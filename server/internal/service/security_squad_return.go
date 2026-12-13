package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/featureflags"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/featureflag"
)

// ErrReviewReturnRefused reports that a queued platform review return lost its
// authority before launch. Current squad, flag, membership and assignment facts
// decide it, not timing, so retrying the same claim cannot succeed; claim paths
// settle the task instead of requeueing it. It wraps auth.ErrTaskCapability so
// existing capability checks keep matching.
var ErrReviewReturnRefused = fmt.Errorf("platform review return refused: %w", auth.ErrTaskCapability)

// The successful terminal update holds the worker row lock. Persist the
// pilot's recovery signal before commit so even a lost acknowledgement leaves
// the existing sweeper something to deliver. A later callback must never
// manufacture an obligation for a completion that predates the pilot.
func (s *TaskService) stageFeatureReviewReturn(ctx context.Context, q *db.Queries, task db.AgentTaskQueue) (*delegatedFailureRecoveryTarget, error) {
	if !task.DelegatedFromTaskID.Valid || !task.TriggerCommentID.Valid || !task.IssueID.Valid {
		return nil, nil
	}
	project := featureflags.FeatureDeliveryReviewProjectID(ctx, s.FeatureFlags)
	binding := readFeatureBinding(task)
	if project == "" && binding == nil {
		return nil, nil
	}
	issue, err := q.GetIssue(ctx, task.IssueID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil || !issue.ProjectID.Valid {
		return nil, err
	}
	if util.UUIDToString(issue.ProjectID) != project && !(binding != nil && FeatureDeliveryGated(issue.ProjectID)) {
		return nil, nil
	}
	target, err := s.loadDelegatedFailureRecoveryTarget(ctx, q, task)
	if err != nil || target == nil || !target.isFeatureReview() {
		return nil, err
	}
	if err := s.createDelegatedRecoverySignal(ctx, q, target); err != nil {
		return nil, err
	}
	return target, nil
}

func (target *delegatedFailureRecoveryTarget) isFeatureReview() bool {
	return target.securityReturn && target.agent.TemplateKey == "feature-delivery-lead"
}

// Bound implementers and QA may post ordinary comments before worktree
// finalization. Their later system signal uses the same identity checks as a
// restricted reviewer, even when the gate was disabled after dispatch.
func scopedWorkerReturn(ctx context.Context, q *db.Queries, worker db.AgentTaskQueue) (bool, error) {
	if readFeatureBinding(worker) != nil {
		return true, nil
	}
	return RestrictedAgentResult(ctx, q, util.UUIDToString(worker.AgentID))
}

// squadReviewReturnPolicy names the coordinator template a squad's restricted
// reviewers return to. The squad and leader template keys are immutable, so the
// pair identifies the built-in workflow even after the saved prompts change.
// A flagged squad also needs SquadReviewReturnEnabled and accepts only
// reviewers seated by its built-in roster.
type squadReviewReturnPolicy struct {
	leader  string
	flagged bool
}

var squadReviewReturnPolicies = map[string]squadReviewReturnPolicy{
	"security-remediation": {leader: "security-remediation-lead"},
	"feature-delivery":     {leader: "feature-delivery-lead"},
	"review-gate":          {leader: "review-gate-lead", flagged: true},
	"docs":                 {leader: "docs-lead", flagged: true},
	"release":              {leader: "release-lead", flagged: true},
	"maintenance":          {leader: "maintenance-lead", flagged: true},
}

// SquadReviewReturnConfig splits the configured squad list into squads whose
// return it enables and entries that enable nothing, for the startup log. A
// repeated key enables nothing more, and a malformed percentage evaluates to
// off, so both are reported rather than passing silently.
func SquadReviewReturnConfig(ctx context.Context, flags *featureflag.Service) (enabled, unknown []string) {
	if flags.Decision(ctx, featureflags.SquadReviewReturnSquads, false).Reason == featureflag.ReasonError {
		unknown = append(unknown, "malformed percentage")
	}
	seen := map[string]bool{}
	for _, key := range featureflags.SquadReviewReturnSquadKeys(ctx, flags) {
		policy, ok := squadReviewReturnPolicies[key]
		switch {
		case ok && policy.flagged && !seen[key]:
			enabled = append(enabled, key)
		case seen[key]:
			unknown = append(unknown, key+" (duplicate)")
		default:
			unknown = append(unknown, key)
		}
		seen[key] = true
	}
	return enabled, unknown
}

// squadSeatsRole reports whether the built-in squad roster has a seat filled
// from the role template. Workspace-added members cannot widen the return.
func squadSeatsRole(squadKey, role string) bool {
	template, ok := SquadTemplateByKey(squadKey)
	if !ok {
		return false
	}
	for _, seat := range template.Members {
		if seat.TemplateKey == role {
			return true
		}
	}
	return false
}

// Restricted reviewer completion is a platform lifecycle return, never permission
// for an inert reviewer comment to dispatch. Immutable template keys establish
// the workflow; versions describe creation defaults, not current saved prompts.
func (s *TaskService) securityReviewerReturnAllowed(ctx context.Context, q *db.Queries, worker, source db.AgentTaskQueue, issue db.Issue, leader db.Agent) (bool, error) {
	if !source.IsLeaderTask || !source.SquadID.Valid || source.IssueID != worker.IssueID ||
		source.Status == "cancelled" ||
		!worker.TriggerCommentID.Valid || !worker.OriginatorUserID.Valid || worker.OriginatorUserID != source.OriginatorUserID ||
		!issue.AssigneeType.Valid || issue.AssigneeType.String != "squad" || issue.AssigneeID != source.SquadID ||
		leader.RuntimeID != source.RuntimeID {
		return false, nil
	}
	squad, err := q.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: source.SquadID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		return false, err
	}
	if squad.ArchivedAt.Valid || squad.LeaderID != source.AgentID {
		return false, nil
	}
	policy, ok := squadReviewReturnPolicies[squad.TemplateKey]
	if !ok || leader.TemplateKey != policy.leader {
		return false, nil
	}
	binding := readFeatureBinding(worker)
	switch squad.TemplateKey {
	case "security-remediation":
		if binding != nil {
			return false, nil
		}
	case "feature-delivery":
		if !issue.ProjectID.Valid {
			return false, nil
		}
		if binding != nil {
			if !FeatureDeliveryGated(issue.ProjectID) || !deliveryWorker(binding.Role) {
				return false, nil
			}
			scope, err := deliveryScope(ctx, q, issue)
			var hold DeliveryCompletionError
			if errors.As(err, &hold) {
				return false, nil
			}
			if err != nil || scope.Scope != binding.Scope || scope.ResourceID != binding.ResourceID {
				return false, err
			}
		} else if featureflags.FeatureDeliveryReviewProjectID(ctx, s.FeatureFlags) != util.UUIDToString(issue.ProjectID) {
			return false, nil
		}
	default:
		if binding != nil || !policy.flagged || !featureflags.SquadReviewReturnEnabled(ctx, s.FeatureFlags, squad.TemplateKey) {
			return false, nil
		}
	}
	member, err := q.IsSquadMember(ctx, db.IsSquadMemberParams{SquadID: squad.ID, MemberType: "agent", MemberID: worker.AgentID})
	if err != nil || !member {
		return false, err
	}
	delegation, err := q.GetComment(ctx, worker.TriggerCommentID)
	if err != nil {
		return false, err
	}
	if delegation.IssueID != issue.ID || delegation.WorkspaceID != issue.WorkspaceID || delegation.AuthorType != "agent" ||
		delegation.AuthorID != source.AgentID || delegation.SourceTaskID != source.ID || !delegation.DispatchEligible {
		return false, nil
	}
	reviewer, err := q.GetAgent(ctx, worker.AgentID)
	if err != nil {
		return false, err
	}
	if reviewer.WorkspaceID != issue.WorkspaceID || reviewer.ArchivedAt.Valid || !worker.RuntimeID.Valid || reviewer.RuntimeID != worker.RuntimeID {
		return false, nil
	}
	if binding != nil && binding.Role != reviewer.TemplateKey {
		return false, nil
	}
	if policy.flagged && !squadSeatsRole(squad.TemplateKey, reviewer.TemplateKey) {
		return false, nil
	}
	if binding == nil || binding.Role == "code-reviewer" {
		if (squad.TemplateKey == "feature-delivery" && reviewer.TemplateKey != "code-reviewer") ||
			auth.TaskCapabilityProfile(reviewer.TemplateKey, reviewer.TemplateVersion) != auth.TaskCapabilityReviewer {
			return false, nil
		}
	}
	for _, agent := range []db.Agent{leader, reviewer} {
		runtime, err := s.runtimeLookup(q).Get(ctx, agent.RuntimeID)
		if err != nil {
			return false, err
		}
		if runtime.WorkspaceID != issue.WorkspaceID {
			return false, nil
		}
		for _, principal := range []pgtype.UUID{worker.OriginatorUserID, runtime.OwnerID} {
			if !principal.Valid {
				return false, nil
			}
			if _, err := q.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{UserID: principal, WorkspaceID: issue.WorkspaceID}); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return false, nil
				}
				return false, err
			}
			user, err := q.GetUser(ctx, principal)
			if err != nil {
				return false, err
			}
			if user.DisabledAt.Valid || auth.IsTemporarilyDisabledUser(util.UUIDToString(principal), user.Email.String) {
				return false, nil
			}
		}
		targets, err := q.ListAgentInvocationTargets(ctx, agent.ID)
		if err != nil {
			return false, err
		}
		if !auth.AgentInvocationAllowed(agent, targets, util.UUIDToString(worker.OriginatorUserID), true, false) {
			return false, nil
		}
	}
	return true, nil
}

// Recheck the platform return at credential delivery and execution start. A
// queued return cannot retain authority after assignment, membership or runtime
// changes. Lock only genuine security-return sources; ordinary inert comments
// still follow their existing unconditional non-dispatch contract.
func (s *TaskService) validateSecurityReviewReturnTask(ctx context.Context, q *db.Queries, task db.AgentTaskQueue) error {
	if task.TriggerEvidenceKind.String == "delegated_result" && !task.TriggerCommentID.Valid {
		return ErrReviewReturnRefused
	}
	ids := append(append([]pgtype.UUID{}, task.CoalescedCommentIds...), task.TriggerCommentID)
	for _, id := range ids {
		if !id.Valid {
			continue
		}
		comment, err := q.GetComment(ctx, id)
		if errors.Is(err, pgx.ErrNoRows) && !(task.TriggerEvidenceKind.String == "delegated_result" && id == task.TriggerCommentID) {
			// Ordinary planned inputs can be deleted before claim. The builder
			// records surviving inputs; do not turn this narrow return guard into
			// a new completeness requirement for every ordinary task.
			continue
		}
		if err != nil {
			return err
		}
		if !IsDelegatedFailureRecoveryComment(comment) {
			continue
		}
		worker, err := q.GetAgentTask(ctx, comment.SourceTaskID)
		if err != nil {
			return err
		}
		restricted, err := scopedWorkerReturn(ctx, q, worker)
		if err != nil {
			return err
		}
		if !restricted {
			continue
		}
		for _, principalTask := range []pgtype.UUID{worker.ID, worker.DelegatedFromTaskID} {
			if !principalTask.Valid {
				return ErrReviewReturnRefused
			}
			if _, err := q.LockTaskCapabilityPrincipals(ctx, principalTask); err != nil {
				return err
			}
		}
		source, err := q.GetAgentTask(ctx, worker.DelegatedFromTaskID)
		if err != nil {
			return err
		}
		if _, err := q.LockLifecycleSquad(ctx, db.LockLifecycleSquadParams{ID: source.SquadID, WorkspaceID: comment.WorkspaceID}); err != nil {
			return err
		}
		for _, agent := range []pgtype.UUID{source.AgentID, worker.AgentID} {
			if _, err := q.LockTaskCapabilityInvocationTargets(ctx, agent); err != nil {
				return err
			}
		}
		target, err := s.loadDelegatedFailureRecoveryTarget(ctx, q, worker)
		if err != nil {
			return err
		}
		if target == nil || !target.securityReturn || !task.IsLeaderTask || task.AgentID != source.AgentID || task.SquadID != source.SquadID ||
			task.OriginatorUserID != worker.OriginatorUserID || task.IssueID != comment.IssueID || task.RuntimeID != target.agent.RuntimeID {
			return ErrReviewReturnRefused
		}
	}
	return nil
}

func reviewerReturnContent(ctx context.Context, q *db.Queries, target *delegatedFailureRecoveryTarget) (string, error) {
	worker, source := target.failed, target.source
	if binding := readFeatureBinding(worker); binding != nil {
		// The daemon receipt and explicit report are only available after the
		// terminal update. A progress-triggered leader may already have exited.
		status := "Required delivery evidence is missing. Ask for evidence or report the blocker."
		var facts deliveryFacts
		if worker.Status == "completed" && json.Unmarshal(worker.Result, &facts) == nil && facts.Attested {
			if binding.Role == "implementer" && facts.Candidate.Valid() && facts.ResourceID == binding.ResourceID {
				status = fmt.Sprintf("Check the current candidate before assigning verification. Reported commit: %s, tree: %s.", facts.Candidate.Commit, facts.Candidate.Tree)
			} else if binding.Target.Valid() && facts.Verified != nil && *facts.Verified == *binding.Target && facts.Report != nil {
				status = fmt.Sprintf("Read the recorded %s result for commit %s and recheck the current delivery evidence.", binding.Role, binding.Target.Candidate.Commit)
			}
		}
		return fmt.Sprintf("Delegated %s task `%s` %s. %s This is a request for reassessment, not approval or acceptance.", binding.Role, util.UUIDToString(worker.ID), worker.Status, status), nil
	}
	if worker.Status == "failed" {
		return fmt.Sprintf("Delegated reviewer task `%s` failed without an automatic retry pending. Required review evidence is missing: use the workflow's bounded redispatch or report the blocker for human handling. Never skip a required review or accept the issue from this failure. Source coordinator task: `%s`.", util.UUIDToString(worker.ID), util.UUIDToString(source.ID)), nil
	}
	hasResult, err := q.HasSecurityReviewerResult(ctx, db.HasSecurityReviewerResultParams{IssueID: worker.IssueID, AuthorID: worker.AgentID, SourceTaskID: worker.ID})
	if err != nil {
		return "", err
	}
	status := "Review evidence is available; read the reviewer's actual result and verify its scope and commit before deciding the next step."
	if !hasResult {
		status = "There is no review result (progress and failure notices are not results). Treat the evidence as missing; use the workflow's bounded retry or report the blocker."
		if target.isFeatureReview() {
			// This signal precedes any synthesized final-output comment.
			status = "There was no review result posted before completion. Check for a final output comment and verify its scope and commit. If evidence is missing, use the workflow's bounded retry or report the blocker."
		}
	}
	return fmt.Sprintf("Delegated reviewer task `%s` completed. %s This platform return is not approval or issue acceptance. Source coordinator task: `%s`.", util.UUIDToString(worker.ID), status, util.UUIDToString(source.ID)), nil
}

func (s *TaskService) returnSecurityReviewerCompletion(ctx context.Context, task db.AgentTaskQueue) error {
	if task.Status != "completed" || !task.DelegatedFromTaskID.Valid {
		return nil
	}
	agent, err := s.Queries.GetAgent(ctx, task.AgentID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if readFeatureBinding(task) == nil && auth.TaskCapabilityProfile(agent.TemplateKey, agent.TemplateVersion) != auth.TaskCapabilityReviewer {
		return nil
	}
	_, err = s.recoverDelegatedTaskFailure(ctx, task)
	return err
}

// A progress comment can already occupy the leader's pending slot when the
// PR head advances. Never merge the terminal signal across those heads. The
// committed outbox entry remains pending for the next sweep after the slot
// clears. All other identity conflicts retain their ordinary error behavior.
func (s *TaskService) deliveryReturnWaitingForHead(ctx context.Context, target *delegatedFailureRecoveryTarget) (bool, error) {
	head, err := s.Queries.GetIssueReviewHeadSha(ctx, target.issue.ID)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return false, err
	}
	active, err := s.Queries.ListActiveTasksByIssue(ctx, target.issue.ID)
	if err != nil {
		return false, err
	}
	for _, pending := range active {
		if (pending.Status != "queued" && pending.Status != "dispatched") ||
			!pending.IsLeaderTask || pending.AgentID != target.agent.ID || pending.SquadID != target.source.SquadID ||
			pending.RuntimeID != target.agent.RuntimeID || pending.OriginatorUserID != target.failed.OriginatorUserID {
			continue
		}
		var prior struct {
			Head string `json:"head_sha"`
		}
		if len(pending.Context) > 0 {
			if err := json.Unmarshal(pending.Context, &prior); err != nil {
				return false, err
			}
		}
		return prior.Head != head, nil
	}
	return false, nil
}

// A refused lifecycle return is permanently inert. A later human action must
// create a new authorized delegation, rather than reviving the old obligation.
func (s *TaskService) withdrawSecurityReviewReturn(ctx context.Context, comment db.Comment, worker db.AgentTaskQueue) error {
	restricted, err := scopedWorkerReturn(ctx, s.Queries, worker)
	if err != nil || !restricted {
		return err
	}
	return s.Queries.WithdrawSecurityReviewReturn(ctx, db.WithdrawSecurityReviewReturnParams{CommentID: comment.ID, SourceTaskID: worker.ID})
}
