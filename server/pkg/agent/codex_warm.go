package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/multica-ai/multica/server/pkg/protocol"
	"github.com/multica-ai/multica/server/pkg/taskfailure"
)

func (c *codexClient) setThreadID(id string) {
	c.turnStateMu.Lock()
	c.threadID = id
	c.turnStateMu.Unlock()
}

func (c *codexClient) getThreadID() string {
	c.turnStateMu.Lock()
	defer c.turnStateMu.Unlock()
	return c.threadID
}

func (c *codexClient) setTurnID(id string) {
	c.turnStateMu.Lock()
	c.turnID = id
	c.turnStateMu.Unlock()
}

func (c *codexClient) getTurnID() string {
	c.turnStateMu.Lock()
	defer c.turnStateMu.Unlock()
	return c.turnID
}

func (c *codexClient) markTurnCompleted() bool {
	c.turnStateMu.Lock()
	defer c.turnStateMu.Unlock()
	if c.turnCompleted {
		return false
	}
	c.turnCompleted = true
	return true
}

func (c *codexClient) resetForNextTurn() {
	c.turnStateMu.Lock()
	c.turnID = ""
	c.turnCompleted = false
	c.turnStateMu.Unlock()

	c.turnErrorMu.Lock()
	c.turnError = ""
	c.failureDiagnostic = nil
	c.turnErrorMu.Unlock()

	c.usageMu.Lock()
	c.usage = TokenUsage{}
	c.usageMu.Unlock()
}

type codexWarmTurnSink struct {
	acceptNotification      func(method string, params map[string]any) bool
	onDiscardedNotification func(method string, params map[string]any)
	onMessage               func(Message)
	onFinalAnswer           func(string)
	onSemanticActivity      func(string)
	onTurnDone              func(bool)
}

type codexWarmProcess struct {
	cmd        *exec.Cmd
	stdin      io.WriteCloser
	stderrBuf  *stderrTail
	client     *codexClient
	readerDone chan struct{}
	procDone   chan struct{}
	pid        int

	activeTurn atomic.Pointer[codexWarmTurnSink]

	sessionIDMu sync.RWMutex
	sessionID   string

	closeOnce sync.Once
	closed    atomic.Bool
}

func (p *codexWarmProcess) setSessionID(id string) {
	if id == "" {
		return
	}
	p.sessionIDMu.Lock()
	p.sessionID = id
	p.sessionIDMu.Unlock()
}

func (p *codexWarmProcess) SessionID() string {
	p.sessionIDMu.RLock()
	defer p.sessionIDMu.RUnlock()
	return p.sessionID
}

func (p *codexWarmProcess) Alive() bool {
	if p == nil || p.closed.Load() {
		return false
	}
	select {
	case <-p.readerDone:
		return false
	default:
		return true
	}
}

// ProcessExited returns affirmative process-reap evidence once the warm
// process's wait goroutine has reaped the child and closed procDone.
func (p *codexWarmProcess) ProcessExited() bool {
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

func (p *codexWarmProcess) Close() {
	if p == nil {
		return
	}
	p.closeOnce.Do(func() {
		p.closed.Store(true)
		p.activeTurn.Store(nil)
		_ = p.stdin.Close()

		grace := codexGracefulShutdown()
		select {
		case <-p.procDone:
		case <-time.After(grace):
			if p.cmd != nil && p.cmd.Process != nil {
				signalProcessGroup(p.cmd, syscall.SIGKILL)
			}
			<-p.procDone
		}
	})
}

func (b *codexBackend) canUseWarmPool(opts ExecOptions) bool {
	return opts.WarmPool != nil &&
		opts.WarmPool.Enabled() &&
		opts.WarmSessionScope != "" &&
		opts.Knowledge == nil &&
		!opts.ForkSession &&
		!opts.CodexEphemeral
}

func (b *codexBackend) buildWarmPoolKey(execPath string, opts ExecOptions) WarmPoolKey {
	cfg := struct {
		ExecPath        string          `json:"exec_path"`
		LaunchPrefix    []string        `json:"launch_prefix"`
		Model           string          `json:"model"`
		ExtraArgs       []string        `json:"extra_args"`
		CustomArgs      []string        `json:"custom_args"`
		McpConfig       json.RawMessage `json:"mcp_config"`
		McpSchemaDigest string          `json:"mcp_schema_digest,omitempty"`
		ThinkingLevel   string          `json:"thinking_level"`
		ServiceTier     string          `json:"service_tier"`
	}{
		ExecPath:        execPath,
		LaunchPrefix:    b.cfg.LaunchPrefix,
		Model:           opts.Model,
		ExtraArgs:       opts.ExtraArgs,
		CustomArgs:      opts.CustomArgs,
		McpConfig:       opts.McpConfig,
		McpSchemaDigest: opts.McpSchemaDigest,
		ThinkingLevel:   opts.ThinkingLevel,
		ServiceTier:     opts.ServiceTier,
	}
	return WarmPoolKey{
		Provider:          "codex",
		RuntimeID:         b.cfg.RuntimeID,
		AgentID:           opts.WarmAgentID,
		SessionScopeKey:   opts.WarmSessionScope,
		WorkDir:           opts.Cwd,
		LaunchFingerprint: computeWarmLaunchFingerprint(cfg, b.cfg.Env),
	}
}

func (b *codexBackend) startWarmProcess(ctx context.Context, execPath string, opts ExecOptions) (*codexWarmProcess, error) {
	handshakeTimeout, threadHandshakeTimeout := resolveCodexHandshakeTimeouts(opts)

	codexHome := strings.TrimSpace(b.cfg.Env["CODEX_HOME"])
	if codexHome != "" {
		if err := ensureCodexMcpConfig(filepath.Join(codexHome, "config.toml"), opts.McpConfig, b.cfg.Logger); err != nil {
			return nil, fmt.Errorf("apply codex mcp_config: %w", err)
		}
	} else if hasManagedCodexMcpConfig(opts.McpConfig) {
		return nil, fmt.Errorf("codex: mcp_config is set but CODEX_HOME env var is not configured; cannot apply managed MCP")
	}

	runtimeCmd := b.cfg.commandAt(execPath)
	if codexHome != "" {
		opts.ExtraArgs = filterCodexShellEnvConfigOverrides(opts.ExtraArgs, b.cfg.Logger)
		opts.CustomArgs = filterCodexShellEnvConfigOverrides(opts.CustomArgs, b.cfg.Logger)
		runtimeCmd = runtimeCmd.withFilteredPrefix(func(prefix []string) []string {
			return filterCodexShellEnvConfigOverrides(prefix, b.cfg.Logger)
		})
	}
	if hasManagedCodexMcpConfig(opts.McpConfig) {
		runtimeCmd = runtimeCmd.withFilteredPrefix(func(prefix []string) []string {
			return filterCodexCustomConfigOverrides(prefix, b.cfg.Logger)
		})
	}
	if opts.ServiceTier == codexFastServiceTier {
		runtimeCmd = runtimeCmd.withFilteredPrefix(func(prefix []string) []string {
			return stripCodexFastModeConflicts(prefix, b.cfg.Logger)
		})
	}
	codexArgs := buildCodexArgs(opts, b.cfg.Logger)

	// Warm codex app-server outlives a single turn; lifecycle termination is
	// driven explicitly via codexWarmProcess.Close().
	cmd := runtimeCmd.exec(context.Background(), codexArgs...)
	hideAgentWindow(cmd)
	cmd.Cancel = func() error {
		if cmd.Process != nil {
			signalProcessGroup(cmd, syscall.SIGKILL)
		}
		return nil
	}
	cmd.WaitDelay = codexProcessWaitDelay()
	b.cfg.logAgentCommand(cmd, newAgentCommandLogArgs(codexArgs, trustAgentCommandPositional(0, "app-server")))
	if opts.Cwd != "" {
		cmd.Dir = opts.Cwd
	}
	cmd.Env = buildWarmProcessEnv(b.cfg.Env)

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, fmt.Errorf("codex stdout pipe: %w", err)
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, fmt.Errorf("codex stdin pipe: %w", err)
	}
	stderrBuf := newStderrTail(io.Discard, codexStderrTailBytes)
	cmd.Stderr = stderrBuf

	if err := startOwnedProcessTree(cmd, b.cfg.Logger); err != nil {
		_ = stdin.Close()
		return nil, fmt.Errorf("start codex: %w", err)
	}

	proc := &codexWarmProcess{
		cmd:        cmd,
		stdin:      stdin,
		stderrBuf:  stderrBuf,
		readerDone: make(chan struct{}),
		procDone:   make(chan struct{}),
		pid:        cmd.Process.Pid,
	}

	c := &codexClient{
		cfg:                    b.cfg,
		stdin:                  stdin,
		pending:                make(map[int]*pendingRPC),
		processDone:            make(chan struct{}),
		handshakeTimeout:       handshakeTimeout,
		threadHandshakeTimeout: threadHandshakeTimeout,
		pid:                    cmd.Process.Pid,
		attempt:                1,
		notificationProtocol:   "unknown",
		acceptNotification: func(method string, params map[string]any) bool {
			if sink := proc.activeTurn.Load(); sink != nil && sink.acceptNotification != nil {
				return sink.acceptNotification(method, params)
			}
			return false
		},
		onDiscardedNotification: func(method string, params map[string]any) {
			if sink := proc.activeTurn.Load(); sink != nil && sink.onDiscardedNotification != nil {
				sink.onDiscardedNotification(method, params)
			}
		},
		onMessage: func(msg Message) {
			if sink := proc.activeTurn.Load(); sink != nil && sink.onMessage != nil {
				sink.onMessage(msg)
			}
		},
		onFinalAnswer: func(text string) {
			if sink := proc.activeTurn.Load(); sink != nil && sink.onFinalAnswer != nil {
				sink.onFinalAnswer(text)
			}
		},
		onSemanticActivity: func(desc string) {
			if sink := proc.activeTurn.Load(); sink != nil && sink.onSemanticActivity != nil {
				sink.onSemanticActivity(desc)
			}
		},
		onTurnDone: func(aborted bool) {
			if sink := proc.activeTurn.Load(); sink != nil && sink.onTurnDone != nil {
				sink.onTurnDone(aborted)
			}
		},
	}
	proc.client = c

	go func() {
		defer close(proc.procDone)
		scanner := newAgentStreamScanner(stdout)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line == "" {
				continue
			}
			c.handleLine(line)
		}
		if err := scanner.Err(); err != nil {
			c.markProcessExited(fmt.Errorf("%w: %w", errCodexProcessExited, err))
		} else {
			c.markProcessExited(errCodexProcessExited)
		}
		close(proc.readerDone)
		_ = stdin.Close()
		_ = waitOwnedProcessTree(cmd)
		releaseProcessGroup(cmd)
	}()

	// Perform initialize handshake once for this warm process.
	_, err = c.request(ctx, "initialize", map[string]any{
		"clientInfo": map[string]any{
			"name":    "multica-agent-sdk",
			"title":   "Multica Agent SDK",
			"version": "0.2.0",
		},
		"capabilities": map[string]any{
			"experimentalApi": true,
		},
	})
	if err != nil {
		proc.Close()
		return nil, fmt.Errorf("codex initialize failed: %w", err)
	}
	c.notify("initialized")

	b.cfg.Logger.Info("codex started (warm-eligible)", "pid", proc.pid, "cwd", opts.Cwd, "model", opts.Model)
	return proc, nil
}

func (b *codexBackend) executeWarm(ctx context.Context, prompt string, opts ExecOptions) (*Session, error) {
	execPath := b.cfg.ExecutablePath
	if execPath == "" {
		execPath = "codex"
	}
	if _, err := exec.LookPath(execPath); err != nil {
		return nil, fmt.Errorf("codex executable not found at %q: %w", execPath, err)
	}

	timeout := opts.Timeout
	semanticInactivityTimeout := opts.SemanticInactivityTimeout
	if semanticInactivityTimeout == 0 {
		semanticInactivityTimeout = defaultCodexSemanticInactivityTimeout
	}

	key := b.buildWarmPoolKey(execPath, opts)
	var proc *codexWarmProcess
	reusedWarm := false

	if opts.ResumeSessionID != "" {
		if raw := opts.WarmPool.Acquire(key); raw != nil {
			if candidate, ok := raw.(*codexWarmProcess); ok && candidate.Alive() && candidate.SessionID() == opts.ResumeSessionID {
				proc = candidate
				reusedWarm = true
				b.cfg.Logger.Info("codex warm pool hit",
					"pid", proc.pid,
					"thread_id", proc.SessionID(),
					"scope", opts.WarmSessionScope,
				)
			} else {
				raw.Close()
			}
		}
	} else {
		opts.WarmPool.Evict(key)
	}

	runCtx, cancel := runContext(ctx, timeout)
	msgCh := make(chan Message, 256)
	resCh := make(chan Result, 1)

	go func() {
		defer cancel()
		defer close(msgCh)
		defer close(resCh)

		startTime := time.Now()
		finalStatus := "completed"
		var finalError string
		configuredDiagnosticModel := strings.TrimSpace(opts.Model)
		buildFailureDiag := func(client *codexClient, status, errMsg, stage string) *protocol.FailureDiagnostic {
			if status != "failed" && status != "timeout" {
				return nil
			}
			var diag *protocol.FailureDiagnostic
			var resolvedModel, modelProvider string
			if client != nil {
				client.turnErrorMu.Lock()
				diag = taskfailure.NormalizeDiagnostic(client.failureDiagnostic, false)
				resolvedModel = client.diagnosticResolvedModel
				modelProvider = client.diagnosticModelProvider
				client.turnErrorMu.Unlock()
			}
			if diag == nil {
				diag = taskfailure.BasicDiagnostic(errMsg, "codex", configuredDiagnosticModel)
				diag.Stage = stage
			}
			diag.RuntimeVersion = strings.TrimSpace(b.cfg.CodexVersion)
			diag.ResolvedModel = resolvedModel
			diag.ModelProvider = modelProvider
			if resolvedModel != "" && configuredDiagnosticModel == "" {
				diag.ModelSource = "runtime_default"
			}
			diag.ConfiguredModel = configuredDiagnosticModel
			if configuredDiagnosticModel != "" {
				diag.ModelSource = "explicit"
			}
			return taskfailure.NormalizeDiagnostic(diag, b.cfg.PrivateInput || opts.Knowledge != nil || opts.CodexEphemeral)
		}

		threadResumed := reusedWarm
		startFresh := func() (*codexClient, bool, error) {
			fresh, err := b.startWarmProcess(runCtx, execPath, opts)
			if err != nil {
				return nil, true, err
			}
			threadID, resumed, err := fresh.client.startOrResumeThread(runCtx, opts, b.cfg.Logger)
			if err != nil {
				fresh.Close()
				return fresh.client, fresh.ProcessExited(), err
			}
			fresh.client.setThreadID(threadID)
			fresh.setSessionID(threadID)
			proc = fresh
			reusedWarm = false
			threadResumed = resumed
			return fresh.client, false, nil
		}

		if proc == nil {
			if failedClient, exited, err := startFresh(); err != nil {
				errMsg := err.Error()
				resCh <- Result{
					Status:            "failed",
					Error:             errMsg,
					DurationMs:        time.Since(startTime).Milliseconds(),
					ResumeRejected:    isCodexResumeOverflow(opts, err),
					ProcessExited:     exited,
					FailureDiagnostic: buildFailureDiag(failedClient, "failed", errMsg, "thread_setup"),
				}
				return
			}
		}

		runTurnOnProc := func(target *codexWarmProcess, resumed bool) (string, string, string, map[string]TokenUsage, bool, error) {
			c := target.client
			c.resetForNextTurn()

			semanticActivityCh := make(chan string, 256)
			turnDone := make(chan bool, 1)
			turnNotificationGate := &codexTurnNotificationGate{}
			var outputMu sync.Mutex
			var finalAnswer, lastAgentMessage string

			sink := &codexWarmTurnSink{
				acceptNotification: turnNotificationGate.accept,
				onMessage: func(msg Message) {
					if !b.cfg.PrivateInput {
						logCodexAgentMessage(b.cfg.Logger, msg)
					}
					if msg.Type == MessageText {
						outputMu.Lock()
						lastAgentMessage = msg.Content
						outputMu.Unlock()
					}
					activity := describeCodexSemanticActivity(msg)
					trySend(msgCh, msg)
					trySendString(semanticActivityCh, activity)
				},
				onFinalAnswer: func(text string) {
					outputMu.Lock()
					finalAnswer = text
					outputMu.Unlock()
				},
				onSemanticActivity: func(desc string) {
					trySendString(semanticActivityCh, desc)
				},
				onTurnDone: func(aborted bool) {
					select {
					case turnDone <- aborted:
					default:
					}
				},
			}
			target.activeTurn.Store(sink)
			defer target.activeTurn.Store(nil)

			threadID := target.SessionID()
			turnParams := map[string]any{
				"threadId": threadID,
				"input":    codexTurnInput(prompt, opts.ResumeExpected, resumed, opts.ResumeContinuityNotice),
			}
			applyCodexReasoningEffort(turnParams, opts.ThinkingLevel)
			applyCodexServiceTier(turnParams, opts.ServiceTier)

			turnNotificationGate.arm()
			_, err := c.request(runCtx, "turn/start", turnParams)
			if err != nil {
				return "failed", "", "", nil, false, err
			}

			semanticTimer := time.NewTimer(semanticInactivityTimeout)
			defer semanticTimer.Stop()

			status := "completed"
			errStr := ""
			waiting := true
			for waiting {
				select {
				case aborted := <-turnDone:
					waiting = false
					if aborted {
						status = "aborted"
						if errMsg := c.getTurnError(); errMsg != "" {
							errStr = errMsg
						} else {
							errStr = "turn was aborted"
						}
					} else if errMsg := c.getTurnError(); errMsg != "" {
						status = "failed"
						errStr = errMsg
					}
				case <-semanticActivityCh:
					resetTimer(semanticTimer, semanticInactivityTimeout)
				case <-semanticTimer.C:
					waiting = false
					status = "timeout"
					errStr = fmt.Sprintf("codex stalled: no semantic activity for %s", semanticInactivityTimeout)
				case <-runCtx.Done():
					waiting = false
					if runCtx.Err() == context.DeadlineExceeded {
						status = "timeout"
						errStr = fmt.Sprintf("codex timed out after %s", timeout)
					} else {
						status = "aborted"
						errStr = "execution cancelled"
					}
				case <-c.processDone:
					waiting = false
					select {
					case aborted := <-turnDone:
						if aborted {
							status = "aborted"
							errStr = "turn was aborted"
						} else if errMsg := c.getTurnError(); errMsg != "" {
							status = "failed"
							errStr = errMsg
						}
					default:
						status = "failed"
						errStr = fmt.Sprintf("codex process exited unexpectedly: %v", c.processErr)
					}
				}
			}

			outputMu.Lock()
			output := finalAnswer
			if output == "" {
				output = lastAgentMessage
			}
			outputMu.Unlock()

			usage := map[string]TokenUsage{}
			c.usageMu.Lock()
			u := c.usage
			c.usageMu.Unlock()
			if u.InputTokens > 0 || u.OutputTokens > 0 || u.CacheReadTokens > 0 || u.CacheWriteTokens > 0 {
				modelKey := opts.Model
				if modelKey == "" {
					modelKey = c.diagnosticResolvedModel
				}
				if modelKey == "" {
					modelKey = "codex"
				}
				usage[modelKey] = u
			}

			keep := status == "completed" && errStr == "" && runCtx.Err() == nil && target.Alive()
			return status, output, errStr, usage, keep, nil
		}

		status, output, errStr, usage, keepWarm, startTurnErr := runTurnOnProc(proc, threadResumed)
		if startTurnErr != nil && reusedWarm && runCtx.Err() == nil {
			b.cfg.Logger.Info("codex warm process turn/start failed; falling back to fresh spawn",
				"pid", proc.pid,
				"error", startTurnErr,
			)
			proc.Close()
			oldExited := proc.ProcessExited()
			if failedClient, freshExited, err := startFresh(); err != nil {
				errMsg := err.Error()
				resCh <- Result{
					Status:            "failed",
					Error:             errMsg,
					DurationMs:        time.Since(startTime).Milliseconds(),
					ResumeRejected:    isCodexResumeOverflow(opts, err),
					ProcessExited:     oldExited && freshExited,
					FailureDiagnostic: buildFailureDiag(failedClient, "failed", errMsg, "thread_setup"),
				}
				return
			}
			reusedWarm = false
			status, output, errStr, usage, keepWarm, startTurnErr = runTurnOnProc(proc, threadResumed)
		}

		if startTurnErr != nil {
			proc.Close()
			finalStatus = "failed"
			finalError = withAgentStderr(fmt.Sprintf("codex turn/start failed: %v", startTurnErr), "codex", sanitizeCodexDiagnostic(proc.stderrBuf.Tail()))
			resCh <- Result{
				Status:            finalStatus,
				Error:             finalError,
				DurationMs:        time.Since(startTime).Milliseconds(),
				ProcessExited:     proc.ProcessExited(),
				FailureDiagnostic: buildFailureDiag(proc.client, finalStatus, finalError, "turn_start"),
			}
			return
		}

		sessionID := proc.SessionID()
		if keepWarm {
			opts.WarmPool.Release(key, proc)
		} else {
			proc.Close()
			if errStr != "" && status == "failed" {
				errStr = withAgentStderr(errStr, "codex", sanitizeCodexDiagnostic(proc.stderrBuf.Tail()))
			}
		}

		b.cfg.Logger.Info("codex finished",
			"pid", proc.pid,
			"status", status,
			"warm_reused", reusedWarm,
			"kept_warm", keepWarm,
			"duration", time.Since(startTime).Round(time.Millisecond).String(),
		)

		resCh <- Result{
			Status:            status,
			Output:            output,
			Error:             errStr,
			SessionID:         sessionID,
			Usage:             usage,
			DurationMs:        time.Since(startTime).Milliseconds(),
			WarmReused:        reusedWarm,
			ProcessExited:     proc.ProcessExited(),
			FailureDiagnostic: buildFailureDiag(proc.client, status, errStr, "turn"),
		}
	}()

	return &Session{
		Messages: msgCh,
		Result:   resCh,
	}, nil
}
