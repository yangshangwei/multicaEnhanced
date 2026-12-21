package knowledgeauto

import (
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/pkg/protocol"
)

func testInputFixture(t *testing.T) Input {
	t.Helper()
	result, basis := "Amounts use cents. Preserve the request identity.", "The accepted API contract records both rules."
	canonical, ok := canonicalDelivery(result, basis)
	if !ok {
		t.Fatal("canonicalDelivery failed")
	}
	return Input{
		MaxCandidates: 3,
		Sources: []Source{{
			Ref:       "s1",
			Result:    result,
			Basis:     basis,
			Canonical: canonical,
			Source: protocol.CollaborationKnowledgeSource{
				Kind:             "delivery",
				IssueID:          "00000000-0000-4000-8000-000000000001",
				SubmissionID:     "00000000-0000-4000-8000-000000000002",
				DeliveryEventSeq: "10",
				AcceptedEventSeq: "11",
				SHA256:           protocol.CollaborationKnowledgeHash(canonical),
			},
		}},
	}
}

func testGenerationJSON(t *testing.T, refs ...string) string {
	t.Helper()
	candidates := make([]map[string]any, 0, len(refs))
	for _, ref := range refs {
		candidates = append(candidates, map[string]any{
			"ref":     ref,
			"summary": "Amounts use cents.",
			"statements": []Statement{{
				Text:      "Amounts use cents.",
				SourceRef: "s1",
				Field:     "result",
				Quote:     "Amounts use cents.",
			}},
		})
	}
	raw, err := json.Marshal(map[string]any{"candidates": candidates})
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func requireReason(t *testing.T, err error, reason string) {
	t.Helper()
	var failure *ModelError
	if !errors.As(err, &failure) || failure.Reason != reason || err.Error() != reason {
		t.Fatalf("error=%v, want fixed reason %q", err, reason)
	}
}

func TestBuildRequestsAndPrivacyBoundaries(t *testing.T) {
	input := testInputFixture(t)
	input.Comparisons = []Comparison{{Ref: "c1", Summary: "Comparison summary", Content: "PRIVATE OTHER SOURCE COMPARISON"}}

	generation, err := BuildGenerationRequest(input)
	if err != nil {
		t.Fatal(err)
	}
	if generation.MaxTokens != GenerationTokens || generation.MaxOutputBytes != GenerationBytes || strings.Contains(generation.UserPrompt, "PRIVATE OTHER SOURCE") {
		t.Fatalf("wrong generation budget or comparison disclosure: %+v", generation)
	}

	candidates, err := ParseGeneration(testGenerationJSON(t, "k1"), input)
	if err != nil {
		t.Fatal(err)
	}
	check, err := BuildCheckRequest(input, candidates)
	if err != nil {
		t.Fatal(err)
	}
	if check.MaxTokens != CheckTokens || check.MaxOutputBytes != CheckBytes || !strings.Contains(check.UserPrompt, "PRIVATE OTHER SOURCE COMPARISON") {
		t.Fatalf("checker omitted comparison or changed budget: %+v", check)
	}
	for _, req := range []ModelRequest{generation, check} {
		for _, private := range []string{input.Sources[0].Source.IssueID, input.Sources[0].Source.SubmissionID, input.Sources[0].Source.SHA256} {
			if strings.Contains(req.UserPrompt, private) || strings.Contains(req.SystemPrompt, private) {
				t.Fatalf("private identity %q leaked into model request", private)
			}
		}
	}
}

func TestValidJSONSurrogatesAndAliases(t *testing.T) {
	for _, valid := range []string{
		`{"ok":true}`,
		`{"emoji":"\ud83d\ude00"}`,
		`{"escaped":"a\\u0072"}`,
	} {
		if !ValidJSON(valid) {
			t.Fatalf("rejected valid JSON %s", valid)
		}
	}
	for name, raw := range map[string]string{
		"non object":        `[]`,
		"duplicate key":     `{"a":1,"a":2}`,
		"case alias":        `{"ref":"k1","Ref":"k2"}`,
		"invalid utf8":      `{"a":"` + string([]byte{0xff}) + `"}`,
		"unpaired high":     `{"a":"\ud800"}`,
		"unpaired low":      `{"a":"\udc00"}`,
		"high non-low pair": `{"a":"\ud800\u0041"}`,
		"trailing json":     `{}{}`,
	} {
		t.Run(name, func(t *testing.T) {
			if ValidJSON(raw) {
				t.Fatalf("accepted invalid JSON %q", name)
			}
		})
	}
}

func TestValidateInputBudgets(t *testing.T) {
	input := testInputFixture(t)
	for len(input.Sources) < MaxSources+1 {
		input.Sources = append(input.Sources, input.Sources[0])
	}
	requireReason(t, ValidateInput(input), "source_budget_exceeded")

	input = testInputFixture(t)
	input.Sources = nil
	requireReason(t, ValidateInput(input), "source_invalid")

	input = testInputFixture(t)
	for i := 0; i < MaxComparisons+1; i++ {
		input.Comparisons = append(input.Comparisons, Comparison{Ref: "c" + strconv.Itoa(i+1), Content: "Other", Summary: "Other"})
	}
	requireReason(t, ValidateInput(input), "target_budget_exceeded")

	input = testInputFixture(t)
	input.MaxCandidates = MaxCandidates + 1
	requireReason(t, ValidateInput(input), "model_request_invalid")
}
