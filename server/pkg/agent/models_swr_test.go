package agent

import (
	"context"
	"testing"
	"time"
)

func TestListModelsPreferCachedReturnsStaleImmediately(t *testing.T) {
	// Use a dedicated fake binary path so the cache key cannot collide with any
	// other test in pkg/agent.
	cmd := Command{Path: missingAgentExecutable(t, "claude-swr")}
	key := discoveryCacheKey("claude", cmd)

	expected := []Model{{ID: "claude-sonnet-test", Label: "Claude Sonnet Test"}}

	modelCacheMu.Lock()
	modelCache[key] = modelCacheEntry{
		models:    expected,
		expiresAt: time.Now().Add(-2 * time.Minute), // expired past 60s TTL, well inside 24h stale window
	}
	// Pre-mark refresh in-flight so this unit test stays completely deterministic
	// and never spawns a background discovery subprocess.
	modelRefreshInFlight[key] = true
	modelCacheMu.Unlock()
	t.Cleanup(func() {
		modelCacheMu.Lock()
		delete(modelCache, key)
		delete(modelRefreshInFlight, key)
		modelCacheMu.Unlock()
	})

	start := time.Now()
	cat, err := ListModelsPreferCached(context.Background(), "claude", cmd)
	elapsed := time.Since(start)
	if err != nil {
		t.Fatalf("ListModelsPreferCached error: %v", err)
	}
	if len(cat.Models) != 1 || cat.Models[0].ID != expected[0].ID {
		t.Fatalf("got models %+v, want %+v", cat.Models, expected)
	}
	if elapsed > 200*time.Millisecond {
		t.Fatalf("expected immediate stale cache hit, took %s", elapsed)
	}
}
