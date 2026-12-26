package handler

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/service"
)

// ListCommunitySkillCatalog returns the curated open-source community skill
// repositories and skill summaries (embedded pure-Markdown packs plus GitHub
// import shortcuts).
func (h *Handler) ListCommunitySkillCatalog(w http.ResponseWriter, r *http.Request) {
	catalog, err := service.CommunitySkillCatalog()
	if err != nil {
		writeErrorCode(w, http.StatusServiceUnavailable, "resource_store_unavailable", "The community skill catalog is temporarily unavailable")
		return
	}
	writeJSON(w, http.StatusOK, catalog)
}

// GetCommunitySkillDetail returns the embedded SKILL.md, supporting files, and
// upstream LICENSE for a curated community skill.
func (h *Handler) GetCommunitySkillDetail(w http.ResponseWriter, r *http.Request) {
	repoID := chi.URLParam(r, "repoId")
	skillSlug := chi.URLParam(r, "skillSlug")
	if repoID == "" || skillSlug == "" {
		writeError(w, http.StatusBadRequest, "repoId and skillSlug are required")
		return
	}
	detail, found, err := service.CommunitySkillDetailByKey(repoID, skillSlug)
	if err != nil {
		writeErrorCode(w, http.StatusServiceUnavailable, "resource_store_unavailable", "The community skill detail is temporarily unavailable")
		return
	}
	if !found {
		writeError(w, http.StatusNotFound, "community skill not found")
		return
	}
	writeJSON(w, http.StatusOK, detail)
}
