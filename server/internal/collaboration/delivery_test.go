package collaboration

import (
	"errors"
	"strings"
	"testing"
)

func TestDeliveryTextValid(t *testing.T) {
	if !DeliveryTextValid("Delivered result") {
		t.Fatal("rejected valid delivery text")
	}
	if !DeliveryTextValid(strings.Repeat("a", DeliveryTextLimit)) {
		t.Fatal("rejected exact limit delivery text")
	}
	for name, text := range map[string]string{
		"empty":        "",
		"whitespace":   " \t\r\n ",
		"invalid utf8": "ok" + string([]byte{0xff}),
		"too large":    strings.Repeat("a", DeliveryTextLimit+1),
	} {
		t.Run(name, func(t *testing.T) {
			if DeliveryTextValid(text) {
				t.Fatalf("accepted invalid text %q", name)
			}
		})
	}
}

func TestValidateDeliveryProse(t *testing.T) {
	maxText := strings.Repeat("x", DeliveryTextLimit)
	overText := strings.Repeat("x", DeliveryTextLimit+1)
	invalidUTF8 := "a" + string([]byte{0xff})

	for _, tc := range []struct {
		name           string
		note, basis    string
		selfCompletion bool
		want           string
	}{
		{"valid external", "Result text", "Basis text", false, ""},
		{"valid external at limit", maxText, maxText, false, ""},
		{"valid self without basis", "Self result", "", true, ""},
		{"valid self with basis", "Self result", "Self basis", true, ""},
		{"self whitespace basis still required", "Self result", "   ", true, "basis_required"},
		{"blank note", "   ", "Basis", false, "result_required"},
		{"note too large", overText, "Basis", false, "result_too_large"},
		{"note invalid utf8", invalidUTF8, "Basis", false, "result_too_large"},
		{"blank basis external", "Result", "", false, "basis_required"},
		{"whitespace basis external", "Result", " \n ", false, "basis_required"},
		{"basis too large", "Result", overText, false, "basis_too_large"},
		{"basis invalid utf8", "Result", invalidUTF8, true, "basis_too_large"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := ValidateDeliveryProse(tc.note, tc.basis, tc.selfCompletion); got != tc.want {
				t.Fatalf("ValidateDeliveryProse()=%q, want %q", got, tc.want)
			}
		})
	}
}

func TestCanonicalKnowledgeDelivery(t *testing.T) {
	got, err := CanonicalKnowledgeDelivery("Amounts use cents.", "Contract specifies cents.")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	want := `{"result":"Amounts use cents.","basis":"Contract specifies cents."}`
	if got != want {
		t.Fatalf("got=%s, want=%s", got, want)
	}

	selfGot, err := CanonicalKnowledgeDelivery("Self result.", "")
	if err != nil {
		t.Fatalf("unexpected error for empty basis: %v", err)
	}
	if selfGot != `{"result":"Self result.","basis":""}` {
		t.Fatalf("got=%s", selfGot)
	}

	for name, tc := range map[string]struct{ result, basis string }{
		"empty result":     {"", "basis"},
		"whitespace basis": {"result", "   "},
		"nul in result":    {"res\x00ult", "basis"},
		"nul in basis":     {"result", "ba\x00sis"},
		"oversized result": {strings.Repeat("a", DeliveryTextLimit+1), "basis"},
		"oversized basis":  {"result", strings.Repeat("b", DeliveryTextLimit+1)},
		"invalid utf8":     {"result" + string([]byte{0xff}), ""},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := CanonicalKnowledgeDelivery(tc.result, tc.basis); !errors.Is(err, ErrDeliveryEvidence) {
				t.Fatalf("err=%v, want ErrDeliveryEvidence", err)
			}
		})
	}
}
