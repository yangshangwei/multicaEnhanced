package protocol

import "encoding/json"

const (
	DaemonCapabilitySkillBundlesV1      = "skill-bundles-v1"
	DaemonCapabilityCoalescedCommentsV1 = "coalesced-comments-v1"
	DaemonCapabilityExecutionManifestV1 = "execution-manifest-v1"
	DaemonCapabilityAgentSkillV1        = "agent-skill-v1"
	DaemonCapabilityRemoteMCPV1         = "remote-mcp-v1"
	// DaemonCapabilityLocalWorktreeV1 advertises that the daemon implements
	// worktree mode for local_directory resources (execution_mode=worktree).
	//
	// This is a CAPABILITY rather than a version check on purpose. The failure
	// mode of getting it wrong is not a missing field — a daemon without the
	// implementation json-skips execution_mode and runs the task IN PLACE,
	// editing the working copy the user asked to isolate. Version strings
	// cannot answer that reliably: a git-describe dev build ("v0.4.21-24-g…")
	// is deliberately exempted from the version floor so `make daemon` stays
	// unblocked, which let exactly such a daemon through (MUL-5707). A daemon
	// that implements the mode says so; one that does not, cannot.
	DaemonCapabilityLocalWorktreeV1 = "local-worktree-v1"
	// DaemonCapabilitySourceContextQuickCreateV1 advertises support for the
	// two-section quick-create prompt that keeps a new instruction separate
	// from immutable historical source context.
	DaemonCapabilitySourceContextQuickCreateV1 = "source_context_quick_create_v1"

	// DaemonCapabilityRPCV1 advertises that the daemon can carry
	// request/response RPCs over the WebSocket control connection (MUL-4257).
	// Gated so only daemons+servers that both support it route claim over WS;
	// everyone else keeps using the HTTP claim endpoint.
	DaemonCapabilityRPCV1 = "rpc-v1"

	// DaemonCapabilityHeartbeatBatchV1 advertises server support for batched
	// WebSocket heartbeats (daemon:heartbeat_batch / daemon:heartbeat_batch_ack),
	// collapsing N per-runtime heartbeat frames into a single frame per tick.
	DaemonCapabilityHeartbeatBatchV1 = "heartbeat-batch-v1"

	// DaemonCapabilityManagedInstallationV1 is advertised only by a verified,
	// workspace-bound management client, never the discovery PAT client.
	DaemonCapabilityManagedInstallationV1 = "managed_installation_v1"

	// Advertised only after the managed daemon initializes its durable receipt store.
	DaemonCapabilityAdminCancelAckV1 = "admin_cancel_ack_v1"

	// DaemonCapabilityBudgetUsageV1 is advertised only by a daemon whose usage
	// report journal is usable: it reports what each provider invocation of a
	// claimed attempt used, as one batch per attempt (budget usage protocol v1).
	DaemonCapabilityBudgetUsageV1 = "budget-usage-v1"

	// AppCapabilityChatDraftRestoreV1 is advertised (X-Client-Capabilities) by
	// app clients that understand the durable draft-restore recovery path:
	// chat:cancel_finalized as an invalidation hint plus the draft-restores
	// endpoint. Cancelling a started-but-empty chat task defers the
	// empty/non-empty judgment (#5219), so its cancel response carries no
	// synchronous restore — a client without this capability would silently
	// drop the user's prompt, and keeps the legacy synchronous restore instead.
	AppCapabilityChatDraftRestoreV1 = "chat-draft-restore-v1"

	// AppCapabilityCollaborationDiscussionActivityV1 is advertised through
	// X-Client-Capabilities by clients that can read discussion activity kinds.
	// Older clients retain the generic event shape their closed enums accept.
	AppCapabilityCollaborationDiscussionActivityV1 = "collaboration-discussion-activity-v1"
)

// ChatQuickAction is a server-validated follow-up attached to one assistant
// reply. Label is the concise chip text; Prompt is the full next user turn.
type ChatQuickAction struct {
	Label   string `json:"label"`
	Prompt  string `json:"prompt"`
	Primary bool   `json:"primary,omitempty"`
}

// RPCRequestPayload is the generic daemon→server request envelope carried in a
// protocol.Message of type EventDaemonRPCRequest. RequestID correlates the
// response; Method selects the server-side handler (e.g. "tasks.claim"); Body
// is the method-specific request JSON.
type RPCRequestPayload struct {
	RequestID string          `json:"request_id"`
	Method    string          `json:"method"`
	Body      json.RawMessage `json:"body,omitempty"`
	// TimeoutMs is the server-side execution budget in milliseconds. The server
	// bounds the handler's context by it so a slow RPC is cancelled (its work
	// rolled back) rather than committing after the daemon has already timed
	// out waiting and fallen back to HTTP (MUL-4257). 0 means no server-side
	// bound (connection-lifetime only).
	TimeoutMs int64 `json:"timeout_ms,omitempty"`
}

// RPCResponsePayload is the server→daemon reply, carried in a
// protocol.Message of type EventDaemonRPCResponse. RequestID echoes the
// request. Status mirrors an HTTP status so the daemon can treat WS and HTTP
// outcomes uniformly. Exactly one of Body / Error is meaningful: Body on
// success (2xx), Error on failure.
type RPCResponsePayload struct {
	RequestID string          `json:"request_id"`
	Status    int             `json:"status"`
	Body      json.RawMessage `json:"body,omitempty"`
	Error     string          `json:"error,omitempty"`
}

// Message is the envelope for all WebSocket messages.
type Message struct {
	Type    string          `json:"type"`
	Payload json.RawMessage `json:"payload"`
}

// TaskDispatchPayload is sent from server to daemon when a task is assigned.
type TaskDispatchPayload struct {
	TaskID      string `json:"task_id"`
	IssueID     string `json:"issue_id"`
	Title       string `json:"title"`
	Description string `json:"description"`
}

// TaskAvailablePayload is sent from server to daemon as a wakeup hint. The
// daemon still claims work through the existing HTTP claim endpoint.
type TaskAvailablePayload struct {
	RuntimeID string `json:"runtime_id"`
	TaskID    string `json:"task_id,omitempty"`
}

// TaskCancelPayload is sent from server to daemon as a real-time cancellation
// hint so the daemon interrupts an in-flight task immediately instead of
// waiting for the next polling tick. The daemon still confirms server state
// through GetTaskState before finalizing cancellation.
type TaskCancelPayload struct {
	RuntimeID string `json:"runtime_id"`
	TaskID    string `json:"task_id"`
}

// TaskStreamDeltaPayload carries an ephemeral text, thinking, or transient
// status (e.g. upstream 429 retry) update pushed over WebSocket
// (daemon -> server -> web/desktop) without writing to Postgres.
// For text/thinking deltas, Seq (>0) anchors the delta to the eventual
// persisted task_message row so the authoritative task:message replaces the
// streamed draft in place. For transient status updates, Seq is 0.
type TaskStreamDeltaPayload struct {
	TaskID    string `json:"task_id"`
	IssueID   string `json:"issue_id,omitempty"`
	Seq       int    `json:"seq"`
	Type      string `json:"type"` // "text" | "thinking" | "status"
	Content   string `json:"content"`
	CreatedAt string `json:"created_at,omitempty"`
}

// RuntimeProfilesChangedPayload is sent from server to daemon as a wakeup hint
// when a workspace custom runtime profile is created, edited, disabled, or
// deleted. The daemon still fetches profiles and registers runtimes through the
// existing HTTP endpoints.
type RuntimeProfilesChangedPayload struct {
	WorkspaceID      string `json:"workspace_id"`
	RuntimeProfileID string `json:"runtime_profile_id,omitempty"`
}

// WorkspacesChangedPayload is an account-scoped hint that asks a daemon to
// reconcile its workspace membership set. The server remains authoritative;
// no workspace data is embedded in the event.
type WorkspacesChangedPayload struct{}

// PendingWorkKind values carried by PendingWorkPayload.Kind. The kind is
// advisory only — the daemon reacts identically to every kind (one immediate
// heartbeat, which claims whatever is queued) — so an unknown value from a
// newer server stays safe on an older daemon.
const (
	PendingWorkKindModelList        = "model_list"
	PendingWorkKindLocalSkills      = "local_skills"
	PendingWorkKindLocalSkillImport = "local_skill_import"
	PendingWorkKindGitPush          = "git_push"
)

// PendingWorkPayload is sent from server to daemon as a wakeup hint when a
// heartbeat-carried request is enqueued for a runtime. The daemon responds by
// sending one immediate heartbeat for RuntimeID instead of waiting for its next
// scheduled tick; the request itself is still claimed through the normal
// heartbeat path, so this event carries no work and is safe to lose, duplicate,
// or ignore (MUL-5444).
type PendingWorkPayload struct {
	RuntimeID string `json:"runtime_id"`
	Kind      string `json:"kind,omitempty"`
}

// TaskProgressPayload is sent from daemon to server during task execution.
type TaskProgressPayload struct {
	TaskID  string `json:"task_id"`
	Summary string `json:"summary"`
	Step    int    `json:"step,omitempty"`
	Total   int    `json:"total,omitempty"`
}

// TaskCompletedPayload is sent from daemon to server when a task finishes.
type TaskCompletedPayload struct {
	TaskID string `json:"task_id"`
	PRURL  string `json:"pr_url,omitempty"`
	Output string `json:"output,omitempty"`
}

// ChatQuickActionsPayload supplements one completed chat turn with the
// sanitized follow-up actions from the daemon's suggestion pass. An empty
// QuickActions list is a meaningful terminal state — it resolves the
// pending skeleton with "no suggestions this turn".
type ChatQuickActionsPayload struct {
	ChatSessionID string            `json:"chat_session_id"`
	TaskID        string            `json:"task_id"`
	MessageID     string            `json:"message_id"`
	QuickActions  []ChatQuickAction `json:"quick_actions"`
	// Failed marks a supplement that resolves the client's refresh spinner
	// because the regeneration FAILED (the provider pass or its delivery), not
	// because it produced new suggestions. QuickActions then carries the turn's
	// unchanged pills; the client shows a "couldn't refresh" notice instead of
	// treating unchanged content as a silent success (MUL-5149). Omitted (false)
	// on the normal success path and for the automatic best-effort pass.
	Failed bool `json:"failed,omitempty"`
}

// TaskMessagePayload represents a single agent execution message (tool call, text, etc.)
type TaskMessagePayload struct {
	TaskID           string         `json:"task_id"`
	IssueID          string         `json:"issue_id,omitempty"`
	Seq              int            `json:"seq"`
	Type             string         `json:"type"`                         // "text", "tool_use", "tool_result", "error"
	Tool             string         `json:"tool,omitempty"`               // tool name for tool_use/tool_result
	Content          string         `json:"content,omitempty"`            // text content
	Input            map[string]any `json:"input,omitempty"`              // tool input (tool_use only)
	Output           string         `json:"output,omitempty"`             // tool output (tool_result only)
	OutputTruncated  bool           `json:"output_truncated,omitempty"`   // true when mode=summary truncated output
	OutputByteLength int            `json:"output_byte_length,omitempty"` // original byte length when truncated
	CreatedAt        string         `json:"created_at,omitempty"`
}

// DaemonRegisterPayload is sent from daemon to server on connection.
type DaemonRegisterPayload struct {
	DaemonID string        `json:"daemon_id"`
	AgentID  string        `json:"agent_id"`
	Runtimes []RuntimeInfo `json:"runtimes"`
}

// RuntimeInfo describes an available agent runtime on the daemon's machine.
type RuntimeInfo struct {
	Type    string `json:"type"`
	Version string `json:"version"`
	Status  string `json:"status"`
}

// ChatMessagePayload is broadcast when a new chat message is created.
type ChatMessagePayload struct {
	ChatSessionID string `json:"chat_session_id"`
	MessageID     string `json:"message_id"`
	Role          string `json:"role"`
	Content       string `json:"content"`
	TaskID        string `json:"task_id,omitempty"`
	CreatedAt     string `json:"created_at"`
}

// Chat message kinds (chat_message.message_kind). Additive: unknown values
// degrade to ChatMessageKindMessage on older readers.
const (
	// ChatMessageKindMessage is an ordinary user/assistant message.
	ChatMessageKindMessage = "message"
	// ChatMessageKindNoResponse marks a direct-chat turn the agent completed
	// without any text reply — a visible, deliberate terminal outcome rather
	// than a silently-dropped turn (MUL-4351).
	ChatMessageKindNoResponse = "no_response"
	// ChatMessageKindOnboardingKickoff is the server-authored, hidden first
	// turn used to start Mika's onboarding conversation. It is persisted so
	// the runtime receives a normal immutable chat input batch. User-facing
	// APIs filter it out; clients also ignore the kind defensively.
	ChatMessageKindOnboardingKickoff = "onboarding_kickoff"
	// ChatMessageKindOnboardingOpening marks the assistant reply produced by
	// the onboarding kickoff. The kickoff row itself never reaches clients, so
	// the opening self-describes: chat renders the starter cards under this
	// kind instead of quick-action chips (MUL-5765).
	ChatMessageKindOnboardingOpening = "onboarding_opening"
)

// ChatDonePayload is broadcast when an agent finishes responding to a chat
// message. Carries the freshly-persisted assistant ChatMessage so the client
// can write it into the messages cache inline — avoids a refetch round-trip
// during the live-timeline → AssistantMessage handoff that previously caused
// a visible flicker (#2123).
//
// MessageKind is additive (MUL-4351): older clients ignore it and fall back to
// the non-empty Content the server always sends, so a no_response turn still
// renders a real bubble instead of an empty one. Because direct-chat completion
// now always writes exactly one assistant row (message or no_response),
// MessageID/Content/CreatedAt/ElapsedMs are always populated for direct chat —
// the omitempty tags only elide fields for the legacy paths that broadcast
// without a row.
type ChatDonePayload struct {
	ChatSessionID string            `json:"chat_session_id"`
	TaskID        string            `json:"task_id"`
	MessageID     string            `json:"message_id,omitempty"`
	Content       string            `json:"content,omitempty"`
	ElapsedMs     int64             `json:"elapsed_ms,omitempty"`
	CreatedAt     string            `json:"created_at,omitempty"`
	MessageKind   string            `json:"message_kind,omitempty"`
	QuickActions  []ChatQuickAction `json:"quick_actions,omitempty"`
	// QuickActionsPending tells clients a chat:quick_actions supplement will
	// follow for this turn (render a placeholder). Never true when
	// QuickActions is already populated.
	QuickActionsPending bool `json:"quick_actions_pending,omitempty"`
}

// Outcome values carried by ChatCancelFinalizedPayload.
const (
	// ChatCancelOutcomeStopped: the transcript turned out non-empty, so a
	// "Stopped." assistant message was persisted.
	ChatCancelOutcomeStopped = "stopped"
	// ChatCancelOutcomeRestored: the transcript stayed empty, so the
	// triggering user message was deleted and its content should be
	// restored into the composer as a draft.
	ChatCancelOutcomeRestored = "restored"
)

// ChatCancelFinalizedPayload is broadcast when a cancelled chat task's
// deferred finalization settles (#5219). The cancel HTTP response cannot
// carry this outcome — it is only known after the daemon's transcript flush —
// so clients react to this event instead: outcome "stopped" inserts the
// assistant message (MessageID/Content/... describe the new row, shaped like
// ChatDonePayload), outcome "restored" removes the deleted user message from
// caches and prompts the initiator's client to fetch the durable draft
// restore from the creator-authorized endpoint. The restored prompt's content
// and attachments deliberately never ride this workspace-wide broadcast.
type ChatCancelFinalizedPayload struct {
	Outcome       string `json:"outcome"`
	ChatSessionID string `json:"chat_session_id"`
	TaskID        string `json:"task_id"`
	// InitiatorUserID is the human who triggered the cancelled task. Only
	// this user's client needs to fetch the draft restore (the endpoint is
	// creator-authorized regardless); clients treat a missing value as
	// "not me".
	InitiatorUserID string `json:"initiator_user_id,omitempty"`
	MessageID       string `json:"message_id,omitempty"`
	// Content/MessageKind/CreatedAt/ElapsedMs describe the persisted
	// "Stopped." assistant row and are set only for outcome "stopped" —
	// the same exposure surface as chat:done.
	Content     string `json:"content,omitempty"`
	MessageKind string `json:"message_kind,omitempty"`
	CreatedAt   string `json:"created_at,omitempty"`
	ElapsedMs   int64  `json:"elapsed_ms,omitempty"`
}

// ChatSessionReadPayload is broadcast when the creator marks a session as read.
// Fires to other devices so their unread counts stay in sync.
type ChatSessionReadPayload struct {
	ChatSessionID string `json:"chat_session_id"`
}

type ChatSessionCreatedPayload struct {
	WorkspaceID           string                   `json:"workspace_id"`
	ChatSessionID         string                   `json:"chat_session_id"`
	AgentID               string                   `json:"agent_id"`
	CreatorID             string                   `json:"creator_id"`
	Title                 string                   `json:"title"`
	ChannelSource         ChatSessionChannelSource `json:"channel_source"`
	IsCurrentChannelRoute bool                     `json:"is_current_channel_route"`
}

type ChatSessionChannelSource struct {
	ChannelType    string `json:"channel_type"`
	InstallationID string `json:"installation_id"`
	RouteRevision  int64  `json:"route_revision"`
}

// ChatSessionDeletedPayload is broadcast when a chat session is hard-deleted
// so other tabs/devices drop it from their session lists and reset the active
// pointer if it referenced the deleted session.
type ChatSessionDeletedPayload struct {
	ChatSessionID string `json:"chat_session_id"`
}

// ChatSessionUpdatedPayload is broadcast when a user-editable field on a
// chat session changes (today: title via inline rename). Other tabs/devices
// patch the session row in their cached list so the dropdown stays in sync
// without a full refetch.
type ChatSessionUpdatedPayload struct {
	ChatSessionID string `json:"chat_session_id"`
	Title         string `json:"title"`
	// ProjectID is set only by the project-context update path. The double
	// pointer distinguishes an omitted field from an explicit JSON null.
	ProjectID **string `json:"project_id,omitempty"`
	// Pinned is set only by the pin/unpin path; nil on a plain rename so a
	// receiver leaves the existing pin state untouched.
	Pinned *bool `json:"pinned,omitempty"`
	// Status is set only by the archive/unarchive path ("active"/"archived");
	// nil on rename/pin so a receiver leaves the existing status untouched.
	Status *string `json:"status,omitempty"`
	// Snooze fields are set only by snooze/unsnooze/expiry/archive paths.
	// Double pointers distinguish omitted fields from explicit JSON null.
	SnoozedUntil **string `json:"snoozed_until,omitempty"`
	SnoozeNote   **string `json:"snooze_note,omitempty"`
	RemindedAt   **string `json:"reminded_at,omitempty"`
	HasUnread    *bool    `json:"has_unread,omitempty"`
	UnreadCount  *int     `json:"unread_count,omitempty"`
	UpdatedAt    string   `json:"updated_at"`
}

// DaemonHeartbeatRequestPayload is sent from daemon to server over WebSocket
// to update last_seen_at and pull pending actions for a single runtime.
// Mirrors the body of POST /api/daemon/heartbeat so both transports share
// identical semantics.
type DaemonHeartbeatRequestPayload struct {
	RuntimeID           string `json:"runtime_id"`
	SupportsBatchImport bool   `json:"supports_batch_import,omitempty"`
}

// DaemonHeartbeatBatchRequestPayload batches heartbeat updates for multiple
// runtimes belonging to the same daemon WebSocket connection into one frame.
type DaemonHeartbeatBatchRequestPayload struct {
	RuntimeIDs          []string `json:"runtime_ids"`
	SupportsBatchImport bool     `json:"supports_batch_import,omitempty"`
}

// DaemonHeartbeatBatchAckPayload is the server's reply to a batched heartbeat.
type DaemonHeartbeatBatchAckPayload struct {
	Acks []DaemonHeartbeatAckPayload `json:"acks"`
}

// DaemonHeartbeatAckPayload is the server's reply to DaemonHeartbeatRequestPayload.
// JSON shape mirrors the HTTP heartbeat response so daemon code can decode either.
// ServerCapabilities is explicit server-to-daemon protocol negotiation. A
// daemon must not infer support from its own advertised client capabilities.
//
// RuntimeGone is the WebSocket replacement for the HTTP 404 "runtime not found"
// response. When the server discovers the runtime row was deleted (UI delete,
// 7-day offline GC), it sends back an ack with Status=HeartbeatStatusRuntimeGone
// and RuntimeGone=true rather than tearing down the connection with an error.
// The daemon reads this signal, prunes the stale runtime from its local state
// and re-registers; without it the dead UUID would keep heartbeating until the
// daemon process restarts.
type DaemonHeartbeatAckPayload struct {
	RuntimeID               string                                  `json:"runtime_id"`
	Status                  string                                  `json:"status"`
	ResourceSampleMinute    *int64                                  `json:"resource_sample_minute,omitempty"`
	ServerCapabilities      []string                                `json:"server_capabilities,omitempty"`
	RuntimeGone             bool                                    `json:"runtime_gone,omitempty"`
	PendingUpdate           *DaemonHeartbeatPendingUpdate           `json:"pending_update,omitempty"`
	PendingModelList        *DaemonHeartbeatPendingModelList        `json:"pending_model_list,omitempty"`
	PendingLocalSkills      *DaemonHeartbeatPendingLocalSkills      `json:"pending_local_skills,omitempty"`
	PendingLocalSkillImport *DaemonHeartbeatPendingLocalSkillImport `json:"pending_local_skill_import,omitempty"`
	// PendingLocalSkillImports carries multiple import requests in a single
	// heartbeat so the daemon can process them concurrently. Old daemons
	// that don't know this field silently ignore it (standard JSON behavior)
	// and fall back to the singular PendingLocalSkillImport above.
	PendingLocalSkillImports []DaemonHeartbeatPendingLocalSkillImport `json:"pending_local_skill_imports,omitempty"`
	// PendingGitPushes carries on-demand controlled git push requests triggered
	// when a user creates/updates a PR or MR from a local worktree branch.
	PendingGitPushes []DaemonHeartbeatPendingGitPush `json:"pending_git_pushes,omitempty"`
}

// A malformed optional sampling offer must not discard the ACK or pending
// actions, including the other runtimes in a batch.
func (a *DaemonHeartbeatAckPayload) UnmarshalJSON(data []byte) error {
	type ack DaemonHeartbeatAckPayload
	var decoded struct {
		ack
		Minute json.RawMessage `json:"resource_sample_minute"`
	}
	if err := json.Unmarshal(data, &decoded); err != nil {
		return err
	}
	*a = DaemonHeartbeatAckPayload(decoded.ack)
	if len(decoded.Minute) > 0 {
		var minute *int64
		if json.Unmarshal(decoded.Minute, &minute) == nil {
			a.ResourceSampleMinute = minute
		}
	}
	return nil
}

// InstallationResourceSample reports only aggregate measurements for a
// server-offered UTC minute (Unix seconds). Null means unmeasured, including
// rates with no baseline. The authenticated binding determines ownership.
type InstallationResourceSample struct {
	Version                 int      `json:"version"`
	Minute                  int64    `json:"minute"`
	BindingEpoch            string   `json:"binding_epoch"`
	CPUBusyRatio            *float64 `json:"cpu_busy_ratio"`
	MemoryUsedRatio         *float64 `json:"memory_used_ratio"`
	DiskAvailableBytes      *int64   `json:"disk_available_bytes"`
	NetworkRXBytesPerSecond *int64   `json:"network_rx_bytes_per_second"`
	NetworkTXBytesPerSecond *int64   `json:"network_tx_bytes_per_second"`
}

// DaemonHeartbeatPendingGitPush describes one controlled git push request
// dispatched to the daemon owning a task's local_directory checkout.
type DaemonHeartbeatPendingGitPush struct {
	ID         string `json:"id"`
	TaskID     string `json:"task_id"`
	LocalPath  string `json:"local_path"`
	RepoPath   string `json:"repo_path,omitempty"`
	BranchName string `json:"branch_name"`
	RemoteName string `json:"remote_name,omitempty"`
}

// DaemonGitPushResultPayload is sent by the daemon to complete or fail a
// pending git push request.
type DaemonGitPushResultPayload struct {
	Status       string `json:"status"` // "completed" | "failed"
	HeadSHA      string `json:"head_sha,omitempty"`
	RemoteURL    string `json:"remote_url,omitempty"`
	ErrorCode    string `json:"error_code,omitempty"`
	ErrorMessage string `json:"error_message,omitempty"`
}

// HeartbeatStatusRuntimeGone is the ack Status used when the runtime row no
// longer exists server-side. Companion to DaemonHeartbeatAckPayload.RuntimeGone.
const HeartbeatStatusRuntimeGone = "runtime_gone"

// DaemonHeartbeatPendingUpdate describes a CLI-update action the daemon
// should run for the runtime.
type DaemonHeartbeatPendingUpdate struct {
	ID            string `json:"id"`
	TargetVersion string `json:"target_version"`
}

// DaemonHeartbeatPendingModelList describes a request for the daemon to
// enumerate the runtime's supported models.
type DaemonHeartbeatPendingModelList struct {
	ID string `json:"id"`
}

// DaemonHeartbeatPendingLocalSkills describes a request for the runtime's
// local-skill inventory.
type DaemonHeartbeatPendingLocalSkills struct {
	ID string `json:"id"`
}

// DaemonHeartbeatPendingLocalSkillImport describes a request to import a
// specific runtime local skill.
type DaemonHeartbeatPendingLocalSkillImport struct {
	ID       string `json:"id"`
	SkillKey string `json:"skill_key"`
}
