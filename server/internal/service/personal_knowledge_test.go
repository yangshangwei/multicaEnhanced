package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/llm"
)

func newKnowledgeTestUUID(t *testing.T) pgtype.UUID {
	t.Helper()
	return pgtype.UUID{Bytes: uuid.New(), Valid: true}
}

func TestPersonalKnowledgeNormalizeTags(t *testing.T) {
	got := NormalizeKnowledgeTags([]string{"  #Go ", "go", "Postgres", "", "  ", "#SQL-Tips", "sql-tips"})
	want := []string{"go", "postgres", "sql-tips"}
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("index %d: got %q, want %q", i, got[i], want[i])
		}
	}

	// Verify cap at MaxKnowledgeTags.
	many := make([]string, 0, MaxKnowledgeTags+10)
	for i := 0; i < MaxKnowledgeTags+10; i++ {
		many = append(many, "tag-"+uuid.NewString()[:8])
	}
	if capped := NormalizeKnowledgeTags(many); len(capped) != MaxKnowledgeTags {
		t.Fatalf("expected %d tags, got %d", MaxKnowledgeTags, len(capped))
	}
}

func TestPersonalKnowledgeValidateFolderTree(t *testing.T) {
	f1 := newKnowledgeTestUUID(t)
	f2 := newKnowledgeTestUUID(t)
	f3 := newKnowledgeTestUUID(t)
	f4 := newKnowledgeTestUUID(t)
	f5 := newKnowledgeTestUUID(t)
	missing := newKnowledgeTestUUID(t)

	folders := []db.KnowledgeFolder{
		{ID: f1, ParentID: pgtype.UUID{}},
		{ID: f2, ParentID: f1},
		{ID: f3, ParentID: f2},
		{ID: f4, ParentID: f3},
		{ID: f5, ParentID: f4},
	}

	// Self-parenting must fail with cycle error.
	if err := ValidateKnowledgeFolderTree(folders, f1, f1); !errors.Is(err, ErrKnowledgeFolderCycle) {
		t.Fatalf("self parent: got %v, want ErrKnowledgeFolderCycle", err)
	}
	// Moving an ancestor under its descendant must fail with cycle error.
	if err := ValidateKnowledgeFolderTree(folders, f1, f3); !errors.Is(err, ErrKnowledgeFolderCycle) {
		t.Fatalf("ancestor under descendant: got %v, want ErrKnowledgeFolderCycle", err)
	}
	// Missing parent must fail with not-found.
	if err := ValidateKnowledgeFolderTree(folders, pgtype.UUID{}, missing); !errors.Is(err, ErrKnowledgeNotFound) {
		t.Fatalf("missing parent: got %v, want ErrKnowledgeNotFound", err)
	}
	// Creating a 6th level child under f5 must fail depth check.
	if err := ValidateKnowledgeFolderTree(folders, pgtype.UUID{}, f5); !errors.Is(err, ErrKnowledgeFolderTooDeep) {
		t.Fatalf("6th level: got %v, want ErrKnowledgeFolderTooDeep", err)
	}
	// Creating a 5th level child under f4 is allowed.
	if err := ValidateKnowledgeFolderTree(folders, pgtype.UUID{}, f4); err != nil {
		t.Fatalf("5th level should succeed, got %v", err)
	}
	// Moving a subtree of height 2 (f4 -> f5) under f3 yields total depth 3 + 2 = 5 (allowed).
	if err := ValidateKnowledgeFolderTree(folders, f4, f3); err != nil {
		t.Fatalf("depth 5 move should succeed, got %v", err)
	}
}

func TestPersonalKnowledgeMergeMarkdown(t *testing.T) {
	existing := "# Go Error Handling\n\nAlways wrap errors."
	addition := "## Context\nUse `%w` when callers inspect errors."
	merged := MergeKnowledgeMarkdown(existing, addition)
	if !strings.Contains(merged, existing) || !strings.Contains(merged, addition) || !strings.Contains(merged, "---") {
		t.Fatalf("unexpected merged output: %q", merged)
	}
	// Re-merging identical addition is idempotent.
	if again := MergeKnowledgeMarkdown(merged, addition); again != merged {
		t.Fatalf("expected idempotent merge, got diff")
	}
}

func TestPersonalKnowledgeParseDistillationOutputAndTargetGuard(t *testing.T) {
	existingID := newKnowledgeTestUUID(t)
	wsID := newKnowledgeTestUUID(t)
	refID := newKnowledgeTestUUID(t)
	catalog := []db.ListActiveKnowledgeCatalogByOwnerRow{
		{ID: existingID, Title: "Postgres Migration Rules", Summary: "No FKs, concurrent indexes"},
	}
	material := KnowledgeSourceMaterial{
		SourceType:        KnowledgeSourceIssue,
		SourceWorkspaceID: wsID,
		SourceRefID:       refID,
		SourceTitle:       "Fix concurrent index migration",
		Body:              "Remember to put every concurrent index in its own file.",
	}

	// Valid merge pointing at an owned catalog document.
	rawValid := "```json\n" + `{
		"worthy": true,
		"reason": "Adds a reusable rule for PostgreSQL migrations",
		"action": "merge",
		"target_document_id": "` + uuid.UUID(existingID.Bytes).String() + `",
		"title": "PostgreSQL Migration Rules",
		"summary": "Keep concurrent indexes isolated.",
		"content": "## Concurrent Indexes\nUse one statement per file.",
		"tags": ["Postgres", "Migrations", "postgres"]
	}` + "\n```"

	res, err := ParseDistillationOutput(rawValid, catalog, material)
	if err != nil {
		t.Fatalf("ParseDistillationOutput: %v", err)
	}
	if !res.Worthy || res.SuggestedAction != KnowledgeActionMerge || res.SuggestedTargetID != uuid.UUID(existingID.Bytes).String() {
		t.Fatalf("unexpected merge result: %+v", res)
	}
	if res.SuggestedTargetDoc != "Postgres Migration Rules" {
		t.Fatalf("unexpected target title: %q", res.SuggestedTargetDoc)
	}
	if len(res.Tags) != 2 || res.Tags[0] != "postgres" || res.Tags[1] != "migrations" {
		t.Fatalf("unexpected normalized tags: %v", res.Tags)
	}

	// Hallucinated or cross-user target_document_id must safely downgrade to create.
	rawRogue := `{
		"worthy": true,
		"reason": "Worth keeping",
		"action": "merge",
		"target_document_id": "` + uuid.NewString() + `",
		"title": "New Note",
		"summary": "Summary",
		"content": "Body",
		"tags": ["ops"]
	}`
	resRogue, err := ParseDistillationOutput(rawRogue, catalog, material)
	if err != nil {
		t.Fatalf("ParseDistillationOutput rogue: %v", err)
	}
	if resRogue.SuggestedAction != KnowledgeActionCreate || resRogue.SuggestedTargetID != "" {
		t.Fatalf("rogue target should downgrade to create, got %+v", resRogue)
	}
}

func TestPersonalKnowledgeDistillWithLLMAndFallback(t *testing.T) {
	wsID := newKnowledgeTestUUID(t)
	refID := newKnowledgeTestUUID(t)
	material := KnowledgeSourceMaterial{
		SourceType:        KnowledgeSourceChat,
		SourceWorkspaceID: wsID,
		SourceRefID:       refID,
		SourceTitle:       "Debugging macOS Keychain",
		Body:              "We resolved the keychain prompt by unlocking login.keychain before signing.",
	}

	// Unconfigured client yields editable fallback without dialing network.
	disabled := llm.New(llm.Config{})
	fallbackRes, err := DistillWithLLM(context.Background(), disabled, material, nil, true)
	if err != nil {
		t.Fatalf("disabled fallback returned err: %v", err)
	}
	if !fallbackRes.LLMFallback || fallbackRes.FallbackReason != "llm_unconfigured" || fallbackRes.Title != "Debugging macOS Keychain" {
		t.Fatalf("unexpected fallback result: %+v", fallbackRes)
	}

	// Configured client against mock OpenAI server returns structured distillation.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":      "chatcmpl-test",
			"object":  "chat.completion",
			"created": 1700000000,
			"model":   "test-model",
			"choices": []map[string]any{
				{
					"index": 0,
					"message": map[string]any{
						"role":    "assistant",
						"content": `{"worthy":true,"reason":"Reusable macOS signing fix","action":"create","target_document_id":"","title":"Unlock macOS Keychain Before Code Signing","summary":"Unlock login.keychain in CI/headless shells before codesign.","content":"# Unlock Keychain\n\nRun security unlock-keychain before signing.","tags":["macos","signing"]}`,
					},
					"finish_reason": "stop",
				},
			},
		})
	}))
	defer srv.Close()

	zeroRetries, err := llm.Retries(0)
	if err != nil {
		t.Fatalf("llm.Retries(0): %v", err)
	}
	client := llm.New(llm.Config{
		APIKey:       "test-key",
		BaseURL:      srv.URL,
		DefaultModel: "test-model",
		MaxRetries:   zeroRetries,
	})
	res, err := DistillWithLLM(context.Background(), client, material, nil, true)
	if err != nil {
		t.Fatalf("DistillWithLLM: %v", err)
	}
	if res.LLMFallback || !res.Worthy || res.Title != "Unlock macOS Keychain Before Code Signing" {
		t.Fatalf("unexpected llm result: %+v", res)
	}
}

func TestPersonalKnowledgeAutoDistillChatThresholdAndFingerprint(t *testing.T) {
	if ShouldEnqueueChatAutoDistill(3, false, 0) {
		t.Fatal("3 messages should not enqueue")
	}
	if !ShouldEnqueueChatAutoDistill(4, false, 0) {
		t.Fatal("4 messages with no prior job should enqueue")
	}
	if ShouldEnqueueChatAutoDistill(7, true, 4) {
		t.Fatal("delta of 3 messages should not enqueue")
	}
	if !ShouldEnqueueChatAutoDistill(8, true, 4) {
		t.Fatal("delta of 4 messages should enqueue")
	}

	fp1 := ComputeSourceFingerprint("chat", "id-1", "hello world\n")
	fp2 := ComputeSourceFingerprint("chat", "id-1", "  hello world ")
	fp3 := ComputeSourceFingerprint("chat", "id-1", "hello world v2")
	if fp1 != fp2 {
		t.Fatalf("expected trimmed body to hash identically: %s vs %s", fp1, fp2)
	}
	if fp1 == fp3 {
		t.Fatal("different bodies must not share fingerprint")
	}
}

func TestPersonalKnowledgeComputeFolderDocCounts(t *testing.T) {
	root := newKnowledgeTestUUID(t)
	childA := newKnowledgeTestUUID(t)
	grandChild := newKnowledgeTestUUID(t)
	childB := newKnowledgeTestUUID(t)
	emptyRoot := newKnowledgeTestUUID(t)
	cycleA := newKnowledgeTestUUID(t)
	cycleB := newKnowledgeTestUUID(t)

	folders := []db.KnowledgeFolder{
		{ID: root, ParentID: pgtype.UUID{}},
		{ID: childA, ParentID: root},
		{ID: grandChild, ParentID: childA},
		{ID: childB, ParentID: root},
		{ID: emptyRoot, ParentID: pgtype.UUID{}},
		{ID: cycleA, ParentID: cycleB},
		{ID: cycleB, ParentID: cycleA},
	}
	direct := []db.CountActiveKnowledgeDocumentsByFolderRow{
		{FolderID: root, DocCount: 2},
		{FolderID: childA, DocCount: 3},
		{FolderID: grandChild, DocCount: 4},
		{FolderID: childB, DocCount: 1},
		{FolderID: cycleA, DocCount: 5},
		{FolderID: cycleB, DocCount: 6},
	}

	got := ComputeKnowledgeFolderDocCounts(folders, direct)
	if got[root.Bytes] != 10 {
		t.Fatalf("root count = %d, want 10", got[root.Bytes])
	}
	if got[childA.Bytes] != 7 {
		t.Fatalf("childA count = %d, want 7", got[childA.Bytes])
	}
	if got[grandChild.Bytes] != 4 {
		t.Fatalf("grandChild count = %d, want 4", got[grandChild.Bytes])
	}
	if got[childB.Bytes] != 1 {
		t.Fatalf("childB count = %d, want 1", got[childB.Bytes])
	}
	if got[emptyRoot.Bytes] != 0 {
		t.Fatalf("emptyRoot count = %d, want 0", got[emptyRoot.Bytes])
	}
	// Corrupt cycles must terminate without double-counting.
	if got[cycleA.Bytes] != 11 || got[cycleB.Bytes] != 11 {
		t.Fatalf("cycle counts = (%d, %d), want (11, 11)", got[cycleA.Bytes], got[cycleB.Bytes])
	}
}

func TestPersonalKnowledgeValidateFolderDescription(t *testing.T) {
	got, err := validateFolderDescription("  Architecture notes  ")
	if err != nil || got != "Architecture notes" {
		t.Fatalf("got (%q, %v), want (%q, nil)", got, err, "Architecture notes")
	}

	maxValid := strings.Repeat("知", MaxKnowledgeFolderDescriptionLen)
	got, err = validateFolderDescription(maxValid)
	if err != nil || got != maxValid {
		t.Fatalf("expected %d runes to pass, got err=%v", MaxKnowledgeFolderDescriptionLen, err)
	}

	tooLong := strings.Repeat("知", MaxKnowledgeFolderDescriptionLen+1)
	if _, err := validateFolderDescription(tooLong); !errors.Is(err, ErrKnowledgeValidation) {
		t.Fatalf("expected ErrKnowledgeValidation for %d runes, got %v", MaxKnowledgeFolderDescriptionLen+1, err)
	}
}

func TestPersonalKnowledgeEscapeLikePattern(t *testing.T) {
	got := EscapeKnowledgeLikePattern(`100%_path\test`)
	want := `100\%\_path\\test`
	if got != want {
		t.Fatalf("EscapeKnowledgeLikePattern = %q, want %q", got, want)
	}
}

func TestPersonalKnowledgeKindNormalizationAndTokenExtraction(t *testing.T) {
	if k, err := NormalizeKnowledgeKind(""); err != nil || k != KnowledgeKindNote {
		t.Fatalf("empty kind = (%q, %v), want (%q, nil)", k, err, KnowledgeKindNote)
	}
	if k, err := NormalizeKnowledgeKind(" CARD "); err != nil || k != KnowledgeKindCard {
		t.Fatalf("CARD kind = (%q, %v), want (%q, nil)", k, err, KnowledgeKindCard)
	}
	if k, err := NormalizeKnowledgeKind("memory"); err != nil || k != KnowledgeKindMemory {
		t.Fatalf("memory kind = (%q, %v), want (%q, nil)", k, err, KnowledgeKindMemory)
	}
	if _, err := NormalizeKnowledgeKind("wiki"); !errors.Is(err, ErrKnowledgeValidation) {
		t.Fatalf("invalid kind error = %v, want ErrKnowledgeValidation", err)
	}

	tokens := ExtractKnowledgeMatchTokens([]string{
		"Please investigate pg_trgm migration indexing for 知识库检索 and ignore [@Old](mention://knowledge/11111111-1111-4111-8111-111111111111)",
	})
	hasPgTrgm := false
	hasCJK := false
	for _, tok := range tokens {
		if tok == "pg_trgm" {
			hasPgTrgm = true
		}
		if tok == "知识库检索" || tok == "知识" {
			hasCJK = true
		}
		if tok == "please" || tok == "11111111-1111-4111-8111-111111111111" {
			t.Fatalf("unexpected stopword or mention UUID in tokens: %v", tokens)
		}
	}
	if !hasPgTrgm || !hasCJK {
		t.Fatalf("expected pg_trgm and CJK tokens, got %v", tokens)
	}
}
