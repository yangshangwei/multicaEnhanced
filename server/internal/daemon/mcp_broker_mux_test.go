package daemon

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/pkg/remotemcp"
	"github.com/multica-ai/multica/server/pkg/remotemcp/remotemcptest"
)

func TestMCPBrokerMuxStableURLsAndFailClosedBetweenTurns(t *testing.T) {
	t.Parallel()

	mux, err := newMCPBrokerMux(nil)
	if err != nil {
		t.Fatalf("newMCPBrokerMux: %v", err)
	}
	t.Cleanup(mux.Close)

	slot := mcpBrokerSlotKey{
		Provider:        "claude",
		RuntimeID:       "rt-1",
		AgentID:         "agent-1",
		SessionScopeKey: "issue:42",
	}

	var invokedTaskID atomic.Value
	invoke := func(_ context.Context, taskID, _, _ string, _ json.RawMessage) (json.RawMessage, error) {
		invokedTaskID.Store(taskID)
		return json.RawMessage(`{"ok":true}`), nil
	}

	// Turn 1
	turn1Ctx, turn1Cancel := context.WithCancel(context.Background())
	cfg1, set1, err := startTaskPluginHookMCPWithMux(turn1Ctx, mux, slot, "task-1", testHookTools(), invoke, nil)
	if err != nil {
		t.Fatalf("turn 1 startTaskPluginHookMCPWithMux: %v", err)
	}
	var parsed1 struct {
		McpServers map[string]struct {
			URL string `json:"url"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal(cfg1, &parsed1); err != nil {
		t.Fatalf("unmarshal cfg1: %v", err)
	}
	url1 := parsed1.McpServers["multica-plugins"].URL
	if url1 == "" {
		t.Fatal("expected non-empty plugin hook MCP URL on turn 1")
	}

	// Bound turn 1 must accept tool calls with task-1 identity.
	resp, err := http.Post(url1, "application/json", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"triage_a1b2__summarize","arguments":{}}}`))
	if err != nil {
		t.Fatalf("POST turn 1: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("turn 1 status = %d, want 200 (body=%s)", resp.StatusCode, string(body))
	}
	if got := invokedTaskID.Load(); got != "task-1" {
		t.Fatalf("turn 1 invoked taskID = %v, want task-1", got)
	}

	// End turn 1 -> must unbind and fail closed with 503.
	turn1Cancel()
	set1.Close()

	respUnbound, err := http.Post(url1, "application/json", strings.NewReader(`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`))
	if err != nil {
		t.Fatalf("POST unbound: %v", err)
	}
	respUnbound.Body.Close()
	if respUnbound.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("unbound route status = %d, want 503 Service Unavailable", respUnbound.StatusCode)
	}

	// Turn 2 on the same warm slot must reuse the exact same URL and bind task-2.
	turn2Ctx, turn2Cancel := context.WithCancel(context.Background())
	defer turn2Cancel()
	cfg2, set2, err := startTaskPluginHookMCPWithMux(turn2Ctx, mux, slot, "task-2", testHookTools(), invoke, nil)
	if err != nil {
		t.Fatalf("turn 2 startTaskPluginHookMCPWithMux: %v", err)
	}
	defer set2.Close()

	var parsed2 struct {
		McpServers map[string]struct {
			URL string `json:"url"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal(cfg2, &parsed2); err != nil {
		t.Fatalf("unmarshal cfg2: %v", err)
	}
	url2 := parsed2.McpServers["multica-plugins"].URL
	if url2 != url1 {
		t.Fatalf("turn 2 URL drifted: got %q, want %q", url2, url1)
	}
	if string(cfg2) != string(cfg1) {
		t.Fatalf("turn 2 MCP config drifted:\nturn1: %s\nturn2: %s", string(cfg1), string(cfg2))
	}

	resp2, err := http.Post(url2, "application/json", strings.NewReader(`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"triage_a1b2__summarize","arguments":{}}}`))
	if err != nil {
		t.Fatalf("POST turn 2: %v", err)
	}
	resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("turn 2 status = %d, want 200", resp2.StatusCode)
	}
	if got := invokedTaskID.Load(); got != "task-2" {
		t.Fatalf("turn 2 invoked taskID = %v, want task-2", got)
	}

	// Digest changes when tool definitions change, invalidating WarmPool key.
	digest1 := computeTaskMCPSchemaDigest(nil, testHookTools())
	modifiedTools := testHookTools()
	modifiedTools[0].Description = "Updated summary behavior."
	digest2 := computeTaskMCPSchemaDigest(nil, modifiedTools)
	if digest1 == "" || digest2 == "" || digest1 == digest2 {
		t.Fatalf("expected distinct non-empty MCP schema digests on tool change: %q vs %q", digest1, digest2)
	}
}

func TestRemoteMCPMuxStableURLFailClosedAndParallelDiscover(t *testing.T) {
	fixture1 := remotemcptest.NewServer()
	defer fixture1.Close()
	fixture2 := remotemcptest.NewServer()
	defer fixture2.Close()
	t.Setenv(remotemcp.DevOriginsEnv, fixture1.URL+","+fixture2.URL)

	tools1 := discoveredTools(t, fixture1)
	tools2 := discoveredTools(t, fixture2)

	conn1 := startupConnection(fixture1, []remotemcp.Tool{tools1["fixture.read"]})
	conn1.ContributionID = remotemcp.PluginContributionPrefix + "install-1:alpha"
	conn1.ContributionKey = "alpha"

	conn2 := startupConnection(fixture2, []remotemcp.Tool{tools2["fixture.read"]})
	conn2.ContributionID = remotemcp.PluginContributionPrefix + "install-2:beta"
	conn2.ContributionKey = "beta"

	// Inject artificial delay in credential resolution to prove parallel discovery
	// runs concurrently rather than serially.
	var inFlight atomic.Int32
	var maxConcurrent atomic.Int32
	slowCred := func(ctx context.Context, id string) (http.Header, error) {
		cur := inFlight.Add(1)
		for {
			prev := maxConcurrent.Load()
			if cur <= prev || maxConcurrent.CompareAndSwap(prev, cur) {
				break
			}
		}
		time.Sleep(80 * time.Millisecond)
		inFlight.Add(-1)
		return fixtureCredential(ctx, id)
	}

	mux, err := newMCPBrokerMux(nil)
	if err != nil {
		t.Fatalf("newMCPBrokerMux: %v", err)
	}
	defer mux.Close()

	slot := mcpBrokerSlotKey{
		Provider:        "claude",
		RuntimeID:       "rt-1",
		AgentID:         "agent-1",
		SessionScopeKey: "issue:77",
	}

	ctx1, cancel1 := context.WithCancel(context.Background())
	cfg1, diag1, set1, err := startTaskRemoteMCPBrokersWithMux(ctx1, ctx1, mux, slot, "task-1", "claude", []remotemcp.Connection{conn1, conn2}, slowCred, nil)
	if err != nil {
		t.Fatalf("turn 1 startTaskRemoteMCPBrokersWithMux: %v", err)
	}
	if len(diag1) != 0 {
		t.Fatalf("unexpected diagnostics: %v", diag1)
	}
	if maxConcurrent.Load() < 2 {
		t.Fatalf("expected parallel discovery for 2 Remote MCP connections, maxConcurrent = %d", maxConcurrent.Load())
	}

	var parsed1 struct {
		McpServers map[string]struct {
			URL string `json:"url"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal(cfg1, &parsed1); err != nil {
		t.Fatalf("unmarshal cfg1: %v", err)
	}
	alphaURL := parsed1.McpServers[remoteMCPServerName(conn1)].URL
	if alphaURL == "" {
		t.Fatalf("missing alpha URL in %s", string(cfg1))
	}

	// Unbind turn 1 -> route must return 503.
	cancel1()
	set1.Close()

	respUnbound, err := http.Post(alphaURL, "application/json", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	if err != nil {
		t.Fatalf("POST unbound remote MCP: %v", err)
	}
	respUnbound.Body.Close()
	if respUnbound.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("unbound remote MCP route status = %d, want 503", respUnbound.StatusCode)
	}

	// Turn 2 on same slot produces byte-identical McpConfig.
	ctx2, cancel2 := context.WithCancel(context.Background())
	defer cancel2()
	cfg2, _, set2, err := startTaskRemoteMCPBrokersWithMux(ctx2, ctx2, mux, slot, "task-2", "claude", []remotemcp.Connection{conn1, conn2}, fixtureCredential, nil)
	if err != nil {
		t.Fatalf("turn 2 startTaskRemoteMCPBrokersWithMux: %v", err)
	}
	defer set2.Close()
	if string(cfg2) != string(cfg1) {
		t.Fatalf("Remote MCP config drifted across turns:\nturn1: %s\nturn2: %s", string(cfg1), string(cfg2))
	}

	// Changing approved tool schema, description, or config revision changes digest.
	d1 := computeTaskMCPSchemaDigest([]remotemcp.Connection{conn1}, nil)
	conn1Modified := conn1
	conn1Modified.ApprovedTools = []remotemcp.Tool{{Name: "fixture.read", SchemaDigest: "changed-digest"}}
	d2 := computeTaskMCPSchemaDigest([]remotemcp.Connection{conn1Modified}, nil)
	if d1 == "" || d2 == "" || d1 == d2 {
		t.Fatalf("expected digest change when approved tool schema changes: %q vs %q", d1, d2)
	}
	conn1Desc := conn1
	conn1Desc.ApprovedTools = []remotemcp.Tool{{Name: "fixture.read", Description: "new description", SchemaDigest: tools1["fixture.read"].SchemaDigest}}
	if dDesc := computeTaskMCPSchemaDigest([]remotemcp.Connection{conn1Desc}, nil); dDesc == d1 {
		t.Fatalf("expected digest change when approved tool description changes")
	}
	conn1Rev := conn1
	conn1Rev.ConfigRevision = 99
	if dRev := computeTaskMCPSchemaDigest([]remotemcp.Connection{conn1Rev}, nil); dRev == d1 {
		t.Fatalf("expected digest change when connection config revision changes")
	}
}

func TestMCPBrokerMuxOverlappingTurnsIsolateRoutesWithoutClobbering(t *testing.T) {
	t.Parallel()

	mux, err := newMCPBrokerMux(nil)
	if err != nil {
		t.Fatalf("newMCPBrokerMux: %v", err)
	}
	t.Cleanup(mux.Close)

	slot := mcpBrokerSlotKey{
		Provider:        "claude",
		RuntimeID:       "rt-1",
		AgentID:         "agent-1",
		SessionScopeKey: "issue:overlapping",
	}

	var lastTaskID atomic.Value
	invoke := func(_ context.Context, taskID, _, _ string, _ json.RawMessage) (json.RawMessage, error) {
		lastTaskID.Store(taskID)
		return json.RawMessage(`{"task_id":"` + taskID + `"}`), nil
	}

	ctx1, cancel1 := context.WithCancel(context.Background())
	defer cancel1()
	cfg1, set1, err := startTaskPluginHookMCPWithMux(ctx1, mux, slot, "task-1", testHookTools(), invoke, nil)
	if err != nil {
		t.Fatalf("turn 1 bind: %v", err)
	}
	defer set1.Close()

	ctx2, cancel2 := context.WithCancel(context.Background())
	defer cancel2()
	cfg2, set2, err := startTaskPluginHookMCPWithMux(ctx2, mux, slot, "task-2", testHookTools(), invoke, nil)
	if err != nil {
		t.Fatalf("overlapping turn 2 bind: %v", err)
	}

	extractURL := func(raw json.RawMessage) string {
		var parsed struct {
			McpServers map[string]struct {
				URL string `json:"url"`
			} `json:"mcpServers"`
		}
		if err := json.Unmarshal(raw, &parsed); err != nil {
			t.Fatalf("unmarshal config: %v", err)
		}
		return parsed.McpServers["multica-plugins"].URL
	}
	url1 := extractURL(cfg1)
	url2 := extractURL(cfg2)
	if url1 == url2 {
		t.Fatalf("overlapping turns must not share the same mux URL: %q", url1)
	}

	// Turn 1's URL still executes with task-1 (never clobbered by turn 2).
	reqBody := `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"triage_a1b2__summarize","arguments":{}}}`
	resp1, err := http.Post(url1, "application/json", strings.NewReader(reqBody))
	if err != nil {
		t.Fatalf("POST turn 1: %v", err)
	}
	resp1.Body.Close()
	if resp1.StatusCode != http.StatusOK || lastTaskID.Load() != "task-1" {
		t.Fatalf("turn 1 call status=%d taskID=%v, want 200/task-1", resp1.StatusCode, lastTaskID.Load())
	}

	// Turn 2's ephemeral URL executes with task-2.
	resp2, err := http.Post(url2, "application/json", strings.NewReader(reqBody))
	if err != nil {
		t.Fatalf("POST turn 2: %v", err)
	}
	resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK || lastTaskID.Load() != "task-2" {
		t.Fatalf("turn 2 call status=%d taskID=%v, want 200/task-2", resp2.StatusCode, lastTaskID.Load())
	}

	// Closing turn 2 must NOT unbind turn 1.
	cancel2()
	set2.Close()
	resp1After, err := http.Post(url1, "application/json", strings.NewReader(reqBody))
	if err != nil {
		t.Fatalf("POST turn 1 after turn 2 close: %v", err)
	}
	resp1After.Body.Close()
	if resp1After.StatusCode != http.StatusOK || lastTaskID.Load() != "task-1" {
		t.Fatalf("turn 1 broken after turn 2 close: status=%d taskID=%v", resp1After.StatusCode, lastTaskID.Load())
	}
}
