package service

import (
	"context"
	"encoding/json"
	"errors"
	"html"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/text"
)

type informationNotificationEventKey struct {
	issueID  pgtype.UUID
	eventSeq int64
}

type informationNotificationHandoffKey struct {
	issueID   pgtype.UUID
	handoffID pgtype.UUID
}

type informationNotificationBatch struct {
	eventsBySeq     map[informationNotificationEventKey]db.CollaborationEvent
	handoffsByKey   map[informationNotificationHandoffKey]db.IssueHandoff
	eventsByHandoff map[informationNotificationHandoffKey][]db.CollaborationEvent
	accessByIssue   map[pgtype.UUID]*CollaborationIssueAccess
}

func isEligibleInformationNotification(notification db.CollaborationNotification) bool {
	return (notification.Kind == "information_requested" || notification.Kind == "information_returned") &&
		notification.SourceKind == "issue" &&
		!notification.SourceID.Valid &&
		!notification.IsMention &&
		!notification.RunID.Valid
}

func (s *CollaborationService) preloadInformationNotificationBatch(ctx context.Context, q *db.Queries, notifications []db.CollaborationNotification) (*informationNotificationBatch, error) {
	seenIssues := make(map[pgtype.UUID]struct{})
	seenSeqs := make(map[int64]struct{})
	var issueIDs []pgtype.UUID
	var eventSeqs []int64
	eligibleKeys := make(map[informationNotificationEventKey]string)
	for _, n := range notifications {
		if !isEligibleInformationNotification(n) {
			continue
		}
		eligibleKeys[informationNotificationEventKey{issueID: n.IssueID, eventSeq: n.EventSeq}] = n.Kind
		if _, ok := seenIssues[n.IssueID]; !ok {
			seenIssues[n.IssueID] = struct{}{}
			issueIDs = append(issueIDs, n.IssueID)
		}
		if _, ok := seenSeqs[n.EventSeq]; !ok {
			seenSeqs[n.EventSeq] = struct{}{}
			eventSeqs = append(eventSeqs, n.EventSeq)
		}
	}
	if len(eligibleKeys) == 0 {
		return nil, nil
	}

	batch := &informationNotificationBatch{
		eventsBySeq:     make(map[informationNotificationEventKey]db.CollaborationEvent, len(eligibleKeys)),
		handoffsByKey:   make(map[informationNotificationHandoffKey]db.IssueHandoff, len(eligibleKeys)),
		eventsByHandoff: make(map[informationNotificationHandoffKey][]db.CollaborationEvent, len(eligibleKeys)),
		accessByIssue:   make(map[pgtype.UUID]*CollaborationIssueAccess, len(issueIDs)),
	}

	events, err := q.ListCollaborationInformationNotificationEventsBatch(ctx, db.ListCollaborationInformationNotificationEventsBatchParams{
		IssueIds:  issueIDs,
		EventSeqs: eventSeqs,
	})
	if err != nil {
		return nil, err
	}

	handoffIssueSet := make(map[pgtype.UUID]struct{})
	handoffIDSet := make(map[pgtype.UUID]struct{})
	var handoffIssueIDs []pgtype.UUID
	var handoffIDs []pgtype.UUID
	var handoffIDTexts []string
	for _, ev := range events {
		key := informationNotificationEventKey{issueID: ev.IssueID, eventSeq: ev.EventSeq}
		expectedKind, ok := eligibleKeys[key]
		if !ok || ev.Kind != expectedKind {
			continue
		}
		batch.eventsBySeq[key] = ev
		var payload struct {
			HandoffID pgtype.UUID `json:"handoff_id"`
		}
		if json.Unmarshal(ev.Payload, &payload) != nil || !informationUUID(&payload.HandoffID) {
			continue
		}
		if _, seen := handoffIssueSet[ev.IssueID]; !seen {
			handoffIssueSet[ev.IssueID] = struct{}{}
			handoffIssueIDs = append(handoffIssueIDs, ev.IssueID)
		}
		if _, seen := handoffIDSet[payload.HandoffID]; !seen {
			handoffIDSet[payload.HandoffID] = struct{}{}
			handoffIDs = append(handoffIDs, payload.HandoffID)
			handoffIDTexts = append(handoffIDTexts, util.UUIDToString(payload.HandoffID))
		}
	}

	if len(handoffIDs) == 0 {
		return batch, nil
	}

	handoffs, err := q.ListCollaborationInformationHandoffsBatch(ctx, db.ListCollaborationInformationHandoffsBatchParams{
		IssueIds:   handoffIssueIDs,
		HandoffIds: handoffIDs,
	})
	if err != nil {
		return nil, err
	}
	for _, h := range handoffs {
		batch.handoffsByKey[informationNotificationHandoffKey{issueID: h.IssueID, handoffID: h.ID}] = h
	}

	linkedEvents, err := q.ListCollaborationInformationEventsByHandoffsBatch(ctx, db.ListCollaborationInformationEventsByHandoffsBatchParams{
		IssueIds:       handoffIssueIDs,
		HandoffIDTexts: handoffIDTexts,
	})
	if err != nil {
		return nil, err
	}
	for _, ev := range linkedEvents {
		var payload struct {
			HandoffID pgtype.UUID `json:"handoff_id"`
		}
		if json.Unmarshal(ev.Payload, &payload) != nil || !informationUUID(&payload.HandoffID) {
			continue
		}
		hk := informationNotificationHandoffKey{issueID: ev.IssueID, handoffID: payload.HandoffID}
		batch.eventsByHandoff[hk] = append(batch.eventsByHandoff[hk], ev)
	}

	return batch, nil
}

func (s *CollaborationService) projectInformationNotification(ctx context.Context, q *db.Queries, notification db.CollaborationNotification, view *CollaborationNotificationView, fences map[pgtype.UUID]*informationState) error {
	return s.projectInformationNotificationWithBatch(ctx, q, notification, view, fences, nil)
}

func (s *CollaborationService) projectInformationNotificationWithBatch(ctx context.Context, q *db.Queries, notification db.CollaborationNotification, view *CollaborationNotificationView, fences map[pgtype.UUID]*informationState, batch *informationNotificationBatch) error {
	if !isEligibleInformationNotification(notification) {
		return nil
	}

	var access CollaborationIssueAccess
	if batch != nil {
		if cached, ok := batch.accessByIssue[notification.IssueID]; ok {
			if cached == nil {
				return nil
			}
			access = *cached
		} else {
			resolved, err := s.ResolveIssueAccess(ctx, q, notification.IssueID)
			if err != nil {
				var accessError *CollaborationError
				if errors.As(err, &accessError) && (accessError.Code == "not_found" || accessError.Code == "forbidden") {
					batch.accessByIssue[notification.IssueID] = nil
					return nil
				}
				return err
			}
			resolvedCopy := resolved
			batch.accessByIssue[notification.IssueID] = &resolvedCopy
			access = resolved
		}
	} else {
		resolved, err := s.ResolveIssueAccess(ctx, q, notification.IssueID)
		if err != nil {
			var accessError *CollaborationError
			if errors.As(err, &accessError) && (accessError.Code == "not_found" || accessError.Code == "forbidden") {
				return nil
			}
			return err
		}
		access = resolved
	}

	var event db.CollaborationEvent
	if batch != nil {
		ev, ok := batch.eventsBySeq[informationNotificationEventKey{issueID: notification.IssueID, eventSeq: notification.EventSeq}]
		if !ok {
			return nil
		}
		event = ev
	} else {
		var err error
		event, err = q.GetCollaborationInformationNotificationEvent(ctx, db.GetCollaborationInformationNotificationEventParams{IssueID: notification.IssueID, EventSeq: notification.EventSeq})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
	}

	var payload struct {
		HandoffID pgtype.UUID `json:"handoff_id"`
	}
	if event.Kind != notification.Kind || json.Unmarshal(event.Payload, &payload) != nil || !informationUUID(&payload.HandoffID) {
		return nil
	}

	var row db.IssueHandoff
	if batch != nil {
		h, ok := batch.handoffsByKey[informationNotificationHandoffKey{issueID: notification.IssueID, handoffID: payload.HandoffID}]
		if !ok {
			return nil
		}
		row = h
	} else {
		var err error
		row, err = q.GetCollaborationInformationHandoff(ctx, db.GetCollaborationInformationHandoffParams{IssueID: notification.IssueID, HandoffID: payload.HandoffID})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
	}

	if notification.Kind == "information_requested" && row.Purpose != "information" || notification.Kind == "information_returned" && row.Purpose != "information_return" {
		return nil
	}

	if batch != nil && notification.Kind == "information_requested" {
		if !informationUUID(&row.ID) || !row.CreatedAt.Valid || !informationUUID(&row.ActorUserID) || row.PreviousStatus == "" ||
			(row.Resolution != "open" && row.Resolution != "returned" && row.Resolution != "superseded") {
			return nil
		}
		linked := batch.eventsByHandoff[informationNotificationHandoffKey{issueID: row.IssueID, handoffID: row.ID}]
		if len(linked) != 1 || linked[0].Kind != "information_requested" || linked[0].ID != event.ID {
			return nil
		}
	} else {
		item, err := informationHistoryItem(ctx, q, row)
		if err != nil {
			return err
		}
		if item.Provenance.State != "linked" || item.Provenance.EventID != event.ID {
			return nil
		}
	}

	if _, present := fences[notification.IssueID]; !present {
		fence, err := informationHistoryState(ctx, q, access)
		if err != nil {
			return err
		}
		fences[notification.IssueID] = fence
	}
	view.InformationHandoffID = util.UUIDToPtr(row.ID)
	preview := informationNotificationPreview(row.Note)
	if preview != "" {
		view.InformationPreview = &preview
	}
	return nil
}

// Render text only: link destinations, HTML and Markdown punctuation are not previews.
func informationNotificationPreview(note string) string {
	source := []byte(note)
	root := goldmark.DefaultParser().Parse(text.NewReader(source))
	var out strings.Builder
	_ = ast.Walk(root, func(node ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			if node.Type() == ast.TypeBlock {
				out.WriteByte(' ')
			}
			return ast.WalkContinue, nil
		}
		switch value := node.(type) {
		case *ast.Text:
			out.Write(value.Segment.Value(source))
			if value.SoftLineBreak() || value.HardLineBreak() {
				out.WriteByte(' ')
			}
		case *ast.String:
			out.Write(value.Value)
		case *ast.AutoLink:
			out.Write(value.Label(source))
		case *ast.CodeBlock, *ast.FencedCodeBlock:
			for i := 0; i < node.Lines().Len(); i++ {
				line := node.Lines().At(i)
				out.Write(line.Value(source))
			}
		case *ast.RawHTML, *ast.HTMLBlock:
			return ast.WalkSkipChildren, nil
		}
		return ast.WalkContinue, nil
	})
	plain := []rune(strings.Join(strings.Fields(html.UnescapeString(out.String())), " "))
	if len(plain) > 240 {
		return string(plain[:239]) + "…"
	}
	return string(plain)
}
