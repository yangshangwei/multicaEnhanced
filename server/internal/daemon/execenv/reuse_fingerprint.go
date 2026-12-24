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

const (
	reuseFingerprintFile          = ".multica_reuse_fingerprint.json"
	reuseFingerprintSchemaVersion = 2
)

type reuseFingerprintRecord struct {
	Fingerprint        string `json:"fingerprint"`
	IssueContextHash   string `json:"issue_context_hash,omitempty"`
	ClaudeSettingsPath string `json:"claude_settings_path,omitempty"`
	CodexHome          string `json:"codex_home,omitempty"`
}

type reuseFingerprintInput struct {
	SchemaVersion              int                     `json:"schema_version"`
	Provider                   string                  `json:"provider"`
	Profile                    string                  `json:"profile,omitempty"`
	AgentID                    string                  `json:"agent_id"`
	IssueID                    string                  `json:"issue_id"`
	ChatSessionID              string                  `json:"chat_session_id"`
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

func computeIssueContextHash(content string) string {
	sum := sha256.Sum256([]byte(content))
	return hex.EncodeToString(sum[:])
}

func computeReuseFingerprint(provider, profile, codexVersion string, codexCustomArgs []string, task TaskContextForEnv) (string, error) {
	input := reuseFingerprintInput{
		SchemaVersion:              reuseFingerprintSchemaVersion,
		Provider:                   provider,
		Profile:                    profile,
		AgentID:                    task.AgentID,
		IssueID:                    task.IssueID,
		ChatSessionID:              task.ChatSessionID,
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

func atomicWriteFile(path string, data []byte, perm os.FileMode) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".multica-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := os.Chmod(tmpPath, perm); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}

func writeReuseFingerprintRecord(rootDir string, rec reuseFingerprintRecord) error {
	data, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	return atomicWriteFile(filepath.Join(rootDir, reuseFingerprintFile), data, 0o600)
}

func isManagedSidecarFile(rootDir, targetPath string) bool {
	m, err := readSidecarManifest(filepath.Join(rootDir, sidecarManifestFile))
	if err != nil || m == nil {
		return false
	}
	cleanTarget := filepath.Clean(targetPath)
	targetInfo, targetErr := os.Lstat(cleanTarget)
	for _, f := range m.Files {
		cleanEntry := filepath.Clean(f)
		if cleanEntry == cleanTarget {
			return true
		}
		if targetErr == nil {
			if entryInfo, err := os.Lstat(cleanEntry); err == nil && os.SameFile(entryInfo, targetInfo) {
				return true
			}
		}
	}
	return false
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
		IssueContextHash:   computeIssueContextHash(renderIssueContext(provider, task)),
		ClaudeSettingsPath: env.ClaudeSettingsPath,
		CodexHome:          env.CodexHome,
	}
	if err := writeReuseFingerprintRecord(env.RootDir, rec); err != nil && logger != nil {
		logger.Debug("execenv: write reuse fingerprint failed", "error", err)
	}
}

// TryFastReuse attempts an in-process zero-rewrite reuse for controlled
// daemon-managed Claude/Codex environments whose heavy inputs (skills,
// settings, project resources, repos, and Codex home) match the prior run.
// When only per-turn issue_context.md content changed (e.g. TriggerCommentID
// or HandoffNote), it atomically refreshes .agent_context/issue_context.md
// in-process while honoring the sidecar manifest's user-file protection.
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
	ctxDirInfo, err := os.Lstat(filepath.Join(params.WorkDir, ".agent_context"))
	if err != nil || ctxDirInfo.Mode()&os.ModeSymlink != 0 || !ctxDirInfo.IsDir() {
		return nil
	}
	issueCtxPath := filepath.Join(params.WorkDir, ".agent_context", "issue_context.md")
	if info, err := os.Lstat(issueCtxPath); err != nil || !info.Mode().IsRegular() {
		return nil
	}
	desiredIssueCtx := renderIssueContext(params.Provider, params.Task)
	desiredIssueCtxHash := computeIssueContextHash(desiredIssueCtx)
	if desiredIssueCtxHash != rec.IssueContextHash {
		// Honor sidecar manifest ownership: never overwrite an unmanaged
		// (user-owned) .agent_context/issue_context.md.
		if !isManagedSidecarFile(rootDir, issueCtxPath) {
			return nil
		}
		if err := atomicWriteFile(issueCtxPath, []byte(desiredIssueCtx), 0o644); err != nil {
			if logger != nil {
				logger.Debug("execenv: fast-reuse issue_context.md refresh failed", "error", err)
			}
			return nil
		}
		rec.IssueContextHash = desiredIssueCtxHash
		if err := writeReuseFingerprintRecord(rootDir, rec); err != nil && logger != nil {
			logger.Debug("execenv: fast-reuse fingerprint record update failed", "error", err)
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
