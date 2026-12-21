package execenv

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/pkg/protocol"
)

func initTestGitRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	mustGit := func(args ...string) {
		t.Helper()
		if out, err := runGit(dir, args...); err != nil {
			t.Fatalf("git %v failed: %s: %v", args, out, err)
		}
	}
	mustGit("init", "-b", "main")
	mustGit("config", "user.name", "Test User")
	mustGit("config", "user.email", "test@example.com")
	if err := os.WriteFile(filepath.Join(dir, "base.txt"), []byte("line1\nline2\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mustGit("add", "base.txt")
	mustGit("commit", "-m", "initial commit")
	return dir
}

// TestCodeReviewSnapshot_ExcludesPreExistingDirtyStateAndPreservesIndex verifies
// AC2 (pre-existing staged, unstaged, and untracked files are excluded) and AC7
// (real .git/index bytes/mtime, HEAD, branch, and working files are untouched).
func TestCodeReviewSnapshot_ExcludesPreExistingDirtyStateAndPreservesIndex(t *testing.T) {
	repo := initTestGitRepo(t)
	envRoot := t.TempDir()

	// Pre-existing staged, unstaged, and untracked edits before task starts.
	if err := os.WriteFile(filepath.Join(repo, "staged.txt"), []byte("pre-staged\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := runGit(repo, "add", "staged.txt"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "base.txt"), []byte("line1\npre-unstaged\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "untracked.txt"), []byte("pre-untracked\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	indexPath := filepath.Join(repo, ".git", "index")
	beforeBytes, err := os.ReadFile(indexPath)
	if err != nil {
		t.Fatal(err)
	}
	beforeStat, err := os.Stat(indexPath)
	if err != nil {
		t.Fatal(err)
	}
	beforeHead, err := runGitTrimmed(repo, "rev-parse", "HEAD")
	if err != nil {
		t.Fatal(err)
	}

	baseline, err := CaptureCodeReviewBaseline(repo, envRoot, protocol.CodeReviewExecutionModeInPlace, "", "", nil)
	if err != nil {
		t.Fatalf("CaptureCodeReviewBaseline failed: %v", err)
	}
	if baseline.UnavailableReason != "" {
		t.Fatalf("expected available baseline, got reason %q", baseline.UnavailableReason)
	}

	// Agent makes one new file and edits base.txt during execution.
	if err := os.WriteFile(filepath.Join(repo, "agent_new.go"), []byte("package demo\nfunc Hi() {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "base.txt"), []byte("line1\npre-unstaged\nagent-added\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	report, err := ComputeCodeReviewReport(baseline, envRoot, 1, true, "", DefaultCodeReviewDiffLimits(), nil)
	if err != nil {
		t.Fatalf("ComputeCodeReviewReport failed: %v", err)
	}
	if report.TotalFiles != 2 {
		t.Fatalf("expected 2 changed files (agent_new.go and base.txt), got %d: %+v", report.TotalFiles, report.Files)
	}
	for _, f := range report.Files {
		if f.Path == "staged.txt" || f.Path == "untracked.txt" {
			t.Fatalf("pre-existing dirty file %q leaked into execution diff", f.Path)
		}
		if f.Path == "base.txt" && !strings.Contains(f.Patch, "+agent-added") {
			t.Fatalf("expected base.txt patch to contain +agent-added, got:\n%s", f.Patch)
		}
	}

	// Verify real .git/index bytes, mtime, and HEAD were never modified.
	afterBytes, err := os.ReadFile(indexPath)
	if err != nil {
		t.Fatal(err)
	}
	afterStat, err := os.Stat(indexPath)
	if err != nil {
		t.Fatal(err)
	}
	afterHead, err := runGitTrimmed(repo, "rev-parse", "HEAD")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(beforeBytes, afterBytes) {
		t.Fatalf("source .git/index bytes were mutated")
	}
	if !beforeStat.ModTime().Equal(afterStat.ModTime()) {
		t.Fatalf("source .git/index mtime changed: before=%v after=%v", beforeStat.ModTime(), afterStat.ModTime())
	}
	if beforeHead != afterHead {
		t.Fatalf("HEAD changed: before=%s after=%s", beforeHead, afterHead)
	}
}

func TestCodeReviewSnapshot_PreservesUserSkillAndRuntimeConfigEdits(t *testing.T) {
	repo, envRoot := initTestGitRepo(t), t.TempDir()
	workDir := filepath.Join(repo, "project")
	skill := filepath.Join(workDir, ".claude", "skills", "review", "SKILL.md")
	config := filepath.Join(workDir, "CLAUDE.md")
	writeFile(t, skill, "my skill\n")
	writeFile(t, config, "my instructions")
	ctx := TaskContextForEnv{AgentSkills: []SkillContextForEnv{{Name: "Review", Content: "injected"}}}
	manifest := &sidecarManifest{}
	if err := writeContextFiles(workDir, "claude", ctx, manifest); err != nil {
		t.Fatal(err)
	}
	if err := writeSidecarManifest(envRoot, manifest); err != nil {
		t.Fatal(err)
	}
	baseline, err := CaptureCodeReviewBaseline(workDir, envRoot, protocol.CodeReviewExecutionModeInPlace, "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	baseline.Provider = "claude"
	if _, err := InjectRuntimeConfig(workDir, "claude", ctx); err != nil {
		t.Fatal(err)
	}
	writeFile(t, skill, "my new skill\n")
	writeFile(t, config, "new "+readFile(t, config))
	// An agent can stage both the user's files and the runtime's files.
	gitRun(t, repo, "add", "-A")
	indexBefore := readFile(t, filepath.Join(repo, ".git", "index"))
	live, err := ComputeCodeReviewReport(baseline, envRoot, 1, false, "", DefaultCodeReviewDiffLimits(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(live.Files) != 2 || live.Files[0].Path != "project/.claude/skills/review/SKILL.md" ||
		!strings.Contains(live.Files[0].Patch, "+my new skill") || live.Files[1].Path != "project/CLAUDE.md" ||
		!strings.Contains(live.Files[1].Patch, "+new my instructions") || strings.Contains(live.Files[1].Patch, runtimeMarkerBegin) {
		t.Fatalf("unexpected live changes: %+v", live.Files)
	}
	if !strings.Contains(readFile(t, config), runtimeMarkerBegin) {
		t.Fatal("live capture removed the provider's runtime brief")
	}
	if err := CleanupRuntimeConfig(workDir, "claude"); err != nil {
		t.Fatal(err)
	}
	if err := CleanupSidecars(envRoot); err != nil {
		t.Fatal(err)
	}
	final, err := ComputeCodeReviewReport(baseline, envRoot, 2, true, "", DefaultCodeReviewDiffLimits(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if final.CurrentTreeOID != live.CurrentTreeOID || readFile(t, filepath.Join(repo, ".git", "index")) != indexBefore {
		t.Fatalf("cleanup changed the reviewed tree or real Git index: %+v", final.Files)
	}
}

// TestCodeReviewSnapshot_SequentialExecutionsAreIsolated verifies AC3: two
// consecutive runs on the same directory produce separate incremental diffs.
func TestCodeReviewSnapshot_SequentialExecutionsAreIsolated(t *testing.T) {
	repo := initTestGitRepo(t)
	env1 := t.TempDir()
	env2 := t.TempDir()

	base1, err := CaptureCodeReviewBaseline(repo, env1, protocol.CodeReviewExecutionModeInPlace, "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "run1.txt"), []byte("from run 1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	rep1, err := ComputeCodeReviewReport(base1, env1, 1, true, "", DefaultCodeReviewDiffLimits(), nil)
	if err != nil {
		t.Fatal(err)
	}

	base2, err := CaptureCodeReviewBaseline(repo, env2, protocol.CodeReviewExecutionModeInPlace, "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "run2.txt"), []byte("from run 2\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	rep2, err := ComputeCodeReviewReport(base2, env2, 1, true, "", DefaultCodeReviewDiffLimits(), nil)
	if err != nil {
		t.Fatal(err)
	}

	if len(rep1.Files) != 1 || rep1.Files[0].Path != "run1.txt" {
		t.Fatalf("unexpected run 1 files: %+v", rep1.Files)
	}
	if len(rep2.Files) != 1 || rep2.Files[0].Path != "run2.txt" {
		t.Fatalf("unexpected run 2 files (must not include run1.txt): %+v", rep2.Files)
	}
}

// TestCodeReviewSnapshot_BinaryTruncationAndNonGit verifies R8 safety bounds.
func TestCodeReviewSnapshot_BinaryTruncationAndNonGit(t *testing.T) {
	// Non-Git directory gracefully degrades.
	nonGitDir := t.TempDir()
	envNonGit := t.TempDir()
	nonGitBase, err := CaptureCodeReviewBaseline(nonGitDir, envNonGit, protocol.CodeReviewExecutionModeInPlace, "", "", nil)
	if err != nil {
		t.Fatalf("non-git baseline should not fail: %v", err)
	}
	if nonGitBase.UnavailableReason != "not_git_repo" {
		t.Fatalf("expected not_git_repo, got %q", nonGitBase.UnavailableReason)
	}

	// Binary file and patch byte limit truncation.
	repo := initTestGitRepo(t)
	envRoot := t.TempDir()
	base, err := CaptureCodeReviewBaseline(repo, envRoot, protocol.CodeReviewExecutionModeInPlace, "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "bin.dat"), []byte{0x00, 0x01, 0x02, 0xff, 0x00}, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "big.txt"), []byte(strings.Repeat("abcdef0123456789\n", 100)), 0o644); err != nil {
		t.Fatal(err)
	}

	limits := CodeReviewDiffLimits{
		MaxFiles:           50,
		MaxFilePatchBytes:  128,
		MaxTotalPatchBytes: 256,
	}
	rep, err := ComputeCodeReviewReport(base, envRoot, 1, true, "", limits, nil)
	if err != nil {
		t.Fatal(err)
	}
	var sawBin, sawBig bool
	for _, f := range rep.Files {
		switch f.Path {
		case "bin.dat":
			sawBin = true
			if !f.IsBinary || f.Patch != "" {
				t.Fatalf("expected binary file with empty patch, got %+v", f)
			}
		case "big.txt":
			sawBig = true
			if !f.Truncated || f.Patch != "" {
				t.Fatalf("expected big.txt to be truncated, got %+v", f)
			}
		}
	}
	if !sawBin || !sawBig || !rep.Truncated {
		t.Fatalf("expected both bin.dat and big.txt with report.Truncated=true, got %+v", rep)
	}
}

func initGitRepoAt(t *testing.T, dir, branch string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	mustGit := func(args ...string) {
		t.Helper()
		if out, err := runGit(dir, args...); err != nil {
			t.Fatalf("git %v failed: %s: %v", args, out, err)
		}
	}
	mustGit("init", "-b", branch)
	mustGit("config", "user.name", "Test User")
	mustGit("config", "user.email", "test@example.com")
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("# "+filepath.Base(dir)+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mustGit("add", "README.md")
	mustGit("commit", "-m", "initial")
}

// TestCodeReviewSnapshot_MultiRepoParentDirectory verifies that a parent folder
// holding multiple independent Git repos captures per-repo baselines, excludes
// pre-existing edits in each repo, and attributes changed files to their own repo
// and branch without touching any repo's .git/index.
func TestCodeReviewSnapshot_MultiRepoParentDirectory(t *testing.T) {
	parent := t.TempDir()
	backend := filepath.Join(parent, "backend")
	frontend := filepath.Join(parent, "frontend")
	untouched := filepath.Join(parent, "common")

	initGitRepoAt(t, backend, "feat/order")
	initGitRepoAt(t, frontend, "main")
	initGitRepoAt(t, untouched, "develop")

	// Pre-existing dirty file in backend must NOT appear in this execution's diff.
	if err := os.WriteFile(filepath.Join(backend, "preexisting.txt"), []byte("before\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	envRoot := t.TempDir()
	baseline, err := CaptureCodeReviewBaseline(parent, envRoot, protocol.CodeReviewExecutionModeInPlace, "", "", nil)
	if err != nil {
		t.Fatalf("CaptureCodeReviewBaseline failed: %v", err)
	}
	if baseline.UnavailableReason != "" {
		t.Fatalf("expected available multi-repo baseline, got %q", baseline.UnavailableReason)
	}
	if len(baseline.Repos) != 3 {
		t.Fatalf("expected 3 discovered repos, got %d", len(baseline.Repos))
	}

	// Execution edits files in backend and frontend, leaving common untouched.
	if err := os.WriteFile(filepath.Join(backend, "order.go"), []byte("package order\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(frontend, "OrderView.vue"), []byte("<template>ok</template>\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	report, err := ComputeCodeReviewReport(baseline, envRoot, 1, true, "", DefaultCodeReviewDiffLimits(), nil)
	if err != nil {
		t.Fatalf("ComputeCodeReviewReport failed: %v", err)
	}
	if report.TotalFiles != 2 || len(report.Files) != 2 {
		t.Fatalf("expected 2 files across 2 repos, got total=%d files=%+v", report.TotalFiles, report.Files)
	}
	if len(report.Repos) != 3 {
		t.Fatalf("expected 3 repo summaries, got %d", len(report.Repos))
	}

	byRepo := make(map[string]protocol.TaskCodeReviewFileReport)
	for _, f := range report.Files {
		byRepo[f.RepoPath] = f
	}
	if b, ok := byRepo["backend"]; !ok || b.Path != "order.go" || b.GitBranch != "feat/order" {
		t.Fatalf("unexpected backend file attribution: %+v", byRepo["backend"])
	}
	if fe, ok := byRepo["frontend"]; !ok || fe.Path != "OrderView.vue" || fe.GitBranch != "main" {
		t.Fatalf("unexpected frontend file attribution: %+v", byRepo["frontend"])
	}
	if _, leaked := byRepo["common"]; leaked {
		t.Fatalf("untouched repo common should have no changed files")
	}
}

func TestCodeReviewSnapshot_MultiRoundInterdiffAndCumulativeScopes(t *testing.T) {
	repo := initTestGitRepo(t)
	envRoot := t.TempDir()

	// Round 1: initial edit (base -> round1).
	base1, err := CaptureCodeReviewBaseline(repo, envRoot, protocol.CodeReviewExecutionModeInPlace, "", "", nil)
	if err != nil {
		t.Fatalf("round 1 baseline failed: %v", err)
	}
	if err := os.WriteFile(filepath.Join(repo, "round1.txt"), []byte("r1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	r1, err := ComputeCodeReviewReport(base1, envRoot, 1, true, "", DefaultCodeReviewDiffLimits(), nil)
	if err != nil {
		t.Fatalf("round 1 report failed: %v", err)
	}
	if r1.TotalFiles != 1 || r1.BaseTreeOID == r1.CurrentTreeOID {
		t.Fatalf("unexpected round 1 report: %+v", r1)
	}

	// Round 2 (adjacent to reviewed round 1): base2 == r1.CurrentTreeOID.
	base2, err := CaptureCodeReviewBaseline(repo, envRoot, protocol.CodeReviewExecutionModeInPlace, "", "", nil)
	if err != nil {
		t.Fatalf("round 2 baseline failed: %v", err)
	}
	base2.ApplyCodeReviewContext(&protocol.TaskCodeReviewContext{
		PreviousReviewedTaskID:  "task-r1",
		PreviousReviewedTreeOID: r1.CurrentTreeOID,
		BranchBaseTreeOID:       r1.BaseTreeOID,
	})
	if err := os.WriteFile(filepath.Join(repo, "round2.txt"), []byte("r2\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	r2, err := ComputeCodeReviewReport(base2, envRoot, 1, true, "", DefaultCodeReviewDiffLimits(), nil)
	if err != nil {
		t.Fatalf("round 2 report failed: %v", err)
	}
	if !r2.InterdiffAvailable || r2.InterdiffTotalFiles != 1 || len(r2.InterdiffFiles) != 0 {
		t.Fatalf("expected adjacent interdiff to reuse round files without duplicating: avail=%v total=%d files=%d",
			r2.InterdiffAvailable, r2.InterdiffTotalFiles, len(r2.InterdiffFiles))
	}
	if !r2.CumulativeAvailable || r2.CumulativeTotalFiles != 2 || len(r2.CumulativeFiles) != 2 {
		t.Fatalf("expected cumulative diff across round1+round2 (2 files), got avail=%v total=%d files=%+v",
			r2.CumulativeAvailable, r2.CumulativeTotalFiles, r2.CumulativeFiles)
	}

	// Round 3 (non-adjacent to reviewed round 1 — round 2 was not reviewed):
	// interdiff must cover round2 + round3 (2 files), cumulative covers all 3 files.
	base3, err := CaptureCodeReviewBaseline(repo, envRoot, protocol.CodeReviewExecutionModeInPlace, "", "", nil)
	if err != nil {
		t.Fatalf("round 3 baseline failed: %v", err)
	}
	base3.ApplyCodeReviewContext(&protocol.TaskCodeReviewContext{
		PreviousReviewedTaskID:  "task-r1",
		PreviousReviewedTreeOID: r1.CurrentTreeOID,
		BranchBaseTreeOID:       r1.BaseTreeOID,
	})
	if err := os.WriteFile(filepath.Join(repo, "round3.txt"), []byte("r3\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	r3, err := ComputeCodeReviewReport(base3, envRoot, 1, true, "", DefaultCodeReviewDiffLimits(), nil)
	if err != nil {
		t.Fatalf("round 3 report failed: %v", err)
	}
	if r3.TotalFiles != 1 {
		t.Fatalf("expected round 3 incremental diff of 1 file, got %d", r3.TotalFiles)
	}
	if !r3.InterdiffAvailable || r3.InterdiffTotalFiles != 2 || len(r3.InterdiffFiles) != 2 {
		t.Fatalf("expected multi-round interdiff of 2 files, got avail=%v total=%d files=%+v",
			r3.InterdiffAvailable, r3.InterdiffTotalFiles, r3.InterdiffFiles)
	}
	if !r3.CumulativeAvailable || r3.CumulativeTotalFiles != 3 || len(r3.CumulativeFiles) != 3 {
		t.Fatalf("expected cumulative diff of 3 files, got avail=%v total=%d files=%+v",
			r3.CumulativeAvailable, r3.CumulativeTotalFiles, r3.CumulativeFiles)
	}

	// Graceful fallback when historical tree OID is missing/pruned from local ODB.
	baseMissing, err := CaptureCodeReviewBaseline(repo, envRoot, protocol.CodeReviewExecutionModeInPlace, "", "", nil)
	if err != nil {
		t.Fatalf("missing-tree baseline failed: %v", err)
	}
	baseMissing.ApplyCodeReviewContext(&protocol.TaskCodeReviewContext{
		PreviousReviewedTaskID:  "task-pruned",
		PreviousReviewedTreeOID: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
		BranchBaseTreeOID:       "cafebabecafebabecafebabecafebabecafebabe",
	})
	rMissing, err := ComputeCodeReviewReport(baseMissing, envRoot, 1, true, "", DefaultCodeReviewDiffLimits(), nil)
	if err != nil {
		t.Fatalf("missing historical tree must not fail snapshot: %v", err)
	}
	if rMissing.InterdiffAvailable || rMissing.CumulativeAvailable {
		t.Fatalf("expected unavailable scopes for missing trees, got interdiff=%v cumulative=%v",
			rMissing.InterdiffAvailable, rMissing.CumulativeAvailable)
	}
}
