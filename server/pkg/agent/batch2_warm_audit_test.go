package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

func writeFakeExecutable(t *testing.T, dir, name, script string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte(script), 0o755); err != nil {
		t.Fatalf("write fake script: %v", err)
	}
	return path
}

// Item 9: claudeWarmProcess.Close() must not deadlock when proc.lines (cap 256) is full.
func TestClaudeWarmProcess_CloseDoesNotDeadlockWhenLinesChannelFull(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell script fixture is unix-only")
	}
	dir := t.TempDir()
	script := `#!/bin/sh
i=0
while [ $i -lt 600 ]; do
  echo '{"type":"log","log":{"level":"info","message":"flood"}}'
  i=$((i+1))
done
sleep 30
`
	fakeClaude := writeFakeExecutable(t, dir, "fake-claude-flood", script)
	b := &claudeBackend{
		cfg: Config{
			ExecutablePath: fakeClaude,
			Logger:         slog.New(slog.NewTextHandler(io.Discard, nil)),
		},
	}

	proc, err := b.startWarmProcess(fakeClaude, ExecOptions{Cwd: dir})
	if err != nil {
		t.Fatalf("startWarmProcess: %v", err)
	}

	// Wait until proc.lines buffer (256) is completely full.
	deadline := time.Now().Add(2 * time.Second)
	for len(proc.lines) < cap(proc.lines) && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if len(proc.lines) < cap(proc.lines) {
		proc.Close()
		t.Fatalf("expected proc.lines to fill to %d, got %d", cap(proc.lines), len(proc.lines))
	}

	done := make(chan struct{})
	go func() {
		proc.Close()
		close(done)
	}()

	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("claudeWarmProcess.Close() deadlocked while proc.lines was full")
	}
	if !proc.ProcessExited() {
		t.Fatal("expected ProcessExited() == true after Close()")
	}
}

// Item 10: Warm subprocess env strips single-turn MULTICA_* credentials/ids while
// preserving MULTICA_TASK_ENV_FILE and the persistent TMPDIR.
func TestBuildWarmProcessEnv_StripsPerTurnMulticaKeysAndKeepsTempAndEnvFile(t *testing.T) {
	t.Setenv("MULTICA_TOKEN", "ambient-stale-token")
	t.Setenv("MULTICA_TASK_ID", "ambient-stale-task")

	env := buildWarmProcessEnv(map[string]string{
		"MULTICA_TOKEN":                       "turn-1-token",
		"MULTICA_TASK_ID":                     "turn-1-task",
		"MULTICA_ISSUE_ID":                    "turn-1-issue",
		"MULTICA_TASK_SLOT":                   "1",
		"MULTICA_QUICK_CREATE_TASK_ID":        "qc-1",
		"MULTICA_QUICK_CREATE_ATTACHMENT_IDS": "[]",
		"MULTICA_AUTOPILOT_RUN_ID":            "ap-run-1",
		"MULTICA_AUTOPILOT_ID":                "ap-1",
		"MULTICA_TASK_ENV_FILE":               "/tmp/env/task_env.json",
		"TMPDIR":                              "/tmp/env/tmp",
		"CUSTOM_STABLE":                       "kept",
	})

	kvMap := make(map[string]string, len(env))
	for _, entry := range env {
		if k, v, ok := strings.Cut(entry, "="); ok {
			kvMap[k] = v
		}
	}

	for forbidden := range warmStrippedPerTurnEnvKeys {
		if val, exists := kvMap[forbidden]; exists {
			t.Fatalf("expected per-turn key %s to be stripped from warm env, got %q", forbidden, val)
		}
	}
	if kvMap["MULTICA_TASK_ENV_FILE"] != "/tmp/env/task_env.json" {
		t.Fatalf("MULTICA_TASK_ENV_FILE = %q, want /tmp/env/task_env.json", kvMap["MULTICA_TASK_ENV_FILE"])
	}
	if kvMap["TMPDIR"] != "/tmp/env/tmp" {
		t.Fatalf("TMPDIR = %q, want /tmp/env/tmp", kvMap["TMPDIR"])
	}
	if kvMap["CUSTOM_STABLE"] != "kept" {
		t.Fatalf("CUSTOM_STABLE = %q, want kept", kvMap["CUSTOM_STABLE"])
	}
}

// Item 12: codex_warm propagates real resumed=false into ResumeContinuityNotice,
// attaches FailureDiagnostic on failed turns, and accesses threadID race-free.
func TestCodexWarm_ContinuityNoticeOnFallbackAndFailureDiagnostic(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell script fixture is unix-only")
	}
	dir := t.TempDir()
	captureFile := filepath.Join(dir, "turn_start_params.json")

	// Fake codex app-server:
	// - responds to initialize
	// - rejects thread/resume so client falls back to thread/start (resumed=false)
	// - captures turn/start params to captureFile, then emits a failed turn/completed
	script := `#!/bin/sh
CAPTURE="` + captureFile + `"
while IFS= read -r line; do
  id=$(printf '%s\n' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  case "$line" in
    *'"method":"initialize"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"userAgent":"codex-fake/1.0"}}\n' "$id"
      ;;
    *'"method":"thread/resume"'*)
      printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32000,"message":"thread not found"}}\n' "$id"
      ;;
    *'"method":"thread/start"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"thread":{"id":"thr_fresh_1"},"model":"gpt-5.4","modelProvider":"openai"}}\n' "$id"
      ;;
    *'"method":"turn/start"'*)
      printf '%s\n' "$line" > "$CAPTURE"
      printf '{"jsonrpc":"2.0","id":%s,"result":{"turn":{"id":"turn_1"}}}\n' "$id"
      printf '{"jsonrpc":"2.0","method":"turn/started","params":{"threadId":"thr_fresh_1","turn":{"id":"turn_1"}}}\n'
      printf '{"jsonrpc":"2.0","method":"turn/completed","params":{"threadId":"thr_fresh_1","turn":{"id":"turn_1","status":"failed","error":{"message":"synthetic failure","code":"rate_limit_exceeded"}}}}\n'
      ;;
  esac
done
`
	fakeCodex := writeFakeExecutable(t, dir, "fake-codex-warm", script)
	pool := NewWarmPool(2, time.Minute, nil)
	defer pool.Shutdown()

	b := &codexBackend{
		cfg: Config{
			ExecutablePath: fakeCodex,
			Logger:         slog.New(slog.NewTextHandler(io.Discard, nil)),
		},
	}

	notice := "CONTINUITY_LOST_NOTICE_MARKER"
	sess, err := b.executeWarm(context.Background(), "hello world", ExecOptions{
		Cwd:                    dir,
		Timeout:                10 * time.Second,
		WarmPool:               pool,
		WarmSessionScope:       "chat:test-1",
		WarmAgentID:            "agent-1",
		ResumeSessionID:        "thr_old_missing",
		ResumeExpected:         true,
		ResumeContinuityNotice: notice,
	})
	if err != nil {
		t.Fatalf("executeWarm: %v", err)
	}
	for range sess.Messages {
	}
	res := <-sess.Result

	if res.Status != "failed" {
		t.Fatalf("Status = %q, want failed (err=%q)", res.Status, res.Error)
	}
	if res.FailureDiagnostic == nil {
		t.Fatal("expected non-nil FailureDiagnostic on failed warm codex turn")
	}

	captured, err := os.ReadFile(captureFile)
	if err != nil {
		t.Fatalf("read captured turn/start: %v", err)
	}
	if !strings.Contains(string(captured), notice) {
		t.Fatalf("expected ResumeContinuityNotice %q in turn/start input when thread/resume fell back to thread/start; got: %s", notice, string(captured))
	}
}

// Item 13: lockedWriter serializes concurrent prompt and control_response writes.
func TestLockedWriter_ConcurrentClaudeStdinWrites(t *testing.T) {
	var buf bytes.Buffer
	var mu sync.Mutex
	lw := lockedWriter{mu: &mu, w: &buf}

	b := &claudeBackend{
		cfg: Config{
			Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
		},
	}
	ctrlMsg := claudeSDKMessage{
		Type:      "control_request",
		RequestID: "req-1",
		Request:   json.RawMessage(`{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"echo hi"}}`),
	}

	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(2)
		go func() {
			defer wg.Done()
			if err := writeClaudeInput(lw, "prompt payload"); err != nil {
				t.Errorf("writeClaudeInput: %v", err)
			}
		}()
		go func() {
			defer wg.Done()
			b.handleControlRequest(ctrlMsg, lw)
		}()
	}
	wg.Wait()

	// Every line written must be valid, uncorrupted JSON.
	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if len(lines) != 40 {
		t.Fatalf("expected 40 complete JSON lines, got %d", len(lines))
	}
	for i, line := range lines {
		var parsed map[string]any
		if err := json.Unmarshal([]byte(line), &parsed); err != nil {
			t.Fatalf("line %d corrupted JSON: %v (%q)", i, err, line)
		}
	}
}
