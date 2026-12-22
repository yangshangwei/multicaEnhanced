package util

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"
)

// The shared editor test verifies this fixture against an actual Tiptap
// parse/serialize/parse roundtrip. Test the resulting wire text with the real
// server parser, rather than a second JavaScript approximation of its regex.
func TestSelectionReferenceEditorRoundtripDoesNotRouteQuotedMentions(t *testing.T) {
	raw, err := os.ReadFile("testdata/selection-reference.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		SelectedText        string `json:"selectedText"`
		FinalPayload        string `json:"finalPayload"`
		ExplicitInstruction string `json:"explicitInstruction"`
		WithInstruction     string `json:"withInstruction"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if fixture.FinalPayload == "" || fixture.SelectedText == "" {
		t.Fatal("editor fixture must contain selected text and serialized payload")
	}
	if len(ParseMentions(fixture.SelectedText)) == 0 {
		t.Fatal("fixture must exercise a routable literal mention before encoding")
	}
	if mentions := ParseMentions(fixture.FinalPayload); len(mentions) != 0 {
		t.Fatalf("quoted material routed %d mentions after the editor roundtrip", len(mentions))
	}
	want := ParseMentions(fixture.ExplicitInstruction)
	if len(want) != 1 {
		t.Fatal("fixture must preserve one explicit instruction target")
	}
	if got := ParseMentions(fixture.WithInstruction); !reflect.DeepEqual(got, want) {
		t.Fatalf("explicit instruction targets = %+v, want %+v", got, want)
	}
}

func TestFormatSelectionReferencesForAgent(t *testing.T) {
	// Source code reference with encoded ASCII punctuation and triple backticks inside content.
	srcWire := "Please explain this:\n\n" +
		"<!-- multica-reference:v1:%7B%22label%22%3A%22src%2Fmain.ts%3AL10-L12%22%2C%22locatorPath%22%3A%22%2Fws%2Fprojects%2Fp1%2Fcode%3Fpath%3Dsrc%252Fmain.ts%22%2C%22kind%22%3A%22source_code%22%7D -->\n" +
		"> [src&#47;main&#46;ts&#58;L10&#45;L12](/ws/projects/p1/code?path=src%2Fmain.ts)\n" +
		">\n" +
		"> const x &#61; fn&#40;a&#44; b&#41;&#59;\n" +
		"> const fence &#61; &#96;&#96;&#96;ts&#96;&#96;&#96;&#59;\n" +
		"<!-- /multica-reference -->"

	got := FormatSelectionReferencesForAgent(srcWire)
	want := "Please explain this:\n\n" +
		"[Quoted source code: src/main.ts:L10-L12]\n" +
		"````ts\n" +
		"const x = fn(a, b);\n" +
		"const fence = ```ts```;\n" +
		"````"
	if got != want {
		t.Fatalf("FormatSelectionReferencesForAgent(source_code) =\n%s\nwant:\n%s", got, want)
	}

	// Legacy source code reference without explicit kind still inferred from locatorPath.
	legacyWire := "<!-- multica-reference:v1:%7B%22label%22%3A%22pkg%2Fapp.go%3AL1%22%2C%22locatorPath%22%3A%22%2Fws%2Fprojects%2Fp1%2Fcode%3Fpath%3Dpkg%252Fapp.go%22%7D -->\n" +
		"> [pkg&#47;app&#46;go&#58;L1](/ws/projects/p1/code?path=pkg%2Fapp.go)\n" +
		">\n" +
		"> return a &#43; b\n" +
		"<!-- /multica-reference -->"
	gotLegacy := FormatSelectionReferencesForAgent(legacyWire)
	wantLegacy := "[Quoted source code: pkg/app.go:L1]\n```go\nreturn a + b\n```"
	if gotLegacy != wantLegacy {
		t.Fatalf("FormatSelectionReferencesForAgent(legacy source_code) =\n%s\nwant:\n%s", gotLegacy, wantLegacy)
	}

	// Ordinary non-code reference stays a blockquote (no code fence) with decoded punctuation.
	textWire := "<!-- multica-reference:v1:%7B%22label%22%3A%22Comment%20%231%22%7D -->\n" +
		"> Comment &#35;1\n" +
		">\n" +
		"> check &#40;a &#61;&#61; b&#41;\n" +
		"<!-- /multica-reference -->"
	gotText := FormatSelectionReferencesForAgent(textWire)
	wantText := "[Quoted reference: Comment #1]\n> check (a == b)"
	if gotText != wantText {
		t.Fatalf("FormatSelectionReferencesForAgent(text) =\n%s\nwant:\n%s", gotText, wantText)
	}

	// Plain messages without reference markers pass through unchanged.
	plain := "Hello world without references"
	if FormatSelectionReferencesForAgent(plain) != plain {
		t.Fatalf("expected plain text unchanged")
	}
}
