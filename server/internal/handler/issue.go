package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/admission"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/channelmedia"
	"github.com/multica-ai/multica/server/internal/dispatch"
	"github.com/multica-ai/multica/server/internal/issueguard"
	"github.com/multica-ai/multica/server/internal/issuestatus"
	"github.com/multica-ai/multica/server/internal/iteration"
	"github.com/multica-ai/multica/server/internal/logger"
	obsmetrics "github.com/multica-ai/multica/server/internal/metrics"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/util"
	agentpkg "github.com/multica-ai/multica/server/pkg/agent"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// IssueResponse is the JSON response for an issue.
type IssueResponse struct {
	CompletionReceipt *service.DeliveryCompletionReceipt `json:"completion_receipt,omitempty"`
	Collaboration     *sourceIssueCollaboration          `json:"collaboration,omitempty"`
	AdmissionStatus   string                             `json:"admission_status"`
	ID                string                             `json:"id"`
	WorkspaceID       string                             `json:"workspace_id"`
	Number            int32                              `json:"number"`
	Identifier        string                             `json:"identifier"`
	Title             string                             `json:"title"`
	Description       *string                            `json:"description"`
	Status            string                             `json:"status"`
	// StatusCategory is the canonical status whose platform behavior Status
	// carries — identical to Status for the 7 built-ins, and the inherited
	// category for a custom status. Omitted when the endpoint does not resolve
	// it, so consumers must fall back to Status rather than assume a blank
	// value means "no category". (MUL-6243)
	StatusCategory string `json:"status_category,omitempty"`
	// StatusName is a CUSTOM status's display name, carried beside the key so a
	// consumer that only ever sees `status` is not left holding a bare handle.
	// A key derived from a non-Latin name is opaque by construction
	// (`in_review_2`), and an agent reading an issue has nothing else to match
	// against the status a human named for it.
	//
	// Always emitted, unlike StatusCategory. Empty is a MEANING here — "this is
	// a built-in, localize it from the key" — not the "this endpoint did not
	// resolve it" that an absent status_category signals. Keeping the key
	// present is also what lets TestIssueToMap_KeysMatchIssueResponse see the
	// field at all: with omitempty a built-in fixture hides it from BOTH
	// renderings, and the drift guard goes green on a payload that has drifted.
	// (MUL-6749)
	StatusName    string  `json:"status_name"`
	Priority      string  `json:"priority"`
	AssigneeType  *string `json:"assignee_type"`
	AssigneeID    *string `json:"assignee_id"`
	CreatorType   string  `json:"creator_type"`
	CreatorID     string  `json:"creator_id"`
	ParentIssueID *string `json:"parent_issue_id"`
	ProjectID     *string `json:"project_id"`
	Position      float64 `json:"position"`
	// Stage groups sub-issues under the same parent into ordered barrier
	// groups (null = unstaged). See issue_child_done.go for how a closed
	// stage gates the child-done -> parent wake.
	Stage     *int32  `json:"stage"`
	StartDate *string `json:"start_date"`
	DueDate   *string `json:"due_date"`
	CreatedAt string  `json:"created_at"`
	UpdatedAt string  `json:"updated_at"`
	Revision  int64   `json:"revision"`
	// LastActivityAt is the latest semantic issue activity. It stays nullable
	// while the operator-run historical backfill is incomplete.
	LastActivityAt *string `json:"last_activity_at"`
	// Metadata is the per-issue KV map (see issue_metadata.go). Always emitted
	// (empty object when unset) so frontend code can `issue.metadata[key]`
	// without nil-guarding the parent field.
	Metadata map[string]any `json:"metadata"`
	// Properties is the custom-property value bag keyed by property definition
	// UUID (see property.go). Always emitted, mirroring Metadata.
	Properties  map[string]any          `json:"properties"`
	Reactions   []IssueReactionResponse `json:"reactions,omitempty"`
	Attachments []AttachmentResponse    `json:"attachments,omitempty"`
	// Labels are bulk-attached by list/detail endpoints so the client can render
	// chips without an N+1 round-trip per row. Pointer + omitempty so paths that
	// don't load labels (e.g. UpdateIssue, batch UpdateIssues, the issue:updated
	// WS broadcast) emit no `labels` field at all — the client merge then
	// preserves whatever labels are already in cache. nil pointer = "field
	// absent, do not touch"; non-nil (incl. empty slice) = authoritative list.
	Labels *[]LabelResponse `json:"labels,omitempty"`
	// SourceContext is detail-only. List, board, search, and children responses
	// deliberately omit the potentially large immutable snapshot.
	SourceContext *sourceContextDetailResponse `json:"source_context,omitempty"`

	CurrentIterationID     *string `json:"current_iteration_id"`
	IterationRolloverCount int32   `json:"iteration_rollover_count"`
}

// validIssuePriorities mirrors the CHECK constraint on the issue table. Write
// handlers pre-validate it so callers get a clean 400 with the allowed values
// instead of a database CHECK violation bubbling up as a 500.
var validIssuePriorities = []string{"urgent", "high", "medium", "low", "none"}

// validIssueStatuses is the 7 BUILT-IN status keys. Since MUL-6243 it is no
// longer the set of writable statuses — write paths validate against the
// workspace's catalog via validateIssueStatusKey — and it survives only for the
// issue-table grouping/filtering paths, which key their group descriptors and
// compound cells off a fixed status list.
//
// KNOWN LIMITATION: a custom status is therefore not yet selectable as an
// issue-table group or filter value. That is a self-contained follow-up (the
// table's group descriptors and compound cell keys need to become catalog
// driven); it is scoped out here so this change cannot alter the table view for
// workspaces that have no custom statuses.
var validIssueStatuses = issuestatus.Canonical()

// resolveIssueStatusKey checks a status against the workspace's catalog and
// returns the CANONICAL key to store. This is the application-layer replacement
// for the enum CHECK that migration 337 dropped, so every write path must route
// through it — a missed entrypoint is how an unresolvable key would reach the
// column.
//
// Returning the resolved key (rather than a bare bool) is load-bearing:
// resolution is case- and whitespace-insensitive, so `"  HUMAN_REVIEW "` and
// `"human_review"` both validate. Writing the caller's raw string back would
// then store a value the column's format constraint rejects, turning an input
// the API just accepted into a 500. Callers must persist what this returns.
func (h *Handler) resolveIssueStatusKey(w http.ResponseWriter, r *http.Request, workspaceID pgtype.UUID, status string) (string, bool) {
	key, _, ok := h.resolveIssueStatusKeyKind(w, r, workspaceID, status)
	return key, ok
}

// resolveIssueStatusKeyKind is resolveIssueStatusKey plus whether the target is
// a CUSTOM status. Callers use that to decide whether the write needs the
// shared catalog lock — see runWithIssueStatusGuard.
func (h *Handler) resolveIssueStatusKeyKind(w http.ResponseWriter, r *http.Request, workspaceID pgtype.UUID, status string) (string, bool, bool) {
	entry, err := issuestatus.Resolve(r.Context(), h.Queries, workspaceID, status)
	if err != nil {
		if errors.Is(err, issuestatus.ErrUnknownStatus) {
			// Labels, not bare keys: a derived key says nothing about what the
			// status means, so listing `in_review_2` alone leaves the caller no
			// way to find the one they were told to use. (MUL-6749)
			allowed, listErr := issuestatus.ActiveKeyLabels(r.Context(), h.Queries, workspaceID)
			if listErr != nil || len(allowed) == 0 {
				allowed = issuestatus.Canonical()
			}
			writeError(w, http.StatusBadRequest, fmt.Sprintf(
				"invalid status %q; valid values: %s", status, strings.Join(allowed, ", ")))
			return "", false, false
		}
		slog.Warn("resolve issue status failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to validate status")
		return "", false, false
	}
	return entry.Key, !entry.IsSystem, true
}

// errIssueStatusArchivedRace signals that the target custom status was archived
// between the request's pre-flight validation and the write itself. Callers map
// it to 409: the request was valid when it arrived, and retrying against the
// refreshed catalog is the right remedy.
var errIssueStatusArchivedRace = errors.New("issue status was archived while the write was in flight")

// assertIssueStatusStillActive is the write half of the archive race guard. It
// takes the SHARED catalog lock and RE-RESOLVES the status inside the caller's
// transaction.
//
// The re-resolve is the part that actually closes the race. Handlers resolve a
// status up front, before any transaction, to answer a bad request with a clean
// 400 — but an archive can commit between that pre-flight check and the write.
// Re-checking here, under the lock, means the status is provably active at the
// moment the row is written. ArchiveIssueStatus holds the EXCLUSIVE side around
// retirement, so the two orderings are both covered:
//
//   - archive first: it commits, this re-resolve then fails and the write is
//     rejected, so no new assignment lands on an archived status;
//   - writer first: archive blocks until this transaction commits, then retires
//     the status from future use while the issue keeps its existing assignment.
//
// A built-in status is a no-op: it can never be archived (enforced by
// issue_status_system_not_archivable), so the common path takes no lock and
// pays nothing. (MUL-6243)
func assertIssueStatusStillActive(ctx context.Context, qtx *db.Queries, workspaceID pgtype.UUID, statusKey string) error {
	if statusKey == "" || issuestatus.IsBuiltIn(statusKey) {
		return nil
	}
	// Catalog lock before any row lock, everywhere, so the two write paths
	// cannot deadlock against each other.
	if err := qtx.LockIssueStatusCatalogShared(ctx, workspaceID); err != nil {
		return err
	}
	if _, err := issuestatus.Resolve(ctx, qtx, workspaceID, statusKey); err != nil {
		if errors.Is(err, issuestatus.ErrUnknownStatus) {
			return errIssueStatusArchivedRace
		}
		return err
	}
	return nil
}

// runWithIssueStatusGuard runs an issue write that lands on a custom status
// inside a transaction that re-verifies the status under the shared catalog
// lock (see assertIssueStatusStillActive). A built-in target skips the
// transaction entirely.
func (h *Handler) runWithIssueStatusGuard(ctx context.Context, workspaceID pgtype.UUID, statusKey string, fn func(q *db.Queries) error) error {
	if statusKey == "" || issuestatus.IsBuiltIn(statusKey) {
		return fn(h.Queries)
	}
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	qtx := h.Queries.WithTx(tx)
	if err := assertIssueStatusStillActive(ctx, qtx, workspaceID, statusKey); err != nil {
		return err
	}
	if err := fn(qtx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// writeIssueStatusRaceError renders errIssueStatusArchivedRace as a 409 and
// reports whether it handled the error.
func writeIssueStatusRaceError(w http.ResponseWriter, err error) bool {
	if errors.Is(err, errIssueStatusArchivedRace) {
		writeError(w, http.StatusConflict,
			"the target status was archived while this request was in flight; reload the status list and retry")
		return true
	}
	return false
}

func validateIssueEnum(w http.ResponseWriter, field, value string, allowed []string) bool {
	for _, a := range allowed {
		if value == a {
			return true
		}
	}
	writeError(w, http.StatusBadRequest, fmt.Sprintf("invalid %s %q; valid values: %s", field, value, strings.Join(allowed, ", ")))
	return false
}

// fillStatusCategories resolves status_category for responses whose status is
// CUSTOM. The pure builders below fill it for built-in keys — where key IS the
// category — and leave it empty otherwise, so this is the step that makes the
// field authoritative on every payload a client caches or buckets by.
//
// Uses one Resolver for the whole slice: built-in statuses cost no query, and a
// page full of custom ones costs one catalog read rather than one per row. The
// Resolver includes ARCHIVED statuses, because an issue left on an archived
// status still belongs in its category's column. (MUL-6243)
func (h *Handler) fillStatusCategories(ctx context.Context, wsID pgtype.UUID, resps []IssueResponse) {
	fill := h.newStatusCategoryFiller(ctx, wsID)
	for i := range resps {
		fill(&resps[i])
	}
}

// newStatusCategoryFiller returns a request-scoped filler backed by ONE
// Resolver. Reuse it across every response a request builds: the Resolver reads
// the catalog at most once, so a page of custom-status rows costs one query
// rather than one per row. Creating a filler per row would reintroduce the N+1
// this exists to avoid. (MUL-6243)
func (h *Handler) newStatusCategoryFiller(ctx context.Context, wsID pgtype.UUID) func(*IssueResponse) {
	resolver := issuestatus.NewResolver(wsID)
	return func(resp *IssueResponse) {
		if resp == nil || resp.StatusCategory != "" {
			return
		}
		resp.StatusCategory = resolver.Effective(ctx, h.Queries, resp.Status)
		// Same Resolver, same single catalog read, so the name rides along for
		// free. Built-ins return "" and stay omitted. (MUL-6749)
		resp.StatusName = resolver.Name(ctx, h.Queries, resp.Status)
	}
}

// fillStatusCategory is the single-response form. Only for endpoints that build
// exactly ONE response; anything looping must use newStatusCategoryFiller.
func (h *Handler) fillStatusCategory(ctx context.Context, wsID pgtype.UUID, resp *IssueResponse) {
	h.newStatusCategoryFiller(ctx, wsID)(resp)
}

func issueToResponse(i db.Issue, issuePrefix string) IssueResponse {
	identifier := issuePrefix + "-" + strconv.Itoa(int(i.Number))
	// A built-in status IS its own category, so this costs no catalog lookup and
	// every response carries it. A CUSTOM status is left empty here and filled
	// in by endpoints that resolve the catalog (see the children endpoints'
	// Resolver); consumers fall back on the same rule. (MUL-6243)
	statusCategory := ""
	if issuestatus.IsBuiltIn(i.Status) {
		statusCategory = i.Status
	}
	return IssueResponse{
		AdmissionStatus: i.AdmissionStatus,
		ID:              uuidToString(i.ID),
		WorkspaceID:     uuidToString(i.WorkspaceID),
		Number:          i.Number,
		Identifier:      identifier,
		Title:           i.Title,
		Description:     textToPtr(i.Description),
		Status:          i.Status,
		StatusCategory:  statusCategory,
		Priority:        i.Priority,
		AssigneeType:    textToPtr(i.AssigneeType),
		AssigneeID:      uuidToPtr(i.AssigneeID),
		CreatorType:     i.CreatorType,
		CreatorID:       uuidToString(i.CreatorID),
		ParentIssueID:   uuidToPtr(i.ParentIssueID),
		ProjectID:       uuidToPtr(i.ProjectID),
		Position:        i.Position,
		Stage:           int4ToPtr(i.Stage),
		StartDate:       dateToPtr(i.StartDate),
		DueDate:         dateToPtr(i.DueDate),
		CreatedAt:       timestampToString(i.CreatedAt),
		UpdatedAt:       timestampToString(i.UpdatedAt),
		Revision:        i.Revision,
		LastActivityAt:  timestampToNanoPtr(i.LastActivityAt),
		Metadata:        parseIssueMetadata(i.Metadata),
		Properties:      parseIssueProperties(i.Properties),

		CurrentIterationID:     uuidToPtr(i.CurrentIterationID),
		IterationRolloverCount: i.IterationRolloverCount,
	}
}

// issueListRowToResponse converts a list-query row (no description) to an IssueResponse.
func issueListRowToResponse(i db.ListIssuesRow, issuePrefix string) IssueResponse {
	// Same pure built-in resolution as issueToResponse. (MUL-6243)
	statusCategory := ""
	if issuestatus.IsBuiltIn(i.Status) {
		statusCategory = i.Status
	}
	identifier := issuePrefix + "-" + strconv.Itoa(int(i.Number))
	return IssueResponse{
		AdmissionStatus: i.AdmissionStatus,
		ID:              uuidToString(i.ID),
		WorkspaceID:     uuidToString(i.WorkspaceID),
		Number:          i.Number,
		Identifier:      identifier,
		Title:           i.Title,
		Description:     textToPtr(i.Description),
		Status:          i.Status,
		StatusCategory:  statusCategory,
		Priority:        i.Priority,
		AssigneeType:    textToPtr(i.AssigneeType),
		AssigneeID:      uuidToPtr(i.AssigneeID),
		CreatorType:     i.CreatorType,
		CreatorID:       uuidToString(i.CreatorID),
		ParentIssueID:   uuidToPtr(i.ParentIssueID),
		ProjectID:       uuidToPtr(i.ProjectID),
		Position:        i.Position,
		Stage:           int4ToPtr(i.Stage),
		StartDate:       dateToPtr(i.StartDate),
		DueDate:         dateToPtr(i.DueDate),
		CreatedAt:       timestampToString(i.CreatedAt),
		UpdatedAt:       timestampToString(i.UpdatedAt),
		Revision:        i.Revision,
		LastActivityAt:  timestampToNanoPtr(i.LastActivityAt),
		Metadata:        parseIssueMetadata(i.Metadata),
		Properties:      parseIssueProperties(i.Properties),

		CurrentIterationID:     uuidToPtr(i.CurrentIterationID),
		IterationRolloverCount: i.IterationRolloverCount,
	}
}

// labelsByIssue bulk-loads labels for the given issue IDs and returns a map
// keyed by issue UUID string. On error or empty input, returns an empty map —
// label rendering is non-critical and we'd rather serve issues without labels
// than fail the whole list call.
func (h *Handler) labelsByIssue(ctx context.Context, wsUUID pgtype.UUID, issueIDs []pgtype.UUID) map[string][]LabelResponse {
	out := map[string][]LabelResponse{}
	if len(issueIDs) == 0 {
		return out
	}
	rows, err := h.Queries.ListLabelsForIssues(ctx, db.ListLabelsForIssuesParams{
		IssueIds:    issueIDs,
		WorkspaceID: wsUUID,
	})
	if err != nil {
		slog.Warn("ListLabelsForIssues failed", "error", err)
		return out
	}
	for _, r := range rows {
		issueID := uuidToString(r.IssueID)
		out[issueID] = append(out[issueID], LabelResponse{
			ID:           uuidToString(r.ID),
			WorkspaceID:  uuidToString(r.WorkspaceID),
			ResourceType: r.ResourceType,
			Name:         r.Name,
			Description:  r.Description,
			Color:        r.Color,
			CreatedAt:    timestampToString(r.CreatedAt),
			UpdatedAt:    timestampToString(r.UpdatedAt),
		})
	}
	return out
}

func openIssueRowToResponse(i db.ListOpenIssuesRow, issuePrefix string) IssueResponse {
	// Same pure built-in resolution as issueToResponse. (MUL-6243)
	statusCategory := ""
	if issuestatus.IsBuiltIn(i.Status) {
		statusCategory = i.Status
	}
	identifier := issuePrefix + "-" + strconv.Itoa(int(i.Number))
	return IssueResponse{
		AdmissionStatus: i.AdmissionStatus,
		ID:              uuidToString(i.ID),
		WorkspaceID:     uuidToString(i.WorkspaceID),
		Number:          i.Number,
		Identifier:      identifier,
		Title:           i.Title,
		Description:     textToPtr(i.Description),
		Status:          i.Status,
		StatusCategory:  statusCategory,
		Priority:        i.Priority,
		AssigneeType:    textToPtr(i.AssigneeType),
		AssigneeID:      uuidToPtr(i.AssigneeID),
		CreatorType:     i.CreatorType,
		CreatorID:       uuidToString(i.CreatorID),
		ParentIssueID:   uuidToPtr(i.ParentIssueID),
		ProjectID:       uuidToPtr(i.ProjectID),
		Position:        i.Position,
		Stage:           int4ToPtr(i.Stage),
		StartDate:       dateToPtr(i.StartDate),
		DueDate:         dateToPtr(i.DueDate),
		CreatedAt:       timestampToString(i.CreatedAt),
		UpdatedAt:       timestampToString(i.UpdatedAt),
		Revision:        i.Revision,
		LastActivityAt:  timestampToNanoPtr(i.LastActivityAt),
		Metadata:        parseIssueMetadata(i.Metadata),
		Properties:      parseIssueProperties(i.Properties),

		CurrentIterationID:     uuidToPtr(i.CurrentIterationID),
		IterationRolloverCount: i.IterationRolloverCount,
	}
}

type IssueAssigneeGroupResponse struct {
	ID           string          `json:"id"`
	AssigneeType *string         `json:"assignee_type"`
	AssigneeID   *string         `json:"assignee_id"`
	Issues       []IssueResponse `json:"issues"`
	Total        int64           `json:"total"`
}

type GroupedIssuesResponse struct {
	Groups []IssueAssigneeGroupResponse `json:"groups"`
}

type groupedIssueRow struct {
	db.ListIssuesRow
	GroupTotal int64
}

func assigneeGroupID(assigneeType pgtype.Text, assigneeID pgtype.UUID) string {
	if assigneeType.Valid && assigneeID.Valid {
		return "assignee:" + assigneeType.String + ":" + uuidToString(assigneeID)
	}
	return "assignee:unassigned"
}

// SearchIssueResponse extends IssueResponse with search metadata.
type SearchIssueResponse struct {
	IssueResponse
	MatchSource               string  `json:"match_source"`
	MatchedSnippet            *string `json:"matched_snippet,omitempty"`
	MatchedDescriptionSnippet *string `json:"matched_description_snippet,omitempty"`
	MatchedCommentSnippet     *string `json:"matched_comment_snippet,omitempty"`
}

// extractSnippet extracts a snippet of text around the first occurrence of query.
// Returns up to ~120 runes centered on the match. Uses rune-based slicing to
// avoid splitting multi-byte UTF-8 characters (important for CJK content).
// For multi-word queries, tries phrase match first; if not found, locates the
// earliest occurring individual term and centers the snippet around it.
func extractSnippet(content, query string) string {
	runes := []rune(content)
	lowerRunes := []rune(strings.ToLower(content))
	queryRunes := []rune(strings.ToLower(query))

	idx := findRuneSubstring(lowerRunes, queryRunes)

	// If phrase not found, try individual terms for multi-word queries.
	matchLen := len(queryRunes)
	if idx < 0 {
		terms := strings.Fields(strings.ToLower(query))
		if len(terms) > 1 {
			earliest := -1
			earliestLen := 0
			for _, term := range terms {
				termRunes := []rune(term)
				pos := findRuneSubstring(lowerRunes, termRunes)
				if pos >= 0 && (earliest < 0 || pos < earliest) {
					earliest = pos
					earliestLen = len(termRunes)
				}
			}
			if earliest >= 0 {
				idx = earliest
				matchLen = earliestLen
			}
		}
	}

	if idx < 0 {
		if len(runes) > 120 {
			return string(runes[:120]) + "..."
		}
		return content
	}
	start := idx - 40
	if start < 0 {
		start = 0
	}
	end := idx + matchLen + 80
	if end > len(runes) {
		end = len(runes)
	}
	snippet := string(runes[start:end])
	if start > 0 {
		snippet = "..." + snippet
	}
	if end < len(runes) {
		snippet = snippet + "..."
	}
	return snippet
}

// findRuneSubstring returns the index of needle in haystack, or -1 if not found.
func findRuneSubstring(haystack, needle []rune) int {
	if len(needle) == 0 || len(haystack) < len(needle) {
		return -1
	}
	for i := 0; i <= len(haystack)-len(needle); i++ {
		match := true
		for j := range needle {
			if haystack[i+j] != needle[j] {
				match = false
				break
			}
		}
		if match {
			return i
		}
	}
	return -1
}

// descriptionContains checks if the description text contains the search phrase or all terms.
func descriptionContains(desc pgtype.Text, phrase string, terms []string) bool {
	if !desc.Valid || desc.String == "" {
		return false
	}
	lower := strings.ToLower(desc.String)
	if strings.Contains(lower, strings.ToLower(phrase)) {
		return true
	}
	if len(terms) > 1 {
		for _, t := range terms {
			if !strings.Contains(lower, strings.ToLower(t)) {
				return false
			}
		}
		return true
	}
	return false
}

// escapeLike escapes LIKE special characters (%, _, \) in user input.
func escapeLike(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `%`, `\%`)
	s = strings.ReplaceAll(s, `_`, `\_`)
	return s
}

// splitSearchTerms splits a query into individual search terms, filtering empty strings.
func splitSearchTerms(q string) []string {
	fields := strings.FieldsFunc(q, func(r rune) bool {
		return unicode.IsSpace(r)
	})
	terms := make([]string, 0, len(fields))
	for _, f := range fields {
		if f != "" {
			terms = append(terms, f)
		}
	}
	return terms
}

// identifierNumberRe matches workspace prefixes like "MUL", "3D", or "123".
var identifierNumberRe = regexp.MustCompile(`(?i)^[a-z0-9]{1,10}-(\d+)$`)

// parseQueryNumber extracts an issue number from the query if it looks like
// an identifier (e.g. "MUL-123") or a bare number (e.g. "123").
func parseQueryNumber(q string) (int, bool) {
	q = strings.TrimSpace(q)
	// Check for identifier pattern like "MUL-123"
	if m := identifierNumberRe.FindStringSubmatch(q); m != nil {
		if n, err := strconv.Atoi(m[1]); err == nil && n > 0 {
			return n, true
		}
	}
	// Check for bare number
	if n, err := strconv.Atoi(q); err == nil && n > 0 {
		return n, true
	}
	return 0, false
}

// searchResult holds a raw row from the dynamic search query.
type searchResult struct {
	issue                  db.Issue
	totalCount             int64
	matchSource            string
	matchedCommentContent  string
	collaborationReference bool
}

// buildSearchQuery builds a dynamic SQL query for issue search.
// It uses LOWER(column) LIKE for case-insensitive matching compatible with pg_bigm 1.2 GIN indexes.
// Search patterns are lowercased in Go to avoid redundant LOWER() on the pattern side in SQL.
// LIKE patterns are pre-built in Go (e.g. "%html%") so pg_bigm can extract bigrams from a single parameter value.
func buildSearchQuery(phrase string, terms []string, queryNum int, hasNum bool, includeClosed bool, terminalStatusKeys []string, machine bool) (string, []any) {
	descriptionColumn := "i.description"
	commentAccess := ""
	referenceColumn := "false"
	updatedColumn := "i.updated_at"
	if machine {
		referenceColumn = collaborationReferencePredicate
		descriptionColumn = "CASE WHEN " + referenceColumn + " THEN NULL ELSE i.description END"
		commentAccess = " AND NOT (" + referenceColumn + ")"
		updatedColumn = "CASE WHEN " + referenceColumn + " THEN NULL ELSE i.updated_at END"
	}
	// Lowercase in Go so SQL only needs LOWER() on the column side.
	phrase = strings.ToLower(phrase)
	for i, t := range terms {
		terms[i] = strings.ToLower(t)
	}

	// Parameter index tracker
	argIdx := 1
	args := []any{}
	nextArg := func(val any) string {
		args = append(args, val)
		s := fmt.Sprintf("$%d", argIdx)
		argIdx++
		return s
	}

	escapedPhrase := escapeLike(phrase)
	// $1: exact phrase (for exact title match)
	phraseParam := nextArg(escapedPhrase)
	// $2: "%phrase%" (contains pattern — pre-built for pg_bigm index usage)
	phraseContainsParam := nextArg("%" + escapedPhrase + "%")
	// $3: "phrase%" (starts-with pattern)
	phraseStartsWithParam := nextArg(escapedPhrase + "%")

	wsParam := nextArg(nil) // $4 — workspace_id, will be filled by caller position

	// Build per-term LIKE conditions only for multi-word search.
	var termContainsParams []string
	if len(terms) > 1 {
		for _, t := range terms {
			et := escapeLike(t)
			termContainsParams = append(termContainsParams, nextArg("%"+et+"%"))
		}
	}

	// --- WHERE clause ---
	var whereParts []string

	// Full phrase match: title, description, or comment.
	//
	// The comment EXISTS subquery is deliberately correlated on BOTH
	// c.issue_id = i.id AND c.workspace_id = wsParam. The workspace_id
	// filter is not strictly necessary for correctness (comment.workspace_id
	// is FK-consistent with its issue's workspace), but it is critical for
	// the planner. Without it, Postgres rewrites the correlated EXISTS
	// into a hashed subplan that materializes every comment in the entire
	// `comment` table matching the LIKE — for common tokens like "search"
	// this can be hundreds of thousands of rows, blowing out work_mem into
	// a lossy bitmap and taking 30+ seconds. With the workspace_id
	// constant duplicated into the subquery, the hashed set collapses to
	// this workspace's comments and the plan uses the supporting
	// idx_comment_workspace (migration 135). See MUL-4059 EXPLAIN reports.
	phraseMatch := fmt.Sprintf(
		"(LOWER(i.title) LIKE %s OR LOWER(COALESCE("+descriptionColumn+", '')) LIKE %s OR EXISTS (SELECT 1 FROM comment c WHERE c.issue_id = i.id"+commentAccess+" AND c.workspace_id = %s AND LOWER(c.content) LIKE %s))",
		phraseContainsParam, phraseContainsParam, wsParam, phraseContainsParam,
	)
	whereParts = append(whereParts, phraseMatch)

	// Multi-word AND match (each term must appear somewhere). Same
	// workspace_id-in-subquery contract as above.
	if len(termContainsParams) > 1 {
		var termConditions []string
		for _, tp := range termContainsParams {
			termConditions = append(termConditions, fmt.Sprintf(
				"(LOWER(i.title) LIKE %s OR LOWER(COALESCE("+descriptionColumn+", '')) LIKE %s OR EXISTS (SELECT 1 FROM comment c WHERE c.issue_id = i.id"+commentAccess+" AND c.workspace_id = %s AND LOWER(c.content) LIKE %s))",
				tp, tp, wsParam, tp,
			))
		}
		whereParts = append(whereParts, "("+strings.Join(termConditions, " AND ")+")")
	}

	// Number match
	numParam := ""
	if hasNum {
		numParam = nextArg(queryNum)
		whereParts = append(whereParts, fmt.Sprintf("i.number = %s", numParam))
	}

	whereClause := "(" + strings.Join(whereParts, " OR ") + ")"

	if !includeClosed {
		// Negate only known terminal keys so an unknown legacy key remains
		// searchable instead of disappearing from the default result set.
		terminalStatusesParam := nextArg(terminalStatusKeys)
		if machine {
			whereClause += fmt.Sprintf(" AND (%s OR NOT (i.status = ANY(%s::text[])))", referenceColumn, terminalStatusesParam)
		} else {
			whereClause += fmt.Sprintf(" AND NOT (i.status = ANY(%s::text[]))", terminalStatusesParam)
		}
	}

	// --- ORDER BY clause ---
	// Build ranking CASE with fine-grained tiers.
	var rankCases []string

	// Tier 0: Identifier exact match
	if hasNum {
		rankCases = append(rankCases, fmt.Sprintf("WHEN i.number = %s THEN 0", numParam))
	}

	// Tier 1: Exact title match
	rankCases = append(rankCases, fmt.Sprintf("WHEN LOWER(i.title) = %s THEN 1", phraseParam))

	// Tier 2: Title starts with phrase
	rankCases = append(rankCases, fmt.Sprintf("WHEN LOWER(i.title) LIKE %s THEN 2", phraseStartsWithParam))

	// Tier 3: Title contains phrase
	rankCases = append(rankCases, fmt.Sprintf("WHEN LOWER(i.title) LIKE %s THEN 3", phraseContainsParam))

	// Tier 4: Title matches all words (multi-word only)
	if len(termContainsParams) > 1 {
		var titleTerms []string
		for _, tp := range termContainsParams {
			titleTerms = append(titleTerms, fmt.Sprintf("LOWER(i.title) LIKE %s", tp))
		}
		rankCases = append(rankCases, fmt.Sprintf("WHEN (%s) THEN 4", strings.Join(titleTerms, " AND ")))
	}

	// Tier 5: Description contains phrase
	rankCases = append(rankCases, fmt.Sprintf("WHEN LOWER(COALESCE("+descriptionColumn+", '')) LIKE %s THEN 5", phraseContainsParam))

	// Tier 6: Description matches all words (multi-word only)
	if len(termContainsParams) > 1 {
		var descTerms []string
		for _, tp := range termContainsParams {
			descTerms = append(descTerms, fmt.Sprintf("LOWER(COALESCE("+descriptionColumn+", '')) LIKE %s", tp))
		}
		rankCases = append(rankCases, fmt.Sprintf("WHEN (%s) THEN 6", strings.Join(descTerms, " AND ")))
	}

	// Tier 7: Comment contains phrase. Same workspace_id-in-subquery
	// contract as the WHERE clause; see the phraseMatch comment above.
	rankCases = append(rankCases, fmt.Sprintf("WHEN EXISTS (SELECT 1 FROM comment c WHERE c.issue_id = i.id"+commentAccess+" AND c.workspace_id = %s AND LOWER(c.content) LIKE %s) THEN 7", wsParam, phraseContainsParam))

	// Tier 8: Comment matches all words (multi-word only)
	if len(termContainsParams) > 1 {
		var commentTerms []string
		for _, tp := range termContainsParams {
			commentTerms = append(commentTerms, fmt.Sprintf("LOWER(c.content) LIKE %s", tp))
		}
		rankCases = append(rankCases, fmt.Sprintf("WHEN EXISTS (SELECT 1 FROM comment c WHERE c.issue_id = i.id"+commentAccess+" AND c.workspace_id = %s AND (%s)) THEN 8", wsParam, strings.Join(commentTerms, " AND ")))
	}

	rankExpr := "CASE " + strings.Join(rankCases, " ") + " ELSE 9 END"

	// Status priority: active issues first
	statusRank := `CASE i.status
		WHEN 'in_progress' THEN 0
		WHEN 'in_review' THEN 1
		WHEN 'todo' THEN 2
		WHEN 'blocked' THEN 3
		WHEN 'backlog' THEN 4
		WHEN 'done' THEN 5
		WHEN 'cancelled' THEN 6
		ELSE 7
	END`

	// Cancelled issues are abandoned work. statusRank alone cannot keep them
	// down because it is only a tie-breaker within one relevance tier: a
	// cancelled issue whose title matches the phrase exactly (tier 1) still
	// outranks an in_progress issue that merely contains it (tier 3), and a
	// workspace with many cancelled issues can fill the whole LIMIT window and
	// push live work off the page entirely. So demote cancelled ahead of
	// rankExpr — they sort after every other match and are the first rows the
	// LIMIT drops. Unlike 'done', which is finished work worth referencing,
	// cancelled work was thrown away. The exception is a direct hit: an exact
	// identifier or exact title means the user is targeting that one issue and
	// knows what they asked for.
	//
	// The title half reuses tier 1's predicate verbatim, including its quirk:
	// phraseParam is escapeLike'd, so a title containing _ or % never compares
	// equal and is not treated as a direct hit. Such an issue is still returned
	// by number; keeping the two predicates identical matters more than working
	// around an escaping bug that belongs with tier 1.
	directHitParts := []string{fmt.Sprintf("LOWER(i.title) = %s", phraseParam)}
	if hasNum {
		directHitParts = append(directHitParts, fmt.Sprintf("i.number = %s", numParam))
	}
	cancelledRank := fmt.Sprintf(
		"CASE WHEN i.status = 'cancelled' AND NOT (%s) THEN 1 ELSE 0 END",
		strings.Join(directHitParts, " OR "),
	)

	if machine {
		cancelledRank = "CASE WHEN " + referenceColumn + " THEN 0 ELSE (" + cancelledRank + ") END"
		statusRank = "CASE WHEN " + referenceColumn + " THEN 0 ELSE (" + statusRank + ") END"
	}

	// --- match_source expression ---
	matchSourceExpr := fmt.Sprintf(`CASE
		WHEN LOWER(i.title) LIKE %s THEN 'title'
		WHEN LOWER(COALESCE(`+descriptionColumn+`, '')) LIKE %s THEN 'description'
		ELSE 'comment'
	END`, phraseContainsParam, phraseContainsParam)

	// For multi-word: also check if all terms match in title/description
	if len(termContainsParams) > 1 {
		var titleTerms []string
		var descTerms []string
		for _, tp := range termContainsParams {
			titleTerms = append(titleTerms, fmt.Sprintf("LOWER(i.title) LIKE %s", tp))
			descTerms = append(descTerms, fmt.Sprintf("LOWER(COALESCE("+descriptionColumn+", '')) LIKE %s", tp))
		}
		matchSourceExpr = fmt.Sprintf(`CASE
			WHEN LOWER(i.title) LIKE %s THEN 'title'
			WHEN (%s) THEN 'title'
			WHEN LOWER(COALESCE(`+descriptionColumn+`, '')) LIKE %s THEN 'description'
			WHEN (%s) THEN 'description'
			ELSE 'comment'
		END`,
			phraseContainsParam, strings.Join(titleTerms, " AND "),
			phraseContainsParam, strings.Join(descTerms, " AND "),
		)
	}

	// --- matched_comment_content subquery ---
	// Always return matching comment content regardless of match_source,
	// so frontend can display comment snippet alongside title/description matches.
	// The c.workspace_id filter mirrors the WHERE clause: without it,
	// the planner can pick a global comment scan that ignores workspace
	// scoping.
	commentSubquery := fmt.Sprintf(`COALESCE(
		(SELECT c.content FROM comment c
		 WHERE c.issue_id = i.id`+commentAccess+` AND c.workspace_id = %s AND LOWER(c.content) LIKE %s
		 ORDER BY c.created_at DESC LIMIT 1),
		''
	)`, wsParam, phraseContainsParam)

	if len(termContainsParams) > 1 {
		var commentTerms []string
		for _, tp := range termContainsParams {
			commentTerms = append(commentTerms, fmt.Sprintf("LOWER(c.content) LIKE %s", tp))
		}
		commentSubquery = fmt.Sprintf(`COALESCE(
			(SELECT c.content FROM comment c
			 WHERE c.issue_id = i.id`+commentAccess+` AND c.workspace_id = %s AND (LOWER(c.content) LIKE %s OR (%s))
			 ORDER BY c.created_at DESC LIMIT 1),
			''
		)`, wsParam, phraseContainsParam, strings.Join(commentTerms, " AND "))
	}

	limitParam := nextArg(nil)  // placeholder
	offsetParam := nextArg(nil) // placeholder

	query := fmt.Sprintf(`SELECT i.id, i.workspace_id, i.title, `+descriptionColumn+`, i.status, i.priority,
		i.assignee_type, i.assignee_id, i.creator_type, i.creator_id,
		i.parent_issue_id, i.acceptance_criteria, i.context_refs, i.position,
		i.start_date, i.due_date, i.created_at, i.updated_at, i.last_activity_at, i.number, i.project_id,
		i.revision, i.admission_status, i.current_iteration_id, i.iteration_rollover_count,
		`+referenceColumn+` AS collaboration_reference,
		COUNT(*) OVER() AS total_count,
		%s AS match_source,
		%s AS matched_comment_content
	FROM issue i
	WHERE i.workspace_id = %s AND %s
	ORDER BY %s, %s, %s, `+updatedColumn+` DESC, i.id
	LIMIT %s OFFSET %s`,
		matchSourceExpr,
		commentSubquery,
		wsParam,
		whereClause,
		cancelledRank,
		rankExpr,
		statusRank,
		limitParam,
		offsetParam,
	)

	return query, args
}

func (h *Handler) SearchIssues(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	workspaceID := h.resolveWorkspaceID(r)

	q := r.URL.Query().Get("q")
	if q == "" {
		writeError(w, http.StatusBadRequest, "q parameter is required")
		return
	}

	limit := 20
	offset := 0
	if l := r.URL.Query().Get("limit"); l != "" {
		if v, err := strconv.Atoi(l); err == nil && v > 0 {
			limit = v
		}
	}
	if limit > 50 {
		limit = 50
	}
	if o := r.URL.Query().Get("offset"); o != "" {
		if v, err := strconv.Atoi(o); err == nil && v >= 0 {
			offset = v
		}
	}

	includeClosed := r.URL.Query().Get("include_closed") == "true"

	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	terms := splitSearchTerms(q)
	queryNum, hasNum := parseQueryNumber(q)
	var terminalStatusKeys []string
	if !includeClosed {
		resolvedKeys, err := h.terminalIssueStatusKeys(ctx, wsUUID)
		if err != nil {
			slog.Warn("expand terminal status categories failed", append(logger.RequestAttrs(r), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to resolve status categories")
			return
		}
		terminalStatusKeys = resolvedKeys
	}

	sqlQuery, args := buildSearchQuery(q, terms, queryNum, hasNum, includeClosed, terminalStatusKeys, collaborationMachineRequest(r))
	// Fill placeholder args: $4 = workspace_id, last two = limit, offset
	args[3] = wsUUID
	args[len(args)-2] = limit
	args[len(args)-1] = offset

	var results []searchResult
	err := runSearchQuery(ctx, h.TxStarter, sqlQuery, args, func(rows pgx.Rows) error {
		for rows.Next() {
			var sr searchResult
			if err := rows.Scan(
				&sr.issue.ID,
				&sr.issue.WorkspaceID,
				&sr.issue.Title,
				&sr.issue.Description,
				&sr.issue.Status,
				&sr.issue.Priority,
				&sr.issue.AssigneeType,
				&sr.issue.AssigneeID,
				&sr.issue.CreatorType,
				&sr.issue.CreatorID,
				&sr.issue.ParentIssueID,
				&sr.issue.AcceptanceCriteria,
				&sr.issue.ContextRefs,
				&sr.issue.Position,
				&sr.issue.StartDate,
				&sr.issue.DueDate,
				&sr.issue.CreatedAt,
				&sr.issue.UpdatedAt,
				&sr.issue.LastActivityAt,
				&sr.issue.Number,
				&sr.issue.ProjectID,
				&sr.issue.Revision, &sr.issue.AdmissionStatus,
				&sr.issue.CurrentIterationID, &sr.issue.IterationRolloverCount,
				&sr.collaborationReference,
				&sr.totalCount,
				&sr.matchSource,
				&sr.matchedCommentContent,
			); err != nil {
				return fmt.Errorf("scan: %w", err)
			}
			results = append(results, sr)
		}
		return rows.Err()
	})
	if err != nil {
		// Statement-timeout surfaces as SQLSTATE 57014. Return a 503
		// so the frontend can distinguish a timeout ("try a more
		// specific query") from a generic 500. This is the fail-fast
		// path when GIN search indexes are absent or the database is
		// overloaded; see runSearchQuery header for context.
		if isSearchStatementTimeout(err) {
			slog.Warn("search issues timed out",
				"workspace_id", workspaceID,
				"query", q,
				"timeout", searchStatementTimeout)
			writeError(w, http.StatusServiceUnavailable, "search timed out; please refine your query or try again")
			return
		}
		slog.Warn("search issues failed", "error", err, "workspace_id", workspaceID, "query", q)
		writeError(w, http.StatusInternalServerError, "failed to search issues")
		return
	}

	var total int64
	if len(results) > 0 {
		total = results[0].totalCount
	}

	prefix := h.getIssuePrefix(ctx, wsUUID)
	fillSearch := h.newStatusCategoryFiller(ctx, wsUUID)
	ids := make([]pgtype.UUID, 0, len(results))
	for _, sr := range results {
		if !sr.collaborationReference {
			ids = append(ids, sr.issue.ID)
		}
	}
	collaborations, ok := h.sourceIssueCollaborations(w, r, wsUUID, ids)
	if !ok {
		return
	}
	resp := make([]any, len(results))
	for i, sr := range results {
		if sr.collaborationReference {
			resp[i] = collaborationReferenceResponse(sr.issue.ID, sr.issue.WorkspaceID, sr.issue.Number, sr.issue.Title, prefix)
			continue
		}
		sir := SearchIssueResponse{
			IssueResponse: issueToResponse(sr.issue, prefix),
			MatchSource:   sr.matchSource,
		}
		fillSearch(&sir.IssueResponse)
		sir.Collaboration = collaborations[sir.ID]
		// Always populate comment snippet when a matching comment exists
		if sr.matchedCommentContent != "" {
			snippet := extractSnippet(sr.matchedCommentContent, q)
			sir.MatchedCommentSnippet = &snippet
			// Keep backward compat: also set MatchedSnippet for comment-source matches
			if sr.matchSource == "comment" {
				sir.MatchedSnippet = &snippet
			}
		}
		// Populate description snippet when description matches
		if sr.matchSource == "description" || descriptionContains(sr.issue.Description, q, terms) {
			if sr.issue.Description.Valid && sr.issue.Description.String != "" {
				snippet := extractSnippet(sr.issue.Description.String, q)
				sir.MatchedDescriptionSnippet = &snippet
			}
		}
		resp[i] = sir
	}

	w.Header().Set("X-Total-Count", strconv.FormatInt(total, 10))
	writeJSON(w, http.StatusOK, map[string]any{
		"issues": resp,
		"total":  total,
	})
}

// QueryIssues is the POST twin of ListIssues for filter sets too large for a
// GET request line — the table's agents-working facet can carry hundreds of
// issue ids, and common reverse proxies cap request lines around 8 KB. The
// body is a flat JSON object with EXACTLY the same keys and string encodings
// as ListIssues' query parameters; the handler rebuilds the query string and
// delegates, so the two transports cannot drift.
func (h *Handler) QueryIssues(w http.ResponseWriter, r *http.Request) {
	var params map[string]string
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&params); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	values := make(url.Values, len(params))
	for key, value := range params {
		values.Set(key, value)
	}
	r.URL.RawQuery = values.Encode()
	h.ListIssues(w, r)
}

func (h *Handler) ListIssues(w http.ResponseWriter, r *http.Request) {
	if h.taskCapabilityRead(w, r, (*Handler).ListIssues) {
		return
	}
	ctx := r.Context()
	machine := collaborationMachineRequest(r)
	referenceColumn := "false"
	if machine {
		referenceColumn = collaborationReferencePredicate
	}

	workspaceID := h.resolveWorkspaceID(r)
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}

	// Parse optional filter params. Malformed UUIDs in filters return 400 —
	// silently coercing them to a zero UUID would mask a client bug and let
	// the query return an empty result set (or worse, match a NULL row).
	var priorityFilter pgtype.Text
	if p := r.URL.Query().Get("priority"); p != "" {
		priorityFilter = pgtype.Text{String: p, Valid: true}
	}
	var assigneeFilter pgtype.UUID
	if a := r.URL.Query().Get("assignee_id"); a != "" {
		id, ok := parseUUIDOrBadRequest(w, a, "assignee_id")
		if !ok {
			return
		}
		assigneeFilter = id
	}
	var assigneeIdsFilter []pgtype.UUID
	if ids := r.URL.Query().Get("assignee_ids"); ids != "" {
		for _, raw := range strings.Split(ids, ",") {
			if s := strings.TrimSpace(raw); s != "" {
				id, ok := parseUUIDOrBadRequest(w, s, "assignee_ids")
				if !ok {
					return
				}
				assigneeIdsFilter = append(assigneeIdsFilter, id)
			}
		}
	}
	var creatorFilter pgtype.UUID
	if c := r.URL.Query().Get("creator_id"); c != "" {
		id, ok := parseUUIDOrBadRequest(w, c, "creator_id")
		if !ok {
			return
		}
		creatorFilter = id
	}
	var projectFilter pgtype.UUID
	if p := r.URL.Query().Get("project_id"); p != "" {
		id, ok := parseUUIDOrBadRequest(w, p, "project_id")
		if !ok {
			return
		}
		projectFilter = id
	}
	// involves_user_id widens the assignee filter to surface issues where the
	// user is the indirect assignee (their owned agent, or a squad they belong
	// to / lead / have an agent inside). Direct member-assignment is excluded
	// by design — that is the meaning of `assignee_id` (tab 1), and tab 3 must
	// be disjoint from tab 1.
	var involvesUserFilter pgtype.UUID
	if u := r.URL.Query().Get("involves_user_id"); u != "" {
		id, ok := parseUUIDOrBadRequest(w, u, "involves_user_id")
		if !ok {
			return
		}
		involvesUserFilter = id
	}

	metadataFilter, ok := parseMetadataFilterParam(w, r.URL.Query().Get("metadata"))
	if !ok {
		return
	}
	propertiesFilter, ok := parsePropertiesFilterParam(w, r.URL.Query().Get("properties"))
	if !ok {
		return
	}
	dateFilter, ok := parseIssueDateFilter(w, r.URL.Query())
	if !ok {
		return
	}

	// open_only=true returns all non-done/cancelled issues (no limit).
	if r.URL.Query().Get("open_only") == "true" {
		// Serialize the parsed AND-of-ORs groups into the single jsonb param
		// the static query unrolls (see properties_filter in ListOpenIssues).
		var openPropertiesFilter []byte
		if len(propertiesFilter) > 0 {
			marshaled, marshalErr := json.Marshal(propertiesFilter)
			if marshalErr != nil {
				writeError(w, http.StatusInternalServerError, "failed to list issues")
				return
			}
			openPropertiesFilter = marshaled
		}
		terminalStatusKeys, err := h.terminalIssueStatusKeys(ctx, wsUUID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to resolve status categories")
			return
		}
		issues, err := h.Queries.ListOpenIssues(ctx, db.ListOpenIssuesParams{
			WorkspaceID:           wsUUID,
			MachinePrincipal:      machine,
			ExternalCollaborators: r.URL.Query().Get("external_collaborators") == "true",
			TerminalStatusKeys:    terminalStatusKeys,
			Priority:              priorityFilter,
			AssigneeID:            assigneeFilter,
			AssigneeIds:           assigneeIdsFilter,
			CreatorID:             creatorFilter,
			ProjectID:             projectFilter,
			InvolvesUserID:        involvesUserFilter,
			MetadataFilter:        metadataFilter,
			PropertiesFilter:      openPropertiesFilter,
		})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to list issues")
			return
		}

		prefix := h.getIssuePrefix(ctx, wsUUID)
		ids := make([]pgtype.UUID, 0, len(issues))
		for _, issue := range issues {
			if !issue.CollaborationReference {
				ids = append(ids, issue.ID)
			}
		}
		labelsMap := h.labelsByIssue(ctx, wsUUID, ids)
		collaborations, ok := h.sourceIssueCollaborations(w, r, wsUUID, ids)
		if !ok {
			return
		}
		fillOpen := h.newStatusCategoryFiller(ctx, wsUUID)
		resp := make([]any, len(issues))
		for i, issue := range issues {
			if issue.CollaborationReference {
				resp[i] = collaborationReferenceResponse(issue.ID, issue.WorkspaceID, issue.Number, issue.Title, prefix)
				continue
			}
			item := openIssueRowToResponse(issue, prefix)
			item.Collaboration = collaborations[item.ID]
			fillOpen(&item)
			labels := labelsMap[item.ID]
			if labels == nil {
				labels = []LabelResponse{}
			}
			item.Labels = &labels
			resp[i] = item
		}

		writeJSON(w, http.StatusOK, map[string]any{
			"issues": resp,
			"total":  len(resp),
		})
		return
	}

	limit := 100
	offset := 0
	if l := r.URL.Query().Get("limit"); l != "" {
		if v, err := strconv.Atoi(l); err == nil && v > 0 {
			limit = v
		}
	}
	if limit > 100 {
		limit = 100
	}
	if o := r.URL.Query().Get("offset"); o != "" {
		if v, err := strconv.Atoi(o); err == nil && v >= 0 {
			offset = v
		}
	}

	statusesFilter := splitCommaParam(r.URL.Query().Get("statuses"))
	if len(statusesFilter) == 0 {
		statusesFilter = splitCommaParam(r.URL.Query().Get("status"))
	}
	// status_category filters by BEHAVIOR rather than by exact key, so one
	// board column can hold a category's canonical status plus every custom
	// status that inherits it. Without this the board would need one column —
	// and one request — per status. (MUL-6243)
	statusCategoriesFilter := splitCommaParam(r.URL.Query().Get("status_categories"))
	if len(statusCategoriesFilter) == 0 {
		statusCategoriesFilter = splitCommaParam(r.URL.Query().Get("status_category"))
	}
	prioritiesFilter := splitCommaParam(r.URL.Query().Get("priorities"))
	if len(prioritiesFilter) == 0 {
		prioritiesFilter = splitCommaParam(r.URL.Query().Get("priority"))
	}

	// assignee_types narrows the list to issues assigned to the given actor
	// kinds (member / agent / squad). Mirrors the same param on
	// ListGroupedIssues so the workspace Members/Agents tabs can filter
	// server-side instead of post-filtering loaded pages on the client.
	assigneeTypesFilter := splitCommaParam(r.URL.Query().Get("assignee_types"))
	for _, assigneeType := range assigneeTypesFilter {
		if !isIssueActorType(assigneeType) {
			writeError(w, http.StatusBadRequest, "invalid assignee_types")
			return
		}
	}

	// scheduled=true restricts the result to issues that have at least one of
	// start_date / due_date set. Used by the Project Gantt view, which only
	// renders schedulable rows and shouldn't pay for the full project list.
	var scheduledFilter pgtype.Bool
	if r.URL.Query().Get("scheduled") == "true" {
		scheduledFilter = pgtype.Bool{Bool: true, Valid: true}
	}

	// Parse sort and direction params for dynamic ORDER BY.
	// Manual sort (position) is always ASC — direction is ignored because
	// the user defines order through drag-and-drop, reversing it has no
	// product meaning.
	sortCol := "position"
	sortIsExpr := false
	sortIsProperty := false
	if s := r.URL.Query().Get("sort"); s != "" {
		switch s {
		case "position", "title", "created_at", "updated_at", "start_date", "due_date":
			sortCol = s
		case "last_activity":
			sortCol = "last_activity_at"
		case "status":
			sortCol = "CASE i.status WHEN 'backlog' THEN 0 WHEN 'todo' THEN 1 WHEN 'in_progress' THEN 2 WHEN 'in_review' THEN 3 WHEN 'done' THEN 4 WHEN 'blocked' THEN 5 WHEN 'cancelled' THEN 6 ELSE 7 END"
			sortIsExpr = true
		case "priority":
			sortCol = "CASE i.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END"
			sortIsExpr = true
		default:
			// property:<definitionId> sorts by the custom-property value
			// (typed expression); unknown/archived definitions degrade to
			// position order instead of erroring stale clients.
			expr, handled, sortErr := h.propertySortExpr(r, workspaceID, s)
			if !handled {
				writeError(w, http.StatusBadRequest, "invalid sort value")
				return
			}
			if sortErr != nil {
				if sortErr.Error() == "invalid sort value" || sortErr.Error() == "invalid workspace id" {
					writeError(w, http.StatusBadRequest, sortErr.Error())
					return
				}
				slog.Warn("propertySortExpr failed", append(logger.RequestAttrs(r), "error", sortErr)...)
				writeError(w, http.StatusInternalServerError, "failed to resolve sort")
				return
			}
			if expr != "" {
				sortCol = expr
				sortIsExpr = true
				sortIsProperty = true
			}
		}
	}
	sortDir := "ASC"
	if sortCol == "last_activity_at" {
		sortDir = "DESC"
	}
	if sortCol != "position" {
		if d := r.URL.Query().Get("direction"); d != "" {
			switch strings.ToLower(d) {
			case "asc":
				sortDir = "ASC"
			case "desc":
				sortDir = "DESC"
			default:
				writeError(w, http.StatusBadRequest, "invalid direction value")
				return
			}
		}
	}

	// Build dynamic SQL — same approach as ListGroupedIssues.
	where := []string{"i.workspace_id = $1", "i.admission_status IN ('not_required', 'accepted')"}
	if r.URL.Query().Get("external_collaborators") == "true" {
		where = append(where, externalCollaboratorsPredicate)
	}
	if machine && !collaborationReferenceFiltersAllowed(r) {
		where = append(where, "NOT ("+collaborationReferencePredicate+")")
	}
	args := []any{wsUUID}
	addArg := func(v any) string {
		args = append(args, v)
		return "$" + strconv.Itoa(len(args))
	}

	if len(statusCategoriesFilter) > 0 {
		// Expanded to concrete status keys rather than filtered through
		// issue_effective_status(): wrapping the column in a function makes the
		// (workspace_id, status) index unusable and turns a two-page index read
		// into a full workspace scan. (MUL-6243)
		keys, err := issuestatus.ExpandCategories(r.Context(), h.Queries, wsUUID, statusCategoriesFilter)
		if err != nil {
			slog.Warn("expand status categories failed", append(logger.RequestAttrs(r), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to resolve status categories")
			return
		}
		where = append(where, fmt.Sprintf("i.status = ANY(%s::text[])", addArg(keys)))
	}
	if len(statusesFilter) > 0 {
		where = append(where, fmt.Sprintf("i.status = ANY(%s::text[])", addArg(statusesFilter)))
	}
	if len(prioritiesFilter) > 0 {
		where = append(where, fmt.Sprintf("i.priority = ANY(%s::text[])", addArg(prioritiesFilter)))
	}
	if assigneeFilter.Valid {
		where = append(where, fmt.Sprintf("i.assignee_id = %s::uuid", addArg(assigneeFilter)))
	}
	if len(assigneeIdsFilter) > 0 {
		where = append(where, fmt.Sprintf("i.assignee_id = ANY(%s::uuid[])", addArg(assigneeIdsFilter)))
	}
	if len(assigneeTypesFilter) > 0 {
		where = append(where, fmt.Sprintf("i.assignee_type = ANY(%s::text[])", addArg(assigneeTypesFilter)))
	}
	if creatorFilter.Valid {
		where = append(where, fmt.Sprintf("i.creator_id = %s::uuid", addArg(creatorFilter)))
	}
	if projectFilter.Valid {
		where = append(where, fmt.Sprintf("i.project_id = %s::uuid", addArg(projectFilter)))
	}

	// Table facets must be part of the server window. Applying them after
	// LIMIT/OFFSET hides matches that live on later pages and makes `total`
	// disagree with the rows the user sees/exports.
	assigneeFilters, ok := parseActorFilterList(w, r.URL.Query().Get("assignee_filters"), "assignee_filters")
	if !ok {
		return
	}
	includeNoAssignee := r.URL.Query().Get("include_no_assignee") == "true"
	if len(assigneeFilters) > 0 || includeNoAssignee {
		ors := make([]string, 0, len(assigneeFilters)+1)
		for _, filter := range assigneeFilters {
			ors = append(ors, fmt.Sprintf(
				"(i.assignee_type = %s::text AND i.assignee_id = %s::uuid)",
				addArg(filter.actorType),
				addArg(filter.actorID),
			))
		}
		if includeNoAssignee {
			ors = append(ors, "(i.assignee_type IS NULL AND i.assignee_id IS NULL)")
		}
		where = append(where, "("+strings.Join(ors, " OR ")+")")
	}

	creatorFilters, ok := parseActorFilterList(w, r.URL.Query().Get("creator_filters"), "creator_filters")
	if !ok {
		return
	}
	if len(creatorFilters) > 0 {
		ors := make([]string, 0, len(creatorFilters))
		for _, filter := range creatorFilters {
			ors = append(ors, fmt.Sprintf(
				"(i.creator_type = %s::text AND i.creator_id = %s::uuid)",
				addArg(filter.actorType),
				addArg(filter.actorID),
			))
		}
		where = append(where, "("+strings.Join(ors, " OR ")+")")
	}

	projectIDs, ok := parseUUIDParamList(w, r.URL.Query().Get("project_ids"), "project_ids")
	if !ok {
		return
	}
	includeNoProject := r.URL.Query().Get("include_no_project") == "true"
	if len(projectIDs) > 0 || includeNoProject {
		ors := make([]string, 0, 2)
		if len(projectIDs) > 0 {
			ors = append(ors, fmt.Sprintf("i.project_id = ANY(%s::uuid[])", addArg(projectIDs)))
		}
		if includeNoProject {
			ors = append(ors, "i.project_id IS NULL")
		}
		where = append(where, "("+strings.Join(ors, " OR ")+")")
	}
	// Iteration ids and unplanned work form one OR facet, so a scope can include
	// both selected iteration members and tasks that are not assigned to one.
	// Presence with an empty iteration_ids value remains meaningful: without
	// include_no_iteration it matches no rows. Like the other facets it is
	// ignored by the open_only path above.
	iterationIDs, ok := parseUUIDParamList(w, r.URL.Query().Get("iteration_ids"), "iteration_ids")
	if !ok {
		return
	}
	includeNoIteration := r.URL.Query().Get("include_no_iteration") == "true"
	if r.URL.Query().Has("iteration_ids") || includeNoIteration {
		ors := make([]string, 0, len(iterationIDs)+1)
		if len(iterationIDs) > 0 {
			ors = append(ors, fmt.Sprintf("i.current_iteration_id = ANY(%s::uuid[])", addArg(iterationIDs)))
		}
		if includeNoIteration {
			ors = append(ors, "i.current_iteration_id IS NULL")
		}
		if len(ors) == 0 {
			where = append(where, "FALSE")
		} else {
			where = append(where, "("+strings.Join(ors, " OR ")+")")
		}
	}

	labelIDs, ok := parseUUIDParamList(w, r.URL.Query().Get("label_ids"), "label_ids")
	if !ok {
		return
	}
	if len(labelIDs) > 0 {
		where = append(where, fmt.Sprintf(
			"EXISTS (SELECT 1 FROM issue_to_label itl WHERE itl.issue_id = i.id AND itl.label_id = ANY(%s::uuid[]))",
			addArg(labelIDs),
		))
	}
	// ids restricts the window to an explicit id set (the table's
	// agents-working facet sends the live running-issue ids). Presence with an
	// EMPTY list is meaningful — it must yield an empty window, not degrade to
	// the unrestricted one, so gate on Has() rather than the parsed length.
	if r.URL.Query().Has("ids") {
		idsFilter, ok := parseUUIDParamList(w, r.URL.Query().Get("ids"), "ids")
		if !ok {
			return
		}
		if idsFilter == nil {
			idsFilter = []pgtype.UUID{}
		}
		where = append(where, fmt.Sprintf("i.id = ANY(%s::uuid[])", addArg(idsFilter)))
	}
	if r.URL.Query().Get("top_level_only") == "true" {
		where = append(where, "i.parent_issue_id IS NULL")
	}
	searchQuery := r.URL.Query().Get("q")
	searchPrefix := ""
	if strings.TrimSpace(searchQuery) != "" {
		workspace, err := h.Queries.GetWorkspace(ctx, wsUUID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to resolve issue identifiers")
			return
		}
		searchPrefix = issuePrefixForWorkspace(workspace)
	}
	where = appendIssueTableSearchFilter(where, addArg, searchQuery, searchPrefix)
	if scheduledFilter.Valid {
		where = append(where, "(i.start_date IS NOT NULL OR i.due_date IS NOT NULL)")
	}
	if metadataFilter != nil {
		where = append(where, fmt.Sprintf("i.metadata @> %s::jsonb", addArg(string(metadataFilter))))
	}
	if propertiesFilter != nil {
		where = append(where, propertiesFilterPredicate(propertiesFilter, addArg))
	}
	where = appendIssueDateFilter(where, addArg, dateFilter)
	if involvesUserFilter.Valid {
		ref := addArg(involvesUserFilter)
		where = append(where, fmt.Sprintf(`(
    (i.assignee_type = 'agent' AND i.assignee_id IN (
       SELECT a.id FROM agent a
        WHERE a.workspace_id = $1
          AND a.owner_id     = %[1]s::uuid
    ))
    OR (i.assignee_type = 'squad' AND i.assignee_id IN (
       SELECT sm.squad_id
         FROM squad_member sm
         JOIN squad s ON s.id = sm.squad_id
        WHERE s.workspace_id = $1
          AND sm.member_type = 'member'
          AND sm.member_id   = %[1]s::uuid
       UNION
       SELECT s.id
         FROM squad s
         JOIN agent a ON a.id = s.leader_id
        WHERE s.workspace_id = $1
          AND a.workspace_id = $1
          AND a.owner_id     = %[1]s::uuid
       UNION
       SELECT sm.squad_id
         FROM squad_member sm
         JOIN squad s ON s.id = sm.squad_id
         JOIN agent a ON a.id = sm.member_id
        WHERE s.workspace_id = $1
          AND sm.member_type = 'agent'
          AND a.workspace_id = $1
          AND a.owner_id     = %[1]s::uuid
    ))
)`, ref))
	}

	whereSql := strings.Join(where, " AND ")

	// Build ORDER BY clause.
	orderBy := sortCol
	if !sortIsExpr {
		orderBy = "i." + sortCol
	}
	if machine && sortCol != "title" {
		orderBy = "CASE WHEN " + collaborationReferencePredicate + " THEN NULL ELSE (" + orderBy + ") END"
	}
	orderBy += " " + sortDir
	if sortCol == "start_date" || sortCol == "due_date" || sortCol == "last_activity_at" || sortIsProperty {
		// Property values are sparse: issues without one sort last in both
		// directions (mirrors the client comparator).
		orderBy += " NULLS LAST"
	}
	// created_at alone is not unique (bulk imports share timestamps); without
	// a unique final key the database may reorder ties between two
	// LIMIT/OFFSET requests, duplicating or dropping rows at page boundaries.
	if sortCol == "last_activity_at" {
		orderBy += ", i.id DESC"
	} else {
		if machine {
			orderBy += ", CASE WHEN " + collaborationReferencePredicate + " THEN NULL ELSE i.created_at END DESC, i.id DESC"
		} else {
			orderBy += ", i.created_at DESC, i.id DESC"
		}
	}

	offsetRef := addArg(int64(offset))
	limitRef := addArg(int64(limit))

	query := fmt.Sprintf(`SELECT i.id, i.workspace_id, i.title, i.description, i.status, i.priority,
       i.assignee_type, i.assignee_id, i.creator_type, i.creator_id,
       i.parent_issue_id, i.position, i.start_date, i.due_date, i.created_at, i.updated_at, i.last_activity_at, i.number, i.project_id, i.metadata, i.stage, i.properties,
	   i.revision, i.admission_status, i.current_iteration_id, i.iteration_rollover_count,
       `+referenceColumn+` AS collaboration_reference
FROM issue i
WHERE %s
ORDER BY %s
LIMIT %s OFFSET %s`, whereSql, orderBy, limitRef, offsetRef)

	rows, err := h.DB.Query(ctx, query, args...)
	if err != nil {
		slog.Warn("ListIssues query failed", "error", err)
		writeError(w, http.StatusInternalServerError, "failed to list issues")
		return
	}
	defer rows.Close()

	var issues []db.ListIssuesRow
	var references []bool
	for rows.Next() {
		var row db.ListIssuesRow
		var reference bool
		if err := rows.Scan(
			&row.ID,
			&row.WorkspaceID,
			&row.Title,
			&row.Description,
			&row.Status,
			&row.Priority,
			&row.AssigneeType,
			&row.AssigneeID,
			&row.CreatorType,
			&row.CreatorID,
			&row.ParentIssueID,
			&row.Position,
			&row.StartDate,
			&row.DueDate,
			&row.CreatedAt,
			&row.UpdatedAt,
			&row.LastActivityAt,
			&row.Number,
			&row.ProjectID,
			&row.Metadata,
			&row.Stage,
			&row.Properties,
			&row.Revision, &row.AdmissionStatus,
			&row.CurrentIterationID, &row.IterationRolloverCount,
			&reference,
		); err != nil {
			slog.Warn("ListIssues scan failed", "error", err)
			writeError(w, http.StatusInternalServerError, "failed to list issues")
			return
		}
		issues = append(issues, row)
		references = append(references, reference)
	}
	if err := rows.Err(); err != nil {
		slog.Warn("ListIssues rows failed", "error", err)
		writeError(w, http.StatusInternalServerError, "failed to list issues")
		return
	}

	// Get the true total count for pagination awareness.
	countQuery := fmt.Sprintf(`SELECT COUNT(*) FROM issue i WHERE %s`, whereSql)
	// Count query uses the same args minus the OFFSET and LIMIT params (last two added).
	countArgs := args[:len(args)-2]
	var total int64
	if err := h.DB.QueryRow(ctx, countQuery, countArgs...).Scan(&total); err != nil {
		total = int64(len(issues))
	}

	prefix := searchPrefix
	if prefix == "" {
		prefix = h.getIssuePrefix(ctx, wsUUID)
	}
	ids := make([]pgtype.UUID, 0, len(issues))
	for i, issue := range issues {
		if !references[i] {
			ids = append(ids, issue.ID)
		}
	}
	labelsMap := h.labelsByIssue(ctx, wsUUID, ids)
	collaborations, ok := h.sourceIssueCollaborations(w, r, wsUUID, ids)
	if !ok {
		return
	}
	resp := make([]any, len(issues))
	fill := h.newStatusCategoryFiller(ctx, wsUUID)
	for i, issue := range issues {
		if references[i] {
			resp[i] = collaborationReferenceResponse(issue.ID, issue.WorkspaceID, issue.Number, issue.Title, prefix)
			continue
		}
		item := issueListRowToResponse(issue, prefix)
		item.Collaboration = collaborations[item.ID]
		fill(&item)
		labels := labelsMap[item.ID]
		if labels == nil {
			labels = []LabelResponse{}
		}
		item.Labels = &labels
		resp[i] = item
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"issues": resp,
		"total":  total,
	})
}

type issueActorFilter struct {
	actorType string
	actorID   pgtype.UUID
}

type issueDateFilter struct {
	column string
	start  time.Time
	end    time.Time
}

func parseIssueDateFilter(w http.ResponseWriter, values url.Values) (*issueDateFilter, bool) {
	field := strings.TrimSpace(values.Get("date_field"))
	startRaw := strings.TrimSpace(values.Get("date_start"))
	endRaw := strings.TrimSpace(values.Get("date_end"))
	if field == "" && startRaw == "" && endRaw == "" {
		return nil, true
	}
	if field == "" || startRaw == "" || endRaw == "" {
		writeError(w, http.StatusBadRequest, "date_field, date_start, and date_end are required together")
		return nil, false
	}

	column := ""
	switch field {
	case "created_at":
		column = "created_at"
	case "updated_at":
		column = "updated_at"
	default:
		writeError(w, http.StatusBadRequest, "invalid date_field")
		return nil, false
	}

	start, err := time.Parse(time.RFC3339Nano, startRaw)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid date_start")
		return nil, false
	}
	end, err := time.Parse(time.RFC3339Nano, endRaw)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid date_end")
		return nil, false
	}
	if !start.Before(end) {
		writeError(w, http.StatusBadRequest, "date_start must be before date_end")
		return nil, false
	}

	return &issueDateFilter{column: column, start: start, end: end}, true
}

func appendIssueDateFilter(where []string, addArg func(any) string, filter *issueDateFilter) []string {
	if filter == nil {
		return where
	}
	startRef := addArg(filter.start)
	endRef := addArg(filter.end)
	return append(where, fmt.Sprintf(
		"i.%s >= %s AND i.%s < %s",
		filter.column,
		startRef,
		filter.column,
		endRef,
	))
}

// appendIssueTableSearchFilter adds a quick identity search to the ordinary
// ListIssues window. Unlike the ranked global search endpoint, this predicate
// preserves the table's active filters, explicit sort, total, and pagination.
// Every word must appear in the title; identifier fragments match the same
// effective prefix and number shown in issue responses.
func appendIssueTableSearchFilter(where []string, addArg func(any) string, raw, prefix string) []string {
	query := strings.TrimSpace(raw)
	if query == "" {
		return where
	}

	words := splitSearchTerms(strings.ToLower(query))
	ors := make([]string, 0, 2)
	if len(words) > 0 {
		titleMatches := make([]string, 0, len(words))
		for _, word := range words {
			pattern := "%" + escapeLike(word) + "%"
			titleMatches = append(titleMatches, fmt.Sprintf("LOWER(i.title) LIKE %s", addArg(pattern)))
		}
		ors = append(ors, "("+strings.Join(titleMatches, " AND ")+")")
	}
	ors = append(ors, fmt.Sprintf(
		"(%s::text || '-' || i.number::text) LIKE %s",
		addArg(strings.ToLower(prefix)),
		addArg("%"+escapeLike(strings.ToLower(query))+"%"),
	))
	return append(where, "("+strings.Join(ors, " OR ")+")")
}

func splitCommaParam(raw string) []string {
	if raw == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func isIssueActorType(s string) bool {
	return s == "member" || s == "agent" || s == "squad"
}

func parseUUIDParamList(w http.ResponseWriter, raw, fieldName string) ([]pgtype.UUID, bool) {
	parts := splitCommaParam(raw)
	if len(parts) == 0 {
		return nil, true
	}
	ids := make([]pgtype.UUID, 0, len(parts))
	for _, part := range parts {
		id, ok := parseUUIDOrBadRequest(w, part, fieldName)
		if !ok {
			return nil, false
		}
		ids = append(ids, id)
	}
	return ids, true
}

func parseActorFilterList(w http.ResponseWriter, raw, fieldName string) ([]issueActorFilter, bool) {
	parts := splitCommaParam(raw)
	if len(parts) == 0 {
		return nil, true
	}
	filters := make([]issueActorFilter, 0, len(parts))
	for _, part := range parts {
		pieces := strings.SplitN(part, ":", 2)
		if len(pieces) != 2 || !isIssueActorType(pieces[0]) || strings.TrimSpace(pieces[1]) == "" {
			writeError(w, http.StatusBadRequest, "invalid "+fieldName)
			return nil, false
		}
		id, ok := parseUUIDOrBadRequest(w, strings.TrimSpace(pieces[1]), fieldName)
		if !ok {
			return nil, false
		}
		filters = append(filters, issueActorFilter{
			actorType: pieces[0],
			actorID:   id,
		})
	}
	return filters, true
}

func (h *Handler) ListGroupedIssues(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if h.DB == nil {
		writeError(w, http.StatusInternalServerError, "database is unavailable")
		return
	}

	groupBy := r.URL.Query().Get("group_by")
	if groupBy == "" {
		groupBy = "assignee"
	}
	if groupBy != "assignee" {
		writeError(w, http.StatusBadRequest, "unsupported group_by")
		return
	}

	workspaceID := h.resolveWorkspaceID(r)
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}

	limit := 50
	offset := 0
	if l := r.URL.Query().Get("limit"); l != "" {
		if v, err := strconv.Atoi(l); err == nil && v > 0 {
			limit = v
		}
	}
	if limit > 100 {
		limit = 100
	}
	if o := r.URL.Query().Get("offset"); o != "" {
		if v, err := strconv.Atoi(o); err == nil && v > 0 {
			offset = v
		}
	}

	where := []string{"i.workspace_id = $1", "i.admission_status IN ('not_required', 'accepted')"}
	if r.URL.Query().Get("external_collaborators") == "true" {
		where = append(where, externalCollaboratorsPredicate)
	}
	if collaborationMachineRequest(r) {
		// Group dimensions and totals are private to the collaboration.
		where = append(where, "NOT ("+collaborationReferencePredicate+")")
	}
	args := []any{wsUUID}
	addArg := func(v any) string {
		args = append(args, v)
		return "$" + strconv.Itoa(len(args))
	}

	statuses := splitCommaParam(r.URL.Query().Get("statuses"))
	if len(statuses) == 0 {
		statuses = splitCommaParam(r.URL.Query().Get("status"))
	}
	if len(statuses) > 0 {
		where = append(where, fmt.Sprintf("i.status = ANY(%s::text[])", addArg(statuses)))
	}
	// See ListIssues: category filtering is what lets the board keep a fixed
	// column count as a workspace adds custom statuses. (MUL-6243)
	statusCategories := splitCommaParam(r.URL.Query().Get("status_categories"))
	if len(statusCategories) == 0 {
		statusCategories = splitCommaParam(r.URL.Query().Get("status_category"))
	}
	if len(statusCategories) > 0 {
		// See ListIssues: expanded to keys so the (workspace_id, status) index
		// still drives the scan. (MUL-6243)
		keys, err := issuestatus.ExpandCategories(r.Context(), h.Queries, wsUUID, statusCategories)
		if err != nil {
			slog.Warn("expand status categories failed", append(logger.RequestAttrs(r), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to resolve status categories")
			return
		}
		where = append(where, fmt.Sprintf("i.status = ANY(%s::text[])", addArg(keys)))
	}

	priorities := splitCommaParam(r.URL.Query().Get("priorities"))
	if len(priorities) == 0 {
		priorities = splitCommaParam(r.URL.Query().Get("priority"))
	}
	if len(priorities) > 0 {
		where = append(where, fmt.Sprintf("i.priority = ANY(%s::text[])", addArg(priorities)))
	}

	assigneeTypes := splitCommaParam(r.URL.Query().Get("assignee_types"))
	if len(assigneeTypes) > 0 {
		for _, assigneeType := range assigneeTypes {
			if !isIssueActorType(assigneeType) {
				writeError(w, http.StatusBadRequest, "invalid assignee_types")
				return
			}
		}
		where = append(where, fmt.Sprintf("i.assignee_type = ANY(%s::text[])", addArg(assigneeTypes)))
	}

	if raw := r.URL.Query().Get("assignee_id"); raw != "" {
		id, ok := parseUUIDOrBadRequest(w, raw, "assignee_id")
		if !ok {
			return
		}
		where = append(where, fmt.Sprintf("i.assignee_id = %s::uuid", addArg(id)))
	}
	if raw := r.URL.Query().Get("assignee_ids"); raw != "" {
		ids, ok := parseUUIDParamList(w, raw, "assignee_ids")
		if !ok {
			return
		}
		if len(ids) > 0 {
			where = append(where, fmt.Sprintf("i.assignee_id = ANY(%s::uuid[])", addArg(ids)))
		}
	}
	if raw := r.URL.Query().Get("creator_id"); raw != "" {
		id, ok := parseUUIDOrBadRequest(w, raw, "creator_id")
		if !ok {
			return
		}
		where = append(where, fmt.Sprintf("i.creator_id = %s::uuid", addArg(id)))
	}
	if raw := r.URL.Query().Get("project_id"); raw != "" {
		id, ok := parseUUIDOrBadRequest(w, raw, "project_id")
		if !ok {
			return
		}
		where = append(where, fmt.Sprintf("i.project_id = %s::uuid", addArg(id)))
	}
	if filter, ok := parseMetadataFilterParam(w, r.URL.Query().Get("metadata")); !ok {
		return
	} else if filter != nil {
		where = append(where, fmt.Sprintf("i.metadata @> %s::jsonb", addArg(string(filter))))
	}
	if filter, ok := parsePropertiesFilterParam(w, r.URL.Query().Get("properties")); !ok {
		return
	} else if filter != nil {
		where = append(where, propertiesFilterPredicate(filter, addArg))
	}
	// Mirror the involves_user_id 4-branch UNION from sqlc's ListIssues /
	// ListOpenIssues / CountIssues. ListGroupedIssues is a hand-written dynamic
	// SQL builder that does not share parameters with sqlc, so the fragment is
	// re-implemented here in lock-step. Member-direct assignment is excluded by
	// design: that semantics belongs to tab 1 (`assignee_id`), and tab 3 must
	// stay disjoint from tab 1.
	if raw := r.URL.Query().Get("involves_user_id"); raw != "" {
		id, ok := parseUUIDOrBadRequest(w, raw, "involves_user_id")
		if !ok {
			return
		}
		ref := addArg(id)
		where = append(where, fmt.Sprintf(`(
    (i.assignee_type = 'agent' AND i.assignee_id IN (
       SELECT a.id FROM agent a
        WHERE a.workspace_id = $1
          AND a.owner_id     = %[1]s::uuid
    ))
    OR (i.assignee_type = 'squad' AND i.assignee_id IN (
       SELECT sm.squad_id
         FROM squad_member sm
         JOIN squad s ON s.id = sm.squad_id
        WHERE s.workspace_id = $1
          AND sm.member_type = 'member'
          AND sm.member_id   = %[1]s::uuid
       UNION
       SELECT s.id
         FROM squad s
         JOIN agent a ON a.id = s.leader_id
        WHERE s.workspace_id = $1
          AND a.workspace_id = $1
          AND a.owner_id     = %[1]s::uuid
       UNION
       SELECT sm.squad_id
         FROM squad_member sm
         JOIN squad s ON s.id = sm.squad_id
         JOIN agent a ON a.id = sm.member_id
        WHERE s.workspace_id = $1
          AND sm.member_type = 'agent'
          AND a.workspace_id = $1
          AND a.owner_id     = %[1]s::uuid
    ))
)`, ref))
	}

	assigneeFilters, ok := parseActorFilterList(w, r.URL.Query().Get("assignee_filters"), "assignee_filters")
	if !ok {
		return
	}
	includeNoAssignee := r.URL.Query().Get("include_no_assignee") == "true"
	if len(assigneeFilters) > 0 || includeNoAssignee {
		ors := make([]string, 0, len(assigneeFilters)+1)
		for _, filter := range assigneeFilters {
			ors = append(ors, fmt.Sprintf(
				"(i.assignee_type = %s::text AND i.assignee_id = %s::uuid)",
				addArg(filter.actorType),
				addArg(filter.actorID),
			))
		}
		if includeNoAssignee {
			ors = append(ors, "(i.assignee_type IS NULL AND i.assignee_id IS NULL)")
		}
		where = append(where, "("+strings.Join(ors, " OR ")+")")
	}

	creatorFilters, ok := parseActorFilterList(w, r.URL.Query().Get("creator_filters"), "creator_filters")
	if !ok {
		return
	}
	if len(creatorFilters) > 0 {
		ors := make([]string, 0, len(creatorFilters))
		for _, filter := range creatorFilters {
			ors = append(ors, fmt.Sprintf(
				"(i.creator_type = %s::text AND i.creator_id = %s::uuid)",
				addArg(filter.actorType),
				addArg(filter.actorID),
			))
		}
		where = append(where, "("+strings.Join(ors, " OR ")+")")
	}

	projectIDs, ok := parseUUIDParamList(w, r.URL.Query().Get("project_ids"), "project_ids")
	if !ok {
		return
	}
	includeNoProject := r.URL.Query().Get("include_no_project") == "true"
	if len(projectIDs) > 0 || includeNoProject {
		ors := make([]string, 0, 2)
		if len(projectIDs) > 0 {
			ors = append(ors, fmt.Sprintf("i.project_id = ANY(%s::uuid[])", addArg(projectIDs)))
		}
		if includeNoProject {
			ors = append(ors, "i.project_id IS NULL")
		}
		where = append(where, "("+strings.Join(ors, " OR ")+")")
	}

	labelIDs, ok := parseUUIDParamList(w, r.URL.Query().Get("label_ids"), "label_ids")
	if !ok {
		return
	}
	if len(labelIDs) > 0 {
		where = append(where, fmt.Sprintf(
			"EXISTS (SELECT 1 FROM issue_to_label itl WHERE itl.issue_id = i.id AND itl.label_id = ANY(%s::uuid[]))",
			addArg(labelIDs),
		))
	}

	dateFilter, ok := parseIssueDateFilter(w, r.URL.Query())
	if !ok {
		return
	}
	where = appendIssueDateFilter(where, addArg, dateFilter)

	if groupAssigneeType := r.URL.Query().Get("group_assignee_type"); groupAssigneeType != "" {
		if groupAssigneeType == "none" {
			where = append(where, "(i.assignee_type IS NULL AND i.assignee_id IS NULL)")
		} else {
			if !isIssueActorType(groupAssigneeType) {
				writeError(w, http.StatusBadRequest, "invalid group_assignee_type")
				return
			}
			rawID := r.URL.Query().Get("group_assignee_id")
			if rawID == "" {
				writeError(w, http.StatusBadRequest, "invalid group_assignee_id")
				return
			}
			assigneeID, ok := parseUUIDOrBadRequest(w, rawID, "group_assignee_id")
			if !ok {
				return
			}
			where = append(where, fmt.Sprintf(
				"(i.assignee_type = %s::text AND i.assignee_id = %s::uuid)",
				addArg(groupAssigneeType),
				addArg(assigneeID),
			))
		}
	}

	sortCol := "position"
	sortIsExpr := false
	sortIsProperty := false
	if s := r.URL.Query().Get("sort"); s != "" {
		switch s {
		case "position", "title", "created_at", "updated_at", "start_date", "due_date":
			sortCol = s
		case "last_activity":
			sortCol = "last_activity_at"
		case "status":
			sortCol = "CASE i.status WHEN 'backlog' THEN 0 WHEN 'todo' THEN 1 WHEN 'in_progress' THEN 2 WHEN 'in_review' THEN 3 WHEN 'done' THEN 4 WHEN 'blocked' THEN 5 WHEN 'cancelled' THEN 6 ELSE 7 END"
			sortIsExpr = true
		case "priority":
			sortCol = "CASE i.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END"
			sortIsExpr = true
		default:
			// property:<definitionId> sorts by the custom-property value
			// (typed expression); unknown/archived definitions degrade to
			// position order instead of erroring stale clients.
			expr, handled, sortErr := h.propertySortExpr(r, workspaceID, s)
			if !handled {
				writeError(w, http.StatusBadRequest, "invalid sort value")
				return
			}
			if sortErr != nil {
				if sortErr.Error() == "invalid sort value" || sortErr.Error() == "invalid workspace id" {
					writeError(w, http.StatusBadRequest, sortErr.Error())
					return
				}
				slog.Warn("propertySortExpr failed", append(logger.RequestAttrs(r), "error", sortErr)...)
				writeError(w, http.StatusInternalServerError, "failed to resolve sort")
				return
			}
			if expr != "" {
				sortCol = expr
				sortIsExpr = true
				sortIsProperty = true
			}
		}
	}
	sortDir := "ASC"
	if sortCol == "last_activity_at" {
		sortDir = "DESC"
	}
	if sortCol != "position" {
		if d := r.URL.Query().Get("direction"); d != "" {
			switch strings.ToLower(d) {
			case "asc":
				sortDir = "ASC"
			case "desc":
				sortDir = "DESC"
			default:
				writeError(w, http.StatusBadRequest, "invalid direction value")
				return
			}
		}
	}

	intraGroupOrder := sortCol
	if !sortIsExpr {
		intraGroupOrder = "i." + sortCol
	}
	intraGroupOrder += " " + sortDir
	if sortCol == "start_date" || sortCol == "due_date" || sortCol == "last_activity_at" || sortIsProperty {
		intraGroupOrder += " NULLS LAST"
	}
	// Unique final key — see ListIssues: created_at ties would otherwise make
	// ROW_NUMBER() unstable across per-group offset pages.
	if sortCol == "last_activity_at" {
		intraGroupOrder += ", i.id DESC"
	} else {
		intraGroupOrder += ", i.created_at DESC, i.id DESC"
	}

	offsetRef := addArg(int64(offset))
	limitRef := addArg(int64(limit))
	query := fmt.Sprintf(`
WITH ranked AS (
	SELECT
		i.id, i.workspace_id, i.title, i.description, i.status, i.priority,
		i.assignee_type, i.assignee_id, i.creator_type, i.creator_id,
		i.parent_issue_id, i.position, i.start_date, i.due_date, i.created_at, i.updated_at, i.last_activity_at,
		i.number, i.project_id, i.metadata, i.stage, i.properties, i.revision, i.admission_status,
		i.current_iteration_id, i.iteration_rollover_count,
		COUNT(*) OVER (PARTITION BY i.assignee_type, i.assignee_id) AS group_total,
		ROW_NUMBER() OVER (
			PARTITION BY i.assignee_type, i.assignee_id
			ORDER BY %s
		) AS rn
	FROM issue i
	WHERE %s
)
SELECT
	id, workspace_id, title, description, status, priority,
	assignee_type, assignee_id, creator_type, creator_id,
	parent_issue_id, position, start_date, due_date, created_at, updated_at, last_activity_at,
	number, project_id, metadata, stage, properties, revision, admission_status,
	current_iteration_id, iteration_rollover_count, group_total
FROM ranked
WHERE rn > %s AND rn <= %s + %s
ORDER BY
	CASE assignee_type
		WHEN 'member' THEN 0
		WHEN 'agent' THEN 1
		WHEN 'squad' THEN 2
		ELSE 3
	END,
	assignee_type NULLS LAST,
	assignee_id NULLS LAST,
	rn`, intraGroupOrder, strings.Join(where, " AND "), offsetRef, offsetRef, limitRef)

	rows, err := h.DB.Query(ctx, query, args...)
	if err != nil {
		slog.Warn("ListGroupedIssues query failed", "error", err)
		writeError(w, http.StatusInternalServerError, "failed to list grouped issues")
		return
	}
	defer rows.Close()

	groupedRows := []groupedIssueRow{}
	for rows.Next() {
		var row groupedIssueRow
		if err := rows.Scan(
			&row.ID,
			&row.WorkspaceID,
			&row.Title,
			&row.Description,
			&row.Status,
			&row.Priority,
			&row.AssigneeType,
			&row.AssigneeID,
			&row.CreatorType,
			&row.CreatorID,
			&row.ParentIssueID,
			&row.Position,
			&row.StartDate,
			&row.DueDate,
			&row.CreatedAt,
			&row.UpdatedAt,
			&row.LastActivityAt,
			&row.Number,
			&row.ProjectID,
			&row.Metadata,
			&row.Stage,
			&row.Properties,
			&row.Revision, &row.AdmissionStatus,
			&row.CurrentIterationID, &row.IterationRolloverCount,
			&row.GroupTotal,
		); err != nil {
			slog.Warn("ListGroupedIssues scan failed", "error", err)
			writeError(w, http.StatusInternalServerError, "failed to list grouped issues")
			return
		}
		groupedRows = append(groupedRows, row)
	}
	if err := rows.Err(); err != nil {
		slog.Warn("ListGroupedIssues rows failed", "error", err)
		writeError(w, http.StatusInternalServerError, "failed to list grouped issues")
		return
	}

	ids := make([]pgtype.UUID, len(groupedRows))
	for i, row := range groupedRows {
		ids[i] = row.ID
	}
	labelsMap := h.labelsByIssue(ctx, wsUUID, ids)
	collaborations, ok := h.sourceIssueCollaborations(w, r, wsUUID, ids)
	if !ok {
		return
	}
	prefix := h.getIssuePrefix(ctx, wsUUID)
	// One Resolver for the whole page — a per-row filler would query the
	// catalog once per custom-status row. (MUL-6243)
	fillGrouped := h.newStatusCategoryFiller(ctx, wsUUID)

	groups := []IssueAssigneeGroupResponse{}
	groupIndex := map[string]int{}
	for _, row := range groupedRows {
		groupID := assigneeGroupID(row.AssigneeType, row.AssigneeID)
		idx, exists := groupIndex[groupID]
		if !exists {
			idx = len(groups)
			groupIndex[groupID] = idx
			groups = append(groups, IssueAssigneeGroupResponse{
				ID:           groupID,
				AssigneeType: textToPtr(row.AssigneeType),
				AssigneeID:   uuidToPtr(row.AssigneeID),
				Issues:       []IssueResponse{},
				Total:        row.GroupTotal,
			})
		}

		issue := issueListRowToResponse(row.ListIssuesRow, prefix)
		issue.Collaboration = collaborations[issue.ID]
		fillGrouped(&issue)
		labels := labelsMap[issue.ID]
		if labels == nil {
			labels = []LabelResponse{}
		}
		issue.Labels = &labels
		groups[idx].Issues = append(groups[idx].Issues, issue)
	}

	writeJSON(w, http.StatusOK, GroupedIssuesResponse{Groups: groups})
}

func (h *Handler) GetIssue(w http.ResponseWriter, r *http.Request) {
	if h.taskCapabilityRead(w, r, (*Handler).GetIssue) {
		return
	}
	id := chi.URLParam(r, "id")
	issue, ok := h.loadIssueForUser(w, r, id)
	if !ok {
		return
	}
	prefix := h.getIssuePrefix(r.Context(), issue.WorkspaceID)
	resp := issueToResponse(issue, prefix)
	if !h.fillSourceIssueCollaboration(w, r, &resp) {
		return
	}
	h.fillStatusCategory(r.Context(), issue.WorkspaceID, &resp)
	detailLabels := h.labelsByIssue(r.Context(), issue.WorkspaceID, []pgtype.UUID{issue.ID})[uuidToString(issue.ID)]
	if detailLabels == nil {
		detailLabels = []LabelResponse{}
	}
	resp.Labels = &detailLabels

	// Fetch issue reactions.
	reactions, err := h.Queries.ListIssueReactions(r.Context(), issue.ID)
	if err == nil && len(reactions) > 0 {
		resp.Reactions = make([]IssueReactionResponse, len(reactions))
		for i, rx := range reactions {
			resp.Reactions[i] = issueReactionToResponse(rx)
		}
	}

	// Fetch issue-level attachments.
	attachments, err := h.Queries.ListAttachmentsByIssue(r.Context(), db.ListAttachmentsByIssueParams{
		IssueID:     issue.ID,
		WorkspaceID: issue.WorkspaceID,
	})
	if err == nil && len(attachments) > 0 {
		mode := attachmentURLModeFromRequest(r)
		resp.Attachments = make([]AttachmentResponse, len(attachments))
		for i, a := range attachments {
			resp.Attachments[i] = h.attachmentToResponse(a, mode)
		}
	}

	if sourceContext, err := h.issueSourceContextDetail(r.Context(), issue); err == nil {
		resp.SourceContext = sourceContext
	} else if !errors.Is(err, pgx.ErrNoRows) {
		slog.Warn("load issue source context failed", append(logger.RequestAttrs(r), "issue_id", uuidToString(issue.ID), "error", err)...)
		// The frozen context is part of the issue's execution contract, not an
		// optional decoration. Returning a successful detail response without it
		// would let agents run with silently incomplete instructions.
		writeError(w, http.StatusInternalServerError, "failed to load issue source context")
		return
	}

	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) ListChildIssues(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	issue, ok := h.loadIssueForUser(w, r, id)
	if !ok {
		return
	}
	children, err := h.Queries.ListChildIssues(r.Context(), issue.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list child issues")
		return
	}
	prefix := h.getIssuePrefix(r.Context(), issue.WorkspaceID)
	ids := make([]pgtype.UUID, len(children))
	for i, child := range children {
		ids[i] = child.ID
	}
	labelsMap := h.labelsByIssue(r.Context(), issue.WorkspaceID, ids)
	// Sub-issue progress is computed from these rows (the CLI's `issue children`
	// stage counts, among others), so they carry the resolved category — a
	// custom done status must count as done. One Resolver for the whole list:
	// built-in statuses still cost no query, and a list full of custom ones
	// costs one catalog read rather than one per row.
	statusResolver := issuestatus.NewResolver(issue.WorkspaceID)
	resp := make([]IssueResponse, len(children))
	for i, child := range children {
		resp[i] = issueToResponse(child, prefix)
		resp[i].StatusCategory = statusResolver.Effective(r.Context(), h.Queries, child.Status)
		labels := labelsMap[resp[i].ID]
		if labels == nil {
			labels = []LabelResponse{}
		}
		resp[i].Labels = &labels
	}
	projected, ok := h.projectSourceChildIssues(w, r, issue.WorkspaceID, resp)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"issues": projected,
	})
}

// Cap on the number of parents we'll fan-out children for in one request.
// Swimlane's visible-lane count is naturally bounded by what fits on screen
// (typically <= 50), but cap explicitly so a malicious caller can't ANY()
// across the whole workspace's issue set in a single round trip.
const listChildrenByParentsLimit = 200

// ListChildrenByParents returns the union of children for the
// provided parent ids. Replaces the N-call fan-out Swimlane would otherwise
// have to make on mount (one /issues/:id/children per visible parent lane).
//
// Workspace scope is enforced at the query level — any parent_id that doesn't
// belong to the caller's workspace simply yields zero children, so callers
// can't probe parents across workspace boundaries.
func (h *Handler) ListChildrenByParents(w http.ResponseWriter, r *http.Request) {
	workspaceID := h.resolveWorkspaceID(r)
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}

	raw := r.URL.Query().Get("parent_ids")
	if raw == "" {
		// Empty input is a no-op response (not an error) — simplifies the
		// client which calls this unconditionally on Swimlane mount even
		// when there are zero visible parent lanes.
		writeJSON(w, http.StatusOK, map[string]any{"issues": []IssueResponse{}})
		return
	}

	parts := strings.Split(raw, ",")
	if len(parts) > listChildrenByParentsLimit {
		writeError(w, http.StatusBadRequest, "too many parent_ids")
		return
	}
	parentIDs := make([]pgtype.UUID, 0, len(parts))
	for _, s := range parts {
		s = strings.TrimSpace(s)
		if s == "" {
			continue
		}
		id, ok := parseUUIDOrBadRequest(w, s, "parent_ids")
		if !ok {
			return
		}
		parentIDs = append(parentIDs, id)
	}
	if len(parentIDs) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"issues": []IssueResponse{}})
		return
	}

	children, err := h.Queries.ListChildrenByParents(r.Context(), db.ListChildrenByParentsParams{
		WorkspaceID: wsUUID,
		ParentIds:   parentIDs,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list child issues")
		return
	}
	prefix := h.getIssuePrefix(r.Context(), wsUUID)
	ids := make([]pgtype.UUID, len(children))
	for i, child := range children {
		ids[i] = child.ID
	}
	labelsMap := h.labelsByIssue(r.Context(), wsUUID, ids)
	// Sub-issue progress is computed from these rows (the CLI's `issue children`
	// stage counts, among others), so they carry the resolved category — a
	// custom done status must count as done. One Resolver for the whole list:
	// built-in statuses still cost no query, and a list full of custom ones
	// costs one catalog read rather than one per row.
	statusResolver := issuestatus.NewResolver(wsUUID)
	resp := make([]IssueResponse, len(children))
	for i, child := range children {
		resp[i] = issueToResponse(child, prefix)
		resp[i].StatusCategory = statusResolver.Effective(r.Context(), h.Queries, child.Status)
		labels := labelsMap[resp[i].ID]
		if labels == nil {
			labels = []LabelResponse{}
		}
		resp[i].Labels = &labels
	}
	projected, ok := h.projectSourceChildIssues(w, r, wsUUID, resp)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"issues": projected,
	})
}

func (h *Handler) ChildIssueProgress(w http.ResponseWriter, r *http.Request) {
	wsID := h.resolveWorkspaceID(r)
	wsUUID, ok := parseUUIDOrBadRequest(w, wsID, "workspace_id")
	if !ok {
		return
	}

	terminalStatusKeys, err := h.terminalIssueStatusKeys(r.Context(), wsUUID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to resolve status categories")
		return
	}
	rows, err := h.Queries.ChildIssueProgress(r.Context(), db.ChildIssueProgressParams{
		WorkspaceID:        wsUUID,
		TerminalStatusKeys: terminalStatusKeys,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to get child issue progress")
		return
	}

	type progressEntry struct {
		ParentIssueID string `json:"parent_issue_id"`
		Total         int64  `json:"total"`
		Done          int64  `json:"done"`
	}
	resp := make([]progressEntry, len(rows))
	for i, row := range rows {
		resp[i] = progressEntry{
			ParentIssueID: uuidToString(row.ParentIssueID),
			Total:         row.Total,
			Done:          row.Done,
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"progress": resp,
	})
}

// QuickCreateIssueRequest is the body for POST /api/issues/quick-create. The
// user picks an actor (agent or squad) in the modal and types one line of
// natural language; the server validates the actor's reachability up front,
// queues a quick-create task, and returns 202 immediately. The agent
// translates the prompt into a `multica issue create` invocation in the
// background; success and failure both surface as inbox notifications to
// the requester.
//
// Exactly one of AgentID / SquadID is required. When SquadID is set, the
// task is enqueued against the squad's leader agent and the leader receives
// the same Operating Protocol briefing it would for an issue assigned to
// the squad, so it can choose to delegate to a squad member as usual.
//
// ProjectID is optional and lets the modal target a specific project so
// the agent's `multica issue create` invocation passes `--project <uuid>`
// instead of letting it default. The frontend remembers the user's last
// pick per workspace, so frequent users skip retyping "in project X".
//
// ParentIssueID is optional and is set by the "Add sub issue" entry point
// when the modal is opened from an existing issue. The agent passes it
// through as `--parent <uuid>` so the new issue is filed as a sub-issue,
// keeping the sub-issue intent of the entry point regardless of whether
// the user submits via manual or agent mode.
type QuickCreateIssueRequest struct {
	AgentID       string   `json:"agent_id,omitempty"`
	SquadID       string   `json:"squad_id,omitempty"`
	Prompt        string   `json:"prompt"`
	Priority      string   `json:"priority,omitempty"`
	DueDate       string   `json:"due_date,omitempty"`
	ProjectID     string   `json:"project_id,omitempty"`
	ParentIssueID string   `json:"parent_issue_id,omitempty"`
	AttachmentIDs []string `json:"attachment_ids,omitempty"`
}

// QuickCreateIssueResponse echoes the queued task id so the frontend can
// correlate the eventual inbox item, even though completion is fully async.
type QuickCreateIssueResponse struct {
	TaskID string `json:"task_id"`
}

func (h *Handler) QuickCreateIssue(w http.ResponseWriter, r *http.Request) {
	var req QuickCreateIssueRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	prompt := strings.TrimSpace(req.Prompt)
	if prompt == "" {
		writeError(w, http.StatusBadRequest, "prompt is required")
		return
	}
	priority := strings.ToLower(strings.TrimSpace(req.Priority))
	if priority != "" && priority != "urgent" && priority != "high" && priority != "medium" && priority != "low" {
		writeError(w, http.StatusBadRequest, "priority must be one of: urgent, high, medium, low")
		return
	}
	dueDate := strings.TrimSpace(req.DueDate)
	if dueDate != "" {
		parsed, err := util.ParseCalendarDate(dueDate)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid due_date format, expected YYYY-MM-DD")
			return
		}
		dueDate = parsed.Time.Format("2006-01-02")
	}

	hasAgent := strings.TrimSpace(req.AgentID) != ""
	hasSquad := strings.TrimSpace(req.SquadID) != ""
	if hasAgent == hasSquad {
		writeError(w, http.StatusBadRequest, "exactly one of agent_id or squad_id is required")
		return
	}

	workspaceID := h.resolveWorkspaceID(r)
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}

	requesterID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	requesterUUID, ok := parseUUIDOrBadRequest(w, requesterID, "requester_id")
	if !ok {
		return
	}

	// Resolve the actor to the agent that will actually run the task. For
	// agent picks that's the agent itself; for squad picks it's the squad's
	// leader agent. The leader receives a squad-leader briefing on dispatch
	// (see daemon.go), matching the behavior of an issue assigned to the
	// squad — picking a squad here is functionally "ask the squad leader to
	// create this issue, on behalf of the squad".
	var agentUUID pgtype.UUID
	var squadUUID pgtype.UUID
	if hasSquad {
		var ok bool
		squadUUID, ok = parseUUIDOrBadRequest(w, req.SquadID, "squad_id")
		if !ok {
			return
		}
		squad, err := h.Queries.GetSquadInWorkspace(r.Context(), db.GetSquadInWorkspaceParams{
			ID:          squadUUID,
			WorkspaceID: wsUUID,
		})
		if err != nil {
			writeError(w, http.StatusNotFound, "squad not found")
			return
		}
		if squad.ArchivedAt.Valid {
			writeError(w, http.StatusBadRequest, "squad is archived")
			return
		}
		agentUUID = squad.LeaderID
	} else {
		var ok bool
		agentUUID, ok = parseUUIDOrBadRequest(w, req.AgentID, "agent_id")
		if !ok {
			return
		}
	}

	// Reuse the same workspace-membership / archived / private-agent
	// ownership rules as `validateAssigneePair` so a user can't POST a
	// private agent_id they shouldn't be able to dispatch (the frontend
	// filters them out, but the handler is the trust boundary). Squad
	// picks reach this with the resolved leader agent; the same rules
	// apply — a private leader behind a squad the user can't reach
	// should still be rejected.
	if status, msg := h.validateAssigneePair(
		r.Context(), r, workspaceID,
		pgtype.Text{String: "agent", Valid: true},
		agentUUID,
	); status != 0 {
		writeError(w, status, msg)
		return
	}

	// Re-load the agent for the runtime liveness check below. Safe by
	// construction: validateAssigneePair just confirmed it exists in this
	// workspace and the caller has visibility.
	agent, err := h.Queries.GetAgentInWorkspace(r.Context(), db.GetAgentInWorkspaceParams{
		ID:          agentUUID,
		WorkspaceID: wsUUID,
	})
	if err != nil {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}
	// Checked before readiness: a runtime can come back online, a level cannot,
	// so this is the refusal worth reporting first.
	if writeQuickCreateAutonomyError(w, service.CheckQuickCreateAutonomy(agent.AutonomyLevel)) {
		return
	}
	// Quick-create needs the agent to run NOW, so any non-ready verdict refuses
	// — but with the verdict's own code, so "CLI cannot run" no longer arrives
	// as "runtime is offline" and sends the user to reconnect a machine that is
	// already connected (MUL-6164).
	if verdict, err := service.AgentReadiness(r.Context(), h.runtimeLookup(obsmetrics.RuntimeLookupSourceIssue), agent); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to check agent runtime")
		return
	} else if !verdict.Ready() {
		writeAgentUnavailable(w, verdict.Detail, verdict.Reason)
		return
	}

	// Daemon CLI version gate. The agent-side prompt + create-flow rely on
	// behaviors introduced in MinQuickCreateCLIVersion (URL attachment
	// handling, quick-create attachment binding, no-retry on partial failure).
	// Older daemons either double-create issues on partial CLI failures, drop
	// attachment bindings, or mishandle pasted screenshot URLs; fail closed
	// before enqueuing rather than surface the breakage as an inbox failure
	// twenty seconds later. Dev-built
	// daemons (git-describe shape) are exempted inside CheckMinCLIVersion
	// so `make daemon` works without weakening staging or production.
	if status, payload := h.checkQuickCreateDaemonVersion(r.Context(), obsmetrics.RuntimeLookupSourceIssue, agent.RuntimeID); status != 0 {
		writeJSON(w, status, payload)
		return
	}
	if priority != "" || dueDate != "" {
		if status, payload := h.checkQuickCreateDaemonVersionAtLeast(
			r.Context(), obsmetrics.RuntimeLookupSourceIssue, agent.RuntimeID, agentpkg.MinQuickCreateFieldsCLIVersion,
		); status != 0 {
			writeJSON(w, status, payload)
			return
		}
	}

	attachmentIDs, ok := parseUUIDSliceOrBadRequest(w, req.AttachmentIDs, "attachment_ids")
	if !ok {
		return
	}

	// Optional project_id — validate it belongs to the same workspace before
	// pinning the task to it. The handler is the trust boundary; the frontend
	// already only shows projects from the active workspace, but we re-check
	// here so a forged request can't smuggle a foreign project ID through.
	var projectUUID pgtype.UUID
	if strings.TrimSpace(req.ProjectID) != "" {
		pid, ok := parseUUIDOrBadRequest(w, req.ProjectID, "project_id")
		if !ok {
			return
		}
		if _, err := h.Queries.GetProjectInWorkspace(r.Context(), db.GetProjectInWorkspaceParams{
			ID:          pid,
			WorkspaceID: wsUUID,
		}); err != nil {
			writeError(w, http.StatusBadRequest, "project not found")
			return
		}
		projectUUID = pid
	}

	// Optional parent_issue_id — validate same-workspace membership just like
	// the regular CreateIssue path. Frontend seeds this from the "Add sub
	// issue" entry, but the handler re-checks so a forged request can't
	// smuggle a foreign parent UUID through.
	var parentIssueUUID pgtype.UUID
	if strings.TrimSpace(req.ParentIssueID) != "" {
		pid, ok := parseUUIDOrBadRequest(w, req.ParentIssueID, "parent_issue_id")
		if !ok {
			return
		}
		parent, err := h.Queries.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{
			ID:          pid,
			WorkspaceID: wsUUID,
		})
		if err != nil || !parent.ID.Valid {
			writeError(w, http.StatusBadRequest, "parent issue not found in this workspace")
			return
		}
		parentIssueUUID = pid
	}

	task, err := h.TaskService.EnqueueQuickCreateTask(r.Context(), wsUUID, requesterUUID, agentUUID, squadUUID, prompt, priority, dueDate, projectUUID, parentIssueUUID, attachmentIDs)
	if err != nil {
		if writeIssueAdmissionError(w, err) {
			return
		}
		if writeIssueLimitReached(w, err) {
			return
		}
		if writeQuickCreateAutonomyError(w, err) {
			return
		}
		slog.Warn("quick-create enqueue failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to enqueue quick-create task")
		return
	}

	writeJSON(w, http.StatusAccepted, QuickCreateIssueResponse{TaskID: uuidToString(task.ID)})
}

// writeAgentUnavailable returns 422 with a stable error code so the modal
// can show a "switch agent" hint without parsing the human-readable reason.
// writeAgentUnavailable refuses a trigger whose agent cannot run. `code` stays
// agent_unavailable for installed clients; reason_code carries the machine-
// readable distinction they need to phrase the fix — agent_runtime_required
// ("bind a runtime") is not runtime_offline ("reconnect the machine").
func writeAgentUnavailable(w http.ResponseWriter, reason string, reasonCode dispatch.ReasonCode) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusUnprocessableEntity)
	json.NewEncoder(w).Encode(map[string]any{
		"code":        "agent_unavailable",
		"reason":      reason,
		"reason_code": reasonCode,
	})
}

// writeQuickCreateAutonomyError answers a quick-create whose executing agent
// cannot create issues, and reports whether err was that refusal. 422 with a
// stable code, like agent_unavailable: the request is well-formed and the user
// is allowed to make it; the chosen agent is the wrong one for this flow.
//
//	422 {
//	  "code":              "agent_autonomy_insufficient",
//	  "autonomy_level":    "observer",
//	  "required_autonomy": "contributor",
//	  "error":             "<sentence for clients that predate the code>"
//	}
func writeQuickCreateAutonomyError(w http.ResponseWriter, err error) bool {
	var autonomyErr *service.QuickCreateAutonomyError
	if !errors.As(err, &autonomyErr) {
		return false
	}
	required := string(service.QuickCreateMinAutonomy)
	writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
		"code":              "agent_autonomy_insufficient",
		"autonomy_level":    autonomyErr.Level,
		"required_autonomy": required,
		"error": "The agent that would create this issue has autonomy level " + autonomyErr.Level +
			": it can read, analyse and comment, but cannot create issues. Create the issue manually and assign it to this agent, or pick an agent at " +
			required + " or above.",
	})
	return true
}

// isRuntimeOnline returns true when the given runtime is currently
// reachable (status == "online"). Quick-create rejects submissions whose
// agent's runtime is offline so the user gets immediate feedback in the
// modal instead of an inbox failure twenty seconds later.
func (h *Handler) isRuntimeOnline(ctx context.Context, runtimeID pgtype.UUID) bool {
	rt, err := h.getAgentRuntime(ctx, obsmetrics.RuntimeLookupSourceIssue, runtimeID)
	if err != nil {
		return false
	}
	return rt.Status == "online"
}

// checkQuickCreateDaemonVersion enforces MinQuickCreateCLIVersion against the
// CLI version the daemon reported at registration time (stored on the runtime
// row's metadata.cli_version). Returns (0, nil) when the version is
// acceptable, otherwise (status, payload) ready to hand to writeJSON.
//
// Failure shape is stable so the modal can branch on the `code` field and
// surface a "needs upgrade" hint that points at the specific runtime:
//
//	422 {
//	  "code": "daemon_version_unsupported",
//	  "current_version": "0.2.18" | "",
//	  "min_version":     "0.2.21",
//	  "runtime_id":      "<uuid>"
//	}
func (h *Handler) checkQuickCreateDaemonVersion(ctx context.Context, source string, runtimeID pgtype.UUID) (int, map[string]any) {
	return h.checkQuickCreateDaemonVersionAtLeast(ctx, source, runtimeID, agentpkg.MinQuickCreateCLIVersion)
}

func (h *Handler) checkQuickCreateDaemonVersionAtLeast(ctx context.Context, source string, runtimeID pgtype.UUID, minimum string) (int, map[string]any) {
	rt, err := h.getAgentRuntime(ctx, source, runtimeID)
	if err != nil {
		// Runtime row vanished between the online check and here — treat
		// as unavailable rather than wedging the request on a 500.
		return http.StatusUnprocessableEntity, map[string]any{
			"code":   "agent_unavailable",
			"reason": "agent's runtime is no longer registered",
		}
	}
	current := readRuntimeCLIVersion(rt.Metadata)
	switch err := agentpkg.CheckMinCLIVersionFor(current, minimum); {
	case err == nil:
		return 0, nil
	case errors.Is(err, agentpkg.ErrCLIVersionMissing), errors.Is(err, agentpkg.ErrCLIVersionTooOld):
		return http.StatusUnprocessableEntity, map[string]any{
			"code":            "daemon_version_unsupported",
			"current_version": current,
			"min_version":     minimum,
			"runtime_id":      uuidToString(runtimeID),
		}
	default:
		// Defensive fall-through: unknown error from the version check is
		// also fail-closed, since the gate exists precisely because we
		// can't trust older daemons with this flow.
		return http.StatusUnprocessableEntity, map[string]any{
			"code":            "daemon_version_unsupported",
			"current_version": current,
			"min_version":     minimum,
			"runtime_id":      uuidToString(runtimeID),
		}
	}
}

// readRuntimeCLIVersion pulls metadata.cli_version off a runtime row. The
// metadata column is JSONB on the wire; the daemon stores the multica CLI
// version under that key during registration (see DaemonRegister).
func readRuntimeCLIVersion(metadata []byte) string {
	if len(metadata) == 0 {
		return ""
	}
	var m map[string]any
	if err := json.Unmarshal(metadata, &m); err != nil {
		return ""
	}
	if v, ok := m["cli_version"].(string); ok {
		return v
	}
	return ""
}

type CreateIssueRequest struct {
	// Explicit iteration writes require the confirmed operation protocol.
	CurrentIterationID        json.RawMessage `json:"current_iteration_id,omitempty"`
	IterationRolloverCount    json.RawMessage `json:"iteration_rollover_count,omitempty"`
	ExpectedIterationRevision json.RawMessage `json:"expected_iteration_revision,omitempty"`
	AllowCompleted            json.RawMessage `json:"allow_completed,omitempty"`

	Title         string   `json:"title"`
	Description   *string  `json:"description"`
	Status        string   `json:"status"`
	Priority      string   `json:"priority"`
	AssigneeType  *string  `json:"assignee_type"`
	AssigneeID    *string  `json:"assignee_id"`
	ParentIssueID *string  `json:"parent_issue_id"`
	ProjectID     *string  `json:"project_id"`
	Stage         *int32   `json:"stage,omitempty"`
	StartDate     *string  `json:"start_date"`
	DueDate       *string  `json:"due_date"`
	AttachmentIDs []string `json:"attachment_ids,omitempty"`
	// LabelIDs are issue-scoped labels to attach to the new issue in the same
	// transaction as the create. Unknown or non-issue ids are rejected with
	// 400 (service.ErrIssueLabelNotFound) rather than silently dropped.
	LabelIDs []string `json:"label_ids,omitempty"`
	// OriginType / OriginID stamp the new issue with its provenance so
	// platform-internal flows can deterministically locate it later. Only
	// trusted callers should set these — currently the daemon CLI passes
	// them through for quick-create tasks (origin_type=quick_create,
	// origin_id=agent_task_queue.id).
	OriginType *string `json:"origin_type,omitempty"`
	OriginID   *string `json:"origin_id,omitempty"`

	AllowDuplicate bool `json:"allow_duplicate,omitempty"`
}

func duplicateIssueMessage(issue IssueResponse) string {
	return issueguard.DuplicateMessage(issue.Identifier, issue.Title, issue.Status)
}

func (h *Handler) CreateIssue(w http.ResponseWriter, r *http.Request) {
	var req CreateIssueRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	assignment, assignmentErr := h.parseIssueIterationCreate(r, req)
	if assignmentErr != nil {
		writeIterationAPIError(w, assignmentErr)
		return
	}

	if req.Title == "" {
		writeError(w, http.StatusBadRequest, "title is required")
		return
	}

	workspaceID := h.resolveWorkspaceID(r)
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}

	// Get creator from context (set by auth middleware)
	creatorID, ok := requireUserID(w, r)
	if !ok {
		return
	}

	// Keep transport identity fixed throughout preflight and every retry.
	creatorType, actualCreatorID := h.resolveActor(r, creatorID, workspaceID)
	actorTaskID := r.Header.Get("X-Task-ID")

	// Autonomy: creating work is not analysis. An Observer that finds something
	// worth filing reports it in a comment and names who should file it.
	if !h.requireAgentAutonomy(w, r, workspaceID, service.AutonomyContributor, "create issues") {
		return
	}

	status := req.Status
	if status == "" {
		status = "todo"
	}
	priority := req.Priority
	if priority == "" {
		priority = "none"
	}
	status, ok = h.resolveIssueStatusKey(w, r, wsUUID, status)
	if !ok {
		return
	}
	if !validateIssueEnum(w, "priority", priority, validIssuePriorities) {
		return
	}
	if req.Stage != nil && *req.Stage < 1 {
		writeError(w, http.StatusBadRequest, "stage must be >= 1")
		return
	}

	var assigneeType pgtype.Text
	var assigneeID pgtype.UUID
	if req.AssigneeType != nil {
		assigneeType = pgtype.Text{String: *req.AssigneeType, Valid: true}
	}
	if req.AssigneeID != nil {
		id, ok := parseUUIDOrBadRequest(w, *req.AssigneeID, "assignee_id")
		if !ok {
			return
		}
		assigneeID = id
	}

	var parentIssueID pgtype.UUID
	var projectID pgtype.UUID
	if req.ParentIssueID != nil {
		id, ok := parseUUIDOrBadRequest(w, *req.ParentIssueID, "parent_issue_id")
		if !ok {
			return
		}
		parentIssueID = id
		// The parent is loaded only to reject a cross-workspace or missing one
		// BEFORE the assignee gate runs, so the caller gets 400 "parent issue not
		// found" rather than a 403 that leaks nothing about which input was wrong.
		// The row itself is no longer needed: the assignee gate keys on the actor's
		// originator, not on a scope bound to the parent (MUL-6951).
		if assigneeType.Valid && (assigneeType.String == "agent" || assigneeType.String == "squad") {
			parent, err := h.Queries.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{
				ID:          parentIssueID,
				WorkspaceID: wsUUID,
			})
			if err != nil || !parent.ID.Valid {
				writeError(w, http.StatusBadRequest, "parent issue not found in this workspace")
				return
			}
		}
	}

	if status, msg := h.validateAssigneePair(r.Context(), r, workspaceID, assigneeType, assigneeID); status != 0 {
		writeError(w, status, msg)
		return
	}

	if req.ProjectID != nil {
		id, ok := parseUUIDOrBadRequest(w, *req.ProjectID, "project_id")
		if !ok {
			return
		}
		projectID = id
	}
	// Project existence and the final parent boundary check are enforced inside
	// IssueService.Create atomically with the create. The handler preloads a
	// supplied parent only because the assignee gate must bind any autopilot
	// authority fallback to that server-verified issue before admission.

	attachmentIDs, ok := parseUUIDSliceOrBadRequest(w, req.AttachmentIDs, "attachment_ids")
	if !ok {
		return
	}

	labelIDs, ok := parseUUIDSliceOrBadRequest(w, req.LabelIDs, "label_ids")
	if !ok {
		return
	}

	var startDate pgtype.Date
	if req.StartDate != nil && *req.StartDate != "" {
		d, err := util.ParseCalendarDate(*req.StartDate)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid start_date format, expected YYYY-MM-DD")
			return
		}
		startDate = d
	}

	var dueDate pgtype.Date
	if req.DueDate != nil && *req.DueDate != "" {
		d, err := util.ParseCalendarDate(*req.DueDate)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid due_date format, expected YYYY-MM-DD")
			return
		}
		dueDate = d
	}

	// Optional origin stamping (quick-create / autopilot). Only the
	// allowed origin types are accepted; anything else is rejected so a
	// rogue caller can't mint arbitrary origin labels. Both fields must
	// be provided together.
	var originType pgtype.Text
	var originID pgtype.UUID
	if req.OriginType != nil || req.OriginID != nil {
		if req.OriginType == nil || req.OriginID == nil {
			writeError(w, http.StatusBadRequest, "origin_type and origin_id must be provided together")
			return
		}
		switch *req.OriginType {
		case "quick_create":
			// Allowed — daemon CLI passes this through from a quick-create task.
		default:
			writeError(w, http.StatusBadRequest, "unsupported origin_type")
			return
		}
		oid, ok := parseUUIDOrBadRequest(w, *req.OriginID, "origin_id")
		if !ok {
			return
		}
		originType = pgtype.Text{String: *req.OriginType, Valid: true}
		originID = oid
	}

	// Prefix is workspace-level; pre-compute once so both the broadcast
	// payload builder and the HTTP response share the same value.
	prefix := h.getIssuePrefix(r.Context(), wsUUID)

	// One filler for this create, shared by the broadcast payload and the HTTP
	// response below, so a custom-status create reads the catalog once per
	// request rather than once per payload. (MUL-6243)
	fillCreated := h.newStatusCategoryFiller(r.Context(), wsUUID)

	// Analytics agent ID: assignee agent when the issue is being assigned
	// to an agent, otherwise the creator agent for agent-authored issues.
	// Resolved here (not in the service) because creator identity is HTTP-side.
	analyticsAgentID := ""
	if assigneeType.Valid && assigneeType.String == "agent" {
		analyticsAgentID = uuidToString(assigneeID)
	}
	if creatorType == "agent" && analyticsAgentID == "" {
		analyticsAgentID = actualCreatorID
	}

	attachmentMode := attachmentURLModeFromRequest(r)
	buildAttachmentResponses := func(atts []db.Attachment) []AttachmentResponse {
		if len(atts) == 0 {
			return nil
		}
		out := make([]AttachmentResponse, len(atts))
		for i, a := range atts {
			out[i] = h.attachmentToResponse(a, attachmentMode)
		}
		return out
	}

	assignmentHooks := h.issueIterationCreateHooks(r, assignment, creatorType, actualCreatorID, creatorID)
	res, err := h.IssueService.Create(r.Context(), service.IssueCreateParams{
		WorkspaceID:    wsUUID,
		Title:          req.Title,
		Description:    ptrToText(req.Description),
		Status:         status,
		Priority:       priority,
		AssigneeType:   assigneeType,
		AssigneeID:     assigneeID,
		CreatorType:    creatorType,
		CreatorID:      parseUUID(actualCreatorID),
		ParentIssueID:  parentIssueID,
		ProjectID:      projectID,
		StartDate:      startDate,
		DueDate:        dueDate,
		OriginType:     originType,
		OriginID:       originID,
		VerifiedTaskID: verifiedIssueCreationTaskID(r.Context(), wsUUID),
		Stage:          ptrToInt4(req.Stage),
		AttachmentIDs:  attachmentIDs,
		LabelIDs:       labelIDs,
		AllowDuplicate: req.AllowDuplicate,
	}, service.IssueCreateOpts{
		ActorUserID: parseUUID(creatorID),
		PrepareInTx: func(_ context.Context, tx pgx.Tx, params *service.IssueCreateParams) error {
			if assignmentHooks.before != nil {
				if err := assignmentHooks.before(r.Context(), tx, params); err != nil {
					return err
				}
			}
			return h.prepareIssueCreationInTx(r, tx, params, creatorType, actualCreatorID, actorTaskID)
		},
		AfterCreateInTx:  assignmentHooks.after,
		ActorID:          actualCreatorID,
		AnalyticsAgentID: analyticsAgentID,
		Platform:         func() string { p, _, _ := middleware.ClientMetadataFromContext(r.Context()); return p }(),
		BroadcastPayload: func(issue db.Issue, atts []db.Attachment, labels []db.IssueLabel) map[string]any {
			payload := issueToResponse(issue, prefix)
			// The event other tabs receive must carry the category too — filling
			// only the HTTP response below is too late for them, and a create
			// they cannot bucket forces a full refetch. Shares one filler with
			// the HTTP response so a custom-status create reads the catalog once
			// per request, not once per payload. (MUL-6243)
			fillCreated(&payload)
			payload.Attachments = buildAttachmentResponses(atts)
			// Carry the authoritative label snapshot so every online client
			// renders the new issue already labeled. Non-nil (even empty)
			// pointer = authoritative list; the old flow's separate
			// issue_labels:changed broadcast is gone.
			labelResponses := labelsToResponse(labels)
			payload.Labels = &labelResponses
			return map[string]any{"issue": payload}
		},
	})

	if writeIssueDeliveryError(w, err) {
		return
	}
	if writeIssueIterationOperationError(w, err) {
		return
	}
	if writeIssueUpdateAccessError(w, err) {
		return
	}
	if errors.Is(err, service.ErrActiveDuplicate) {
		dup := *res.DuplicateIssue
		existing := issueToResponse(dup, h.getIssuePrefix(r.Context(), dup.WorkspaceID))
		h.fillStatusCategory(r.Context(), dup.WorkspaceID, &existing)
		writeJSON(w, http.StatusConflict, map[string]any{
			"code":  "active_duplicate_issue",
			"error": duplicateIssueMessage(existing),
			"issue": existing,
		})
		return
	}
	if errors.Is(err, service.ErrParentIssueNotFound) {
		writeError(w, http.StatusBadRequest, "parent issue not found in this workspace")
		return
	}
	if service.IsProjectAssociationBusy(err) {
		writeError(w, http.StatusConflict, "project changed concurrently; retry the operation")
		return
	}
	if errors.Is(err, service.ErrProjectNotFound) {
		writeError(w, http.StatusBadRequest, "project not found in this workspace")
		return
	}
	if errors.Is(err, service.ErrIssueLabelNotFound) {
		writeError(w, http.StatusBadRequest, "one or more labels not found in this workspace")
		return
	}
	if errors.Is(err, service.ErrIssueStatusUnavailable) {
		writeError(w, http.StatusConflict,
			"the target status was archived while this request was in flight; reload the status list and retry")
		return
	}
	if writeIssueAdmissionError(w, err) {
		return
	}
	if writeIssueLimitReached(w, err) {
		return
	}
	if err != nil {
		if errors.Is(err, service.ErrIssueCreationForbidden) {
			writeError(w, http.StatusForbidden, "workspace membership required")
			return
		}
		slog.Warn("create issue failed", append(logger.RequestAttrs(r), "error", err, "workspace_id", workspaceID)...)
		writeError(w, http.StatusInternalServerError, "failed to create issue: "+err.Error())
		return
	}

	issue := res.Issue
	slog.Info("issue created", append(logger.RequestAttrs(r), "issue_id", uuidToString(issue.ID), "title", issue.Title, "status", issue.Status, "workspace_id", workspaceID)...)

	resp := issueToResponse(issue, prefix)
	fillCreated(&resp)
	resp.Attachments = buildAttachmentResponses(res.Attachments)
	// Echo the authoritative labels attached in the create transaction. Always
	// non-nil (empty slice when none) so a newer client can tell the backend
	// understood label_ids and skip its legacy post-create attach fallback.
	labelResponses := labelsToResponse(res.Labels)
	resp.Labels = &labelResponses
	writeJSON(w, http.StatusCreated, resp)
}

// Budget attribution trusts the credential binding, never actor headers or
// caller-provided origin fields.
func verifiedIssueCreationTaskID(ctx context.Context, workspaceID pgtype.UUID) pgtype.UUID {
	if token, ok := auth.VerifiedTaskTokenFromContext(ctx); ok && token.WorkspaceID == workspaceID {
		return token.TaskID
	}
	return pgtype.UUID{}
}

// The service already holds workspace/member/catalog/I1 fences. Reference locks
// use NOWAIT to preserve the owning writer's retry budget and avoid inverse waits.
func (h *Handler) prepareIssueCreationInTx(r *http.Request, tx pgx.Tx, params *service.IssueCreateParams, actorType, actorID, taskID string) error {
	ctx := r.Context()
	scoped := *h
	scoped.Queries, scoped.DB = h.Queries.WithTx(tx), tx
	if actorType == "agent" {
		agentID, err := util.ParseUUID(actorID)
		if err != nil {
			return &issueUpdateAccessError{403, "actor unavailable"}
		}
		agent, err := scoped.Queries.LockLifecycleAgent(ctx, db.LockLifecycleAgentParams{ID: agentID, WorkspaceID: params.WorkspaceID})
		if errors.Is(err, pgx.ErrNoRows) {
			return &issueUpdateAccessError{403, "actor unavailable"}
		}
		if err != nil {
			return err
		}
		if agent.ArchivedAt.Valid {
			return &issueUpdateAccessError{403, "actor unavailable"}
		}
		if !service.AutonomyAtLeast(agent.AutonomyLevel, service.AutonomyContributor) {
			return &issueUpdateAccessError{403, autonomyDenialMessage(agent.AutonomyLevel, service.AutonomyContributor, "create issues")}
		}
		taskUUID, err := util.ParseUUID(taskID)
		if err != nil {
			return &issueUpdateAccessError{403, "actor task unavailable"}
		}
		task, err := scoped.Queries.LockLifecycleOriginTask(ctx, db.LockLifecycleOriginTaskParams{ID: taskUUID, WorkspaceID: params.WorkspaceID})
		if errors.Is(err, pgx.ErrNoRows) {
			return &issueUpdateAccessError{403, "actor task unavailable"}
		}
		if err != nil {
			return err
		}
		if task.AgentID != agentID {
			return &issueUpdateAccessError{403, "actor task unavailable"}
		}
		// A terminal task retains ordinary actor identity but lends no human
		// invocation rights. Derive default provenance here, after the wait,
		// so a terminal transition cannot persist a stale live origin stamp.
		if !params.OriginType.Valid && !isTerminalTaskStatus(task.Status) {
			params.OriginType = pgtype.Text{String: "agent_create", Valid: true}
			params.OriginID = task.ID
		}
	}
	currentType, currentActor := scoped.resolveActor(r, requestUserID(r), uuidToString(params.WorkspaceID))
	if currentType != actorType || currentActor != actorID {
		return &issueUpdateAccessError{403, "actor authorization changed"}
	}
	if params.AssigneeID.Valid {
		var agent db.Agent
		var err error
		switch params.AssigneeType.String {
		case "member":
			var members []pgtype.UUID
			members, err = scoped.Queries.LockProjectUpdateRecipients(ctx, db.LockProjectUpdateRecipientsParams{WorkspaceID: params.WorkspaceID, UserIds: []pgtype.UUID{params.AssigneeID}})
			if err == nil && len(members) != 1 {
				return &issueUpdateAccessError{400, "assignee unavailable"}
			}
		case "agent":
			agent, err = scoped.Queries.LockLifecycleAgent(ctx, db.LockLifecycleAgentParams{ID: params.AssigneeID, WorkspaceID: params.WorkspaceID})
		case "squad":
			var squad db.Squad
			squad, err = scoped.Queries.LockLifecycleSquad(ctx, db.LockLifecycleSquadParams{ID: params.AssigneeID, WorkspaceID: params.WorkspaceID})
			if err == nil {
				agent, err = scoped.Queries.LockLifecycleAgent(ctx, db.LockLifecycleAgentParams{ID: squad.LeaderID, WorkspaceID: params.WorkspaceID})
			}
		}
		if errors.Is(err, pgx.ErrNoRows) {
			return &issueUpdateAccessError{400, "assignee unavailable"}
		}
		if err != nil {
			return err
		}
		// Member revocation removes grant rows without updating the agent.
		// Holding only the target agent would not protect the allow-list read.
		if agent.ID.Valid && agent.PermissionMode == "public_to" {
			targets, err := scoped.Queries.LockProjectUpdateEvidenceTargets(ctx, agent.ID)
			if err != nil {
				return err
			}
			// A concurrent grant insertion is not protected by those row locks.
			// Authorize from the locked rows, never from a later allow-list read.
			effectiveUser := scoped.invokeOriginatorFromRequest(r, actorType, actorID)
			if !loadedInvocationDecision(agent, targets, effectiveUser, actorType == "member", actorType == "agent") {
				return &issueUpdateAccessError{403, "you do not have permission to assign work to this " + params.AssigneeType.String}
			}
		}
	}
	if status, message := scoped.validateAssigneePair(ctx, r, uuidToString(params.WorkspaceID), params.AssigneeType, params.AssigneeID); status != 0 {
		return &issueUpdateAccessError{status, message}
	}
	return nil
}

type UpdateIssueRequest struct {
	Completion          *service.DeliveryCompletionBinding `json:"completion,omitempty"`
	ProjectChangeReason *string                            `json:"project_change_reason,omitempty"`
	// Explicit iteration writes require the confirmed operation protocol.
	CurrentIterationID     json.RawMessage `json:"current_iteration_id,omitempty"`
	IterationRolloverCount json.RawMessage `json:"iteration_rollover_count,omitempty"`

	ExpectedRevision *int64  `json:"expected_revision,omitempty"`
	Title            *string `json:"title"`
	// TitleBase is the title adopted by the editor before producing Title. It
	// protects title edits without coupling them to unrelated issue mutations.
	TitleBase   *string `json:"title_base,omitempty"`
	Description *string `json:"description"`
	// DescriptionBase is the authoritative Markdown the editor had adopted
	// before producing Description. It lets the server preserve channel media
	// that landed asynchronously after that base without making media already
	// present in the base impossible for the user to delete. Older clients omit
	// it and receive conservative channel-media preservation.
	DescriptionBase *string  `json:"description_base,omitempty"`
	Status          *string  `json:"status"`
	Priority        *string  `json:"priority"`
	AssigneeType    *string  `json:"assignee_type"`
	AssigneeID      *string  `json:"assignee_id"`
	Position        *float64 `json:"position"`
	StartDate       *string  `json:"start_date"`
	DueDate         *string  `json:"due_date"`
	ParentIssueID   *string  `json:"parent_issue_id"`
	ProjectID       *string  `json:"project_id"`
	Stage           *int32   `json:"stage"`
	// AttachmentIDs lets the description editor bind newly uploaded files to
	// this issue so they surface in `GET /api/issues/:id/attachments` and the
	// editor's preview Eye keeps working past a refresh. Existing bindings
	// are idempotent — re-sending the same id is a no-op.
	AttachmentIDs []string `json:"attachment_ids"`
	// SuppressRun, when true, applies the assignee/status change as usual but
	// skips starting the agent run this write would otherwise trigger
	// ("暂时不启动" — MUL-3375). It is not an undo: the change takes effect and
	// the issue can be run later via manual run/rerun. Optional; omitted or
	// false keeps today's behavior. Mirrors comment suppress_agent_ids.
	SuppressRun bool `json:"suppress_run,omitempty"`
	// HandoffNote is an optional free-text instruction injected into the run's
	// opening context when this write starts an agent/squad run ("交接说明" —
	// MUL-3375). Only consumed when a run actually starts: SuppressRun=true or
	// a parked/non-triggering write drops it. Never fabricates a comment.
	HandoffNote string `json:"handoff_note,omitempty"`
}

// New delivery controls are strict even though legacy issue fields retain their
// established decoding behavior. Only these controls are checked for duplicates
// here; old batch update objects still merge as before.
func issueDeliveryControlFields(raw []byte, controls map[string]json.RawMessage) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	token, err := decoder.Token()
	if err != nil || token != json.Delim('{') {
		return service.DeliveryCompletionError{Status: 400, Code: "invalid_issue_update"}
	}
	for decoder.More() {
		keyToken, err := decoder.Token()
		if err != nil {
			return err
		}
		key, ok := keyToken.(string)
		if !ok {
			return service.DeliveryCompletionError{Status: 400, Code: "invalid_issue_update"}
		}
		var value json.RawMessage
		if err = decoder.Decode(&value); err != nil {
			return err
		}
		lower := strings.ToLower(key)
		if lower != "completion" && lower != "project_change_reason" && lower != "skip" {
			continue
		}
		if key != lower {
			return service.DeliveryCompletionError{Status: 400, Code: "invalid_issue_update"}
		}
		if _, seen := controls[key]; seen {
			return service.DeliveryCompletionError{Status: 400, Code: "invalid_issue_update"}
		}
		controls[key] = value
	}
	if _, err = decoder.Token(); err != nil {
		return err
	}
	if _, err = decoder.Token(); err != io.EOF {
		return service.DeliveryCompletionError{Status: 400, Code: "invalid_issue_update"}
	}
	return nil
}
func parseIssueDeliveryControls(fields map[string]json.RawMessage) (*service.DeliveryCompletionBinding, string, error) {
	if _, ok := fields["skip"]; ok {
		return nil, "", service.DeliveryCompletionError{Status: 409, Code: "delivery_skip_not_supported"}
	}
	var completion *service.DeliveryCompletionBinding
	if raw, ok := fields["completion"]; ok {
		binding, err := service.ParseDeliveryCompletionBinding(raw)
		if err != nil {
			return nil, "", err
		}
		completion = &binding
	}
	reason := ""
	if raw, ok := fields["project_change_reason"]; ok {
		if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) || json.Unmarshal(raw, &reason) != nil {
			return nil, "", service.DeliveryCompletionError{Status: 400, Code: "invalid_issue_update"}
		}
		reason = strings.TrimSpace(reason)
		if reason == "" || !utf8.ValidString(reason) || strings.ContainsRune(reason, 0) || utf8.RuneCountInString(reason) > 1000 {
			return nil, "", service.DeliveryCompletionError{Status: 400, Code: "invalid_issue_update"}
		}
	}
	return completion, reason, nil
}
func validateIssueDeliveryControls(raw []byte, req *UpdateIssueRequest) error {
	fields := map[string]json.RawMessage{}
	if err := issueDeliveryControlFields(raw, fields); err != nil {
		return err
	}
	completion, reason, err := parseIssueDeliveryControls(fields)
	if err != nil {
		return err
	}
	if completion != nil && req.ExpectedRevision != nil && *req.ExpectedRevision != completion.ExpectedIssueRevision {
		return service.DeliveryCompletionError{Status: 400, Code: "invalid_issue_update"}
	}
	req.Completion = completion
	if _, ok := fields["project_change_reason"]; ok {
		req.ProjectChangeReason = &reason
	}
	return nil
}

type issueUpdateOutcome struct {
	AttachmentsChanged bool
	CompletionReceipt  *service.DeliveryCompletionReceipt
	Replayed           bool
}

// A commit error is deliberately not unwrapped into the old safe lock retry.
// The caller must retain uncertainty instead of trying another write.
type issueUpdateCommitUnknown struct{ cause error }

func (e *issueUpdateCommitUnknown) Error() string { return "issue update commit outcome is unknown" }
func writeIssueDeliveryError(w http.ResponseWriter, err error) bool {
	var failure service.DeliveryCompletionError
	var unknown *issueUpdateCommitUnknown
	if errors.As(err, &unknown) {
		writeDeliveryCompletionError(w, err, true)
		return true
	}
	if errors.As(err, &failure) {
		writeDeliveryCompletionError(w, err, false)
		return true
	}
	return false
}
func deliveryCredentialForIssueRequest(r *http.Request) service.ArtifactCredentialSnapshot {
	p, _ := auth.AuthenticatedPrincipalFromContext(r.Context())
	if p.Kind != auth.CredentialTask && (r.Header.Get("X-Agent-ID") != "" || r.Header.Get("X-Task-ID") != "") {
		p.AgentActor = true
	}
	return artifactCredentialSnapshot(r.Context(), p)
}
func issueDeliveryCandidate(before db.Issue, params db.UpdateIssueParams) db.Issue {
	after := before
	if params.Title.Valid {
		after.Title = params.Title.String
	}
	if params.Description.Valid {
		after.Description = params.Description
	}
	if params.Status.Valid {
		after.Status = params.Status.String
	}
	if params.Priority.Valid {
		after.Priority = params.Priority.String
	}
	if params.Position.Valid {
		after.Position = params.Position.Float64
	}
	after.AssigneeType, after.AssigneeID = params.AssigneeType, params.AssigneeID
	after.StartDate, after.DueDate = params.StartDate, params.DueDate
	after.ParentIssueID, after.ProjectID, after.Stage = params.ParentIssueID, params.ProjectID, params.Stage
	return after
}

func mergeIssueChannelMediaDescription(current, incoming string, base *string, attachments []db.Attachment) string {
	currentIDs := channelmedia.MarkedIDs(current)
	if len(currentIDs) == 0 {
		return incoming
	}

	baseIDs := map[string]bool{}
	if base != nil {
		for _, id := range channelmedia.MarkedIDs(*base) {
			baseIDs[id] = true
		}
	}
	attachmentsByID := make(map[string]db.Attachment, len(attachments))
	for _, attachment := range attachments {
		attachmentsByID[uuidToString(attachment.ID)] = attachment
	}

	merged := incoming
	for _, id := range currentIDs {
		attachment, exists := attachmentsByID[id]
		if !exists {
			// A deleted attachment must not be resurrected from stale Markdown.
			continue
		}
		downloadPath := channelmedia.DownloadPath(id)
		hasLink := strings.Contains(merged, downloadPath)
		knownToEditor := base != nil && baseIDs[id]
		if knownToEditor && !hasLink {
			// The editor adopted this media and then removed its link: preserve
			// the user's explicit deletion rather than treating it as a race.
			continue
		}
		if !hasLink {
			merged = channelmedia.Append(merged, channelmedia.Block(
				id,
				attachment.Filename,
				strings.HasPrefix(attachment.ContentType, "image/"),
			))
			continue
		}
		// Tiptap may omit HTML comments when serializing an otherwise intact
		// image. Restore provenance without duplicating the visible link.
		if !channelmedia.HasMarker(merged, id) {
			merged = channelmedia.Append(merged, channelmedia.Marker(id))
		}
	}
	return merged
}

// assigneeFieldsTouched reports whether a request body named either assignee
// field. An explicit null decodes to a nil pointer, so the decoded request
// alone cannot tell "clear the assignee" apart from "leave it alone".
func assigneeFieldsTouched(rawFields map[string]json.RawMessage) bool {
	_, typeTouched := rawFields["assignee_type"]
	_, idTouched := rawFields["assignee_id"]
	return typeTouched || idTouched
}

func refreshUntouchedNullableIssueParams(params *db.UpdateIssueParams, current db.Issue, rawFields map[string]json.RawMessage) {
	_, assigneeTypeTouched := rawFields["assignee_type"]
	_, assigneeIDTouched := rawFields["assignee_id"]
	// Assignee type and id form one validated value. If either half was
	// supplied, retain the pre-validation counterpart in params rather than
	// combining the supplied half with a concurrently-written counterpart that
	// has never been validated with it.
	if !assigneeTypeTouched && !assigneeIDTouched {
		params.AssigneeType = current.AssigneeType
		params.AssigneeID = current.AssigneeID
	}
	if _, touched := rawFields["start_date"]; !touched {
		params.StartDate = current.StartDate
	}
	if _, touched := rawFields["due_date"]; !touched {
		params.DueDate = current.DueDate
	}
	if _, touched := rawFields["parent_issue_id"]; !touched {
		params.ParentIssueID = current.ParentIssueID
	}
	if _, touched := rawFields["project_id"]; !touched {
		params.ProjectID = current.ProjectID
	}
	if _, touched := rawFields["stage"]; !touched {
		params.Stage = current.Stage
	}
}

var errIssueFieldConflict = errors.New("issue text field conflict")

type issueUpdateAccessError struct {
	status  int
	message string
}

func (e *issueUpdateAccessError) Error() string { return e.message }
func writeIssueUpdateAccessError(w http.ResponseWriter, err error) bool {
	var access *issueUpdateAccessError
	if !errors.As(err, &access) {
		return false
	}
	writeError(w, access.status, access.message)
	return true
}

func writeIssueProjectAssociationError(w http.ResponseWriter, err error) bool {
	if errors.Is(err, service.ErrProjectNotFound) {
		writeError(w, http.StatusBadRequest, "project not found in this workspace")
		return true
	}
	if service.IsProjectAssociationBusy(err) {
		writeError(w, http.StatusConflict, "project changed concurrently; retry the operation")
		return true
	}
	return false
}

func (h *Handler) updateIssueAtomically(r *http.Request, workspaceID pgtype.UUID, params db.UpdateIssueParams, rawFields map[string]json.RawMessage, titleBase, descriptionBase *string, attachmentIDs []pgtype.UUID, statusKey string) (db.Issue, db.Issue, issueUpdateOutcome, error) {
	ctx := r.Context()
	completion, reason, err := parseIssueDeliveryControls(rawFields)
	if err != nil {
		return db.Issue{}, db.Issue{}, issueUpdateOutcome{}, err
	}
	credential := deliveryCredentialForIssueRequest(r)
	actorType, actorID := h.resolveActor(r, requestUserID(r), uuidToString(workspaceID))
	actor, err := json.Marshal(map[string]string{"type": actorType, "id": actorID, "user_id": requestUserID(r)})
	if err != nil {
		return db.Issue{}, db.Issue{}, issueUpdateOutcome{}, err
	}
	userID, err := util.ParseUUID(requestUserID(r))
	if err != nil {
		return db.Issue{}, db.Issue{}, issueUpdateOutcome{}, err
	}
	operationID := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	if completion != nil {
		operationID, err = util.ParseUUID(completion.OperationID)
		if err != nil {
			return db.Issue{}, db.Issue{}, issueUpdateOutcome{}, err
		}
	}
	authorize := func(tx pgx.Tx, params db.UpdateIssueParams) error {
		scoped := *h
		scoped.Queries = h.Queries.WithTx(tx)
		scoped.DB = tx
		if actorType == "agent" {
			agentUUID, e := util.ParseUUID(actorID)
			if e != nil {
				return &issueUpdateAccessError{403, "actor unavailable"}
			}
			agent, e := scoped.Queries.LockLifecycleAgent(ctx, db.LockLifecycleAgentParams{ID: agentUUID, WorkspaceID: workspaceID})
			if errors.Is(e, pgx.ErrNoRows) {
				return &issueUpdateAccessError{403, "actor unavailable"}
			}
			if e != nil {
				return e
			}
			// Task identity/originator authorization must remain current until commit.
			// NOWAIT preserves the issue/task ordering of execution writers.
			if taskID := r.Header.Get("X-Task-ID"); taskID != "" {
				taskUUID, e := util.ParseUUID(taskID)
				if e != nil {
					return &issueUpdateAccessError{403, "actor task unavailable"}
				}
				task, e := scoped.Queries.LockLifecycleOriginTask(ctx, db.LockLifecycleOriginTaskParams{ID: taskUUID, WorkspaceID: workspaceID})
				if errors.Is(e, pgx.ErrNoRows) {
					return &issueUpdateAccessError{403, "actor task unavailable"}
				}
				if e != nil {
					return e
				}
				if task.AgentID != agentUUID {
					return &issueUpdateAccessError{403, "actor task unavailable"}
				}
			}

			if agent.ArchivedAt.Valid {
				return &issueUpdateAccessError{403, "actor unavailable"}
			}
			if (params.Status.Valid || requestTouchesIssueDirection(rawFields) || len(rawFields["current_iteration_id"]) > 0) && !service.AutonomyAtLeast(agent.AutonomyLevel, service.AutonomyContributor) {
				action := "change an issue's status or assignee"
				if len(rawFields["current_iteration_id"]) > 0 {
					action = "change an issue's iteration"
				}
				return &issueUpdateAccessError{403, autonomyDenialMessage(agent.AutonomyLevel, service.AutonomyContributor, action)}
			}
		}
		currentType, currentActor := scoped.resolveActor(r, requestUserID(r), uuidToString(workspaceID))
		if currentType != actorType || currentActor != actorID {
			return &issueUpdateAccessError{403, "actor authorization changed"}
		}
		_, touchedType := rawFields["assignee_type"]
		_, touchedID := rawFields["assignee_id"]
		if touchedType || touchedID {
			if params.AssigneeID.Valid {
				var e error
				var agent db.Agent
				switch params.AssigneeType.String {
				case "member":
					var members []pgtype.UUID
					members, e = scoped.Queries.LockProjectUpdateRecipients(ctx, db.LockProjectUpdateRecipientsParams{WorkspaceID: workspaceID, UserIds: []pgtype.UUID{params.AssigneeID}})
					if e == nil && len(members) != 1 {
						return &issueUpdateAccessError{400, "assignee unavailable"}
					}
				case "agent":
					agent, e = scoped.Queries.LockLifecycleAgent(ctx, db.LockLifecycleAgentParams{ID: params.AssigneeID, WorkspaceID: workspaceID})
				case "squad":
					var squad db.Squad
					squad, e = scoped.Queries.LockLifecycleSquad(ctx, db.LockLifecycleSquadParams{ID: params.AssigneeID, WorkspaceID: workspaceID})
					if e == nil {
						agent, e = scoped.Queries.LockLifecycleAgent(ctx, db.LockLifecycleAgentParams{ID: squad.LeaderID, WorkspaceID: workspaceID})
					}
				}
				if errors.Is(e, pgx.ErrNoRows) {
					return &issueUpdateAccessError{400, "assignee unavailable"}
				}
				if e != nil {
					return e
				}
				if agent.ID.Valid && agent.PermissionMode == "public_to" {
					targets, e := scoped.Queries.LockProjectUpdateEvidenceTargets(ctx, agent.ID)
					if e != nil {
						return e
					}
					effectiveUser := scoped.invokeOriginatorFromRequest(r, actorType, actorID)
					if !loadedInvocationDecision(agent, targets, effectiveUser, actorType == "member", actorType == "agent") {
						return &issueUpdateAccessError{403, "you do not have permission to assign work to this " + params.AssigneeType.String}
					}
				}
			}
			if status, message := scoped.validateAssigneePair(ctx, r, uuidToString(workspaceID), params.AssigneeType, params.AssigneeID); status != 0 {
				return &issueUpdateAccessError{status, message}
			}
		}

		return nil
	}

	var issue, current db.Issue
	var outcome issueUpdateOutcome
	err = h.withDeliveryRefresh(ctx, func(writeCtx context.Context) error {
		attempt := func() error {
			var attemptErr error
			issue, current, outcome, attemptErr = h.updateIssueAtomicallyOnce(writeCtx, workspaceID, params, rawFields, titleBase, descriptionBase, attachmentIDs, statusKey, userID, actor, operationID, authorize, completion, credential, reason)
			return attemptErr
		}
		if completion != nil {
			return attempt()
		}
		return service.RetryProjectAssociationTransaction(writeCtx, attempt)
	})
	return issue, current, outcome, err
}

// The five statements are pipelined, not merged: PostgreSQL executes them in
// order with separate READ COMMITTED statement snapshots. Their SQL mirrors
// workspace.sql, subscriber.sql and issue_status.sql; the equivalence test must
// change with those authoritative lock definitions. Consume/close the batch
// before the current-iteration lookup or any business write. The lookup needs
// a fresh snapshot after a possibly waiting iteration fence.
var issueWriteFenceSQL = []string{
	"-- name: LockWorkspaceForChatSessionCreate :one\nSELECT id FROM workspace WHERE id = $1 FOR KEY SHARE;",
	"-- name: LockSubscriberWrites :exec\nSELECT pg_advisory_xact_lock(hashtext(($1::uuid)::text),hashtext(($2::uuid)::text));",
	"-- name: LockActiveMember :one\nSELECT id FROM member WHERE user_id = $1 AND workspace_id = $2 FOR SHARE;",
	"-- name: LockIssueStatusCatalogShared :exec\nSELECT pg_advisory_xact_lock_shared(hashtextextended($1::uuid::text || ':issue_status', 0));",
	iteration.WorkspaceFenceSQL,
}

func lockIssueWriteFences(ctx context.Context, tx pgx.Tx, workspaceID, userID pgtype.UUID) error {
	batch := &pgx.Batch{}
	batch.Queue(issueWriteFenceSQL[0], workspaceID)
	batch.Queue(issueWriteFenceSQL[1], workspaceID, userID)
	batch.Queue(issueWriteFenceSQL[2], userID, workspaceID)
	batch.Queue(issueWriteFenceSQL[3], workspaceID)
	batch.Queue(issueWriteFenceSQL[4], workspaceID)
	results := tx.SendBatch(ctx, batch)
	defer results.Close()
	var id pgtype.UUID
	if err := results.QueryRow().Scan(&id); err != nil {
		return err
	}
	if _, err := results.Exec(); err != nil {
		return err
	}
	if err := results.QueryRow().Scan(&id); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return &issueUpdateAccessError{403, "workspace membership required"}
		}
		return err
	}
	if _, err := results.Exec(); err != nil {
		return err
	}
	if _, err := results.Exec(); err != nil {
		return err
	}
	return results.Close()
}

// These remain separate statements after the fence and status validation.
// Pipelining saves one round trip without reversing iteration-before-issue
// locking or sharing a pre-wait SQL snapshot. Keep the authoritative-query
// equivalence test in sync when either locking query changes.
var issueReadLockSQL = []string{
	"-- name: LockIssueIteration :one\nSELECT i.* FROM iteration i JOIN issue x ON x.workspace_id = i.workspace_id AND x.current_iteration_id = i.id WHERE x.workspace_id = $1 AND x.id = $2 FOR UPDATE OF i;",
	"-- name: LockIssueForDescriptionUpdate :one\nSELECT * FROM issue WHERE id = $1 AND workspace_id = $2 FOR UPDATE;",
}

func lockIssueReadRows(ctx context.Context, tx pgx.Tx, workspaceID, issueID pgtype.UUID) (db.Iteration, db.Issue, error) {
	batch := &pgx.Batch{}
	batch.Queue(issueReadLockSQL[0], workspaceID, issueID)
	batch.Queue(issueReadLockSQL[1], issueID, workspaceID)
	results := tx.SendBatch(ctx, batch)
	defer results.Close()
	rows, err := results.Query()
	if err != nil {
		return db.Iteration{}, db.Issue{}, err
	}
	lockedIteration, err := pgx.CollectExactlyOneRow(rows, pgx.RowToStructByName[db.Iteration])
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return db.Iteration{}, db.Issue{}, err
	}
	rows, err = results.Query()
	if err != nil {
		return db.Iteration{}, db.Issue{}, fmt.Errorf("lock issue for update: %w", err)
	}
	current, err := pgx.CollectExactlyOneRow(rows, pgx.RowToStructByName[db.Issue])
	if err != nil {
		return db.Iteration{}, db.Issue{}, fmt.Errorf("lock issue for update: %w", err)
	}
	if err := results.Close(); err != nil {
		return db.Iteration{}, db.Issue{}, err
	}
	return lockedIteration, current, nil
}

func (h *Handler) updateIssueAtomicallyOnce(ctx context.Context, workspaceID pgtype.UUID, params db.UpdateIssueParams, rawFields map[string]json.RawMessage, titleBase, descriptionBase *string, attachmentIDs []pgtype.UUID, statusKey string, userID pgtype.UUID, actor json.RawMessage, operationID pgtype.UUID, authorize func(pgx.Tx, db.UpdateIssueParams) error, completion *service.DeliveryCompletionBinding, credential service.ArtifactCredentialSnapshot, projectReason string) (db.Issue, db.Issue, issueUpdateOutcome, error) {
	if h.TxStarter == nil {
		return db.Issue{}, db.Issue{}, issueUpdateOutcome{}, errors.New("atomic issue update requires transaction starter")
	}
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return db.Issue{}, db.Issue{}, issueUpdateOutcome{}, fmt.Errorf("begin atomic issue update: %w", err)
	}
	defer tx.Rollback(ctx)

	qtx := h.Queries.WithTx(tx)
	if err := lockIssueWriteFences(ctx, tx, workspaceID, userID); err != nil {
		return db.Issue{}, db.Issue{}, issueUpdateOutcome{}, err
	}
	if len(rawFields["current_iteration_id"]) > 0 {
		issue, current, err := h.updateIssueIterationInTx(ctx, tx, workspaceID, params, rawFields, actor, operationID, authorize)
		if err != nil {
			return db.Issue{}, current, issueUpdateOutcome{}, err
		}
		if err = tx.Commit(ctx); err != nil {
			return db.Issue{}, current, issueUpdateOutcome{}, &issueUpdateCommitUnknown{cause: err}
		}
		return issue, current, issueUpdateOutcome{}, nil
	}

	// This path opens its own transaction, so it carries the archive-race guard
	// itself rather than going through runWithIssueStatusGuard. The catalog lock
	// must precede both attachment and issue row locks everywhere. (MUL-6243)
	if err := assertIssueStatusStillActive(ctx, qtx, workspaceID, statusKey); err != nil {
		return db.Issue{}, db.Issue{}, issueUpdateOutcome{}, err
	}
	var lockedIteration db.Iteration
	var current db.Issue
	auxiliaryChanges := false
	if len(attachmentIDs) == 0 {
		lockedIteration, current, err = lockIssueReadRows(ctx, tx, workspaceID, params.ID)
		if err != nil {
			return db.Issue{}, db.Issue{}, issueUpdateOutcome{}, err
		}
	} else {
		lockedIteration, err = iteration.LockIssueIteration(ctx, tx, workspaceID, params.ID)
		if err != nil {
			return db.Issue{}, db.Issue{}, issueUpdateOutcome{}, err
		}
		if eligible, err := qtx.LockAttachmentsForIssueLink(ctx, db.LockAttachmentsForIssueLinkParams{
			WorkspaceID:   workspaceID,
			AttachmentIds: attachmentIDs,
		}); err != nil {
			return db.Issue{}, db.Issue{}, issueUpdateOutcome{}, fmt.Errorf("lock issue attachments: %w", err)
		} else {
			auxiliaryChanges = len(eligible) > 0
		}
		current, err = qtx.LockIssueForDescriptionUpdate(ctx, db.LockIssueForDescriptionUpdateParams{
			ID:          params.ID,
			WorkspaceID: workspaceID,
		})
		if err != nil {
			return db.Issue{}, db.Issue{}, issueUpdateOutcome{}, fmt.Errorf("lock issue for update: %w", err)
		}
	}

	if err := service.CheckFeatureDeliveryRefreshIssue(ctx, current); err != nil {
		return db.Issue{}, current, issueUpdateOutcome{}, err
	}
	if shared, checkErr := qtx.IsCollaborationIssue(ctx, current.ID); checkErr != nil {
		return db.Issue{}, current, issueUpdateOutcome{}, checkErr
	} else if shared {
		return db.Issue{}, current, issueUpdateOutcome{}, &issueUpdateAccessError{409, "unsupported_collaboration_action"}
	}
	if err := issueAdmissionMutation(current, rawFields); err != nil {
		return db.Issue{}, current, issueUpdateOutcome{}, err
	}
	if params.Title.Valid && titleBase != nil && current.Title != *titleBase && current.Title != params.Title.String {
		return db.Issue{}, current, issueUpdateOutcome{}, errIssueFieldConflict
	}

	if params.Description.Valid {
		attachments, listErr := qtx.ListAttachmentsByIssue(ctx, db.ListAttachmentsByIssueParams{
			IssueID:     current.ID,
			WorkspaceID: current.WorkspaceID,
		})
		if listErr != nil {
			return db.Issue{}, current, issueUpdateOutcome{}, fmt.Errorf("list issue attachments for description merge: %w", listErr)
		}
		currentDescription := ""
		if current.Description.Valid {
			currentDescription = current.Description.String
		}
		incomingDescription := params.Description.String
		if descriptionBase != nil && currentDescription != *descriptionBase && currentDescription != incomingDescription {
			baseWithLateMedia := mergeIssueChannelMediaDescription(currentDescription, *descriptionBase, descriptionBase, attachments)
			if currentDescription != baseWithLateMedia {
				return db.Issue{}, current, issueUpdateOutcome{}, errIssueFieldConflict
			}
		}
		params.Description = pgtype.Text{
			String: mergeIssueChannelMediaDescription(currentDescription, incomingDescription, descriptionBase, attachments),
			Valid:  true,
		}
	}
	refreshUntouchedNullableIssueParams(&params, current, rawFields)
	// Deletion locks the project before clearing issue references. Never wait
	// for that project while retaining this issue lock; retry the whole write.
	if params.ProjectID.Valid {
		if _, err := qtx.LockProjectForAssociationNowait(ctx, db.LockProjectForAssociationNowaitParams{ID: params.ProjectID, WorkspaceID: workspaceID}); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return db.Issue{}, current, issueUpdateOutcome{}, service.ErrProjectNotFound
			}
			return db.Issue{}, current, issueUpdateOutcome{}, err
		}
	}
	if params.ParentIssueID.Valid && params.ParentIssueID != current.ParentIssueID {
		if err := admission.Check(ctx, qtx, params.ParentIssueID); err != nil {
			return db.Issue{}, current, issueUpdateOutcome{}, err
		}
	}

	if err := authorize(tx, params); err != nil {
		return db.Issue{}, current, issueUpdateOutcome{}, err
	}
	candidate := issueDeliveryCandidate(current, params)
	// Stage child admission is decided here, in the actual write transaction
	// shared by Update, Move and Batch, from the verified actor of this request.
	var stageActor struct {
		Type string `json:"type"`
	}
	if err = json.Unmarshal(actor, &stageActor); err != nil {
		return db.Issue{}, current, issueUpdateOutcome{}, err
	}
	if err = service.CheckStageChildUpdateInTx(ctx, tx, current, candidate, stageActor.Type == "agent" || credential.Principal.AgentActor); err != nil {
		return db.Issue{}, current, issueUpdateOutcome{}, err
	}
	if completion == nil {
		if err = service.CheckDeliveryProjectChangeInTx(ctx, tx, current, candidate, credential, projectReason, operationID); err != nil {
			return db.Issue{}, current, issueUpdateOutcome{}, err
		}
	}
	var prepared service.DeliveryPrepareResult
	if completion != nil || (params.Status.Valid && params.Status.String != current.Status) {
		var position *float64
		if params.Position.Valid {
			value := params.Position.Float64
			position = &value
		}
		prepared, err = service.PrepareDeliveryMutationInTx(ctx, tx, service.DeliveryMutationIntent{Before: current, Candidate: candidate, Completion: completion, Credential: credential, RequestedPosition: position, AuxiliaryChanges: auxiliaryChanges, Metrics: h.Metrics})
		if err != nil {
			return db.Issue{}, current, issueUpdateOutcome{}, err
		}
		switch prepared.State {
		case service.DeliveryNotApplicable:
			if completion != nil {
				return db.Issue{}, current, issueUpdateOutcome{}, service.DeliveryCompletionError{Status: 503, Code: "delivery_completion_unavailable"}
			}
		case service.DeliveryPrepared:
			if prepared.Prepared == nil {
				return db.Issue{}, current, issueUpdateOutcome{}, service.DeliveryCompletionError{Status: 503, Code: "delivery_completion_unavailable"}
			}
		case service.DeliveryReplayed:
			if prepared.Receipt == nil {
				return db.Issue{}, current, issueUpdateOutcome{}, service.DeliveryCompletionError{Status: 503, Code: "delivery_completion_unavailable"}
			}
		default:
			return db.Issue{}, current, issueUpdateOutcome{}, service.DeliveryCompletionError{Status: 503, Code: "delivery_completion_unavailable"}
		}
		if prepared.State == service.DeliveryReplayed {
			if err = tx.Commit(ctx); err != nil {
				return db.Issue{}, current, issueUpdateOutcome{}, &issueUpdateCommitUnknown{cause: err}
			}
			return current, current, issueUpdateOutcome{Replayed: true, CompletionReceipt: prepared.Receipt}, nil
		}
	}
	if completion != nil {
		if err = service.CheckDeliveryProjectChangeInTx(ctx, tx, current, candidate, credential, projectReason, operationID); err != nil {
			return db.Issue{}, current, issueUpdateOutcome{}, err
		}
	}
	if completion != nil {
		params.ExpectedRevision = pgtype.Int8{Int64: completion.ExpectedIssueRevision, Valid: true}
	}
	record, err := iteration.PrepareIssueRecord(ctx, tx, current, lockedIteration)
	if err != nil {
		return db.Issue{}, current, issueUpdateOutcome{}, err
	}

	issue, err := qtx.UpdateIssue(ctx, params)
	if err != nil {
		return db.Issue{}, current, issueUpdateOutcome{}, fmt.Errorf("update locked issue: %w", err)
	}
	if issue.ParentIssueID != current.ParentIssueID {
		// Budget membership follows the move in the same transaction. It
		// records what a later budget gate would refuse; it never refuses.
		if err = service.BindIssueBudgetOnReparent(ctx, qtx, issue); err != nil {
			return db.Issue{}, current, issueUpdateOutcome{}, err
		}
	}

	attachmentsChanged := false
	if len(attachmentIDs) > 0 {
		linked, linkErr := qtx.LinkAttachmentsToIssue(ctx, db.LinkAttachmentsToIssueParams{
			IssueID:       issue.ID,
			WorkspaceID:   issue.WorkspaceID,
			AttachmentIds: attachmentIDs,
			BumpRevision:  issue.Revision == current.Revision,
		})
		if linkErr != nil {
			return db.Issue{}, current, issueUpdateOutcome{}, fmt.Errorf("link issue attachments: %w", linkErr)
		}
		attachmentsChanged = linked.LinkedCount > 0
		if linked.IssueRevision > 0 {
			issue, err = qtx.GetIssueInWorkspace(ctx, db.GetIssueInWorkspaceParams{
				ID:          issue.ID,
				WorkspaceID: issue.WorkspaceID,
			})
			if err != nil {
				return db.Issue{}, current, issueUpdateOutcome{}, fmt.Errorf("reload issue after attachment link: %w", err)
			}
		}
	}
	if err := iteration.RecordIssueChange(ctx, tx, record, issue, actor, operationID); err != nil {
		return db.Issue{}, current, issueUpdateOutcome{}, err
	}

	outcome := issueUpdateOutcome{AttachmentsChanged: attachmentsChanged}
	if prepared.State == service.DeliveryPrepared {
		receipt, e := service.FinishDeliveryMutationInTx(ctx, tx, prepared.Prepared, issue, service.DeliveryWriterResult{})
		if e != nil {
			return db.Issue{}, current, issueUpdateOutcome{}, e
		}
		outcome.CompletionReceipt = &receipt
	}

	if err := tx.Commit(ctx); err != nil {
		return db.Issue{}, current, issueUpdateOutcome{}, &issueUpdateCommitUnknown{cause: err}
	}
	if issue.ParentIssueID != current.ParentIssueID || issue.Title != current.Title || issue.AdmissionStatus != current.AdmissionStatus {
		h.IssueService.PublishCollaborationChildrenChanged(ctx, current.ParentIssueID, issue.ParentIssueID)
	}
	return issue, current, outcome, nil
}

func (h *Handler) UpdateIssue(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	prevIssue, ok := h.loadIssueForUserWithCollaborationUpdate(w, r, id, true)
	if !ok {
		return
	}
	userID := requestUserID(r)
	workspaceID := uuidToString(prevIssue.WorkspaceID)

	// Read body as raw bytes so we can detect which fields were explicitly sent.
	bodyBytes, err := io.ReadAll(r.Body)
	if err != nil {
		writeError(w, http.StatusBadRequest, "failed to read request body")
		return
	}

	var req UpdateIssueRequest
	if err := json.Unmarshal(bodyBytes, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if err := validateIssueDeliveryControls(bodyBytes, &req); err != nil {
		writeDeliveryCompletionError(w, err, false)
		return
	}
	if h.handleLegacyCollaborationUpdate(w, r, prevIssue, bodyBytes, req) {
		return
	}

	// Track which fields were explicitly present in JSON (even if null)
	if len(req.CurrentIterationID) > 0 || len(req.IterationRolloverCount) > 0 {
		h.updateIssueIterationAssignment(w, r, prevIssue, bodyBytes, req)
		return
	}

	var rawFields map[string]json.RawMessage
	json.Unmarshal(bodyBytes, &rawFields)
	if writeIssueAdmissionError(w, issueAdmissionMutation(prevIssue, rawFields)) {
		return
	}

	// Autonomy: an Observer analyses and comments, so it must not move work.
	// Everything else about this endpoint is unchanged, including for agent actors —
	// it is specifically status and assignment that decide what the workspace does
	// next. Agents with no declared level pass, which is every agent created before
	// role templates existed.
	//
	// Presence in rawFields OR a non-nil decoded pointer. Presence alone is what
	// catches an explicitly null assignee_id ("unassign" decodes to a nil pointer);
	// the pointers are what catch a key whose case the raw map cannot match, since
	// encoding/json fills the struct case-insensitively. Either check alone has a
	// hole.
	if requestSetsIssueDirection(rawFields, req.Status, req.AssigneeType, req.AssigneeID) {
		if !h.requireAgentAutonomy(w, r, workspaceID, service.AutonomyContributor, "change an issue's status or assignee") {
			return
		}
	}

	// Pre-fill nullable fields (bare sqlc.narg) with current values
	params := db.UpdateIssueParams{
		ID:            prevIssue.ID,
		AssigneeType:  prevIssue.AssigneeType,
		AssigneeID:    prevIssue.AssigneeID,
		StartDate:     prevIssue.StartDate,
		DueDate:       prevIssue.DueDate,
		ParentIssueID: prevIssue.ParentIssueID,
		ProjectID:     prevIssue.ProjectID,
		Stage:         prevIssue.Stage,
	}
	if req.ExpectedRevision != nil {
		if *req.ExpectedRevision < 1 {
			writeError(w, http.StatusBadRequest, "expected_revision must be a positive integer")
			return
		}
		if req.Completion == nil && prevIssue.Revision != *req.ExpectedRevision {
			writeRevisionConflict(w, "issue", prevIssue.ID, *req.ExpectedRevision, prevIssue.Revision)
			return
		}
		params.ExpectedRevision = pgtype.Int8{Int64: *req.ExpectedRevision, Valid: true}
	}

	// COALESCE fields — only set when explicitly provided
	if req.Title != nil {
		params.Title = pgtype.Text{String: util.SanitizeTextForPostgres(*req.Title), Valid: true}
	}
	if req.Description != nil {
		params.Description = pgtype.Text{String: util.SanitizeTextForPostgres(*req.Description), Valid: true}
		if descActorType, descActorID := h.resolveActor(r, userID, workspaceID); descActorType == "member" {
			if parsed, err := util.ParseUUID(descActorID); err == nil {
				params.DescriptionUpdatedBy = parsed
			}
		}
	}
	// statusKeyForGuard is the resolved key when this request sets a status, and
	// empty otherwise. Empty means "this write does not touch status", which the
	// guard treats as nothing to protect.
	statusKeyForGuard := ""
	if req.Status != nil {
		statusKey, _, ok := h.resolveIssueStatusKeyKind(w, r, prevIssue.WorkspaceID, *req.Status)
		if !ok {
			return
		}
		statusKeyForGuard = statusKey
		params.Status = pgtype.Text{String: statusKey, Valid: true}
	}
	if req.Priority != nil {
		if !validateIssueEnum(w, "priority", *req.Priority, validIssuePriorities) {
			return
		}
		params.Priority = pgtype.Text{String: *req.Priority, Valid: true}
	}
	if req.Position != nil {
		params.Position = pgtype.Float8{Float64: *req.Position, Valid: true}
	}
	// Nullable fields — only override when explicitly present in JSON
	if _, ok := rawFields["assignee_type"]; ok {
		if req.AssigneeType != nil {
			params.AssigneeType = pgtype.Text{String: *req.AssigneeType, Valid: true}
		} else {
			params.AssigneeType = pgtype.Text{Valid: false} // explicit null = unassign
		}
	}
	if _, ok := rawFields["assignee_id"]; ok {
		if req.AssigneeID != nil {
			id, ok := parseUUIDOrBadRequest(w, *req.AssigneeID, "assignee_id")
			if !ok {
				return
			}
			params.AssigneeID = id
		} else {
			params.AssigneeID = pgtype.UUID{Valid: false} // explicit null = unassign
		}
	}
	if _, ok := rawFields["start_date"]; ok {
		if req.StartDate != nil && *req.StartDate != "" {
			d, err := util.ParseCalendarDate(*req.StartDate)
			if err != nil {
				writeError(w, http.StatusBadRequest, "invalid start_date format, expected YYYY-MM-DD")
				return
			}
			params.StartDate = d
		} else {
			params.StartDate = pgtype.Date{Valid: false} // explicit null = clear date
		}
	}
	if _, ok := rawFields["due_date"]; ok {
		if req.DueDate != nil && *req.DueDate != "" {
			d, err := util.ParseCalendarDate(*req.DueDate)
			if err != nil {
				writeError(w, http.StatusBadRequest, "invalid due_date format, expected YYYY-MM-DD")
				return
			}
			params.DueDate = d
		} else {
			params.DueDate = pgtype.Date{Valid: false} // explicit null = clear date
		}
	}
	if _, ok := rawFields["parent_issue_id"]; ok {
		if req.ParentIssueID != nil {
			newParentID, ok := parseUUIDOrBadRequest(w, *req.ParentIssueID, "parent_issue_id")
			if !ok {
				return
			}
			// Cannot set self as parent. Compare against prevIssue.ID (the
			// resolved entity), not the raw URL string — `id` may be an
			// identifier like "MUL-7".
			if newParentID == prevIssue.ID {
				writeError(w, http.StatusBadRequest, "an issue cannot be its own parent")
				return
			}
			// Validate parent exists in the same workspace.
			if _, err := h.Queries.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{
				ID:          newParentID,
				WorkspaceID: prevIssue.WorkspaceID,
			}); err != nil {
				writeError(w, http.StatusBadRequest, "parent issue not found in this workspace")
				return
			}
			// Cycle detection: walk up from the new parent to ensure we don't reach this issue.
			cursor := newParentID
			for depth := 0; depth < 10; depth++ {
				ancestor, err := h.Queries.GetIssue(r.Context(), cursor)
				if err != nil || !ancestor.ParentIssueID.Valid {
					break
				}
				if ancestor.ParentIssueID == prevIssue.ID {
					writeError(w, http.StatusBadRequest, "circular parent relationship detected")
					return
				}
				cursor = ancestor.ParentIssueID
			}
			params.ParentIssueID = newParentID
		} else {
			params.ParentIssueID = pgtype.UUID{Valid: false} // explicit null = remove parent
		}
	}
	if _, ok := rawFields["project_id"]; ok {
		if req.ProjectID != nil {
			projectUUID, ok := parseUUIDOrBadRequest(w, *req.ProjectID, "project_id")
			if !ok {
				return
			}
			if _, err := h.Queries.GetProjectInWorkspace(r.Context(), db.GetProjectInWorkspaceParams{
				ID:          projectUUID,
				WorkspaceID: prevIssue.WorkspaceID,
			}); err != nil {
				if !isNotFound(err) {
					slog.Error("update issue: validate project scope",
						append(logger.RequestAttrs(r), "project_id", uuidToString(projectUUID), "error", err)...)
					writeError(w, http.StatusInternalServerError, "failed to validate project")
					return
				}
				writeError(w, http.StatusBadRequest, "project not found in this workspace")
				return
			}
			params.ProjectID = projectUUID
		} else {
			params.ProjectID = pgtype.UUID{Valid: false}
		}
	}
	if _, ok := rawFields["stage"]; ok {
		if req.Stage != nil {
			if *req.Stage < 1 {
				writeError(w, http.StatusBadRequest, "stage must be >= 1")
				return
			}
			params.Stage = pgtype.Int4{Int32: *req.Stage, Valid: true}
		} else {
			params.Stage = pgtype.Int4{Valid: false} // explicit null = unstage
		}
	}

	// Validate the resulting (assignee_type, assignee_id) pair when the caller
	// touches either field. Existing data on the issue is left alone if the
	// caller is not changing it.
	//
	// The scope is THIS issue: an unattributed autopilot run that verifiably owns
	// the work on it may point it at a private agent, exactly as it may when
	// creating a child under it. Before MUL-6691 this passed nil, so the reported
	// flow — create DRA-109 unassigned, then assign it — was refused even though
	// the identical lineage was accepted on the create path.
	_, touchedType := rawFields["assignee_type"]
	_, touchedID := rawFields["assignee_id"]
	if touchedType || touchedID {
		if status, msg := h.validateAssigneePair(r.Context(), r, workspaceID, params.AssigneeType, params.AssigneeID); status != 0 {
			writeError(w, status, msg)
			return
		}
	}

	attachmentIDs, ok := parseUUIDSliceOrBadRequest(w, req.AttachmentIDs, "attachment_ids")
	if !ok {
		return
	}

	var issue db.Issue
	var outcome issueUpdateOutcome
	var lockedPrev db.Issue
	issue, lockedPrev, outcome, err = h.updateIssueAtomically(r, prevIssue.WorkspaceID, params, rawFields, req.TitleBase, req.DescriptionBase, attachmentIDs, statusKeyForGuard)
	if lockedPrev.ID.Valid {
		prevIssue = lockedPrev
	}

	if err != nil {
		if writeIssueDeliveryError(w, err) {
			return
		}
		if writeIssueUpdateAccessError(w, err) || writeIssueAdmissionError(w, err) || writeIssueProjectAssociationError(w, err) {
			return
		}
		if writeIssueStatusRaceError(w, err) {
			return
		}
		if errors.Is(err, errIssueFieldConflict) {
			writeEditConflict(w, "issue", prevIssue.ID)
			return
		}
		if errors.Is(err, pgx.ErrNoRows) && req.ExpectedRevision != nil {
			current, reloadErr := h.Queries.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{ID: prevIssue.ID, WorkspaceID: prevIssue.WorkspaceID})
			if reloadErr == nil {
				writeRevisionConflict(w, "issue", current.ID, *req.ExpectedRevision, current.Revision)
				return
			}
		}
		slog.Warn("update issue failed", append(logger.RequestAttrs(r), "error", err, "issue_id", id, "workspace_id", workspaceID)...)
		writeError(w, http.StatusInternalServerError, "failed to update issue: "+err.Error())
		return
	}

	// Determine actor identity: agent (via X-Agent-ID header) or member.
	actorType, actorID := h.resolveActor(r, userID, workspaceID)

	prefix := h.getIssuePrefix(r.Context(), issue.WorkspaceID)
	resp := issueToResponse(issue, prefix)
	resp.CompletionReceipt = outcome.CompletionReceipt
	if outcome.Replayed {
		h.fillStatusCategory(r.Context(), issue.WorkspaceID, &resp)
		writeJSON(w, http.StatusOK, resp)
		return
	}
	slog.Info("issue updated", append(logger.RequestAttrs(r), "issue_id", id, "workspace_id", workspaceID)...)

	h.fillStatusCategory(r.Context(), issue.WorkspaceID, &resp)
	if req.Status != nil && prevIssue.Status != issue.Status && (resp.StatusCategory == "done" || resp.StatusCategory == "cancelled") {
		_ = h.Queries.DeleteIssueRemindersByIssue(r.Context(), db.DeleteIssueRemindersByIssueParams{
			WorkspaceID: issue.WorkspaceID,
			IssueID:     issue.ID,
		})
	}
	assigneeChanged := (req.AssigneeType != nil || req.AssigneeID != nil || assigneeFieldsTouched(rawFields)) &&
		(prevIssue.AssigneeType.String != issue.AssigneeType.String || uuidToString(prevIssue.AssigneeID) != uuidToString(issue.AssigneeID))
	statusChanged := req.Status != nil && prevIssue.Status != issue.Status
	priorityChanged := req.Priority != nil && prevIssue.Priority != issue.Priority
	// project_changed gates the client's per-project issue-list refetch the way
	// status/assignee flags gate theirs. Without it the client must diff
	// project_id against its own cache, which breaks once an optimistic local
	// move has overwritten the cached value (MUL-3669 / #4548).
	projectChanged := req.ProjectID != nil && uuidToString(prevIssue.ProjectID) != uuidToString(issue.ProjectID)
	descriptionChanged := req.Description != nil && textToPtr(prevIssue.Description) != resp.Description
	titleChanged := req.Title != nil && prevIssue.Title != issue.Title
	prevStartDate := dateToPtr(prevIssue.StartDate)
	startDateChanged := prevStartDate != resp.StartDate && (prevStartDate == nil) != (resp.StartDate == nil) ||
		(prevStartDate != nil && resp.StartDate != nil && *prevStartDate != *resp.StartDate)
	prevDueDate := dateToPtr(prevIssue.DueDate)
	dueDateChanged := prevDueDate != resp.DueDate && (prevDueDate == nil) != (resp.DueDate == nil) ||
		(prevDueDate != nil && resp.DueDate != nil && *prevDueDate != *resp.DueDate)

	h.publish(protocol.EventIssueUpdated, workspaceID, actorType, actorID, map[string]any{
		"suppress_execution":  !admission.Formal(issue.AdmissionStatus),
		"issue":               resp,
		"assignee_changed":    assigneeChanged,
		"status_changed":      statusChanged,
		"priority_changed":    priorityChanged,
		"project_changed":     projectChanged,
		"start_date_changed":  startDateChanged,
		"due_date_changed":    dueDateChanged,
		"description_changed": descriptionChanged,
		"title_changed":       titleChanged,
		"prev_title":          prevIssue.Title,
		"prev_assignee_type":  textToPtr(prevIssue.AssigneeType),
		"prev_assignee_id":    uuidToPtr(prevIssue.AssigneeID),
		"prev_status":         prevIssue.Status,
		"prev_priority":       prevIssue.Priority,
		"prev_start_date":     prevStartDate,
		"prev_due_date":       prevDueDate,
		"prev_description":    textToPtr(prevIssue.Description),
		"creator_type":        prevIssue.CreatorType,
		"creator_id":          uuidToString(prevIssue.CreatorID),
	})
	if outcome.AttachmentsChanged {
		// The full owner snapshot must be admitted before an auxiliary event at
		// the same revision. Otherwise clients advance only the revision here and
		// reject issue:updated as non-increasing, stranding the old issue fields.
		h.publish(protocol.EventIssueAttachmentsChanged, workspaceID, actorType, actorID, map[string]any{
			"issue_id":       uuidToString(issue.ID),
			"issue_revision": issue.Revision,
		})
	}

	// Reconcile the task queue. Whether this write starts an agent run — and
	// for whom (agent assignee or squad leader) — is decided by the single
	// WillEnqueueRun predicate, shared verbatim with the preview endpoint so
	// the two never drift (MUL-3375).
	//
	// A reassignment intentionally does NOT cancel existing tasks on the issue
	// (#4963 / MUL-4113). The previous "cancel every active task on the issue"
	// was too coarse: it silently dropped unrelated in-flight work (a
	// mention-triggered run for another agent, a squad task) with no requeue,
	// and it self-cancelled a run that reassigned the issue from inside itself.
	// Ownership handoff no longer implies interruption; the new assignee's run,
	// if any, is enqueued by WillEnqueueRun below and runs alongside whatever
	// was already in flight. No status change — not even → cancelled — cancels
	// active tasks: a user clicking "cancel" on an issue has no expectation that
	// it stops in-flight agent runs, so that implicit coupling is gone
	// (MUL-4465). Deleting an issue still cancels its tasks (see DeleteIssue),
	// because the tasks' owning issue ceases to exist.
	if trigger, ok := h.IssueService.WillEnqueueRun(r.Context(),
		service.IssueTriggerInput{
			Issue:           issue,
			PrevStatus:      prevIssue.Status,
			AssigneeChanged: assigneeChanged,
			StatusChanged:   statusChanged,
		},
		h.issueTriggerWriteProbe(r, actorType, actorID, issue),
	); ok && !req.SuppressRun {
		h.dispatchIssueRun(r.Context(), issue, trigger, actorType, actorID, req.HandoffNote)
	}

	// Platform-driven parent notification: when this issue transitions into
	// `done` and has a parent, post a top-level system comment on the parent
	// (MUL-2538 — replaces the agent-prompt rule that caused self-mention
	// loops in PR #2918). The helper guards on transition + parent state and
	// fails best-effort.
	if statusChanged {
		h.notifyParentOfChildDone(r.Context(), prevIssue, issue)
		h.maybeEnqueuePersonalKnowledgeForIssueDone(actorType, actorID, resp.StatusCategory, issue)
	}

	writeJSON(w, http.StatusOK, resp)
}

// validateAssigneePair verifies the (assignee_type, assignee_id) pair refers
// to an existing entity in the workspace. For agent and squad assignees it
// also rejects archived targets and runs the INVOKE gate — canInvokeAgent, not
// the softer canAccessPrivateAgent view gate: assigning an issue produces a
// run, so it must clear the same predicate as chat / @-mention (MUL-3963).
// That means owner-only for a private agent, with NO workspace-admin bypass
// and NO unconditional agent-to-agent bypass — an agent caller (X-Agent-ID) is
// judged by the top-of-chain human originator like everywhere else.
// An autopilot run needs no special case here: since MUL-6951 a scheduled run
// carries its trigger owner's originator, so it is judged by exactly the same
// predicate as that human acting directly.
//
// Returns (statusCode, errorMessage). statusCode == 0 means the pair is valid;
// callers should treat any non-zero status as a rejection and surface it back
// to the client.
func (h *Handler) validateAssigneePair(ctx context.Context, r *http.Request, workspaceID string, assigneeType pgtype.Text, assigneeID pgtype.UUID) (int, string) {
	// Both unset → unassigned issue, valid.
	if !assigneeType.Valid && !assigneeID.Valid {
		return 0, ""
	}
	// Exactly one of type/id provided → callers must always pair them.
	if assigneeType.Valid != assigneeID.Valid {
		return http.StatusBadRequest, "assignee_type and assignee_id must be provided together"
	}
	wsUUID, err := util.ParseUUID(workspaceID)
	if err != nil {
		return http.StatusBadRequest, "invalid workspace_id"
	}
	switch assigneeType.String {
	case "member":
		if _, err := h.Queries.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{
			UserID:      assigneeID,
			WorkspaceID: wsUUID,
		}); err != nil {
			return http.StatusBadRequest, "assignee_id does not refer to a member of this workspace"
		}
		return 0, ""
	case "agent":
		agent, err := h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{
			ID:          assigneeID,
			WorkspaceID: wsUUID,
		})
		if err != nil {
			return http.StatusBadRequest, "assignee_id does not refer to an agent of this workspace"
		}
		if agent.ArchivedAt.Valid {
			return http.StatusBadRequest, "cannot assign to archived agent"
		}
		actorType, actorID := h.resolveActor(r, requestUserID(r), workspaceID)
		effectiveInvoker := h.invokeOriginatorFromRequest(r, actorType, actorID)
		if !h.canInvokeAgent(ctx, agent, actorType, actorID, effectiveInvoker, workspaceID) {
			// Names the missing permission, not the target's configuration: the
			// old "private agent" wording both disclosed the agent's permission
			// mode and was simply wrong for a `public_to` agent scoped to
			// specific people. This is NOT full enumeration-safety — the
			// not-in-workspace branch above still answers 400 where this
			// answers 403, so existence remains observable; the guarantee here
			// is only that the reason no longer names the target's permission
			// mode (MUL-6380 / GH #7180).
			return http.StatusForbidden, "you do not have permission to assign work to this agent"
		}
		return 0, ""
	case "squad":
		squad, err := h.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{
			ID:          assigneeID,
			WorkspaceID: wsUUID,
		})
		if err != nil {
			return http.StatusBadRequest, "assignee_id does not refer to a squad in this workspace"
		}
		if squad.ArchivedAt.Valid {
			return http.StatusBadRequest, "cannot assign to an archived squad"
		}
		leader, err := h.Queries.GetAgent(ctx, squad.LeaderID)
		if err != nil || leader.ArchivedAt.Valid {
			return http.StatusBadRequest, "squad leader is archived; cannot assign to this squad"
		}
		actorType, actorID := h.resolveActor(r, requestUserID(r), workspaceID)
		effectiveInvoker := h.invokeOriginatorFromRequest(r, actorType, actorID)
		if !h.canInvokeAgent(ctx, leader, actorType, actorID, effectiveInvoker, workspaceID) {
			// Same wording rule as the agent branch above; "this squad"
			// avoids disclosing the leader agent's permission mode.
			return http.StatusForbidden, "you do not have permission to assign work to this squad"
		}
		return 0, ""
	default:
		return http.StatusBadRequest, "assignee_type must be 'member', 'agent', or 'squad'"
	}
}

// shouldEnqueueAgentTask returns true when an issue creation or assignment
// should trigger the assigned agent. Backlog issues are skipped — backlog
// acts as a parking lot where issues can be pre-assigned without immediately
// triggering execution. Moving out of backlog is handled separately in
// UpdateIssue.
func (h *Handler) shouldEnqueueAgentTask(ctx context.Context, issue db.Issue) bool {
	// A custom status in the backlog category parks like Backlog. (MUL-6243)
	if issuestatus.Effective(ctx, h.Queries, issue.WorkspaceID, issue.Status) == "backlog" {
		return false
	}
	return h.isAgentAssigneeReady(ctx, issue)
}

// shouldEnqueueAssigneeFallback returns true when comment routing can fall back
// to the issue's assigned agent. Fires for any status — comments are
// conversational and can happen at any stage, including after completion
// (e.g. follow-up questions on a done issue).
//
// Mirrors the private-agent gate that resolveMentionedAgentCommentTriggers applies on the
// @mention path: once an owner/admin assigns a private agent to an issue, the
// agent's UUID is "welded" onto the issue and remains visible to every member
// who can view it. Without this check any of those members could dispatch a new
// task to the private agent simply by commenting (#3300).
func (h *Handler) shouldEnqueueAssigneeFallback(ctx context.Context, issue db.Issue, actorType, actorID string, opts commentTriggerComputeOptions) bool {
	_, hasPending, ok := h.assigneeFallbackAgent(ctx, issue, actorType, actorID, opts)
	return ok && !hasPending
}

func (h *Handler) assigneeFallbackAgent(ctx context.Context, issue db.Issue, actorType, actorID string, opts commentTriggerComputeOptions) (db.Agent, bool, bool) {
	if !issue.AssigneeType.Valid || issue.AssigneeType.String != "agent" || !issue.AssigneeID.Valid {
		return db.Agent{}, false, false
	}
	agent, err := h.Queries.GetAgent(ctx, issue.AssigneeID)
	if err != nil || !agent.RuntimeID.Valid || agent.ArchivedAt.Valid {
		return db.Agent{}, false, false
	}
	if !h.canInvokeAgent(ctx, agent, actorType, actorID, opts.OriginatorUserID, uuidToString(issue.WorkspaceID)) {
		return db.Agent{}, false, false
	}
	// Coalescing queue: pending is still a valid route target, but callers
	// that actually enqueue tasks use this flag to avoid piling on duplicates.
	hasPending, err := h.hasPendingTaskForIssueAndAgent(ctx, issue.ID, issue.AssigneeID, opts)
	if err != nil {
		return db.Agent{}, false, false
	}
	return agent, hasPending, true
}

// isAgentRunningOnIssue reports whether the calling agent's current task
// (identified by X-Task-ID) is running for the exact issue being promoted.
// That is the only true self-loop on backlog→active: the agent flipping
// the same issue its own task is executing for would immediately re-enqueue
// itself, complete the run, flip again, and so on.
//
// Same-agent cross-issue handoff (Agent A finishing a task on issue I1 then
// promoting issue I2 — even when I2 is also assigned to A) is NOT a loop
// and must fire; that is the documented serial sub-task chain. Member
// actors never match.
//
// X-Task-ID is guaranteed to be present and consistent when actorType is
// "agent": resolveActor demotes the actor to "member" otherwise (handler.go
// resolveActor). We still recheck defensively — a future caller could pass
// agent identity through a different path.
func (h *Handler) isAgentRunningOnIssue(r *http.Request, actorType string, issue db.Issue) bool {
	if actorType != "agent" {
		return false
	}
	taskIDStr := r.Header.Get("X-Task-ID")
	if taskIDStr == "" {
		return false
	}
	taskUUID, err := util.ParseUUID(taskIDStr)
	if err != nil {
		return false
	}
	task, err := h.Queries.GetAgentTask(r.Context(), taskUUID)
	if err != nil {
		return false
	}
	if !task.IssueID.Valid {
		return false
	}
	return uuidToString(task.IssueID) == uuidToString(issue.ID)
}

// isAgentAssigneeReady checks if an issue is assigned to an active agent
// with a valid runtime.
func (h *Handler) isAgentAssigneeReady(ctx context.Context, issue db.Issue) bool {
	if !issue.AssigneeType.Valid || issue.AssigneeType.String != "agent" || !issue.AssigneeID.Valid {
		return false
	}

	agent, err := h.Queries.GetAgent(ctx, issue.AssigneeID)
	if err != nil {
		return false
	}
	// The shared verdict, not a local re-check (service.AgentReadiness). Only a
	// BLOCKED verdict stops the enqueue: an offline machine still queues,
	// because that work runs when the machine comes back.
	verdict, err := service.AgentReadiness(ctx, h.runtimeLookup(obsmetrics.RuntimeLookupSourceIssue), agent)
	if err != nil || !verdict.Blocked() {
		return err == nil
	}
	// Assignment has no response the assigner reads for this outcome, so a
	// refusal that needs human repair leaves the explanation on the issue
	// (MUL-6164). An unbound agent keeps its silent skip: the agent list
	// already shows it has no runtime, and nothing about it is new here.
	if verdict.Reason == ReasonRuntimeUnusable {
		h.noteRuntimeUnusable(ctx, issue, agent, verdict)
	}
	return false
}

// errIssueHasCollaborationChildren refuses an ordinary delete that would detach
// a collaboration issue, rewriting its parent/stage outside the collaboration
// workflow, without its record or version (R49).
var errIssueHasCollaborationChildren = errors.New("issue has collaboration sub-issues")

func writeIssueHasCollaborationChildren(w http.ResponseWriter) {
	writeJSON(w, http.StatusConflict, map[string]string{"error": "This issue has collaboration sub-issues. Remove them from it before deleting.", "code": "issue_has_collaboration_children"})
}

// rejectCollaborationChildDelete runs before any delete side effect (task
// cancellation, autopilot failure), so a refused delete changes nothing. The
// delete transaction repeats the check under its write fences.
func (h *Handler) rejectCollaborationChildDelete(w http.ResponseWriter, r *http.Request, workspaceID pgtype.UUID, parentIDs []pgtype.UUID) bool {
	if len(parentIDs) == 0 {
		return false
	}
	shared, err := h.Queries.AnyCollaborationChildIssues(r.Context(), db.AnyCollaborationChildIssuesParams{WorkspaceID: workspaceID, ParentIds: parentIDs})
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "collaboration access unavailable")
		return true
	}
	if shared {
		writeIssueHasCollaborationChildren(w)
		return true
	}
	return false
}

func (h *Handler) DeleteIssue(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	issue, ok := h.loadIssueForUser(w, r, id)
	if !ok {
		return
	}
	// Deleting work is at least as much a decision about direction as moving it,
	// and an Observer is told it may not do either. Contributor rather than
	// Operator: an issue is workspace data, and the Operator level is reserved for
	// production and credentials.
	if !h.requireAgentAutonomy(w, r, uuidToString(issue.WorkspaceID), service.AutonomyContributor, "delete issues") {
		return
	}
	if h.rejectCollaborationChildDelete(w, r, issue.WorkspaceID, []pgtype.UUID{issue.ID}) {
		return
	}

	deleteResult, err := h.deleteIssueAndCollectAttachmentURLs(r, issue, nil)
	if err != nil {
		if errors.Is(err, errIssueHasCollaborationChildren) {
			writeIssueHasCollaborationChildren(w)
			return
		}
		if writeIssueUpdateAccessError(w, err) {
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to delete issue")
		return
	}

	h.TaskService.PublishIssueDeletionTaskCancellations(r.Context(), issue.WorkspaceID, deleteResult.CancelledTasks)
	h.deleteS3Objects(r.Context(), deleteResult.AttachmentURLs)
	actorType, actorID := deleteResult.ActorType, deleteResult.ActorID
	// Always emit the resolved UUID — frontend caches key by UUID, so an
	// identifier-style payload ("MUL-123") would leave stale entries on
	// other clients after an identifier-path delete.
	resolvedID := uuidToString(issue.ID)
	h.publish(protocol.EventIssueDeleted, uuidToString(issue.WorkspaceID), actorType, actorID, map[string]any{"issue_id": resolvedID})
	h.publishDetachedChildren(r.Context(), deleteResult.DetachedChildren, actorType, actorID)
	slog.Info("issue deleted", append(logger.RequestAttrs(r), "issue_id", resolvedID, "workspace_id", uuidToString(issue.WorkspaceID))...)
	w.WriteHeader(http.StatusNoContent)
}

// deleteIssueAndCollectAttachmentURLs serializes issue deletion with channel
// media binding. The delete-side FOR UPDATE conflicts with the binder's
// FOR KEY SHARE, and URL collection happens only after that lock is held:
// bind-first means the new URL is collected; delete-first means the bind rolls
// back without consuming its durable object intent.
type issueDeleteResult struct {
	AttachmentURLs   []string
	DetachedChildren []db.Issue
	CancelledTasks   []db.AgentTaskQueue
	ActorType        string
	ActorID          string
}

func (h *Handler) deleteIssueAndCollectAttachmentURLs(r *http.Request, issue db.Issue, excludedIssueIDs []pgtype.UUID) (issueDeleteResult, error) {
	return h.deleteIssuesAndCollectAttachmentURLs(r, []db.Issue{issue}, excludedIssueIDs)
}

func (h *Handler) deleteIssuesAndCollectAttachmentURLs(r *http.Request, issues []db.Issue, excludedIssueIDs []pgtype.UUID) (issueDeleteResult, error) {
	ctx := r.Context()
	workspaceID, err := util.ParseUUID(h.resolveWorkspaceID(r))
	if len(issues) > 0 {
		workspaceID, err = issues[0].WorkspaceID, nil
	}
	if err != nil {
		return issueDeleteResult{}, err
	}
	userID, err := util.ParseUUID(requestUserID(r))
	if err != nil {
		return issueDeleteResult{}, &issueUpdateAccessError{401, "user not authenticated"}
	}
	actorType, actorID := h.resolveActor(r, requestUserID(r), uuidToString(workspaceID))
	actor, err := json.Marshal(map[string]string{"type": actorType, "id": actorID, "user_id": requestUserID(r)})
	if err != nil {
		return issueDeleteResult{}, err
	}
	operationID := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	issueIDs := make([]pgtype.UUID, 0, len(issues))
	selected := make(map[pgtype.UUID]bool, len(issues))
	for _, issue := range issues {
		if issue.WorkspaceID != workspaceID {
			return issueDeleteResult{}, errors.New("issue deletion spans workspaces")
		}
		issueIDs = append(issueIDs, issue.ID)
		selected[issue.ID] = true
	}
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return issueDeleteResult{}, fmt.Errorf("begin issue delete: %w", err)
	}
	defer tx.Rollback(ctx)
	qtx := h.Queries.WithTx(tx)
	if err = lockIssueWriteFences(ctx, tx, workspaceID, userID); err != nil {
		return issueDeleteResult{}, err
	}
	iterationIDs, err := qtx.ListIssueDeleteIterationIDs(ctx, db.ListIssueDeleteIterationIDsParams{WorkspaceID: workspaceID, IssueIds: issueIDs})
	if err != nil {
		return issueDeleteResult{}, err
	}
	lockedIterations, err := qtx.LockIterations(ctx, db.LockIterationsParams{WorkspaceID: workspaceID, Column2: iterationIDs})
	if err != nil {
		return issueDeleteResult{}, err
	}
	// Child detachment changes parent/stage only, but it writes issue rows too.
	// Lock the entire selected and direct-child set in global ID order before
	// preparing any facts or beginning attachment cleanup.
	lockedIssues, err := qtx.LockIssueDeleteRows(ctx, db.LockIssueDeleteRowsParams{WorkspaceID: workspaceID, IssueIds: issueIDs})
	if err != nil {
		return issueDeleteResult{}, err
	}
	issues = make([]db.Issue, 0, len(selected))
	for _, issue := range lockedIssues {
		if selected[issue.ID] {
			issues = append(issues, issue)
		}
	}
	if len(issues) != len(selected) {
		return issueDeleteResult{}, fmt.Errorf("lock selected issues for delete: %w", pgx.ErrNoRows)
	}
	for _, issue := range issues {
		if shared, checkErr := qtx.IsCollaborationIssue(ctx, issue.ID); checkErr != nil {
			return issueDeleteResult{}, checkErr
		} else if shared {
			return issueDeleteResult{}, &issueUpdateAccessError{409, "unsupported_collaboration_action"}
		}
	}
	if err = h.authorizeIssueDeletion(r, tx, workspaceID, actorType, actorID); err != nil {
		return issueDeleteResult{}, err
	}
	// Authoritative repeat of rejectCollaborationChildDelete. The workspace
	// iteration fence taken by lockIssueWriteFences is the one collaboration
	// structure and creation writers also take, so no collaboration child can be
	// attached to these parents until this transaction ends.
	children := make([]pgtype.UUID, 0, len(lockedIssues))
	for _, locked := range lockedIssues {
		if !selected[locked.ID] {
			children = append(children, locked.ID)
		}
	}
	if len(children) > 0 {
		shared, err := qtx.AnyCollaborationIssuesInWorkspace(ctx, db.AnyCollaborationIssuesInWorkspaceParams{WorkspaceID: workspaceID, IssueIds: children})
		if err != nil {
			return issueDeleteResult{}, err
		}
		if shared {
			return issueDeleteResult{}, errIssueHasCollaborationChildren
		}
	}
	records, err := iteration.PrepareIssueRecords(ctx, tx, issues, lockedIterations)
	if err != nil {
		return issueDeleteResult{}, err
	}
	// Completion, credential minting and quota writers may hold their rows
	// before an issue row. Never wait on those intersections while retaining
	// the deletion's issue locks. A refused/contended delete cancels nothing.
	if err = qtx.LockIssueDeleteTasks(ctx, db.LockIssueDeleteTasksParams{WorkspaceID: workspaceID, IssueIds: issueIDs}); err != nil {
		return issueDeleteResult{}, err
	}
	if err = qtx.LockIssueDeleteTaskTokens(ctx, db.LockIssueDeleteTaskTokensParams{WorkspaceID: workspaceID, IssueIds: issueIDs}); err != nil {
		return issueDeleteResult{}, err
	}
	if err = qtx.LockIssueDeleteAutopilotRuns(ctx, db.LockIssueDeleteAutopilotRunsParams{WorkspaceID: workspaceID, IssueIds: issueIDs}); err != nil {
		return issueDeleteResult{}, err
	}
	if err = qtx.LockIssueDeleteAutopilotQuotaReservations(ctx, db.LockIssueDeleteAutopilotQuotaReservationsParams{WorkspaceID: workspaceID, IssueIds: issueIDs}); err != nil {
		return issueDeleteResult{}, err
	}
	if err = qtx.LockIssueDeleteAutopilotQuotaPeriods(ctx, db.LockIssueDeleteAutopilotQuotaPeriodsParams{WorkspaceID: workspaceID, IssueIds: issueIDs}); err != nil {
		return issueDeleteResult{}, err
	}

	result := issueDeleteResult{ActorType: actorType, ActorID: actorID}
	for i, issue := range issues {
		cancelled, err := qtx.CancelAgentTasksByIssue(ctx, issue.ID)
		if err != nil {
			return issueDeleteResult{}, fmt.Errorf("cancel deleted issue tasks: %w", err)
		}
		result.CancelledTasks = append(result.CancelledTasks, cancelled...)
		for _, task := range cancelled {
			if err = qtx.DeleteTaskTokensByTask(ctx, task.ID); err != nil {
				return issueDeleteResult{}, fmt.Errorf("revoke deleted issue task credentials: %w", err)
			}
		}
		if _, err = qtx.FailAutopilotRunsByIssue(ctx, issue.ID); err != nil {
			return issueDeleteResult{}, fmt.Errorf("fail deleted issue autopilot runs: %w", err)
		}
		detached, err := qtx.DetachDirectChildIssues(ctx, db.DetachDirectChildIssuesParams{
			WorkspaceID: issue.WorkspaceID, ParentIssueID: issue.ID, ExcludedIssueIds: excludedIssueIDs,
		})
		if err != nil {
			return issueDeleteResult{}, fmt.Errorf("detach child issues: %w", err)
		}
		result.DetachedChildren = append(result.DetachedChildren, detached...)
		attachmentURLs, err := qtx.ListAttachmentURLsByIssueOrComments(ctx, issue.ID)
		if err != nil {
			return issueDeleteResult{}, fmt.Errorf("list issue attachment URLs: %w", err)
		}
		result.AttachmentURLs = append(result.AttachmentURLs, attachmentURLs...)
		if sourceContext, contextErr := qtx.GetIssueSourceContextByIssue(ctx, db.GetIssueSourceContextByIssueParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID}); contextErr == nil {
			contextAttachments, listErr := qtx.ListAttachmentsBySourceContext(ctx, db.ListAttachmentsBySourceContextParams{
				WorkspaceID: issue.WorkspaceID, SourceContextID: sourceContext.ID,
			})
			if listErr != nil {
				return issueDeleteResult{}, fmt.Errorf("list source context attachments: %w", listErr)
			}
			// The storage interface's legacy bulk delete has no result channel. Keep
			// durable object intents before removing DB ownership so the periodic
			// reconciler retries any ambiguous or failed best-effort delete.
			if h.Storage != nil {
				for _, clone := range contextAttachments {
					storageKey := h.Storage.KeyFromURL(clone.Url)
					if storageKey == "" {
						continue
					}
					if _, intentErr := qtx.RecordSourceContextDeletionObjectIntent(ctx, db.RecordSourceContextDeletionObjectIntentParams{
						StorageKey: storageKey, WorkspaceID: issue.WorkspaceID, SourceContextID: sourceContext.ID,
						AttachmentID: clone.ID, ObjectUrl: clone.Url,
					}); intentErr != nil {
						return issueDeleteResult{}, fmt.Errorf("record source context delete intent: %w", intentErr)
					}
				}
			}
			clones, cloneErr := qtx.DeleteAttachmentsBySourceContext(ctx, db.DeleteAttachmentsBySourceContextParams{WorkspaceID: issue.WorkspaceID, SourceContextID: sourceContext.ID})
			if cloneErr != nil {
				return issueDeleteResult{}, fmt.Errorf("delete source context attachments: %w", cloneErr)
			}
			for _, clone := range clones {
				result.AttachmentURLs = append(result.AttachmentURLs, clone.Url)
			}
			if _, contextErr = qtx.DeleteIssueSourceContextByIssue(ctx, db.DeleteIssueSourceContextByIssueParams{WorkspaceID: issue.WorkspaceID, IssueID: issue.ID}); contextErr != nil {
				return issueDeleteResult{}, fmt.Errorf("delete issue source context: %w", contextErr)
			}
		} else if !errors.Is(contextErr, pgx.ErrNoRows) {
			return issueDeleteResult{}, fmt.Errorf("load issue source context for delete: %w", contextErr)
		}
		if err = iteration.RecordIssueDeletion(ctx, tx, records[i], actor, operationID); err != nil {
			return issueDeleteResult{}, err
		}
		// The issue's budget member row outlives it, marked; its root and
		// everything recorded under them stay as they are.
		if err = service.TombstoneIssueBudgetMember(ctx, qtx, issue.WorkspaceID, issue.ID); err != nil {
			return issueDeleteResult{}, err
		}
		if err := qtx.DeleteIssue(ctx, db.DeleteIssueParams{ID: issue.ID, WorkspaceID: issue.WorkspaceID}); err != nil {
			return issueDeleteResult{}, fmt.Errorf("delete issue: %w", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return issueDeleteResult{}, fmt.Errorf("commit issue delete: %w", err)
	}
	parents := make([]pgtype.UUID, 0, len(issues))
	for _, issue := range issues {
		parents = append(parents, issue.ParentIssueID)
	}
	h.IssueService.PublishCollaborationChildrenChanged(ctx, parents...)
	return result, nil
}

// The member fence is already held. Agent/task reference locks use NOWAIT to
// retain execution writers' issue/task ordering while keeping authority current.
func (h *Handler) authorizeIssueDeletion(r *http.Request, tx pgx.Tx, workspaceID pgtype.UUID, actorType, actorID string) error {
	ctx := r.Context()
	scoped := *h
	scoped.Queries, scoped.DB = h.Queries.WithTx(tx), tx
	if actorType == "agent" {
		agentID, err := util.ParseUUID(actorID)
		if err != nil {
			return &issueUpdateAccessError{403, "actor unavailable"}
		}
		agent, err := scoped.Queries.LockLifecycleAgent(ctx, db.LockLifecycleAgentParams{ID: agentID, WorkspaceID: workspaceID})
		if errors.Is(err, pgx.ErrNoRows) {
			return &issueUpdateAccessError{403, "actor unavailable"}
		}
		if err != nil {
			return err
		}
		if agent.ArchivedAt.Valid {
			return &issueUpdateAccessError{403, "actor unavailable"}
		}
		if !service.AutonomyAtLeast(agent.AutonomyLevel, service.AutonomyContributor) {
			return &issueUpdateAccessError{403, autonomyDenialMessage(agent.AutonomyLevel, service.AutonomyContributor, "delete issues")}
		}
		if taskID := r.Header.Get("X-Task-ID"); taskID != "" {
			taskUUID, err := util.ParseUUID(taskID)
			if err != nil {
				return &issueUpdateAccessError{403, "actor task unavailable"}
			}
			task, err := scoped.Queries.LockLifecycleOriginTask(ctx, db.LockLifecycleOriginTaskParams{ID: taskUUID, WorkspaceID: workspaceID})
			if errors.Is(err, pgx.ErrNoRows) {
				return &issueUpdateAccessError{403, "actor task unavailable"}
			}
			if err != nil {
				return err
			}
			if task.AgentID != agentID {
				return &issueUpdateAccessError{403, "actor task unavailable"}
			}
		}
	}
	currentType, currentActor := scoped.resolveActor(r, requestUserID(r), uuidToString(workspaceID))
	if currentType != actorType || currentActor != actorID {
		return &issueUpdateAccessError{403, "actor authorization changed"}
	}
	return nil
}

func (h *Handler) publishDetachedChildren(ctx context.Context, children []db.Issue, actorType, actorID string) {
	for _, child := range children {
		response := issueToResponse(child, h.getIssuePrefix(ctx, child.WorkspaceID))
		h.fillStatusCategory(ctx, child.WorkspaceID, &response)
		h.publish(protocol.EventIssueUpdated, uuidToString(child.WorkspaceID), actorType, actorID, map[string]any{"issue": response})
	}
}

// ---------------------------------------------------------------------------
// Batch operations
// ---------------------------------------------------------------------------

type BatchUpdateIssuesRequest struct {
	IssueIDs           []string                         `json:"issue_ids"`
	Updates            UpdateIssueRequest               `json:"updates"`
	CompletionBindings []BatchDeliveryCompletionBinding `json:"completion_bindings,omitempty"`
}
type BatchDeliveryCompletionBinding struct {
	IssueID string `json:"issue_id"`
	service.DeliveryCompletionBinding
}
type BatchUpdateIssueResult struct {
	Index    int    `json:"index"`
	IssueID  string `json:"issue_id"`
	State    string `json:"state"`
	Code     string `json:"code"`
	Revision *int64 `json:"revision,omitempty"`
}
type BatchUpdateIssuesResponse struct {
	Updated   int                      `json:"updated"`
	Results   []BatchUpdateIssueResult `json:"results"`
	Code      string                   `json:"code,omitempty"`
	CauseCode string                   `json:"cause_code,omitempty"`
	Error     string                   `json:"error,omitempty"`
	Message   string                   `json:"message,omitempty"`
}

func batchDeliveryResults(ids []string, code string) []BatchUpdateIssueResult {
	results := make([]BatchUpdateIssueResult, len(ids))
	for i, id := range ids {
		results[i] = BatchUpdateIssueResult{Index: i, IssueID: id, State: "not_attempted", Code: code}
	}
	return results
}
func batchDeliveryFailure(err error) (int, string, bool) {
	var unknown *issueUpdateCommitUnknown
	var delivery service.DeliveryCompletionError
	var access *issueUpdateAccessError
	var blocked *admission.Blocked
	var postgres *pgconn.PgError
	switch {
	case errors.As(err, &unknown):
		return 503, "commit_unknown", true
	case errors.As(err, &delivery):
		switch delivery.Code {
		case "stage_proposal_required", "stage_ancestry_unresolved", "feature_delivery_checks_rate_limited":
			return delivery.Status, delivery.Code, false
		case "delivery_completion_authorization_required", "delivery_project_change_denied", "delivery_project_change_reason_required", "delivery_project_change_conflict", "delivery_skip_not_supported":
			return delivery.Status, delivery.Code, false
		}
		if delivery.Status == 403 || delivery.Status == 404 {
			return delivery.Status, "delivery_completion_denied", false
		}
		if delivery.Status == 400 {
			return 400, "invalid_issue_update", false
		}
		if delivery.Status == 409 || delivery.Status == 410 {
			return 409, "delivery_completion_conflict", false
		}
		return 503, "dependency_unavailable", false
	case errors.As(err, &access):
		if access.status == 400 {
			return 400, "invalid_issue_update", false
		}
		return 403, "access_denied", false
	case errors.As(err, &blocked):
		return 409, "triage_review_required", false
	case errors.Is(err, errIssueStatusArchivedRace):
		return 409, "status_conflict", false
	case errors.Is(err, errIssueFieldConflict), errors.Is(err, pgx.ErrNoRows):
		return 409, "revision_conflict", false
	case errors.Is(err, service.ErrProjectNotFound):
		return 409, "project_conflict", false
	case errors.As(err, &postgres) && (postgres.Code == "55P03" || postgres.Code == "40P01" || postgres.Code == "40001"):
		return 409, "project_conflict", false
	default:
		return 503, "dependency_unavailable", false
	}
}
func validateBatchDeliveryControls(body []byte, req *BatchUpdateIssuesRequest) (map[string]service.DeliveryCompletionBinding, error) {
	invalid := func() error {
		return service.DeliveryCompletionError{Status: 400, Code: "invalid_batch_update_request"}
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	token, err := decoder.Token()
	if err != nil || token != json.Delim('{') {
		return nil, invalid()
	}
	controls := map[string]json.RawMessage{}
	var bindingsRaw json.RawMessage
	seenBindings := false
	for decoder.More() {
		rawKey, err := decoder.Token()
		if err != nil {
			return nil, invalid()
		}
		key, ok := rawKey.(string)
		if !ok {
			return nil, invalid()
		}
		var raw json.RawMessage
		if decoder.Decode(&raw) != nil {
			return nil, invalid()
		}
		switch strings.ToLower(key) {
		case "updates":
			if !rawJSONNull(raw) {
				if err = issueDeliveryControlFields(raw, controls); err != nil {
					return nil, err
				}
			}
		case "completion_bindings":
			if key != "completion_bindings" || seenBindings || rawJSONNull(raw) {
				return nil, invalid()
			}
			bindingsRaw = raw
			seenBindings = true
		case "completion":
			return nil, invalid()
		case "skip":
			return nil, service.DeliveryCompletionError{Status: 409, Code: "delivery_skip_not_supported"}
		}
	}
	if _, err = decoder.Token(); err != nil {
		return nil, invalid()
	}
	if _, err = decoder.Token(); err != io.EOF {
		return nil, invalid()
	}
	if _, present := controls["completion"]; present {
		return nil, invalid()
	}
	_, reason, err := parseIssueDeliveryControls(controls)
	if err != nil {
		return nil, err
	}
	if _, present := controls["project_change_reason"]; present {
		req.Updates.ProjectChangeReason = &reason
	}
	bindings := map[string]service.DeliveryCompletionBinding{}
	if !seenBindings {
		return bindings, nil
	}
	var entries []json.RawMessage
	if json.Unmarshal(bindingsRaw, &entries) != nil {
		return nil, invalid()
	}
	requested := map[string]int{}
	for _, id := range req.IssueIDs {
		requested[id]++
	}
	authorizations := map[string]bool{}
	operations := map[string]bool{}
	for _, raw := range entries {
		if err = iteration.ValidateObjectJSON(raw); err != nil {
			return nil, invalid()
		}
		var fields map[string]json.RawMessage
		if json.Unmarshal(raw, &fields) != nil || len(fields) != 4 {
			return nil, invalid()
		}
		var id string
		if json.Unmarshal(fields["issue_id"], &id) != nil {
			return nil, invalid()
		}
		parsed, e := delegationKey(id)
		if e != nil || uuidToString(parsed) != id || requested[id] != 1 {
			return nil, invalid()
		}
		if _, duplicate := bindings[id]; duplicate {
			return nil, invalid()
		}
		delete(fields, "issue_id")
		encoded, _ := json.Marshal(fields)
		binding, e := service.ParseDeliveryCompletionBinding(encoded)
		if e != nil {
			return nil, invalid()
		}
		if authorizations[binding.AuthorizationID] || operations[binding.OperationID] {
			return nil, invalid()
		}
		if req.Updates.ExpectedRevision != nil && *req.Updates.ExpectedRevision != binding.ExpectedIssueRevision {
			return nil, invalid()
		}
		authorizations[binding.AuthorizationID] = true
		operations[binding.OperationID] = true
		bindings[id] = binding
	}
	return bindings, nil
}

// batchIssueUpdateFields merges repeated objects the same way the Updates struct
// does. An outer null must be a no-op, while null values inside an object still
// record explicit field presence (for example, an assignee to clear).
type batchIssueUpdateFields map[string]json.RawMessage

func (fields *batchIssueUpdateFields) UnmarshalJSON(data []byte) error {
	if string(data) == "null" {
		return nil
	}
	return json.Unmarshal(data, (*map[string]json.RawMessage)(fields))
}

func (h *Handler) BatchUpdateIssues(w http.ResponseWriter, r *http.Request) {
	bodyBytes, err := io.ReadAll(r.Body)
	if err != nil {
		writeError(w, http.StatusBadRequest, "failed to read request body")
		return
	}

	var req BatchUpdateIssuesRequest
	if err := json.Unmarshal(bodyBytes, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	bindings, err := validateBatchDeliveryControls(bodyBytes, &req)
	if err != nil {
		writeDeliveryCompletionError(w, err, false)
		return
	}
	if rejectUnconfirmedIterationWrite(w, req.Updates.CurrentIterationID, req.Updates.IterationRolloverCount) {
		return
	}

	if len(req.IssueIDs) == 0 {
		writeError(w, http.StatusBadRequest, "issue_ids is required")
		return
	}

	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}

	// Decode every occurrence in input order, including exact duplicate keys and
	// case variants. Choosing one entry from a map loses fields that req.Updates
	// merged from earlier objects and makes explicit-null edits nondeterministic.
	var raw struct {
		Updates batchIssueUpdateFields `json:"updates"`
	}
	if err := json.Unmarshal(bodyBytes, &raw); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	rawUpdates := raw.Updates

	// Short-circuit when no mutation field is present in `updates`. Without
	// this, the loop below runs N no-op UPDATEs (every if-guard skips, every
	// COALESCE preserves the existing value) and reports `{"updated": N}` —
	// the response cheerfully claims success while nothing changed. Most
	// real-world cases that hit this path are caller mistakes (status placed
	// at the top level, "update" misspelled as singular). Telling the truth
	// here — `{"updated": 0}` — keeps the wire shape stable while making the
	// count match reality. See multica-ai/multica#1660.
	hasMutation := req.Updates.Title != nil ||
		req.Updates.Description != nil ||
		req.Updates.Status != nil ||
		req.Updates.Priority != nil ||
		req.Updates.Position != nil
	if !hasMutation {
		for _, k := range []string{"assignee_type", "assignee_id", "start_date", "due_date", "parent_issue_id", "project_id", "stage"} {
			if _, ok := rawUpdates[k]; ok {
				hasMutation = true
				break
			}
		}
	}
	if !hasMutation {
		writeJSON(w, http.StatusOK, BatchUpdateIssuesResponse{Results: batchDeliveryResults(req.IssueIDs, "no_changes")})
		return
	}
	if req.Updates.ExpectedRevision != nil && *req.Updates.ExpectedRevision < 1 {
		writeDeliveryCompletionError(w, service.DeliveryCompletionError{Status: 400, Code: "invalid_batch_update_request"}, false)
		return
	}
	if len(req.Updates.AttachmentIDs) > 0 {
		writeDeliveryCompletionError(w, service.DeliveryCompletionError{Status: 400, Code: "invalid_batch_update_request"}, false)
		return
	}
	if req.Updates.Priority != nil {
		if !validateIssueEnum(w, "priority", *req.Updates.Priority, validIssuePriorities) {
			return
		}
	}

	workspaceID := h.resolveWorkspaceID(r)
	// Autonomy: the same rule UpdateIssue applies, because this endpoint writes the
	// same fields. A batch of one is otherwise an exact bypass of it, which is what
	// the first version of the autonomy gate shipped with — hence one shared
	// predicate (requestSetsIssueDirection) rather than two hand-kept lists.
	// Runs before the status and project lookups below, and before any write, so a
	// refusal costs a query and changes nothing.
	if requestSetsIssueDirection(rawUpdates, req.Updates.Status, req.Updates.AssigneeType, req.Updates.AssigneeID) {
		if !h.requireAgentAutonomy(w, r, workspaceID, service.AutonomyContributor, "change an issue's status or assignee") {
			return
		}
	}
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	if h.rejectLegacyCollaborationBatch(w, r, wsUUID, req.IssueIDs) {
		return
	}
	// Status is validated against this workspace's catalog, so it has to wait
	// for wsUUID above. One check for the whole batch — every issue in it
	// shares the workspace — and a rejection rather than a silent skip, so a
	// bad status cannot report `{"updated": N}`. (MUL-6243)
	batchStatusKey := ""
	if req.Updates.Status != nil {
		batchStatusKey, _, ok = h.resolveIssueStatusKeyKind(w, r, wsUUID, *req.Updates.Status)
		if !ok {
			return
		}
	}
	// The batch shares one project_id, so it is checked once here rather than
	// per issue, and rejected instead of skipped like the per-item guards in
	// the loop: a foreign project invalidates the whole request.
	batchProjectID := pgtype.UUID{Valid: false}
	if _, ok := rawUpdates["project_id"]; ok && req.Updates.ProjectID != nil {
		projectUUID, ok := parseUUIDOrBadRequest(w, *req.Updates.ProjectID, "project_id")
		if !ok {
			return
		}
		if _, err := h.Queries.GetProjectInWorkspace(r.Context(), db.GetProjectInWorkspaceParams{
			ID:          projectUUID,
			WorkspaceID: wsUUID,
		}); err != nil {
			if !isNotFound(err) {
				slog.Error("batch update issues: validate project scope",
					append(logger.RequestAttrs(r), "project_id", uuidToString(projectUUID), "error", err)...)
				writeError(w, http.StatusInternalServerError, "failed to validate project")
				return
			}
			writeError(w, http.StatusBadRequest, "project not found in this workspace")
			return
		}
		batchProjectID = projectUUID
	}

	response := BatchUpdateIssuesResponse{Results: batchDeliveryResults(req.IssueIDs, "previous_item_failed")}
	responseStatus := http.StatusOK
	reject := func(index, status int, code string, unknown bool) {
		state, top := "rejected", "batch_update_incomplete"
		if unknown {
			state, top = "unknown", "batch_update_outcome_unknown"
		}
		response.Results[index].State, response.Results[index].Code = state, code
		responseStatus = status
		response.Code, response.CauseCode = top, code
		response.Error = fmt.Sprintf("%d items committed; batch stopped. Refresh before continuing.", response.Updated)
		response.Message = response.Error
	}
	// One Resolver for the whole batch — a per-issue filler would query the
	// catalog once per custom-status row. (MUL-6243)
	fillBatch := h.newStatusCategoryFiller(r.Context(), wsUUID)
	// Children that transitioned into a terminal status this batch, collected so
	// the parent/stage notification is evaluated once against the final state
	// after the loop (MUL-4155) rather than per-child mid-batch.
	var childDoneCompleted []db.Issue
itemLoop:
	for index, issueID := range req.IssueIDs {
		issueUUID, err := util.ParseUUID(issueID)
		if err != nil {
			reject(index, 400, "invalid_issue_id", false)
			break itemLoop
		}
		prevIssue, err := h.Queries.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{
			ID:          issueUUID,
			WorkspaceID: wsUUID,
		})
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				reject(index, 404, "issue_not_found", false)
			} else {
				reject(index, 503, "dependency_unavailable", false)
			}
			break itemLoop
		}

		params := db.UpdateIssueParams{
			ID:            prevIssue.ID,
			AssigneeType:  prevIssue.AssigneeType,
			AssigneeID:    prevIssue.AssigneeID,
			StartDate:     prevIssue.StartDate,
			DueDate:       prevIssue.DueDate,
			ParentIssueID: prevIssue.ParentIssueID,
			ProjectID:     prevIssue.ProjectID,
			Stage:         prevIssue.Stage,
		}

		if req.Updates.Title != nil {
			params.Title = pgtype.Text{String: util.SanitizeTextForPostgres(*req.Updates.Title), Valid: true}
		}
		if req.Updates.Description != nil {
			params.Description = pgtype.Text{String: util.SanitizeTextForPostgres(*req.Updates.Description), Valid: true}
		}
		if req.Updates.Status != nil {
			params.Status = pgtype.Text{String: batchStatusKey, Valid: true}
		}
		if req.Updates.Priority != nil {
			params.Priority = pgtype.Text{String: *req.Updates.Priority, Valid: true}
		}
		if req.Updates.Position != nil {
			params.Position = pgtype.Float8{Float64: *req.Updates.Position, Valid: true}
		}
		if _, ok := rawUpdates["assignee_type"]; ok {
			if req.Updates.AssigneeType != nil {
				params.AssigneeType = pgtype.Text{String: *req.Updates.AssigneeType, Valid: true}
			} else {
				params.AssigneeType = pgtype.Text{Valid: false}
			}
		}
		if _, ok := rawUpdates["assignee_id"]; ok {
			if req.Updates.AssigneeID != nil {
				assigneeUUID, err := util.ParseUUID(*req.Updates.AssigneeID)
				if err != nil {
					reject(index, 400, "invalid_issue_update", false)
					break itemLoop
				}
				params.AssigneeID = assigneeUUID
			} else {
				params.AssigneeID = pgtype.UUID{Valid: false}
			}
		}
		if _, ok := rawUpdates["start_date"]; ok {
			if req.Updates.StartDate != nil && *req.Updates.StartDate != "" {
				d, err := util.ParseCalendarDate(*req.Updates.StartDate)
				if err != nil {
					reject(index, 400, "invalid_issue_update", false)
					break itemLoop
				}
				params.StartDate = d
			} else {
				params.StartDate = pgtype.Date{Valid: false}
			}
		}
		if _, ok := rawUpdates["due_date"]; ok {
			if req.Updates.DueDate != nil && *req.Updates.DueDate != "" {
				d, err := util.ParseCalendarDate(*req.Updates.DueDate)
				if err != nil {
					reject(index, 400, "invalid_issue_update", false)
					break itemLoop
				}
				params.DueDate = d
			} else {
				params.DueDate = pgtype.Date{Valid: false}
			}
		}

		if _, ok := rawUpdates["parent_issue_id"]; ok {
			if req.Updates.ParentIssueID != nil {
				newParentID, err := util.ParseUUID(*req.Updates.ParentIssueID)
				if err != nil {
					reject(index, 400, "invalid_issue_update", false)
					break itemLoop
				}
				// Cannot set self as parent.
				if newParentID == prevIssue.ID {
					reject(index, 400, "invalid_issue_update", false)
					break itemLoop
				}
				// Validate parent exists in the same workspace.
				if _, err := h.Queries.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{
					ID:          newParentID,
					WorkspaceID: prevIssue.WorkspaceID,
				}); err != nil {
					reject(index, 400, "invalid_issue_update", false)
					break itemLoop
				}
				// Cycle detection: walk up from the new parent to ensure we don't reach this issue.
				cycleDetected := false
				cursor := newParentID
				for depth := 0; depth < 10; depth++ {
					ancestor, err := h.Queries.GetIssue(r.Context(), cursor)
					if err != nil {
						reject(index, 503, "dependency_unavailable", false)
						break itemLoop
					}
					if !ancestor.ParentIssueID.Valid {
						break
					}
					if ancestor.ParentIssueID == prevIssue.ID {
						cycleDetected = true
						break
					}
					cursor = ancestor.ParentIssueID
				}
				if cycleDetected {
					reject(index, 400, "invalid_issue_update", false)
					break itemLoop
				}
				params.ParentIssueID = newParentID
			} else {
				params.ParentIssueID = pgtype.UUID{Valid: false}
			}
		}
		if _, ok := rawUpdates["project_id"]; ok {
			// Resolved before the loop; an explicit null stays invalid and clears.
			params.ProjectID = batchProjectID
		}
		if _, ok := rawUpdates["stage"]; ok {
			if req.Updates.Stage != nil {
				if *req.Updates.Stage < 1 {
					reject(index, 400, "invalid_issue_update", false)
					break itemLoop
				}
				params.Stage = pgtype.Int4{Int32: *req.Updates.Stage, Valid: true}
			} else {
				params.Stage = pgtype.Int4{Valid: false} // explicit null = unstage
			}
		}

		// Validate the resulting assignee pair when this batch update touches
		// either assignee field. Refuse this item and preserve the committed prefix.
		//
		// Scoped PER ISSUE (prevIssue is this iteration's row), so one bound
		// issue in the batch can never lend its authority to the others: an
		// unbound entry fails the check and stops the batch. This IS a real
		// agent-reachable authorization point — a task token authenticates as its
		// bound workspace member, so requireUserID above is satisfied and
		// resolveActor still classifies the caller as an agent (MUL-6691).
		_, batchTouchedType := rawUpdates["assignee_type"]
		_, batchTouchedID := rawUpdates["assignee_id"]
		if batchTouchedType || batchTouchedID {
			if status, _ := h.validateAssigneePair(r.Context(), r, workspaceID, params.AssigneeType, params.AssigneeID); status != 0 {
				code := "invalid_issue_update"
				if status == 403 {
					code = "access_denied"
				}
				reject(index, status, code, false)
				break itemLoop
			}
		}

		if err := issueAdmissionMutation(prevIssue, rawUpdates); err != nil {
			status, code, unknown := batchDeliveryFailure(err)
			reject(index, status, code, unknown)
			break itemLoop
		}
		// Re-read every untouched nullable field while holding the issue lock.
		// A content-only batch may have loaded its snapshot before acceptance.
		var issue, lockedPrev db.Issue
		itemFields := make(map[string]json.RawMessage, len(rawUpdates)+1)
		for key, raw := range rawUpdates {
			itemFields[key] = raw
		}
		if binding, ok := bindings[issueID]; ok {
			itemFields["completion"], _ = json.Marshal(binding)
		}
		if req.Updates.ExpectedRevision != nil {
			params.ExpectedRevision = pgtype.Int8{Int64: *req.Updates.ExpectedRevision, Valid: true}
		}
		var outcome issueUpdateOutcome
		issue, lockedPrev, outcome, err = h.updateIssueAtomically(r, prevIssue.WorkspaceID, params, itemFields, req.Updates.TitleBase, req.Updates.DescriptionBase, nil, batchStatusKey)
		if err == nil {
			prevIssue = lockedPrev
		}

		if err != nil {
			status, code, unknown := batchDeliveryFailure(err)
			reject(index, status, code, unknown)
			break itemLoop
		}
		revision := issue.Revision
		if outcome.Replayed && outcome.CompletionReceipt != nil {
			revision = outcome.CompletionReceipt.CompletedRevision
		}
		response.Results[index] = BatchUpdateIssueResult{Index: index, IssueID: issueID, State: "committed", Code: "updated", Revision: &revision}
		response.Updated++
		if outcome.Replayed {
			continue itemLoop
		}

		prefix := h.getIssuePrefix(r.Context(), issue.WorkspaceID)
		resp := issueToResponse(issue, prefix)
		actorType, actorID := h.resolveActor(r, userID, workspaceID)

		fillBatch(&resp)
		assigneeChanged := (req.Updates.AssigneeType != nil || req.Updates.AssigneeID != nil || assigneeFieldsTouched(rawUpdates)) &&
			(prevIssue.AssigneeType.String != issue.AssigneeType.String || uuidToString(prevIssue.AssigneeID) != uuidToString(issue.AssigneeID))
		statusChanged := req.Updates.Status != nil && prevIssue.Status != issue.Status
		priorityChanged := req.Updates.Priority != nil && prevIssue.Priority != issue.Priority
		projectChanged := req.Updates.ProjectID != nil && uuidToString(prevIssue.ProjectID) != uuidToString(issue.ProjectID)

		h.publish(protocol.EventIssueUpdated, workspaceID, actorType, actorID, map[string]any{
			"suppress_execution": !admission.Formal(issue.AdmissionStatus),
			"issue":              resp,
			"assignee_changed":   assigneeChanged,
			"status_changed":     statusChanged,
			"priority_changed":   priorityChanged,
			"project_changed":    projectChanged,
			// The listeners address the "unassigned" notice and the activity's
			// from-side with these, as they do for UpdateIssue.
			"prev_assignee_type": textToPtr(prevIssue.AssigneeType),
			"prev_assignee_id":   uuidToPtr(prevIssue.AssigneeID),
		})

		// Reassignment does not cancel existing tasks (#4963 / MUL-4113) —
		// mirrors UpdateIssue. See that handler for the rationale.
		//
		// Same single predicate as UpdateIssue — batch must not grow its own
		// copy of the enqueue rule (the historical source of four-entry-point
		// drift, MUL-3375). suppress_run applies batch-wide.
		if trigger, ok := h.IssueService.WillEnqueueRun(r.Context(),
			service.IssueTriggerInput{
				Issue:           issue,
				PrevStatus:      prevIssue.Status,
				AssigneeChanged: assigneeChanged,
				StatusChanged:   statusChanged,
			},
			h.issueTriggerWriteProbe(r, actorType, actorID, issue),
		); ok && !req.Updates.SuppressRun {
			h.dispatchIssueRun(r.Context(), issue, trigger, actorType, actorID, req.Updates.HandoffNote)
		}

		// No status change — not even → cancelled — cancels active tasks here,
		// mirroring UpdateIssue (MUL-4465). See that handler for the rationale.

		// Platform-driven parent notification, mirrored from UpdateIssue
		// (MUL-2538) but DEFERRED to after the loop. Evaluating the stage
		// barrier here, per-child, would read a mid-batch sibling snapshot and
		// fire a stale "advance Stage N+1" wake when one batch closes several
		// stages at once (MUL-4155). Collect the terminal transitions and let
		// notifyParentsOfBatchChildDone below evaluate each parent once against
		// the batch's final committed state. Same transition guard as
		// notifyParentOfChildDone: a non-terminal -> terminal move on a child.
		// Resolve both sides to the canonical status they inherit before the
		// terminal test, so a batch that moves the last child onto a CUSTOM
		// done/cancelled status still enters the stage barrier below. A literal
		// comparison here left childDoneCompleted empty and silently skipped
		// notifyParentsOfBatchChildDone entirely. (MUL-6243)
		if statusChanged && issue.ParentIssueID.Valid {
			prevTerminal := isTerminalChildStatus(
				issuestatus.Effective(r.Context(), h.Queries, prevIssue.WorkspaceID, prevIssue.Status))
			nowTerminal := isTerminalChildStatus(
				issuestatus.Effective(r.Context(), h.Queries, issue.WorkspaceID, issue.Status))
			if !prevTerminal && nowTerminal {
				childDoneCompleted = append(childDoneCompleted, issue)
			}
		}

	}

	// Aggregate parent/stage notification over the whole batch's final state so
	// each affected parent gets at most one accurate comment + wake, independent
	// of issue_ids order (MUL-4155). Best-effort; failure does not abort the
	// batch. Single-issue UpdateIssue is unchanged and still notifies inline.
	h.notifyParentsOfBatchChildDone(r.Context(), childDoneCompleted)

	slog.Info("batch update issues", append(logger.RequestAttrs(r), "count", response.Updated)...)
	writeJSON(w, responseStatus, response)
}

type BatchDeleteIssuesRequest struct {
	IssueIDs []string `json:"issue_ids"`
}

func (h *Handler) BatchDeleteIssues(w http.ResponseWriter, r *http.Request) {
	var req BatchDeleteIssuesRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if len(req.IssueIDs) == 0 {
		writeError(w, http.StatusBadRequest, "issue_ids is required")
		return
	}

	_, ok := requireUserID(w, r)
	if !ok {
		return
	}

	workspaceID := h.resolveWorkspaceID(r)
	// Same rule as DeleteIssue: a batch of one must not be a way around it.
	if !h.requireAgentAutonomy(w, r, workspaceID, service.AutonomyContributor, "delete issues") {
		return
	}
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}
	if h.rejectLegacyCollaborationBatch(w, r, wsUUID, req.IssueIDs) {
		return
	}
	parentIDs := make([]pgtype.UUID, 0, len(req.IssueIDs))
	for _, issueID := range req.IssueIDs {
		if parsed, err := util.ParseUUID(issueID); err == nil {
			parentIDs = append(parentIDs, parsed)
		}
	}
	if h.rejectCollaborationChildDelete(w, r, wsUUID, parentIDs) {
		return
	}
	issues := make([]db.Issue, 0, len(req.IssueIDs))
	excludedIDs := make([]pgtype.UUID, 0, len(req.IssueIDs))
	seenIssueIDs := make(map[pgtype.UUID]struct{}, len(req.IssueIDs))
	for _, issueID := range req.IssueIDs {
		issueUUID, err := util.ParseUUID(issueID)
		if err != nil {
			continue
		}
		if _, duplicate := seenIssueIDs[issueUUID]; duplicate {
			continue
		}
		issue, err := h.Queries.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{
			ID:          issueUUID,
			WorkspaceID: wsUUID,
		})
		if err != nil {
			continue
		}

		seenIssueIDs[issueUUID] = struct{}{}
		issues = append(issues, issue)
		excludedIDs = append(excludedIDs, issue.ID)
	}
	deleteResult, err := h.deleteIssuesAndCollectAttachmentURLs(r, issues, excludedIDs)
	if err != nil {
		slog.Warn("batch delete issues failed", "error", err)
		if errors.Is(err, errIssueHasCollaborationChildren) {
			writeIssueHasCollaborationChildren(w)
			return
		}
		if writeIssueUpdateAccessError(w, err) {
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to delete issues")
		return
	}
	h.TaskService.PublishIssueDeletionTaskCancellations(r.Context(), wsUUID, deleteResult.CancelledTasks)
	h.deleteS3Objects(r.Context(), deleteResult.AttachmentURLs)
	actorType, actorID := deleteResult.ActorType, deleteResult.ActorID
	for _, issue := range issues {
		h.publish(protocol.EventIssueDeleted, workspaceID, actorType, actorID, map[string]any{"issue_id": uuidToString(issue.ID)})
	}
	h.publishDetachedChildren(r.Context(), deleteResult.DetachedChildren, actorType, actorID)
	deleted := len(issues)

	slog.Info("batch delete issues", append(logger.RequestAttrs(r), "count", deleted)...)
	writeJSON(w, http.StatusOK, map[string]any{"deleted": deleted})
}
