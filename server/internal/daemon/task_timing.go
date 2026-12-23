package daemon

import (
	"context"
	"log/slog"
	"sync"
	"time"
)

type taskTimingContextKey struct{}

const defaultTaskTimingHistoryCap = 50

// TaskTimingRecord is a JSON-serializable snapshot of one task's per-stage
// wall-clock timings and hot-path reuse outcomes, exposed over the local
// daemon /timings endpoint for desktop diagnostics.
type TaskTimingRecord struct {
	TaskID       string `json:"task_id"`
	FinishedAt   string `json:"finished_at"`
	Provider     string `json:"provider"`
	Model        string `json:"model"`
	Status       string `json:"status"`
	Resume       bool   `json:"resume"`
	ClaimMs      int64  `json:"claim_ms"`
	ExecenvMs    int64  `json:"execenv_ms"`
	StartTaskMs  int64  `json:"start_task_ms"`
	SpawnMs      int64  `json:"spawn_ms"`
	TTFTMs       int64  `json:"ttft_ms"`
	RunMs        int64  `json:"run_ms"`
	TotalMs      int64  `json:"total_ms"`
	EnvReused    bool   `json:"env_reused"`
	FastReuseHit bool   `json:"fast_reuse_hit"`
	WarmHit      bool   `json:"warm_hit"`
	Tools        int32  `json:"tools"`
	Attempts     int    `json:"attempts"`
}

// taskTimingHistory retains the most recent task timing records in memory.
// Zero value is ready for use with defaultTaskTimingHistoryCap.
type taskTimingHistory struct {
	mu      sync.Mutex
	cap     int
	records []TaskTimingRecord
}

func (h *taskTimingHistory) add(rec TaskTimingRecord) {
	if h == nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	limit := h.cap
	if limit <= 0 {
		limit = defaultTaskTimingHistoryCap
	}
	h.records = append(h.records, rec)
	if len(h.records) > limit {
		h.records = append([]TaskTimingRecord(nil), h.records[len(h.records)-limit:]...)
	}
}

// snapshot returns records newest-first.
func (h *taskTimingHistory) snapshot() []TaskTimingRecord {
	if h == nil {
		return nil
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	n := len(h.records)
	if n == 0 {
		return []TaskTimingRecord{}
	}
	out := make([]TaskTimingRecord, n)
	for i := 0; i < n; i++ {
		out[i] = h.records[n-1-i]
	}
	return out
}

// taskTiming collects coarse, low-overhead per-stage wall-clock timings and
// hot-path reuse hits across a single runTask execution so operators can
// diagnose latency bottlenecks from one structured log line.
type taskTiming struct {
	mu           sync.Mutex
	taskID       string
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
		taskID:    shortID(task.ID),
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

func (t *taskTiming) emit(logger *slog.Logger, res TaskResult, err error) TaskTimingRecord {
	if t == nil {
		return TaskTimingRecord{}
	}
	status := res.Status
	if err != nil {
		status = "error"
	} else if status == "" {
		status = "unknown"
	}

	now := time.Now()
	t.mu.Lock()
	rec := TaskTimingRecord{
		TaskID:       t.taskID,
		FinishedAt:   now.UTC().Format(time.RFC3339),
		Provider:     t.provider,
		Model:        t.model,
		Status:       status,
		Resume:       t.resume,
		ClaimMs:      t.claimMs,
		ExecenvMs:    t.execenvMs,
		StartTaskMs:  t.startTaskMs,
		SpawnMs:      t.spawnMs,
		TTFTMs:       t.ttftMs,
		RunMs:        t.runMs,
		TotalMs:      now.Sub(t.startedAt).Milliseconds(),
		EnvReused:    t.envReused,
		FastReuseHit: t.fastReuseHit,
		WarmHit:      t.warmHit,
		Tools:        t.tools,
		Attempts:     t.attempts,
	}
	t.mu.Unlock()

	if logger != nil {
		logger.Info("task timing summary",
			"provider", rec.Provider,
			"model", rec.Model,
			"status", rec.Status,
			"resume", rec.Resume,
			"claim_ms", rec.ClaimMs,
			"execenv_ms", rec.ExecenvMs,
			"start_task_ms", rec.StartTaskMs,
			"spawn_ms", rec.SpawnMs,
			"ttft_ms", rec.TTFTMs,
			"run_ms", rec.RunMs,
			"total_ms", rec.TotalMs,
			"env_reused", rec.EnvReused,
			"fast_reuse_hit", rec.FastReuseHit,
			"warm_hit", rec.WarmHit,
			"tools", rec.Tools,
			"attempts", rec.Attempts,
		)
	}
	return rec
}
