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

func writeFakeWarmCodexScript(t *testing.T) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("shell script fake codex runs on Unix")
	}
	script := `#!/bin/sh
pid=$$
init_count=0
turn=0
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":[[:space:]]*\([0-9][0-9]*\).*/\1/p')
  case "$line" in
    *'"method":"initialize"'*)
      init_count=$((init_count + 1))
      printf '{"id":%s,"result":{"serverInfo":{"name":"fake-codex"}}}\n' "$id"
      ;;
    *'"method":"thread/start"'*)
      printf '{"id":%s,"result":{"thread":{"id":"thr-warm-1"}}}\n' "$id"
      ;;
    *'"method":"turn/start"'*)
      turn=$((turn + 1))
      printf '{"id":%s,"result":{"turn":{"id":"turn-%s"}}}\n' "$id" "$turn"
      printf '{"method":"turn/started","params":{"threadId":"thr-warm-1","turn":{"id":"turn-%s"}}}\n' "$turn"
      case "$line" in
        *"HANG_FOREVER"*)
          sleep 30
          exit 0
          ;;
      esac
      printf '{"method":"item/completed","params":{"threadId":"thr-warm-1","item":{"type":"agentMessage","phase":"final_answer","text":"pid=%s init=%s turn=%s"}}}\n' "$pid" "$init_count" "$turn"
      printf '{"method":"turn/completed","params":{"threadId":"thr-warm-1","turn":{"id":"turn-%s","status":"completed"}}}\n' "$turn"
      ;;
  esac
done
`
	path := filepath.Join(t.TempDir(), "fake-codex")
	if err := os.WriteFile(path, []byte(script), 0o755); err != nil {
		t.Fatalf("write fake codex: %v", err)
	}
	return path
}

func TestCodexWarmPoolReusesAppServerAcrossTurnsAndKillsOnCancel(t *testing.T) {
	t.Parallel()

	fakeBin := writeFakeWarmCodexScript(t)
	pool := NewWarmPool(2, 2*time.Minute, slog.Default())
	defer pool.Shutdown()

	workDir := t.TempDir()
	backend1 := &codexBackend{
		cfg: Config{
			ExecutablePath: fakeBin,
			RuntimeID:      "rt-codex-1",
			Logger:         slog.Default(),
			Env: map[string]string{
				"MULTICA_TOKEN":   "mat_turn1",
				"MULTICA_TASK_ID": "task-1",
			},
		},
	}

	// Turn 1: initializes app-server, starts thread, completes turn, returns process to pool.
	s1, err := backend1.Execute(context.Background(), "hello 1", ExecOptions{
		Cwd:              workDir,
		Model:            "gpt-5.4",
		WarmPool:         pool,
		WarmSessionScope: "chat:codex-1",
		WarmAgentID:      "agent-codex-1",
	})
	if err != nil {
		t.Fatalf("turn 1 Execute: %v", err)
	}
	for range s1.Messages {
	}
	r1 := <-s1.Result
	if r1.Status != "completed" || r1.SessionID != "thr-warm-1" {
		t.Fatalf("turn 1 unexpected result: %+v", r1)
	}
	if !strings.Contains(r1.Output, "init=1") || !strings.Contains(r1.Output, "turn=1") {
		t.Fatalf("turn 1 output = %q, want init=1 turn=1", r1.Output)
	}
	if pool.Len() != 1 {
		t.Fatalf("pool.Len() after turn 1 = %d, want 1", pool.Len())
	}
	if r1.WarmReused {
		t.Fatalf("turn 1 cold start should report WarmReused=false")
	}
	if r1.ProcessExited {
		t.Fatalf("turn 1 parked warm process should report ProcessExited=false")
	}

	// Turn 2: different per-turn token/task_id, same stable config -> skips initialize & thread/resume!
	backend2 := &codexBackend{
		cfg: Config{
			ExecutablePath: fakeBin,
			RuntimeID:      "rt-codex-1",
			Logger:         slog.Default(),
			Env: map[string]string{
				"MULTICA_TOKEN":   "mat_turn2",
				"MULTICA_TASK_ID": "task-2",
			},
		},
	}
	s2, err := backend2.Execute(context.Background(), "hello 2", ExecOptions{
		Cwd:              workDir,
		Model:            "gpt-5.4",
		ResumeSessionID:  "thr-warm-1",
		WarmPool:         pool,
		WarmSessionScope: "chat:codex-1",
		WarmAgentID:      "agent-codex-1",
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
		t.Fatalf("expected Codex warm pool reuse with same PID: turn1=%q turn2=%q", r1.Output, r2.Output)
	}
	if !strings.Contains(r2.Output, "init=1") || !strings.Contains(r2.Output, "turn=2") {
		t.Fatalf("expected reused app-server with init=1 turn=2, got %q", r2.Output)
	}
	if !r2.WarmReused {
		t.Fatalf("turn 2 warm pool hit should report WarmReused=true")
	}

	// Turn 3: cancel mid-turn must terminate app-server and NOT return it to the pool.
	ctx3, cancel3 := context.WithCancel(context.Background())
	s3, err := backend2.Execute(ctx3, "HANG_FOREVER", ExecOptions{
		Cwd:              workDir,
		Model:            "gpt-5.4",
		ResumeSessionID:  "thr-warm-1",
		WarmPool:         pool,
		WarmSessionScope: "chat:codex-1",
		WarmAgentID:      "agent-codex-1",
	})
	if err != nil {
		t.Fatalf("turn 3 Execute: %v", err)
	}
	time.Sleep(80 * time.Millisecond)
	cancel3()
	for range s3.Messages {
	}
	r3 := <-s3.Result
	if r3.Status != "aborted" {
		t.Fatalf("turn 3 expected aborted status, got %+v", r3)
	}
	if !r3.ProcessExited {
		t.Fatalf("turn 3 cancelled Codex warm process must report ProcessExited=true for confirmed cancellation receipts")
	}
	if pool.Len() != 0 {
		t.Fatalf("cancelled Codex warm process must not return to pool; pool.Len() = %d", pool.Len())
	}
}
