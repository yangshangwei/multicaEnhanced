package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/service"
)

func (h *Handler) AdminChangeAdmission(w http.ResponseWriter, r *http.Request) {
	actor, ok := h.requirePlatformAction(w, r, service.PlatformActionAdmission)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "installation id")
	if !ok {
		return
	}
	key, ok := parseUUIDOrBadRequest(w, r.Header.Get("Idempotency-Key"), "idempotency key")
	if !ok {
		return
	}
	var body struct {
		Admission       string          `json:"admission"`
		ExpectedVersion string          `json:"expected_admission_version"`
		Reason          string          `json:"reason"`
		BatchItem       json.RawMessage `json:"batch_item"`
	}
	if !passwordDecode(w, r, &body) {
		return
	}
	version, err := strconv.ParseInt(body.ExpectedVersion, 10, 64)
	if err != nil || version < 1 || strconv.FormatInt(version, 10) != body.ExpectedVersion {
		adminError(w, r, 400, "invalid_admission_version", "A current admission version is required")
		return
	}
	params := service.AdminAdmissionParams{
		OrganizationID: actor.OrganizationID, InstallationID: id, IdempotencyKey: key,
		ExpectedVersion: version, Admission: body.Admission, Reason: body.Reason, RequestID: adminRequestID(r),
	}
	// An explicit null or incomplete batch context cannot become a single-item write.
	if body.BatchItem != nil {
		var item struct {
			ActorID string  `json:"actor_id"`
			Group   *string `json:"group"`
		}
		decoder := json.NewDecoder(bytes.NewReader(body.BatchItem))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&item); err != nil || item.Group == nil {
			adminError(w, r, http.StatusBadRequest, "invalid_request", "A batch item requires an actor and group filter")
			return
		}
		actorID, ok := parseUUIDOrBadRequest(w, item.ActorID, "batch actor id")
		if !ok {
			return
		}
		params.BatchItem = &service.AdminAdmissionBatchItem{ActorID: actorID, Group: *item.Group}
	}
	result, err := h.managedInstallationService().ChangeAdmission(r.Context(), params, h.TaskService)
	if err != nil {
		adminServiceError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"operation": adminOperationResponse(result.Operation), "target": map[string]any{"id": uuidToString(result.Installation.ID), "admission": result.Installation.Admission, "admission_version": strconv.FormatInt(result.Installation.AdmissionVersion, 10)}})
}
