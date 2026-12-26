package daemon

import (
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/daemon/execenv"
	"github.com/multica-ai/multica/server/pkg/agent"
)

func TestIsWarmPoolEligibleForTask_ExcludesLocalWorktree(t *testing.T) {
	pool := agent.NewWarmPool(2, time.Minute, nil)
	defer pool.Shutdown()

	baseEnv := &execenv.Environment{
		MulticaConfigRoot: "/tmp/cfg",
	}
	task := Task{ChatSessionID: "sess-1"}
	scope := warmSessionScope(task)

	if !isWarmPoolEligibleForTask(pool, baseEnv, false, task, "claude", scope) {
		t.Fatal("expected normal isolated env to be warm-pool eligible")
	}

	wtEnv := &execenv.Environment{
		MulticaConfigRoot: "/tmp/cfg",
		LocalDirectory:    false,
		LocalWorktree:     &execenv.LocalWorktree{Path: "/tmp/wt"},
	}
	if isWarmPoolEligibleForTask(pool, wtEnv, false, task, "claude", scope) {
		t.Fatal("expected local_directory worktree env (LocalWorktree != nil) to be excluded from warm pool")
	}
	if isWarmPoolEligibleForTask(pool, wtEnv, false, task, "codex", scope) {
		t.Fatal("expected codex local_directory worktree env to be excluded from warm pool")
	}
}
