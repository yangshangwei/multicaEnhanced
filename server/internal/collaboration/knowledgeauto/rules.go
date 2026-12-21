package knowledgeauto

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/multica-ai/multica/server/pkg/protocol"
)

type generatedText struct {
	Ref        string      `json:"ref"`
	Summary    string      `json:"summary"`
	Statements []Statement `json:"statements"`
}

// ParseGeneration strictly parses and validates the generation stage JSON
// response against the source-authorized Input and assembles server-owned
// candidate bodies and provenance.
func ParseGeneration(raw string, input Input) ([]Candidate, error) {
	if len(raw) > GenerationBytes {
		return nil, NewModelError("model_output_too_large")
	}
	if err := ValidateInput(input); err != nil {
		return nil, err
	}
	invalid := func() ([]Candidate, error) {
		return nil, NewModelError("model_output_invalid")
	}
	if !ValidJSON(raw) {
		return invalid()
	}
	var output struct {
		Candidates []json.RawMessage `json:"candidates"`
	}
	if !DecodeObject([]byte(raw), &output, "candidates") || output.Candidates == nil {
		return invalid()
	}
	count := len(output.Candidates)
	if len(input.Predecessors) > 0 {
		if count != len(input.Predecessors) {
			return invalid()
		}
	} else if count > input.MaxCandidates {
		return invalid()
	}
	sources := make(map[string]Source, len(input.Sources))
	for _, source := range input.Sources {
		sources[source.Ref] = source
	}
	byRef := make(map[string]Candidate, count)
	for _, item := range output.Candidates {
		var generated struct {
			Ref        string            `json:"ref"`
			Summary    string            `json:"summary"`
			Statements []json.RawMessage `json:"statements"`
		}
		if !DecodeObject(item, &generated, "ref", "summary", "statements") || !ValidText(generated.Summary, MaxSummaryBytes) ||
			len(generated.Statements) == 0 || len(generated.Statements) > MaxStatements {
			return invalid()
		}
		if _, duplicate := byRef[generated.Ref]; duplicate {
			return invalid()
		}
		candidate := Candidate{Ref: generated.Ref, Summary: generated.Summary, Intent: "create",
			Statements: make([]Statement, 0, len(generated.Statements)), Sources: make([]protocol.CollaborationKnowledgeSource, 0, len(generated.Statements))}
		texts := make([]string, 0, len(generated.Statements))
		for _, statementRaw := range generated.Statements {
			var statement Statement
			if !DecodeObject(statementRaw, &statement, "text", "source_ref", "field", "quote") || !ValidText(statement.Text, MaxContentBytes) || !ValidText(statement.Quote, GenerationBytes) {
				return invalid()
			}
			source, found := sources[statement.SourceRef]
			if !found {
				return invalid()
			}
			var field string
			switch statement.Field {
			case "result":
				field = source.Result
			case "basis":
				field = source.Basis
			default:
				return invalid()
			}
			if !strings.Contains(field, statement.Quote) {
				return invalid()
			}
			texts = append(texts, statement.Text)
			candidate.Statements = append(candidate.Statements, statement)
			if !slices.Contains(candidate.Sources, source.Source) {
				candidate.Sources = append(candidate.Sources, source.Source)
			}
		}
		candidate.Content = NormalizeContent(strings.Join(texts, "\n"))
		if !ValidText(candidate.Content, MaxContentBytes) {
			return invalid()
		}
		byRef[candidate.Ref] = candidate
	}
	result := make([]Candidate, 0, count)
	for i := 0; i < count; i++ {
		ref := fmt.Sprintf("k%d", i+1)
		candidate, found := byRef[ref]
		if !found {
			return invalid()
		}
		if len(input.Predecessors) > 0 {
			prior := input.Predecessors[i]
			candidate.Intent = "revise"
			if candidate.Content == NormalizeContent(prior.Content) && candidate.Summary == prior.Summary {
				candidate.Intent = "revalidate"
			}
		}
		result = append(result, candidate)
	}
	return result, nil
}

// ValidateCandidates verifies that candidates match the exact canonical output
// produced by ParseGeneration for input.
func ValidateCandidates(input Input, candidates []Candidate) error {
	generated := make([]generatedText, 0, len(candidates))
	for _, candidate := range candidates {
		generated = append(generated, generatedText{Ref: candidate.Ref, Summary: candidate.Summary, Statements: candidate.Statements})
	}
	raw, err := json.Marshal(struct {
		Candidates []generatedText `json:"candidates"`
	}{generated})
	if err != nil {
		return NewModelError("model_output_invalid")
	}
	parsed, err := ParseGeneration(string(raw), input)
	if err != nil {
		return err
	}
	for i, candidate := range candidates {
		actual := parsed[i]
		if candidate.Ref != actual.Ref || candidate.Content != actual.Content || candidate.Summary != actual.Summary || candidate.Intent != actual.Intent ||
			!slices.Equal(candidate.Statements, actual.Statements) || !slices.Equal(candidate.Sources, actual.Sources) {
			return NewModelError("model_output_invalid")
		}
	}
	return nil
}

// ParseChecks strictly parses and validates the checking stage JSON response
// against input and frozen candidates.
func ParseChecks(raw string, input Input, candidates []Candidate) ([]Check, error) {
	if len(raw) > CheckBytes {
		return nil, NewModelError("model_output_too_large")
	}
	if err := ValidateCandidates(input, candidates); err != nil {
		return nil, err
	}
	invalid := func() ([]Check, error) { return nil, NewModelError("model_output_invalid") }
	if !ValidJSON(raw) {
		return invalid()
	}
	var output struct {
		Checks []json.RawMessage `json:"checks"`
	}
	if !DecodeObject([]byte(raw), &output, "checks") || output.Checks == nil || len(output.Checks) != len(candidates) {
		return invalid()
	}
	knownRefs := make(map[string]bool, len(candidates)+len(input.Comparisons))
	candidateRefs := make(map[string]bool, len(candidates))
	for _, candidate := range candidates {
		candidateRefs[candidate.Ref], knownRefs[candidate.Ref] = true, true
	}
	for _, comparison := range input.Comparisons {
		knownRefs[comparison.Ref] = true
	}
	checks := make(map[string]Check, len(candidates))
	for _, item := range output.Checks {
		var check Check
		if !DecodeObject(item, &check, "ref", "support", "reuse", "relation", "related_refs", "reason") || !candidateRefs[check.Ref] ||
			!slices.Contains([]string{"supported", "unsupported", "uncertain"}, check.Support) || !slices.Contains([]string{"reusable", "transient", "uncertain"}, check.Reuse) ||
			!slices.Contains([]string{"novel", "duplicate", "conflict", "uncertain"}, check.Relation) || !ValidText(check.Reason, MaxCheckReasonBytes) || check.RelatedRefs == nil {
			return invalid()
		}
		if _, duplicate := checks[check.Ref]; duplicate {
			return invalid()
		}
		seen := make(map[string]bool, len(check.RelatedRefs))
		for _, ref := range check.RelatedRefs {
			if !knownRefs[ref] || ref == check.Ref || seen[ref] {
				return invalid()
			}
			seen[ref] = true
		}
		if (check.Relation == "duplicate" || check.Relation == "conflict") && len(check.RelatedRefs) == 0 {
			return invalid()
		}
		checks[check.Ref] = check
	}
	result := make([]Check, 0, len(candidates))
	for _, candidate := range candidates {
		check, found := checks[candidate.Ref]
		if !found {
			return invalid()
		}
		result = append(result, check)
	}
	return result, nil
}

// NormalizeContent canonicalizes CRLF and CR line endings to LF without trimming
// or altering semantic bytes.
func NormalizeContent(value string) string {
	return strings.ReplaceAll(strings.ReplaceAll(value, "\r\n", "\n"), "\r", "\n")
}

// RuleOutcome maps a frozen candidate and its validated check verdict to a
// deterministic settlement outcome and fixed public reason code.
func RuleOutcome(candidate Candidate, check Check, predecessorComparisonRef string) (string, string) {
	if candidate.Ref != check.Ref || !slices.Contains([]string{"create", "revalidate", "revise"}, candidate.Intent) {
		return "review_pending", "model_output_invalid"
	}
	if check.Support != "supported" {
		return "review_pending", "unsupported_content"
	}
	if check.Reuse == "transient" {
		return "transient", "no_reusable_knowledge"
	}
	if check.Reuse != "reusable" {
		return "review_pending", "reuse_uncertain"
	}
	if candidate.Intent != "create" && predecessorComparisonRef == "" {
		return "review_pending", "comparison_unavailable"
	}
	selfOnly := predecessorComparisonRef != "" && len(check.RelatedRefs) == 1 && check.RelatedRefs[0] == predecessorComparisonRef
	switch check.Relation {
	case "novel":
		return "accept", "rules_passed"
	case "duplicate":
		if candidate.Intent == "create" && len(check.RelatedRefs) > 0 {
			return "duplicate", "duplicate"
		}
		if candidate.Intent != "create" && selfOnly {
			return "accept", "rules_passed"
		}
		return "review_pending", "comparison_conflict"
	case "conflict":
		if candidate.Intent == "revise" && selfOnly {
			return "accept", "rules_passed"
		}
		return "review_pending", "conflict"
	default:
		return "review_pending", "comparison_uncertain"
	}
}
