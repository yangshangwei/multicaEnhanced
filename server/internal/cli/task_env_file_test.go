package cli

import (
	"os"
	"path/filepath"
	"testing"
)

func TestTaskEnvFileRoundTripAndFailClosed(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "task_env.json")

	t.Setenv(TaskEnvFileEnv, path)
	t.Setenv("MULTICA_TOKEN", "mat_stale_turn1")
	t.Setenv("MULTICA_TASK_ID", "task-1")
	t.Setenv("MULTICA_ISSUE_ID", "issue-1")

	if err := WriteTaskEnvFile(path, map[string]string{
		"MULTICA_TOKEN":   "mat_fresh_turn2",
		"MULTICA_TASK_ID": "task-2",
		"UNMANAGED_KEY":   "should-not-apply",
	}); err != nil {
		t.Fatalf("WriteTaskEnvFile: %v", err)
	}

	ApplyTaskEnvFileFromEnv()

	if got := os.Getenv("MULTICA_TOKEN"); got != "mat_fresh_turn2" {
		t.Fatalf("MULTICA_TOKEN = %q, want mat_fresh_turn2", got)
	}
	if got := os.Getenv("MULTICA_TASK_ID"); got != "task-2" {
		t.Fatalf("MULTICA_TASK_ID = %q, want task-2", got)
	}
	if got := os.Getenv("MULTICA_ISSUE_ID"); got != "" {
		t.Fatalf("MULTICA_ISSUE_ID = %q, want unset when empty in task env file", got)
	}
	if got := os.Getenv("UNMANAGED_KEY"); got != "" {
		t.Fatalf("UNMANAGED_KEY = %q, want ignored", got)
	}

	// Clearing the file must strip credentials fail-closed.
	ClearTaskEnvFile(path)
	ApplyTaskEnvFileFromEnv()
	if got := os.Getenv("MULTICA_TOKEN"); got != "" {
		t.Fatalf("MULTICA_TOKEN after ClearTaskEnvFile = %q, want empty", got)
	}
	if got := os.Getenv("MULTICA_TASK_ID"); got != "" {
		t.Fatalf("MULTICA_TASK_ID after ClearTaskEnvFile = %q, want empty", got)
	}

	// Missing file while MULTICA_TASK_ENV_FILE is set must also strip MULTICA_TOKEN.
	t.Setenv("MULTICA_TOKEN", "mat_should_be_cleared")
	if err := os.Remove(path); err != nil {
		t.Fatalf("remove task env file: %v", err)
	}
	ApplyTaskEnvFileFromEnv()
	if got := os.Getenv("MULTICA_TOKEN"); got != "" {
		t.Fatalf("MULTICA_TOKEN with missing env file = %q, want empty", got)
	}
}
