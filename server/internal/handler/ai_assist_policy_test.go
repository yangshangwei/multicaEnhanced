package handler

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/llm"
)

func TestAIAssistTimeoutEnvConfiguration(t *testing.T) {
	t.Setenv("MULTICA_AI_ASSIST_RECOMMEND_FIRST_TOKEN_TIMEOUT", "3s")
	t.Setenv("MULTICA_AI_ASSIST_RECOMMEND_IDLE_TIMEOUT", "7")
	t.Setenv("MULTICA_AI_ASSIST_RECOMMEND_TOTAL_TIMEOUT", "invalid")
	got := assistRecommendTimeouts()
	if got.FirstToken != 3*time.Second || got.Idle != 7*time.Second || got.Total != defaultRecommendTotalTimeout {
		t.Fatalf("unexpected recommend timeouts: %+v", got)
	}

	t.Setenv("MULTICA_AI_ASSIST_OPTIMIZE_TOTAL_TIMEOUT", "25s")
	t.Setenv("MULTICA_AI_ASSIST_DRAFT_FIRST_TOKEN_TIMEOUT", "12")
	if opt := assistOptimizeTimeouts(); opt.Total != 25*time.Second || opt.FirstToken != defaultOptimizeFirstTokenTimeout {
		t.Fatalf("unexpected optimize timeouts: %+v", opt)
	}
	if draft := assistDraftTimeouts(); draft.FirstToken != 12*time.Second || draft.Total != defaultDraftTotalTimeout {
		t.Fatalf("unexpected draft timeouts: %+v", draft)
	}
}

func TestRecommendPoolIsolatedFromHeavyAssistPool(t *testing.T) {
	h, _ := creatorTestHandler(t, creatorOutput)
	heavyAcquired := 0
	defer func() {
		for heavyAcquired > 0 {
			<-descriptionAssistSlots
			heavyAcquired--
		}
	}()
	for len(descriptionAssistSlots) < cap(descriptionAssistSlots) {
		descriptionAssistSlots <- struct{}{}
		heavyAcquired++
	}
	// Heavy pool is saturated, but lightweight creator recommendations must still be admitted.
	testutil.Call(t, h.RecommendIssueCreators, newRequest("POST", "/api/issues/recommend-creators", map[string]any{"text": "task"})).Want(200)
}

func TestOptimizeDescriptionStreamFirstTokenAndIdleTimeouts(t *testing.T) {
	t.Run("first token timeout before output", func(t *testing.T) {
		t.Setenv("MULTICA_AI_ASSIST_OPTIMIZE_FIRST_TOKEN_TIMEOUT", "40ms")
		t.Setenv("MULTICA_AI_ASSIST_OPTIMIZE_IDLE_TIMEOUT", "200ms")
		t.Setenv("MULTICA_AI_ASSIST_OPTIMIZE_TOTAL_TIMEOUT", "1s")
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			w.(http.Flusher).Flush()
			select {
			case <-r.Context().Done():
			case <-time.After(300 * time.Millisecond):
			}
		}))
		t.Cleanup(srv.Close)
		retries, _ := llm.Retries(0)
		h := &Handler{Queries: testHandler.Queries, LLM: llm.New(llm.Config{APIKey: "test", BaseURL: srv.URL, DefaultModel: "assist-test", MaxRetries: retries})}
		req := newRequest(http.MethodPost, "/api/issues/optimize-description", map[string]any{"text": "hello", "mode": "manual"})
		req.Header.Set("Accept", "text/event-stream")
		rec := httptest.NewRecorder()
		h.OptimizeIssueDescription(rec, req)
		body := rec.Body.String()
		if !strings.Contains(body, `"code":"ai_first_token_timeout"`) || !strings.Contains(body, `"stage":"before_output"`) {
			t.Fatalf("expected first-token timeout before_output, got:\n%s", body)
		}
	})

	t.Run("idle timeout after partial output", func(t *testing.T) {
		t.Setenv("MULTICA_AI_ASSIST_OPTIMIZE_FIRST_TOKEN_TIMEOUT", "200ms")
		t.Setenv("MULTICA_AI_ASSIST_OPTIMIZE_IDLE_TIMEOUT", "40ms")
		t.Setenv("MULTICA_AI_ASSIST_OPTIMIZE_TOTAL_TIMEOUT", "1s")
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"{\\\"text\\\":\\\"partial\"},\"finish_reason\":\"\"}]}\n\n")
			w.(http.Flusher).Flush()
			select {
			case <-r.Context().Done():
			case <-time.After(300 * time.Millisecond):
			}
		}))
		t.Cleanup(srv.Close)
		retries, _ := llm.Retries(0)
		h := &Handler{Queries: testHandler.Queries, LLM: llm.New(llm.Config{APIKey: "test", BaseURL: srv.URL, DefaultModel: "assist-test", MaxRetries: retries})}
		req := newRequest(http.MethodPost, "/api/issues/optimize-description", map[string]any{"text": "hello", "mode": "manual"})
		req.Header.Set("Accept", "text/event-stream")
		rec := httptest.NewRecorder()
		h.OptimizeIssueDescription(rec, req)
		body := rec.Body.String()
		if !strings.Contains(body, `"code":"ai_idle_timeout"`) || !strings.Contains(body, `"stage":"after_output"`) {
			t.Fatalf("expected idle timeout after_output, got:\n%s", body)
		}
	})
}

func TestAIAssistExternalModelsDefault(t *testing.T) {
	t.Setenv("MULTICA_AI_ASSIST_ALLOW_EXTERNAL_MODELS", "")
	t.Setenv("MULTICA_AI_ASSIST_ALLOWED_EXTERNAL_HOSTS", "")
	h := &Handler{Queries: testHandler.Queries}
	var cfg AIAssistPublicConfig
	testutil.Call(t, h.GetAIAssistPolicy, newRequest(http.MethodGet, "/api/issues/ai-assist-policy", nil)).Want(http.StatusOK).JSON(&cfg)
	if !cfg.Policy.AllowExternalModels || cfg.Policy.AllowedExternalHosts == nil || len(cfg.Policy.AllowedExternalHosts) != 0 {
		t.Fatalf("default workspace should allow external hosts, got %+v", cfg.Policy)
	}

	platform := platformAIAssistPolicy()
	restricted := mergeWorkspaceAIAssistPolicy(platform, []byte(`{"ai_assist_policy":{"allowed_external_hosts":["LLM.corp.internal"]}}`))
	if !restricted.AllowExternalModels || len(restricted.AllowedExternalHosts) != 1 || restricted.AllowedExternalHosts[0] != "llm.corp.internal" {
		t.Fatalf("workspace should limit the default policy to one host, got %+v", restricted)
	}
	disabled := mergeWorkspaceAIAssistPolicy(platform, []byte(`{"ai_assist_policy":{"allow_external_models":false}}`))
	if disabled.AllowExternalModels || len(disabled.AllowedExternalHosts) != 0 {
		t.Fatalf("workspace should be able to disable external models, got %+v", disabled)
	}
}

func TestMergeWorkspaceAIAssistPolicyDisjointHosts(t *testing.T) {
	platform := AIAssistDataBoundaryPolicy{
		AllowExternalModels:  true,
		AllowedExternalHosts: []string{"llm.corp.internal"},
	}
	merged := mergeWorkspaceAIAssistPolicy(platform, []byte(`{"ai_assist_policy":{"allowed_external_hosts":["other.corp.internal"]}}`))
	if merged.AllowExternalModels || len(merged.AllowedExternalHosts) != 0 {
		t.Fatalf("disjoint host lists must not allow unrestricted access, got %+v", merged)
	}
}

func TestMergeWorkspaceAIAssistPolicyOnlyTightens(t *testing.T) {
	platform := AIAssistDataBoundaryPolicy{
		AllowLocalModels:     true,
		AllowExternalModels:  false,
		AllowedExternalHosts: []string{"llm.corp.internal", "gw.corp.internal"},
	}
	// Workspace attempts to relax allow_external_models=true: must stay false.
	merged := mergeWorkspaceAIAssistPolicy(platform, []byte(`{"ai_assist_policy":{"allow_external_models":true,"allow_local_models":false,"allowed_external_hosts":["llm.corp.internal","evil.example"]}}`))
	if merged.AllowExternalModels {
		t.Fatal("workspace must not relax platform allow_external_models=false")
	}
	if merged.AllowLocalModels {
		t.Fatal("workspace tightening allow_local_models=false should apply")
	}
	if len(merged.AllowedExternalHosts) != 1 || merged.AllowedExternalHosts[0] != "llm.corp.internal" {
		t.Fatalf("expected host intersection [llm.corp.internal], got %+v", merged.AllowedExternalHosts)
	}
}

func TestGetAIAssistPolicyAndConfigExposure(t *testing.T) {
	t.Setenv("MULTICA_AI_ASSIST_ALLOW_LOCAL_MODELS", "true")
	t.Setenv("MULTICA_AI_ASSIST_ALLOW_EXTERNAL_MODELS", "false")
	t.Setenv("MULTICA_AI_ASSIST_ALLOWED_EXTERNAL_HOSTS", "LLM.Corp.Internal")
	h := &Handler{Queries: testHandler.Queries}
	var cfg AppConfig
	testutil.Call(t, h.GetConfig, httptest.NewRequest(http.MethodGet, "/api/config", nil)).Want(http.StatusOK).JSON(&cfg)
	if cfg.AIAssist == nil || cfg.AIAssist.ServerEnabled || !cfg.AIAssist.Policy.AllowLocalModels || cfg.AIAssist.Policy.AllowExternalModels {
		t.Fatalf("unexpected config.ai_assist: %+v", cfg.AIAssist)
	}
	if len(cfg.AIAssist.Policy.AllowedExternalHosts) != 1 || cfg.AIAssist.Policy.AllowedExternalHosts[0] != "llm.corp.internal" {
		t.Fatalf("unexpected allowed hosts: %+v", cfg.AIAssist.Policy.AllowedExternalHosts)
	}
	var policyCfg AIAssistPublicConfig
	testutil.Call(t, h.GetAIAssistPolicy, newRequest(http.MethodGet, "/api/issues/ai-assist-policy", nil)).Want(http.StatusOK).JSON(&policyCfg)
	if policyCfg.ServerEnabled || !policyCfg.Policy.AllowLocalModels || policyCfg.Policy.AllowExternalModels {
		t.Fatalf("unexpected workspace policy: %+v", policyCfg)
	}
	// Non-human actor must be rejected.
	agentReq := newRequest(http.MethodGet, "/api/issues/ai-assist-policy", nil)
	agentReq.Header.Set("X-Agent-ID", "agent-1")
	testutil.Call(t, h.GetAIAssistPolicy, agentReq).Want(http.StatusForbidden)
}

func TestRecommendCreatorsCatalogAndVerifyTOCTOU(t *testing.T) {
	id := dbfx.Agent(t, "local-verify-agent", handlerTestRuntimeID(t), testutil.Cols{"description": "Builds billing exports and reconciles invoices."})
	h := &Handler{Queries: testHandler.Queries}
	var catResp struct {
		Candidates   []creatorModelCandidate `json:"candidates"`
		CatalogToken string                  `json:"catalog_token"`
	}
	testutil.Call(t, h.RecommendIssueCreatorsCatalog, newRequest(http.MethodPost, "/api/issues/recommend-creators/catalog", map[string]any{"text": "Fix billing exports"})).Want(http.StatusOK).JSON(&catResp)
	if catResp.CatalogToken == "" || len(catResp.Candidates) == 0 {
		t.Fatalf("expected non-empty catalog and token, got %+v", catResp)
	}
	ref := ""
	for _, c := range catResp.Candidates {
		if strings.Contains(c.DescriptionExcerpt, "billing exports") {
			ref = c.Ref
			break
		}
	}
	if ref == "" {
		t.Fatalf("expected agent in catalog: %+v", catResp.Candidates)
	}
	var verified recommendCreatorsResponse
	testutil.Call(t, h.VerifyIssueCreatorRecommendations, newRequest(http.MethodPost, "/api/issues/recommend-creators/verify", map[string]any{
		"catalog_token": catResp.CatalogToken,
		"candidates":    []map[string]string{{"ref": ref, "evidence": "Builds billing exports"}},
	})).Want(http.StatusOK).JSON(&verified)
	if len(verified.Recommendations) != 1 || verified.Recommendations[0].ActorID != id {
		t.Fatalf("expected verified recommendation for %s, got %+v", id, verified)
	}
	// Tampered token must be rejected.
	testutil.Call(t, h.VerifyIssueCreatorRecommendations, newRequest(http.MethodPost, "/api/issues/recommend-creators/verify", map[string]any{
		"catalog_token": catResp.CatalogToken + "x",
		"candidates":    []map[string]string{{"ref": ref, "evidence": "Builds billing exports"}},
	})).Want(http.StatusBadRequest)
}
