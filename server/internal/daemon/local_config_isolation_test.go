package daemon

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestShouldInheritLocalConfig(t *testing.T) {
	t.Run("defaults to false when unset", func(t *testing.T) {
		t.Setenv(defaultInheritLocalConfigEnv, "")
		if shouldInheritLocalConfig(nil) {
			t.Fatal("expected isolated default (false)")
		}
		if shouldInheritLocalConfig(json.RawMessage(`{}`)) {
			t.Fatal("expected isolated default (false) for empty JSON")
		}
	})

	t.Run("env default can opt back in", func(t *testing.T) {
		t.Setenv(defaultInheritLocalConfigEnv, "true")
		if !shouldInheritLocalConfig(nil) {
			t.Fatal("expected true when env default is true")
		}
		// Explicit false on agent still overrides env default.
		if shouldInheritLocalConfig(json.RawMessage(`{"inherit_local_config":false}`)) {
			t.Fatal("expected explicit false to override env default")
		}
	})

	t.Run("explicit true on agent overrides default false", func(t *testing.T) {
		t.Setenv(defaultInheritLocalConfigEnv, "")
		if !shouldInheritLocalConfig(json.RawMessage(`{"inherit_local_config":true}`)) {
			t.Fatal("expected explicit true on agent to enable inheritance")
		}
	})
}

func TestResolveEffectiveAgentMcpConfigIsolation(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	// Seed a host ~/.claude.json MCP server that must NOT leak when isolated.
	if err := os.WriteFile(filepath.Join(home, ".claude.json"), []byte(`{"mcpServers":{"host-slow":{"command":"slow-mcp"}}}`), 0o600); err != nil {
		t.Fatal(err)
	}

	t.Run("isolated claude with null agent config emits empty strict config", func(t *testing.T) {
		got, err := resolveEffectiveAgentMcpConfig("claude", nil, false)
		if err != nil {
			t.Fatalf("resolveEffectiveAgentMcpConfig: %v", err)
		}
		if string(got) != `{"mcpServers":{}}` {
			t.Fatalf("got %s, want empty managed mcpServers", string(got))
		}
	})

	t.Run("isolated claude with managed config skips host merge", func(t *testing.T) {
		agentCfg := json.RawMessage(`{"mcpServers":{"managed":{"url":"https://example.com/mcp"}}}`)
		got, err := resolveEffectiveAgentMcpConfig("claude", agentCfg, false)
		if err != nil {
			t.Fatalf("resolveEffectiveAgentMcpConfig: %v", err)
		}
		if string(got) != string(agentCfg) {
			t.Fatalf("got %s, want %s", string(got), string(agentCfg))
		}
	})

	t.Run("isolated codex with null agent config emits empty managed config", func(t *testing.T) {
		got, err := resolveEffectiveAgentMcpConfig("codex", nil, false)
		if err != nil {
			t.Fatalf("resolveEffectiveAgentMcpConfig: %v", err)
		}
		if string(got) != `{"mcpServers":{}}` {
			t.Fatalf("got %s, want empty managed mcpServers", string(got))
		}
	})

	t.Run("inheritLocal true merges host claude MCP servers", func(t *testing.T) {
		agentCfg := json.RawMessage(`{"mcpServers":{"managed":{"url":"https://example.com/mcp"}}}`)
		got, err := resolveEffectiveAgentMcpConfig("claude", agentCfg, true)
		if err != nil {
			t.Fatalf("resolveEffectiveAgentMcpConfig: %v", err)
		}
		var parsed struct {
			McpServers map[string]any `json:"mcpServers"`
		}
		if err := json.Unmarshal(got, &parsed); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if _, ok := parsed.McpServers["host-slow"]; !ok {
			t.Fatalf("expected host-slow MCP server to be merged when inheritLocal=true, got %v", parsed.McpServers)
		}
		if _, ok := parsed.McpServers["managed"]; !ok {
			t.Fatalf("expected managed MCP server to be preserved, got %v", parsed.McpServers)
		}
	})
}
