package handler

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// GetIssueSourceSelection applies the execution review's current read permissions
// before returning the relative path of the most recent viewable change.
func (h *Handler) GetIssueSourceSelection(w http.ResponseWriter, r *http.Request) {
	issue, ok := h.loadIssueForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	if !issue.ProjectID.Valid {
		writeJSON(w, http.StatusOK, nil)
		return
	}
	selection, err := h.Queries.GetIssueSourceSelection(r.Context(), db.GetIssueSourceSelectionParams{
		WorkspaceID: issue.WorkspaceID, IssueID: issue.ID, ProjectID: issue.ProjectID,
	})
	if isNotFound(err) {
		writeJSON(w, http.StatusOK, nil)
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load source selection")
		return
	}
	if _, _, ok := h.requireTaskReadAccess(w, r, uuidToString(selection.TaskID)); !ok {
		return
	}
	writeJSON(w, http.StatusOK, selection)
}
