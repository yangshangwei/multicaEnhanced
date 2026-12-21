package daemon

import (
	"strings"
	"testing"
)

func TestBuildPromptReferencedKnowledgeShortAndLong(t *testing.T) {
	baseTask := Task{
		ID:            "task-1",
		ChatSessionID: "chat-1",
		ChatMessage:   "Please review this using my notes.",
	}
	plain := BuildPrompt(baseTask, "claude")
	if strings.Contains(plain, "## Referenced Knowledge") {
		t.Fatalf("expected no Referenced Knowledge heading when empty")
	}

	shortBody := "Always use CREATE INDEX CONCURRENTLY."
	longBody := strings.Repeat("Detailed runbook section.\n", 200)
	taskWithRefs := baseTask
	taskWithRefs.ReferencedKnowledge = []ReferencedKnowledgeItem{
		{
			ID:      "11111111-1111-1111-1111-111111111111",
			Title:   "Postgres Index Rules",
			Summary: "Concurrent indexes only.",
			Content: shortBody,
			Tags:    []string{"postgres", "migrations"},
		},
		{
			ID:      "22222222-2222-2222-2222-222222222222",
			Title:   "Release Runbook",
			Summary: "Step-by-step release guide.",
			Content: longBody,
			Tags:    []string{"ops"},
		},
	}

	out := BuildPrompt(taskWithRefs, "claude")
	if !strings.HasPrefix(out, plain) {
		t.Fatalf("Referenced Knowledge must append after stable prompt prefix")
	}
	if !strings.Contains(out, "## Referenced Knowledge") {
		t.Fatalf("missing Referenced Knowledge section")
	}
	if !strings.Contains(out, shortBody) {
		t.Fatalf("short note content should be inlined")
	}
	if strings.Contains(out, longBody) {
		t.Fatalf("long note full body should not be inlined directly")
	}
	if !strings.Contains(out, "Step-by-step release guide.") ||
		!strings.Contains(out, "multica kb get 22222222-2222-2222-2222-222222222222 --output markdown") {
		t.Fatalf("long note should include summary and multica kb get pointer, got:\n%s", out)
	}
}
