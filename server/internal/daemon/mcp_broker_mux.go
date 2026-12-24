package daemon

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/multica-ai/multica/server/pkg/remotemcp"
)

// mcpBrokerSlotKey identifies a warm-eligible agent slot that can reuse a
// stable localhost MCP mux URL across consecutive turns without changing the
// agent's LaunchFingerprint.
type mcpBrokerSlotKey struct {
	Provider        string
	RuntimeID       string
	AgentID         string
	SessionScopeKey string
}

func (k mcpBrokerSlotKey) Valid() bool {
	return k.Provider != "" && k.RuntimeID != "" && k.AgentID != "" && k.SessionScopeKey != ""
}

type mcpMuxBinding struct {
	leaseToken string
	handler    http.Handler
}

// mcpBrokerMux hosts a single daemon-owned 127.0.0.1 HTTP listener that serves
// per-turn Remote MCP and Plugin Hook MCP handlers behind stable per-warm-slot
// secret URLs.
//
// Security invariant:
//   - Slot tokens are 48 random hex chars generated once per daemon lifetime in
//     memory (never persisted to disk, never predictable by other local processes).
//   - Each turn calls Bind(path, handler) and receives a unique leaseToken, then
//     calls Unbind(path, leaseToken) on turn exit / context cancel.
//   - Any request arriving at a known slot path when no turn is actively bound
//     receives 503 Service Unavailable (fail-closed) without touching stale
//     credentials or invoking any upstream.
//   - Unknown paths receive 404 Not Found.
type mcpBrokerMux struct {
	listener net.Listener
	server   *http.Server
	addr     string
	logger   *slog.Logger

	mu         sync.RWMutex
	closed     bool
	slotTokens map[mcpBrokerSlotKey]string
	knownPaths map[string]struct{}
	bindings   map[string]mcpMuxBinding
	closeOnce  sync.Once
}

func newMCPBrokerMux(logger *slog.Logger) (*mcpBrokerMux, error) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("listen for local MCP mux: %w", err)
	}
	m := &mcpBrokerMux{
		listener:   listener,
		addr:       listener.Addr().String(),
		logger:     logger,
		slotTokens: make(map[mcpBrokerSlotKey]string),
		knownPaths: make(map[string]struct{}),
		bindings:   make(map[string]mcpMuxBinding),
	}
	m.server = &http.Server{
		Handler:           m,
		ReadHeaderTimeout: 5 * time.Second,
	}
	go func() {
		if serveErr := m.server.Serve(listener); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) && logger != nil {
			logger.Warn("local MCP mux stopped unexpectedly", "error", serveErr)
		}
	}()
	return m, nil
}

func (m *mcpBrokerMux) Addr() string {
	return m.addr
}

func (m *mcpBrokerMux) Close() {
	if m == nil {
		return
	}
	m.closeOnce.Do(func() {
		m.mu.Lock()
		m.closed = true
		m.bindings = make(map[string]mcpMuxBinding)
		m.mu.Unlock()

		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		if m.server != nil {
			_ = m.server.Shutdown(ctx)
		}
		if m.listener != nil {
			_ = m.listener.Close()
		}
	})
}

func (m *mcpBrokerMux) slotToken(slot mcpBrokerSlotKey) (string, error) {
	if !slot.Valid() {
		return randomBrokerToken()
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return "", errors.New("local MCP mux is closed")
	}
	if tok, ok := m.slotTokens[slot]; ok {
		return tok, nil
	}
	tok, err := randomBrokerToken()
	if err != nil {
		return "", err
	}
	m.slotTokens[slot] = tok
	return tok, nil
}

var errMCPMuxSlotBusy = errors.New("local MCP mux slot is already bound to an active turn")

// Bind activates handler at path for the current turn and returns a leaseToken
// that must be passed to Unbind when the turn finishes. When persistentSlot is
// true and another active turn already holds path, Bind returns
// errMCPMuxSlotBusy so the caller can fall back to an ephemeral route without
// stealing or clobbering the live turn's credentials/taskID.
func (m *mcpBrokerMux) Bind(path string, handler http.Handler, persistentSlot bool) (string, error) {
	leaseToken, err := randomBrokerToken()
	if err != nil {
		return "", err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return "", errors.New("local MCP mux is closed")
	}
	if persistentSlot {
		if _, active := m.bindings[path]; active {
			return "", errMCPMuxSlotBusy
		}
		m.knownPaths[path] = struct{}{}
	}
	m.bindings[path] = mcpMuxBinding{
		leaseToken: leaseToken,
		handler:    handler,
	}
	return leaseToken, nil
}

// Unbind clears the active binding at path only if it still matches leaseToken.
func (m *mcpBrokerMux) Unbind(path, leaseToken string) {
	if m == nil || path == "" {
		return
	}
	m.mu.Lock()
	if cur, ok := m.bindings[path]; ok && cur.leaseToken == leaseToken {
		delete(m.bindings, path)
	}
	m.mu.Unlock()
}

func (m *mcpBrokerMux) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	m.mu.RLock()
	binding, bound := m.bindings[r.URL.Path]
	_, known := m.knownPaths[r.URL.Path]
	m.mu.RUnlock()

	if !bound {
		if known {
			http.Error(w, "MCP turn is not active", http.StatusServiceUnavailable)
			return
		}
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	binding.handler.ServeHTTP(w, r)
}

func (d *Daemon) ensureMCPMux() (*mcpBrokerMux, error) {
	d.mcpMuxMu.Lock()
	defer d.mcpMuxMu.Unlock()
	if d.mcpMux != nil {
		return d.mcpMux, nil
	}
	mux, err := newMCPBrokerMux(d.logger)
	if err != nil {
		return nil, err
	}
	d.mcpMux = mux
	return mux, nil
}

func (d *Daemon) closeMCPMux() {
	d.mcpMuxMu.Lock()
	mux := d.mcpMux
	d.mcpMux = nil
	d.mcpMuxMu.Unlock()
	if mux != nil {
		mux.Close()
	}
}

// computeTaskMCPSchemaDigest computes a deterministic digest of the task's
// dynamic Remote MCP approved tools/config and Plugin Hook tools. When
// warm-eligible tasks reuse stable localhost mux URLs, this digest enters
// LaunchFingerprint so any tool/schema/description/config revision change
// cleanly replaces the warm process.
func computeTaskMCPSchemaDigest(connections []remotemcp.Connection, hookTools []PluginHookTool) string {
	if len(connections) == 0 && len(hookTools) == 0 {
		return ""
	}
	type remoteToolDigest struct {
		Name         string `json:"name"`
		Description  string `json:"description,omitempty"`
		SchemaDigest string `json:"schema_digest"`
		Risk         string `json:"risk,omitempty"`
	}
	type remoteConnDigest struct {
		ServerName           string             `json:"server_name"`
		InstallationID       string             `json:"installation_id,omitempty"`
		ContributionID       string             `json:"contribution_id"`
		ContributionKey      string             `json:"contribution_key"`
		ConfigID             string             `json:"config_id,omitempty"`
		ConfigRevision       int64              `json:"config_revision,omitempty"`
		Endpoint             string             `json:"endpoint"`
		PublicConfig         string             `json:"public_config,omitempty"`
		Transport            string             `json:"transport,omitempty"`
		ProtocolVersions     []string           `json:"protocol_versions,omitempty"`
		EndpointAllowedHosts []string           `json:"endpoint_allowed_hosts,omitempty"`
		CredentialHeader     string             `json:"credential_header,omitempty"`
		ToolSchemaDigest     string             `json:"tool_schema_digest,omitempty"`
		ApprovedTools        []remoteToolDigest `json:"approved_tools,omitempty"`
	}
	type hookToolDigest struct {
		InstallationID string `json:"installation_id"`
		HookKey        string `json:"hook_key"`
		Name           string `json:"name"`
		Description    string `json:"description"`
		InputSchema    string `json:"input_schema,omitempty"`
	}

	conns := make([]remoteConnDigest, 0, len(connections))
	for _, c := range connections {
		tools := make([]remoteToolDigest, 0, len(c.ApprovedTools))
		for _, t := range c.ApprovedTools {
			tools = append(tools, remoteToolDigest{
				Name:         t.Name,
				Description:  t.Description,
				SchemaDigest: t.SchemaDigest,
				Risk:         t.Risk,
			})
		}
		sort.Slice(tools, func(i, j int) bool {
			if tools[i].Name != tools[j].Name {
				return tools[i].Name < tools[j].Name
			}
			if tools[i].SchemaDigest != tools[j].SchemaDigest {
				return tools[i].SchemaDigest < tools[j].SchemaDigest
			}
			return tools[i].Description < tools[j].Description
		})
		versions := append([]string(nil), c.ProtocolVersions...)
		sort.Strings(versions)
		allowedHosts := append([]string(nil), c.EndpointAllowedHosts...)
		sort.Strings(allowedHosts)
		conns = append(conns, remoteConnDigest{
			ServerName:           remoteMCPServerName(c),
			InstallationID:       c.InstallationID,
			ContributionID:       c.ContributionID,
			ContributionKey:      c.ContributionKey,
			ConfigID:             c.ConfigID,
			ConfigRevision:       c.ConfigRevision,
			Endpoint:             c.Endpoint,
			PublicConfig:         strings.TrimSpace(string(c.PublicConfig)),
			Transport:            c.Transport,
			ProtocolVersions:     versions,
			EndpointAllowedHosts: allowedHosts,
			CredentialHeader:     c.CredentialHeader,
			ToolSchemaDigest:     c.ToolSchemaDigest,
			ApprovedTools:        tools,
		})
	}
	sort.Slice(conns, func(i, j int) bool {
		if conns[i].ServerName != conns[j].ServerName {
			return conns[i].ServerName < conns[j].ServerName
		}
		return conns[i].ContributionID < conns[j].ContributionID
	})

	hooks := make([]hookToolDigest, 0, len(hookTools))
	for _, h := range hookTools {
		hooks = append(hooks, hookToolDigest{
			InstallationID: h.InstallationID,
			HookKey:        h.HookKey,
			Name:           h.Name,
			Description:    h.Description,
			InputSchema:    strings.TrimSpace(string(h.InputSchema)),
		})
	}
	sort.Slice(hooks, func(i, j int) bool {
		if hooks[i].Name != hooks[j].Name {
			return hooks[i].Name < hooks[j].Name
		}
		if hooks[i].InstallationID != hooks[j].InstallationID {
			return hooks[i].InstallationID < hooks[j].InstallationID
		}
		return hooks[i].HookKey < hooks[j].HookKey
	})

	payload := struct {
		Remote []remoteConnDigest `json:"remote,omitempty"`
		Hooks  []hookToolDigest   `json:"hooks,omitempty"`
	}{
		Remote: conns,
		Hooks:  hooks,
	}
	raw, _ := json.Marshal(payload)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}
