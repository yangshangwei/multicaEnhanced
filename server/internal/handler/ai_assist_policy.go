package handler

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/multica-ai/multica/server/pkg/llm"
)

const (
	defaultRecommendFirstTokenTimeout = 5 * time.Second
	defaultRecommendIdleTimeout       = 8 * time.Second
	defaultRecommendTotalTimeout      = 15 * time.Second

	defaultOptimizeFirstTokenTimeout = 10 * time.Second
	defaultOptimizeIdleTimeout       = 15 * time.Second
	defaultOptimizeTotalTimeout      = 45 * time.Second

	defaultDraftFirstTokenTimeout = 15 * time.Second
	defaultDraftIdleTimeout       = 15 * time.Second
	defaultDraftTotalTimeout      = 45 * time.Second
)

// recommendAssistSlots isolates lightweight creator recommendation traffic from
// heavier draft/refinement requests so slow heavy generations cannot starve it.
var recommendAssistSlots = make(chan struct{}, 8)

// AIAssistDataBoundaryPolicy defines enterprise data-boundary constraints for
// desktop local and external AI assist providers.
type AIAssistDataBoundaryPolicy struct {
	AllowLocalModels     bool     `json:"allow_local_models"`
	AllowExternalModels  bool     `json:"allow_external_models"`
	AllowedExternalHosts []string `json:"allowed_external_hosts"`
}

// AIAssistPublicConfig exposes whether server-side LLM is configured along with
// the effective data-boundary policy.
type AIAssistPublicConfig struct {
	ServerEnabled bool                       `json:"server_enabled"`
	Policy        AIAssistDataBoundaryPolicy `json:"policy"`
}

func parseAssistDurationEnv(key string, fallback time.Duration) time.Duration {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	if d, err := time.ParseDuration(raw); err == nil && d > 0 {
		return d
	}
	if secs, err := strconv.Atoi(raw); err == nil && secs > 0 {
		return time.Duration(secs) * time.Second
	}
	return fallback
}

func parseAssistBoolEnv(key string, fallback bool) bool {
	raw := strings.TrimSpace(strings.ToLower(os.Getenv(key)))
	switch raw {
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	default:
		return fallback
	}
}

func normalizeAllowedHosts(raw []string) []string {
	seen := make(map[string]struct{}, len(raw))
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		h := canonicalURLHost(item)
		if h == "" {
			continue
		}
		if _, ok := seen[h]; ok {
			continue
		}
		seen[h] = struct{}{}
		out = append(out, h)
	}
	return out
}

func platformAIAssistPolicy() AIAssistDataBoundaryPolicy {
	allowLocal := parseAssistBoolEnv("MULTICA_AI_ASSIST_ALLOW_LOCAL_MODELS", true)
	allowExternal := parseAssistBoolEnv("MULTICA_AI_ASSIST_ALLOW_EXTERNAL_MODELS", true)
	var hosts []string
	if rawHosts := strings.TrimSpace(os.Getenv("MULTICA_AI_ASSIST_ALLOWED_EXTERNAL_HOSTS")); rawHosts != "" {
		hosts = normalizeAllowedHosts(strings.Split(rawHosts, ","))
	} else {
		hosts = []string{}
	}
	return AIAssistDataBoundaryPolicy{
		AllowLocalModels:     allowLocal,
		AllowExternalModels:  allowExternal,
		AllowedExternalHosts: hosts,
	}
}

// mergeWorkspaceAIAssistPolicy merges workspace settings JSON with the platform
// policy. Workspace settings may only tighten constraints, never relax them.
func mergeWorkspaceAIAssistPolicy(platform AIAssistDataBoundaryPolicy, settingsJSON []byte) AIAssistDataBoundaryPolicy {
	merged := AIAssistDataBoundaryPolicy{
		AllowLocalModels:     platform.AllowLocalModels,
		AllowExternalModels:  platform.AllowExternalModels,
		AllowedExternalHosts: append([]string{}, platform.AllowedExternalHosts...),
	}
	if len(settingsJSON) == 0 {
		return merged
	}
	var wrapper struct {
		AIAssistPolicy *struct {
			AllowLocalModels     *bool    `json:"allow_local_models"`
			AllowExternalModels  *bool    `json:"allow_external_models"`
			AllowedExternalHosts []string `json:"allowed_external_hosts"`
		} `json:"ai_assist_policy"`
	}
	if err := json.Unmarshal(settingsJSON, &wrapper); err != nil || wrapper.AIAssistPolicy == nil {
		return merged
	}
	ws := wrapper.AIAssistPolicy
	if ws.AllowLocalModels != nil && !*ws.AllowLocalModels {
		merged.AllowLocalModels = false
	}
	if ws.AllowExternalModels != nil && !*ws.AllowExternalModels {
		merged.AllowExternalModels = false
		merged.AllowedExternalHosts = []string{}
		return merged
	}
	if len(ws.AllowedExternalHosts) > 0 {
		wsHosts := normalizeAllowedHosts(ws.AllowedExternalHosts)
		if len(platform.AllowedExternalHosts) == 0 {
			if platform.AllowExternalModels {
				merged.AllowedExternalHosts = wsHosts
			}
		} else {
			allowed := make(map[string]struct{}, len(platform.AllowedExternalHosts))
			for _, h := range platform.AllowedExternalHosts {
				allowed[h] = struct{}{}
			}
			intersect := make([]string, 0, len(wsHosts))
			for _, h := range wsHosts {
				if _, ok := allowed[h]; ok {
					intersect = append(intersect, h)
				}
			}
			merged.AllowedExternalHosts = intersect
		}
		// Desktop interprets an empty list with the switch on as unrestricted.
		if len(merged.AllowedExternalHosts) == 0 {
			merged.AllowExternalModels = false
		}
	}
	return merged
}

func (h *Handler) publicAIAssistConfig() *AIAssistPublicConfig {
	return &AIAssistPublicConfig{
		ServerEnabled: h.LLM != nil && h.LLM.Enabled(),
		Policy:        platformAIAssistPolicy(),
	}
}

// GetAIAssistPolicy returns the workspace-effective AI assist data boundary
// policy and server LLM availability for authenticated human workspace members.
func (h *Handler) GetAIAssistPolicy(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("X-Agent-ID") != "" || r.Header.Get("X-Actor-Source") == "task_token" {
		writeErrorCode(w, http.StatusForbidden, "member_required", "AI assistance requires a human member")
		return
	}
	workspaceID := h.resolveWorkspaceID(r)
	if workspaceID == "" {
		writeErrorCode(w, http.StatusBadRequest, "workspace_required", "workspace context required")
		return
	}
	if _, ok := h.requireWorkspaceMember(w, r, workspaceID, "AI assist policy not found"); !ok {
		return
	}
	wsUUID := parseUUID(workspaceID)
	if !wsUUID.Valid {
		writeErrorCode(w, http.StatusBadRequest, "invalid_workspace", "invalid workspace id")
		return
	}
	policy := platformAIAssistPolicy()
	if h.Queries != nil {
		if ws, err := h.Queries.GetWorkspace(r.Context(), wsUUID); err == nil {
			policy = mergeWorkspaceAIAssistPolicy(policy, ws.Settings)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, AIAssistPublicConfig{
		ServerEnabled: h.LLM != nil && h.LLM.Enabled(),
		Policy:        policy,
	})
}

func assistRecommendTimeouts() llm.StreamTimeouts {
	return llm.StreamTimeouts{
		FirstToken: parseAssistDurationEnv("MULTICA_AI_ASSIST_RECOMMEND_FIRST_TOKEN_TIMEOUT", defaultRecommendFirstTokenTimeout),
		Idle:       parseAssistDurationEnv("MULTICA_AI_ASSIST_RECOMMEND_IDLE_TIMEOUT", defaultRecommendIdleTimeout),
		Total:      parseAssistDurationEnv("MULTICA_AI_ASSIST_RECOMMEND_TOTAL_TIMEOUT", defaultRecommendTotalTimeout),
	}
}

func assistOptimizeTimeouts() llm.StreamTimeouts {
	return llm.StreamTimeouts{
		FirstToken: parseAssistDurationEnv("MULTICA_AI_ASSIST_OPTIMIZE_FIRST_TOKEN_TIMEOUT", defaultOptimizeFirstTokenTimeout),
		Idle:       parseAssistDurationEnv("MULTICA_AI_ASSIST_OPTIMIZE_IDLE_TIMEOUT", defaultOptimizeIdleTimeout),
		Total:      parseAssistDurationEnv("MULTICA_AI_ASSIST_OPTIMIZE_TOTAL_TIMEOUT", defaultOptimizeTotalTimeout),
	}
}

func assistDraftTimeouts() llm.StreamTimeouts {
	return llm.StreamTimeouts{
		FirstToken: parseAssistDurationEnv("MULTICA_AI_ASSIST_DRAFT_FIRST_TOKEN_TIMEOUT", defaultDraftFirstTokenTimeout),
		Idle:       parseAssistDurationEnv("MULTICA_AI_ASSIST_DRAFT_IDLE_TIMEOUT", defaultDraftIdleTimeout),
		Total:      parseAssistDurationEnv("MULTICA_AI_ASSIST_DRAFT_TOTAL_TIMEOUT", defaultDraftTotalTimeout),
	}
}

// logAIAssistOutcome records redacted latency and outcome metrics without
// logging user prompts, model outputs, or credentials.
func logAIAssistOutcome(feature string, streaming bool, outcome string, elapsed, ttft time.Duration) {
	attrs := []any{
		"feature", feature,
		"streaming", streaming,
		"outcome", outcome,
		"elapsed_ms", elapsed.Milliseconds(),
	}
	if ttft > 0 {
		attrs = append(attrs, "ttft_ms", ttft.Milliseconds())
	}
	slog.Info("ai_assist_request", attrs...)
}
