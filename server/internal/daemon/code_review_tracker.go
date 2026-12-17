package daemon

import (
	"context"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/multica-ai/multica/server/internal/daemon/execenv"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

const (
	codeReviewLivePollInterval = 4 * time.Second
	codeReviewReportTimeout    = 8 * time.Second
)

type codeReviewReporter interface {
	ReportTaskCodeReview(ctx context.Context, taskID string, report *protocol.TaskCodeReviewReport) error
}

// codeReviewTracker captures a pre-execution Git tree baseline for a
// local_directory task, publishes throttled live diff updates while running,
// and freezes a final snapshot when the execution exits. All errors are logged
// as warnings so snapshot issues never disrupt task execution or delivery.
type codeReviewTracker struct {
	taskID   string
	envRoot  string
	baseline *execenv.CodeReviewBaseline
	reporter codeReviewReporter
	logger   *slog.Logger
	limits   execenv.CodeReviewDiffLimits

	interval time.Duration
	cancel   context.CancelFunc
	wg       sync.WaitGroup

	seq               atomic.Int32
	mu                sync.Mutex
	lastPublishedTree string
	finalized         bool
}

func startCodeReviewTracker(
	parentCtx context.Context,
	reporter codeReviewReporter,
	taskID string,
	workDir string,
	envRoot string,
	executionMode string,
	branchHint string,
	baseCommitHint string,
	logger *slog.Logger,
) *codeReviewTracker {
	if reporter == nil || taskID == "" || workDir == "" || envRoot == "" {
		return nil
	}
	baseline, err := execenv.CaptureCodeReviewBaseline(
		workDir,
		envRoot,
		executionMode,
		branchHint,
		baseCommitHint,
		logger,
	)
	if err != nil {
		if logger != nil {
			logger.Warn("code_review: baseline capture skipped", "task_id", taskID, "error", err)
		}
		return nil
	}

	watchCtx, cancel := context.WithCancel(parentCtx)
	t := &codeReviewTracker{
		taskID:   taskID,
		envRoot:  envRoot,
		baseline: baseline,
		reporter: reporter,
		logger:   logger,
		limits:   execenv.DefaultCodeReviewDiffLimits(),
		interval: codeReviewLivePollInterval,
		cancel:   cancel,
	}

	// Publish initial metadata snapshot synchronously-or-best-effort so live UI
	// immediately knows execution mode, branch, and baseline availability.
	if baseline.UnavailableReason != "" {
		t.publish(watchCtx, true, "")
		cancel()
		return t
	}

	t.publish(watchCtx, false, baseline.BaseTreeOID)
	t.wg.Add(1)
	go t.pollLoop(watchCtx)
	return t
}

func (t *codeReviewTracker) pollLoop(ctx context.Context) {
	defer t.wg.Done()
	ticker := time.NewTicker(t.interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			t.publish(ctx, false, "")
		}
	}
}

// Finalize stops the live poller and uploads one terminal frozen snapshot.
// Safe to call multiple times; subsequent calls are no-ops.
func (t *codeReviewTracker) Finalize(finalTreeOID string) {
	if t == nil {
		return
	}
	t.mu.Lock()
	if t.finalized {
		t.mu.Unlock()
		return
	}
	t.finalized = true
	t.mu.Unlock()

	if t.cancel != nil {
		t.cancel()
	}
	t.wg.Wait()

	finalCtx, cancel := context.WithTimeout(context.Background(), codeReviewReportTimeout)
	defer cancel()
	t.publish(finalCtx, true, finalTreeOID)
}

func (t *codeReviewTracker) publish(ctx context.Context, isFinal bool, targetTreeOID string) {
	seq := int(t.seq.Add(1))
	report, err := execenv.ComputeCodeReviewReport(
		t.baseline,
		t.envRoot,
		seq,
		isFinal,
		targetTreeOID,
		t.limits,
		t.logger,
	)
	if err != nil {
		if t.logger != nil {
			t.logger.Warn("code_review: compute snapshot failed", "task_id", t.taskID, "is_final", isFinal, "error", err)
		}
		return
	}

	t.mu.Lock()
	unchanged := !isFinal && report.CurrentTreeOID != "" && report.CurrentTreeOID == t.lastPublishedTree && seq > 1
	if !unchanged {
		t.lastPublishedTree = report.CurrentTreeOID
	}
	t.mu.Unlock()
	if unchanged {
		return
	}

	reqCtx, cancel := context.WithTimeout(ctx, codeReviewReportTimeout)
	defer cancel()
	if err := t.reporter.ReportTaskCodeReview(reqCtx, t.taskID, report); err != nil {
		if t.logger != nil {
			t.logger.Warn("code_review: report upload failed", "task_id", t.taskID, "is_final", isFinal, "error", err)
		}
	}
}
