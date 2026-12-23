package execenv

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"time"
)

const reuseFingerprintFile = ".multica_reuse_fingerprint.json"

type reuseFingerprintRecord struct {
	Fingerprint        string `json:"fingerprint"`
	ClaudeSettingsPath string `json:"claude_settings_path,omitempty"`
	CodexHome          string `json:"codex_home,omitempty"`
}

type reuseFingerprintInput struct {
	Provider                   string                  `json:"provider"`
	Profile                    string                  `json:"profile,omitempty"`
	AgentID                    string                  `json:"agent_id"`
	IssueID                    string                  `json:"issue_id"`
	ChatSessionID              string                  `json:"chat_session_id"`
	IssueContext               string                  `json:"issue_context"`
	AgentSkills                []SkillContextForEnv    `json:"agent_skills"`
	DisabledRuntimeSkills      []RuntimeSkillRefForEnv `json:"disabled_runtime_skills"`
	IsolateLocalClaudeSettings bool                    `json:"isolate_local_claude_settings"`
	ProjectID                  string                  `json:"project_id"`
	ProjectTitle               string                  `json:"project_title"`
	ProjectDescription         string                  `json:"project_description"`
	ProjectResources           []ProjectResourceForEnv `json:"project_resources"`
	Repos                      []RepoContextForEnv     `json:"repos"`
	CodexVersion               string                  `json:"codex_version,omitempty"`
	CodexCustomArgs            []string                `json:"codex_custom_args,omitempty"`
	CodexSourceConfigSig       string                  `json:"codex_source_config_sig,omitempty"`
	ClaudeSourceSettingsSig    string                  `json:"claude_source_settings_sig,omitempty"`
}

func supportsFastReuse(provider string, localDirectory bool) bool {
	if localDirectory {
		return false
	}
	return provider == "claude" || provider == "codex"
}

func fileStatSignature(path string) string {
	info, err := os.Stat(path)
	if err != nil {
		return "absent"
	}
	return info.ModTime().UTC().Format(time.RFC3339Nano) + ":" + strconv.FormatInt(info.Size(), 10)
}

func codexSourceConfigSignature() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ""
	}
	cfgSig := fileStatSignature(filepath.Join(home, ".codex", "config.toml"))
	authSig := fileStatSignature(filepath.Join(home, ".codex", "auth.json"))
	return cfgSig + "|" + authSig
}

func claudeSourceSettingsSignature() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return fileStatSignature(filepath.Join(home, ".claude", "settings.json"))
}

func computeReuseFingerprint(provider, profile, codexVersion string, codexCustomArgs []string, task TaskContextForEnv) (string, error) {
	input := reuseFingerprintInput{
		Provider:                   provider,
		Profile:                    profile,
		AgentID:                    task.AgentID,
		IssueID:                    task.IssueID,
		ChatSessionID:              task.ChatSessionID,
		IssueContext:               renderIssueContext(provider, task),
		AgentSkills:                task.AgentSkills,
		DisabledRuntimeSkills:      task.DisabledRuntimeSkills,
		IsolateLocalClaudeSettings: task.IsolateLocalClaudeSettings,
		ProjectID:                  task.ProjectID,
		ProjectTitle:               task.ProjectTitle,
		ProjectDescription:         task.ProjectDescription,
		ProjectResources:           task.ProjectResources,
		Repos:                      task.Repos,
	}
	if provider == "codex" {
		input.CodexVersion = codexVersion
		input.CodexCustomArgs = codexCustomArgs
		input.CodexSourceConfigSig = codexSourceConfigSignature()
	}
	if provider == "claude" && task.IsolateLocalClaudeSettings {
		input.ClaudeSourceSettingsSig = claudeSourceSettingsSignature()
	}
	raw, err := json.Marshal(input)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:]), nil
}

func writeReuseFingerprint(env *Environment, provider, profile, codexVersion string, codexCustomArgs []string, task TaskContextForEnv, logger *slog.Logger) {
	if env == nil || env.RootDir == "" || !supportsFastReuse(provider, env.LocalDirectory) {
		return
	}
	fp, err := computeReuseFingerprint(provider, profile, codexVersion, codexCustomArgs, task)
	if err != nil {
		if logger != nil {
			logger.Debug("execenv: compute reuse fingerprint failed", "error", err)
		}
		return
	}
	rec := reuseFingerprintRecord{
		Fingerprint:        fp,
		ClaudeSettingsPath: env.ClaudeSettingsPath,
		CodexHome:          env.CodexHome,
	}
	data, err := json.Marshal(rec)
	if err != nil {
		return
	}
	path := filepath.Join(env.RootDir, reuseFingerprintFile)
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return
	}
	_ = os.Rename(tmp, path)
}

// TryFastReuse attempts an in-process zero-rewrite reuse for controlled
// daemon-managed Claude/Codex environments whose skills, context files,
// settings, and Codex home inputs are byte-identical to the prior run.
// Returns nil on any mismatch or missing artifact so callers fall back to the
// full isolated Reuse path.
func TryFastReuse(params ReuseParams, logger *slog.Logger) *Environment {
	if !supportsFastReuse(params.Provider, params.LocalDirectory) || params.WorkDir == "" {
		return nil
	}
	if info, err := os.Stat(params.WorkDir); err != nil || !info.IsDir() {
		return nil
	}
	rootDir := filepath.Dir(params.WorkDir)
	if rootDir == "" || rootDir == "." {
		return nil
	}
	data, err := os.ReadFile(filepath.Join(rootDir, reuseFingerprintFile))
	if err != nil {
		return nil
	}
	var rec reuseFingerprintRecord
	if err := json.Unmarshal(data, &rec); err != nil || rec.Fingerprint == "" {
		return nil
	}
	want, err := computeReuseFingerprint(params.Provider, params.Profile, params.CodexVersion, params.CodexCustomArgs, params.Task)
	if err != nil || want != rec.Fingerprint {
		return nil
	}
	multicaConfigRoot := filepath.Join(rootDir, "multica-config")
	if info, err := os.Stat(multicaConfigRoot); err != nil || !info.IsDir() {
		return nil
	}
	if rec.ClaudeSettingsPath != "" {
		if info, err := os.Stat(rec.ClaudeSettingsPath); err != nil || info.IsDir() {
			return nil
		}
	}
	if params.Provider == "codex" {
		if rec.CodexHome == "" {
			return nil
		}
		if info, err := os.Stat(rec.CodexHome); err != nil || !info.IsDir() {
			return nil
		}
		// Only fast-reuse when sessions is already a real task-local directory;
		// symlinked stores fall back to Reuse so linkCodexSessionsToStore runs.
		sessionsInfo, err := os.Lstat(filepath.Join(rec.CodexHome, "sessions"))
		if err != nil || sessionsInfo.Mode()&os.ModeSymlink != 0 || !sessionsInfo.IsDir() {
			return nil
		}
	}
	if params.WorkspacesRoot != "" {
		_ = EnsureWorkspacesRootMarker(params.WorkspacesRoot)
	}
	if logger != nil {
		logger.Debug("execenv: fast-reused unchanged env", "provider", params.Provider, "workdir", params.WorkDir)
	}
	return &Environment{
		RootDir:            rootDir,
		WorkDir:            params.WorkDir,
		LocalDirectory:     false,
		MulticaConfigRoot:  multicaConfigRoot,
		CodexHome:          rec.CodexHome,
		ClaudeSettingsPath: rec.ClaudeSettingsPath,
		logger:             logger,
	}
}
