package agent

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// DefaultWarmPoolMaxSlots bounds how many warm CLI subprocesses a daemon
	// keeps alive simultaneously. Six slots accommodate a full AI squad
	// (leader + up to 5 concurrent/rotating worker roles) without evicting the
	// parked leader process between coordination turns.
	DefaultWarmPoolMaxSlots = 6

	// DefaultWarmPoolIdleTTL is how long an idle warm CLI subprocess stays in
	// the pool before being terminated automatically.
	DefaultWarmPoolIdleTTL = 10 * time.Minute

	warmPoolMaxSlotsEnv = "MULTICA_WARM_POOL_MAX_SLOTS"
	warmPoolIdleTTLEnv  = "MULTICA_WARM_POOL_IDLE_TTL"
)

// WarmPoolKey uniquely identifies a reusable warm agent subprocess. Any change
// to provider, runtime, agent, session scope, workdir, or launch configuration
// produces a distinct key so stale configuration is never reused.
type WarmPoolKey struct {
	Provider          string
	RuntimeID         string
	AgentID           string
	SessionScopeKey   string
	WorkDir           string
	LaunchFingerprint string
}

type warmHandle interface {
	Alive() bool
	SessionID() string
	Close()
}

type warmPoolEntry struct {
	key        WarmPoolKey
	handle     warmHandle
	lastUsedAt time.Time
	timer      *time.Timer
}

// WarmPool manages session-scoped warm agent subprocesses (Claude / Codex)
// using bounded LRU eviction and idle TTL reaping.
type WarmPool struct {
	maxSlots int
	idleTTL  time.Duration
	logger   *slog.Logger

	mu      sync.Mutex
	closed  bool
	entries map[WarmPoolKey]*warmPoolEntry
}

// NewWarmPool creates a warm process pool with explicit capacity and idle TTL.
// maxSlots <= 0 disables pooling (Release closes handles immediately).
func NewWarmPool(maxSlots int, idleTTL time.Duration, logger *slog.Logger) *WarmPool {
	if logger == nil {
		logger = slog.Default()
	}
	return &WarmPool{
		maxSlots: maxSlots,
		idleTTL:  idleTTL,
		logger:   logger,
		entries:  make(map[WarmPoolKey]*warmPoolEntry),
	}
}

// NewWarmPoolFromEnv creates a warm process pool configured from
// MULTICA_WARM_POOL_MAX_SLOTS (default 6, 0 disables) and
// MULTICA_WARM_POOL_IDLE_TTL (default 10m).
func NewWarmPoolFromEnv(logger *slog.Logger) *WarmPool {
	maxSlots := DefaultWarmPoolMaxSlots
	if raw := strings.TrimSpace(os.Getenv(warmPoolMaxSlotsEnv)); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
			maxSlots = n
		}
	}
	idleTTL := DefaultWarmPoolIdleTTL
	if raw := strings.TrimSpace(os.Getenv(warmPoolIdleTTLEnv)); raw != "" {
		if d, err := time.ParseDuration(raw); err == nil && d >= 0 {
			idleTTL = d
		}
	}
	return NewWarmPool(maxSlots, idleTTL, logger)
}

// Enabled reports whether the pool can retain warm handles.
func (p *WarmPool) Enabled() bool {
	return p != nil && p.maxSlots > 0
}

// Acquire takes exclusive ownership of a live warm handle matching key, or
// returns nil if none is available.
func (p *WarmPool) Acquire(key WarmPoolKey) warmHandle {
	if !p.Enabled() {
		return nil
	}
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return nil
	}
	entry, ok := p.entries[key]
	if !ok {
		p.mu.Unlock()
		return nil
	}
	delete(p.entries, key)
	if entry.timer != nil {
		entry.timer.Stop()
	}
	p.mu.Unlock()

	if !entry.handle.Alive() {
		entry.handle.Close()
		return nil
	}
	return entry.handle
}

// Evict removes and closes any warm handle currently parked under key.
func (p *WarmPool) Evict(key WarmPoolKey) {
	if p == nil {
		return
	}
	p.mu.Lock()
	entry, ok := p.entries[key]
	if ok {
		delete(p.entries, key)
		if entry.timer != nil {
			entry.timer.Stop()
		}
	}
	p.mu.Unlock()
	if ok {
		entry.handle.Close()
	}
}

// Release parks a live handle back into the pool, evicting the least-recently
// used handle when the pool is at capacity. Handles that are dead, or released
// to a disabled/closed pool, are closed immediately.
func (p *WarmPool) Release(key WarmPoolKey, handle warmHandle) {
	if handle == nil {
		return
	}
	if !p.Enabled() || !handle.Alive() {
		handle.Close()
		return
	}

	var toClose []warmHandle
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		handle.Close()
		return
	}
	if existing, ok := p.entries[key]; ok {
		delete(p.entries, key)
		if existing.timer != nil {
			existing.timer.Stop()
		}
		toClose = append(toClose, existing.handle)
	}
	for len(p.entries) >= p.maxSlots {
		var oldestKey WarmPoolKey
		var oldest *warmPoolEntry
		for k, e := range p.entries {
			if oldest == nil || e.lastUsedAt.Before(oldest.lastUsedAt) {
				oldestKey = k
				oldest = e
			}
		}
		if oldest == nil {
			break
		}
		delete(p.entries, oldestKey)
		if oldest.timer != nil {
			oldest.timer.Stop()
		}
		toClose = append(toClose, oldest.handle)
	}

	entry := &warmPoolEntry{
		key:        key,
		handle:     handle,
		lastUsedAt: time.Now(),
	}
	if p.idleTTL > 0 {
		entry.timer = time.AfterFunc(p.idleTTL, func() {
			p.expireEntry(key, entry)
		})
	}
	p.entries[key] = entry
	p.mu.Unlock()

	for _, h := range toClose {
		h.Close()
	}
}

func (p *WarmPool) expireEntry(key WarmPoolKey, target *warmPoolEntry) {
	p.mu.Lock()
	current, ok := p.entries[key]
	if !ok || current != target {
		p.mu.Unlock()
		return
	}
	delete(p.entries, key)
	p.mu.Unlock()

	p.logger.Debug("warm pool: expiring idle process",
		"provider", key.Provider,
		"scope", key.SessionScopeKey,
		"session_id", target.handle.SessionID(),
	)
	target.handle.Close()
}

// Len returns the number of currently parked warm handles (for diagnostics and tests).
func (p *WarmPool) Len() int {
	if p == nil {
		return 0
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.entries)
}

// Shutdown closes the pool and terminates every parked warm process.
func (p *WarmPool) Shutdown() {
	if p == nil {
		return
	}
	p.mu.Lock()
	p.closed = true
	toClose := make([]warmHandle, 0, len(p.entries))
	for k, e := range p.entries {
		if e.timer != nil {
			e.timer.Stop()
		}
		toClose = append(toClose, e.handle)
		delete(p.entries, k)
	}
	p.mu.Unlock()

	for _, h := range toClose {
		h.Close()
	}
}

// warmPerTurnEnvKeys are refreshed through MULTICA_TASK_ENV_FILE on every turn,
// so their per-turn values must NOT invalidate a warm process fingerprint.
var warmPerTurnEnvKeys = map[string]struct{}{
	"MULTICA_TOKEN":                       {},
	"MULTICA_TASK_ID":                     {},
	"MULTICA_ISSUE_ID":                    {},
	"MULTICA_TASK_SLOT":                   {},
	"MULTICA_QUICK_CREATE_TASK_ID":        {},
	"MULTICA_QUICK_CREATE_ATTACHMENT_IDS": {},
	"MULTICA_AUTOPILOT_RUN_ID":            {},
	"MULTICA_AUTOPILOT_ID":                {},
	"TMPDIR":                              {},
	"TMP":                                 {},
	"TEMP":                                {},
}

// warmStrippedPerTurnEnvKeys are single-turn Multica credentials/identifiers
// that must never be baked into a long-lived warm subprocess's initial process
// environment. The multica CLI reads the active turn's values from
// MULTICA_TASK_ENV_FILE instead, while TMPDIR/TMP/TEMP remain pointed at the
// persistent env-scoped temp directory.
var warmStrippedPerTurnEnvKeys = map[string]struct{}{
	"MULTICA_TOKEN":                       {},
	"MULTICA_TASK_ID":                     {},
	"MULTICA_ISSUE_ID":                    {},
	"MULTICA_TASK_SLOT":                   {},
	"MULTICA_QUICK_CREATE_TASK_ID":        {},
	"MULTICA_QUICK_CREATE_ATTACHMENT_IDS": {},
	"MULTICA_AUTOPILOT_RUN_ID":            {},
	"MULTICA_AUTOPILOT_ID":                {},
}

func buildWarmProcessEnv(extra map[string]string) []string {
	filteredExtra := make(map[string]string, len(extra))
	for k, v := range extra {
		if _, stripped := warmStrippedPerTurnEnvKeys[k]; stripped {
			continue
		}
		filteredExtra[k] = v
	}
	base := buildEnv(filteredExtra)
	out := make([]string, 0, len(base))
	for _, kv := range base {
		k := kv
		if idx := strings.IndexByte(kv, '='); idx >= 0 {
			k = kv[:idx]
		}
		if _, stripped := warmStrippedPerTurnEnvKeys[k]; stripped {
			continue
		}
		out = append(out, kv)
	}
	return out
}

func computeWarmLaunchFingerprint(v any, env map[string]string) string {
	type stableEnvKV struct {
		K string `json:"k"`
		V string `json:"v"`
	}
	keys := make([]string, 0, len(env))
	for k := range env {
		if _, perTurn := warmPerTurnEnvKeys[k]; perTurn {
			continue
		}
		keys = append(keys, k)
	}
	sort.Strings(keys)
	stableEnv := make([]stableEnvKV, 0, len(keys))
	for _, k := range keys {
		stableEnv = append(stableEnv, stableEnvKV{K: k, V: env[k]})
	}
	payload := struct {
		Config any           `json:"config"`
		Env    []stableEnvKV `json:"env"`
	}{
		Config: v,
		Env:    stableEnv,
	}
	raw, _ := json.Marshal(payload)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}
