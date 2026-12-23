package daemon

import (
	"bytes"
	"encoding/json"
	"os"
	"strings"
)

const defaultInheritLocalConfigEnv = "MULTICA_DEFAULT_INHERIT_LOCAL_CONFIG"

var emptyManagedMcpConfig = json.RawMessage(`{"mcpServers":{}}`)

type localConfigRuntimeOptions struct {
	InheritLocalConfig *bool `json:"inherit_local_config,omitempty"`
}

// shouldInheritLocalConfig resolves whether a managed task should inherit the
// host CLI's global configuration (user-level MCP servers, Claude plugins and
// hooks). Per-agent runtime_config.inherit_local_config takes precedence; when
// omitted, the daemon defaults to isolated execution (false) unless
// MULTICA_DEFAULT_INHERIT_LOCAL_CONFIG is explicitly enabled.
func shouldInheritLocalConfig(runtimeConfig json.RawMessage) bool {
	trimmed := bytes.TrimSpace(runtimeConfig)
	if len(trimmed) > 0 && !bytes.Equal(trimmed, []byte("null")) {
		var opts localConfigRuntimeOptions
		if err := json.Unmarshal(trimmed, &opts); err == nil && opts.InheritLocalConfig != nil {
			return *opts.InheritLocalConfig
		}
	}
	rawEnv := strings.ToLower(strings.TrimSpace(os.Getenv(defaultInheritLocalConfigEnv)))
	return rawEnv == "1" || rawEnv == "true" || rawEnv == "yes"
}

// resolveEffectiveAgentMcpConfig computes the task-local MCP configuration for
// the given provider. When inheritLocal is true it preserves the legacy union
// with host CLI MCP configs; when false it skips host MCP discovery and emits
// an explicit empty managed config for providers with strict isolation flags
// (Claude --strict-mcp-config, Codex mcp_servers stripping) when no managed
// servers are configured.
func resolveEffectiveAgentMcpConfig(provider string, agentConfig json.RawMessage, inheritLocal bool) (json.RawMessage, error) {
	if inheritLocal {
		return mergeRuntimeAndAgentMcpConfig(provider, agentConfig)
	}
	trimmed := bytes.TrimSpace(agentConfig)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		if providerSupportsStrictEmptyMcpIsolation(provider) {
			return emptyManagedMcpConfig, nil
		}
		return agentConfig, nil
	}
	return agentConfig, nil
}

func providerSupportsStrictEmptyMcpIsolation(provider string) bool {
	switch provider {
	case "claude", "codex":
		return true
	default:
		return false
	}
}

func warmSessionScope(task Task) string {
	if task.ChatSessionID != "" {
		return "chat:" + task.ChatSessionID
	}
	if task.IssueID != "" {
		return "issue:" + task.IssueID
	}
	return ""
}
