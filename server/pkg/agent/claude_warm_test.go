package agent

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func writeFakeWarmClaudeScript(t *testing.T) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("shell script fake claude runs on Unix")
	}
	script := `#!/bin/sh
pid=$$
turn=0
echo '{"type":"system","session_id":"sess-warm-1"}'
while IFS= read -r line; do
  turn=$((turn + 1))
  case "$line" in
    *"HANG_FOREVER"*)
      sleep 30
      exit 0
      ;;
  esac
  printf '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"pid=%s turn=%s"}}}\n' "$pid" "$turn"
  printf '{"type":"assistant","message":{"content":[{"type":"text","text":"pid=%s turn=%s"}]}}\n' "$pid" "$turn"
  printf '{"type":"result","subtype":"success","session_id":"sess-warm-1","result":"pid=%s turn=%s"}\n' "$pid" "$turn"
done
`
	path := filepath.Join(t.TempDir(), "fake-claude")
	if err := os.WriteFile(path, []byte(script), 0o755); err != nil {
		t.Fatalf("write fake claude: %v", err)
	}
	return path
}

func TestClaudeWarmPoolReusesProcessAcrossTurnsAndKillsOnCancel(t *testing.T) {
	t.Parallel()

	fakeBin := writeFakeWarmClaudeScript(t)
	pool := NewWarmPool(2, 2*time.Minute, slog.Default())
	defer pool.Shutdown()

	workDir := t.TempDir()
	backend := &claudeBackend{
		cfg: Config{
			ExecutablePath: fakeBin,
			RuntimeID:      "rt-1",
			Logger:         slog.Default(),
			Env: map[string]string{
				"MULTICA_TOKEN":   "mat_turn1",
				"MULTICA_TASK_ID": "task-1",
				"STABLE_FLAG":     "1",
			},
		},
	}

	// Turn 1: cold start, parks process in warm pool.
	s1, err := backend.Execute(context.Background(), "hello 1", ExecOptions{
		Cwd:              workDir,
		Model:            "sonnet",
		WarmPool:         pool,
		WarmSessionScope: "chat:c1",
		WarmAgentID:      "agent-1",
	})
	if err != nil {
		t.Fatalf("turn 1 Execute: %v", err)
	}
	for range s1.Messages {
	}
	r1 := <-s1.Result
	if r1.Status != "completed" || r1.SessionID != "sess-warm-1" {
		t.Fatalf("turn 1 unexpected result: %+v", r1)
	}
	if !strings.Contains(r1.Output, "turn=1") {
		t.Fatalf("turn 1 output = %q, want turn=1", r1.Output)
	}
	if r1.WarmReused {
		t.Fatalf("turn 1 cold start should report WarmReused=false")
	}
	if r1.ProcessExited {
		t.Fatalf("turn 1 parked warm process should report ProcessExited=false")
	}
	if pool.Len() != 1 {
		t.Fatalf("pool.Len() after turn 1 = %d, want 1", pool.Len())
	}

	// Turn 2: different per-turn token/task_id, same stable config -> must reuse same PID!
	backendTurn2 := &claudeBackend{
		cfg: Config{
			ExecutablePath: fakeBin,
			RuntimeID:      "rt-1",
			Logger:         slog.Default(),
			Env: map[string]string{
				"MULTICA_TOKEN":   "mat_turn2",
				"MULTICA_TASK_ID": "task-2",
				"STABLE_FLAG":     "1",
			},
		},
	}
	s2, err := backendTurn2.Execute(context.Background(), "hello 2", ExecOptions{
		Cwd:              workDir,
		Model:            "sonnet",
		ResumeSessionID:  "sess-warm-1",
		WarmPool:         pool,
		WarmSessionScope: "chat:c1",
		WarmAgentID:      "agent-1",
	})
	if err != nil {
		t.Fatalf("turn 2 Execute: %v", err)
	}
	for range s2.Messages {
	}
	r2 := <-s2.Result
	if r2.Status != "completed" {
		t.Fatalf("turn 2 unexpected result: %+v", r2)
	}
	pid1 := strings.Fields(r1.Output)[0]
	pid2 := strings.Fields(r2.Output)[0]
	if pid1 != pid2 {
		t.Fatalf("expected warm pool reuse with same PID: turn1=%q turn2=%q", r1.Output, r2.Output)
	}
	if !strings.Contains(r2.Output, "turn=2") {
		t.Fatalf("expected turn=2 from reused warm process, got %q", r2.Output)
	}
	if !r2.WarmReused {
		t.Fatalf("turn 2 warm pool hit should report WarmReused=true")
	}

	// Turn 3: cancel mid-turn must terminate the process and NOT return it to the pool.
	ctx3, cancel3 := context.WithCancel(context.Background())
	s3, err := backendTurn2.Execute(ctx3, "HANG_FOREVER", ExecOptions{
		Cwd:              workDir,
		Model:            "sonnet",
		ResumeSessionID:  "sess-warm-1",
		WarmPool:         pool,
		WarmSessionScope: "chat:c1",
		WarmAgentID:      "agent-1",
	})
	if err != nil {
		t.Fatalf("turn 3 Execute: %v", err)
	}
	time.Sleep(50 * time.Millisecond)
	cancel3()
	for range s3.Messages {
	}
	r3 := <-s3.Result
	if r3.Status != "aborted" {
		t.Fatalf("turn 3 expected aborted status, got %+v", r3)
	}
	if !r3.ProcessExited {
		t.Fatalf("turn 3 cancelled warm process must report ProcessExited=true for confirmed cancellation receipts")
	}
	if pool.Len() != 0 {
		t.Fatalf("cancelled warm process must not return to pool; pool.Len() = %d", pool.Len())
	}
}
