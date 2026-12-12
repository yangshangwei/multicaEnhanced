package service

import (
	"context"
	"errors"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/issuestatus"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// FeatureDeliveryGated selects a dedicated software project independently of
// the opt-in reviewer wakeup. Empty, wildcard and noncanonical values do not match.
func FeatureDeliveryGated(project pgtype.UUID) bool {
	return project.Valid && project.Bytes != [16]byte{} && os.Getenv("MULTICA_FEATURE_DELIVERY_GATE_PROJECT") == util.UUIDToString(project)
}

// FeatureDeliveryGateSettings describes how the gate environment will be read.
type FeatureDeliveryGateSettings struct {
	Project  string
	Enabled  bool
	Problems []string
}

// FeatureDeliveryGateConfig is for startup logging only. Enabled uses the
// same exact match as FeatureDeliveryGated, so a value it rejects is reported
// instead of silently leaving every project ungated.
func FeatureDeliveryGateConfig() FeatureDeliveryGateSettings {
	s := FeatureDeliveryGateSettings{Project: os.Getenv("MULTICA_FEATURE_DELIVERY_GATE_PROJECT")}
	if s.Project == "" {
		return s
	}
	if parsed, err := util.ParseUUID(s.Project); err == nil && FeatureDeliveryGated(parsed) {
		s.Enabled = true
	} else {
		return FeatureDeliveryGateSettings{Project: s.Project, Problems: []string{"gate_project_noncanonical"}}
	}
	// checkDeliverySnapshot refuses every submission as checks_unverified
	// without these.
	if strings.TrimSpace(os.Getenv("MULTICA_FEATURE_DELIVERY_GITHUB_REPOSITORY")) == "" {
		s.Problems = append(s.Problems, "github_repository_missing")
	}
	for _, name := range strings.Split(os.Getenv("MULTICA_FEATURE_DELIVERY_REQUIRED_CHECKS"), ",") {
		if strings.TrimSpace(name) == "" {
			s.Problems = append(s.Problems, "required_checks_missing")
			break
		}
	}
	return s
}

// FeatureDeliveryRefreshRequired is a request to leave the status transaction
// before making any network call. Callers that cannot refresh still receive a
// normal, content-free refusal through errors.As.
type FeatureDeliveryRefreshRequired struct {
	PRID       pgtype.UUID
	Head       string
	ObservedAt time.Time
	Target     protocol.DeliveryVerificationTarget
	IssueID    pgtype.UUID
	ProjectID  pgtype.UUID
	Revision   int64
}

func (*FeatureDeliveryRefreshRequired) Error() string { return "feature_delivery_checks_stale" }
func (e *FeatureDeliveryRefreshRequired) Unwrap() error {
	return DeliveryCompletionError{409, e.Error()}
}

// FeatureDeliveryChecksRateLimited is a refusal the caller may retry after
// RetryAfter, because GitHub throttled the check refresh. It unwraps to a 429
// DeliveryCompletionError so every delivery error writer reports it.
type FeatureDeliveryChecksRateLimited struct{ RetryAfter time.Duration }

func (FeatureDeliveryChecksRateLimited) Error() string { return "feature_delivery_checks_rate_limited" }
func (e FeatureDeliveryChecksRateLimited) Unwrap() error {
	return DeliveryCompletionError{429, e.Error()}
}

type featureDeliveryRefreshKey struct{}

// WithFeatureDeliveryRefresh pins the original evidence identity for one retry.
// This value never conveys permission or replaces any admission check.
func WithFeatureDeliveryRefresh(ctx context.Context, pending *FeatureDeliveryRefreshRequired) context.Context {
	return context.WithValue(ctx, featureDeliveryRefreshKey{}, *pending)
}

// CheckFeatureDeliveryRefreshIssue runs before no-op and ungated shortcuts so
// a concurrent status or project change cannot turn a retry into another write.
func CheckFeatureDeliveryRefreshIssue(ctx context.Context, issue db.Issue) error {
	if prior, ok := ctx.Value(featureDeliveryRefreshKey{}).(FeatureDeliveryRefreshRequired); ok && (prior.IssueID != issue.ID || prior.ProjectID != issue.ProjectID || prior.Revision != issue.Revision) {
		return deliveryHold("issue_changed")
	}
	return nil
}

// The caller holds the issue row in the actual status transaction. A supplied
// grant has already passed the existing exact-consumer and artifact checks.
// Historical receipt recovery must return before this point.
func checkFeatureDeliveryAdmission(ctx context.Context, tx pgx.Tx, in DeliveryMutationIntent, from, to string, grant *db.DeliveryCompletionAuthorization) error {
	issue := in.Before
	if err := CheckFeatureDeliveryRefreshIssue(ctx, issue); err != nil {
		return err
	}
	if in.Collaboration != nil || !FeatureDeliveryGated(issue.ProjectID) || from == to || (to != issuestatus.InReview && to != issuestatus.Done) {
		return nil
	}
	q := db.New(tx)
	if grant == nil {
		kind, _, err := in.Credential.Actor()
		if to == issuestatus.Done && (kind != "human" || in.Webhook != nil) {
			return DeliveryCompletionError{403, "feature_delivery_human_acceptance_required"}
		}
		if err != nil || in.Webhook != nil {
			return DeliveryCompletionError{403, "feature_delivery_review_actor_required"}
		}
		if err = CheckArtifactCredentialInTx(ctx, tx, in.Credential); err != nil {
			return err
		}
		if kind == "agent" {
			if err = checkFeatureReviewLeader(ctx, q, issue, *in.Credential.TaskToken); err != nil {
				return err
			}
		} else if _, err = LockArtifactUsers(ctx, q, issue.WorkspaceID, in.Credential.Principal.UserID); err != nil {
			return err
		}
	}
	if to == issuestatus.Done && from != issuestatus.InReview {
		return DeliveryCompletionError{409, "feature_delivery_review_required"}
	}
	if !completionContentUnchanged(issue, in.Candidate) || in.AuxiliaryChanges {
		return DeliveryCompletionError{409, "feature_delivery_content_changed"}
	}
	target, evidenceErr := CheckFeatureDeliveryEvidence(ctx, q, issue)
	var pending *FeatureDeliveryRefreshRequired
	if evidenceErr != nil && !errors.As(evidenceErr, &pending) {
		return evidenceErr
	}
	// An expired snapshot is actionable only after the normal grant checks.
	// In the no-grant path PrepareDeliveryMutationInTx usually tests the policy
	// after admission. Recheck it here before asking the handler to fetch data.
	if pending != nil && grant == nil && to == issuestatus.Done {
		_, policy, err := LockDeliveryProjectPolicy(ctx, tx, issue.WorkspaceID, issue.ProjectID)
		if err != nil {
			return err
		}
		if policy.Mode == "enforce" {
			return DeliveryCompletionError{428, "delivery_completion_authorization_required"}
		}
	}
	if grant != nil {
		if !grant.CreatedAt.Valid || target.Candidate.Commit != grant.SourceRevision {
			return DeliveryCompletionError{409, "feature_delivery_authorization_stale"}
		}
		changed, err := FeatureDeliveryEvidenceAfter(ctx, q, issue, grant.CreatedAt.Time)
		if err != nil {
			return err
		}
		if changed {
			return DeliveryCompletionError{409, "feature_delivery_authorization_stale"}
		}
	}
	return evidenceErr
}

// A contributor may edit issue fields, but only the current owning leader
// may request review for this issue using a task credential.
func checkFeatureReviewLeader(ctx context.Context, q *db.Queries, issue db.Issue, token db.TaskToken) error {
	denied := DeliveryCompletionError{403, "feature_delivery_leader_required"}
	if token.WorkspaceID != issue.WorkspaceID || issue.AssigneeType.String != "squad" || !issue.AssigneeID.Valid {
		return denied
	}
	task, err := q.LockAgentTaskForStart(ctx, token.TaskID)
	if err != nil {
		return err
	}
	if !task.IsLeaderTask || task.Status != "running" || task.AgentID != token.AgentID || task.IssueID != issue.ID || task.SquadID != issue.AssigneeID {
		return denied
	}
	squad, err := q.LockLifecycleSquad(ctx, db.LockLifecycleSquadParams{ID: issue.AssigneeID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		return err
	}
	if squad.ArchivedAt.Valid || squad.LeaderID != task.AgentID || squad.TemplateKey != "feature-delivery" {
		return denied
	}
	leader, err := q.LockLifecycleAgent(ctx, db.LockLifecycleAgentParams{ID: task.AgentID, WorkspaceID: issue.WorkspaceID})
	if err != nil {
		return err
	}
	if leader.ArchivedAt.Valid || leader.TemplateKey != "feature-delivery-lead" || !leader.RuntimeID.Valid || leader.RuntimeID != task.RuntimeID {
		return denied
	}
	return nil
}
