package execenv

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/multica-ai/multica/server/pkg/redact"
)

const (
	daemonGitPushTimeout = 40 * time.Second
	gitPushErrorMaxRunes = 240
)

var (
	gitURLUserInfoRe = regexp.MustCompile(`([a-zA-Z][a-zA-Z0-9+.-]*://)([^\s/@]+)@`)
	gitSCPUserPassRe = regexp.MustCompile(`\b([A-Za-z0-9._-]+):([^\s/@:]+)@([A-Za-z0-9.-]+:)`)
)

// GitPushResult captures the outcome of a controlled local_directory branch push.
type GitPushResult struct {
	HeadSHA      string
	RemoteURL    string
	ErrorCode    string
	ErrorMessage string
}

// PushLocalBranch executes a controlled, non-force `git push --set-upstream`
// for a task's branch on a local Git checkout. It strictly blocks pushing
// default/protected branches (main, master, or origin's default branch),
// rejects invalid branch names or path traversal in repoPath, and never passes
// --force or --force-with-lease.
func PushLocalBranch(
	ctx context.Context,
	localPath string,
	repoPath string,
	branchName string,
	remoteName string,
) GitPushResult {
	cleanLocal := filepath.Clean(strings.TrimSpace(localPath))
	if cleanLocal == "" || !filepath.IsAbs(cleanLocal) {
		return GitPushResult{
			ErrorCode:    "invalid_path",
			ErrorMessage: "local_path must be an absolute directory path",
		}
	}
	targetDir := cleanLocal
	trimmedRepo := strings.TrimSpace(repoPath)
	if trimmedRepo != "" {
		cleanRepo := filepath.Clean(filepath.FromSlash(trimmedRepo))
		if filepath.IsAbs(cleanRepo) || cleanRepo == ".." || strings.HasPrefix(cleanRepo, ".."+string(filepath.Separator)) {
			return GitPushResult{
				ErrorCode:    "invalid_path",
				ErrorMessage: "repo_path must stay within local_path",
			}
		}
		targetDir = filepath.Join(cleanLocal, cleanRepo)
	}

	realLocal, err := filepath.EvalSymlinks(cleanLocal)
	if err != nil {
		return GitPushResult{
			ErrorCode:    "invalid_path",
			ErrorMessage: "local_path does not exist on this daemon",
		}
	}
	realTarget, err := filepath.EvalSymlinks(targetDir)
	if err != nil {
		return GitPushResult{
			ErrorCode:    "invalid_path",
			ErrorMessage: "target repository directory does not exist on this daemon",
		}
	}
	if rel, relErr := filepath.Rel(realLocal, realTarget); relErr != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return GitPushResult{
			ErrorCode:    "invalid_path",
			ErrorMessage: "resolved target repository escapes local_path",
		}
	}

	gitRoot, err := resolveGitRoot(realTarget)
	if err != nil {
		return GitPushResult{
			ErrorCode:    "not_git_repo",
			ErrorMessage: "target directory is not a Git repository",
		}
	}
	realGitRoot, evalErr := filepath.EvalSymlinks(gitRoot)
	if evalErr != nil {
		realGitRoot = filepath.Clean(gitRoot)
	}
	if rel, relErr := filepath.Rel(realLocal, realGitRoot); relErr != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return GitPushResult{
			ErrorCode:    "invalid_path",
			ErrorMessage: "resolved git repository root escapes local_path",
		}
	}
	gitRoot = realGitRoot

	branch := strings.TrimSpace(branchName)
	if !isSafePushBranchName(branch) {
		return GitPushResult{
			ErrorCode:    "invalid_branch",
			ErrorMessage: "invalid or unsafe branch name",
		}
	}

	remote := strings.TrimSpace(remoteName)
	if remote == "" {
		remote = "origin"
	}
	if strings.HasPrefix(remote, "-") || strings.ContainsAny(remote, " \t\r\n") {
		return GitPushResult{
			ErrorCode:    "invalid_remote",
			ErrorMessage: "invalid remote name",
		}
	}

	// Refuse pushing common default branches or the target remote's own default branch.
	lowerBranch := strings.ToLower(branch)
	defaultBranch := readRemoteDefaultBranch(gitRoot, remote)
	if lowerBranch == "main" || lowerBranch == "master" ||
		(defaultBranch != "" && strings.EqualFold(branch, defaultBranch)) {
		return GitPushResult{
			ErrorCode:    "default_branch_blocked",
			ErrorMessage: fmt.Sprintf("refusing to push default branch %q", branch),
		}
	}

	remoteURLRaw, err := runGitTrimmedTimeout(gitRoot, nil, "remote", "get-url", remote)
	if err != nil || strings.TrimSpace(remoteURLRaw) == "" {
		return GitPushResult{
			ErrorCode:    "remote_missing",
			ErrorMessage: fmt.Sprintf("git remote %q is not configured", remote),
		}
	}
	sanitizedRemote := SanitizeGitRemoteURL(remoteURLRaw)

	// Serialize git operations on this repository root so concurrent tasks or
	// pushes cannot race on refs or index/pack locks.
	unlock, lockErr := lockGitRoot(gitRoot, nil)
	if lockErr != nil {
		return GitPushResult{
			RemoteURL:    sanitizedRemote,
			ErrorCode:    "repo_busy",
			ErrorMessage: "repository is busy with another git operation; please retry",
		}
	}
	defer unlock()

	// Confirm the local branch ref exists and capture its head commit SHA.
	fullRef := "refs/heads/" + branch
	headSHA, err := runGitTrimmedTimeout(gitRoot, nil, "rev-parse", "--verify", fullRef+"^{commit}")
	if err != nil || headSHA == "" {
		return GitPushResult{
			RemoteURL:    sanitizedRemote,
			ErrorCode:    "branch_not_found",
			ErrorMessage: fmt.Sprintf("local branch %q was not found in repository", branch),
		}
	}

	pushCtx, cancel := context.WithTimeout(ctx, daemonGitPushTimeout)
	defer cancel()
	refspec := fullRef + ":" + fullRef
	cmd := exec.CommandContext(pushCtx, "git", "-C", gitRoot, "push", "--set-upstream", remote, refspec)
	cmd.Env = nonInteractiveGitEnv(os.Environ())
	out, pushErr := cmd.CombinedOutput()
	if pushErr != nil {
		if errors.Is(pushCtx.Err(), context.DeadlineExceeded) {
			return GitPushResult{
				HeadSHA:      headSHA,
				RemoteURL:    sanitizedRemote,
				ErrorCode:    "timeout",
				ErrorMessage: "git push timed out",
			}
		}
		errCode, errMsg := classifyGitPushError(string(out))
		return GitPushResult{
			HeadSHA:      headSHA,
			RemoteURL:    sanitizedRemote,
			ErrorCode:    errCode,
			ErrorMessage: errMsg,
		}
	}

	return GitPushResult{
		HeadSHA:   headSHA,
		RemoteURL: sanitizedRemote,
	}
}

func readRemoteDefaultBranch(gitRoot, remote string) string {
	if sym, err := runGitTrimmedTimeout(gitRoot, nil, "symbolic-ref", "--short", "refs/remotes/"+remote+"/HEAD"); err == nil && sym != "" {
		if stripped := strings.TrimPrefix(sym, remote+"/"); stripped != "" && stripped != sym {
			return stripped
		}
	}
	for _, candidate := range []string{"main", "master"} {
		if _, err := runGitTrimmedTimeout(gitRoot, nil, "rev-parse", "--verify", "refs/remotes/"+remote+"/"+candidate); err == nil {
			return candidate
		}
	}
	return ""
}

func nonInteractiveGitEnv(base []string) []string {
	out := make([]string, 0, len(base)+4)
	existingSSH := ""
	for _, entry := range base {
		key, val, ok := strings.Cut(entry, "=")
		if !ok {
			out = append(out, entry)
			continue
		}
		switch key {
		case "GIT_TERMINAL_PROMPT", "GCM_INTERACTIVE", "SSH_ASKPASS_REQUIRE":
			continue
		case "GIT_SSH_COMMAND":
			existingSSH = strings.TrimSpace(val)
			continue
		default:
			out = append(out, entry)
		}
	}

	sshCmd := "ssh -o BatchMode=yes"
	if existingSSH != "" {
		if strings.Contains(strings.ToLower(existingSSH), "batchmode=") {
			sshCmd = existingSSH
		} else {
			sshCmd = existingSSH + " -o BatchMode=yes"
		}
	}

	return append(out,
		"GIT_TERMINAL_PROMPT=0",
		"GCM_INTERACTIVE=never",
		"SSH_ASKPASS_REQUIRE=never",
		"GIT_SSH_COMMAND="+sshCmd,
	)
}

func isSafePushBranchName(branch string) bool {
	if branch == "" || len(branch) > 255 {
		return false
	}
	if strings.HasPrefix(branch, "-") || strings.HasPrefix(branch, "/") || strings.HasSuffix(branch, "/") {
		return false
	}
	if strings.Contains(branch, "..") || strings.Contains(branch, "@{") || strings.Contains(branch, "//") {
		return false
	}
	if strings.HasPrefix(branch, "detached@") {
		return false
	}
	for _, r := range branch {
		if r <= 0x20 || r == 0x7f || strings.ContainsRune("~^:?*[\\", r) {
			return false
		}
	}
	return true
}

func classifyGitPushError(output string) (string, string) {
	lower := strings.ToLower(output)
	switch {
	case strings.Contains(lower, "non-fast-forward") || strings.Contains(lower, "fetch first") || strings.Contains(lower, "[rejected]"):
		return "non_fast_forward", "remote branch has diverged (non-fast-forward); rebase or push manually"
	case strings.Contains(lower, "authentication failed") ||
		strings.Contains(lower, "permission denied") ||
		strings.Contains(lower, "could not read username") ||
		strings.Contains(lower, "repository not found") ||
		strings.Contains(lower, "access denied"):
		return "auth_failed", "git remote authentication failed on daemon; verify SSH key or credential helper"
	case strings.Contains(lower, "could not resolve host") ||
		strings.Contains(lower, "connection refused") ||
		strings.Contains(lower, "unable to access") ||
		strings.Contains(lower, "network is unreachable"):
		return "remote_unreachable", "could not reach git remote from daemon"
	default:
		msg := strings.TrimSpace(output)
		msg = gitURLUserInfoRe.ReplaceAllString(msg, "${1}***@")
		msg = gitSCPUserPassRe.ReplaceAllString(msg, "${1}:***@${3}")
		msg = redact.Text(msg)
		msg = truncateUTF8Runes(msg, gitPushErrorMaxRunes)
		if msg == "" {
			msg = "git push failed on daemon"
		}
		return "push_failed", msg
	}
}

func truncateUTF8Runes(s string, maxRunes int) string {
	if maxRunes <= 0 || utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	count := 0
	for i := range s {
		if count == maxRunes {
			return s[:i]
		}
		count++
	}
	return s
}
