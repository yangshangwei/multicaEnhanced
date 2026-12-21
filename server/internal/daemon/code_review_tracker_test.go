package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/daemon/execenv"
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

func TestRunTaskCodeReview(t *testing.T) {
	for _, tc := range []struct {
		name, mode string
		edit, live bool
	}{
		{"in-place no-op", localDirectoryModeInPlace, false, false},
		{"in-place edit", localDirectoryModeInPlace, true, false},
		{"worktree no-op", localDirectoryModeWorktree, false, false},
		{"worktree edit", localDirectoryModeWorktree, true, false},
		{"worktree after live report", localDirectoryModeWorktree, true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d, _, cleanup := newLeaderReuseTestDaemon(t)
			defer cleanup()
			d.cfg.DaemonID = "code-review-test"
			d.cfg.AgentTimeout = 20 * time.Second
			d.localPathLocks = NewLocalPathLocker()
			repo := createGCGitRepo(t)
			ref, err := json.Marshal(localDirectoryRef{LocalPath: repo, DaemonID: d.cfg.DaemonID, ExecutionMode: tc.mode})
			if err != nil {
				t.Fatal(err)
			}
			task := leaderReuseTestTask("11112222-3333-4444-5555-666677778888")
			task.IsLeaderTask = false
			task.ProjectResources = []ProjectResourceData{{ID: "r1", ResourceType: localDirectoryResourceType, ResourceRef: ref}}
			task.Agent.Skills = []SkillData{{Name: "Review", Content: "injected", Files: []SkillFileData{{Path: "notes.md", Content: "extra"}}}}

			// Let the provider finish only once the daemon reports the intermediate edit.
			liveSeen := filepath.Join(t.TempDir(), "live-seen")
			var recorder fakeCodeReviewReporter
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				if req.URL.Path == "/api/daemon/tasks/"+task.ID+"/code-review" {
					var report protocol.TaskCodeReviewReport
					if err := json.NewDecoder(req.Body).Decode(&report); err != nil {
						t.Error(err)
						return
					}
					recorder.ReportTaskCodeReview(req.Context(), task.ID, &report)
					if !report.IsFinal && report.TotalFiles > 0 {
						if err := os.WriteFile(liveSeen, nil, 0o600); err != nil {
							t.Error(err)
						}
					}
				}
				w.WriteHeader(http.StatusOK)
			}))
			defer srv.Close()
			d.client = NewClient(srv.URL)

			script := `#!/bin/sh
IFS= read -r _
test -f .claude/skills/review/notes.md || exit 1
`
			if tc.live {
				script += `echo intermediate > README.md
while [ ! -f "` + liveSeen + `" ]; do sleep 0.1; done
`
			}
			if tc.edit {
				script += "echo final > README.md\n"
			}
			script += `echo '{"type":"result","subtype":"success","is_error":false,"result":"done"}'`
			if err := os.WriteFile(d.cfg.Agents["claude"].Path, []byte(script), 0o755); err != nil {
				t.Fatal(err)
			}
			result, err := d.runTask(t.Context(), task, "claude", 0, d.logger)
			if err != nil || result.Status != "completed" {
				t.Fatalf("runTask: status=%q err=%v", result.Status, err)
			}
			recorder.mu.Lock()
			defer recorder.mu.Unlock()
			reports := recorder.reports
			if len(reports) < 2 || !reports[len(reports)-1].IsFinal {
				t.Fatalf("missing final report after %d snapshots", len(reports))
			}
			final := reports[len(reports)-1]
			if !tc.edit {
				if final.TotalFiles != 0 || final.BaseTreeOID != final.CurrentTreeOID {
					t.Fatalf("unexpected no-op changes: %+v", final.Files)
				}
				return
			}
			if tc.live {
				live := reports[len(reports)-2]
				if live.IsFinal || len(live.Files) != 1 || !strings.Contains(live.Files[0].Patch, "+intermediate") {
					t.Errorf("unexpected live changes: %+v", live.Files)
				}
			}
			if final.TotalFiles != 1 || final.TotalAdditions != 1 || final.TotalDeletions != 1 || len(final.Files) != 1 ||
				final.Files[0].Path != "README.md" || !strings.Contains(final.Files[0].Patch, "+final") {
				t.Fatalf("unexpected final changes: %+v", final.Files)
			}
			if tc.mode == localDirectoryModeWorktree && (result.LocalWorktreeCandidate == nil || result.LocalWorktreeCandidate.Tree != final.CurrentTreeOID) {
				t.Fatalf("final tree %q differs from delivery %+v", final.CurrentTreeOID, result.LocalWorktreeCandidate)
			}
		})
	}
}

func TestCodeReviewTracker_WorktreeWithoutCandidate(t *testing.T) {
	for _, name := range []string{"retained branch", "preserved checkout"} {
		t.Run(name, func(t *testing.T) {
			repo, envRoot := createGCGitRepo(t), t.TempDir()
			wt, err := execenv.PrepareLocalWorktree(execenv.LocalWorktreeParams{
				LocalPath: repo, EnvRoot: envRoot, TaskID: "11112222-3333-4444-5555-666677778888", AgentName: "review",
			}, nil)
			if err != nil {
				t.Fatal(err)
			}
			env := &execenv.Environment{WorkDir: wt.WorkDir, RootDir: envRoot, LocalWorktree: wt}
			reporter := &fakeCodeReviewReporter{}
			tracker := startCodeReviewTracker(t.Context(), reporter, "task", env, "claude", nil, nil)
			if tracker == nil {
				t.Fatal("missing tracker")
			}
			defer tracker.stopPolling()
			preserve := name == "preserved checkout"
			path := "README.md"
			if preserve {
				wt.AbortWithReason(errors.New("preserve the task's work"))
			} else {
				// Final delivery includes this user file even though live snapshots
				// exclude the daemon's scratch directory.
				path = ".multica/user.txt"
				if err := os.Mkdir(filepath.Join(wt.Path, ".multica"), 0o755); err != nil {
					t.Fatal(err)
				}
			}
			if err := os.WriteFile(filepath.Join(wt.Path, path), []byte("task edit\n"), 0o644); err != nil {
				t.Fatal(err)
			}
			tracker.stopPolling()
			outcome, err := wt.Finalize(nil)
			if (err != nil) != preserve || (outcome.PreservedPath != "") != preserve || outcome.Candidate != nil {
				t.Fatalf("unexpected worktree outcome: %+v err=%v", outcome, err)
			}
			if !preserve {
				// An unrelated edit or a moving branch must not change the review.
				runGitForGC(t, repo, "branch", "-f", outcome.Branch, "HEAD")
			}
			tracker.Finalize(outcome)
			final := reporter.reports[len(reporter.reports)-1]
			if !final.IsFinal || len(final.Files) != 1 || final.Files[0].Path != path || !strings.Contains(final.Files[0].Patch, "+task edit") {
				t.Fatalf("unexpected final report: %+v", final)
			}
		})
	}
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
		&execenv.Environment{WorkDir: repo, RootDir: envRoot},
		"claude",
		nil,
		nil,
	)
	if tracker == nil {
		t.Fatal("expected tracker to start")
	}

	if err := os.WriteFile(filepath.Join(repo, "a.txt"), []byte("hello\nworld\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	tracker.Finalize(execenv.LocalWorktreeOutcome{})
	// Idempotent second call must not publish again.
	tracker.Finalize(execenv.LocalWorktreeOutcome{})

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
