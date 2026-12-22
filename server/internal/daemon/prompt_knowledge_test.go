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

func TestBuildPromptReferencedKnowledgeForIssueAndQuickCreateTasks(t *testing.T) {
	refs := []ReferencedKnowledgeItem{
		{
			ID:      "33333333-3333-3333-3333-333333333333",
			Title:   "Manual Deploy Checklist",
			Summary: "Short rollout checklist",
			Content: "Verify token SECRET-MANUAL-KB-991 before rollout.",
			Tags:    []string{"ops"},
		},
		{
			ID:      "44444444-4444-4444-4444-444444444444",
			Title:   "Long Architecture Guide",
			Summary: "Summary of migration constraints",
			Content: strings.Repeat("Detailed architecture constraint paragraph.\n", 80),
			Tags:    []string{"arch"},
		},
	}

	issueOut := BuildPrompt(Task{
		ID:                  "task-issue-1",
		IssueID:             "issue-1",
		ReferencedKnowledge: refs,
	}, "claude")
	if !strings.Contains(issueOut, "## Referenced Knowledge") ||
		!strings.Contains(issueOut, "SECRET-MANUAL-KB-991") ||
		!strings.Contains(issueOut, "multica kb get 44444444-4444-4444-4444-444444444444 --output markdown") {
		t.Fatalf("issue prompt missing referenced knowledge block:\n%s", issueOut)
	}

	quickOut := BuildPrompt(Task{
		ID:                  "task-quick-1",
		QuickCreatePrompt:   "Draft a rollout task using [Manual Deploy Checklist](mention://knowledge/33333333-3333-3333-3333-333333333333)",
		ReferencedKnowledge: refs[:1],
	}, "claude")
	if !strings.Contains(quickOut, "## Referenced Knowledge") ||
		!strings.Contains(quickOut, "SECRET-MANUAL-KB-991") {
		t.Fatalf("quick-create prompt missing referenced knowledge block:\n%s", quickOut)
	}
}
