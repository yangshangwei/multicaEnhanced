package execenv

import (
	"os"
	"path/filepath"
	"testing"
)

func TestVerificationWorktreeIsolatedPreparation(t *testing.T) {
	repo := newTestRepo(t)
	// A previous turn left an independent branch for this verifier. Reusing it
	// would be wrong even if the project directory itself were clean.
	prior := prepareTurn(t, repo, "MUL-6881", turnOneTask)
	writeFile(t, filepath.Join(prior.Path, "previous.txt"), "previous turn\n")
	old := finalizeOK(t, prior)
	producer := prepareTaskScoped(t, repo, true)
	writeFile(t, filepath.Join(producer.Path, "tracked.txt"), "submitted\n")
	submitted := finalizeOK(t, producer)
	writeFile(t, filepath.Join(repo, "tracked.txt"), "user edit\n")
	writeFile(t, filepath.Join(repo, "local.txt"), "private file\n")
	env, err := PrepareIsolated(t.Context(), preparationHelperTestCommand(), PrepareParams{
		WorkspacesRoot: t.TempDir(), WorkspaceID: testBranchOwner.WorkspaceID, TaskID: turnTwoTask, IssueIdentifier: "MUL-6881", Provider: "claude", AgentName: "J",
		Task:          TaskContextForEnv{IssueID: testBranchOwner.ConversationID, AgentID: testBranchOwner.AgentID},
		LocalWorktree: &LocalWorktreeParams{LocalPath: repo, Verification: submitted.Candidate},
	}, worktreeTestLogger())
	if err != nil {
		t.Fatal(err)
	}
	wt := env.LocalWorktree
	if wt == nil || wt.Verification == nil || *wt.Verification != *submitted.Candidate || wt.Continued || wt.Branch != "" {
		t.Fatalf("unbound verification worktree: %+v", wt)
	}
	if branch := gitRun(t, wt.Path, "branch", "--show-current"); branch != "" {
		t.Fatalf("expected detached checkout, got %q", branch)
	}
	if got := readFile(t, filepath.Join(wt.Path, "tracked.txt")); got != "submitted\n" {
		t.Fatalf("wrong file: %q", got)
	}
	for _, name := range []string{"local.txt", "previous.txt"} {
		if _, err := os.Stat(filepath.Join(wt.Path, name)); !os.IsNotExist(err) {
			t.Fatalf("%s leaked into verification", name)
		}
	}
	if err := CleanupRuntimeConfig(env.WorkDir, "claude"); err != nil {
		t.Fatal(err)
	}
	if err := CleanupSidecars(env.RootDir); err != nil {
		t.Fatal(err)
	}
	if outcome := finalizeOK(t, wt); outcome.Candidate != nil || outcome.Branch != "" || outcome.AutoCommitted {
		t.Fatalf("verifier became producer: %+v", outcome)
	}
	for _, delivery := range []LocalWorktreeOutcome{old, submitted} {
		if tip := gitRun(t, repo, "rev-parse", delivery.Branch); tip != delivery.Candidate.Commit {
			t.Fatalf("branch %s moved to %s", delivery.Branch, tip)
		}
	}
	if readFile(t, filepath.Join(repo, "tracked.txt")) != "user edit\n" || readFile(t, filepath.Join(repo, "local.txt")) != "private file\n" {
		t.Fatal("user directory changed")
	}
}

func TestVerificationWorktreePreservesChanges(t *testing.T) {
	repo := newTestRepo(t)
	producer := prepareTaskScoped(t, repo, true)
	writeFile(t, filepath.Join(producer.Path, "tracked.txt"), "submitted\n")
	submitted := finalizeOK(t, producer)
	for _, mode := range []string{"head", "index", "untracked", "aborted"} {
		t.Run(mode, func(t *testing.T) {
			wt, err := PrepareLocalWorktree(LocalWorktreeParams{LocalPath: repo, EnvRoot: t.TempDir(), TaskID: turnTwoTask, Verification: submitted.Candidate}, worktreeTestLogger())
			if err != nil {
				t.Fatal(err)
			}
			switch mode {
			case "head":
				gitRun(t, wt.Path, "checkout", "--detach", submitted.Candidate.BaseCommit)
			case "index":
				writeFile(t, filepath.Join(wt.Path, "tracked.txt"), "unplanned\n")
				gitRun(t, wt.Path, "add", "tracked.txt")
			case "untracked":
				writeFile(t, filepath.Join(wt.Path, "notes.txt"), "unplanned\n")
			case "aborted":
				wt.AbortWithReason(os.ErrInvalid)
			}
			before := gitRun(t, wt.Path, "status", "--porcelain")
			head := gitRun(t, wt.Path, "rev-parse", "HEAD")
			outcome, err := wt.Finalize(worktreeTestLogger())
			if err == nil || outcome.PreservedPath != wt.Path || outcome.Branch != "" || outcome.Candidate != nil || outcome.AutoCommitted {
				t.Fatalf("unexpected outcome %+v, err=%v", outcome, err)
			}
			if got := gitRun(t, wt.Path, "status", "--porcelain"); got != before || gitRun(t, wt.Path, "rev-parse", "HEAD") != head {
				t.Fatal("failed verification lost changes")
			}
		})
	}
}

func TestVerificationWorktreeRequiresSelectedDirectory(t *testing.T) {
	repo := newTestRepo(t)
	producer := prepareTaskScoped(t, repo, true)
	writeFile(t, filepath.Join(producer.Path, "tracked.txt"), "candidate without subproject\n")
	submitted := finalizeOK(t, producer)
	subdir := filepath.Join(repo, "subproject")
	writeFile(t, filepath.Join(subdir, "unsubmitted.txt"), "only local")
	wt, err := PrepareLocalWorktree(LocalWorktreeParams{LocalPath: subdir, EnvRoot: t.TempDir(), TaskID: turnTwoTask, Verification: submitted.Candidate}, worktreeTestLogger())
	if err == nil {
		wt.Discard(worktreeTestLogger())
		t.Fatal("verification accepted a project directory absent in the target")
	}
	if readFile(t, filepath.Join(subdir, "unsubmitted.txt")) != "only local" {
		t.Fatal("user directory changed")
	}
}
