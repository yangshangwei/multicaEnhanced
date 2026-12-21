package service

import (
	"context"
	"time"

	"github.com/multica-ai/multica/server/internal/collaboration/knowledgeauto"
	"github.com/multica-ai/multica/server/pkg/llm"
)

const (
	knowledgeAutomationMaxInputBytes    = knowledgeauto.MaxInputBytes
	knowledgeAutomationGenerationTokens = knowledgeauto.GenerationTokens
	knowledgeAutomationGenerationBytes  = knowledgeauto.GenerationBytes
	knowledgeAutomationCheckTokens      = knowledgeauto.CheckTokens
	knowledgeAutomationCheckBytes       = knowledgeauto.CheckBytes
)

type (
	knowledgeAutomationInput          = knowledgeauto.Input
	knowledgeAutomationSource         = knowledgeauto.Source
	knowledgeAutomationPredecessor    = knowledgeauto.Predecessor
	knowledgeAutomationComparison     = knowledgeauto.Comparison
	knowledgeAutomationStatement      = knowledgeauto.Statement
	knowledgeAutomationCandidate      = knowledgeauto.Candidate
	knowledgeAutomationCheck          = knowledgeauto.Check
	knowledgeAutomationModelRequest   = knowledgeauto.ModelRequest
	knowledgeAutomationModelError     = knowledgeauto.ModelError
	knowledgeAutomationSourceText     = knowledgeauto.SourceText
	knowledgeAutomationPriorText      = knowledgeauto.PriorText
	knowledgeAutomationComparisonText = knowledgeauto.ComparisonText
	knowledgeAutomationCandidateText  = knowledgeauto.CandidateText
)

func automationModelError(reason string) error {
	return knowledgeauto.NewModelError(reason)
}

func buildKnowledgeAutomationGenerationRequest(input knowledgeAutomationInput) (knowledgeAutomationModelRequest, error) {
	return knowledgeauto.BuildGenerationRequest(input)
}

func buildKnowledgeAutomationCheckRequest(input knowledgeAutomationInput, candidates []knowledgeAutomationCandidate) (knowledgeAutomationModelRequest, error) {
	return knowledgeauto.BuildCheckRequest(input, candidates)
}

func checkKnowledgeAutomationRequestBudget(request knowledgeAutomationModelRequest, model string) error {
	return knowledgeauto.CheckRequestBudget(request, model)
}

func callKnowledgeAutomationModel(ctx context.Context, client *llm.Client, request knowledgeAutomationModelRequest) (llm.JSONResult, error) {
	unknown := llm.JSONResult{Usage: llm.JSONUsage{Status: llm.UsageUnknown}}
	if !client.Enabled() {
		return unknown, &knowledgeAutomationModelError{Reason: "model_unconfigured", Cause: llm.ErrNotConfigured}
	}
	if request.MaxTokens != knowledgeAutomationGenerationTokens || request.MaxOutputBytes != knowledgeAutomationGenerationBytes {
		if request.MaxTokens != knowledgeAutomationCheckTokens || request.MaxOutputBytes != knowledgeAutomationCheckBytes {
			return unknown, automationModelError("model_request_invalid")
		}
	}
	if err := checkKnowledgeAutomationRequestBudget(request, client.DefaultModel()); err != nil {
		return unknown, err
	}
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	result, err := client.GenerateJSONResult(ctx, "", request.SystemPrompt, request.UserPrompt, 0, request.MaxTokens)
	if err != nil {
		return result, &knowledgeAutomationModelError{Reason: "model_request_failed", Cause: err}
	}
	if len(result.Text) > request.MaxOutputBytes {
		result.Text = ""
		return result, automationModelError("model_output_too_large")
	}
	if !knowledgeauto.ValidJSON(result.Text) {
		result.Text = ""
		return result, automationModelError("model_output_invalid")
	}
	return result, nil
}
