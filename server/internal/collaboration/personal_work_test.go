package collaboration

import (
	"fmt"
	"strings"
	"testing"
)

func TestValidatePersonalWorkSourceRefs(t *testing.T) {
	validHash := strings.Repeat("a", 64)
	validUUID := "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"

	if code := ValidatePersonalWorkSourceRefs([]PersonalWorkSourceRef{}); code != "" {
		t.Fatalf("empty non-nil slice rejected: %q", code)
	}
	if code := ValidatePersonalWorkSourceRefs([]PersonalWorkSourceRef{
		{Kind: "memory", Version: "1", SHA256: validHash},
		{Kind: "comment", Version: "1", SHA256: validHash, CommentID: validUUID},
		{Kind: "comment", Version: "2", SHA256: validHash, CommentID: validUUID},
		{Kind: "comment", Version: "1", SHA256: validHash, CommentID: "00000000-0000-0000-0000-000000000000"},
	}); code != "" {
		t.Fatalf("valid refs rejected: %q", code)
	}

	maxRefs := make([]PersonalWorkSourceRef, 0, MaxPersonalWorkSourceRefs)
	for i := 0; i < MaxPersonalWorkSourceRefs; i++ {
		maxRefs = append(maxRefs, PersonalWorkSourceRef{
			Kind:      "comment",
			Version:   fmt.Sprintf("%d", i+1),
			SHA256:    validHash,
			CommentID: validUUID,
		})
	}
	if code := ValidatePersonalWorkSourceRefs(maxRefs); code != "" {
		t.Fatalf("exact max refs rejected: %q", code)
	}
	overMax := append(append([]PersonalWorkSourceRef{}, maxRefs...), PersonalWorkSourceRef{
		Kind:      "comment",
		Version:   "33",
		SHA256:    validHash,
		CommentID: validUUID,
	})
	if code := ValidatePersonalWorkSourceRefs(overMax); code != "invalid_personal_work_inputs" {
		t.Fatalf("over-max refs code=%q", code)
	}

	for name, refs := range map[string][]PersonalWorkSourceRef{
		"nil slice":           nil,
		"zero version":        {{Kind: "memory", Version: "0", SHA256: validHash}},
		"leading zero":        {{Kind: "memory", Version: "01", SHA256: validHash}},
		"plus sign version":   {{Kind: "memory", Version: "+1", SHA256: validHash}},
		"short sha256":        {{Kind: "memory", Version: "1", SHA256: "aaaa"}},
		"uppercase sha256":    {{Kind: "memory", Version: "1", SHA256: strings.Repeat("A", 64)}},
		"memory with comment": {{Kind: "memory", Version: "1", SHA256: validHash, CommentID: validUUID}},
		"duplicate memory": {
			{Kind: "memory", Version: "1", SHA256: validHash},
			{Kind: "memory", Version: "2", SHA256: validHash},
		},
		"comment missing id":   {{Kind: "comment", Version: "1", SHA256: validHash}},
		"comment uppercase id": {{Kind: "comment", Version: "1", SHA256: validHash, CommentID: strings.ToUpper(validUUID)}},
		"comment unhyphenated": {{Kind: "comment", Version: "1", SHA256: validHash, CommentID: strings.ReplaceAll(validUUID, "-", "")}},
		"comment braced id":    {{Kind: "comment", Version: "1", SHA256: validHash, CommentID: "{" + validUUID + "}"}},
		"comment urn id":       {{Kind: "comment", Version: "1", SHA256: validHash, CommentID: "urn:uuid:" + validUUID}},
		"comment padded id":    {{Kind: "comment", Version: "1", SHA256: validHash, CommentID: " " + validUUID}},
		"duplicate comment": {
			{Kind: "comment", Version: "1", SHA256: validHash, CommentID: validUUID},
			{Kind: "comment", Version: "1", SHA256: validHash, CommentID: validUUID},
		},
		"unknown kind": {{Kind: "delivery", Version: "1", SHA256: validHash}},
	} {
		t.Run(name, func(t *testing.T) {
			if code := ValidatePersonalWorkSourceRefs(refs); code != "invalid_personal_work_inputs" {
				t.Fatalf("got %q, want invalid_personal_work_inputs", code)
			}
		})
	}
}
