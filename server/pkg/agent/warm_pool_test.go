package agent

import (
	"log/slog"
	"sync/atomic"
	"testing"
	"time"
)

type fakeWarmHandle struct {
	sessionID string
	alive     atomic.Bool
	closed    atomic.Int32
}

func newFakeWarmHandle(sessionID string) *fakeWarmHandle {
	h := &fakeWarmHandle{sessionID: sessionID}
	h.alive.Store(true)
	return h
}

func (f *fakeWarmHandle) Alive() bool       { return f.alive.Load() }
func (f *fakeWarmHandle) SessionID() string { return f.sessionID }
func (f *fakeWarmHandle) Close() {
	f.alive.Store(false)
	f.closed.Add(1)
}

func TestWarmPoolLRUEvictionAndIdleTTL(t *testing.T) {
	t.Parallel()

	pool := NewWarmPool(2, 120*time.Millisecond, slog.Default())
	defer pool.Shutdown()

	k1 := WarmPoolKey{Provider: "claude", SessionScopeKey: "chat:1", WorkDir: "/w1", LaunchFingerprint: "fp1"}
	k2 := WarmPoolKey{Provider: "claude", SessionScopeKey: "chat:2", WorkDir: "/w2", LaunchFingerprint: "fp2"}
	k3 := WarmPoolKey{Provider: "claude", SessionScopeKey: "chat:3", WorkDir: "/w3", LaunchFingerprint: "fp3"}

	h1 := newFakeWarmHandle("sess-1")
	h2 := newFakeWarmHandle("sess-2")
	h3 := newFakeWarmHandle("sess-3")

	pool.Release(k1, h1)
	time.Sleep(10 * time.Millisecond)
	pool.Release(k2, h2)
	if pool.Len() != 2 {
		t.Fatalf("Len() = %d, want 2", pool.Len())
	}

	// Releasing a 3rd handle must evict LRU (h1).
	pool.Release(k3, h3)
	if h1.closed.Load() != 1 {
		t.Fatalf("expected LRU handle h1 to be closed once, got %d", h1.closed.Load())
	}
	if pool.Len() != 2 {
		t.Fatalf("Len() = %d, want 2", pool.Len())
	}

	// Acquiring k2 returns h2 and removes it from the pool.
	got := pool.Acquire(k2)
	if got != h2 {
		t.Fatalf("Acquire(k2) = %v, want h2", got)
	}
	if pool.Len() != 1 {
		t.Fatalf("Len() after Acquire = %d, want 1", pool.Len())
	}
	h2.Close()

	// h3 should expire automatically after idleTTL.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if h3.closed.Load() == 1 && pool.Len() == 0 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if h3.closed.Load() != 1 || pool.Len() != 0 {
		t.Fatalf("expected idle handle h3 to expire: closed=%d len=%d", h3.closed.Load(), pool.Len())
	}
}

func TestWarmPoolDisabledClosesImmediately(t *testing.T) {
	t.Parallel()

	pool := NewWarmPool(0, time.Minute, slog.Default())
	k := WarmPoolKey{Provider: "claude", SessionScopeKey: "chat:1"}
	h := newFakeWarmHandle("sess-1")
	pool.Release(k, h)
	if h.closed.Load() != 1 {
		t.Fatalf("disabled pool must close released handle immediately, got closed=%d", h.closed.Load())
	}
}

func TestWarmPoolDefaultHoldsSixSquadSlotsWithoutEvictingLeader(t *testing.T) {
	t.Setenv(warmPoolMaxSlotsEnv, "")
	t.Setenv(warmPoolIdleTTLEnv, "")

	pool := NewWarmPoolFromEnv(slog.Default())
	defer pool.Shutdown()

	if DefaultWarmPoolMaxSlots != 6 {
		t.Fatalf("DefaultWarmPoolMaxSlots = %d, want 6", DefaultWarmPoolMaxSlots)
	}

	leaderKey := WarmPoolKey{Provider: "claude", AgentID: "leader", SessionScopeKey: "issue:1", WorkDir: "/w/leader", LaunchFingerprint: "fp-leader"}
	leaderHandle := newFakeWarmHandle("sess-leader")
	pool.Release(leaderKey, leaderHandle)

	// Park 5 distinct worker processes (6 total including leader): leader must stay warm.
	workerHandles := make([]*fakeWarmHandle, 5)
	for i := 0; i < 5; i++ {
		k := WarmPoolKey{
			Provider:          "claude",
			AgentID:           "worker-" + string(rune('a'+i)),
			SessionScopeKey:   "issue:1",
			WorkDir:           "/w/worker-" + string(rune('a'+i)),
			LaunchFingerprint: "fp-w",
		}
		h := newFakeWarmHandle("sess-w-" + string(rune('a'+i)))
		workerHandles[i] = h
		pool.Release(k, h)
	}

	if pool.Len() != 6 {
		t.Fatalf("pool.Len() = %d, want 6", pool.Len())
	}
	if leaderHandle.closed.Load() != 0 {
		t.Fatalf("leader handle was evicted during 5-worker squad cycle (closed=%d)", leaderHandle.closed.Load())
	}
	if got := pool.Acquire(leaderKey); got != leaderHandle {
		t.Fatalf("Acquire(leaderKey) = %v, want leaderHandle", got)
	}
	leaderHandle.Close()
}

func TestWarmLaunchFingerprintIncludesMcpSchemaDigest(t *testing.T) {
	t.Parallel()

	claudeRaw, err := New("claude", Config{RuntimeID: "rt-1"})
	if err != nil {
		t.Fatalf("New claude: %v", err)
	}
	codexRaw, err := New("codex", Config{RuntimeID: "rt-1"})
	if err != nil {
		t.Fatalf("New codex: %v", err)
	}
	claude := claudeRaw.(*claudeBackend)
	codex := codexRaw.(*codexBackend)

	baseOpts := ExecOptions{
		Cwd:              "/w/1",
		Model:            "sonnet",
		McpConfig:        []byte(`{"mcpServers":{"multica-plugins":{"type":"http","url":"http://127.0.0.1:9999/phook/stable-token"}}}`),
		WarmAgentID:      "agent-1",
		WarmSessionScope: "issue:1",
		McpSchemaDigest:  "digest-v1",
	}
	sameOpts := baseOpts
	changedOpts := baseOpts
	changedOpts.McpSchemaDigest = "digest-v2"

	kClaude1 := claude.buildWarmPoolKey("/bin/claude", baseOpts)
	kClaude2 := claude.buildWarmPoolKey("/bin/claude", sameOpts)
	kClaudeChanged := claude.buildWarmPoolKey("/bin/claude", changedOpts)
	if kClaude1.LaunchFingerprint != kClaude2.LaunchFingerprint {
		t.Fatalf("claude fingerprint drifted for identical MCP config+digest: %q vs %q", kClaude1.LaunchFingerprint, kClaude2.LaunchFingerprint)
	}
	if kClaude1.LaunchFingerprint == kClaudeChanged.LaunchFingerprint {
		t.Fatalf("claude fingerprint did not invalidate when McpSchemaDigest changed")
	}

	kCodex1 := codex.buildWarmPoolKey("/bin/codex", baseOpts)
	kCodex2 := codex.buildWarmPoolKey("/bin/codex", sameOpts)
	kCodexChanged := codex.buildWarmPoolKey("/bin/codex", changedOpts)
	if kCodex1.LaunchFingerprint != kCodex2.LaunchFingerprint {
		t.Fatalf("codex fingerprint drifted for identical MCP config+digest: %q vs %q", kCodex1.LaunchFingerprint, kCodex2.LaunchFingerprint)
	}
	if kCodex1.LaunchFingerprint == kCodexChanged.LaunchFingerprint {
		t.Fatalf("codex fingerprint did not invalidate when McpSchemaDigest changed")
	}
}
