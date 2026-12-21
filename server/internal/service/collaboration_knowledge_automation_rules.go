package service

import "github.com/multica-ai/multica/server/internal/collaboration/knowledgeauto"

func parseKnowledgeAutomationGeneration(raw string, input knowledgeAutomationInput) ([]knowledgeAutomationCandidate, error) {
	return knowledgeauto.ParseGeneration(raw, input)
}

func validateKnowledgeAutomationCandidates(input knowledgeAutomationInput, candidates []knowledgeAutomationCandidate) error {
	return knowledgeauto.ValidateCandidates(input, candidates)
}

func parseKnowledgeAutomationChecks(raw string, input knowledgeAutomationInput, candidates []knowledgeAutomationCandidate) ([]knowledgeAutomationCheck, error) {
	return knowledgeauto.ParseChecks(raw, input, candidates)
}

func normalizeKnowledgeAutomationContent(value string) string {
	return knowledgeauto.NormalizeContent(value)
}

func knowledgeAutomationRuleOutcome(candidate knowledgeAutomationCandidate, check knowledgeAutomationCheck, predecessorComparisonRef string) (string, string) {
	return knowledgeauto.RuleOutcome(candidate, check, predecessorComparisonRef)
}
