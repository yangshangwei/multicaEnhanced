package execenv

import (
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTryFastReuseMatchesAndInvalidatesOnChange(t *testing.T) {
	t.Parallel()

	wsRoot := t.TempDir()
	baseTask := TaskContextForEnv{
		AgentID:                    "agent-1",
		ChatSessionID:              "chat-1",
		IsolateLocalClaudeSettings: true,
		AgentSkills: []SkillContextForEnv{
			{Name: "research", Description: "Research skill", Content: "# Research\nDo research."},
		},
	}

	env, err := Prepare(PrepareParams{
		WorkspacesRoot: wsRoot,
		WorkspaceID:    "ws-1",
		TaskID:         "task-1",
		Provider:       "claude",
		Task:           baseTask,
	}, slog.Default())
	if err != nil {
		t.Fatalf("Prepare: %v", err)
	}
	if env.ClaudeSettingsPath == "" {
		t.Fatal("expected ClaudeSettingsPath on isolated prepare")
	}

	// Unchanged follow-up turn must hit TryFastReuse without touching disk skills.
	skillFile := filepath.Join(env.WorkDir, ".claude", "skills", "research", "SKILL.md")
	beforeInfo, err := os.Stat(skillFile)
	if err != nil {
		t.Fatalf("stat skill file: %v", err)
	}
	fast := TryFastReuse(ReuseParams{
		WorkspacesRoot: wsRoot,
		WorkDir:        env.WorkDir,
		Provider:       "claude",
		Task:           baseTask,
	}, slog.Default())
	if fast == nil {
		t.Fatal("expected TryFastReuse hit for unchanged chat follow-up")
	}
	if fast.WorkDir != env.WorkDir || fast.ClaudeSettingsPath != env.ClaudeSettingsPath || fast.MulticaConfigRoot != env.MulticaConfigRoot {
		t.Fatalf("fast reuse returned mismatched env: %+v vs %+v", fast, env)
	}
	afterInfo, err := os.Stat(skillFile)
	if err != nil {
		t.Fatalf("stat skill file after fast reuse: %v", err)
	}
	if !afterInfo.ModTime().Equal(beforeInfo.ModTime()) {
		t.Fatalf("expected fast reuse to avoid rewriting skill file")
	}

	// Changing a skill content must invalidate fast reuse.
	modifiedTask := baseTask
	modifiedTask.AgentSkills = []SkillContextForEnv{
		{Name: "research", Description: "Research skill", Content: "# Research\nUpdated content."},
	}
	if miss := TryFastReuse(ReuseParams{
		WorkspacesRoot: wsRoot,
		WorkDir:        env.WorkDir,
		Provider:       "claude",
		Task:           modifiedTask,
	}, slog.Default()); miss != nil {
		t.Fatalf("expected TryFastReuse miss when skill content changed, got %+v", miss)
	}

	// Changing isolation mode must invalidate fast reuse.
	unisolatedTask := baseTask
	unisolatedTask.IsolateLocalClaudeSettings = false
	if miss := TryFastReuse(ReuseParams{
		WorkspacesRoot: wsRoot,
		WorkDir:        env.WorkDir,
		Provider:       "claude",
		Task:           unisolatedTask,
	}, slog.Default()); miss != nil {
		t.Fatalf("expected TryFastReuse miss when isolation changed, got %+v", miss)
	}

	// Changing disabled runtime skills must invalidate fast reuse.
	disabledChanged := baseTask
	disabledChanged.DisabledRuntimeSkills = []RuntimeSkillRefForEnv{{Name: "some-skill"}}
	if miss := TryFastReuse(ReuseParams{
		WorkspacesRoot: wsRoot,
		WorkDir:        env.WorkDir,
		Provider:       "claude",
		Task:           disabledChanged,
	}, slog.Default()); miss != nil {
		t.Fatalf("expected TryFastReuse miss when disabled runtime skills changed, got %+v", miss)
	}

	// Changing project resources must invalidate fast reuse.
	resourcesChanged := baseTask
	resourcesChanged.ProjectResources = []ProjectResourceForEnv{
		{ID: "res-1", ResourceType: "github_repo", ResourceRef: json.RawMessage(`{"url":"https://github.com/org/repo"}`)},
	}
	if miss := TryFastReuse(ReuseParams{
		WorkspacesRoot: wsRoot,
		WorkDir:        env.WorkDir,
		Provider:       "claude",
		Task:           resourcesChanged,
	}, slog.Default()); miss != nil {
		t.Fatalf("expected TryFastReuse miss when project resources changed, got %+v", miss)
	}
}

func TestTryFastReuseHitsOnIssueCommentAndHandoffChange(t *testing.T) {
	t.Parallel()

	wsRoot := t.TempDir()
	baseTask := TaskContextForEnv{
		AgentID:          "agent-leader",
		IssueID:          "issue-42",
		TriggerCommentID: "comment-1",
		HandoffNote:      "Focus on phase 1",
		AgentSkills: []SkillContextForEnv{
			{Name: "squad-leader", Description: "Lead", Content: "# Squad Leader\nCoordinate."},
		},
	}

	env, err := Prepare(PrepareParams{
		WorkspacesRoot: wsRoot,
		WorkspaceID:    "ws-1",
		TaskID:         "task-1",
		Provider:       "claude",
		Task:           baseTask,
	}, slog.Default())
	if err != nil {
		t.Fatalf("Prepare: %v", err)
	}

	skillFile := filepath.Join(env.WorkDir, ".claude", "skills", "squad-leader", "SKILL.md")
	skillBefore, err := os.Stat(skillFile)
	if err != nil {
		t.Fatalf("stat skill file: %v", err)
	}

	// Turn 2: new TriggerCommentID and HandoffNote must hit TryFastReuse and
	// refresh .agent_context/issue_context.md in-process without touching skills.
	turn2Task := baseTask
	turn2Task.TriggerCommentID = "comment-2"
	turn2Task.HandoffNote = "Check QA evidence"

	fast := TryFastReuse(ReuseParams{
		WorkspacesRoot: wsRoot,
		WorkDir:        env.WorkDir,
		Provider:       "claude",
		Task:           turn2Task,
	}, slog.Default())
	if fast == nil {
		t.Fatal("expected TryFastReuse hit when only TriggerCommentID and HandoffNote changed")
	}

	issueCtxPath := filepath.Join(env.WorkDir, ".agent_context", "issue_context.md")
	gotBytes, err := os.ReadFile(issueCtxPath)
	if err != nil {
		t.Fatalf("read issue_context.md: %v", err)
	}
	wantContent := renderIssueContext("claude", turn2Task)
	if string(gotBytes) != wantContent {
		t.Fatalf("issue_context.md mismatch:\ngot:\n%s\nwant:\n%s", string(gotBytes), wantContent)
	}
	if !strings.Contains(string(gotBytes), "comment-2") || !strings.Contains(string(gotBytes), "Check QA evidence") {
		t.Fatalf("expected refreshed issue_context.md to contain new comment ID and handoff note: %s", string(gotBytes))
	}

	skillAfter, err := os.Stat(skillFile)
	if err != nil {
		t.Fatalf("stat skill file after turn 2: %v", err)
	}
	if !skillAfter.ModTime().Equal(skillBefore.ModTime()) {
		t.Fatal("expected TryFastReuse not to rewrite skill files")
	}

	// Turn 3: another comment reply must also hit and update issue_context.md.
	turn3Task := baseTask
	turn3Task.TriggerCommentID = "comment-3"
	turn3Task.HandoffNote = ""
	if fast3 := TryFastReuse(ReuseParams{
		WorkspacesRoot: wsRoot,
		WorkDir:        env.WorkDir,
		Provider:       "claude",
		Task:           turn3Task,
	}, slog.Default()); fast3 == nil {
		t.Fatal("expected TryFastReuse hit on third comment turn")
	}
	gotBytes3, err := os.ReadFile(issueCtxPath)
	if err != nil {
		t.Fatalf("read issue_context.md after turn 3: %v", err)
	}
	if want3 := renderIssueContext("claude", turn3Task); string(gotBytes3) != want3 {
		t.Fatalf("turn 3 issue_context.md mismatch:\ngot:\n%s\nwant:\n%s", string(gotBytes3), want3)
	}

	// Repeating turn 3 unchanged should hit without rewriting issue_context.md.
	ctxBeforeRepeat, err := os.Stat(issueCtxPath)
	if err != nil {
		t.Fatalf("stat issue_context.md before repeat: %v", err)
	}
	if fastRepeat := TryFastReuse(ReuseParams{
		WorkspacesRoot: wsRoot,
		WorkDir:        env.WorkDir,
		Provider:       "claude",
		Task:           turn3Task,
	}, slog.Default()); fastRepeat == nil {
		t.Fatal("expected TryFastReuse hit on unchanged repeat")
	}
	ctxAfterRepeat, err := os.Stat(issueCtxPath)
	if err != nil {
		t.Fatalf("stat issue_context.md after repeat: %v", err)
	}
	if !ctxAfterRepeat.ModTime().Equal(ctxBeforeRepeat.ModTime()) {
		t.Fatal("expected TryFastReuse not to rewrite issue_context.md when hash matches")
	}
}

func TestTryFastReuseProtectsUnmanagedIssueContext(t *testing.T) {
	t.Parallel()

	wsRoot := t.TempDir()
	baseTask := TaskContextForEnv{
		AgentID:          "agent-1",
		IssueID:          "issue-99",
		TriggerCommentID: "comment-1",
	}

	env, err := Prepare(PrepareParams{
		WorkspacesRoot: wsRoot,
		WorkspaceID:    "ws-1",
		TaskID:         "task-1",
		Provider:       "claude",
		Task:           baseTask,
	}, slog.Default())
	if err != nil {
		t.Fatalf("Prepare: %v", err)
	}

	// Simulate an unmanaged user-owned issue_context.md: custom content and not
	// listed in the sidecar manifest.
	issueCtxPath := filepath.Join(env.WorkDir, ".agent_context", "issue_context.md")
	userContent := "# User custom notes — do not overwrite\n"
	if err := os.WriteFile(issueCtxPath, []byte(userContent), 0o644); err != nil {
		t.Fatalf("write custom issue_context.md: %v", err)
	}
	if err := writeSidecarManifest(env.RootDir, &sidecarManifest{Files: []string{}, Dirs: []string{}}); err != nil {
		t.Fatalf("write empty sidecar manifest: %v", err)
	}

	followUp := baseTask
	followUp.TriggerCommentID = "comment-2"
	if fast := TryFastReuse(ReuseParams{
		WorkspacesRoot: wsRoot,
		WorkDir:        env.WorkDir,
		Provider:       "claude",
		Task:           followUp,
	}, slog.Default()); fast != nil {
		t.Fatalf("expected TryFastReuse to fall back (nil) when issue_context.md is unmanaged, got %+v", fast)
	}

	gotBytes, err := os.ReadFile(issueCtxPath)
	if err != nil {
		t.Fatalf("read issue_context.md: %v", err)
	}
	if string(gotBytes) != userContent {
		t.Fatalf("unmanaged issue_context.md was modified: got %q, want %q", string(gotBytes), userContent)
	}
}

func TestTryFastReuseFallsBackWhenIssueContextMissing(t *testing.T) {
	t.Parallel()

	wsRoot := t.TempDir()
	baseTask := TaskContextForEnv{
		AgentID:          "agent-1",
		IssueID:          "issue-100",
		TriggerCommentID: "comment-1",
	}

	env, err := Prepare(PrepareParams{
		WorkspacesRoot: wsRoot,
		WorkspaceID:    "ws-1",
		TaskID:         "task-1",
		Provider:       "claude",
		Task:           baseTask,
	}, slog.Default())
	if err != nil {
		t.Fatalf("Prepare: %v", err)
	}

	issueCtxPath := filepath.Join(env.WorkDir, ".agent_context", "issue_context.md")
	if err := os.Remove(issueCtxPath); err != nil {
		t.Fatalf("remove issue_context.md: %v", err)
	}

	if fast := TryFastReuse(ReuseParams{
		WorkspacesRoot: wsRoot,
		WorkDir:        env.WorkDir,
		Provider:       "claude",
		Task:           baseTask,
	}, slog.Default()); fast != nil {
		t.Fatalf("expected TryFastReuse fallback when issue_context.md is missing, got %+v", fast)
	}
}

func TestTryFastReuseRejectsSymlinkedAgentContextDir(t *testing.T) {
	t.Parallel()

	wsRoot := t.TempDir()
	outsideDir := t.TempDir()
	outsideFile := filepath.Join(outsideDir, "issue_context.md")
	const sentinel = "# outside file must stay untouched\n"
	if err := os.WriteFile(outsideFile, []byte(sentinel), 0o644); err != nil {
		t.Fatalf("write outside file: %v", err)
	}

	baseTask := TaskContextForEnv{
		AgentID:          "agent-1",
		IssueID:          "issue-symlink",
		TriggerCommentID: "comment-1",
	}
	env, err := Prepare(PrepareParams{
		WorkspacesRoot: wsRoot,
		WorkspaceID:    "ws-1",
		TaskID:         "task-1",
		Provider:       "claude",
		Task:           baseTask,
	}, slog.Default())
	if err != nil {
		t.Fatalf("Prepare: %v", err)
	}

	ctxDir := filepath.Join(env.WorkDir, ".agent_context")
	if err := os.RemoveAll(ctxDir); err != nil {
		t.Fatalf("remove .agent_context: %v", err)
	}
	if err := os.Symlink(outsideDir, ctxDir); err != nil {
		t.Fatalf("symlink .agent_context: %v", err)
	}

	followUp := baseTask
	followUp.TriggerCommentID = "comment-2"
	if fast := TryFastReuse(ReuseParams{
		WorkspacesRoot: wsRoot,
		WorkDir:        env.WorkDir,
		Provider:       "claude",
		Task:           followUp,
	}, slog.Default()); fast != nil {
		t.Fatalf("expected TryFastReuse to reject symlinked .agent_context dir, got %+v", fast)
	}

	got, err := os.ReadFile(outsideFile)
	if err != nil {
		t.Fatalf("read outside file: %v", err)
	}
	if string(got) != sentinel {
		t.Fatalf("outside file was modified through symlinked .agent_context: got %q", string(got))
	}
}

func TestTryFastReuseMatchesSidecarManifestAcrossSymlinkedWorkspacesRoot(t *testing.T) {
	t.Parallel()

	realRoot := t.TempDir()
	linkParent := t.TempDir()
	symlinkRoot := filepath.Join(linkParent, "ws-link")
	if err := os.Symlink(realRoot, symlinkRoot); err != nil {
		t.Fatalf("symlink workspaces root: %v", err)
	}

	baseTask := TaskContextForEnv{
		AgentID:          "agent-1",
		IssueID:          "issue-root-symlink",
		TriggerCommentID: "comment-1",
	}
	env, err := Prepare(PrepareParams{
		WorkspacesRoot: symlinkRoot,
		WorkspaceID:    "ws-1",
		TaskID:         "task-1",
		Provider:       "claude",
		Task:           baseTask,
	}, slog.Default())
	if err != nil {
		t.Fatalf("Prepare: %v", err)
	}

	// Simulate Reuse receiving the EvalSymlinks-resolved WorkDir (e.g. macOS
	// /tmp -> /private/tmp) while the sidecar manifest recorded the symlink path.
	resolvedWorkDir, err := filepath.EvalSymlinks(env.WorkDir)
	if err != nil {
		t.Fatalf("EvalSymlinks: %v", err)
	}

	followUp := baseTask
	followUp.TriggerCommentID = "comment-2"
	fast := TryFastReuse(ReuseParams{
		WorkspacesRoot: realRoot,
		WorkDir:        resolvedWorkDir,
		Provider:       "claude",
		Task:           followUp,
	}, slog.Default())
	if fast == nil {
		t.Fatal("expected TryFastReuse hit across symlinked WorkspacesRoot")
	}

	gotBytes, err := os.ReadFile(filepath.Join(resolvedWorkDir, ".agent_context", "issue_context.md"))
	if err != nil {
		t.Fatalf("read refreshed issue_context.md: %v", err)
	}
	if !strings.Contains(string(gotBytes), "comment-2") {
		t.Fatalf("expected refreshed issue_context.md to contain comment-2, got: %s", string(gotBytes))
	}
}
