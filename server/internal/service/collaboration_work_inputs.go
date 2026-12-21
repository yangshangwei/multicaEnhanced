package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/collaboration"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

const personalWorkInputsKind = "personal_work_inputs_create"

type PersonalWorkSourceRef = collaboration.PersonalWorkSourceRef

// Keep extension fields outside CollaborationWorkIssueParams: its JSON is the
// canonical identity already persisted by v1 clients.
type PersonalWorkInputs struct {
	ProjectID  pgtype.UUID             `json:"project_id"`
	SourceRefs []PersonalWorkSourceRef `json:"source_refs"`
}

type PersonalWorkInputsReceipt struct {
	Version   int    `json:"version"`
	IssueID   string `json:"issue_id"`
	RequestID string `json:"request_id"`
	Outcome   string `json:"outcome"`
	Code      string `json:"code"`
}

type PersonalWorkSourceSummary struct {
	Kind    string `json:"kind"`
	Version string `json:"version"`
}

type PersonalWorkInputSummary struct {
	Version   int                         `json:"version"`
	ProjectID pgtype.UUID                 `json:"project_id"`
	Sources   []PersonalWorkSourceSummary `json:"sources"`
}

type personalWorkInputSnapshot struct {
	Version int `json:"version"`
	PersonalWorkInputs
	DescriptionSHA256 string `json:"description_sha256"`
}

func validatePersonalWorkInputs(input *PersonalWorkInputs) error {
	if input == nil {
		return nil
	}
	if code := collaboration.ValidatePersonalWorkSourceRefs(input.SourceRefs); code != "" {
		return collaborationError(400, code)
	}
	return nil
}

func personalWorkDigest(p CollaborationWorkIssueParams, input *PersonalWorkInputs) (string, error) {
	var value any = p
	if input != nil {
		value = struct {
			Version int
			Request CollaborationWorkIssueParams
			Inputs  PersonalWorkInputs
		}{1, p, *input}
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:]), nil
}

func (s *CollaborationService) personalWorkSourcesAvailable(ctx context.Context, q *db.Queries, issueID pgtype.UUID, input PersonalWorkInputs, lock bool) (bool, error) {
	if len(input.SourceRefs) == 0 {
		return true, nil
	}
	refs := make([]protocol.CollaborationKnowledgeSource, 0, len(input.SourceRefs))
	var versions []int64
	var comments []pgtype.UUID
	for _, ref := range input.SourceRefs {
		refs = append(refs, protocol.CollaborationKnowledgeSource{Kind: ref.Kind, IssueID: util.UUIDToString(issueID), Version: ref.Version, SHA256: ref.SHA256, CommentID: ref.CommentID})
		if ref.Kind == "memory" {
			version, _ := strconv.ParseInt(ref.Version, 10, 64)
			versions = append(versions, version)
		} else {
			id, err := util.ParseUUID(ref.CommentID)
			if err != nil {
				return false, nil
			}
			comments = append(comments, id)
		}
	}
	if lock {
		if len(versions) > 0 {
			if _, err := q.LockKnowledgeMemorySources(ctx, db.LockKnowledgeMemorySourcesParams{IssueID: issueID, Versions: versions}); err != nil {
				return false, err
			}
		}
		if len(comments) > 0 {
			if _, err := q.LockKnowledgeCommentSources(ctx, db.LockKnowledgeCommentSourcesParams{IssueID: issueID, Ids: comments}); err != nil {
				return false, err
			}
		}
	}
	return s.KnowledgeSourceAvailability(ctx, q, issueID, refs)
}

func personalWorkReceiptCode(code string) bool {
	switch code {
	case "work_issue_created", "source_unavailable", "project_unavailable", "stale_revision", "stale_authority", "active_duplicate_issue", "status_unavailable", "delivery_create_done_forbidden":
		return true
	default:
		return false
	}
}

func decodePersonalWorkReceipt(op db.CollaborationOperation, issueID pgtype.UUID, requestID string) (*PersonalWorkInputsReceipt, error) {
	var receipt PersonalWorkInputsReceipt
	if !op.CompletedAt.Valid || json.Unmarshal(op.Result, &receipt) != nil || receipt.Version != 1 || receipt.IssueID != util.UUIDToString(issueID) || receipt.RequestID != requestID || !personalWorkReceiptCode(receipt.Code) || receipt.Code != op.ResultCode.String ||
		(receipt.Outcome != "created" && receipt.Outcome != "refused") || (receipt.Outcome == "created") != (receipt.Code == "work_issue_created") {
		return nil, collaborationError(503, "personal_work_inputs_unavailable")
	}
	return &receipt, nil
}

func writePersonalWorkReceipt(ctx context.Context, q *db.Queries, actor pgtype.UUID, p CollaborationWorkIssueParams, digest, code string) (*PersonalWorkInputsReceipt, error) {
	receipt := &PersonalWorkInputsReceipt{Version: 1, IssueID: util.UUIDToString(p.IssueID), RequestID: p.RequestID, Outcome: "refused", Code: code}
	if code == "work_issue_created" {
		receipt.Outcome = "created"
	}
	op, err := q.CreateCollaborationOperation(ctx, db.CreateCollaborationOperationParams{ScopeKind: "issue", ScopeID: p.IssueID, ActorUserID: actor, RequestID: p.RequestID, Kind: personalWorkInputsKind, PayloadHash: digest})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, collaborationError(409, "idempotency_conflict")
	}
	if err != nil {
		return nil, err
	}
	raw, err := json.Marshal(receipt)
	if err != nil {
		return nil, err
	}
	_, err = q.CompleteCollaborationOperation(ctx, db.CompleteCollaborationOperationParams{ID: op.ID, ResultCode: code, Result: raw, ResolvedIssueID: p.IssueID})
	return receipt, err
}

func (s *CollaborationService) personalWorkSummary(ctx context.Context, q *db.Queries, row db.CollaborationWorkIssue) (*PersonalWorkInputSummary, error) {
	if len(row.InputSnapshot) == 0 {
		return nil, nil
	}
	var snapshot personalWorkInputSnapshot
	if json.Unmarshal(row.InputSnapshot, &snapshot) != nil || snapshot.Version != 1 || validatePersonalWorkInputs(&snapshot.PersonalWorkInputs) != nil {
		return nil, collaborationError(503, "personal_work_inputs_unavailable")
	}
	available, err := s.personalWorkSourcesAvailable(ctx, q, row.CollaborationIssueID, snapshot.PersonalWorkInputs, false)
	if err != nil || !available {
		return nil, err
	}
	summary := &PersonalWorkInputSummary{Version: 1, ProjectID: snapshot.ProjectID, Sources: make([]PersonalWorkSourceSummary, 0, len(snapshot.SourceRefs))}
	for _, ref := range snapshot.SourceRefs {
		summary.Sources = append(summary.Sources, PersonalWorkSourceSummary{Kind: ref.Kind, Version: ref.Version})
	}
	return summary, nil
}
