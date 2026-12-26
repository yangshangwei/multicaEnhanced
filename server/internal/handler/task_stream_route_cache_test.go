package handler

import (
	"testing"
	"time"
)

func TestTaskStreamRouteCache_BoundedEvictionAndDelete(t *testing.T) {
	cache := newTaskStreamRouteCache(3)
	now := time.Now()

	cache.Set("t1", taskStreamRoute{workspaceID: "w1", expiresAt: now.Add(1 * time.Minute)}, now)
	cache.Set("t2", taskStreamRoute{workspaceID: "w2", expiresAt: now.Add(2 * time.Minute)}, now)
	cache.Set("t3", taskStreamRoute{workspaceID: "w3", expiresAt: now.Add(3 * time.Minute)}, now)
	if cache.Len() != 3 {
		t.Fatalf("Len() = %d, want 3", cache.Len())
	}

	// Inserting t4 evicts the soonest-expiring entry (t1), keeping size bounded at 3.
	cache.Set("t4", taskStreamRoute{workspaceID: "w4", expiresAt: now.Add(4 * time.Minute)}, now)
	if cache.Len() != 3 {
		t.Fatalf("Len() after bounded insert = %d, want 3", cache.Len())
	}
	if _, ok := cache.Get("t1", now); ok {
		t.Fatal("expected oldest-expiring entry t1 to be evicted")
	}
	if _, ok := cache.Get("t4", now); !ok {
		t.Fatal("expected t4 to be present")
	}

	// Expired entries are purged on Get and during Set capacity eviction.
	later := now.Add(5 * time.Minute)
	if _, ok := cache.Get("t2", later); ok {
		t.Fatal("expected expired t2 to miss")
	}

	// Explicit Delete removes active entry.
	cache.Delete("t4")
	if _, ok := cache.Get("t4", now); ok {
		t.Fatal("expected deleted t4 to miss")
	}
}
