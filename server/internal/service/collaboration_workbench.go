package service

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/collaboration"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const collaborationWorkbenchSnoozeNoteMaxLen = 200

type CollaborationWorkbenchQuery struct {
	View               string
	Filter             string
	Limit              int
	CursorUpdatedAt    pgtype.Timestamptz
	CursorPinnedAt     pgtype.Timestamptz
	CursorSnoozedUntil pgtype.Timestamptz
	CursorArchivedAt   pgtype.Timestamptz
	CursorID           pgtype.UUID
}

type CollaborationWorkbenchPage struct {
	Items         []db.ListCollaborationWorkbenchRow
	Total         int64
	SnoozedCount  int64
	ArchivedCount int64
	HasMore       bool
}

func (s *CollaborationService) resolveWorkbenchViewer(ctx context.Context) (pgtype.UUID, pgtype.Int8, error) {
	var empty pgtype.UUID
	var expected pgtype.Int8
	principal, ok := collaboration.PrincipalFromContext(ctx)
	if !ok || !principal.Human() {
		return empty, expected, collaborationError(http.StatusForbidden, "forbidden")
	}
	viewer, err := util.ParseUUID(principal.UserID)
	if err != nil {
		return empty, expected, collaborationError(http.StatusForbidden, "forbidden")
	}
	user, err := s.Queries.GetUser(ctx, viewer)
	if errors.Is(err, pgx.ErrNoRows) {
		return empty, expected, collaborationError(http.StatusForbidden, "forbidden")
	}
	if err != nil {
		return empty, expected, err
	}
	if user.DisabledAt.Valid || auth.IsTemporarilyDisabledUser(principal.UserID, user.Email.String) {
		return empty, expected, collaborationError(http.StatusForbidden, "forbidden")
	}
	if auth.PasswordMode() {
		ps, ok := auth.PasswordSessionFromContext(ctx)
		if !ok || ps.UserID != principal.UserID {
			return empty, expected, collaborationError(http.StatusForbidden, "forbidden")
		}
		if _, err := auth.CheckPasswordVersion(ctx, s.Queries, principal.UserID, ps.Version); err != nil {
			return empty, expected, err
		}
		expected = pgtype.Int8{Int64: ps.Version, Valid: true}
	}
	return viewer, expected, nil
}

func (s *CollaborationService) requireWorkbenchParticipant(ctx context.Context, issueID pgtype.UUID) (pgtype.UUID, db.IssueParticipant, error) {
	var zero db.IssueParticipant
	if !issueID.Valid {
		return pgtype.UUID{}, zero, collaborationError(http.StatusBadRequest, "invalid_workbench_request")
	}
	viewer, _, err := s.resolveWorkbenchViewer(ctx)
	if err != nil {
		return pgtype.UUID{}, zero, err
	}
	isCollab, err := s.Queries.IsCollaborationIssue(ctx, issueID)
	if err != nil {
		return pgtype.UUID{}, zero, err
	}
	if !isCollab {
		return pgtype.UUID{}, zero, collaborationError(http.StatusNotFound, "not_found")
	}
	participant, err := s.Queries.GetCollaborationParticipant(ctx, db.GetCollaborationParticipantParams{
		IssueID: issueID,
		UserID:  viewer,
	})
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && participant.RevokedAt.Valid) {
		return pgtype.UUID{}, zero, collaborationError(http.StatusNotFound, "not_found")
	}
	if err != nil {
		return pgtype.UUID{}, zero, err
	}
	return viewer, participant, nil
}

func (s *CollaborationService) ListWorkbench(ctx context.Context, input CollaborationWorkbenchQuery) (CollaborationWorkbenchPage, error) {
	var out CollaborationWorkbenchPage
	if (input.View != "current" && input.View != "participating") || input.Limit < 1 || input.Limit > 100 {
		return out, collaborationError(http.StatusBadRequest, "invalid_workbench_query")
	}
	filter := input.Filter
	if input.View == "current" {
		if filter == "" {
			filter = "active"
		}
		if filter != "active" && filter != "snoozed" && filter != "archived" {
			return out, collaborationError(http.StatusBadRequest, "invalid_workbench_query")
		}
	} else {
		if filter == "" {
			filter = "all"
		}
		if filter != "all" {
			return out, collaborationError(http.StatusBadRequest, "invalid_workbench_query")
		}
	}
	if !input.CursorID.Valid {
		if input.CursorUpdatedAt.Valid || input.CursorPinnedAt.Valid || input.CursorSnoozedUntil.Valid || input.CursorArchivedAt.Valid {
			return out, collaborationError(http.StatusBadRequest, "invalid_cursor")
		}
	} else {
		switch {
		case input.View == "current" && filter == "snoozed":
			if !input.CursorSnoozedUntil.Valid {
				return out, collaborationError(http.StatusBadRequest, "invalid_cursor")
			}
		case input.View == "current" && filter == "archived":
			if !input.CursorArchivedAt.Valid {
				return out, collaborationError(http.StatusBadRequest, "invalid_cursor")
			}
		default:
			if !input.CursorUpdatedAt.Valid {
				return out, collaborationError(http.StatusBadRequest, "invalid_cursor")
			}
		}
	}
	viewer, expected, err := s.resolveWorkbenchViewer(ctx)
	if err != nil {
		return out, err
	}
	rows, err := s.Queries.ListCollaborationWorkbench(ctx, db.ListCollaborationWorkbenchParams{
		ViewerID:           viewer,
		ExpectedAuthVersion: expected,
		ViewKind:           input.View,
		TriageFilter:       filter,
		CursorUpdatedAt:    input.CursorUpdatedAt,
		CursorPinnedAt:     input.CursorPinnedAt,
		CursorSnoozedUntil: input.CursorSnoozedUntil,
		CursorArchivedAt:   input.CursorArchivedAt,
		CursorID:           input.CursorID,
		PageLimit:          int32(input.Limit + 1),
	})
	if err != nil {
		return out, err
	}
	out.Items = make([]db.ListCollaborationWorkbenchRow, 0, input.Limit)
	for _, row := range rows {
		if !row.ViewerActive {
			return CollaborationWorkbenchPage{}, collaborationError(http.StatusForbidden, "forbidden")
		}
		out.Total = row.TotalCount
		out.SnoozedCount = row.SnoozedCount
		out.ArchivedCount = row.ArchivedCount
		if !row.ID.Valid {
			continue
		} // The count row is retained even for an empty page.
		if !row.SourceWorkspaceID.Valid || !row.HandlerUserID.Valid || !row.UpdatedAt.Valid || row.Revision < 1 {
			return CollaborationWorkbenchPage{}, collaborationError(http.StatusServiceUnavailable, "collaboration_unavailable")
		}
		if len(out.Items) == input.Limit {
			out.HasMore = true
			break
		}
		out.Items = append(out.Items, row)
	}
	return out, nil
}

func (s *CollaborationService) SetWorkbenchPin(ctx context.Context, issueID pgtype.UUID, pinned bool) (db.IssueParticipant, error) {
	viewer, participant, err := s.requireWorkbenchParticipant(ctx, issueID)
	if err != nil {
		return db.IssueParticipant{}, err
	}
	if pinned && participant.WorkbenchArchivedAt.Valid {
		return db.IssueParticipant{}, collaborationError(http.StatusConflict, "archived_workbench_issue")
	}
	updated, err := s.Queries.SetCollaborationWorkbenchPin(ctx, db.SetCollaborationWorkbenchPinParams{
		IssueID: issueID,
		UserID:  viewer,
		Pinned:  pinned,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return db.IssueParticipant{}, collaborationError(http.StatusConflict, "archived_workbench_issue")
	}
	return updated, err
}

func (s *CollaborationService) SnoozeWorkbenchIssue(ctx context.Context, issueID pgtype.UUID, until time.Time, note string) (db.IssueParticipant, error) {
	if !until.After(time.Now()) {
		return db.IssueParticipant{}, collaborationError(http.StatusBadRequest, "invalid_snooze_time")
	}
	trimmed := strings.TrimSpace(note)
	if utf8.RuneCountInString(trimmed) > collaborationWorkbenchSnoozeNoteMaxLen {
		return db.IssueParticipant{}, collaborationError(http.StatusBadRequest, "invalid_snooze_note")
	}
	viewer, participant, err := s.requireWorkbenchParticipant(ctx, issueID)
	if err != nil {
		return db.IssueParticipant{}, err
	}
	if participant.WorkbenchArchivedAt.Valid {
		return db.IssueParticipant{}, collaborationError(http.StatusConflict, "archived_workbench_issue")
	}
	updated, err := s.Queries.SnoozeCollaborationWorkbenchIssue(ctx, db.SnoozeCollaborationWorkbenchIssueParams{
		IssueID:      issueID,
		UserID:       viewer,
		SnoozedUntil: pgtype.Timestamptz{Time: until.UTC(), Valid: true},
		SnoozeNote:   trimmed,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return db.IssueParticipant{}, collaborationError(http.StatusConflict, "archived_workbench_issue")
	}
	return updated, err
}

func (s *CollaborationService) UnsnoozeWorkbenchIssue(ctx context.Context, issueID pgtype.UUID) (db.IssueParticipant, error) {
	viewer, participant, err := s.requireWorkbenchParticipant(ctx, issueID)
	if err != nil {
		return db.IssueParticipant{}, err
	}
	if participant.WorkbenchArchivedAt.Valid {
		return db.IssueParticipant{}, collaborationError(http.StatusConflict, "archived_workbench_issue")
	}
	updated, err := s.Queries.UnsnoozeCollaborationWorkbenchIssue(ctx, db.UnsnoozeCollaborationWorkbenchIssueParams{
		IssueID: issueID,
		UserID:  viewer,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return db.IssueParticipant{}, collaborationError(http.StatusConflict, "archived_workbench_issue")
	}
	return updated, err
}

func (s *CollaborationService) SetWorkbenchArchive(ctx context.Context, issueID pgtype.UUID, archived bool) (db.IssueParticipant, error) {
	viewer, _, err := s.requireWorkbenchParticipant(ctx, issueID)
	if err != nil {
		return db.IssueParticipant{}, err
	}
	updated, err := s.Queries.SetCollaborationWorkbenchArchive(ctx, db.SetCollaborationWorkbenchArchiveParams{
		IssueID:  issueID,
		UserID:   viewer,
		Archived: archived,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return db.IssueParticipant{}, collaborationError(http.StatusNotFound, "not_found")
	}
	return updated, err
}
