package execenv

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/multica-ai/multica/server/pkg/protocol"
)

const (
	// Dedicated private index filename for code review snapshots so it never
	// collides with local_worktree.go's snapshotIndexFileName.
	codeReviewIndexFileName = ".multica-code-review-index"

	// Git's well-known empty tree OID (SHA-1) used when a repo has no commits yet.
	gitEmptyTreeSHA1 = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"

	codeReviewGitTimeout = 15 * time.Second

	// Bounds for discovering multiple sibling Git repositories under one parent directory.
	maxMultiRepoScanDepth = 3
	maxMultiRepoCount     = 32
)

var skippedScanDirs = map[string]struct{}{
	".git":         {},
	"node_modules": {},
	"vendor":       {},
	"target":       {},
	"dist":         {},
	"build":        {},
	"out":          {},
	".next":        {},
	".nuxt":        {},
	".turbo":       {},
	".cache":       {},
	".venv":        {},
	"venv":         {},
	"__pycache__":  {},
	".idea":        {},
	".vscode":      {},
	".trellis":     {},
	".gradle":      {},
	".mvn":         {},
}

// CodeReviewDiffLimits bounds diff payload size for database and UI safety.
type CodeReviewDiffLimits struct {
	MaxFiles           int
	MaxFilePatchBytes  int
	MaxTotalPatchBytes int
}

// DefaultCodeReviewDiffLimits returns the Phase 1 safety limits.
func DefaultCodeReviewDiffLimits() CodeReviewDiffLimits {
	return CodeReviewDiffLimits{
		MaxFiles:           200,
		MaxFilePatchBytes:  200 * 1024,
		MaxTotalPatchBytes: 2 * 1024 * 1024,
	}
}

// CodeReviewRepoBaseline pins one Git repository's pre-execution baseline.
type CodeReviewRepoBaseline struct {
	// RepoPath is empty for a single-repo workspace, or the slash-separated
	// relative path from the parent workDir (e.g. "backend", "services/auth").
	RepoPath    string
	GitRoot     string
	RelSubdir   string
	GitBranch   string
	RemoteURL   string
	BaseBranch  string
	HeadSHA     string
	BaseTreeOID string
	sidecars    []string
}

// CodeReviewBaseline pins the starting Git tree state of a single local_directory
// task execution — supporting both a single Git repository and a parent directory
// containing multiple independent Git repositories.
type CodeReviewBaseline struct {
	Provider                  string
	RelativeWorkDir           string
	ExecutionMode             string
	AttributionMode           string
	GitBranch                 string
	RemoteURL                 string
	BaseBranch                string
	BaseTreeOID               string
	Repos                     []CodeReviewRepoBaseline
	UnavailableReason         string
	PreviousReviewedTaskID    string
	PreviousReviewedTreeOID   string
	PreviousReviewedRepoTrees map[string]string
	BranchBaseTreeOID         string
	BranchBaseRepoTrees       map[string]string
}

// ApplyCodeReviewContext attaches server-provided multi-round review anchors
// onto an already-captured baseline.
func (b *CodeReviewBaseline) ApplyCodeReviewContext(ctx *protocol.TaskCodeReviewContext) {
	if b == nil || ctx == nil {
		return
	}
	b.PreviousReviewedTaskID = strings.TrimSpace(ctx.PreviousReviewedTaskID)
	b.PreviousReviewedTreeOID = strings.TrimSpace(ctx.PreviousReviewedTreeOID)
	if len(ctx.PreviousReviewedRepoTrees) > 0 {
		b.PreviousReviewedRepoTrees = make(map[string]string, len(ctx.PreviousReviewedRepoTrees))
		for k, v := range ctx.PreviousReviewedRepoTrees {
			if trimmed := strings.TrimSpace(v); trimmed != "" {
				b.PreviousReviewedRepoTrees[strings.TrimSpace(k)] = trimmed
			}
		}
	}
	b.BranchBaseTreeOID = strings.TrimSpace(ctx.BranchBaseTreeOID)
	if len(ctx.BranchBaseRepoTrees) > 0 {
		b.BranchBaseRepoTrees = make(map[string]string, len(ctx.BranchBaseRepoTrees))
		for k, v := range ctx.BranchBaseRepoTrees {
			if trimmed := strings.TrimSpace(v); trimmed != "" {
				b.BranchBaseRepoTrees[strings.TrimSpace(k)] = trimmed
			}
		}
	}
}

// CaptureCodeReviewBaseline records the pre-execution baseline for a
// local_directory task without mutating any repository's real .git/index,
// HEAD, branches, or working tree.
func CaptureCodeReviewBaseline(
	workDir string,
	envRoot string,
	executionMode string,
	branchHint string,
	baseCommitHint string,
	logger *slog.Logger,
) (*CodeReviewBaseline, error) {
	attributionMode := protocol.CodeReviewAttributionInPlaceWindowNetDiff
	if executionMode == protocol.CodeReviewExecutionModeWorktree {
		attributionMode = protocol.CodeReviewAttributionIsolatedWorktree
	}

	cleanWorkDir := filepath.Clean(workDir)
	relWorkDir := filepath.Base(cleanWorkDir)
	if relWorkDir == "." || relWorkDir == string(filepath.Separator) {
		relWorkDir = ""
	}

	// Fast path: workDir itself is inside a Git repository.
	if gitRoot, err := resolveGitRoot(cleanWorkDir); err == nil {
		realWorkDir, err := filepath.EvalSymlinks(cleanWorkDir)
		if err != nil {
			return nil, err
		}
		relSubdir := ""
		if rel, relErr := filepath.Rel(gitRoot, realWorkDir); relErr == nil && rel != "." && filepath.IsLocal(rel) {
			relSubdir = filepath.ToSlash(rel)
			relWorkDir = filepath.ToSlash(filepath.Join(filepath.Base(gitRoot), rel))
		} else {
			relWorkDir = filepath.Base(gitRoot)
		}

		// Prepare already injected provider-specific skills. Pin only the
		// files it created, since users can own siblings in the same folder.
		manifest, err := readSidecarManifest(filepath.Join(envRoot, sidecarManifestFile))
		if err != nil {
			return nil, err
		}
		var sidecars []string
		if manifest != nil {
			for _, path := range manifest.Files {
				if rel, err := filepath.Rel(cleanWorkDir, path); err == nil && filepath.IsLocal(rel) {
					sidecars = append(sidecars, filepath.ToSlash(filepath.Join(relSubdir, rel)))
				}
			}
		}
		repoBase, capErr := captureSingleRepoBaseline("", gitRoot, relSubdir, envRoot, branchHint, baseCommitHint, sidecars, logger)
		if capErr != nil {
			return nil, capErr
		}
		return &CodeReviewBaseline{
			RelativeWorkDir: relWorkDir,
			ExecutionMode:   executionMode,
			AttributionMode: attributionMode,
			GitBranch:       repoBase.GitBranch,
			RemoteURL:       repoBase.RemoteURL,
			BaseBranch:      repoBase.BaseBranch,
			BaseTreeOID:     repoBase.BaseTreeOID,
			Repos:           []CodeReviewRepoBaseline{repoBase},
		}, nil
	}

	// Multi-repo parent directory path: discover child Git repositories.
	discovered := discoverChildGitRepos(cleanWorkDir, maxMultiRepoScanDepth, maxMultiRepoCount)
	if len(discovered) == 0 {
		return &CodeReviewBaseline{
			RelativeWorkDir:   relWorkDir,
			ExecutionMode:     executionMode,
			AttributionMode:   attributionMode,
			GitBranch:         branchHint,
			UnavailableReason: "not_git_repo",
		}, nil
	}

	repos := make([]CodeReviewRepoBaseline, 0, len(discovered))
	for _, cand := range discovered {
		repoBase, capErr := captureSingleRepoBaseline(cand.repoPath, cand.gitRoot, "", envRoot, "", "", nil, logger)
		if capErr != nil {
			if logger != nil {
				logger.Warn("code_review: child repo baseline skipped", "repo_path", cand.repoPath, "error", capErr)
			}
			continue
		}
		repos = append(repos, repoBase)
	}
	if len(repos) == 0 {
		return nil, errors.New("execenv: failed to capture baseline for discovered child git repositories")
	}

	topBranch := ""
	topRemote := ""
	topBaseBranch := ""
	if len(repos) == 1 {
		topBranch = repos[0].GitBranch
		topRemote = repos[0].RemoteURL
		topBaseBranch = repos[0].BaseBranch
	}

	return &CodeReviewBaseline{
		RelativeWorkDir: relWorkDir,
		ExecutionMode:   executionMode,
		AttributionMode: attributionMode,
		GitBranch:       topBranch,
		RemoteURL:       topRemote,
		BaseBranch:      topBaseBranch,
		BaseTreeOID:     compositeBaselineTreeDigest(repos),
		Repos:           repos,
	}, nil
}

type discoveredRepo struct {
	repoPath string
	gitRoot  string
}

func discoverChildGitRepos(parentDir string, maxDepth int, maxCount int) []discoveredRepo {
	var found []discoveredRepo
	seenRoots := make(map[string]struct{})

	_ = filepath.WalkDir(parentDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if len(found) >= maxCount {
			return filepath.SkipAll
		}
		if path == parentDir {
			return nil
		}
		if !d.IsDir() {
			return nil
		}

		name := d.Name()
		if _, skip := skippedScanDirs[name]; skip {
			return filepath.SkipDir
		}

		rel, relErr := filepath.Rel(parentDir, path)
		if relErr != nil || rel == "." || strings.HasPrefix(rel, "..") {
			return filepath.SkipDir
		}
		relSlash := filepath.ToSlash(rel)
		if isMulticaSidecarPath(relSlash) {
			return filepath.SkipDir
		}

		depth := strings.Count(relSlash, "/") + 1
		if _, statErr := os.Stat(filepath.Join(path, ".git")); statErr == nil {
			if gitRoot, rootErr := resolveGitRoot(path); rootErr == nil {
				if _, dup := seenRoots[gitRoot]; !dup {
					seenRoots[gitRoot] = struct{}{}
					found = append(found, discoveredRepo{
						repoPath: relSlash,
						gitRoot:  gitRoot,
					})
				}
			}
			// Do not traverse inside a matched repo's tree during parent scan.
			return filepath.SkipDir
		}

		if depth >= maxDepth {
			return filepath.SkipDir
		}
		return nil
	})

	sort.Slice(found, func(i, j int) bool {
		return found[i].repoPath < found[j].repoPath
	})
	return found
}

func captureSingleRepoBaseline(
	repoPath string,
	gitRoot string,
	relSubdir string,
	envRoot string,
	branchHint string,
	baseCommitHint string,
	sidecars []string,
	logger *slog.Logger,
) (CodeReviewRepoBaseline, error) {
	branch := strings.TrimSpace(branchHint)
	if branch == "" {
		branch = readGitBranchLabel(gitRoot)
	}
	headSHA, _ := runGitTrimmedTimeout(gitRoot, nil, "rev-parse", "--verify", "HEAD")

	var baseTreeOID string
	if strings.TrimSpace(baseCommitHint) != "" {
		treeOID, treeErr := runGitTrimmedTimeout(gitRoot, nil, "rev-parse", "--verify", baseCommitHint+"^{tree}")
		if treeErr != nil {
			return CodeReviewRepoBaseline{}, fmt.Errorf("resolve base commit tree %s: %w", baseCommitHint, treeErr)
		}
		baseTreeOID = treeOID
	} else {
		treeOID, treeErr := captureWorkingTreeOID(gitRoot, envRoot, headSHA, sidecars, "", logger)
		if treeErr != nil {
			return CodeReviewRepoBaseline{}, fmt.Errorf("capture baseline working tree (%s): %w", repoPath, treeErr)
		}
		baseTreeOID = treeOID
	}

	remoteURL := readSanitizedOriginRemoteURL(gitRoot)
	baseBranch := readOriginDefaultBranch(gitRoot)

	return CodeReviewRepoBaseline{
		RepoPath:    repoPath,
		GitRoot:     gitRoot,
		RelSubdir:   relSubdir,
		GitBranch:   branch,
		RemoteURL:   remoteURL,
		BaseBranch:  baseBranch,
		HeadSHA:     headSHA,
		BaseTreeOID: baseTreeOID,
		sidecars:    sidecars,
	}, nil
}

// SanitizeGitRemoteURL strips embedded credentials (userinfo / tokens) from a
// Git remote URL while preserving standard HTTPS and SCP-style SSH repository
// addresses. Returns empty string for empty or malformed values.
func SanitizeGitRemoteURL(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if !strings.Contains(trimmed, "://") {
		// SCP-style SSH URL: [user[:pass]@]host:owner/repo.git
		// Find the host:path colon AFTER any '@' userinfo separator so a
		// password inside user:pass@host:path is not mistaken for host:path.
		searchFrom := 0
		if atIdx := strings.Index(trimmed, "@"); atIdx >= 0 {
			searchFrom = atIdx + 1
		}
		relColon := strings.Index(trimmed[searchFrom:], ":")
		if relColon < 0 {
			return trimmed
		}
		colonIdx := searchFrom + relColon
		if colonIdx <= 0 || colonIdx == len(trimmed)-1 {
			return trimmed
		}
		hostPart := trimmed[:colonIdx]
		pathPart := trimmed[colonIdx+1:]
		if atIdx := strings.LastIndex(hostPart, "@"); atIdx >= 0 {
			userPart := hostPart[:atIdx]
			hostOnly := hostPart[atIdx+1:]
			// Strip any password/token after ':' inside userinfo, keep plain username like "git".
			if pwIdx := strings.Index(userPart, ":"); pwIdx >= 0 {
				userPart = userPart[:pwIdx]
			}
			if userPart == "" {
				return hostOnly + ":" + pathPart
			}
			return userPart + "@" + hostOnly + ":" + pathPart
		}
		return trimmed
	}

	u, err := url.Parse(trimmed)
	if err != nil || u.Host == "" {
		return ""
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https":
		// Never retain HTTP(S) userinfo (often embeds PAT/oauth2 tokens).
		u.User = nil
	case "ssh":
		if u.User != nil {
			if uname := u.User.Username(); uname != "" {
				u.User = url.User(uname)
			} else {
				u.User = nil
			}
		}
	case "git":
		u.User = nil
	default:
		u.User = nil
	}
	u.RawQuery = ""
	u.Fragment = ""
	return u.String()
}

func readSanitizedOriginRemoteURL(gitRoot string) string {
	raw, err := runGitTrimmedTimeout(gitRoot, nil, "remote", "get-url", "origin")
	if err != nil || raw == "" {
		return ""
	}
	return SanitizeGitRemoteURL(raw)
}

func readOriginDefaultBranch(gitRoot string) string {
	if sym, err := runGitTrimmedTimeout(gitRoot, nil, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"); err == nil && sym != "" {
		if stripped := strings.TrimPrefix(sym, "origin/"); stripped != "" && stripped != sym {
			return stripped
		}
	}
	for _, candidate := range []string{"main", "master"} {
		if _, err := runGitTrimmedTimeout(gitRoot, nil, "rev-parse", "--verify", "refs/remotes/origin/"+candidate); err == nil {
			return candidate
		}
	}
	return ""
}

func readGitBranchLabel(gitRoot string) string {
	if b, err := runGitTrimmedTimeout(gitRoot, nil, "symbolic-ref", "--short", "HEAD"); err == nil && b != "" {
		return b
	}
	if shortHead, err := runGitTrimmedTimeout(gitRoot, nil, "rev-parse", "--short", "HEAD"); err == nil && shortHead != "" {
		return "detached@" + shortHead
	}
	return ""
}

func compositeBaselineTreeDigest(repos []CodeReviewRepoBaseline) string {
	if len(repos) == 1 {
		return repos[0].BaseTreeOID
	}
	h := sha256.New()
	for _, r := range repos {
		_, _ = fmt.Fprintf(h, "%s=%s\n", r.RepoPath, r.BaseTreeOID)
	}
	return hex.EncodeToString(h.Sum(nil))[:40]
}

func compositeCurrentTreeDigest(repos []protocol.TaskCodeReviewRepoSummary) string {
	if len(repos) == 1 {
		return repos[0].CurrentTreeOID
	}
	h := sha256.New()
	for _, r := range repos {
		_, _ = fmt.Fprintf(h, "%s=%s\n", r.RepoPath, r.CurrentTreeOID)
	}
	return hex.EncodeToString(h.Sum(nil))[:40]
}

// captureWorkingTreeOID writes a dangling Git tree object representing the
// current working directory (tracked + staged + untracked, excluding Multica
// sidecars) using a private GIT_INDEX_FILE inside envRoot. It never acquires
// the repository's real index lock or modifies .git/index bytes/mtime, refs,
// or working files.
func captureWorkingTreeOID(gitRoot, envRoot, headSHA string, sidecars []string, config string, logger *slog.Logger) (string, error) {
	return captureWorkingTreeOIDWithIndex(gitRoot, envRoot, codeReviewIndexFileName, headSHA, sidecars, config, logger)
}

func captureWorkingTreeOIDWithIndex(gitRoot, envRoot, indexFileName, headSHA string, sidecars []string, config string, logger *slog.Logger) (string, error) {
	if envRoot == "" {
		return "", errors.New("execenv: snapshot requires an env root")
	}
	indexPath := filepath.Join(envRoot, indexFileName)
	if err := os.Remove(indexPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf("clear private snapshot index: %w", err)
	}
	defer os.Remove(indexPath)

	env := []string{"GIT_INDEX_FILE=" + indexPath}
	seeded := seedSnapshotIndex(gitRoot, indexPath)
	if !seeded {
		if err := os.Remove(indexPath); err != nil && !errors.Is(err, os.ErrNotExist) {
			return "", fmt.Errorf("clear unusable code review index: %w", err)
		}
		seedTree := headSHA
		if seedTree == "" {
			seedTree = gitEmptyTreeSHA1
		}
		if out, err := runGitTimeout(gitRoot, env, "read-tree", seedTree); err != nil {
			return "", fmt.Errorf("git read-tree: %s: %w", strings.TrimSpace(out), err)
		}
	}

	addArgs := append([]string{"add", "-A", "--"}, snapshotExcludes()...)
	if out, err := runGitTimeout(gitRoot, env, addArgs...); err != nil {
		if !seeded {
			return "", fmt.Errorf("git add: %s: %w", strings.TrimSpace(out), err)
		}
		if logger != nil {
			logger.Debug("execenv: code review seeded index unusable; rebuilding",
				"git_root", gitRoot, "output", strings.TrimSpace(out), "error", err)
		}
		if rmErr := os.Remove(indexPath); rmErr != nil && !errors.Is(rmErr, os.ErrNotExist) {
			return "", fmt.Errorf("clear unusable private snapshot index: %w", rmErr)
		}
		seedTree := headSHA
		if seedTree == "" {
			seedTree = gitEmptyTreeSHA1
		}
		if out, resetErr := runGitTimeout(gitRoot, env, "read-tree", seedTree); resetErr != nil {
			return "", fmt.Errorf("git read-tree rebuild: %s: %w", strings.TrimSpace(out), resetErr)
		}
		if out, retryErr := runGitTimeout(gitRoot, env, addArgs...); retryErr != nil {
			return "", fmt.Errorf("git add rebuild: %s: %w", strings.TrimSpace(out), retryErr)
		}
	}

	// A provider may have staged its injected skills with git add -A. Strip
	// their exact paths even when they were already in the seed index.
	if len(sidecars) > 0 {
		paths := strings.Join(sidecars, "\x00") + "\x00"
		if _, err := runGitInputTimeout(gitRoot, env, paths, "update-index", "--force-remove", "-z", "--stdin"); err != nil {
			return "", fmt.Errorf("remove review sidecars from private index: %w", err)
		}
	}
	if config != "" {
		if err := stripReviewBrief(gitRoot, env, config); err != nil {
			return "", fmt.Errorf("strip review runtime brief: %w", err)
		}
	}

	treeOID, err := runGitTrimmedTimeout(gitRoot, env, "write-tree")
	if err != nil {
		return "", fmt.Errorf("git write-tree: %w", err)
	}
	return treeOID, nil
}

// Read the private index so ignored files stay ignored and symlinks are
// never followed. Preserve staged file mode and user edits outside the block.
func stripReviewBrief(root string, env []string, path string) error {
	entry, err := runGitTrimmedTimeout(root, env, "--literal-pathspecs", "ls-files", "--stage", "--", path)
	if err != nil || entry == "" {
		return err
	}
	fields := strings.Fields(entry)
	if len(fields) < 2 || (fields[0] != "100644" && fields[0] != "100755") {
		return nil
	}
	content, err := runGitTimeout(root, env, "cat-file", "blob", fields[1])
	if err != nil {
		return err
	}
	remainder, remove, found := withoutRuntimeBrief(content)
	if !found {
		return nil
	}
	if remove {
		_, err = runGitTimeout(root, env, "update-index", "--force-remove", "--", path)
		return err
	}
	blob, err := runGitInputTimeout(root, env, remainder, "hash-object", "-w", "--stdin")
	if err != nil {
		return err
	}
	_, err = runGitTimeout(root, env, "update-index", "--cacheinfo", fields[0], strings.TrimSpace(string(blob)), path)
	return err
}

// ComputeCodeReviewReport diffs each repository's BaseTreeOID against its
// current working tree (or targetTreeOID for single-repo worktree delivery)
// and builds a bounded TaskCodeReviewReport ready to upload to the server.
func ComputeCodeReviewReport(
	baseline *CodeReviewBaseline,
	envRoot string,
	snapshotSeq int,
	isFinal bool,
	targetTreeOID string,
	limits CodeReviewDiffLimits,
	logger *slog.Logger,
) (*protocol.TaskCodeReviewReport, error) {
	if baseline == nil {
		return nil, errors.New("execenv: nil code review baseline")
	}
	nowStr := time.Now().UTC().Format(time.RFC3339Nano)
	if baseline.UnavailableReason != "" || len(baseline.Repos) == 0 {
		reason := baseline.UnavailableReason
		if reason == "" {
			reason = "not_git_repo"
		}
		return &protocol.TaskCodeReviewReport{
			ExecutionMode:     baseline.ExecutionMode,
			GitBranch:         baseline.GitBranch,
			RelativeWorkDir:   baseline.RelativeWorkDir,
			AttributionMode:   baseline.AttributionMode,
			IsFinal:           isFinal,
			UnavailableReason: reason,
			SnapshotSeq:       snapshotSeq,
			CapturedAt:        nowStr,
			Repos:             []protocol.TaskCodeReviewRepoSummary{},
			Files:             []protocol.TaskCodeReviewFileReport{},
		}, nil
	}

	if limits.MaxFiles <= 0 {
		limits = DefaultCodeReviewDiffLimits()
	}

	report := &protocol.TaskCodeReviewReport{
		ExecutionMode:   baseline.ExecutionMode,
		GitBranch:       baseline.GitBranch,
		RemoteURL:       baseline.RemoteURL,
		BaseBranch:      baseline.BaseBranch,
		RelativeWorkDir: baseline.RelativeWorkDir,
		BaseTreeOID:     baseline.BaseTreeOID,
		AttributionMode: baseline.AttributionMode,
		IsFinal:         isFinal,
		SnapshotSeq:     snapshotSeq,
		CapturedAt:      nowStr,
		Repos:           make([]protocol.TaskCodeReviewRepoSummary, 0, len(baseline.Repos)),
		Files:           []protocol.TaskCodeReviewFileReport{},
	}

	totalPatchBytes := 0
	isSingleRepo := len(baseline.Repos) == 1
	repoCurrentTrees := make(map[string]string, len(baseline.Repos))
	repoCurrentBranches := make(map[string]string, len(baseline.Repos))

	for _, repoBase := range baseline.Repos {
		currentTreeOID := ""
		if isSingleRepo {
			currentTreeOID = strings.TrimSpace(targetTreeOID)
		}
		repoConcurrent := false
		currentBranch := repoBase.GitBranch

		if currentTreeOID == "" {
			currentHead, _ := runGitTrimmedTimeout(repoBase.GitRoot, nil, "rev-parse", "--verify", "HEAD")
			if baseline.ExecutionMode == protocol.CodeReviewExecutionModeInPlace &&
				repoBase.HeadSHA != "" && currentHead != "" && currentHead != repoBase.HeadSHA {
				repoConcurrent = true
				report.ConcurrentEditDetected = true
			}
			if b := readGitBranchLabel(repoBase.GitRoot); b != "" {
				currentBranch = b
			}
			var config string
			if repoBase.RepoPath == "" && !isFinal {
				config = filepath.ToSlash(runtimeConfigPath(repoBase.RelSubdir, baseline.Provider))
			}
			oid, err := captureWorkingTreeOID(repoBase.GitRoot, envRoot, currentHead, repoBase.sidecars, config, logger)
			if err != nil {
				if isSingleRepo {
					return nil, fmt.Errorf("capture current working tree: %w", err)
				}
				if logger != nil {
					logger.Warn("code_review: child repo capture skipped", "repo_path", repoBase.RepoPath, "error", err)
				}
				continue
			}
			currentTreeOID = oid
		}

		repoSummary := protocol.TaskCodeReviewRepoSummary{
			RepoPath:               repoBase.RepoPath,
			GitBranch:              currentBranch,
			RemoteURL:              repoBase.RemoteURL,
			BaseBranch:             repoBase.BaseBranch,
			BaseTreeOID:            repoBase.BaseTreeOID,
			CurrentTreeOID:         currentTreeOID,
			ConcurrentEditDetected: repoConcurrent,
		}

		if isSingleRepo {
			report.GitBranch = currentBranch
		}
		repoCurrentTrees[repoBase.RepoPath] = currentTreeOID
		repoCurrentBranches[repoBase.RepoPath] = currentBranch

		if repoBase.BaseTreeOID != currentTreeOID {
			rawFiles, err := diffTreeRawEntries(repoBase.GitRoot, repoBase.BaseTreeOID, currentTreeOID, repoBase.RelSubdir)
			if err != nil {
				if isSingleRepo {
					return nil, err
				}
				if logger != nil {
					logger.Warn("code_review: child repo diff skipped", "repo_path", repoBase.RepoPath, "error", err)
				}
				report.Repos = append(report.Repos, repoSummary)
				continue
			}

			if len(rawFiles) > 0 {
				numstats, err := diffTreeNumstat(repoBase.GitRoot, repoBase.BaseTreeOID, currentTreeOID, repoBase.RelSubdir)
				if err != nil {
					if isSingleRepo {
						return nil, err
					}
					report.Repos = append(report.Repos, repoSummary)
					continue
				}

				sort.Slice(rawFiles, func(i, j int) bool {
					return rawFiles[i].path < rawFiles[j].path
				})

				repoSummary.TotalFiles = len(rawFiles)
				report.TotalFiles += len(rawFiles)

				for _, entry := range rawFiles {
					ns := numstats[entry.path]
					repoSummary.TotalAdditions += ns.additions
					repoSummary.TotalDeletions += ns.deletions
					report.TotalAdditions += ns.additions
					report.TotalDeletions += ns.deletions

					if len(report.Files) >= limits.MaxFiles {
						report.Truncated = true
						continue
					}

					f := protocol.TaskCodeReviewFileReport{
						RepoPath:  repoBase.RepoPath,
						GitBranch: currentBranch,
						Path:      entry.path,
						OldPath:   entry.oldPath,
						Status:    entry.status,
						Additions: ns.additions,
						Deletions: ns.deletions,
						IsBinary:  ns.isBinary,
					}

					if !f.IsBinary {
						if totalPatchBytes >= limits.MaxTotalPatchBytes {
							f.Truncated = true
							report.Truncated = true
						} else {
							patch, patchErr := diffSingleFilePatch(repoBase.GitRoot, repoBase.BaseTreeOID, currentTreeOID, entry.oldPath, entry.path)
							if patchErr == nil {
								if len(patch) > limits.MaxFilePatchBytes || totalPatchBytes+len(patch) > limits.MaxTotalPatchBytes {
									f.Truncated = true
									report.Truncated = true
								} else {
									f.Patch = patch
									totalPatchBytes += len(patch)
								}
							}
						}
					}

					report.Files = append(report.Files, f)
				}
			}
		}

		report.Repos = append(report.Repos, repoSummary)
	}

	report.CurrentTreeOID = compositeCurrentTreeDigest(report.Repos)
	report.PreviousReviewedTaskID = baseline.PreviousReviewedTaskID
	report.PreviousReviewedTreeOID = baseline.PreviousReviewedTreeOID
	report.BranchBaseTreeOID = baseline.BranchBaseTreeOID

	// Compute multi-round interdiff (since last reviewed round) and cumulative
	// branch diff against local Git tree objects when anchors are available.
	var interdiffTargets map[string]string
	var interdiffHasTargets bool
	if baseline.PreviousReviewedTreeOID != "" || len(baseline.PreviousReviewedRepoTrees) > 0 {
		interdiffTargets, interdiffHasTargets = resolveScopeTargetTrees(
			baseline.Repos,
			baseline.PreviousReviewedTreeOID,
			baseline.PreviousReviewedRepoTrees,
		)
		if interdiffHasTargets {
			files, totalFiles, totalAdd, totalDel, trunc, avail, identical := computeAlternateScopeDiff(
				baseline.Repos,
				repoCurrentTrees,
				repoCurrentBranches,
				interdiffTargets,
				limits,
				logger,
			)
			if avail {
				report.InterdiffAvailable = true
				if identical {
					report.InterdiffTotalFiles = report.TotalFiles
					report.InterdiffTotalAdditions = report.TotalAdditions
					report.InterdiffTotalDeletions = report.TotalDeletions
					report.InterdiffTruncated = report.Truncated
				} else {
					report.InterdiffTotalFiles = totalFiles
					report.InterdiffTotalAdditions = totalAdd
					report.InterdiffTotalDeletions = totalDel
					report.InterdiffTruncated = trunc
					report.InterdiffFiles = files
				}
			}
		}
	}

	if baseline.BranchBaseTreeOID != "" || len(baseline.BranchBaseRepoTrees) > 0 {
		if cumTargets, ok := resolveScopeTargetTrees(
			baseline.Repos,
			baseline.BranchBaseTreeOID,
			baseline.BranchBaseRepoTrees,
		); ok {
			if interdiffHasTargets && report.InterdiffAvailable && mapsEqualString(cumTargets, interdiffTargets) {
				report.CumulativeAvailable = true
				report.CumulativeTotalFiles = report.InterdiffTotalFiles
				report.CumulativeTotalAdditions = report.InterdiffTotalAdditions
				report.CumulativeTotalDeletions = report.InterdiffTotalDeletions
				report.CumulativeTruncated = report.InterdiffTruncated
				if len(report.InterdiffFiles) > 0 {
					report.CumulativeFiles = append([]protocol.TaskCodeReviewFileReport(nil), report.InterdiffFiles...)
				}
			} else {
				files, totalFiles, totalAdd, totalDel, trunc, avail, identical := computeAlternateScopeDiff(
					baseline.Repos,
					repoCurrentTrees,
					repoCurrentBranches,
					cumTargets,
					limits,
					logger,
				)
				if avail {
					report.CumulativeAvailable = true
					if identical {
						report.CumulativeTotalFiles = report.TotalFiles
						report.CumulativeTotalAdditions = report.TotalAdditions
						report.CumulativeTotalDeletions = report.TotalDeletions
						report.CumulativeTruncated = report.Truncated
					} else {
						report.CumulativeTotalFiles = totalFiles
						report.CumulativeTotalAdditions = totalAdd
						report.CumulativeTotalDeletions = totalDel
						report.CumulativeTruncated = trunc
						report.CumulativeFiles = files
					}
				}
			}
		}
	}

	return report, nil
}

func resolveScopeTargetTrees(
	repos []CodeReviewRepoBaseline,
	topOID string,
	repoMap map[string]string,
) (map[string]string, bool) {
	if len(repos) == 0 {
		return nil, false
	}
	resolved := make(map[string]string, len(repos))
	for _, r := range repos {
		oid := ""
		if repoMap != nil {
			oid = strings.TrimSpace(repoMap[r.RepoPath])
		}
		if oid == "" && len(repos) == 1 && r.RepoPath == "" {
			oid = strings.TrimSpace(topOID)
		}
		if oid == "" {
			return nil, false
		}
		resolved[r.RepoPath] = oid
	}
	return resolved, true
}

func mapsEqualString(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if bv, ok := b[k]; !ok || bv != v {
			return false
		}
	}
	return true
}

func gitTreeExists(gitRoot, treeOID string) bool {
	if strings.TrimSpace(treeOID) == "" {
		return false
	}
	_, err := runGitBytesTimeout(gitRoot, nil, "cat-file", "-e", treeOID+"^{tree}")
	return err == nil
}

func computeAlternateScopeDiff(
	repos []CodeReviewRepoBaseline,
	repoCurrentTrees map[string]string,
	repoCurrentBranches map[string]string,
	targetTrees map[string]string,
	limits CodeReviewDiffLimits,
	logger *slog.Logger,
) (
	files []protocol.TaskCodeReviewFileReport,
	totalFiles int,
	totalAdditions int,
	totalDeletions int,
	truncated bool,
	available bool,
	identicalToRound bool,
) {
	allIdentical := true
	for _, repoBase := range repos {
		targetTree := targetTrees[repoBase.RepoPath]
		if targetTree == "" {
			return nil, 0, 0, 0, false, false, false
		}
		if targetTree != repoBase.BaseTreeOID {
			allIdentical = false
		}
	}
	if allIdentical {
		return nil, 0, 0, 0, false, true, true
	}

	// Verify every required historical tree object is still present in local Git ODB.
	for _, repoBase := range repos {
		targetTree := targetTrees[repoBase.RepoPath]
		if !gitTreeExists(repoBase.GitRoot, targetTree) {
			if logger != nil {
				logger.Debug("code_review: historical tree pruned or missing; scope unavailable",
					"repo_path", repoBase.RepoPath, "tree_oid", targetTree)
			}
			return nil, 0, 0, 0, false, false, false
		}
	}

	files = []protocol.TaskCodeReviewFileReport{}
	totalPatchBytes := 0

	for _, repoBase := range repos {
		targetTree := targetTrees[repoBase.RepoPath]
		currentTree, ok := repoCurrentTrees[repoBase.RepoPath]
		if !ok || currentTree == "" || targetTree == currentTree {
			continue
		}
		currentBranch := repoCurrentBranches[repoBase.RepoPath]
		if currentBranch == "" {
			currentBranch = repoBase.GitBranch
		}

		rawFiles, err := diffTreeRawEntries(repoBase.GitRoot, targetTree, currentTree, repoBase.RelSubdir)
		if err != nil {
			if logger != nil {
				logger.Warn("code_review: alternate scope raw diff failed", "repo_path", repoBase.RepoPath, "error", err)
			}
			return nil, 0, 0, 0, false, false, false
		}
		if len(rawFiles) == 0 {
			continue
		}
		numstats, err := diffTreeNumstat(repoBase.GitRoot, targetTree, currentTree, repoBase.RelSubdir)
		if err != nil {
			if logger != nil {
				logger.Warn("code_review: alternate scope numstat failed", "repo_path", repoBase.RepoPath, "error", err)
			}
			return nil, 0, 0, 0, false, false, false
		}

		sort.Slice(rawFiles, func(i, j int) bool {
			return rawFiles[i].path < rawFiles[j].path
		})

		totalFiles += len(rawFiles)
		for _, entry := range rawFiles {
			ns := numstats[entry.path]
			totalAdditions += ns.additions
			totalDeletions += ns.deletions

			if len(files) >= limits.MaxFiles {
				truncated = true
				continue
			}

			f := protocol.TaskCodeReviewFileReport{
				RepoPath:  repoBase.RepoPath,
				GitBranch: currentBranch,
				Path:      entry.path,
				OldPath:   entry.oldPath,
				Status:    entry.status,
				Additions: ns.additions,
				Deletions: ns.deletions,
				IsBinary:  ns.isBinary,
			}
			if !f.IsBinary {
				if totalPatchBytes >= limits.MaxTotalPatchBytes {
					f.Truncated = true
					truncated = true
				} else {
					patch, patchErr := diffSingleFilePatch(repoBase.GitRoot, targetTree, currentTree, entry.oldPath, entry.path)
					if patchErr == nil {
						if len(patch) > limits.MaxFilePatchBytes || totalPatchBytes+len(patch) > limits.MaxTotalPatchBytes {
							f.Truncated = true
							truncated = true
						} else {
							f.Patch = patch
							totalPatchBytes += len(patch)
						}
					}
				}
			}
			files = append(files, f)
		}
	}

	return files, totalFiles, totalAdditions, totalDeletions, truncated, true, false
}

type rawDiffEntry struct {
	status  string
	path    string
	oldPath string
}

type fileNumstat struct {
	additions int
	deletions int
	isBinary  bool
}

func diffTreeRawEntries(gitRoot, baseTree, currentTree, relSubdir string) ([]rawDiffEntry, error) {
	args := []string{"diff", "--raw", "-z", "-M", "--no-ext-diff", baseTree, currentTree}
	if relSubdir != "" {
		args = append(args, "--", relSubdir)
	}
	out, err := runGitBytesTimeout(gitRoot, nil, args...)
	if err != nil {
		return nil, fmt.Errorf("git diff --raw: %w", err)
	}
	return parseRawDiffZ(out), nil
}

func parseRawDiffZ(data []byte) []rawDiffEntry {
	if len(data) == 0 {
		return nil
	}
	tokens := bytes.Split(data, []byte{0})
	var entries []rawDiffEntry
	for i := 0; i < len(tokens); {
		meta := string(tokens[i])
		i++
		if !strings.HasPrefix(meta, ":") {
			continue
		}
		fields := strings.Fields(meta)
		if len(fields) < 5 {
			continue
		}
		code := fields[4]
		if len(code) == 0 {
			continue
		}
		switch code[0] {
		case 'R', 'C':
			if i+1 >= len(tokens) {
				return entries
			}
			oldPath := string(tokens[i])
			newPath := string(tokens[i+1])
			i += 2
			st := protocol.CodeReviewFileStatusRenamed
			if code[0] == 'C' {
				st = protocol.CodeReviewFileStatusCopied
			}
			entries = append(entries, rawDiffEntry{status: st, oldPath: oldPath, path: newPath})
		default:
			if i >= len(tokens) {
				return entries
			}
			p := string(tokens[i])
			i++
			st := protocol.CodeReviewFileStatusModified
			switch code[0] {
			case 'A':
				st = protocol.CodeReviewFileStatusAdded
			case 'D':
				st = protocol.CodeReviewFileStatusDeleted
			}
			entries = append(entries, rawDiffEntry{status: st, path: p})
		}
	}
	return entries
}

func diffTreeNumstat(gitRoot, baseTree, currentTree, relSubdir string) (map[string]fileNumstat, error) {
	args := []string{"diff", "--numstat", "-z", "-M", "--no-ext-diff", baseTree, currentTree}
	if relSubdir != "" {
		args = append(args, "--", relSubdir)
	}
	out, err := runGitBytesTimeout(gitRoot, nil, args...)
	if err != nil {
		return nil, fmt.Errorf("git diff --numstat: %w", err)
	}
	return parseNumstatZ(out), nil
}

func parseNumstatZ(data []byte) map[string]fileNumstat {
	stats := make(map[string]fileNumstat)
	if len(data) == 0 {
		return stats
	}
	tokens := bytes.Split(data, []byte{0})
	for i := 0; i < len(tokens); {
		tok := string(tokens[i])
		i++
		if tok == "" {
			continue
		}
		parts := strings.SplitN(tok, "\t", 3)
		if len(parts) < 3 {
			continue
		}
		addStr, delStr, pathPart := parts[0], parts[1], parts[2]
		path := pathPart
		// For renames/copies under -z, pathPart is empty and the next two NUL-separated tokens are oldPath and newPath.
		if pathPart == "" {
			if i+1 >= len(tokens) {
				break
			}
			_ = tokens[i]
			path = string(tokens[i+1])
			i += 2
		}
		if addStr == "-" && delStr == "-" {
			stats[path] = fileNumstat{isBinary: true}
			continue
		}
		add, _ := strconv.Atoi(addStr)
		del, _ := strconv.Atoi(delStr)
		stats[path] = fileNumstat{additions: add, deletions: del}
	}
	return stats
}

func diffSingleFilePatch(gitRoot, baseTree, currentTree, oldPath, newPath string) (string, error) {
	args := []string{"diff", "-U3", "-M", "--no-ext-diff", "--no-color", baseTree, currentTree, "--"}
	if oldPath != "" && oldPath != newPath {
		args = append(args, oldPath, newPath)
	} else {
		args = append(args, newPath)
	}
	out, err := runGitBytesTimeout(gitRoot, nil, args...)
	if err != nil {
		return "", err
	}
	return string(out), nil
}

func runGitTimeout(dir string, extraEnv []string, args ...string) (string, error) {
	out, err := runGitBytesTimeout(dir, extraEnv, args...)
	return string(out), err
}

func runGitTrimmedTimeout(dir string, extraEnv []string, args ...string) (string, error) {
	out, err := runGitBytesTimeout(dir, extraEnv, args...)
	return strings.TrimSpace(string(out)), err
}

func runGitBytesTimeout(dir string, extraEnv []string, args ...string) ([]byte, error) {
	return runGitInputTimeout(dir, extraEnv, "", args...)
}

func runGitInputTimeout(dir string, extraEnv []string, input string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), codeReviewGitTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", dir}, args...)...)
	cmd.Stdin = strings.NewReader(input)
	if len(extraEnv) > 0 {
		cmd.Env = append(os.Environ(), extraEnv...)
	}
	out, err := cmd.Output()
	if err != nil {
		return out, withGitStderr(err)
	}
	return out, nil
}
