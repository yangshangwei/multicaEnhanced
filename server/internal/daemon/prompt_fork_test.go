package daemon

import (
	"fmt"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/daemon/execenv"
)

func TestTaskRunFailureReason_ForkBaselineMissing(t *testing.T) {
	wrapped := fmt.Errorf("prepare execution environment: %w", execenv.ErrForkBaselineMissing)
	if got := taskRunFailureReason(wrapped); got != "fork_baseline_missing" {
		t.Fatalf("taskRunFailureReason = %q, want fork_baseline_missing", got)
	}
}

func TestBuildPrompt_IncludesForkContextAndSteeringInstruction(t *testing.T) {
	task := Task{
		ID:                 "task-fork-2",
		IssueID:            "issue-412",
		ForkedFromTaskID:   "task-run-1",
		ForkBranchLabel:    "Fork #1",
		ForkBaseBranch:     "agent/coder/mul-412",
		ForkBaseCommit:     "a8f3c12a8f3c12a8f3c12a8f3c12a8f3c12a8f3c",
		ForkContextSummary: "- [seq #14] Tool `Read`: located internal/redislock.go",
		SteeringPrompt:     "Use internal/redislock.AcquireWithTTL instead of sync.Map.",
	}

	got := BuildPrompt(task, "claude")

	for _, want := range []string{
		"## Fork Checkpoint Context",
		"Fork #1",
		"task-run-1",
		"agent/coder/mul-412",
		"a8f3c12a8f3c12a8f3c12a8f3c12a8f3c12a8f3c",
		"### Prior Execution Summary (Up to Fork Point)",
		"located internal/redislock.go",
		"## Human Steering Instruction (Authoritative)",
		"> Use internal/redislock.AcquireWithTTL instead of sync.Map.",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("BuildPrompt missing %q\nfull prompt:\n%s", want, got)
		}
	}
}
