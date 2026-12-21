package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/collaboration"
	"github.com/multica-ai/multica/server/internal/iteration"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type CollaborationLifecycleParams struct {
	CollaborationWorkflowRequest
	Action               string
	TargetStatus         string
	StatusOptionsVersion string
	SubmissionID         *pgtype.UUID               `json:",omitempty"`
	Note                 string                     `json:",omitempty"`
	Basis                string                     `json:",omitempty"`
	DraftID              *pgtype.UUID               `json:",omitempty"`
	AttachmentIDs        []pgtype.UUID              `json:",omitempty"`
	SourceCommentID      *pgtype.UUID               `json:",omitempty"`
	Completion           *DeliveryCompletionBinding `json:",omitempty"`
}

type CollaborationStatusParams struct {
	CollaborationWorkflowRequest
	TargetStatus         string
	StatusOptionsVersion string
}

type CollaborationStatusOption struct {
	Key      string `json:"key"`
	Name     string `json:"name"`
	Category string `json:"category"`
}

type CollaborationStatusOptions struct {
	Action                   string                                 `json:"action"`
	StatusOptionsVersion     string                                 `json:"status_options_version"`
	DefaultStatus            string                                 `json:"default_status"`
	Options                  []CollaborationStatusOption            `json:"options"`
	InformationRepairContext *CollaborationInformationRepairContext `json:"information_repair_context,omitempty"`
}

func collaborationStatusAction(action string) bool {
	return action == "complete" || action == "cancel" || action == "reopen" || action == "change_status" || action == "repair_information" || collaborationDirectedStatusAction(action)
}

func collaborationDirectedStatusAction(action string) bool {
	return action == "request_information" || action == "return_information" || action == "submit_acceptance" || action == "return_acceptance"
}

func collaborationStatusCategoryAllowed(action, category string) bool {
	switch action {
	case "complete":
		return category == "done"
	case "cancel":
		return category == "cancelled"
	case "reopen", "change_status":
		return collaboration.NonterminalCategory(category) && category != "in_review"
	case "return_information":
		return collaboration.NonterminalCategory(category)
	case "request_information":
		return category == "blocked"
	case "submit_acceptance":
		return category == "in_review"
	case "return_acceptance":
		return category == "in_progress"
	default:
		return false
	}
}

func collaborationStatusActionEligible(c collaboration.Capabilities, action string) bool {
	switch action {
	case "complete":
		return c.Complete
	case "cancel":
		return c.Cancel
	case "reopen":
		return c.Reopen
	case "change_status":
		return c.ChangeStatus
	case "request_information":
		return c.RequestInformation
	case "return_information":
		return c.ReturnInformation
	case "submit_acceptance":
		return c.SubmitAcceptance
	case "return_acceptance":
		return c.ReturnAcceptance
	case "repair_information":
		return c.Transfer && c.ChangeStatus
	default:
		return false
	}
}

// Options are an action projection, not permission to browse a source catalog.
// A read-only repeatable snapshot keeps authority, status and catalog coherent;
// the mutation rechecks all of them under the catalog/source locks.
func (s *CollaborationService) StatusOptions(ctx context.Context, issueID pgtype.UUID, action string) (CollaborationStatusOptions, error) {
	principal, ok := collaboration.PrincipalFromContext(ctx)
	if !ok || !principal.Human() {
		return CollaborationStatusOptions{}, collaborationError(http.StatusNotFound, "not_found")
	}
	if !issueID.Valid || !collaborationStatusAction(action) {
		return CollaborationStatusOptions{}, collaborationError(http.StatusBadRequest, "invalid_status_request")
	}
	tx, err := s.TxStarter.Begin(ctx)
	if err != nil {
		return CollaborationStatusOptions{}, err
	}
	defer rollbackCollaborationQueue(ctx, tx)
	if _, err = tx.Exec(ctx, "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"); err != nil {
		return CollaborationStatusOptions{}, err
	}
	q := s.Queries.WithTx(tx)
	access, err := s.ResolveIssueAccess(ctx, q, issueID)
	if err != nil {
		return CollaborationStatusOptions{}, err
	}
	if action == "submit_acceptance" && access.Creator && access.InitiatorUserID == access.Issue.AssigneeID {
		current, projectionErr := collaborationDeliverySummary(ctx, q, access)
		if projectionErr != nil && !errors.Is(projectionErr, errCollaborationDeliveryEvidence) {
			return CollaborationStatusOptions{}, projectionErr
		}
		var summary *CollaborationDeliverySummary
		if projectionErr == nil {
			summary = &current
		}
		access.Capabilities.SubmitAcceptance = CollaborationDeliveryCapabilities(access, summary).SubmitAcceptance
	}
	if !collaborationStatusActionEligible(access.Capabilities, action) {
		return CollaborationStatusOptions{}, collaborationError(http.StatusForbidden, "forbidden")
	}
	catalog, err := q.ListIssueStatusEntries(ctx, db.ListIssueStatusEntriesParams{WorkspaceID: access.Issue.WorkspaceID, IncludeArchived: true})
	if err != nil {
		return CollaborationStatusOptions{}, err
	}
	options, err := collaborationActionStatusOptions(ctx, q, access, action, catalog)
	if err != nil {
		return CollaborationStatusOptions{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return CollaborationStatusOptions{}, err
	}
	return options, nil
}

func collaborationActionStatusOptions(ctx context.Context, q *db.Queries, access CollaborationIssueAccess, action string, catalog []db.IssueStatus) (CollaborationStatusOptions, error) {
	if action == "repair_information" {
		state, err := loadInformationState(ctx, q, access, catalog, false)
		if err != nil {
			return CollaborationStatusOptions{}, err
		}
		return informationRepairOptions(ctx, q, state, catalog)
	}
	var request db.IssueHandoff
	if action == "return_information" {
		var open bool
		var err error
		request, open, err = collaborationInformationRequest(ctx, q, access)
		if err != nil {
			return CollaborationStatusOptions{}, err
		}
		if !open {
			return CollaborationStatusOptions{}, collaborationError(http.StatusConflict, "information_request_not_active")
		}
		state, err := loadInformationState(ctx, q, access, catalog, false)
		if err != nil {
			return CollaborationStatusOptions{}, err
		}
		if state.Policy.Managed && state.ChainCode != "" {
			return CollaborationStatusOptions{}, collaborationError(http.StatusConflict, state.ChainCode)
		}
	}
	options, err := collaborationStatusOptions(access.Issue, action, catalog, request)
	if err != nil || action != "return_acceptance" {
		return options, err
	}
	summary, err := collaborationDeliverySummary(ctx, q, access)
	if errors.Is(err, errCollaborationDeliveryEvidence) {
		return CollaborationStatusOptions{}, collaborationError(http.StatusConflict, "delivery_unavailable")
	}
	if err != nil {
		return CollaborationStatusOptions{}, err
	}
	if summary.Current == nil {
		return CollaborationStatusOptions{}, collaborationError(http.StatusConflict, "submission_not_pending")
	}
	encoded, err := json.Marshal(struct {
		CatalogVersion string
		SubmissionID   pgtype.UUID
		EventSeq       int64
	}{options.StatusOptionsVersion, summary.Current.ID, summary.Current.EventSeq})
	if err != nil {
		return CollaborationStatusOptions{}, err
	}
	digest := sha256.Sum256(encoded)
	options.StatusOptionsVersion = hex.EncodeToString(digest[:])
	return options, nil
}

func collaborationStatusOptions(issue db.Issue, action string, catalog []db.IssueStatus, request db.IssueHandoff) (CollaborationStatusOptions, error) {
	options := CollaborationStatusOptions{Action: action, Options: make([]CollaborationStatusOption, 0)}
	canonical, fallback, available := "", false, true
	switch action {
	case "complete":
		options.DefaultStatus = "done"
	case "cancel":
		options.DefaultStatus = "cancelled"
	case "request_information":
		canonical = "blocked"
		options.DefaultStatus, available = collaborationHandoffStatus(catalog, issue.Status, canonical)
	case "submit_acceptance":
		canonical = "in_review"
		options.DefaultStatus, available = collaborationHandoffStatus(catalog, issue.Status, canonical)
	case "return_acceptance":
		canonical = "in_progress"
		options.DefaultStatus, available = collaborationHandoffStatus(catalog, issue.Status, canonical)
	case "return_information":
		canonical = "in_progress"
		options.DefaultStatus, fallback, available = collaborationReturnStatus(catalog, request.PreviousStatus)
	default:
		options.DefaultStatus = "todo"
	}
	if !available {
		return CollaborationStatusOptions{}, collaborationError(http.StatusConflict, "status_unavailable")
	}
	// Hash immutable identities and mutable display/freshness facts, including
	// archived choices. Sorting by key is independent of query display order.
	type catalogFact struct {
		Key, Name, Category   string
		ArchivedAt, UpdatedAt pgtype.Timestamptz
	}
	facts := make([]catalogFact, 0, len(catalog))
	currentCategory := ""
	for _, entry := range catalog {
		if entry.Key == issue.Status {
			currentCategory = entry.Category
		}
		relevant := collaborationStatusCategoryAllowed(action, entry.Category)
		if collaborationDirectedStatusAction(action) {
			// Only these entries decide the prescribed target. Include archived
			// and recategorized saved keys even when they are no longer eligible.
			relevant = entry.Key == issue.Status || entry.Key == canonical || (action == "return_information" && entry.Key == request.PreviousStatus)
		}
		if !relevant {
			continue
		}
		facts = append(facts, catalogFact{entry.Key, entry.Name, entry.Category, entry.ArchivedAt, entry.UpdatedAt})
		if !entry.ArchivedAt.Valid && collaborationStatusCategoryAllowed(action, entry.Category) && (!collaborationDirectedStatusAction(action) || entry.Key == options.DefaultStatus) {
			options.Options = append(options.Options, CollaborationStatusOption{Key: entry.Key, Name: entry.Name, Category: entry.Category})
			if action == "change_status" && entry.Key == issue.Status {
				options.DefaultStatus = issue.Status
			}
		}
	}
	if !collaboration.NonterminalCategory(currentCategory) && !collaboration.TerminalCategory(currentCategory) {
		return CollaborationStatusOptions{}, collaborationError(http.StatusConflict, "status_unavailable")
	}
	sort.Slice(facts, func(i, j int) bool { return facts[i].Key < facts[j].Key })
	sort.Slice(options.Options, func(i, j int) bool { return options.Options[i].Key < options.Options[j].Key })
	defaultFound := false
	for _, option := range options.Options {
		defaultFound = defaultFound || option.Key == options.DefaultStatus
	}
	if !defaultFound {
		return CollaborationStatusOptions{}, collaborationError(http.StatusConflict, "status_unavailable")
	}
	// Returning the same status through another layer is still a different
	// confirmation: bind the digest to the saved request, not just its key.
	type requestFact struct {
		ID, Requester, Recipient, Parent pgtype.UUID
		PreviousStatus                   string
	}
	var savedRequest *requestFact
	if action == "return_information" {
		savedRequest = &requestFact{request.ID, request.RequesterUserID, request.ToUserID, request.ParentRequestID, request.PreviousStatus}
	}
	encoded, err := json.Marshal(struct {
		SourceWorkspaceID                                     pgtype.UUID
		Action, CurrentStatus, CurrentCategory, DefaultStatus string
		Catalog                                               []catalogFact
		SavedRequest                                          *requestFact
		Fallback                                              bool
	}{issue.WorkspaceID, action, issue.Status, currentCategory, options.DefaultStatus, facts, savedRequest, fallback})
	if err != nil {
		return CollaborationStatusOptions{}, err
	}
	digest := sha256.Sum256(encoded)
	options.StatusOptionsVersion = hex.EncodeToString(digest[:])
	return options, nil
}

func validateCollaborationStatusInput(target, version string) bool {
	digest, err := hex.DecodeString(version)
	return strings.TrimSpace(target) != "" && len(target) <= 128 && err == nil && len(digest) == sha256.Size && version == strings.ToLower(version)
}

// Supplemental choices describe current authority, not a historical receipt.
// Replaying a refusal retains its original result and never reexecutes the
// mutation, even if the original target has become valid in the meantime.
func (t *collaborationWorkflowTx) projectStatusOptions(ctx context.Context, action string, receipt CollaborationWorkflowReceipt) (CollaborationWorkflowReceipt, error) {
	receipt.StatusOptions = nil
	if !collaborationStatusActionEligible(t.access.Capabilities, action) {
		return receipt, nil
	}
	options, err := collaborationActionStatusOptions(ctx, t.q, t.access, action, t.catalog)
	if err != nil {
		if _, ok := err.(*CollaborationError); ok {
			return receipt, nil
		}
		return CollaborationWorkflowReceipt{}, err
	}
	receipt.StatusOptions = &options
	return receipt, nil
}

func (t *collaborationWorkflowTx) validateStatus(ctx context.Context, action, target, version string) (*CollaborationWorkflowReceipt, error) {
	if !validateCollaborationStatusInput(target, version) {
		receipt := t.result("invalid_status_request", http.StatusBadRequest)
		return &receipt, nil
	}
	options, err := collaborationActionStatusOptions(ctx, t.q, t.access, action, t.catalog)
	if err != nil {
		if e, ok := err.(*CollaborationError); ok {
			receipt := t.result(e.Code, e.Status)
			return &receipt, nil
		}
		return nil, err
	}
	if options.StatusOptionsVersion != version || (collaborationDirectedStatusAction(action) && options.DefaultStatus != target) {
		receipt := t.result("status_options_changed", http.StatusConflict)
		receipt.StatusOptions = &options
		return &receipt, nil
	}
	for _, option := range options.Options {
		if option.Key == target {
			return nil, nil
		}
	}
	receipt := t.result("status_unavailable", http.StatusConflict)
	return &receipt, nil
}

func (s *CollaborationService) ChangeLifecycle(ctx context.Context, p CollaborationLifecycleParams) (CollaborationWorkflowReceipt, error) {
	// Let the common owner reject machine principals before dependencies, even
	// when their request body is malformed.
	return s.mutateCollaborationWorkflow(ctx, p.CollaborationWorkflowRequest, pgtype.UUID{}, p.Action, p, func(t *collaborationWorkflowTx) (CollaborationWorkflowReceipt, error) {
		if p.Action != "complete" && p.Action != "cancel" && p.Action != "reopen" || !validateCollaborationStatusInput(p.TargetStatus, p.StatusOptionsVersion) {
			return t.result("invalid_status_request", http.StatusBadRequest), nil
		}
		if p.Action == "reopen" {
			if !collaboration.TerminalCategory(t.access.StatusCategory) {
				return t.result("issue_not_closed", http.StatusConflict), nil
			}
		} else if collaboration.TerminalCategory(t.access.StatusCategory) {
			return t.result("issue_closed", http.StatusConflict), nil
		} else if !collaboration.NonterminalCategory(t.access.StatusCategory) {
			return t.result("status_unavailable", http.StatusConflict), nil
		}
		if refusal, err := t.validateStatus(ctx, p.Action, p.TargetStatus, p.StatusOptionsVersion); refusal != nil || err != nil {
			if refusal != nil {
				return *refusal, nil
			}
			return CollaborationWorkflowReceipt{}, err
		}
		var prepared DeliveryPrepareResult
		if p.Action == "complete" {
			if p.Completion != nil && (p.Completion.OperationID != p.RequestID || p.Completion.Validate() != nil) {
				return t.result("invalid_delivery_completion_request", 400), nil
			}
			if refusal, err := t.prepareCompletionMode(ctx, p, false); refusal != nil || err != nil {
				if refusal != nil {
					return *refusal, nil
				}
				return CollaborationWorkflowReceipt{}, err
			}
			candidate := t.access.Issue
			candidate.Status = p.TargetStatus
			intent := completionCollaborationTargetFromWorkflow(t, p)
			var err error
			prepared, err = PrepareDeliveryMutationInTx(ctx, t.tx, DeliveryMutationIntent{Before: t.access.Issue, Candidate: candidate, Completion: p.Completion, Credential: completionRequestCredential(ctx), Collaboration: &intent})
			if err != nil {
				return completionWorkflowRefusal(t, err)
			}
			if prepared.State != DeliveryNotApplicable && (prepared.State != DeliveryPrepared || prepared.Prepared == nil) {
				return t.result("delivery_completion_conflict", 409), nil
			}
			if refusal, err := t.prepareCompletion(ctx, p); refusal != nil || err != nil {
				if refusal != nil {
					return CollaborationWorkflowReceipt{}, collaborationError(refusal.Status, refusal.Code)
				}
				return CollaborationWorkflowReceipt{}, err
			}
		} else if p.Completion != nil {
			return t.result("invalid_delivery_completion_request", 400), nil
		} else if p.SubmissionID != nil || p.Basis != "" || p.DraftID != nil || len(p.AttachmentIDs) > 0 || p.SourceCommentID != nil {
			return t.result("invalid_workflow_request", http.StatusBadRequest), nil
		} else if p.Action == "cancel" {
			current, err := t.currentDelivery(ctx)
			if err != nil && !errors.Is(err, errCollaborationDeliveryEvidence) {
				return CollaborationWorkflowReceipt{}, err
			}
			if current != nil {
				t.deliveryDecision = &collaborationDeliveryDecisionPayload{Version: 1, SubmissionID: current.ID,
					LifecycleEpoch: t.access.LifecycleEpoch, Kind: "cancelled"}
			}
		}
		receipt, err := t.changeLifecycle(ctx, p.Action, p.TargetStatus)
		if err != nil {
			return CollaborationWorkflowReceipt{}, err
		}
		if prepared.State == DeliveryPrepared {
			result := DeliveryWriterResult{CollaborationOperationID: t.operation.ID, CollaborationRevision: t.access.Revision}
			if t.deliveryDecision != nil {
				result.SubmissionID = t.deliveryDecision.SubmissionID
			}
			if _, err = FinishDeliveryMutationInTx(ctx, t.tx, prepared.Prepared, t.access.Issue, result); err != nil {
				return CollaborationWorkflowReceipt{}, err
			}
		}
		return receipt, nil
	})
}

func (s *CollaborationService) ChangeStatus(ctx context.Context, p CollaborationStatusParams) (CollaborationWorkflowReceipt, error) {
	return s.mutateCollaborationWorkflow(ctx, p.CollaborationWorkflowRequest, pgtype.UUID{}, "change_status", p, func(t *collaborationWorkflowTx) (CollaborationWorkflowReceipt, error) {
		if !validateCollaborationStatusInput(p.TargetStatus, p.StatusOptionsVersion) {
			return t.result("invalid_status_request", http.StatusBadRequest), nil
		}
		if collaboration.TerminalCategory(t.access.StatusCategory) {
			return t.result("issue_closed", http.StatusConflict), nil
		}
		if !collaboration.NonterminalCategory(t.access.StatusCategory) {
			return t.result("status_unavailable", http.StatusConflict), nil
		}
		pending, err := t.currentDelivery(ctx)
		if errors.Is(err, errCollaborationDeliveryEvidence) || pending != nil {
			return t.result("acceptance_pending", http.StatusConflict), nil
		}
		if err != nil {
			return CollaborationWorkflowReceipt{}, err
		}
		policy, err := informationPolicyFor(ctx, t.q, t.access.Issue, true)
		if err != nil {
			return CollaborationWorkflowReceipt{}, err
		}
		if policy.Managed {
			if t.access.StatusCategory == "blocked" {
				return t.result("information_repair_required", http.StatusConflict), nil
			}
			if target, found := collaborationCatalogEntry(t.catalog, p.TargetStatus); found && target.Category == "blocked" {
				return t.result("information_metadata_required", http.StatusBadRequest), nil
			}
		}
		if refusal, err := t.validateStatus(ctx, "change_status", p.TargetStatus, p.StatusOptionsVersion); refusal != nil || err != nil {
			if refusal != nil {
				return *refusal, nil
			}
			return CollaborationWorkflowReceipt{}, err
		}
		if t.access.Issue.Status == p.TargetStatus {
			return t.result("status_unchanged", http.StatusOK), nil
		}
		previous := t.access.Issue.Status
		if err := t.recordStatusChange(ctx, p.TargetStatus); err != nil {
			return CollaborationWorkflowReceipt{}, err
		}
		t.access.Revision, err = t.q.AdvanceCollaborationContentRevision(ctx, t.access.Issue.ID)
		if err != nil {
			return CollaborationWorkflowReceipt{}, err
		}
		return t.finishStatusChange(ctx, "status_changed", previous, nil)
	})
}

func (t *collaborationWorkflowTx) prepareCompletion(ctx context.Context, p CollaborationLifecycleParams) (*CollaborationWorkflowReceipt, error) {
	return t.prepareCompletionMode(ctx, p, true)
}
func (t *collaborationWorkflowTx) prepareCompletionMode(ctx context.Context, p CollaborationLifecycleParams, write bool) (*CollaborationWorkflowReceipt, error) {
	refuse := func(code string, status int) (*CollaborationWorkflowReceipt, error) {
		r := t.result(code, status)
		return &r, nil
	}
	current, err := t.currentDelivery(ctx)
	if errors.Is(err, errCollaborationDeliveryEvidence) {
		return refuse("delivery_unavailable", http.StatusConflict)
	}
	if err != nil {
		return nil, err
	}
	if current != nil {
		if p.SubmissionID == nil {
			return refuse("delivery_required", http.StatusConflict)
		}
		if *p.SubmissionID != current.ID {
			return refuse("submission_changed", http.StatusConflict)
		}
		if current.EvidenceState != "available" {
			return refuse("delivery_unavailable", http.StatusConflict)
		}
		if t.handler() != t.actor || t.access.StatusCategory != "in_review" || t.access.InformationRequestID.Valid {
			return refuse("acceptance_pending", http.StatusConflict)
		}
		if p.Basis != "" || p.DraftID != nil || len(p.AttachmentIDs) > 0 || p.SourceCommentID != nil {
			return refuse("invalid_workflow_request", http.StatusBadRequest)
		}
		if !utf8.ValidString(p.Note) || len(p.Note) > collaborationDeliveryTextLimit {
			return refuse("result_too_large", http.StatusBadRequest)
		}
		if !write {
			return nil, nil
		}
		t.deliveryConfirmation = &CollaborationDeliveryConfirmation{SubmissionID: current.ID, AttachmentIDs: slices.Clone(current.AttachmentIDs)}
		t.deliveryDecision = &collaborationDeliveryDecisionPayload{Version: 1, SubmissionID: current.ID, LifecycleEpoch: t.access.LifecycleEpoch, Kind: "accepted"}
		if p.Note != "" {
			t.deliveryDecision.Reason = &p.Note
		}
		return nil, nil
	}
	if p.SubmissionID != nil {
		return refuse("submission_not_pending", http.StatusConflict)
	}
	if t.handler() != t.actor || t.access.InformationRequestID.Valid {
		return refuse("delivery_required", http.StatusConflict)
	}
	input := collaborationDeliveryInput{selfCompletion: true, note: p.Note, basis: p.Basis, draft: p.DraftID, attachments: p.AttachmentIDs, sourceComment: p.SourceCommentID}
	if refusal, err := t.prepareDeliveryMode(ctx, input, write); refusal != nil || err != nil {
		return refusal, err
	}
	if !write {
		return nil, nil
	}
	handoff, err := t.recordSelfDelivery(ctx, input)
	if err != nil {
		return nil, err
	}
	t.deliveryDecision = &collaborationDeliveryDecisionPayload{Version: 1, SubmissionID: handoff.ID, LifecycleEpoch: t.access.LifecycleEpoch, Kind: "accepted"}
	return nil, nil
}

func (t *collaborationWorkflowTx) changeLifecycle(ctx context.Context, action, target string) (CollaborationWorkflowReceipt, error) {
	before := t.access.Issue
	previous := t.access.Issue.Status
	code := "reopened"
	if action != "reopen" {
		code = "completed"
		if action == "cancel" {
			code = "cancelled"
		}
	}
	if err := t.recordStatusChange(ctx, target); err != nil {
		return CollaborationWorkflowReceipt{}, err
	}
	if err := t.q.SupersedeCollaborationInformationRequests(ctx, t.access.Issue.ID); err != nil {
		return CollaborationWorkflowReceipt{}, err
	}
	if err := t.q.ClearCollaborationInformationRequest(ctx, t.access.Issue.ID); err != nil {
		return CollaborationWorkflowReceipt{}, err
	}
	state, err := t.q.AdvanceCollaborationLifecycle(ctx, t.access.Issue.ID)
	if err != nil {
		return CollaborationWorkflowReceipt{}, err
	}
	t.access.Revision, t.access.LifecycleEpoch = state.Revision, state.LifecycleEpoch
	receipt, err := t.finishStatusChange(ctx, code, previous, nil)
	if err == nil && action != "reopen" && before.ParentIssueID.Valid {
		// The common workflow owner discards the receipt on any write/commit
		// error. Only a new successful close can carry this effect to its caller.
		receipt.ParentWakeup = &CollaborationParentWakeup{Before: before, After: t.access.Issue}
	}
	return receipt, err
}

func (t *collaborationWorkflowTx) recordStatusChange(ctx context.Context, target string) error {
	record, err := iteration.PrepareIssueRecord(ctx, t.tx, t.access.Issue, t.iteration)
	if err != nil {
		return err
	}
	after, err := t.q.UpdateIssueStatus(ctx, db.UpdateIssueStatusParams{ID: t.access.Issue.ID, WorkspaceID: t.access.Issue.WorkspaceID, Status: target})
	if err != nil {
		return err
	}
	actor, err := json.Marshal(map[string]any{"type": "member", "id": t.actor, "user_id": t.actor})
	if err != nil {
		return err
	}
	if err = iteration.RecordIssueChange(ctx, t.tx, record, after, actor, t.operation.ID); err != nil {
		return err
	}
	t.access.Issue = after
	t.access.StatusCategory, err = IssueStatusCategory(ctx, t.q, after)
	return err
}

func (t *collaborationWorkflowTx) finishStatusChange(ctx context.Context, code, previous string, stopped *CollaborationQueueReceipt) (CollaborationWorkflowReceipt, error) {
	receipt := t.result(code, http.StatusOK)
	if stopped != nil {
		receipt.RunID, receipt.RunSettled, receipt.Execution = stopped.RunID, stopped.RunSettled, stopped
	}
	seq, err := t.q.AdvanceCollaborationEventSequence(ctx, t.access.Issue.ID)
	if err != nil {
		return CollaborationWorkflowReceipt{}, err
	}
	facts := map[string]any{"previous_status": previous, "status": t.access.Issue.Status, "receipt": receipt, "request_id": t.operation.RequestID}
	if t.deliveryDecision != nil {
		facts["delivery_decision"] = t.deliveryDecision
	}
	payload, err := json.Marshal(facts)
	if err != nil {
		return CollaborationWorkflowReceipt{}, err
	}
	// R52 does not subscribe users to status or lifecycle edits. The durable
	// event remains the history/outbox fact, without creating inbox work.
	_, err = t.q.CreateCollaborationEvent(ctx, db.CreateCollaborationEventParams{IssueID: t.access.Issue.ID, EventSeq: seq, ActorUserID: t.actor, Kind: code, Payload: payload})
	if err == nil && code == "completed" && !t.disableLegacyKnowledgeAuto {
		err = enqueueAcceptedKnowledgeAutomation(ctx, t, seq)
	}
	if err == nil && code == "reopened" {
		err = EnqueueKnowledgeSourceInvalidation(ctx, t.q, t.operation.ID, "source_issue", t.access.Issue.ID)
	}
	return receipt, err
}
