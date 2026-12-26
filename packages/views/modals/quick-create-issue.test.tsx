import {
  cloneElement,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mockQuickCreateIssue = vi.hoisted(() => vi.fn());
const mockCreateCommentSubIssue = vi.hoisted(() => vi.fn());
const mockSetLastActor = vi.hoisted(() => vi.fn());
const mockRecordSuccessfulActor = vi.hoisted(() => vi.fn());
const mockToggleFavoriteActor = vi.hoisted(() => vi.fn());
const mockCaptureScope = vi.hoisted(() => vi.fn());
const mockIsScopeCurrent = vi.hoisted(() => vi.fn());
const mockIsStoreReady = vi.hoisted(() => vi.fn());
const mockRehydrate = vi.hoisted(() => vi.fn());
const mockPreferenceScope = vi.hoisted(() => ({
  workspaceSlug: "ws-test", workspaceId: "ws-test", userId: "user-1", resetGeneration: 0,
}));
const mockSetQuickCreateFieldVisible = vi.hoisted(() => vi.fn());
const mockSetKeepOpen = vi.hoisted(() => vi.fn());
const mockSetLastMode = vi.hoisted(() => vi.fn());
const mockToastSuccess = vi.hoisted(() => vi.fn());
const mockShowIssueLimitUpgradePrompt = vi.hoisted(() => vi.fn());
// Uploads flow through the module-level coordinator, which calls
// `api.uploadFile(file, ctx, signal)` (MUL-5181 L2).
const mockApiUploadFile = vi.hoisted(() => vi.fn());
const mockOptimizeDescription = vi.hoisted(() => vi.fn());
const mockPrepareDraft = vi.hoisted(() => vi.fn());
const mockNavigationPush = vi.hoisted(() => vi.fn());
const mockSetShared = vi.hoisted(() => vi.fn());
const mockSetManual = vi.hoisted(() => vi.fn());
const mockSetAgent = vi.hoisted(() => vi.fn());
const mockSetActiveMode = vi.hoisted(() => vi.fn());
const mockClearDraft = vi.hoisted(() => vi.fn());
const mockRefetchAgents = vi.hoisted(() => vi.fn());
const mockEditorFocus = vi.hoisted(() => vi.fn());
const mockEditorUpdates = vi.hoisted(() => ({ deferred: false }));
const mockDraftLifecycle = vi.hoisted(() => ({ enabled: false }));

const sourceContextPanelData = {
  anchor_comment_id: "comment-source",
  source_context_preview: {
    source_issue: {
      id: "issue-source",
      identifier: "MUL-9",
      number: 9,
      title: "Source",
      description: "Historical body",
      created_at: "2026-08-20T00:00:00Z",
      updated_at: "2026-08-21T00:00:00Z",
      revision: 1,
      attachments: [],
    },
    comment_thread: [{
      id: "comment-source",
      parent_id: null,
      type: "comment",
      content: "Historical comment",
      author: { type: "member", id: "user-1", name: "Alice" },
      created_at: "2026-08-21T00:00:00Z",
      updated_at: "2026-08-21T00:00:00Z",
      revision: 1,
      attachments: [],
    }],
    anchor_comment_id: "comment-source",
    capture_token: "sha256:preview-token",
    limits: { comment_count: 1, text_bytes: 100, attachment_count: 0, attachment_bytes: 0 },
  },
};

const emptyIssueDraft = () => ({
  shared: {
    projectId: undefined as string | undefined,
    priority: "none" as "none" | "low" | "medium" | "high" | "urgent",
    dueDate: null as string | null,
    attachments: [] as Array<{ id: string }>,
  },
  manual: {
    title: "",
    description: "",
    status: "todo" as const,
    startDate: null as string | null,
    assigneeType: undefined as "agent" | "squad" | "member" | undefined,
    assigneeId: undefined as string | undefined,
    labelIds: [] as string[],
    propertyValues: {} as Record<string, string | number | boolean | string[]>,
  },
  agent: {
    prompt: "",
    actorType: undefined as "agent" | "squad" | undefined,
    actorId: undefined as string | undefined,
  },
  activeMode: "agent" as "agent" | "manual",
});

const mockIssueDraftStore = {
  draft: emptyIssueDraft(),
  setShared: mockSetShared,
  setManual: mockSetManual,
  setAgent: mockSetAgent,
  setActiveMode: mockSetActiveMode,
  clearDraft: mockClearDraft,
};

const mockQuickCreateStore = {
  lastActorType: null as "agent" | "squad" | null,
  lastActorId: null as string | null,
  setLastActor: mockSetLastActor,
  defaultActor: null as {type:"agent"|"squad";id:string}|null,
  setDefaultActor: vi.fn(),
  recordSuccessfulActor: mockRecordSuccessfulActor,
  toggleFavoriteActor: mockToggleFavoriteActor,
  favoriteActors: [] as Array<{ type: "agent" | "squad"; id: string }>,
  recentActors: [] as Array<{ type: "agent" | "squad"; id: string }>,
  hydratedScope: mockPreferenceScope,
  resetGeneration: 0,
  keepOpen: false,
  setKeepOpen: mockSetKeepOpen,
  // Not part of the store's interface any more (MUL-5862), but an older
  // build persisted it and localStorage still hands it back on rehydrate.
  // Kept here so the tests can prove the panel ignores it.
  lastProjectId: null as string | null,
};

const mockCreateSettingsStore = {
  quickCreateFields: ["project"] as Array<"project" | "priority" | "due_date">,
  setQuickCreateFieldVisible: mockSetQuickCreateFieldVisible,
};

// Per-test override for the projects query, so tests can swap between
// "loaded as empty" (the deleted-project case) and "still loading" without
// re-mocking the whole module.
const mockProjectsQuery = vi.hoisted(() => ({
  data: [] as Array<{ id: string; title: string; icon: string | null }>,
  isSuccess: true,
}));

// Per-test override for the squads list so we can flip between "squads
// exist and one's leader is reachable" and "no squads" cases without
// re-mocking the whole module.
const mockSquadsData = vi.hoisted(
  () => ({ list: [] as Array<{ id: string; name: string; leader_id: string; archived_at: string | null; template_key?: string; description?: string }> }),
);

const mockAgentsData = vi.hoisted(() => ({
  list: [] as Array<{ id: string; name: string; archived_at: string | null; runtime_id: string; template_key?: string; description?: string; autonomy_level?: string }>,
}));

// Per-test override for the runtimes list. Non-admin members receive a
// filtered list (ListVisibleAgentRuntimes) that omits other members' private
// machines, so a selected agent can point at a runtime_id that is simply not
// present here — the case that used to be misreported as "daemon has no CLI
// version" (#7633). Tests flip this to drop the row and prove the panel no
// longer blocks on it.
const mockRuntimesData = vi.hoisted(
  () => ({ list: [{ id: "runtime-1", metadata: { cli_version: "1.2.3" } }] as Array<{ id: string; metadata: Record<string, unknown> }> }),
);

// The real handle mints an id when it inserts the placeholder and hands it to
// the uploader, which adopts it as the draft `clientUploadId`. Mocks must do
// the same or the two records drift apart only in tests.
let mockUploadIdSeq = 0;

vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) => {
    // Workspace-scoped query keys carry the wsId as `queryKey[1]`; the
    // discriminator is at `queryKey[2]` (e.g. ["workspaces", wsId, "squads"]).
    if (queryKey[0] === "workspaces" && queryKey[2] === "squads") {
      return { data: mockSquadsData.list };
    }
    switch (queryKey[0]) {
      case "source-context":
        return { data: sourceContextPanelData.source_context_preview, isLoading: false, isFetching: false, isError: false };
      case "members":
        return { data: [{ user_id: "user-1", role: "admin" }] };
      case "agents":
        return {
          data: mockAgentsData.list,
          refetch: mockRefetchAgents,
        };
      case "runtimes":
        return { data: mockRuntimesData.list };
      case "projects":
        return mockProjectsQuery;
      default:
        return { data: [] };
    }
  },
}));

const { ApiError } = vi.hoisted(() => {
  class ApiErrorImpl extends Error {
    readonly status: number;
    readonly statusText: string;
    readonly body?: unknown;
    constructor(message: string, status: number, statusText: string, body?: unknown) {
      super(message);
      this.name = "ApiError";
      this.status = status;
      this.statusText = statusText;
      this.body = body;
    }
  }
  return { ApiError: ApiErrorImpl };
});

vi.mock("@multica/core/api", () => ({
  api: {
    getSessionScope: () => "test-endpoint",
    createCommentSubIssue: mockCreateCommentSubIssue,
    quickCreateIssue: mockQuickCreateIssue,
    uploadFile: mockApiUploadFile,
  },
  ApiError,
  canSwitchAIAssistService: () => false,
}));

vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-test",
  useOptionalWorkspaceId: () => "ws-test",
}));

vi.mock("./use-issue-limit-upgrade-prompt", () => ({
  useIssueLimitUpgradePrompt: () => mockShowIssueLimitUpgradePrompt,
}));

vi.mock("@multica/core/paths", () => ({
  useCurrentWorkspace: () => ({ name: "Test Workspace" }),
  useWorkspacePaths: () => ({
    settings: () => "/ws-test/settings",
    agents: () => "/ws-test/agents",
  }),
}));

// Mocked at the context module rather than the barrel so <AppLink> stays the
// real component and its click contract is what the test exercises.
vi.mock("../navigation/context", () => ({
  useNavigation: () => ({ push: mockNavigationPush }),
}));

vi.mock("@multica/core/workspace/queries", () => ({
  agentListOptions: () => ({ queryKey: ["agents"] }),
  memberListOptions: () => ({ queryKey: ["members"] }),
  squadListOptions: (wsId: string) => ({
    queryKey: ["workspaces", wsId, "squads"],
  }),
}));

vi.mock("@multica/core/projects/queries", () => ({
  projectListOptions: () => ({ queryKey: ["projects"] }),
}));

vi.mock("@multica/core/issues/stores/quick-create-store", () => ({
  useQuickCreateStore: Object.assign(
    (selector?: (state: typeof mockQuickCreateStore) => unknown) =>
      (selector ? selector(mockQuickCreateStore) : mockQuickCreateStore),
    { getState: () => mockQuickCreateStore, persist: { rehydrate: mockRehydrate } },
  ),
  captureQuickCreateScope: mockCaptureScope,
  isQuickCreateScopeCurrent: mockIsScopeCurrent,
  isQuickCreateStoreReady: mockIsStoreReady,
}));

vi.mock("@multica/core/issues/stores/draft-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/issues/stores/draft-store")>();
  type State = typeof mockIssueDraftStore | ReturnType<typeof actual.useIssueDraftStore.getState>;
  return {
    useIssueDraftStore: Object.assign(
      (selector?: (state: State) => unknown) => {
        if (mockDraftLifecycle.enabled) {
          return selector ? actual.useIssueDraftStore(selector) : actual.useIssueDraftStore();
        }
        return selector ? selector(mockIssueDraftStore) : mockIssueDraftStore;
      },
      { getState: () => mockDraftLifecycle.enabled ? actual.useIssueDraftStore.getState() : mockIssueDraftStore },
    ),
  };
});

vi.mock("@multica/core/issues/queries", () => ({
  sourceContextPreviewOptions: () => ({ queryKey: ["source-context"] }),
}));

// The lifecycle cases mount the real shell and AgentCreatePanel, not its unused sibling.
vi.mock("./create-issue", () => ({
  ManualCreatePanel: () => null,
  manualDialogContentClass: () => "",
}));

vi.mock("@multica/core/issues/stores/issue-create-settings-store", () => ({
  useIssueCreateSettingsStore: (
    selector?: (state: typeof mockCreateSettingsStore) => unknown,
  ) => (selector ? selector(mockCreateSettingsStore) : mockCreateSettingsStore),
}));

vi.mock("@multica/core/issues/stores/create-mode-store", () => ({
  useCreateModeStore: (selector?: (state: { setLastMode: typeof mockSetLastMode }) => unknown) =>
    (selector ? selector({ setLastMode: mockSetLastMode }) : { setLastMode: mockSetLastMode }),
}));

vi.mock("@multica/core/auth", () => ({
  useAuthStore: (selector?: (state: { user: { id: string }; status: "authenticated" }) => unknown) =>
    (selector ? selector({ user: { id: "user-1" }, status: "authenticated" }) : { user: { id: "user-1" }, status: "authenticated" }),
}));

// Use the REAL version-check helpers (not stubs): the fix hinges on how the
// panel reacts when the selected runtime is absent vs. present-but-old, and a
// constant-"ok" stub would mask exactly that. Only runtimeListOptions is
// overridden so the query key routes to our mocked useQuery above.
vi.mock("@multica/core/runtimes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/runtimes")>()),
  runtimeListOptions: () => ({ queryKey: ["runtimes"] }),
}));


vi.mock("../issues/components/pickers/assignee-picker", () => ({
  canAssignAgent: () => true,
}));

vi.mock("../common/actor-avatar", () => ({
  ActorAvatar: () => <span data-testid="actor-avatar" />,
}));

vi.mock("../issues/components/priority-icon", () => ({
  PriorityIcon: ({ priority }: { priority: string }) => <span>{priority}</span>,
}));
vi.mock("../issues/components/pickers", () => ({
  PriorityPicker: ({ priority, onUpdate }: any) => (
    <button type="button" data-testid="priority-picker" onClick={() => onUpdate({ priority: "high" })}>
      Priority {priority}
    </button>
  ),
  DueDatePicker: ({ dueDate, onUpdate }: any) => (
    <button type="button" data-testid="due-date-picker" onClick={() => onUpdate({ due_date: "2026-08-01" })}>
      Due date {dueDate ?? "none"}
    </button>
  ),
}));

vi.mock("../projects/components/project-picker", () => ({
  ProjectPicker: ({ projectId, onUpdate, triggerRender }: any) => (
    <>
      <button type="button" data-testid="project-picker" onClick={() => onUpdate({ project_id: "proj-1" })}>
        Project {projectId ?? "none"}
      </button>
      {/* The caller's own trigger renders too — the pill carries the
          quick-clear ×, which belongs to this panel, not to the picker. */}
      {triggerRender}
    </>
  ),
}));

vi.mock("@multica/ui/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuTrigger: ({ render }: { render: ReactNode }) => <>{render}</>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  // `render` mirrors Base UI: an item can BE another element (an <AppLink>).
  // The real Item gives that element role="button", which the queries match.
  DropdownMenuItem: ({
    children,
    onClick,
    render,
  }: {
    children: ReactNode;
    onClick?: () => void;
    render?: ReactElement<{ role?: string; children?: ReactNode }>;
  }) =>
    render ? (
      cloneElement(render, { role: "button" }, children)
    ) : (
      <button type="button" onClick={onClick}>{children}</button>
    ),
  DropdownMenuSeparator: () => null,
}));

vi.mock("@multica/ui/lib/utils", () => ({
  cn: (...values: Array<string | false | null | undefined>) => values.filter(Boolean).join(" "),
}));

vi.mock("@multica/core/issues/mutations", () => ({
  useOptimizeIssueDescription: () => ({ mutateAsync: mockOptimizeDescription }),
  usePrepareIssueDraft: () => ({ mutateAsync: mockPrepareDraft, reset: vi.fn() }),
}));

vi.mock("../editor/readonly-content", () => ({
  ReadonlyContent: ({ content }: { content: string }) => <div>{content}</div>,
}));

vi.mock("../editor", async () => {
  // Real submit gate (pure React) driven by the mock editor's
  // `hasActiveUploads` / `onUploadingChange`.
  const uploadGate = await vi.importActual<typeof import("../editor/use-upload-gate")>(
    "../editor/use-upload-gate",
  );
  // Real composer submit contract — pure React, no network. Drives the
  // single-flight + upload-gate semantics against the mocked editor/api.
  const composer = await vi.importActual<typeof import("../editor/use-composer-submit")>(
    "../editor/use-composer-submit",
  );
  const ContentEditor = forwardRef(({ defaultValue, onUpdate, onSubmit, onUploadFile, onUploadingChange, placeholder, debounceMs, flushPendingOnUnmount, mentionPicker }: any, ref: any) => {
    const valueRef = useRef(defaultValue || "");
    const [value, setValue] = useState(defaultValue || "");
    const lifecycle = useRef(mockDraftLifecycle.enabled).current;
    const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const delivered = useRef(defaultValue || "");
    const updateRef = useRef(onUpdate);
    updateRef.current = onUpdate;
    const flushOnUnmountRef = useRef(flushPendingOnUnmount);
    flushOnUnmountRef.current = flushPendingOnUnmount;
    // ContentEditor's own suite owns serialization/destruction timing. This
    // contract double lets the real parent/store exercise pending delivery.
    const takePending = useCallback(() => {
      if (pending.current === undefined) return null;
      clearTimeout(pending.current);
      pending.current = undefined;
      if (valueRef.current === delivered.current) return null;
      delivered.current = valueRef.current;
      return valueRef.current;
    }, []);
    const change = (next: string) => {
      valueRef.current = next;
      setValue(next);
      if (!lifecycle) {
        if (!mockEditorUpdates.deferred) onUpdate?.(next);
        return;
      }
      clearTimeout(pending.current);
      pending.current = setTimeout(() => {
        const md = takePending();
        if (md !== null) updateRef.current?.(md);
      }, debounceMs);
    };
    useEffect(() => {
      if (!lifecycle) return;
      const finish = () => {
        const md = takePending();
        if (flushOnUnmountRef.current && md !== null) updateRef.current?.(md);
      };
      const onPageHide = () => {
        if (flushOnUnmountRef.current) finish();
      };
      window.addEventListener("pagehide", onPageHide);
      return () => {
        window.removeEventListener("pagehide", onPageHide);
        finish();
      };
    }, [lifecycle, takePending]);
    // Mirrors the real editor's `uploading` node attrs: the placeholder sits
    // in the doc from before the await until the upload settles, which is what
    // `hasActiveUploads` reports and `onUploadingChange` publishes.
    const inFlightRef = useRef(0);
    const runUpload = async (file: File) => {
      inFlightRef.current += 1;
      if (inFlightRef.current === 1) onUploadingChange?.(true);
      try {
        return await onUploadFile?.(file, `mock-upload-${++mockUploadIdSeq}`);
      } finally {
        inFlightRef.current -= 1;
        if (inFlightRef.current === 0) onUploadingChange?.(false);
      }
    };

    useImperativeHandle(ref, () => ({
      getMarkdown: () => valueRef.current,
      flushPendingUpdate: () => lifecycle ? takePending() : null,
      adoptContent: (markdown: string) => {
        valueRef.current = markdown;
        setValue(markdown);
      },
      clearContent: () => {
        if (lifecycle) {
          change("");
          return;
        }
        valueRef.current = "";
        setValue("");
      },
      uploadFile: runUpload,
      focus: mockEditorFocus,
      hasActiveUploads: () => inFlightRef.current > 0,
      // Placeholder rebuild contract: the real handle draws a card for an
      // upload the document is not showing and reports whether it landed.
      // Mocks track ids only — no document to draw into.
      insertUploadPlaceholder: () => true,
      settleUploadPlaceholder: () => false,
    }));

    return (
      <>
        <textarea
          aria-label="Issue prompt"
          value={value}
          placeholder={placeholder}
          data-mention-picker={mentionPicker ?? "default"}
          onChange={(e) => {
            change(e.target.value);
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              onSubmit?.();
            }
          }}
        />
        <button
          type="button"
          onClick={() => runUpload(new File(["image"], "shot.png", { type: "image/png" }))}
        >
          Mock editor upload
        </button>
      </>
    );
  });
  ContentEditor.displayName = "ContentEditor";

  return {
    ...uploadGate,
    ...composer,
    ContentEditor,
    useFileDropZone: () => ({ isDragOver: false, dropZoneProps: {} }),
    FileDropOverlay: () => null,
  };
});

vi.mock("@multica/ui/components/ui/dialog", () => ({
  Dialog: ({ children }: { children: ReactNode }) => <>{children}</>,
  DialogContent: ({ children }: { children: ReactNode }) => <div role="dialog">{children}</div>,
  DialogTitle: ({ children, className }: { children: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
}));

// The real primitive interaction matrix lives in quick-create-actor-picker.test.tsx.
// This suite owns parent selection, draft and submission wiring only.
vi.mock("./creator-recommendations", () => ({ CreatorRecommendations: ({ children }: { children?: ReactNode }) => <>{children}</> }));

vi.mock("./quick-create-actor-picker", () => ({
  QuickCreateActorPicker: ({ actor, visibleAgents, visibleSquads, onPick, disabledReasons }: {
    actor: { type: "agent" | "squad"; id: string } | null;
    visibleAgents: Array<{ id: string; name: string }>;
    visibleSquads: Array<{ id: string; name: string }>;
    onPick: (actor: { type: "agent" | "squad"; id: string }) => void;
    disabledReasons?: ReadonlyMap<string, string>;
  }) => <>
    {/* Stands in for the real popover trigger the panel routes focus to. */}
    <button type="button" data-slot="popover-trigger">Send to trigger</button>
    {(["agent", "squad"] as const).flatMap((type) =>
    (type === "agent" ? visibleAgents : visibleSquads).map((item) => {
      const reason = disabledReasons?.get(`${type}:${item.id}`);
      return (
        <button key={`${type}:${item.id}`} type="button" disabled={!!reason} data-reason={reason}
          data-selected={actor?.type === type && actor.id === item.id ? "true" : "false"}
          onClick={() => onPick({ type, id: item.id })}>{item.name}</button>
      );
    }))}</>,
}));

vi.mock("@multica/ui/components/ui/button", () => ({
  // The real Button spreads the rest onto the element; forwarding them keeps
  // ref, aria-disabled and aria-describedby assertable here.
  Button: ({ children, disabled, onClick, variant: _variant, size: _size, ...rest }: {
    children: ReactNode; disabled?: boolean; onClick?: () => void; variant?: string; size?: string;
    [key: string]: unknown;
  }) => (
    <button type="button" disabled={disabled} onClick={onClick} {...rest}>
      {children}
    </button>
  ),
  buttonVariants: () => "",
}));

vi.mock("@multica/ui/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ render }: { render: ReactNode }) => <>{render}</>,
  TooltipContent: () => null,
  TooltipProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@multica/ui/components/ui/switch", () => ({
  Switch: ({ checked, onCheckedChange }: { checked: boolean; onCheckedChange: (v: boolean) => void }) => (
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onCheckedChange(e.target.checked)}
    />
  ),
}));

vi.mock("@multica/ui/components/common/file-upload-button", () => ({
  // `disabled` is forwarded so the "can still queue another file mid-upload"
  // guarantee is actually assertable here (MUL-4808).
  FileUploadButton: ({ disabled, size }: { disabled?: boolean; size?: string }) => (
    <button type="button" disabled={disabled} data-size={size}>Upload file</button>
  ),
}));

vi.mock("sonner", () => ({
  toast: {
    success: mockToastSuccess,
  },
}));

import { I18nProvider } from "@multica/core/i18n/react";
import enCommon from "../locales/en/common.json";
import enModals from "../locales/en/modals.json";
import enEditor from "../locales/en/editor.json";
import enProjects from "../locales/en/projects.json";
import enIssues from "../locales/en/issues.json";
import enAgents from "../locales/en/agents.json";
import { configureShortcutPlatform, createShortcutChord, useShortcutStore } from "@multica/core/shortcuts";
import { AgentCreatePanel } from "./quick-create-issue";
import { CreateIssueDialog } from "./create-issue-dialog";
import { setCurrentWorkspace } from "@multica/core/platform";

const { useIssueDraftStore: realDraftStore } = await vi.importActual<typeof import("@multica/core/issues/stores/draft-store")>(
  "@multica/core/issues/stores/draft-store",
);

const TEST_RESOURCES = {
  en: { common: enCommon, modals: enModals, editor: enEditor, projects: enProjects, issues: enIssues, agents: enAgents },
};

function renderPanel(props: React.ComponentProps<typeof AgentCreatePanel>) {
  return render(
    <I18nProvider locale="en" resources={TEST_RESOURCES}>
      <AgentCreatePanel {...props} />
    </I18nProvider>,
  );
}

describe("AgentCreatePanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEditorUpdates.deferred = false;
    mockCaptureScope.mockImplementation(() => ({ ...mockPreferenceScope }));
    mockIsScopeCurrent.mockReturnValue(true);
    mockIsStoreReady.mockReturnValue(true);
    mockRecordSuccessfulActor.mockReturnValue(true);
    mockQuickCreateStore.favoriteActors = [];
    mockQuickCreateStore.recentActors = [];
    mockQuickCreateStore.resetGeneration = 0;
    mockOptimizeDescription.mockResolvedValue({ text: "Clarified request", questions: ["Confirm scope?"] });
    mockQuickCreateStore.defaultActor = null;
    mockQuickCreateStore.lastActorType = null;
    mockQuickCreateStore.lastActorId = null;
    mockQuickCreateStore.lastProjectId = null;
    mockCreateSettingsStore.quickCreateFields = ["project"];
    mockQuickCreateStore.keepOpen = false;
    mockIssueDraftStore.draft = emptyIssueDraft();
    // The prompt now lives in the unified draft's agent slot.
    mockIssueDraftStore.draft.agent.prompt = "Persisted draft prompt";
    mockSetShared.mockImplementation((patch: Partial<typeof mockIssueDraftStore.draft.shared>) => {
      mockIssueDraftStore.draft.shared = { ...mockIssueDraftStore.draft.shared, ...patch };
    });
    mockSetManual.mockImplementation((patch: Partial<typeof mockIssueDraftStore.draft.manual>) => {
      mockIssueDraftStore.draft.manual = { ...mockIssueDraftStore.draft.manual, ...patch };
    });
    mockSetAgent.mockImplementation((patch: Partial<typeof mockIssueDraftStore.draft.agent>) => {
      mockIssueDraftStore.draft.agent = { ...mockIssueDraftStore.draft.agent, ...patch };
    });
    mockClearDraft.mockImplementation(() => {
      mockIssueDraftStore.draft = emptyIssueDraft();
    });
    mockProjectsQuery.data = [];
    mockProjectsQuery.isSuccess = true;
    mockSquadsData.list = [];
    mockAgentsData.list = [{ id: "agent-1", name: "Bohan", archived_at: null, runtime_id: "runtime-1" }];
    mockRuntimesData.list = [{ id: "runtime-1", metadata: { cli_version: "1.2.3" } }];
    mockQuickCreateIssue.mockResolvedValue(undefined);
    mockCreateCommentSubIssue.mockResolvedValue({ task_id: "task-source-child" });
    mockApiUploadFile.mockResolvedValue({
      id: "019ec09d-6222-722b-bdfa-427b105d80be",
      workspace_id: "ws-test",
      issue_id: null,
      comment_id: null,
      chat_session_id: null,
      chat_message_id: null,
      uploader_type: "member",
      uploader_id: "user-1",
      filename: "shot.png",
      url: "/uploads/shot.png",
      download_url: "/api/attachments/019ec09d-6222-722b-bdfa-427b105d80be/download",
      markdown_url: "/api/attachments/019ec09d-6222-722b-bdfa-427b105d80be/download",
      content_type: "image/png",
      size_bytes: 5,
      created_at: "2026-06-12T00:00:00Z",
    });
    mockSetKeepOpen.mockImplementation((value: boolean) => {
      mockQuickCreateStore.keepOpen = value;
    });
  });

  describe("reviewed agent request", () => {
    function preview() {
      return {
        active: true,
        ready: true,
        title: "Reviewed title",
        description: "Reviewed description\n\n- [ ] Verified condition",
        prompt: "Reviewed title\n\nReviewed description\n\n- [ ] Verified condition",
        start: vi.fn(),
        back: vi.fn(),
        accepted: vi.fn(),
        valid: vi.fn(() => true),
        action: (onClick: () => void) => <button type="button" onClick={onClick}>Prepare draft</button>,
        body: ({ actor, children }: { actor?: ReactNode; children?: ReactNode }) => <div>{actor}{children}</div>,
      };
    }

    it("captures an unpersisted prompt and caller-supplied fields before opening review", () => {
      mockIssueDraftStore.draft.agent.prompt = "";
      mockProjectsQuery.data = [{ id: "proj-1", title: "Invitations", icon: null }];
      const review = { ...preview(), active: false };
      renderPanel({
        onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn(), review,
        data: { prompt: "Caller seed", project_id: "proj-1", priority: "high", due_date: "2026-12-18" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Prepare draft" }));
      expect(review.start).toHaveBeenCalledWith({ text: "Caller seed", actor: { type: "agent", id: "agent-1" } });
      expect(mockIssueDraftStore.draft.agent.prompt).toBe("Caller seed");
      expect(mockIssueDraftStore.draft.shared).toMatchObject({ projectId: "proj-1", priority: "high", dueDate: "2026-12-18" });
      expect(mockQuickCreateIssue).not.toHaveBeenCalled();
    });

    it("uses live editor text and does not prepare a just-cleared prompt before debounce", () => {
      const review = { ...preview(), active: false };
      renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn(), review });
      mockEditorUpdates.deferred = true;
      const editor = screen.getByRole("textbox", { name: "Issue prompt" });
      fireEvent.change(editor, { target: { value: "" } });
      fireEvent.click(screen.getByRole("button", { name: "Prepare draft" }));
      expect(review.start).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Prepare draft" })).not.toBeInTheDocument();
      mockEditorUpdates.deferred = false;
      fireEvent.change(editor, { target: { value: "First edit" } });
      mockEditorUpdates.deferred = true;
      fireEvent.change(editor, { target: { value: "Last edit" } });
      fireEvent.click(screen.getByRole("button", { name: "Prepare draft" }));
      expect(review.start).toHaveBeenCalledWith(expect.objectContaining({ text: "Last edit" }));
      expect(mockIssueDraftStore.draft.agent.prompt).toBe("Last edit");
    });

    it.each([false, true])("sends only the reviewed prompt once and leaves cleanup to the workspace (keep open %s)", async (keepOpen) => {
      mockQuickCreateStore.keepOpen = keepOpen;
      const review = preview();
      const onClose = vi.fn();
      mockAgentsData.list.push({ id: "agent-2", name: "Ada", archived_at: null, runtime_id: "runtime-1" });
      renderPanel({ onClose, onSwitchMode: vi.fn(), isExpanded: false, setIsExpanded: vi.fn(), review });
      expect(screen.queryByRole("textbox", { name: "Issue prompt" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Upload file" })).not.toBeInTheDocument();
      expect(screen.queryByRole("group", { name: "Creation method" })).not.toBeInTheDocument();
      expect(screen.getByText(enModals.create_issue.creator_notice)).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Ada" }));
      const send = screen.getByTestId("review-submit");
      expect(send).toHaveAccessibleName("Send to agent");
      await act(async () => { send.click(); send.click(); });
      expect(mockQuickCreateIssue).toHaveBeenCalledTimes(1);
      expect(mockQuickCreateIssue).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: review.prompt, agent_id: "agent-2" }), { workspaceId: "ws-test" },
      );
      expect(review.accepted).toHaveBeenCalledOnce();
      expect(mockClearDraft).not.toHaveBeenCalled();
      expect(mockIssueDraftStore.draft.agent.prompt).toBe("Persisted draft prompt");
      expect(onClose).toHaveBeenCalledTimes(keepOpen ? 0 : 1);
    });

    it("does not dispatch a pending or synchronously invalidated review", () => {
      const review = preview();
      review.ready = false;
      const props = { onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn(), review };
      const view = renderPanel(props);
      fireEvent.click(screen.getByTestId("review-submit"));
      review.ready = true;
      review.valid.mockReturnValue(false);
      view.rerender(<I18nProvider locale="en" resources={TEST_RESOURCES}><AgentCreatePanel {...props} /></I18nProvider>);
      fireEvent.click(screen.getByTestId("review-submit"));
      expect(mockQuickCreateIssue).not.toHaveBeenCalled();
      expect(review.accepted).not.toHaveBeenCalled();
    });

    it("uses reviewed Markdown when selecting attachment IDs and preserves the parent issue", async () => {
      const review = { ...preview(), active: false };
      const props = { onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn(), data: { parent_issue_id: "parent" } };
      const view = renderPanel({ ...props, review });
      await userEvent.click(screen.getByRole("button", { name: "Mock editor upload" }));
      await waitFor(() => expect(mockApiUploadFile).toHaveBeenCalled());
      const id = "019ec09d-6222-722b-bdfa-427b105d80be";
      review.active = true;
      review.prompt += `\n\n![image](/api/attachments/${id}/download)`;
      view.rerender(<I18nProvider locale="en" resources={TEST_RESOURCES}>
        <AgentCreatePanel {...props} review={review} />
      </I18nProvider>);
      await userEvent.click(screen.getByTestId("review-submit"));
      expect(mockQuickCreateIssue).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: review.prompt, parent_issue_id: "parent", attachment_ids: [id] }),
        { workspaceId: "ws-test" },
      );
    });

    it("leaves a new draft untouched if the reviewed request is accepted after replacement", async () => {
      const review = preview();
      const onClose = vi.fn();
      let finish!: () => void;
      mockQuickCreateIssue.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
      renderPanel({ onClose, isExpanded: false, setIsExpanded: vi.fn(), review });
      fireEvent.click(screen.getByTestId("review-submit"));
      expect(screen.getByTestId("review-submit")).toBeDisabled();
      mockIssueDraftStore.draft = emptyIssueDraft();
      mockIssueDraftStore.draft.agent.prompt = "New request";
      await act(async () => { finish(); });
      expect(review.accepted).not.toHaveBeenCalled();
      expect(mockClearDraft).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(mockIssueDraftStore.draft.agent.prompt).toBe("New request");
    });

    it("keeps the preview after a rejected send and lets the user retry", async () => {
      const review = preview();
      const onClose = vi.fn();
      mockQuickCreateIssue.mockRejectedValueOnce(new Error("Unable to send"));
      renderPanel({ onClose, isExpanded: false, setIsExpanded: vi.fn(), review });
      fireEvent.click(screen.getByTestId("review-submit"));
      expect(await screen.findByRole("alert")).toHaveTextContent("Unable to send");
      expect(review.accepted).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      await userEvent.click(screen.getByTestId("review-submit"));
      expect(mockQuickCreateIssue).toHaveBeenCalledTimes(2);
      expect(mockQuickCreateIssue.mock.calls[1]?.[0]?.prompt).toBe(review.prompt);
      expect(review.accepted).toHaveBeenCalledOnce();
    });

    it("leaves the review send chord to the owning dialog", () => {
      configureShortcutPlatform("macos");
      try {
        render(<I18nProvider locale="en" resources={TEST_RESOURCES}>
          <div role="dialog">
            <AgentCreatePanel onClose={vi.fn()} isExpanded={false} setIsExpanded={vi.fn()} review={preview()} />
          </div>
        </I18nProvider>);
        fireEvent.keyDown(screen.getByRole("button", { name: "Send to trigger" }), { key: "Enter", metaKey: true });
        expect(mockQuickCreateIssue).not.toHaveBeenCalled();
      } finally {
        configureShortcutPlatform(null);
      }
    });

    it("preserves an ordinary draft when no recipient is available during review", () => {
      mockAgentsData.list = [];
      const review = preview();
      renderPanel({ onClose: vi.fn(), onSwitchMode: vi.fn(), isExpanded: false, setIsExpanded: vi.fn(), review });
      expect(screen.queryByRole("button", { name: "Switch to Manual" })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("link", { name: "Set up an agent" }), { metaKey: true });
      expect(mockIssueDraftStore.draft.agent.prompt).toBe("Persisted draft prompt");
      expect(mockSetManual).not.toHaveBeenCalled();
      expect(mockQuickCreateIssue).not.toHaveBeenCalled();
    });
  });

  describe("draft lifecycle", () => {
    const storageKey = "multica_issue_draft:ws-test";
    const prompt = () => screen.getByRole("textbox", { name: "Issue prompt" });
    const typePrompt = (text: string) => fireEvent.change(prompt(), { target: { value: text } });
    const close = () => fireEvent.click(screen.getByRole("button", { name: "Close" }));
    const reopen = () => fireEvent.click(screen.getByRole("button", { name: "Reopen draft" }));
    const savedDraft = () => JSON.parse(localStorage.getItem(storageKey)!).state.draft;

    function Host({ data }: { data?: Record<string, unknown> }) {
      const [open, setOpen] = useState(true);
      return <>
        <button type="button" onClick={() => setOpen(true)}>Reopen draft</button>
        {open && <CreateIssueDialog initialMode="agent" data={data} onClose={() => setOpen(false)} />}
      </>;
    }

    function renderDraft(data?: Record<string, unknown>) {
      return render(<I18nProvider locale="en" resources={TEST_RESOURCES}><Host data={data} /></I18nProvider>);
    }

    async function reloadDraft() {
      const persisted = localStorage.getItem(storageKey)!;
      realDraftStore.setState({ ...realDraftStore.getInitialState(), isolatedDraftBackup: undefined });
      expect(realDraftStore.getState().draft.agent.prompt).toBe("");
      // Resetting Zustand also writes storage; restore the bytes a new page
      // would read, then use the real persist merge rather than copying state.
      localStorage.setItem(storageKey, persisted);
      await realDraftStore.persist.rehydrate();
    }

    beforeEach(async () => {
      mockDraftLifecycle.enabled = true;
      localStorage.clear();
      setCurrentWorkspace("ws-test", "ws-test");
      await Promise.resolve();
      realDraftStore.setState({ ...realDraftStore.getInitialState(), isolatedDraftBackup: undefined });
      vi.useFakeTimers();
    });

    afterEach(async () => {
      cleanup();
      vi.clearAllTimers();
      vi.useRealTimers();
      realDraftStore.setState({ ...realDraftStore.getInitialState(), isolatedDraftBackup: undefined });
      setCurrentWorkspace(null, null);
      await Promise.resolve();
      localStorage.clear();
      mockDraftLifecycle.enabled = false;
    });

    it("reviews the last live edit without replacing another draft, then opens an empty next request", async () => {
      mockQuickCreateStore.keepOpen = true;
      realDraftStore.getState().setManual({ title: "Independent manual draft", description: "Keep this text" });
      mockPrepareDraft.mockResolvedValueOnce({
        title: "Issue title", description: "Ready for review", criteria: [{ text: "Ensure delivery", source: "delivery" }],
      });
      renderDraft({ prompt: "Caller seed" });
      typePrompt("Check delivery");
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Prepare draft" })); });
      expect(mockPrepareDraft).toHaveBeenCalledWith(expect.objectContaining({ text: "Check delivery", mode: "agent", signal: expect.any(AbortSignal) }));
      expect(mockQuickCreateIssue).not.toHaveBeenCalled();
      expect(realDraftStore.getState().draft.agent.prompt).toBe("Check delivery");
      expect(screen.getByTestId("draft-source-text")).toHaveTextContent("Check delivery");
      await act(async () => { fireEvent.click(screen.getByTestId("review-submit")); });
      expect(mockQuickCreateIssue).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: "Issue title\n\nReady for review\n\n- [ ] Ensure delivery" }),
        { workspaceId: "ws-test" },
      );
      expect(realDraftStore.getState().draft.manual.title).toBe("Independent manual draft");
      expect(prompt()).toHaveValue("");
    });

    it("retains a prompt closed before debounce through persistence, rehydration and reopening", async () => {
      renderDraft({ agent_id: "agent-1" });
      typePrompt("Observe the refund failure.");
      expect(prompt()).toHaveValue("Observe the refund failure.");
      expect(realDraftStore.getState().draft.agent.prompt).toBe("");
      close();
      expect(realDraftStore.getState().draft.agent.prompt).toBe("Observe the refund failure.");
      expect(savedDraft().agent.prompt).toBe("Observe the refund failure.");
      await act(reloadDraft);
      reopen();
      expect(prompt()).toHaveValue("Observe the refund failure.");
      act(() => { vi.advanceTimersByTime(150); });
      expect(savedDraft().agent.prompt).toBe("Observe the refund failure.");
      expect(mockQuickCreateIssue).not.toHaveBeenCalled();
    });

    it("persists a pending prompt on pagehide before React unmounts", async () => {
      const view = renderDraft();
      typePrompt("Last edit before reload");
      expect(realDraftStore.getState().draft.agent.prompt).toBe("");
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(savedDraft().agent.prompt).toBe("Last edit before reload");
      view.unmount();
      await act(reloadDraft);
      renderDraft();
      expect(prompt()).toHaveValue("Last edit before reload");
    });

    it("restores the ordinary backup when the real source shell closes with a pending edit", async () => {
      realDraftStore.getState().setAgent({ prompt: "Ordinary prompt", actorType: "agent", actorId: "agent-1" });
      realDraftStore.getState().setManual({ title: "Ordinary title", description: "Ordinary details" });
      realDraftStore.getState().setShared({ projectId: "project-original", priority: "high", dueDate: "2026-12-09" });
      const ordinary = realDraftStore.getState().draft;
      const persisted = localStorage.getItem(storageKey);
      const view = renderDraft({ anchor_comment_id: "comment-source" });
      expect(realDraftStore.getState().isolatedDraftBackup).toBe(ordinary);
      expect(prompt()).toHaveValue("");
      typePrompt("Source-only pending prompt");
      expect(realDraftStore.getState().draft.agent.prompt).toBe("");
      expect(localStorage.getItem(storageKey)).toBe(persisted);
      close();
      expect(realDraftStore.getState().draft).toEqual(ordinary);
      expect(realDraftStore.getState().isolatedDraftBackup).toBeUndefined();
      expect(localStorage.getItem(storageKey)).toBe(persisted);
      act(() => { vi.runOnlyPendingTimers(); });
      expect(realDraftStore.getState().draft).toEqual(ordinary);
      expect(localStorage.getItem(storageKey)).toBe(persisted);
      view.unmount();
      await act(reloadDraft);
      expect(realDraftStore.getState().draft).toEqual(ordinary);
      renderDraft();
      expect(prompt()).toHaveValue("Ordinary prompt");
    });

    for (const keepOpen of [false, true]) {
      it(`does not resurrect a consumed prompt after success with keepOpen=${keepOpen}`, async () => {
        mockQuickCreateStore.keepOpen = keepOpen;
        renderDraft();
        typePrompt("Accepted prompt");
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Send to agent$/i })); });
        expect(mockQuickCreateIssue).toHaveBeenCalledWith(expect.objectContaining({ prompt: "Accepted prompt" }), { workspaceId: "ws-test" });
        expect(realDraftStore.getState().draft.agent.prompt).toBe("");
        if (keepOpen) {
          expect(prompt()).toHaveValue("");
          close();
        } else {
          expect(screen.queryByRole("textbox", { name: "Issue prompt" })).not.toBeInTheDocument();
        }
        act(() => { vi.runOnlyPendingTimers(); });
        expect(savedDraft().agent.prompt).toBe("");
        await act(reloadDraft);
        reopen();
        expect(prompt()).toHaveValue("");
      });
    }

    for (const reopenBeforeSuccess of [false, true]) {
      it(`retains draft B when A succeeds ${reopenBeforeSuccess ? "after close and reopen" : "while mounted"}`, async () => {
        let accept!: () => void;
        mockQuickCreateIssue.mockReturnValueOnce(new Promise<void>((resolve) => { accept = resolve; }));
        renderDraft();
        typePrompt("Draft A");
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Send to agent$/i })); });
        expect(mockQuickCreateIssue).toHaveBeenCalledWith(expect.objectContaining({ prompt: "Draft A" }), { workspaceId: "ws-test" });
        if (reopenBeforeSuccess) {
          close();
          reopen();
        }
        typePrompt("Draft B");
        expect(realDraftStore.getState().draft.agent.prompt).toBe("Draft A");
        if (reopenBeforeSuccess) {
          // Publish B through its own close, before A's detached request settles.
          close();
          reopen();
        }
        await act(async () => { accept(); });
        expect(prompt()).toHaveValue("Draft B");
        expect(realDraftStore.getState().draft.agent.prompt).toBe("Draft B");
        close();
        act(() => { vi.runOnlyPendingTimers(); });
        await act(reloadDraft);
        reopen();
        expect(prompt()).toHaveValue("Draft B");
      });
    }

    it("consumes an untouched draft after its dialog closes before success", async () => {
      let accept!: () => void;
      mockQuickCreateIssue.mockReturnValueOnce(new Promise<void>((resolve) => { accept = resolve; }));
      renderDraft();
      typePrompt("Draft A");
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Send to agent$/i })); });
      close();
      expect(realDraftStore.getState().draft.agent.prompt).toBe("Draft A");
      await act(async () => { accept(); });
      expect(realDraftStore.getState().draft.agent.prompt).toBe("");
      act(() => { vi.runOnlyPendingTimers(); });
      await act(reloadDraft);
      reopen();
      expect(prompt()).toHaveValue("");
    });
  });

  for (const sourceContext of [false, true]) {
    it(`records the submitted actor only after accepted ${sourceContext ? "comment-context" : "ordinary"} creation`, async () => {
      let accept!: () => void;
      const request = sourceContext ? mockCreateCommentSubIssue : mockQuickCreateIssue;
      request.mockImplementationOnce(() => new Promise<void>((resolve) => { accept = resolve; }));
      mockAgentsData.list.push({ id: "agent-2", name: "Ada", archived_at: null, runtime_id: "runtime-1" });
      renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn(),
        data: sourceContext ? sourceContextPanelData : undefined });
      fireEvent.click(screen.getByRole("button", { name: /^Send to agent$/i }));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect(mockCaptureScope).toHaveBeenCalledWith("ws-test", "user-1");
      fireEvent.click(screen.getByRole("button", { name: "Ada" }));
      expect(screen.getByRole("button", { name: "Ada" })).toHaveAttribute("data-selected", "true");
      expect(mockRecordSuccessfulActor).not.toHaveBeenCalled();
      await act(async () => { accept(); });
      expect(mockRecordSuccessfulActor).toHaveBeenCalledWith(
        { type: "agent", id: "agent-1" }, mockPreferenceScope,
      );
    });

    for (const identityChange of ["workspace switch", "same-user relogin"]) {
      it(`skips stale preferences after ${identityChange} during ${sourceContext ? "comment-context" : "ordinary"} creation`, async () => {
        let accept!: () => void;
        const request = sourceContext ? mockCreateCommentSubIssue : mockQuickCreateIssue;
        request.mockImplementationOnce(() => new Promise<void>((resolve) => { accept = resolve; }));
        renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn(),
          data: sourceContext ? sourceContextPanelData : undefined });
        fireEvent.click(screen.getByRole("button", { name: /^Send to agent$/i }));
        await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
        mockIsScopeCurrent.mockReturnValue(false);
        await act(async () => { accept(); });
        expect(mockRecordSuccessfulActor).not.toHaveBeenCalled();
        expect(mockSetLastActor).not.toHaveBeenCalled();
        expect(mockToastSuccess).toHaveBeenCalled();
      });
    }

    it(`does not record rejected ${sourceContext ? "comment-context" : "ordinary"} creation as recently used`, async () => {
      const request = sourceContext ? mockCreateCommentSubIssue : mockQuickCreateIssue;
      request.mockRejectedValueOnce(new Error("Temporarily unavailable"));
      renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn(),
        data: sourceContext ? sourceContextPanelData : undefined });
      await userEvent.click(screen.getByRole("button", { name: /^Send to agent$/i }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Temporarily unavailable");
      expect(mockRecordSuccessfulActor).not.toHaveBeenCalled();
    });
  }

  it.each(["last successful", "explicit", "draft"])("preserves %s actor priority through delayed preference hydration", (seed) => {
    mockAgentsData.list.push({ id: "agent-2", name: "Ada", archived_at: null, runtime_id: "runtime-1" });
    mockQuickCreateStore.lastActorType = "agent";
    mockQuickCreateStore.lastActorId = "agent-2";
    if (seed === "draft") {
      mockIssueDraftStore.draft.agent.actorType = "agent";
      mockIssueDraftStore.draft.agent.actorId = "agent-1";
    }
    mockIsStoreReady.mockReturnValue(false);
    const props = { onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn(),
      data: seed === "explicit" ? { agent_id: "agent-1" } : undefined };
    const panel = renderPanel(props);
    expect(mockRehydrate).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Bohan" })).toHaveAttribute("data-selected", seed === "last successful" ? "false" : "true");
    mockIsStoreReady.mockReturnValue(true);
    panel.rerender(<I18nProvider locale="en" resources={TEST_RESOURCES}><AgentCreatePanel {...props} /></I18nProvider>);
    expect(screen.getByRole("button", { name: seed === "last successful" ? "Ada" : "Bohan" })).toHaveAttribute("data-selected", "true");
    expect(screen.getByRole("textbox", { name: "Issue prompt" })).toHaveValue("Persisted draft prompt");
    expect(mockRecordSuccessfulActor).not.toHaveBeenCalled();
  });

  it("clears the AI preview when continuous creation starts a new agent draft", async () => {
    mockQuickCreateStore.keepOpen = true;
    const onClose = vi.fn();
    renderPanel({ onClose, isExpanded: false, setIsExpanded: vi.fn() });
    await userEvent.click(screen.getByRole("button", { name: "Help me refine" }));
    await screen.findByRole("button", { name: "Undo" });
    await userEvent.click(screen.getByRole("button", { name: /^Send to agent$/ }));
    await waitFor(() => expect(screen.queryByText("Clarified request")).not.toBeInTheDocument());
    expect(screen.getByRole("textbox", { name: "Issue prompt" })).toHaveValue("");
    expect(screen.queryByRole("group", { name: "Creation method" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Help me refine" })).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  // The real-editor suite owns delayed focus transfer. This suite exercises
  // the actual panel's deferred reveal with both possible final focus owners.
  it.each(["answer", "editor"] as const)("reveals the refined draft only when %s owns focus at the layout frame", async (target) => {
    let resolve!: (value: { text: string; questions: string[] }) => void;
    mockOptimizeDescription.mockReturnValueOnce(new Promise<{ text: string; questions: string[] }>((done) => { resolve = done; }));
    renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });
    const editor = screen.getByRole("textbox", { name: "Issue prompt" });
    const content = editor.parentElement!;
    const scroll = content.closest<HTMLElement>(".overflow-y-auto")!;
    expect(scroll).not.toBeNull();
    const frames: FrameRequestCallback[] = [];
    await userEvent.click(screen.getByRole("button", { name: "Help me refine" }));
    const requestFrame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => frames.push(callback));
    const contentBounds = vi.spyOn(content, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 360, 400, 500));
    const scrollBounds = vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 400, 300));
    scroll.scrollTop = 80;
    const scrollWrite = vi.spyOn(scroll, "scrollTop", "set");
    try {
      await act(async () => { resolve({ text: "Clarified request", questions: ["Which refund should be examined?"] }); });
      const answer = screen.getByRole("textbox", { name: "Which refund should be examined?" });
      expect(frames.length).toBeGreaterThan(0);
      if (target === "answer") {
        await userEvent.type(answer, "The latest refund.");
      } else {
        // The real ContentEditor restores focus before this layout frame;
        // here the lightweight editor deliberately exposes a native textarea.
        act(() => editor.focus());
      }
      requestFrame.mockRestore();
      act(() => { for (const callback of frames) callback(performance.now()); });
      if (target === "answer") {
        expect(answer).toHaveFocus();
        expect(answer).toHaveValue("The latest refund.");
        expect(scroll.scrollTop).toBe(80);
        expect(scrollWrite).not.toHaveBeenCalled();
      } else {
        expect(editor).toHaveFocus();
        expect(scroll.scrollTop).toBe(340);
        expect(scrollWrite).toHaveBeenCalledOnce();
      }
      expect(mockQuickCreateIssue).not.toHaveBeenCalled();
    } finally {
      requestFrame.mockRestore();
      contentBounds.mockRestore();
      scrollBounds.mockRestore();
      scrollWrite.mockRestore();
    }
  });

  it("optimizes only the agent draft and creates with the adopted prompt", async () => {
    renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });
    await userEvent.click(screen.getByRole("button", { name: "Help me refine" }));
    await screen.findByRole("button", { name: "Undo" });
    expect(mockQuickCreateIssue).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Issue prompt" })).toHaveValue("Clarified request");
    expect(mockIssueDraftStore.draft.agent.prompt).toBe("Clarified request");
    expect(mockIssueDraftStore.draft.manual.description).toBe("");
    await userEvent.click(screen.getByRole("button", { name: /^Send to agent$/ }));
    expect(mockQuickCreateIssue).toHaveBeenCalledWith(expect.objectContaining({ prompt: "Clarified request" }), { workspaceId: "ws-test" });
  });

  it("loads the persisted prompt draft when no transient prompt is provided", () => {
    renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });

    expect(
      screen.getByRole("textbox", { name: "Issue prompt" }),
    ).toHaveValue("Persisted draft prompt");
  });

  it("switches development scenarios between agents and squads without replacing the draft", async () => {
    mockAgentsData.list = [
      { id: "agent-1", name: "Review Partner", archived_at: null, runtime_id: "runtime-1", template_key: "code-reviewer" },
      { id: "agent-2", name: "Test Partner", archived_at: null, runtime_id: "runtime-1", template_key: "qa-engineer" },
    ];
    mockSquadsData.list = [
      { id: "squad-1", name: "Repair Team", leader_id: "agent-1", archived_at: null, template_key: "bug-fix" },
      { id: "squad-2", name: "Discovery Team", leader_id: "agent-1", archived_at: null, template_key: "discovery" },
    ];
    const user = userEvent.setup();
    renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });
    const editor = screen.getByRole("textbox", { name: "Issue prompt" });
    const reviewPlaceholder = editor.getAttribute("placeholder");

    await user.click(screen.getByRole("button", { name: /Test Partner/ }));
    expect(editor.getAttribute("placeholder")).not.toBe(reviewPlaceholder);
    const testPlaceholder = editor.getAttribute("placeholder");

    await user.click(screen.getByRole("button", { name: /Repair Team/ }));
    expect(editor.getAttribute("placeholder")).not.toBe(testPlaceholder);
    expect(editor.getAttribute("placeholder")).not.toBe(reviewPlaceholder);
    const repairPlaceholder = editor.getAttribute("placeholder");

    await user.click(screen.getByRole("button", { name: /Discovery Team/ }));
    expect(editor.getAttribute("placeholder")).not.toBe(repairPlaceholder);
    expect(editor).toHaveValue("Persisted draft prompt");
    expect(mockIssueDraftStore.draft.agent.prompt).toBe("Persisted draft prompt");
    expect(mockQuickCreateIssue).not.toHaveBeenCalled();
  });

  it("restores unfinished actor, project, priority, and due-date selections after remount", async () => {
    mockSquadsData.list = [
      { id: "squad-1", name: "Frontend Squad", leader_id: "agent-1", archived_at: null },
    ];
    mockProjectsQuery.data = [{ id: "proj-1", title: "Web", icon: null }];
    mockCreateSettingsStore.quickCreateFields = ["project", "priority", "due_date"];
    const user = userEvent.setup();

    const firstOpen = renderPanel({
      onClose: vi.fn(),
      isExpanded: false,
      setIsExpanded: vi.fn(),
    });

    await user.click(screen.getByRole("button", { name: /Frontend Squad/ }));
    await user.click(screen.getByTestId("project-picker"));
    await user.click(screen.getByTestId("priority-picker"));
    await user.click(screen.getByTestId("due-date-picker"));

    expect(mockIssueDraftStore.draft.agent).toEqual(
      expect.objectContaining({ actorType: "squad", actorId: "squad-1" }),
    );
    expect(mockIssueDraftStore.draft.shared).toEqual(
      expect.objectContaining({
        projectId: "proj-1",
        priority: "high",
        dueDate: "2026-08-01",
      }),
    );

    firstOpen.unmount();
    renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });

    expect(screen.getByRole("button", { name: /Frontend Squad/ })).toHaveAttribute(
      "data-selected",
      "true",
    );
    expect(screen.getByTestId("project-picker")).toHaveTextContent("Project proj-1");
    expect(screen.getByTestId("priority-picker")).toHaveTextContent("Priority high");
    expect(screen.getByTestId("due-date-picker")).toHaveTextContent("Due date 2026-08-01");
  });

  it("writes prompt changes back to the draft store and clears them after submit", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    renderPanel({ onClose, isExpanded: false, setIsExpanded: vi.fn() });

    const editor = screen.getByRole("textbox", { name: "Issue prompt" });

    await user.clear(editor);
    await user.type(editor, "New agent prompt");
    expect(mockSetAgent).toHaveBeenLastCalledWith({ prompt: "New agent prompt" });

    await user.click(screen.getByRole("button", { name: /^Send to agent$/i }));

    await waitFor(() => {
      expect(mockQuickCreateIssue).toHaveBeenCalledWith({
        agent_id: "agent-1",
        prompt: "New agent prompt",
        project_id: undefined,
      }, { workspaceId: "ws-test" });
    });

    expect(mockRecordSuccessfulActor).toHaveBeenCalledWith({ type: "agent", id: "agent-1" }, mockPreferenceScope);
    // A successful create ends the whole unified draft.
    expect(mockClearDraft).toHaveBeenCalled();
    expect(mockSetLastMode).toHaveBeenCalledWith("agent");
    expect(onClose).toHaveBeenCalled();
  });

  it("shows the upgrade recovery immediately when quick create is rejected by the issue preflight", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    mockQuickCreateIssue.mockRejectedValue(
      new ApiError("workspace has reached its issue limit", 402, "Payment Required", {
        code: "issue_limit_reached",
        limit: 1000,
        policy_revision: 1,
      }),
    );

    renderPanel({ onClose, isExpanded: false, setIsExpanded: vi.fn() });
    await user.click(screen.getByRole("button", { name: /^Send to agent$/i }));

    await waitFor(() => {
      expect(mockShowIssueLimitUpgradePrompt).toHaveBeenCalledTimes(1);
    });
    expect(mockToastSuccess).not.toHaveBeenCalled();
    expect(mockClearDraft).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("reveals optional fields from the overflow and submits their values", async () => {
    const user = userEvent.setup();

    renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });

    expect(screen.queryByTestId("priority-picker")).not.toBeInTheDocument();
    await user.click(screen.getByText("Set priority..."));
    await user.click(screen.getByTestId("priority-picker"));
    await user.click(screen.getByRole("button", { name: /^Send to agent$/i }));

    await waitFor(() => {
      expect(mockQuickCreateIssue).toHaveBeenCalledWith(
        expect.objectContaining({
          agent_id: "agent-1",
          priority: "high",
        }),
       { workspaceId: "ws-test" });
    });
  });

  it("routes Customize fields to Settings → Preferences, keeping the typed prompt", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    renderPanel({ onClose, isExpanded: false, setIsExpanded: vi.fn() });

    const editor = screen.getByRole("textbox", { name: "Issue prompt" });
    fireEvent.change(editor, { target: { value: "Half-typed request" } });
    await user.click(screen.getByRole("button", { name: "Customize fields..." }));

    expect(mockSetAgent).toHaveBeenLastCalledWith({ prompt: "Half-typed request" });
    expect(onClose).toHaveBeenCalled();
    expect(mockNavigationPush).toHaveBeenCalledWith("/ws-test/settings?tab=preferences");
  });

  it("respects fields enabled in Settings → Preferences by rendering them inline", () => {
    mockCreateSettingsStore.quickCreateFields = ["project", "priority", "due_date"];

    renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });

    expect(screen.getByTestId("project-picker")).toBeInTheDocument();
    expect(screen.getByTestId("priority-picker")).toBeInTheDocument();
    expect(screen.getByTestId("due-date-picker")).toBeInTheDocument();
  });

  it("submits seeded priority and due date as authoritative quick-create fields", async () => {
    const user = userEvent.setup();

    renderPanel({
      onClose: vi.fn(),
      isExpanded: false,
      setIsExpanded: vi.fn(),
      data: { priority: "urgent", due_date: "2026-08-01" },
    });

    await user.click(screen.getByRole("button", { name: /^Send to agent$/i }));

    await waitFor(() => {
      expect(mockQuickCreateIssue).toHaveBeenCalledWith(
        expect.objectContaining({
          priority: "urgent",
          due_date: "2026-08-01",
        }),
       { workspaceId: "ws-test" });
    });
  });

  // MUL-5181 P0: success may only consume the draft it submitted — the editor
  // stays interactive during the request, so mid-flight edits must survive.
  it("typing draft B while draft A's quick-create is pending survives the success (mounted)", async () => {
    let resolveCreate!: (v: unknown) => void;
    mockQuickCreateIssue.mockImplementationOnce(
      () => new Promise((resolve) => { resolveCreate = resolve; }),
    );
    const onClose = vi.fn();
    renderPanel({ onClose, onSwitchMode: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });
    const editor = screen.getByRole("textbox", { name: "Issue prompt" });
    fireEvent.change(editor, { target: { value: "Draft A prompt" } });
    fireEvent.click(screen.getByRole("button", { name: /^Send to agent$/i }));
    await waitFor(() => expect(mockQuickCreateIssue).toHaveBeenCalled());

    expect(screen.getByRole("button", { name: "Switch to Manual" })).toBeDisabled();
    // Mid-flight edit replaces the singleton draft's object identity.
    mockIssueDraftStore.draft = {
      ...emptyIssueDraft(),
      agent: { ...emptyIssueDraft().agent, prompt: "Draft B prompt" },
    };

    await act(async () => {
      resolveCreate(undefined);
      await Promise.resolve();
    });

    expect(mockClearDraft).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(mockIssueDraftStore.draft.agent.prompt).toBe("Draft B prompt");
  });

  // MUL-5181 P0: a submit that outlives its dialog may only consume the draft
  // it submitted — never one typed after closing and reopening.
  it("a late quick-create success does NOT clear a draft replaced after close", async () => {
    let resolveCreate!: (v: unknown) => void;
    mockQuickCreateIssue.mockImplementationOnce(
      () => new Promise((resolve) => { resolveCreate = resolve; }),
    );
    const view = renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });
    const editor = screen.getByRole("textbox", { name: "Issue prompt" });
    fireEvent.change(editor, { target: { value: "Draft A prompt" } });
    fireEvent.click(screen.getByRole("button", { name: /^Send to agent$/i }));
    await waitFor(() => expect(mockQuickCreateIssue).toHaveBeenCalled());

    view.unmount();
    mockIssueDraftStore.draft = {
      ...emptyIssueDraft(),
      agent: { ...emptyIssueDraft().agent, prompt: "Draft B prompt" },
    };

    await act(async () => {
      resolveCreate(undefined);
      await Promise.resolve();
    });

    expect(mockClearDraft).not.toHaveBeenCalled();
    expect(mockIssueDraftStore.draft.agent.prompt).toBe("Draft B prompt");
  });

  it("a late quick-create success still clears an untouched draft", async () => {
    let resolveCreate!: (v: unknown) => void;
    mockQuickCreateIssue.mockImplementationOnce(
      () => new Promise((resolve) => { resolveCreate = resolve; }),
    );
    const view = renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });
    const editor = screen.getByRole("textbox", { name: "Issue prompt" });
    fireEvent.change(editor, { target: { value: "Draft A prompt" } });
    fireEvent.click(screen.getByRole("button", { name: /^Send to agent$/i }));
    await waitFor(() => expect(mockQuickCreateIssue).toHaveBeenCalled());

    view.unmount();
    await act(async () => {
      resolveCreate(undefined);
      await Promise.resolve();
    });

    expect(mockClearDraft).toHaveBeenCalled();
  });

  it("passes referenced upload attachment ids to quick-create", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    renderPanel({ onClose, isExpanded: false, setIsExpanded: vi.fn() });

    await user.click(screen.getByRole("button", { name: "Mock editor upload" }));
    await waitFor(() => expect(mockApiUploadFile).toHaveBeenCalled());

    const editor = screen.getByRole("textbox", { name: "Issue prompt" });
    await user.clear(editor);
    fireEvent.change(editor, {
      target: {
        value: "Create issue with ![image](/api/attachments/019ec09d-6222-722b-bdfa-427b105d80be/download)",
      },
    });

    await user.click(screen.getByRole("button", { name: /^Send to agent$/i }));

    await waitFor(() => {
      expect(mockQuickCreateIssue).toHaveBeenCalledWith({
        agent_id: "agent-1",
        prompt: "Create issue with ![image](/api/attachments/019ec09d-6222-722b-bdfa-427b105d80be/download)",
        project_id: undefined,
        parent_issue_id: undefined,
        attachment_ids: ["019ec09d-6222-722b-bdfa-427b105d80be"],
      }, { workspaceId: "ws-test" });
    });
  });

  // Picking a squad routes the submission through `squad_id` (not
  // `agent_id`) so the backend can resolve the squad's leader agent and
  // inject the squad-leader briefing on dispatch. The persisted preference
  // remembers the actor type so the next open defaults back to the squad.
  it("submits squad_id when the user picks a squad in the actor picker", async () => {
    mockSquadsData.list = [
      { id: "squad-1", name: "Frontend Squad", leader_id: "agent-1", archived_at: null },
    ];
    const user = userEvent.setup();
    const onClose = vi.fn();

    renderPanel({ onClose, isExpanded: false, setIsExpanded: vi.fn() });

    // The picker mock renders both sections inline as buttons; click the
    // squad row directly.
    await user.click(screen.getByRole("button", { name: /Frontend Squad/ }));

    const editor = screen.getByRole("textbox", { name: "Issue prompt" });
    await user.clear(editor);
    await user.type(editor, "Investigate the regression");

    await user.click(screen.getByRole("button", { name: /^Send to agent$/i }));

    await waitFor(() => {
      expect(mockQuickCreateIssue).toHaveBeenCalledWith({
        squad_id: "squad-1",
        prompt: "Investigate the regression",
        project_id: undefined,
      }, { workspaceId: "ws-test" });
    });
    expect(mockRecordSuccessfulActor).toHaveBeenCalledWith({ type: "squad", id: "squad-1" }, mockPreferenceScope);
  });

  // An Observer (built-in Architect, reviewers, analysts) cannot run the
  // `multica issue create` this flow hands it. Picker gating and seeding live
  // here; the level rule itself is pinned in core/agents/autonomy.test.ts.
  describe("creators that cannot create issues", () => {
    const architect = { id: "agent-architect", name: "Architect", archived_at: null, runtime_id: "runtime-1", autonomy_level: "observer" };

    it("lists them disabled with the reason and never seeds one from history", () => {
      mockAgentsData.list = [architect, ...mockAgentsData.list];
      mockSquadsData.list = [{ id: "squad-review", name: "Review Squad", leader_id: "agent-architect", archived_at: null }];
      mockQuickCreateStore.lastActorType = "agent";
      mockQuickCreateStore.lastActorId = "agent-architect";

      renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });

      const row = screen.getByRole("button", { name: "Architect" });
      expect(row).toBeDisabled();
      expect(row.dataset.reason).toMatch(/Observer, so it cannot create issues/);
      // The squad's leader is the one who would run the create.
      expect(screen.getByRole("button", { name: "Review Squad" })).toBeDisabled();
      // The last accepted creator is skipped instead of reopening the dead end.
      expect(screen.getByRole("button", { name: "Bohan" })).toHaveAttribute("data-selected", "true");
    });

    it("explains an explicitly requested one and hands off to manual creation assigned to it", async () => {
      const user = userEvent.setup();
      const onSwitchMode = vi.fn();
      mockAgentsData.list = [architect, ...mockAgentsData.list];
      // A stale manual assignee must not survive a button that names Architect.
      mockIssueDraftStore.draft.manual.assigneeType = "member";
      mockIssueDraftStore.draft.manual.assigneeId = "user-1";

      renderPanel({ onClose: vi.fn(), onSwitchMode, isExpanded: false, setIsExpanded: vi.fn(), data: { agent_id: "agent-architect" } });

      expect(screen.getByText("Architect cannot create this issue")).toBeInTheDocument();
      expect(screen.getByText(/needs autonomy level Contributor or above\. Architect is Observer/)).toBeInTheDocument();
      // Blocked but focusable, so the reason can be reached; see "blocked submit".
      const create = screen.getByRole("button", { name: /^Send to agent$/i });
      expect(create).not.toBeDisabled();
      expect(create).toHaveAttribute("aria-disabled", "true");
      expect(create).toHaveAccessibleDescription("The selected creator cannot create issues. Create manually instead.");

      await user.click(screen.getByRole("button", { name: "Create manually and assign to Architect" }));
      expect(mockSetManual).toHaveBeenCalledWith({ assigneeType: "agent", assigneeId: "agent-architect" });
      expect(onSwitchMode).toHaveBeenCalledTimes(1);
      expect(mockQuickCreateIssue).not.toHaveBeenCalled();
    });

    // The disabled button does not cover the keyboard path.
    it("does not send through the send shortcut either", () => {
      mockAgentsData.list = [architect, ...mockAgentsData.list];
      renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn(), data: { agent_id: "agent-architect" } });

      fireEvent.keyDown(screen.getByRole("textbox", { name: "Issue prompt" }), { key: "Enter", metaKey: true });

      expect(mockQuickCreateIssue).not.toHaveBeenCalled();
    });

    it("explains the server refusal when the level changed after the list loaded", async () => {
      const user = userEvent.setup();
      mockQuickCreateIssue.mockRejectedValueOnce(
        new ApiError("autonomy refused", 422, "Unprocessable Entity", {
          code: "agent_autonomy_insufficient", autonomy_level: "observer", required_autonomy: "contributor",
        }),
      );

      renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });
      await user.click(screen.getByRole("button", { name: /^Send to agent$/i }));

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "has autonomy level Observer, so it cannot create issues; Create with agent needs Contributor or above.",
      );
      // The refreshed list is what disables the creator and shows the notice.
      expect(mockRefetchAgents).toHaveBeenCalledTimes(1);
      expect(mockRecordSuccessfulActor).not.toHaveBeenCalled();
    });

    it.each([
      ["a non-string level", { autonomy_level: 42 }],
      ["no level at all", {}],
    ])("falls back to the server sentence for %s", async (_label, fields) => {
      const user = userEvent.setup();
      const sentence = "The agent that would create this issue has autonomy level observer.";
      mockQuickCreateIssue.mockRejectedValueOnce(
        new ApiError(sentence, 422, "Unprocessable Entity", { code: "agent_autonomy_insufficient", ...fields }),
      );

      renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });
      await user.click(screen.getByRole("button", { name: /^Send to agent$/i }));

      expect(await screen.findByRole("alert")).toHaveTextContent(sentence);
    });
  });

  // Squads whose leader agent isn't visible (archived, private, etc.) must
  // not appear in the picker — the backend would reject the pick on
  // validateAssigneePair, and showing them invites a confusing dead path.
  it("hides squads whose leader agent is not in the visible-agents list", () => {
    mockSquadsData.list = [
      { id: "squad-orphan", name: "Orphan Squad", leader_id: "agent-missing", archived_at: null },
    ];

    renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });

    expect(screen.queryByRole("button", { name: /Orphan Squad/ })).toBeNull();
  });

  // A successful create used to persist its project, so the NEXT open
  // re-seeded the pill with it and quietly filed the following issue into the
  // same place. The target project belongs to the issue being filed, not to
  // the user as a standing preference — the actor is the only thing that
  // carries over now (MUL-5862).
  describe("project is not remembered across creates", () => {
    it("ignores a lastProjectId left behind by an older build", () => {
      mockQuickCreateStore.lastProjectId = "proj-1";
      mockProjectsQuery.data = [{ id: "proj-1", title: "Web", icon: null }];
      mockProjectsQuery.isSuccess = true;

      renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });

      // Seeding from it is exactly the removed behavior — the pill must be
      // empty, and with no value there is nothing to clear.
      expect(screen.getByTestId("project-picker")).toHaveTextContent("Project none");
      expect(screen.queryByRole("button", { name: "Clear project" })).not.toBeInTheDocument();
    });

    it("still submits the project picked in this session", async () => {
      // Guard against over-removal: dropping the memory must not drop the
      // field from the outgoing request.
      const user = userEvent.setup();
      mockProjectsQuery.data = [{ id: "proj-1", title: "Web", icon: null }];
      mockProjectsQuery.isSuccess = true;

      renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });

      await user.click(screen.getByRole("button", { name: /Bohan/ }));
      await user.click(screen.getByTestId("project-picker"));
      await user.type(
        screen.getByRole("textbox", { name: "Issue prompt" }),
        "Ship it",
      );
      await user.click(screen.getByRole("button", { name: /^Send to agent$/i }));

      await waitFor(() => {
        expect(mockQuickCreateIssue).toHaveBeenCalledWith(
          expect.objectContaining({ project_id: "proj-1" }),
         { workspaceId: "ws-test" });
      });
      // The actor is still remembered — only the project memory is gone.
      expect(mockRecordSuccessfulActor).toHaveBeenCalledWith({ type: "agent", id: "agent-1" }, mockPreferenceScope);
    });
  });

  // If the unfinished draft points at a project that has been deleted (or
  // moved to another workspace), the modal must not keep submitting that dead
  // UUID. Once the projects query resolves and the id is missing, we clear
  // BOTH local state and the draft; dropping only local state would leave the
  // next open re-seeding the same dead value and trigger the server's
  // `project not found` rejection. The draft is now the only persisted copy —
  // the last-create memory is gone (MUL-5862).
  it("clears a stale drafted project once the projects list resolves without it", async () => {
    mockIssueDraftStore.draft.shared.projectId = "deleted-proj";
    mockProjectsQuery.data = [];
    mockProjectsQuery.isSuccess = true;

    renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });

    await waitFor(() => {
      expect(mockSetShared).toHaveBeenCalledWith({ projectId: undefined });
    });
    expect(screen.getByTestId("project-picker")).toHaveTextContent("Project none");
  });

  // Dropping a project used to cost two clicks — open the popover, hit
  // "No project" — because the pill had no clear affordance of its own
  // (MUL-5862). The × is part of the pill, so it only exists once the field
  // has a value to drop.
  describe("project pill quick-clear", () => {
    it("has no × while no project is selected", () => {
      renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });

      expect(screen.getByTestId("project-picker")).toHaveTextContent("Project none");
      expect(screen.queryByRole("button", { name: "Clear project" })).not.toBeInTheDocument();
    });

    it("clears local state and the shared draft in one click", async () => {
      const user = userEvent.setup();
      mockIssueDraftStore.draft.shared.projectId = "proj-1";
      mockProjectsQuery.data = [{ id: "proj-1", title: "Web", icon: null }];
      mockProjectsQuery.isSuccess = true;

      renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });
      expect(screen.getByTestId("project-picker")).toHaveTextContent("Project proj-1");

      await user.click(screen.getByRole("button", { name: "Clear project" }));

      expect(screen.getByTestId("project-picker")).toHaveTextContent("Project none");
      expect(mockSetShared).toHaveBeenCalledWith({ projectId: undefined });
      // The × retires with the value it cleared.
      expect(screen.queryByRole("button", { name: "Clear project" })).not.toBeInTheDocument();
    });
  });

  // Mirror case: while the query is still loading, we must NOT preemptively
  // clear the drafted project — that would wipe a perfectly valid selection
  // on every open before the list ever renders.
  it("keeps the drafted project while the projects list is still loading", () => {
    mockIssueDraftStore.draft.shared.projectId = "proj-1";
    mockProjectsQuery.data = [];
    mockProjectsQuery.isSuccess = false;

    renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });

    expect(mockSetShared).not.toHaveBeenCalled();
    expect(screen.getByTestId("project-picker")).toHaveTextContent("Project proj-1");
  });

  // When the modal was opened from "Add sub issue" on an existing issue,
  // the manual panel transfers parent_issue_id through the `data` payload
  // on switch-to-agent. The agent panel must forward that UUID to the
  // quick-create API silently — without surfacing a parent picker — so the
  // new issue is filed as a sub-issue. Dropping parent_issue_id here was
  // the original bug; this locks the wiring in.
  it("forwards parent_issue_id from the carry payload to the quick-create API", async () => {
    const user = userEvent.setup();

    renderPanel({
      onClose: vi.fn(),
      isExpanded: false,
      setIsExpanded: vi.fn(),
      data: {
        parent_issue_id: "parent-uuid-1",
        parent_issue_identifier: "MUL-2534",
      },
    });

    // Sub-issue context chip is visible so the user knows the new issue
    // will be filed as a sub-issue.
    expect(screen.getByTestId("agent-sub-issue-chip")).toBeInTheDocument();

    const editor = screen.getByRole("textbox", { name: "Issue prompt" });
    await user.clear(editor);
    await user.type(editor, "Investigate the regression");

    await user.click(screen.getByRole("button", { name: /^Send to agent$/i }));

    await waitFor(() => {
      expect(mockQuickCreateIssue).toHaveBeenCalledWith({
        agent_id: "agent-1",
        prompt: "Investigate the regression",
        project_id: undefined,
        parent_issue_id: "parent-uuid-1",
      }, { workspaceId: "ws-test" });
    });
  });

  // The sub-issue chip is purely opt-in context — it only appears when the
  // modal was opened from an "Add sub issue" entry. A plain quick-create
  // (no parent in data) must NOT render the chip; otherwise users would see
  // a stray badge on every quick-create.
  it("does not render the sub-issue chip when no parent is seeded", () => {
    renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });
    expect(screen.queryByTestId("agent-sub-issue-chip")).toBeNull();
  });

  it("keeps captured context separate from the upstream prompt scroller", () => {
    renderPanel({
      onClose: vi.fn(),
      isExpanded: false,
      setIsExpanded: vi.fn(),
      data: sourceContextPanelData,
    });

    const prompt = screen.getByPlaceholderText(
      'Tell the agent what to do with this context, e.g. "continue investigating and fix the issue described here"',
    ).closest(".overflow-y-auto");
    const sourceContext = document.querySelector<HTMLElement>('[data-slot="source-context-preview"]');

    expect(prompt).toHaveClass("flex-1", "min-h-0", "overflow-y-auto");
    expect(sourceContext).toHaveClass("shrink-0");
    expect(prompt?.parentElement).toBe(sourceContext?.parentElement);
    expect(prompt?.nextElementSibling).toBe(sourceContext);
    expect(prompt).not.toContainElement(sourceContext);
  });

  it("submits source-context agent create through the dedicated endpoint", async () => {
    const user = userEvent.setup();
    renderPanel({
      onClose: vi.fn(),
      isExpanded: false,
      setIsExpanded: vi.fn(),
      data: {
        ...sourceContextPanelData,
        parent_issue_id: "parent-uuid-1",
        parent_issue_identifier: "MUL-9",
      },
    });

    const editor = screen.getByPlaceholderText(
      'Tell the agent what to do with this context, e.g. "continue investigating and fix the issue described here"',
    );
    await user.clear(editor);
    await user.type(editor, "Investigate with captured context");
    await user.click(screen.getByRole("button", { name: /^Send to agent$/i }));

    await waitFor(() => expect(mockCreateCommentSubIssue).toHaveBeenCalledWith(
      "comment-source",
      {
        mode: "agent",
        capture_token: "sha256:preview-token",
        quick_create: expect.objectContaining({
          agent_id: "agent-1",
          prompt: "Investigate with captured context",
        }),
      },
     { workspaceId: "ws-test" }));
    expect(mockQuickCreateIssue).not.toHaveBeenCalled();
  });

  it("keeps an empty source comment ID on the ordinary creation path", async () => {
    renderPanel({
      onClose: vi.fn(),
      isExpanded: false,
      setIsExpanded: vi.fn(),
      data: { anchor_comment_id: "" },
    });

    const submit = screen.getByRole("button", { name: /^Send to agent$/i });
    expect(submit).not.toHaveAttribute("aria-disabled", "true");
    fireEvent.click(submit);

    await waitFor(() => expect(mockQuickCreateIssue).toHaveBeenCalledTimes(1));
    expect(mockCreateCommentSubIssue).not.toHaveBeenCalled();
  });

  // MUL-4808 — Quick Create already gated Create; these pin the two gaps:
  // the mode switch (which re-serializes the prompt into the manual draft)
  // and the file button that used to lock during an upload for no reason.
  describe("upload submit gate", () => {
    function startPendingUpload() {
      let release!: (result: unknown) => void;
      mockApiUploadFile.mockImplementationOnce(
        () => new Promise((resolve) => { release = resolve; }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Mock editor upload" }));
      return { release: (result: unknown) => release(result) };
    }

    it("blocks Switch to Manual while an upload is in flight", async () => {
      const onSwitchMode = vi.fn();
      renderPanel({ onClose: vi.fn(), onSwitchMode, isExpanded: false, setIsExpanded: vi.fn() });

      startPendingUpload();

      // The switch hands the serialized prompt to the manual panel — mid-upload
      // that prompt has already lost the pending image.
      const switchButton = screen.getByRole("button", { name: /Switch to Manual/i });
      await waitFor(() => expect(switchButton).toBeDisabled());
      fireEvent.click(switchButton);
      expect(onSwitchMode).not.toHaveBeenCalled();
    });

    it("keeps the attach-file button usable during an upload so files can queue", async () => {
      renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });

      startPendingUpload();

      // Each file is its own queue entry — making users wait for the first to
      // land before picking the second was a restriction with no race behind
      // it, and this issue explicitly removed it.
      const submit = await screen.findByRole("button", { name: "Uploading…" });
      // Busy states stay natively disabled; only explainable blocks are focusable.
      expect(submit).toBeDisabled();
      expect(submit).toHaveAttribute("aria-busy", "true");
      expect(screen.getByRole("button", { name: "Upload file" })).not.toBeDisabled();
    });
  });

  // #7633 — a non-admin member's runtime list (ListVisibleAgentRuntimes) omits
  // other members' private machines, so a selected agent can point at a
  // runtime_id that is simply absent from the list the panel sees. That absence
  // used to collapse into "daemon reported no CLI version" and wall the member
  // off with a bogus upgrade prompt — even though the runtime is new enough and
  // the same create succeeds the instant the user is promoted to admin (which
  // only widens the list). The panel must NOT pre-block when it cannot see the
  // runtime at all; the server's version gate (which reads the row by id,
  // regardless of role) stays the trust boundary.
  describe("version pre-check with an unlisted runtime (#7633)", () => {
    it("does not block Create when the selected agent's runtime is not in the visible list", async () => {
      const user = userEvent.setup();
      // Member view: the agent's runtime-1 is a private machine they don't own,
      // so it never appears in their list.
      mockRuntimesData.list = [];

      renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });

      await user.click(screen.getByRole("button", { name: /Bohan/ }));

      // No misleading "daemon has no CLI version" wall...
      expect(
        screen.queryByText(/doesn't report a CLI version/i),
      ).not.toBeInTheDocument();
      // ...and Create is reachable (gated only by prompt content, as usual).
      await user.type(
        screen.getByRole("textbox", { name: "Issue prompt" }),
        "Ship it",
      );
      const create = screen.getByRole("button", { name: /^Send to agent$/i });
      expect(create).not.toBeDisabled();
      expect(create).not.toHaveAttribute("aria-disabled");

      await user.click(create);
      await waitFor(() => expect(mockQuickCreateIssue).toHaveBeenCalledTimes(1));
    });

    it("still blocks a runtime that is visible but genuinely too old", async () => {
      const user = userEvent.setup();
      // The runtime IS in the list and reports a real, below-minimum version —
      // the case the gate exists for. We must keep failing closed here.
      mockRuntimesData.list = [{ id: "runtime-1", metadata: { cli_version: "0.0.1" } }];

      renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });

      await user.click(screen.getByRole("button", { name: /Bohan/ }));

      expect(screen.getByText(/Create with agent needs ≥/i)).toBeInTheDocument();
      await user.type(
        screen.getByRole("textbox", { name: "Issue prompt" }),
        "Ship it",
      );
      const create = screen.getByRole("button", { name: /^Send to agent$/i });
      expect(create).toHaveAttribute("aria-disabled", "true");
      expect(create).toHaveAccessibleDescription(/^Daemon CLI must be ≥ /);
      // Activating it points at the recipient instead of sending.
      await user.click(create);
      expect(screen.getByRole("button", { name: "Send to trigger" })).toHaveFocus();
      expect(mockQuickCreateIssue).not.toHaveBeenCalled();
    });
  });


  // ref can gate it. Mirrors the manual-create regression.
  describe("send shortcut single-flight", () => {
    it("creates once when the send chord fires twice in the same tick", async () => {
      // Hold the request open so both presses land inside the in-flight window.
      let release!: (v: unknown) => void;
      mockQuickCreateIssue.mockImplementationOnce(
        () => new Promise((resolve) => { release = resolve; }),
      );

      renderPanel({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });

      const editor = screen.getByRole("textbox", { name: "Issue prompt" });

      // Both presses inside ONE act: React cannot re-render between them, so
      // the second handler still closes over `submitting === false`. fireEvent
      // would flush in between and hide the race entirely.
      await act(async () => {
        const press = () =>
          editor.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }),
          );
        press();
        press();
      });

      await act(async () => { release(undefined); });

      expect(mockQuickCreateIssue).toHaveBeenCalledTimes(1);
    });
  });

  // The panel is a fragment inside the shell's dialog, so the chord is bound on
  // that element. jsdom shares Chromium's bubbling here but not its focus
  // handling; the browser specs own the real-popup cases.
  describe("dialog-level send shortcut", () => {
    const renderInDialog = () => render(
      <I18nProvider locale="en" resources={TEST_RESOURCES}>
        <div role="dialog">
          <AgentCreatePanel onClose={vi.fn()} isExpanded={false} setIsExpanded={vi.fn()} />
          <input aria-label="Other field" />
        </div>
      </I18nProvider>,
    );
    beforeEach(() => {
      configureShortcutPlatform("macos");
      useShortcutStore.setState({ overrides: {} });
    });
    afterEach(() => {
      configureShortcutPlatform(null);
      useShortcutStore.setState({ overrides: {} });
    });

    it("submits from a non-input control, such as the picker a recommendation leaves focused", async () => {
      renderInDialog();
      const trigger = screen.getByRole("button", { name: "Send to trigger" });
      trigger.focus();
      fireEvent.keyDown(trigger, { key: "Enter", metaKey: true });
      await waitFor(() => expect(mockQuickCreateIssue).toHaveBeenCalledTimes(1));
    });

    it("submits once per press and ignores repeats, IME and already-handled keys", async () => {
      renderInDialog();
      const close = screen.getByRole("button", { name: "Close" });
      fireEvent.keyDown(close, { key: "Enter", metaKey: true, repeat: true });
      fireEvent.keyDown(close, { key: "Enter", metaKey: true, isComposing: true });
      fireEvent.keyDown(close, { key: "Enter" });
      const handled = (event: Event) => event.preventDefault();
      close.addEventListener("keydown", handled);
      fireEvent.keyDown(close, { key: "Enter", metaKey: true });
      close.removeEventListener("keydown", handled);
      expect(mockQuickCreateIssue).not.toHaveBeenCalled();
      fireEvent.keyDown(close, { key: "Enter", metaKey: true });
      await waitFor(() => expect(mockQuickCreateIssue).toHaveBeenCalledTimes(1));
    });

    it("leaves the chord to text fields, so the editor submits exactly once", async () => {
      renderInDialog();
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Other field" }), { key: "Enter", metaKey: true });
      expect(mockQuickCreateIssue).not.toHaveBeenCalled();
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Issue prompt" }), { key: "Enter", metaKey: true });
      await waitFor(() => expect(mockQuickCreateIssue).toHaveBeenCalledTimes(1));
      await act(async () => {});
      expect(mockQuickCreateIssue).toHaveBeenCalledTimes(1);
    });

    it("is inactive when send is a bare Enter, which must keep activating the focused control", () => {
      useShortcutStore.setState({ overrides: { send: createShortcutChord("Enter") } });
      renderInDialog();
      fireEvent.keyDown(screen.getByRole("button", { name: "Close" }), { key: "Enter" });
      expect(mockQuickCreateIssue).not.toHaveBeenCalled();
    });

    it("routes a blocked press to the blocker instead of submitting", () => {
      mockAgentsData.list = [];
      renderInDialog();
      fireEvent.keyDown(screen.getByRole("button", { name: "Close" }), { key: "Enter", metaKey: true });
      expect(screen.getByRole("link", { name: "Set up an agent" })).toHaveFocus();
      expect(mockQuickCreateIssue).not.toHaveBeenCalled();
    });
  });

  // The order of blockers and its equivalence with the old button condition
  // are pinned in packages/core/issues/quick-create-submit-state.test.ts. These
  // cases own the wiring: focusable button, readable reason, focus routing.
  describe("blocked submit", () => {
    const panelProps = () => ({ onClose: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });

    it("explains a missing description and sends focus to the editor", async () => {
      const user = userEvent.setup();
      mockIssueDraftStore.draft.agent.prompt = "";
      renderPanel(panelProps());
      const create = screen.getByRole("button", { name: /^Send to agent$/i });
      expect(create).not.toBeDisabled();
      expect(create).toHaveAttribute("aria-disabled", "true");
      expect(create).toHaveAccessibleDescription("Write a task description first");
      expect(create.className).toContain("aria-disabled:opacity-50");
      expect(create.className).not.toContain("pointer-events-none");
      expect(create).not.toHaveAttribute("title");

      // The panel also focuses the editor on mount, a frame later; let that
      // land so only the click is counted.
      await waitFor(() => expect(mockEditorFocus).toHaveBeenCalled());
      mockEditorFocus.mockClear();
      await user.click(create);
      expect(mockEditorFocus).toHaveBeenCalledTimes(1);
      expect(mockQuickCreateIssue).not.toHaveBeenCalled();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("routes a blocked send shortcut the same way as a blocked click", () => {
      mockAgentsData.list = [];
      renderPanel(panelProps());
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Issue prompt" }), { key: "Enter", metaKey: true });
      expect(screen.getByRole("link", { name: "Set up an agent" })).toHaveFocus();
      expect(mockQuickCreateIssue).not.toHaveBeenCalled();
    });

    it("focuses the editor when its description was cleared before the debounced update", async () => {
      renderPanel(panelProps());
      await waitFor(() => expect(mockEditorFocus).toHaveBeenCalled());
      mockEditorFocus.mockClear();
      mockEditorUpdates.deferred = true;

      fireEvent.change(screen.getByRole("textbox", { name: "Issue prompt" }), { target: { value: "" } });
      fireEvent.click(screen.getByRole("button", { name: /^Send to agent$/i }));

      expect(mockEditorFocus).toHaveBeenCalledTimes(1);
      expect(mockQuickCreateIssue).not.toHaveBeenCalled();
    });

    it.each([
      ["newly typed text", "Create a task from this description"],
      ["attachment-only Markdown", "![reference](/uploads/reference.png)"],
    ])("submits %s before the debounced update", async (_label, prompt) => {
      mockIssueDraftStore.draft.agent.prompt = "";
      renderPanel(panelProps());
      mockEditorUpdates.deferred = true;

      fireEvent.change(screen.getByRole("textbox", { name: "Issue prompt" }), { target: { value: prompt } });
      fireEvent.click(screen.getByRole("button", { name: /^Send to agent$/i }));

      await waitFor(() => expect(mockQuickCreateIssue).toHaveBeenCalledTimes(1));
      expect(mockQuickCreateIssue.mock.calls[0]?.[0]).toMatchObject({ prompt });
    });

    it("points at the recipient picker while no recipient is resolved", async () => {
      const user = userEvent.setup();
      // Saved fallbacks wait for preference hydration, so nothing is seeded.
      mockIsStoreReady.mockReturnValue(false);
      renderPanel(panelProps());
      const create = screen.getByRole("button", { name: /^Send to agent$/i });
      expect(create).toHaveAttribute("aria-disabled", "true");
      expect(create).toHaveAccessibleDescription("Still loading. Try again in a moment.");
      await user.click(create);
      expect(screen.getByRole("button", { name: "Send to trigger" })).toHaveFocus();
      expect(mockQuickCreateIssue).not.toHaveBeenCalled();
      expect(screen.queryByText("No agent or squad can take this")).not.toBeInTheDocument();
    });

    it("moves focus to the manual hand-off when the creator cannot create issues", async () => {
      const user = userEvent.setup();
      mockAgentsData.list = [
        { id: "agent-architect", name: "Architect", archived_at: null, runtime_id: "runtime-1", autonomy_level: "observer" },
        ...mockAgentsData.list,
      ];
      renderPanel({ ...panelProps(), data: { agent_id: "agent-architect" } });
      await user.click(screen.getByRole("button", { name: /^Send to agent$/i }));
      expect(screen.getByRole("button", { name: "Create manually and assign to Architect" })).toHaveFocus();
      expect(mockQuickCreateIssue).not.toHaveBeenCalled();
    });

    describe("with no agent or squad that can take the request", () => {
      beforeEach(() => { mockAgentsData.list = []; });

      it("says so, ahead of the empty description, and focuses the first way out", async () => {
        const user = userEvent.setup();
        mockIssueDraftStore.draft.agent.prompt = "";
        renderPanel(panelProps());
        const notice = screen.getByText("No agent or squad can take this", { selector: "p" }).parentElement!;
        expect(notice).toHaveAttribute("role", "status");
        expect(notice).toHaveTextContent("No agent or squad can take this");
        expect(notice).toHaveTextContent("This workspace has none yet.");
        expect(notice).toHaveTextContent("Your draft is kept.");
        const create = screen.getByRole("button", { name: /^Send to agent$/i });
        expect(create).toHaveAttribute("aria-disabled", "true");
        expect(create).toHaveAccessibleDescription("No agent or squad can take this");
        await user.click(create);
        expect(screen.getByRole("link", { name: "Set up an agent" })).toHaveFocus();
        expect(mockQuickCreateIssue).not.toHaveBeenCalled();
      });

      it("leaves for the agents page with the draft saved, and stays open on a modifier click", async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        renderPanel({ ...panelProps(), onClose });
        await user.type(screen.getByRole("textbox", { name: "Issue prompt" }), " plus more");
        mockSetAgent.mockClear();
        const link = screen.getByRole("link", { name: "Set up an agent" });
        expect(link).toHaveAttribute("href", "/ws-test/agents");

        fireEvent.click(link, { metaKey: true });
        expect(mockSetAgent).toHaveBeenCalledWith({ prompt: "Persisted draft prompt plus more" });
        expect(onClose).not.toHaveBeenCalled();

        await user.click(link);
        expect(mockNavigationPush).toHaveBeenCalledWith("/ws-test/agents");
        expect(onClose).toHaveBeenCalledTimes(1);
      });

      it("hands the draft to manual creation through a plain button", async () => {
        const user = userEvent.setup();
        const onSwitchMode = vi.fn();
        renderPanel({ ...panelProps(), onSwitchMode });
        const notice = screen.getByText("No agent or squad can take this", { selector: "p" }).parentElement!;
        expect(notice).toHaveAttribute("role", "status");
        const exit = Array.from(notice.querySelectorAll("button")).find((b) => b.textContent === "Switch to Manual");
        expect(exit).toBeDefined();
        expect(exit!.className).not.toContain("pen-sheen");
        await user.click(exit!);
        expect(mockSetManual).toHaveBeenCalledWith({ description: "Persisted draft prompt" });
        expect(onSwitchMode).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("creation method and phone footer layout", () => {
    beforeEach(() => {
      renderPanel({ onClose: vi.fn(), onSwitchMode: vi.fn(), isExpanded: false, setIsExpanded: vi.fn() });
    });

    it("identifies the active agent path and inbox outcome above the prompt, leaving the footer for submission", () => {
      const modes = screen.getByRole("group", { name: "Creation method" });
      const switchToManual = screen.getByRole("button", { name: "Switch to Manual" });
      expect(modes).toContainElement(switchToManual);
      expect(switchToManual).toHaveAttribute("aria-pressed", "false");
      expect(screen.getByRole("button", { name: "Agent" })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByText(/inbox when the issue is created/i)).toBeInTheDocument();
      const prompt = screen.getByRole("textbox", { name: "Issue prompt" });
      expect(modes.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      const footer = screen.getByRole("button", { name: /^Send to agent$/i }).parentElement;
      const attach = screen.getByRole("button", { name: "Upload file" });
      expect(footer).not.toContainElement(switchToManual);
      expect(footer?.className).toContain("flex-wrap");
      expect(screen.getByRole("checkbox").parentElement?.parentElement).toBe(footer);
      expect(attach.parentElement?.parentElement).toBe(footer);
      expect(attach).toHaveAttribute("data-size", "sm");
    });

    it("hides the send keycaps below the sm breakpoint", () => {
      const keycaps = document.querySelector('[data-slot="shortcut-keycaps"]');

      // Present for pointer devices, display:none on a touch phone that has
      // no ⌘ key and the least room in the footer row.
      expect(keycaps).not.toBeNull();
      expect(keycaps?.className).toContain("max-sm:hidden");
    });

    it("enables the categorized mention picker on the agent prompt editor", () => {
      const prompt = screen.getByRole("textbox", { name: "Issue prompt" });
      expect(prompt).toHaveAttribute("data-mention-picker", "categorized");
    });
  });
});
