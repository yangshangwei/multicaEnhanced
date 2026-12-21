package knowledgeauto

import (
	"strings"
	"testing"
)

func TestParseGenerationAndChecks(t *testing.T) {
	input := testInputFixture(t)
	input.Comparisons = []Comparison{{Ref: "c1", Content: "Other rule", Summary: "Other rule"}}

	zero, err := ParseGeneration(`{"candidates":[]}`, input)
	if err != nil || zero == nil || len(zero) != 0 {
		t.Fatalf("zero candidates should succeed: %+v %v", zero, err)
	}

	candidates, err := ParseGeneration(testGenerationJSON(t, "k1"), input)
	if err != nil || len(candidates) != 1 || candidates[0].Intent != "create" || candidates[0].Content != "Amounts use cents." {
		t.Fatalf("ParseGeneration valid=%+v err=%v", candidates, err)
	}

	validCheck := `{"checks":[{"ref":"k1","support":"supported","reuse":"reusable","relation":"novel","related_refs":[],"reason":"Supported by accepted result."}]}`
	checks, err := ParseChecks(validCheck, input, candidates)
	if err != nil || len(checks) != 1 || checks[0].Ref != "k1" {
		t.Fatalf("ParseChecks valid=%+v err=%v", checks, err)
	}

	_, err = ParseGeneration(strings.Repeat(" ", GenerationBytes+1), input)
	requireReason(t, err, "model_output_too_large")

	_, err = ParseChecks(strings.Repeat(" ", CheckBytes+1), input, candidates)
	requireReason(t, err, "model_output_too_large")

	_, err = ParseChecks(strings.Replace(validCheck, `"novel"`, `"duplicate"`, 1), input, candidates)
	requireReason(t, err, "model_output_invalid")
}

func TestRuleOutcomeMatrix(t *testing.T) {
	for _, tc := range []struct {
		name, intent, support, reuse, relation, predecessor, wantOutcome, wantReason string
		refs                                                                         []string
	}{
		{"create novel", "create", "supported", "reusable", "novel", "", "accept", "rules_passed", nil},
		{"create duplicate", "create", "supported", "reusable", "duplicate", "", "duplicate", "duplicate", []string{"c1"}},
		{"revalidate self duplicate", "revalidate", "supported", "reusable", "duplicate", "c1", "accept", "rules_passed", []string{"c1"}},
		{"revise self conflict", "revise", "supported", "reusable", "conflict", "c1", "accept", "rules_passed", []string{"c1"}},
		{"revise multi conflict", "revise", "supported", "reusable", "conflict", "c1", "review_pending", "conflict", []string{"c1", "c2"}},
		{"revalidate unrelated dup", "revalidate", "supported", "reusable", "duplicate", "c1", "review_pending", "comparison_conflict", []string{"c2"}},
		{"revalidate self conflict", "revalidate", "supported", "reusable", "conflict", "c1", "review_pending", "conflict", []string{"c1"}},
		{"missing predecessor ref", "revise", "supported", "reusable", "novel", "", "review_pending", "comparison_unavailable", nil},
		{"unsupported", "create", "unsupported", "reusable", "novel", "", "review_pending", "unsupported_content", nil},
		{"transient", "create", "supported", "transient", "novel", "", "transient", "no_reusable_knowledge", nil},
		{"reuse uncertain", "create", "supported", "uncertain", "novel", "", "review_pending", "reuse_uncertain", nil},
		{"relation uncertain", "create", "supported", "reusable", "uncertain", "", "review_pending", "comparison_uncertain", nil},
		{"unknown intent", "approve", "supported", "reusable", "novel", "", "review_pending", "model_output_invalid", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			candidate := Candidate{Ref: "k1", Intent: tc.intent}
			check := Check{Ref: "k1", Support: tc.support, Reuse: tc.reuse, Relation: tc.relation, RelatedRefs: tc.refs, Reason: "PRIVATE"}
			outcome, reason := RuleOutcome(candidate, check, tc.predecessor)
			if outcome != tc.wantOutcome || reason != tc.wantReason {
				t.Fatalf("RuleOutcome()=(%q,%q), want (%q,%q)", outcome, reason, tc.wantOutcome, tc.wantReason)
			}
		})
	}
}

func TestNormalizeContent(t *testing.T) {
	in := " Keep  spaces.\r\nLine2.\rLine3. "
	want := " Keep  spaces.\nLine2.\nLine3. "
	if got := NormalizeContent(in); got != want {
		t.Fatalf("NormalizeContent()=%q, want %q", got, want)
	}
}
