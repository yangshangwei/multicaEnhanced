package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

func TestTaskTimingSummaryEmitCompletedWithHotHits(t *testing.T) {
	var buf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&buf, nil))

	task := Task{
		ID:              "task-123",
		PriorSessionID:  "sess-abc",
		ClaimDurationMs: 14,
	}
	timing := newTaskTiming(task, "claude")
	ctx := withTaskTiming(context.Background(), timing)
	if got := taskTimingFrom(ctx); got != timing {
		t.Fatalf("expected taskTimingFrom to return stored timing")
	}

	timing.recordExecenv(8*time.Millisecond, true, true)
	timing.recordStartTask(11 * time.Millisecond)
	timing.recordModel("claude-sonnet-4-6")

	execStart := time.Now().Add(-35 * time.Millisecond)
	timing.recordSpawn(3 * time.Millisecond)
	timing.recordFirstToken(execStart)
	firstTTFT := timing.ttftMs
	// Subsequent token observations must not overwrite TTFT.
	timing.recordFirstToken(time.Now().Add(-200 * time.Millisecond))
	if timing.ttftMs != firstTTFT {
		t.Fatalf("expected TTFT to stay %d, got %d", firstTTFT, timing.ttftMs)
	}
	timing.recordRunDone(420*time.Millisecond, true, 3)

	timing.emit(logger, TaskResult{Status: "completed"}, nil)

	var entry map[string]any
	if err := json.Unmarshal(buf.Bytes(), &entry); err != nil {
		t.Fatalf("unmarshal log JSON: %v (raw=%q)", err, buf.String())
	}

	if entry["msg"] != "task timing summary" {
		t.Fatalf("unexpected msg: %v", entry["msg"])
	}
	if entry["provider"] != "claude" || entry["model"] != "claude-sonnet-4-6" || entry["status"] != "completed" {
		t.Fatalf("unexpected metadata: %v", entry)
	}
	if entry["resume"] != true || entry["env_reused"] != true || entry["fast_reuse_hit"] != true || entry["warm_hit"] != true {
		t.Fatalf("expected all hot-path flags true: %v", entry)
	}
	if entry["claim_ms"] != float64(14) || entry["execenv_ms"] != float64(8) || entry["start_task_ms"] != float64(11) || entry["spawn_ms"] != float64(3) || entry["run_ms"] != float64(420) {
		t.Fatalf("unexpected stage durations: %v", entry)
	}
	if entry["tools"] != float64(3) || entry["attempts"] != float64(1) {
		t.Fatalf("unexpected counters: %v", entry)
	}
	if ttft, ok := entry["ttft_ms"].(float64); !ok || ttft < 20 {
		t.Fatalf("expected ttft_ms >= 20, got %v", entry["ttft_ms"])
	}
}

func TestTaskTimingSummaryEmitErrorWithoutTokens(t *testing.T) {
	var buf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&buf, nil))

	timing := newTaskTiming(Task{ID: "task-err"}, "codex")
	timing.recordExecenv(45*time.Millisecond, false, false)
	timing.emit(logger, TaskResult{}, errors.New("start failed"))

	var entry map[string]any
	if err := json.Unmarshal(buf.Bytes(), &entry); err != nil {
		t.Fatalf("unmarshal log JSON: %v", err)
	}
	if entry["status"] != "error" {
		t.Fatalf("expected status=error, got %v", entry["status"])
	}
	if entry["ttft_ms"] != float64(-1) {
		t.Fatalf("expected ttft_ms=-1 when no output arrived, got %v", entry["ttft_ms"])
	}
	if entry["warm_hit"] != false || entry["fast_reuse_hit"] != false {
		t.Fatalf("expected reuse flags false: %v", entry)
	}
}

func TestTaskTimingConcurrentSafe(t *testing.T) {
	timing := newTaskTiming(Task{ID: "task-race"}, "claude")
	execStart := time.Now()
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			timing.recordFirstToken(execStart)
			timing.recordModel("sonnet")
		}()
	}
	wg.Wait()
	if timing.ttftMs < 0 {
		t.Fatalf("expected ttft_ms >= 0, got %d", timing.ttftMs)
	}
}

func TestTaskTimingHistoryAndEndpoint(t *testing.T) {
	d := &Daemon{}
	d.timingHistory.cap = 3

	d.timingHistory.add(TaskTimingRecord{TaskID: "t1", Provider: "claude", TotalMs: 100})
	d.timingHistory.add(TaskTimingRecord{TaskID: "t2", Provider: "codex", TotalMs: 200, WarmHit: true})
	d.timingHistory.add(TaskTimingRecord{TaskID: "t3", Provider: "claude", TotalMs: 300, FastReuseHit: true})
	d.timingHistory.add(TaskTimingRecord{TaskID: "t4", Provider: "claude", TotalMs: 400, WarmHit: true, FastReuseHit: true})

	handler := d.timingsHandler()

	// Reject non-GET
	postRec := httptest.NewRecorder()
	handler.ServeHTTP(postRec, httptest.NewRequest(http.MethodPost, "/timings", nil))
	if postRec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405 for POST, got %d", postRec.Code)
	}

	// GET returns newest-first bounded to cap=3 (t4, t3, t2)
	getRec := httptest.NewRecorder()
	handler.ServeHTTP(getRec, httptest.NewRequest(http.MethodGet, "/timings", nil))
	if getRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for GET, got %d", getRec.Code)
	}
	var resp TimingsResponse
	if err := json.Unmarshal(getRec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode /timings response: %v", err)
	}
	if len(resp.Timings) != 3 {
		t.Fatalf("expected 3 records, got %d", len(resp.Timings))
	}
	if resp.Timings[0].TaskID != "t4" || resp.Timings[1].TaskID != "t3" || resp.Timings[2].TaskID != "t2" {
		t.Fatalf("expected newest-first [t4 t3 t2], got %+v", resp.Timings)
	}
}
