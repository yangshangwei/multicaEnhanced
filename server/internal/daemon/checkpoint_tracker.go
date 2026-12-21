package daemon

import (
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/multica-ai/multica/server/internal/daemon/execenv"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

const (
	checkpointMinWriteInterval = 3 * time.Second
	checkpointMaxPerTask       = 30
	checkpointReportTimeout    = 6 * time.Second
)

type checkpointReporter interface {
	ReportTaskCheckpoint(ctx context.Context, taskID string, report *protocol.TaskCheckpointReport) error
}

type checkpointCandidate struct {
	seq             int
	stageKind       string
	label           string
	isStageBoundary bool
}

// checkpointTracker observes streamed task messages and captures throttled,
// deduplicated hidden Git checkpoints (or context-only checkpoints for non-git
// tasks) at semantic stage transitions and file-write batches.
//
// All capture and upload errors are logged as warnings so checkpoint issues
// never disrupt or fail agent execution.
type checkpointTracker struct {
	taskID   string
	env      *execenv.Environment
	provider string
	reporter checkpointReporter
	logger   *slog.Logger

	minWriteInterval time.Duration
	maxCheckpoints   int

	ch     chan checkpointCandidate
	cancel context.CancelFunc
	wg     sync.WaitGroup

	obsMu         sync.Mutex
	lastStageKind string
	stopped       bool

	emittedCount atomic.Int32

	// Worker-owned state (only touched by worker goroutine).
	lastTreeOID   string
	baseTreeOID   string
	lastSnapshot  string
	lastCaptureAt time.Time
}

func startCheckpointTracker(
	parentCtx context.Context,
	reporter checkpointReporter,
	taskID string,
	env *execenv.Environment,
	provider string,
	logger *slog.Logger,
) *checkpointTracker {
	if reporter == nil || taskID == "" {
		return nil
	}
	watchCtx, cancel := context.WithCancel(parentCtx)
	t := &checkpointTracker{
		taskID:           taskID,
		env:              env,
		provider:         provider,
		reporter:         reporter,
		logger:           logger,
		minWriteInterval: checkpointMinWriteInterval,
		maxCheckpoints:   checkpointMaxPerTask,
		ch:               make(chan checkpointCandidate, 32),
		cancel:           cancel,
	}
	t.wg.Add(1)
	go t.worker(watchCtx)
	return t
}

// ObserveMessages inspects a flushed batch of TaskMessageData and enqueues at
// most one stage-transition or write-batch checkpoint candidate without blocking.
func (t *checkpointTracker) ObserveMessages(messages []TaskMessageData) {
	if t == nil || len(messages) == 0 {
		return
	}
	t.obsMu.Lock()
	defer t.obsMu.Unlock()
	if t.stopped || int(t.emittedCount.Load()) >= t.maxCheckpoints {
		return
	}

	var best *checkpointCandidate
	for _, msg := range messages {
		stage, label, isWrite := classifyMessageForCheckpoint(msg)
		if stage == "" && !isWrite {
			continue
		}
		isBoundary := stage != "" && stage != t.lastStageKind
		if isBoundary {
			t.lastStageKind = stage
			best = &checkpointCandidate{
				seq:             msg.Seq,
				stageKind:       stage,
				label:           label,
				isStageBoundary: true,
			}
		} else if isWrite {
			effectiveStage := t.lastStageKind
			if effectiveStage == "" {
				effectiveStage = protocol.CheckpointStageImplement
			}
			// Preserve an earlier stage transition seen in the same batch so
			// write throttling cannot suppress a semantic stage boundary.
			preserveBoundary := best != nil && best.isStageBoundary
			best = &checkpointCandidate{
				seq:             msg.Seq,
				stageKind:       effectiveStage,
				label:           label,
				isStageBoundary: preserveBoundary,
			}
		}
	}

	if best == nil {
		return
	}
	hasWorktree := t.env != nil && t.env.LocalWorktree != nil && t.env.RootDir != ""
	if !best.isStageBoundary && !hasWorktree {
		return
	}
	select {
	case t.ch <- *best:
	default:
		// Drop rather than stalling transcript delivery if worker is busy.
	}
}

// Stop closes the intake channel, lets already-queued checkpoints drain within
// a short bounded window, and waits for any in-flight snapshot to finish.
// Must be called BEFORE LocalWorktree.Finalize / worktree removal.
func (t *checkpointTracker) Stop() {
	if t == nil {
		return
	}
	t.obsMu.Lock()
	if !t.stopped {
		t.stopped = true
		close(t.ch)
	}
	t.obsMu.Unlock()

	done := make(chan struct{})
	go func() {
		t.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
		t.cancel()
	case <-time.After(checkpointReportTimeout):
		t.cancel()
		<-done
	}
}

func (t *checkpointTracker) worker(ctx context.Context) {
	defer t.wg.Done()
	for cand := range t.ch {
		if ctx.Err() != nil || int(t.emittedCount.Load()) >= t.maxCheckpoints {
			return
		}
		if !cand.isStageBoundary && !t.lastCaptureAt.IsZero() && time.Since(t.lastCaptureAt) < t.minWriteInterval {
			continue
		}
		t.captureAndReport(ctx, cand)
	}
}

func (t *checkpointTracker) captureAndReport(ctx context.Context, cand checkpointCandidate) {
	report := &protocol.TaskCheckpointReport{
		Seq:       cand.seq,
		StageKind: cand.stageKind,
		Label:     cand.label,
		Status:    protocol.CheckpointStatusContextOnly,
	}

	if t.env != nil && t.env.LocalWorktree != nil && t.env.RootDir != "" {
		skipTree := ""
		if !cand.isStageBoundary {
			skipTree = t.lastTreeOID
		}
		snap, err := execenv.CaptureHiddenGitCheckpoint(
			t.env.LocalWorktree,
			t.env.RootDir,
			t.provider,
			t.taskID,
			cand.seq,
			t.lastSnapshot,
			t.baseTreeOID,
			skipTree,
			t.logger,
		)
		if err != nil {
			if t.logger != nil {
				t.logger.Warn("checkpoint: git snapshot skipped (non-fatal)",
					"task_id", t.taskID, "seq", cand.seq, "stage", cand.stageKind, "error", err)
			}
			// Stage boundaries still report context-only checkpoint so UI can slice context.
			if !cand.isStageBoundary {
				return
			}
		} else if snap == nil {
			// Unchanged tree_oid on a non-boundary write step: deduplicated no-op.
			return
		} else {
			t.lastTreeOID = snap.TreeOID
			if t.baseTreeOID == "" {
				t.baseTreeOID = snap.BaseTreeOID
			}
			t.lastSnapshot = snap.SnapshotSHA
			report.GitSnapshotSHA = snap.SnapshotSHA
			report.GitRef = snap.GitRef
			report.TreeOID = snap.TreeOID
			report.BaseTreeOID = snap.BaseTreeOID
			report.ChangedFilesCount = snap.ChangedFilesCount
			report.Status = protocol.CheckpointStatusAvailable
		}
	} else if !cand.isStageBoundary {
		// Non-git tasks only emit logical checkpoints on semantic stage boundaries.
		return
	}

	summaryBytes, _ := json.Marshal(map[string]any{
		"stage":          cand.stageKind,
		"stage_boundary": cand.isStageBoundary,
	})
	report.SummaryJSON = summaryBytes

	reqCtx, cancel := context.WithTimeout(ctx, checkpointReportTimeout)
	defer cancel()
	if err := t.reporter.ReportTaskCheckpoint(reqCtx, t.taskID, report); err != nil {
		if t.logger != nil {
			t.logger.Warn("checkpoint: report upload failed (non-fatal)",
				"task_id", t.taskID, "seq", cand.seq, "error", err)
		}
		return
	}
	t.lastCaptureAt = time.Now()
	t.emittedCount.Add(1)
}

// classifyMessageForCheckpoint mirrors build-execution-trace.ts semantic stage
// classification so daemon checkpoints align with frontend stage cards.
func classifyMessageForCheckpoint(msg TaskMessageData) (stageKind, label string, isWrite bool) {
	if msg.Type != "tool_use" {
		return "", "", false
	}
	tool := strings.ToLower(strings.TrimSpace(msg.Tool))
	content := strings.ToLower(strings.TrimSpace(msg.Content))
	switch {
	case tool == "todowrite" || tool == "update_plan" || tool == "exitplanmode" || strings.Contains(tool, "plan"):
		return protocol.CheckpointStagePlan, "Plan", false
	case tool == "read" || tool == "glob" || tool == "grep" || tool == "ls" || tool == "find" || strings.Contains(tool, "search"):
		return protocol.CheckpointStageExplore, "Explore", false
	case tool == "edit" || tool == "write" || tool == "multiedit" || tool == "notebookedit" || tool == "apply_patch" || strings.Contains(tool, "edit") || strings.Contains(tool, "write"):
		return protocol.CheckpointStageImplement, "Edit (" + msg.Tool + ")", true
	case tool == "bash" || tool == "shell" || tool == "exec_command" || tool == "run_terminal_cmd":
		if strings.Contains(content, "test") || strings.Contains(content, "lint") || strings.Contains(content, "typecheck") || strings.Contains(content, "vet") || strings.Contains(content, "check") {
			return protocol.CheckpointStageVerify, "Verify", false
		}
		if strings.Contains(content, "git commit") || strings.Contains(content, "git push") || strings.Contains(content, "gh pr") || strings.Contains(content, "multica issue comment") {
			return protocol.CheckpointStageDeliver, "Deliver", false
		}
		return "", "Shell step", true
	default:
		return "", "", false
	}
}
