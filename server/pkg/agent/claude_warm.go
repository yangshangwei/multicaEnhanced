package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/multica-ai/multica/server/pkg/protocol"
	"github.com/multica-ai/multica/server/pkg/taskfailure"
)

type claudeWarmLine struct {
	text string
	err  error
}

type claudeWarmProcess struct {
	cmd           *exec.Cmd
	stdin         io.WriteCloser
	stdout        io.ReadCloser
	stderrBuf     *stderrTail
	mcpConfigPath string
	pid           int

	lines    chan claudeWarmLine
	stopRead chan struct{}
	procDone chan struct{}

	stdinMu sync.Mutex

	sessionIDMu sync.RWMutex
	sessionID   string

	exitMu  sync.Mutex
	exitErr error

	closeStdinOnce sync.Once
	closeOnce      sync.Once
	closed         atomic.Bool
}

func (p *claudeWarmProcess) closeStdin() {
	p.closeStdinOnce.Do(func() {
		p.stdinMu.Lock()
		defer p.stdinMu.Unlock()
		_ = p.stdin.Close()
	})
}

func (p *claudeWarmProcess) lockedStdin() io.Writer {
	return lockedWriter{mu: &p.stdinMu, w: p.stdin}
}

func (p *claudeWarmProcess) setSessionID(id string) {
	if id == "" {
		return
	}
	p.sessionIDMu.Lock()
	p.sessionID = id
	p.sessionIDMu.Unlock()
}

func (p *claudeWarmProcess) SessionID() string {
	p.sessionIDMu.RLock()
	defer p.sessionIDMu.RUnlock()
	return p.sessionID
}

func (p *claudeWarmProcess) Alive() bool {
	if p == nil || p.closed.Load() {
		return false
	}
	select {
	case <-p.procDone:
		return false
	default:
		return true
	}
}

func (p *claudeWarmProcess) ExitErr() error {
	p.exitMu.Lock()
	defer p.exitMu.Unlock()
	return p.exitErr
}

// ProcessExited returns affirmative process-reap evidence once the warm
// process's wait goroutine has reaped the child and closed procDone.
func (p *claudeWarmProcess) ProcessExited() bool {
	if p == nil {
		return false
	}
	select {
	case <-p.procDone:
		return p.cmd != nil && p.cmd.ProcessState != nil
	default:
		return false
	}
}

func (p *claudeWarmProcess) Close() {
	if p == nil {
		return
	}
	p.closeOnce.Do(func() {
		p.closed.Store(true)
		close(p.stopRead)
		p.closeStdin()
		if p.cmd != nil && p.cmd.Process != nil {
			select {
			case <-p.procDone:
			default:
				signalProcessGroup(p.cmd, syscall.SIGTERM)
				if !waitProcessGroupGone(p.cmd, claudeTerminateGrace()) {
					signalProcessGroup(p.cmd, syscall.SIGKILL)
				}
			}
		}
		_ = p.stdout.Close()
		<-p.procDone
		if p.mcpConfigPath != "" {
			cleanupMcpConfigTemp(p.mcpConfigPath)
		}
	})
}

func (b *claudeBackend) canUseWarmPool(opts ExecOptions) bool {
	return opts.WarmPool != nil &&
		opts.WarmPool.Enabled() &&
		opts.WarmSessionScope != "" &&
		opts.Knowledge == nil &&
		!opts.ForkSession
}

func (b *claudeBackend) buildWarmPoolKey(execPath string, opts ExecOptions) WarmPoolKey {
	cfg := struct {
		ExecPath             string          `json:"exec_path"`
		LaunchPrefix         []string        `json:"launch_prefix"`
		Model                string          `json:"model"`
		ExtraArgs            []string        `json:"extra_args"`
		CustomArgs           []string        `json:"custom_args"`
		McpConfig            json.RawMessage `json:"mcp_config"`
		McpSchemaDigest      string          `json:"mcp_schema_digest,omitempty"`
		ThinkingLevel        string          `json:"thinking_level"`
		ClaudeSettingsPath   string          `json:"claude_settings_path"`
		IsolateLocalSettings bool            `json:"isolate_local_settings"`
	}{
		ExecPath:             execPath,
		LaunchPrefix:         b.cfg.LaunchPrefix,
		Model:                opts.Model,
		ExtraArgs:            opts.ExtraArgs,
		CustomArgs:           opts.CustomArgs,
		McpConfig:            opts.McpConfig,
		McpSchemaDigest:      opts.McpSchemaDigest,
		ThinkingLevel:        opts.ThinkingLevel,
		ClaudeSettingsPath:   opts.ClaudeSettingsPath,
		IsolateLocalSettings: opts.IsolateLocalSettings,
	}
	return WarmPoolKey{
		Provider:          "claude",
		RuntimeID:         b.cfg.RuntimeID,
		AgentID:           opts.WarmAgentID,
		SessionScopeKey:   opts.WarmSessionScope,
		WorkDir:           opts.Cwd,
		LaunchFingerprint: computeWarmLaunchFingerprint(cfg, b.cfg.Env),
	}
}

func (b *claudeBackend) startWarmProcess(execPath string, opts ExecOptions) (*claudeWarmProcess, error) {
	args := buildClaudeArgs(opts, b.cfg.Logger)

	var mcpConfigPath string
	var mcpFileCleanup func()
	if hasManagedMcpConfig(opts.McpConfig) {
		path, err := writeMcpConfigToTemp(opts.McpConfig)
		if err != nil {
			return nil, err
		}
		mcpConfigPath = path
		mcpFileCleanup = func() { cleanupMcpConfigTemp(mcpConfigPath) }
		args = append(args, "--mcp-config", mcpConfigPath)
	}
	defer func() {
		if mcpFileCleanup != nil {
			mcpFileCleanup()
		}
	}()

	// Warm processes outlive a single turn; lifecycle termination is driven
	// explicitly via claudeWarmProcess.Close().
	cmd := b.cfg.commandAt(execPath).exec(context.Background(), args...)
	hideAgentWindow(cmd)
	cmd.Cancel = func() error { return nil }
	b.cfg.logAgentCommand(cmd, newAgentCommandLogArgs(args))
	cmd.WaitDelay = 10 * time.Second
	if opts.Cwd != "" {
		cmd.Dir = opts.Cwd
	}
	cmd.Env = buildWarmProcessEnv(b.cfg.Env)
	if err := claudeRootSudoPreflight(args, cmd.Env); err != nil {
		return nil, err
	}

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, fmt.Errorf("claude stdout pipe: %w", err)
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, fmt.Errorf("claude stdin pipe: %w", err)
	}

	var stderrLog io.Writer = io.Discard
	if !b.cfg.PrivateInput {
		stderrLog = newLogWriter(b.cfg.Logger, "[claude:stderr] ")
	}
	stderrBuf := newStderrTail(stderrLog, agentStderrTailBytes)
	cmd.Stderr = stderrBuf

	if err := startOwnedProcessTree(cmd, b.cfg.Logger); err != nil {
		_ = stdin.Close()
		return nil, fmt.Errorf("start claude: %w", err)
	}
	mcpFileCleanup = nil

	proc := &claudeWarmProcess{
		cmd:           cmd,
		stdin:         stdin,
		stdout:        stdout,
		stderrBuf:     stderrBuf,
		mcpConfigPath: mcpConfigPath,
		pid:           cmd.Process.Pid,
		lines:         make(chan claudeWarmLine, 256),
		stopRead:      make(chan struct{}),
		procDone:      make(chan struct{}),
	}
	if opts.ResumeSessionID != "" {
		proc.setSessionID(opts.ResumeSessionID)
	}

	go func() {
		scanner := newAgentStreamScanner(stdout)
	scanLoop:
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line == "" {
				continue
			}
			select {
			case proc.lines <- claudeWarmLine{text: line}:
			case <-proc.stopRead:
				break scanLoop
			}
		}
		if err := scanner.Err(); err != nil {
			select {
			case proc.lines <- claudeWarmLine{err: err}:
			case <-proc.stopRead:
			}
			_ = stdout.Close()
		}
		proc.closeStdin()
		exitErr := waitOwnedProcessTree(cmd)
		releaseProcessGroup(cmd)
		proc.exitMu.Lock()
		proc.exitErr = exitErr
		proc.exitMu.Unlock()
		close(proc.lines)
		close(proc.procDone)
	}()

	b.cfg.Logger.Info("claude started (warm-eligible)", "pid", proc.pid, "cwd", opts.Cwd, "model", opts.Model)
	return proc, nil
}

func (b *claudeBackend) executeWarm(ctx context.Context, prompt string, opts ExecOptions) (*Session, error) {
	execPath := b.cfg.ExecutablePath
	if execPath == "" {
		execPath = "claude"
	}
	if _, err := exec.LookPath(execPath); err != nil {
		return nil, fmt.Errorf("claude executable not found at %q: %w", execPath, err)
	}

	key := b.buildWarmPoolKey(execPath, opts)
	var proc *claudeWarmProcess
	reusedWarm := false

	if opts.ResumeSessionID != "" {
		if raw := opts.WarmPool.Acquire(key); raw != nil {
			if candidate, ok := raw.(*claudeWarmProcess); ok && candidate.Alive() && candidate.SessionID() == opts.ResumeSessionID {
				proc = candidate
				reusedWarm = true
				b.cfg.Logger.Info("claude warm pool hit",
					"pid", proc.pid,
					"session_id", proc.SessionID(),
					"scope", opts.WarmSessionScope,
				)
			} else {
				raw.Close()
			}
		}
	} else {
		// Starting a fresh session without ResumeSessionID must never inherit
		// conversation history from a previously parked process.
		opts.WarmPool.Evict(key)
	}

	if proc == nil {
		var err error
		proc, err = b.startWarmProcess(execPath, opts)
		if err != nil {
			return nil, err
		}
	}

	timeout := opts.Timeout
	runCtx, cancel := runContext(ctx, timeout)

	msgCh := make(chan Message, 256)
	resCh := make(chan Result, 1)

	go func() {
		defer cancel()
		defer close(msgCh)
		defer close(resCh)

		startTime := time.Now()

		// Write the user frame asynchronously so stdout draining cannot deadlock
		// against stdin backpressure. If a reused warm process died between
		// Acquire and Write, transparently fall back to a fresh cold start.
		writePrompt := func(target *claudeWarmProcess) <-chan error {
			ch := make(chan error, 1)
			go func() {
				ch <- writeClaudeInput(target.lockedStdin(), prompt)
			}()
			return ch
		}

		writeDone := writePrompt(proc)
		if reusedWarm {
			// Wait briefly for the prompt write to confirm the pipe is still open;
			// writing a single JSON frame to an idle warm process completes in <1ms.
			select {
			case err := <-writeDone:
				if err != nil {
					b.cfg.Logger.Info("claude warm process pipe closed; falling back to fresh spawn",
						"pid", proc.pid,
						"error", err,
					)
					proc.Close()
					fresh, startErr := b.startWarmProcess(execPath, opts)
					if startErr != nil {
						resCh <- Result{
							Status:        "failed",
							Error:         startErr.Error(),
							DurationMs:    time.Since(startTime).Milliseconds(),
							ProcessExited: proc.ProcessExited(),
						}
						return
					}
					proc = fresh
					reusedWarm = false
					writeDone = writePrompt(proc)
				} else {
					done := make(chan error, 1)
					done <- nil
					writeDone = done
				}
			case <-runCtx.Done():
				proc.Close()
				<-writeDone
				resCh <- Result{
					Status:        "aborted",
					Error:         "execution cancelled",
					DurationMs:    time.Since(startTime).Milliseconds(),
					ProcessExited: proc.ProcessExited(),
				}
				return
			}
		}

		var lastAssistantText string
		var finalResultText string
		sawResult := false
		resultIsError := false
		terminalReasonError := ""
		diagnosticCode, diagnosticModel := "", ""
		sessionID := proc.SessionID()
		sawAsyncLaunch := false
		usage := make(map[string]TokenUsage)
		eventCount := 0
		invalidEventCount := 0
		assistantEventCount := 0
		toolUseCount := 0
		unreadableAssistantCount := 0
		streamedText := false
		streamedThinking := false
		var scanErr error

		if reusedWarm && sessionID != "" {
			trySend(msgCh, Message{Type: MessageStatus, Status: "running", SessionID: sessionID})
		}

		turnFinished := make(chan struct{})
		go func() {
			select {
			case <-turnFinished:
				return
			case <-runCtx.Done():
				proc.Close()
			}
		}()

	stream:
		for {
			select {
			case <-runCtx.Done():
				proc.Close()
				break stream
			case line, ok := <-proc.lines:
				if !ok {
					break stream
				}
				if line.err != nil {
					scanErr = line.err
					proc.Close()
					break stream
				}
				var msg claudeSDKMessage
				if err := json.Unmarshal([]byte(line.text), &msg); err != nil {
					invalidEventCount++
					continue
				}
				eventCount++

				switch msg.Type {
				case "stream_event":
					b.handleStreamEvent(msg.Event, msgCh, &streamedText, &streamedThinking)
				case "assistant":
					assistantEventCount++
					turn := b.handleAssistantWithStreamState(msg, msgCh, usage, &streamedText, &streamedThinking)
					toolUseCount += turn.toolUses
					if !turn.understood {
						unreadableAssistantCount++
					}
					lastAssistantText = turn.resolveFallback(lastAssistantText)
				case "user":
					if b.handleUser(msg, msgCh) {
						sawAsyncLaunch = true
					}
				case "system":
					if msg.SessionID != "" {
						sessionID = msg.SessionID
						proc.setSessionID(sessionID)
					}
					b.emitClaudeSystemStatus(msg, msgCh, sessionID)
				case "result":
					diagnosticCode = msg.TerminalReason
					if diagnosticCode == "" {
						diagnosticCode = msg.Subtype
					}
					diagnosticModel = msg.Model
					sawResult = true
					finalResultText = msg.ResultText
					resultIsError = msg.IsError
					terminalReasonError = claudeTerminalReasonFailure(msg.TerminalReason, msg.ResultText)
					if resultUsage := claudeResultUsage(msg, opts.Model); len(resultUsage) > 0 {
						usage = resultUsage
					}
					if msg.SessionID != "" {
						sessionID = msg.SessionID
						proc.setSessionID(sessionID)
					}
					break stream
				case "log":
					if msg.Log != nil {
						trySend(msgCh, Message{
							Type:    MessageLog,
							Level:   msg.Log.Level,
							Content: msg.Log.Message,
						})
					}
				case "control_request":
					b.handleControlRequest(msg, proc.lockedStdin())
				}
			}
		}

		close(turnFinished)

		var writeErr error
		select {
		case writeErr = <-writeDone:
		default:
			proc.Close()
			writeErr = <-writeDone
		}

		keepWarm := sawResult &&
			!resultIsError &&
			terminalReasonError == "" &&
			!sawAsyncLaunch &&
			scanErr == nil &&
			writeErr == nil &&
			runCtx.Err() == nil &&
			sessionID != "" &&
			proc.Alive()

		var exitErr error
		var stderrTail string
		if keepWarm {
			opts.WarmPool.Release(key, proc)
		} else {
			proc.Close()
			exitErr = proc.ExitErr()
			stderrTail = proc.stderrBuf.Tail()
		}

		duration := time.Since(startTime)
		completionGuardError := ""
		if sawAsyncLaunch {
			completionGuardError = "claude launched an async background task; Multica-managed runs require foreground execution"
		}
		finalStatus, finalOutput, finalError := finalizeStreamResult(
			"claude",
			timeout,
			runCtx.Err(),
			writeErr,
			exitErr,
			sessionID,
			streamTerminalState{
				lastAssistantText:   lastAssistantText,
				finalResultText:     finalResultText,
				sawResult:           sawResult,
				resultIsError:       resultIsError,
				scanErr:             scanErr,
				terminalReasonError: terminalReasonError,
			},
			completionGuardError,
		)

		if b.cfg.PrivateInput {
			stderrTail = sanitizeAgentDiagnostic(stderrTail)
		}
		if finalError != "" && stderrTail != "" {
			finalError = withAgentStderr(finalError, "claude", stderrTail)
		}

		logStreamProtocolObservation(b.cfg.Logger, streamProtocolObservation{
			provider:                   "claude",
			cliVersion:                 b.cfg.CLIVersion,
			model:                      opts.Model,
			exitCode:                   streamProcessExitCode(exitErr),
			eventCount:                 eventCount,
			invalidEventCount:          invalidEventCount,
			assistantEventCount:        assistantEventCount,
			toolUseCount:               toolUseCount,
			sawResult:                  sawResult,
			resultIsError:              resultIsError,
			resultBytes:                len(finalResultText),
			lastAssistantBytes:         len(lastAssistantText),
			scannerError:               scanErr != nil,
			unreadableAssistantCount:   unreadableAssistantCount,
			anthropicBaseURLConfigured: strings.TrimSpace(b.cfg.Env["ANTHROPIC_BASE_URL"]) != "",
		})

		b.cfg.Logger.Info("claude finished",
			"pid", proc.pid,
			"status", finalStatus,
			"warm_reused", reusedWarm,
			"kept_warm", keepWarm,
			"duration", duration.Round(time.Millisecond).String(),
		)

		resumeRejected := resumeWasRejected(opts.ResumeSessionID, sessionID, finalStatus == "failed", finalError, stderrTail)
		reportedSessionID := resolveSessionID(opts.ResumeSessionID, sessionID, finalStatus == "failed", finalError, stderrTail)

		var failureDiag *protocol.FailureDiagnostic
		if finalStatus == "failed" || finalStatus == "timeout" {
			failureDiag = taskfailure.StructuredDiagnostic(finalError, "claude", opts.Model, diagnosticCode)
			failureDiag.RuntimeVersion = b.cfg.CLIVersion
			if sawResult {
				failureDiag.Stage = "inference"
				if failureDiag.Reason == string(taskfailure.ReasonAgentModelNotFoundOrUnavailable) || failureDiag.Reason == string(taskfailure.ReasonAgentMissingConfig) {
					failureDiag.Stage = "model_resolution"
				}
			}
			failureDiag.ResolvedModel = diagnosticModel
			if diagnosticModel != "" && opts.Model == "" {
				failureDiag.ModelSource = "runtime_default"
			}
			failureDiag = taskfailure.NormalizeDiagnostic(failureDiag, b.cfg.PrivateInput)
		}

		resCh <- Result{
			Status:            finalStatus,
			Output:            finalOutput,
			Error:             finalError,
			SessionID:         reportedSessionID,
			ResumeRejected:    resumeRejected,
			Usage:             usage,
			DurationMs:        duration.Milliseconds(),
			WarmReused:        reusedWarm,
			ProcessExited:     proc.ProcessExited(),
			FailureDiagnostic: failureDiag,
		}
	}()

	return &Session{
		Messages: msgCh,
		Result:   resCh,
	}, nil
}
