package cli

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// TaskEnvFileEnv points to a daemon-managed JSON file holding per-turn task
// credentials and identifiers for warm-pooled agent processes.
const TaskEnvFileEnv = "MULTICA_TASK_ENV_FILE"

var managedTaskEnvKeys = []string{
	"MULTICA_TOKEN",
	"MULTICA_TASK_ID",
	"MULTICA_ISSUE_ID",
	"MULTICA_TASK_SLOT",
	"MULTICA_QUICK_CREATE_TASK_ID",
	"MULTICA_QUICK_CREATE_ATTACHMENT_IDS",
	"MULTICA_AUTOPILOT_RUN_ID",
	"MULTICA_AUTOPILOT_ID",
	"TMPDIR",
	"TMP",
	"TEMP",
}

// WriteTaskEnvFile atomically writes the managed per-turn environment values
// to path with 0600 permissions so warm-pooled agent subprocesses always see
// the active turn's credentials and task identifiers when invoking `multica`.
func WriteTaskEnvFile(path string, values map[string]string) error {
	if strings.TrimSpace(path) == "" {
		return nil
	}
	filtered := make(map[string]string, len(managedTaskEnvKeys))
	for _, key := range managedTaskEnvKeys {
		filtered[key] = values[key]
	}
	data, err := json.Marshal(filtered)
	if err != nil {
		return fmt.Errorf("marshal task env file: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("create task env dir: %w", err)
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return fmt.Errorf("write task env temp file: %w", err)
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("chmod task env temp file: %w", err)
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("rename task env file: %w", err)
	}
	return nil
}

// ClearTaskEnvFile overwrites the task env file with empty credentials so an
// idle warm-pooled process cannot use an expired or prior turn's token.
func ClearTaskEnvFile(path string) {
	if strings.TrimSpace(path) == "" {
		return
	}
	_ = WriteTaskEnvFile(path, map[string]string{})
}

// ApplyTaskEnvFileFromEnv loads MULTICA_TASK_ENV_FILE (when set) and overlays
// the managed per-turn variables onto the current CLI process environment.
// If the file is missing or malformed while MULTICA_TASK_ENV_FILE is set,
// MULTICA_TOKEN is unset fail-closed so stale ambient credentials cannot leak.
func ApplyTaskEnvFileFromEnv() {
	path := strings.TrimSpace(os.Getenv(TaskEnvFileEnv))
	if path == "" {
		return
	}
	data, err := os.ReadFile(path)
	if err != nil {
		_ = os.Unsetenv("MULTICA_TOKEN")
		return
	}
	var values map[string]string
	if err := json.Unmarshal(data, &values); err != nil {
		_ = os.Unsetenv("MULTICA_TOKEN")
		return
	}
	for _, key := range managedTaskEnvKeys {
		val, present := values[key]
		if !present || val == "" {
			_ = os.Unsetenv(key)
			continue
		}
		_ = os.Setenv(key, val)
	}
}
