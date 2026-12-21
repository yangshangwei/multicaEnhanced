package daemon

import (
	"context"
	"errors"
	"sync"
	"testing"

	"github.com/multica-ai/multica/server/pkg/protocol"
)

type fakeCheckpointReporter struct {
	mu      sync.Mutex
	reports []*protocol.TaskCheckpointReport
	failErr error
}

func (f *fakeCheckpointReporter) ReportTaskCheckpoint(_ context.Context, _ string, report *protocol.TaskCheckpointReport) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.failErr != nil {
		return f.failErr
	}
	cp := *report
	f.reports = append(f.reports, &cp)
	return nil
}

func TestCheckpointTracker_EmitsStageBoundariesAndSurvivesReporterErrors(t *testing.T) {
	rep := &fakeCheckpointReporter{}
	tracker := startCheckpointTracker(t.Context(), rep, "task-cp-1", nil, "claude", nil)
	if tracker == nil {
		t.Fatal("expected non-nil checkpoint tracker")
	}

	tracker.ObserveMessages([]TaskMessageData{
		{Seq: 3, Type: "tool_use", Tool: "Read", Content: "payment_callback.go"},
	})
	tracker.ObserveMessages([]TaskMessageData{
		{Seq: 9, Type: "tool_use", Tool: "Edit", Content: "payment_callback.go"},
	})
	tracker.ObserveMessages([]TaskMessageData{
		{Seq: 15, Type: "tool_use", Tool: "Bash", Content: "go test ./..."},
	})
	tracker.Stop()

	rep.mu.Lock()
	defer rep.mu.Unlock()
	if len(rep.reports) != 3 {
		t.Fatalf("got %d checkpoints, want 3 (explore -> implement -> verify)", len(rep.reports))
	}
	if rep.reports[0].StageKind != protocol.CheckpointStageExplore || rep.reports[0].Seq != 3 {
		t.Fatalf("cp[0] = %+v, want explore@3", rep.reports[0])
	}
	if rep.reports[1].StageKind != protocol.CheckpointStageImplement || rep.reports[1].Seq != 9 {
		t.Fatalf("cp[1] = %+v, want implement@9", rep.reports[1])
	}
	if rep.reports[2].StageKind != protocol.CheckpointStageVerify || rep.reports[2].Seq != 15 {
		t.Fatalf("cp[2] = %+v, want verify@15", rep.reports[2])
	}

	// Non-fatal error test: reporter errors must never panic or block Stop().
	failing := &fakeCheckpointReporter{failErr: errors.New("network down")}
	t2 := startCheckpointTracker(t.Context(), failing, "task-cp-2", nil, "claude", nil)
	t2.ObserveMessages([]TaskMessageData{{Seq: 1, Type: "tool_use", Tool: "Read", Content: "a.go"}})
	t2.Stop()

	// Regression: rapid throttled writes must not exhaust maxCheckpoints and silence
	// subsequent stage transitions, and a write following a boundary in the same batch
	// must preserve the stage boundary.
	rep3 := &fakeCheckpointReporter{}
	t3 := startCheckpointTracker(t.Context(), rep3, "task-cp-3", nil, "claude", nil)
	t3.ObserveMessages([]TaskMessageData{
		{Seq: 1, Type: "tool_use", Tool: "Read", Content: "a.go"},
	})
	// Single batch: stage boundary (explore -> implement) followed by another write.
	t3.ObserveMessages([]TaskMessageData{
		{Seq: 2, Type: "tool_use", Tool: "Edit", Content: "a.go"},
		{Seq: 3, Type: "tool_use", Tool: "Edit", Content: "b.go"},
	})
	// Burst of 40 rapid non-boundary writes (> checkpointMaxPerTask = 30) that are
	// skipped in non-git mode; must not silence the later verify boundary.
	for i := 0; i < 40; i++ {
		t3.ObserveMessages([]TaskMessageData{
			{Seq: 10 + i, Type: "tool_use", Tool: "Edit", Content: "c.go"},
		})
	}
	t3.ObserveMessages([]TaskMessageData{
		{Seq: 60, Type: "tool_use", Tool: "Bash", Content: "go test ./..."},
	})
	t3.Stop()

	rep3.mu.Lock()
	defer rep3.mu.Unlock()
	if len(rep3.reports) != 3 {
		t.Fatalf("got %d checkpoints after rapid write burst, want 3 (explore, implement, verify): %+v", len(rep3.reports), rep3.reports)
	}
	if rep3.reports[1].StageKind != protocol.CheckpointStageImplement || rep3.reports[2].StageKind != protocol.CheckpointStageVerify {
		t.Fatalf("unexpected stage sequence after write burst: %+v", rep3.reports)
	}
}
