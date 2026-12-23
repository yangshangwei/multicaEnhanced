package daemon

import (
	"context"
	"log/slog"
	"sync"
	"time"
)

type taskTimingContextKey struct{}

// taskTiming collects coarse, low-overhead per-stage wall-clock timings and
// hot-path reuse hits across a single runTask execution so operators can
// diagnose latency bottlenecks from one structured log line.
type taskTiming struct {
	mu           sync.Mutex
	startedAt    time.Time
	provider     string
	model        string
	resume       bool
	claimMs      int64
	execenvMs    int64
	envReused    bool
	fastReuseHit bool
	startTaskMs  int64
	spawnMs      int64
	ttftMs       int64
	runMs        int64
	warmHit      bool
	tools        int32
	attempts     int
}

func newTaskTiming(task Task, provider string) *taskTiming {
	return &taskTiming{
		startedAt: time.Now(),
		provider:  provider,
		resume:    task.PriorSessionID != "",
		claimMs:   task.ClaimDurationMs,
		ttftMs:    -1,
	}
}

func withTaskTiming(ctx context.Context, t *taskTiming) context.Context {
	if t == nil {
		return ctx
	}
	return context.WithValue(ctx, taskTimingContextKey{}, t)
}

func taskTimingFrom(ctx context.Context) *taskTiming {
	if ctx == nil {
		return nil
	}
	t, _ := ctx.Value(taskTimingContextKey{}).(*taskTiming)
	return t
}

func (t *taskTiming) recordModel(model string) {
	if t == nil {
		return
	}
	t.mu.Lock()
	t.model = model
	t.mu.Unlock()
}

func (t *taskTiming) recordExecenv(d time.Duration, reused, fastReuse bool) {
	if t == nil {
		return
	}
	t.mu.Lock()
	t.execenvMs = d.Milliseconds()
	t.envReused = reused
	t.fastReuseHit = fastReuse
	t.mu.Unlock()
}

func (t *taskTiming) recordStartTask(d time.Duration) {
	if t == nil {
		return
	}
	t.mu.Lock()
	t.startTaskMs = d.Milliseconds()
	t.mu.Unlock()
}

func (t *taskTiming) recordSpawn(d time.Duration) {
	if t == nil {
		return
	}
	t.mu.Lock()
	t.attempts++
	t.spawnMs += d.Milliseconds()
	t.mu.Unlock()
}

// recordFirstToken records the time from backend.Execute invocation to the
// first meaningful agent output (text, thinking, or tool_use). Only the first
// observation is captured so subsequent chunks do not overwrite TTFT.
func (t *taskTiming) recordFirstToken(execStart time.Time) {
	if t == nil {
		return
	}
	t.mu.Lock()
	if t.ttftMs < 0 {
		ms := time.Since(execStart).Milliseconds()
		if ms < 0 {
			ms = 0
		}
		t.ttftMs = ms
	}
	t.mu.Unlock()
}

func (t *taskTiming) recordRunDone(d time.Duration, warmHit bool, tools int32) {
	if t == nil {
		return
	}
	t.mu.Lock()
	t.runMs += d.Milliseconds()
	if warmHit {
		t.warmHit = true
	}
	t.tools += tools
	t.mu.Unlock()
}

func (t *taskTiming) emit(logger *slog.Logger, res TaskResult, err error) {
	if t == nil || logger == nil {
		return
	}
	status := res.Status
	if err != nil {
		status = "error"
	} else if status == "" {
		status = "unknown"
	}

	t.mu.Lock()
	attrs := []any{
		"provider", t.provider,
		"model", t.model,
		"status", status,
		"resume", t.resume,
		"claim_ms", t.claimMs,
		"execenv_ms", t.execenvMs,
		"start_task_ms", t.startTaskMs,
		"spawn_ms", t.spawnMs,
		"ttft_ms", t.ttftMs,
		"run_ms", t.runMs,
		"total_ms", time.Since(t.startedAt).Milliseconds(),
		"env_reused", t.envReused,
		"fast_reuse_hit", t.fastReuseHit,
		"warm_hit", t.warmHit,
		"tools", t.tools,
		"attempts", t.attempts,
	}
	t.mu.Unlock()

	logger.Info("task timing summary", attrs...)
}
