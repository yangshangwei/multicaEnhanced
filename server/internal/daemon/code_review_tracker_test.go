package daemon

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"

	"github.com/multica-ai/multica/server/pkg/protocol"
)

type fakeCodeReviewReporter struct {
	mu      sync.Mutex
	reports []*protocol.TaskCodeReviewReport
}

func (f *fakeCodeReviewReporter) ReportTaskCodeReview(_ context.Context, _ string, report *protocol.TaskCodeReviewReport) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	cp := *report
	f.reports = append(f.reports, &cp)
	return nil
}

func TestCodeReviewTracker_InPlaceLifecyclePublishesInitialAndFinal(t *testing.T) {
	repo := t.TempDir()
	runGit := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", repo}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %s: %v", args, out, err)
		}
	}
	runGit("init", "-b", "main")
	runGit("config", "user.name", "Test")
	runGit("config", "user.email", "test@example.com")
	if err := os.WriteFile(filepath.Join(repo, "a.txt"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit("add", "a.txt")
	runGit("commit", "-m", "init")

	envRoot := t.TempDir()
	rep := &fakeCodeReviewReporter{}
	tracker := startCodeReviewTracker(
		context.Background(),
		rep,
		"task-1",
		repo,
		envRoot,
		protocol.CodeReviewExecutionModeInPlace,
		"",
		"",
		nil,
	)
	if tracker == nil {
		t.Fatal("expected tracker to start")
	}

	if err := os.WriteFile(filepath.Join(repo, "a.txt"), []byte("hello\nworld\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	tracker.Finalize("")
	// Idempotent second call must not publish again.
	tracker.Finalize("")

	rep.mu.Lock()
	defer rep.mu.Unlock()
	if len(rep.reports) < 2 {
		t.Fatalf("expected initial live + final report, got %d", len(rep.reports))
	}
	last := rep.reports[len(rep.reports)-1]
	if !last.IsFinal || last.TotalFiles != 1 || last.TotalAdditions != 1 {
		t.Fatalf("unexpected final report: %+v", last)
	}
}
