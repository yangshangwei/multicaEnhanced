package execenv

import (
	"log/slog"
	"os"
	"path/filepath"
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
}
