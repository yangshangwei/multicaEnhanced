package handler

import (
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/multica-ai/multica/server/internal/analytics"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/featureflags"
)

type AppConfig struct {
	ManagedInstallationSupported bool   `json:"managed_installation_supported"`
	DeploymentID                 string `json:"deployment_id,omitempty"`
	PlatformAdminAvailable       bool   `json:"platform_admin_available"`
	AuthMode                     string `json:"auth_mode"`
	PasswordAuthAvailable        bool   `json:"password_auth_available"`
	PasswordSignupAvailable      bool   `json:"password_signup_available"`
	// PasswordRememberMeSupported tells clients that POST /auth/login accepts
	// the optional `remember_me` boolean to select persistent vs. short sessions.
	// Older servers run DisallowUnknownFields on /auth/login and would return 400
	// if sent `remember_me`, so clients must omit it unless this flag is true.
	PasswordRememberMeSupported bool   `json:"password_remember_me_supported,omitempty"`
	AccountBindingAvailable     bool   `json:"account_binding_available"`
	CdnDomain                   string `json:"cdn_domain"`
	// CdnSigned tells clients that the CDN domain above serves PRIVATE
	// content through time-bounded signed URLs (CloudFront signing is
	// enabled). When true, a raw storage URL on the CDN domain is NOT
	// publicly fetchable — renderers must not pick it as a native
	// <img>/<video> source and should fall back to the per-attachment
	// API endpoint or a freshly signed download_url instead (MUL-3254).
	// Omitted when false so older clients see the previous shape.
	CdnSigned bool `json:"cdn_signed,omitempty"`
	// Public auth config consumed by the web app at runtime so self-hosted
	// deployments do not need to rebuild the frontend image when operators
	// toggle signup or wire Google OAuth.
	AllowSignup    bool   `json:"allow_signup"`
	GoogleClientID string `json:"google_client_id,omitempty"`
	// WorkspaceCreationDisabled mirrors the server-side
	// DISABLE_WORKSPACE_CREATION env var so the UI can hide every
	// "Create workspace" affordance on self-hosted instances. Omitted
	// from the JSON when false to keep responses identical to the
	// previous shape for the common managed-cloud case (#3433).
	WorkspaceCreationDisabled bool `json:"workspace_creation_disabled,omitempty"`
	// Public daemon setup config consumed by the web app at runtime so
	// self-hosted instances can show `multica setup self-host` commands
	// with the operator's own domains instead of Multica Cloud defaults.
	DaemonServerURL string `json:"daemon_server_url,omitempty"`
	DaemonAppURL    string `json:"daemon_app_url,omitempty"`
	// CliInstallCommand lets self-hosted operators publish the command their
	// users should run to install the CLI from an internal artifact mirror.
	// It is intentionally a complete command because air-gapped deployments
	// may distribute a tarball, a package-manager command, or an internal
	// installer script.
	CliInstallCommand string `json:"cli_install_command,omitempty"`
	// CliInstallCommands contains public, operator-supplied commands for each
	// target OS. Never populate these commands with credentials or user data.
	CliInstallCommands map[string]string `json:"cli_install_commands,omitempty"`
	// DesktopDownloadURL is the operator's desktop download page, typically
	// the standalone desktop-updates service at `/desktop/`. Web entry points
	// link there and hide themselves when it is omitted, so an unconfigured
	// deployment never shows a download link that leads nowhere.
	DesktopDownloadURL string `json:"desktop_download_url,omitempty"`

	// MessagingIntegrationsEnabled is the deployment policy for external
	// messaging providers. Emit this field even when false so clients can
	// distinguish a disabled deployment from an older server.
	MessagingIntegrationsEnabled bool `json:"messaging_integrations_enabled"`

	// VCSIntegrationAvailable mirrors the MULTICA_VCS_INTEGRATION_ENABLED
	// deployment switch so the Settings UI can hide the whole self-hosted Git
	// provider section on deployments where it is off (the managed cloud),
	// instead of rendering it and surfacing an operator-only "missing
	// MULTICA_VCS_SECRET_KEY" hint a cloud user cannot resolve. Omitted when
	// false so the managed-cloud response keeps its previous shape; the UI
	// defaults absent to false (hidden).
	VCSIntegrationAvailable bool `json:"vcs_integration_available,omitempty"`

	// PostHog public config for the frontend. The key is the same Project
	// API Key the backend uses; returning it here (instead of baking it
	// into the frontend bundle via NEXT_PUBLIC_*) means self-hosted
	// instances — whose server returns an empty key — automatically
	// disable frontend event shipping too.
	PosthogKey           string `json:"posthog_key"`
	PosthogHost          string `json:"posthog_host"`
	AnalyticsEnvironment string `json:"analytics_environment"`

	// FeatureFlags exposes only frontend-safe boolean decisions. Do not dump
	// raw rules here: /api/config is public and may be called anonymously.
	FeatureFlags map[string]bool `json:"feature_flags,omitempty"`

	// LocalWorktreeSupported tells clients this server understands
	// local_directory `execution_mode` and enforces the worktree capability
	// gate when a resource is saved.
	//
	// Load-bearing for CLIENTS, not for this server. Releases before v0.4.25
	// unmarshalled the ref into a struct without the field and re-marshalled
	// it, so `execution_mode: "worktree"` was silently DROPPED and answered
	// 201 — the resource then ran in_place, editing the working copy the user
	// asked to isolate, with no gate anywhere to catch it. A new client cannot
	// tell that from success, so it has to ask first, and absent has to read as
	// "cannot honour it": every release that drops the field also omits this
	// one. Releases between that fix and this signal do gate the save but say
	// nothing, so they are treated the same way — the client cannot distinguish
	// them, and only one of the two guesses is safe.
	LocalWorktreeSupported bool `json:"local_worktree_supported"`

	// AgentConversationStartersSupported tells independently deployed clients
	// that agent create/update persists conversation_starters. Older handlers
	// ignored the unknown JSON field and still returned success, so clients
	// must fail closed when this declaration is absent.
	AgentConversationStartersSupported bool `json:"agent_conversation_starters_supported"`

	// DeviceAuthAvailable tells a client this deployment will mint a session
	// from a device id alone (POST /auth/device), so a desktop app with no
	// stored token can boot straight into the workspace instead of rendering
	// the login page. Omitted when false so the managed cloud and every
	// deployment with the switch off keep their previous response shape, and
	// absent MUST read as false on the client: guessing "available" would
	// replace a working login page with a request that can only 403.
	DeviceAuthAvailable bool `json:"device_auth_available,omitempty"`

	// ServerVersion is the running API build version, so self-hosted
	// operators can confirm what's deployed and include it in bug reports.
	// Only emitted on self-hosted deployments — omitted on the managed cloud,
	// which is continuously deployed so its users can't act on the version —
	// and empty for dev builds that aren't stamped via -X main.version.
	ServerVersion string `json:"server_version,omitempty"`

	// AIAssist exposes whether server-side LLM is configured along with the
	// platform data-boundary policy for desktop local/external providers.
	AIAssist *AIAssistPublicConfig `json:"ai_assist,omitempty"`

	// LegacyCollabKnowledgeAutomationEnabled reports whether the legacy
	// collaboration post-acceptance project knowledge automation UI/worker is
	// enabled. Omitted when false so clients hide the retired settings panel.
	LegacyCollabKnowledgeAutomationEnabled bool `json:"legacy_collab_knowledge_automation_enabled,omitempty"`
}

// GetConfig is mounted on the public (unauthenticated) route group because
// the web app calls it before login to decide whether to render the Google
// sign-in button and signup UI. Only add fields here that are safe to expose
// to anonymous callers — never user- or tenant-scoped data.
func (h *Handler) GetConfig(w http.ResponseWriter, r *http.Request) {
	config := AppConfig{
		ManagedInstallationSupported: auth.PasswordMode() && h.cfg.ManagedInstallationsEnabled && h.cfg.DeploymentID != "",
		DeploymentID:                 h.cfg.DeploymentID,
		PlatformAdminAvailable:       auth.PasswordMode() && h.cfg.PlatformAdminEnabled,
		// A property of this build, not of the deployment: if this code is
		// running, the save gate is running with it.
		LocalWorktreeSupported:             true,
		AgentConversationStartersSupported: true,
		AllowSignup:                        os.Getenv("ALLOW_SIGNUP") != "false",
		GoogleClientID:                     os.Getenv("GOOGLE_CLIENT_ID"),
		WorkspaceCreationDisabled:          os.Getenv("DISABLE_WORKSPACE_CREATION") == "true",
	}
	if h.Storage != nil {
		config.CdnDomain = h.Storage.CdnDomain()
	}
	config.CdnSigned = h.CFSigner != nil
	config.DaemonServerURL, config.DaemonAppURL = daemonSetupURLsFromEnv()
	config.CliInstallCommand = strings.TrimSpace(os.Getenv("MULTICA_CLI_INSTALL_COMMAND"))
	for _, platform := range []string{"windows", "macos", "linux"} {
		if command := strings.TrimSpace(os.Getenv("MULTICA_CLI_INSTALL_COMMAND_" + strings.ToUpper(platform))); command != "" {
			if config.CliInstallCommands == nil {
				config.CliInstallCommands = make(map[string]string)
			}
			config.CliInstallCommands[platform] = command
		}
	}
	config.DesktopDownloadURL = DesktopDownloadURLFromEnv()
	config.MessagingIntegrationsEnabled = !h.cfg.MessagingIntegrationsDisabled
	config.VCSIntegrationAvailable = h.cfg.VCSIntegrationEnabled
	config.AuthMode = "legacy"
	config.DeviceAuthAvailable = h.cfg.DeviceAuthEnabled
	if auth.PasswordMode() {
		config.AuthMode = "password"
		config.PasswordAuthAvailable = true
		config.PasswordSignupAvailable = h.cfg.AllowSignup
		config.PasswordRememberMeSupported = true
		config.DeviceAuthAvailable = false
		config.GoogleClientID = ""
		cutoff, deadline, err := auth.PasswordMigrationWindow()
		config.AccountBindingAvailable = err == nil && !cutoff.IsZero() && time.Now().Before(deadline)
	}
	config.FeatureFlags = featureflags.EvaluateFrontendPublicFlags(r.Context(), h.FeatureFlags)
	// Only surface the build version on self-hosted deployments. The managed
	// cloud is continuously deployed and its users can't choose the build, so
	// the Help popover's version row would just be noise there (MUL-4108).
	if !isOfficialCloudDeployment() {
		config.ServerVersion = h.cfg.ServerVersion
	}

	// Re-read from env on every request so operators can rotate keys via
	// secret refresh without a server restart.
	if v := os.Getenv("ANALYTICS_DISABLED"); v != "true" && v != "1" {
		config.PosthogKey = os.Getenv("POSTHOG_API_KEY")
		config.PosthogHost = os.Getenv("POSTHOG_HOST")
		config.AnalyticsEnvironment = analytics.EnvironmentFromEnv()
		if config.PosthogHost == "" && config.PosthogKey != "" {
			config.PosthogHost = "https://us.i.posthog.com"
		}
	}

	config.AIAssist = h.publicAIAssistConfig()
	config.LegacyCollabKnowledgeAutomationEnabled = h.cfg.LegacyCollabKnowledgeAutomationEnabled
	writeJSON(w, http.StatusOK, config)
}

func daemonSetupURLsFromEnv() (string, string) {
	serverURL := normalizePublicURL(os.Getenv("MULTICA_DAEMON_SERVER_URL"))
	if serverURL == "" {
		serverURL = normalizePublicURL(os.Getenv("MULTICA_PUBLIC_URL"))
	}
	appURL := resolveFrontendAppURL()
	if appURL == "" {
		// Preserve partial self-host configuration so clients can request the
		// missing app URL instead of offering a managed-cloud setup command.
		return serverURL, ""
	}

	if serverURL == "" {
		serverURL = appURL
	}
	if isOfficialCloudDaemonConfig(appURL) {
		return "", ""
	}
	return serverURL, appURL
}

// resolveFrontendAppURL returns the operator-configured frontend origin
// (MULTICA_APP_URL, falling back to FRONTEND_ORIGIN), normalized. Shared by
// the daemon-setup URLs and the managed-cloud detection so both read the same
// signal.
func resolveFrontendAppURL() string {
	appURL := normalizePublicURL(os.Getenv("MULTICA_APP_URL"))
	if appURL == "" {
		appURL = normalizePublicURL(os.Getenv("FRONTEND_ORIGIN"))
	}
	return appURL
}

// DesktopDownloadURLFromEnv returns MULTICA_DESKTOP_DOWNLOAD_URL when it is an
// absolute http(s) URL without credentials whose host browsers parse the same
// way, and "" otherwise. The value is rendered as a link for anonymous
// visitors, so anything else is dropped rather than passed through; the
// server warns about that once at startup.
func DesktopDownloadURLFromEnv() string {
	raw := strings.TrimSpace(os.Getenv("MULTICA_DESKTOP_DOWNLOAD_URL"))
	if raw == "" {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || !isBrowserSafeHost(u.Hostname()) {
		return ""
	}
	if port := u.Port(); port != "" {
		if n, err := strconv.Atoi(port); err != nil || n > 65535 {
			return ""
		}
	}
	return raw
}

// isBrowserSafeHost accepts an IP literal or an ASCII host name. Go's URL
// parser is looser than the browser's: it keeps hosts such as 10.10.10.256,
// 1.2.3.4.5 or ho<st that the web client's URL parsing rejects, which would
// hide the link with no server-side warning. A name whose last label is
// numeric is one browsers reinterpret as IPv4, so it must be a valid
// dotted-quad. IDN hosts are not supported.
func isBrowserSafeHost(host string) bool {
	if host == "" {
		return false
	}
	if strings.Contains(host, ":") {
		return net.ParseIP(host) != nil
	}
	labels := strings.Split(strings.TrimSuffix(host, "."), ".")
	for _, label := range labels {
		if label == "" || strings.HasPrefix(strings.ToLower(label), "xn--") {
			return false
		}
		for _, r := range label {
			if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_') {
				return false
			}
		}
	}
	if labelIsNumber(labels[len(labels)-1]) {
		ip := net.ParseIP(host)
		return ip != nil && ip.To4() != nil
	}
	return true
}

// labelIsNumber mirrors the URL Standard's "ends in a number" test for one
// label: all decimal digits, or 0x followed by hex digits.
func labelIsNumber(label string) bool {
	digits, hex := strings.ToLower(label), false
	if strings.HasPrefix(digits, "0x") {
		digits, hex = digits[2:], true
	}
	for _, r := range digits {
		if !(r >= '0' && r <= '9' || hex && r >= 'a' && r <= 'f') {
			return false
		}
	}
	return hex || digits != ""
}

func normalizePublicURL(raw string) string {
	return strings.TrimRight(strings.TrimSpace(raw), "/")
}

// isOfficialCloudDaemonConfig reports whether this deployment is the official
// Multica Cloud, identified by its frontend host alone (multica.ai). The
// daemon setup for the managed cloud is always
// `multica setup` (which hardcodes api.multica.ai), so the per-deployment URLs
// must be omitted from /api/config even when MULTICA_PUBLIC_URL is unset or
// misconfigured. Previously this also required serverURL==api.multica.ai, so a
// cloud deployment that forgot MULTICA_PUBLIC_URL fell through and emitted a
// `setup self-host --server-url https://multica.ai` command — pointing the
// daemon's backend at the frontend (no /health, no WebSocket proxy).
func isOfficialCloudDaemonConfig(appURL string) bool {
	return urlHostEquals(appURL, "multica.ai")
}

// isOfficialCloudDeployment reports whether this server is the official Multica
// Cloud, reusing the same frontend-host signal as the daemon setup (multica.ai).
// Managed-cloud-only behavior — such as suppressing the Help popover's
// server-version row, which only matters to self-hosted operators — is gated on
// this.
func isOfficialCloudDeployment() bool {
	return isOfficialCloudDaemonConfig(resolveFrontendAppURL())
}

func urlHostEquals(raw, want string) bool {
	host := canonicalURLHost(raw)
	if host == "" {
		return false
	}
	want = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(want)), ".")
	return host == want
}

func canonicalURLHost(raw string) string {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	host := u.Hostname()
	if host == "" && !strings.Contains(raw, "://") {
		u, err = url.Parse("https://" + raw)
		if err != nil {
			return ""
		}
		host = u.Hostname()
	}
	return strings.TrimSuffix(strings.ToLower(host), ".")
}
