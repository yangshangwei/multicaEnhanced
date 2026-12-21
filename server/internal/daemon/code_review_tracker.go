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
	taskID          string
	envRoot         string
	worktreeGitRoot string
	baseline        *execenv.CodeReviewBaseline
	reporter        codeReviewReporter
	logger          *slog.Logger
	limits          execenv.CodeReviewDiffLimits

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
	env *execenv.Environment,
	provider string,
	reviewCtx *protocol.TaskCodeReviewContext,
	logger *slog.Logger,
) *codeReviewTracker {
	if reporter == nil || taskID == "" || env.WorkDir == "" || env.RootDir == "" {
		return nil
	}
	mode := protocol.CodeReviewExecutionModeInPlace
	var branch, baseCommit string
	if wt := env.LocalWorktree; wt != nil {
		mode, branch, baseCommit = protocol.CodeReviewExecutionModeWorktree, wt.Branch, wt.BaseCommit
	}
	baseline, err := execenv.CaptureCodeReviewBaseline(
		env.WorkDir,
		env.RootDir,
		mode,
		branch,
		baseCommit,
		logger,
	)
	if err != nil {
		if logger != nil {
			logger.Warn("code_review: baseline capture skipped", "task_id", taskID, "error", err)
		}
		return nil
	}

	baseline.Provider = provider
	baseline.ApplyCodeReviewContext(reviewCtx)
	watchCtx, cancel := context.WithCancel(parentCtx)
	t := &codeReviewTracker{
		taskID:   taskID,
		envRoot:  env.RootDir,
		baseline: baseline,
		reporter: reporter,
		logger:   logger,
		limits:   execenv.DefaultCodeReviewDiffLimits(),
		interval: codeReviewLivePollInterval,
		cancel:   cancel,
	}
	if wt := env.LocalWorktree; wt != nil {
		t.worktreeGitRoot = wt.GitRoot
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

func (t *codeReviewTracker) stopPolling() {
	t.cancel()
	t.wg.Wait()
}

// Finalize stops the live poller and uploads one terminal frozen snapshot.
// Safe to call multiple times; subsequent calls are no-ops.
func (t *codeReviewTracker) Finalize(outcome execenv.LocalWorktreeOutcome) {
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

	t.stopPolling()
	var tree string
	if t.worktreeGitRoot != "" && outcome.PreservedPath == "" && len(t.baseline.Repos) == 1 {
		// A successful Finalize removed the checkout. Diff immutable trees
		// through the shared object database, never the user's working files.
		tree = outcome.ReviewTree
		if outcome.Branch == "" {
			// A discarded no-op or a clean verification checkout.
			tree = t.baseline.BaseTreeOID
		}
		if tree == "" {
			return
		}
		t.baseline.Repos[0].GitRoot = t.worktreeGitRoot
	}
	// The upload timeout starts after the Git diff is ready. A large diff
	// must not spend the request budget before it can be sent.
	t.publish(context.Background(), true, tree)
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
