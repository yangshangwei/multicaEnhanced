vi.mock("../../collaboration/personal-work-source", () => ({
  PersonalWorkSource: () => null,
}));
vi.mock("../../collaboration/personal-work-revision", () => ({
  PersonalWorkRevision: () => null,
}));

import {
  forwardRef,
  memo,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@multica/core/i18n/react";
import { chatKeys, mergeTaskMessagesBySeq } from "@multica/core/chat/queries";
import { issueKeys, issueListOptions } from "@multica/core/issues/queries";
import { useIssueSelectionStore } from "@multica/core/issues/stores/selection-store";
import { useSubIssuesCollapseStore } from "@multica/core/issues/stores/sub-issues-collapse-store";
import { createIterationParticipationStore } from "@multica/core/issues/stores/iteration-participation-store";
import type { AgentTask, Issue, IssueReaction } from "@multica/core/types";
import type { TaskMessagePayload } from "@multica/core/types/events";
import enCommon from "../../locales/en/common.json";
import enIssues from "../../locales/en/issues.json";
import enTriage from "../../locales/en/triage.json";

const TEST_RESOURCES = {
  en: { common: enCommon, issues: enIssues, triage: enTriage },
};

const renderCounts = vi.hoisted(() => ({
  header: 0,
  descriptionEditor: 0,
  propertiesSidebar: 0,
  subIssuesSection: 0,
  reactionsBar: 0,
  executionBanner: 0,
  executionSidebarPanel: 0,
}));

const emptyDraftAttachments = vi.hoisted(() => [] as unknown[]);

vi.mock("../../layout/breadcrumb-header", async () => {
  const actual = await vi.importActual<
    typeof import("../../layout/breadcrumb-header")
  >("../../layout/breadcrumb-header");
  return {
    ...actual,
    BreadcrumbHeader: (props: ComponentProps<typeof actual.BreadcrumbHeader>) => {
      renderCounts.header += 1;
      return <actual.BreadcrumbHeader {...props} />;
    },
  };
});

vi.mock("./issue-description-editor", async () => {
  const actual = await vi.importActual<
    typeof import("./issue-description-editor")
  >("./issue-description-editor");
  const Tracked = memo(function TrackedIssueDescriptionEditor(
    props: ComponentProps<typeof actual.IssueDescriptionEditor>,
  ) {
    renderCounts.descriptionEditor += 1;
    return <actual.IssueDescriptionEditor {...props} />;
  });
  return {
    ...actual,
    IssueDescriptionEditor: Tracked,
  };
});

vi.mock("./issue-properties-sidebar", async () => {
  const actual = await vi.importActual<
    typeof import("./issue-properties-sidebar")
  >("./issue-properties-sidebar");
  const Tracked = memo(function TrackedIssuePropertiesSidebar(
    props: ComponentProps<typeof actual.IssuePropertiesSidebar>,
  ) {
    renderCounts.propertiesSidebar += 1;
    return <actual.IssuePropertiesSidebar {...props} />;
  });
  return {
    ...actual,
    IssuePropertiesSidebar: Tracked,
  };
});

vi.mock("./issue-sub-issues-section", async () => {
  const actual = await vi.importActual<
    typeof import("./issue-sub-issues-section")
  >("./issue-sub-issues-section");
  const Tracked = memo(function TrackedIssueSubIssuesSection(
    props: ComponentProps<typeof actual.IssueSubIssuesSection>,
  ) {
    renderCounts.subIssuesSection += 1;
    return <actual.IssueSubIssuesSection {...props} />;
  });
  return {
    ...actual,
    IssueSubIssuesSection: Tracked,
  };
});

vi.mock("./issue-reactions-bar", async () => {
  const actual = await vi.importActual<
    typeof import("./issue-reactions-bar")
  >("./issue-reactions-bar");
  const Tracked = memo(function TrackedIssueReactionsBar(
    props: ComponentProps<typeof actual.IssueReactionsBar>,
  ) {
    renderCounts.reactionsBar += 1;
    return <actual.IssueReactionsBar {...props} />;
  });
  return {
    ...actual,
    IssueReactionsBar: Tracked,
  };
});

vi.mock("./execution-trace/issue-execution-banner", async () => {
  const actual = await vi.importActual<
    typeof import("./execution-trace/issue-execution-banner")
  >("./execution-trace/issue-execution-banner");
  return {
    ...actual,
    IssueExecutionBanner: (
      props: ComponentProps<typeof actual.IssueExecutionBanner>,
    ) => {
      renderCounts.executionBanner += 1;
      return <actual.IssueExecutionBanner {...props} />;
    },
  };
});

vi.mock("./execution-trace/execution-trace-panel", async () => {
  const actual = await vi.importActual<
    typeof import("./execution-trace/execution-trace-panel")
  >("./execution-trace/execution-trace-panel");
  return {
    ...actual,
    ExecutionTracePanel: (
      props: ComponentProps<typeof actual.ExecutionTracePanel>,
    ) => {
      renderCounts.executionSidebarPanel += 1;
      return <actual.ExecutionTracePanel {...props} />;
    },
  };
});

vi.mock("../../collaboration/source-bridge", () => ({
  SourceCollaborationDetail: () => null,
  SourceCollaborationAccount: () => null,
}));

vi.mock("@multica/ui/hooks/use-mobile", () => ({
  useIsMobile: () => false,
}));

vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
  useOptionalWorkspaceId: () => "ws-1",
}));

const mockAuthUser = {
  id: "user-1",
  email: "test@test.com",
  name: "Test User",
};

vi.mock("@multica/core/auth", () => ({
  useAuthStore: Object.assign(
    (selector?: (s: { user: typeof mockAuthUser; isAuthenticated: boolean }) => unknown) => {
      const state = { user: mockAuthUser, isAuthenticated: true };
      return selector ? selector(state) : state;
    },
    { getState: () => ({ user: mockAuthUser, isAuthenticated: true }) },
  ),
  registerAuthStore: vi.fn(),
  createAuthStore: vi.fn(),
}));

vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({
    getMemberName: () => "Test User",
    getAgentName: () => "Claude Agent",
    getActorName: (type: string) =>
      type === "agent" ? "Claude Agent" : "Test User",
    getActorInitials: () => "TU",
    getActorAvatarUrl: () => null,
  }),
}));

vi.mock("@multica/core/workspace/queries", () => ({
  memberListOptions: () => ({
    queryKey: ["workspaces", "ws-1", "members"],
    queryFn: () =>
      Promise.resolve([
        {
          user_id: "user-1",
          name: "Test User",
          email: "test@test.com",
          role: "admin",
        },
      ]),
  }),
  agentListOptions: () => ({
    queryKey: ["workspaces", "ws-1", "agents"],
    queryFn: () =>
      Promise.resolve([
        { id: "agent-1", name: "Claude Agent", status: "online" },
      ]),
  }),
  squadListOptions: () => ({
    queryKey: ["workspaces", "ws-1", "squads"],
    queryFn: () => Promise.resolve([]),
  }),
  squadMembersOptions: (_wsId: string, squadId: string) => ({
    queryKey: ["workspaces", "ws-1", "squads", squadId, "members"],
    queryFn: () => Promise.resolve([]),
  }),
  assigneeFrequencyOptions: () => ({
    queryKey: ["workspaces", "ws-1", "assignee-frequency"],
    queryFn: () => Promise.resolve([]),
  }),
  workspaceListOptions: () => ({
    queryKey: ["workspaces"],
    queryFn: () =>
      Promise.resolve([{ id: "ws-1", name: "Test WS", slug: "test" }]),
  }),
}));

vi.mock("@multica/core/paths", async () => {
  const actual = await vi.importActual<typeof import("@multica/core/paths")>(
    "@multica/core/paths",
  );
  return {
    ...actual,
    useCurrentWorkspace: () => ({ id: "ws-1", name: "Test WS", slug: "test" }),
    useWorkspacePaths: () => actual.paths.workspace("test"),
  };
});

const navigationParticipation = vi.hoisted(() => ({
  store: null as ReturnType<typeof createIterationParticipationStore> | null,
}));

vi.mock("../../navigation", () => ({
  AppLink: ({ children, href, ...props }: { children?: ReactNode; href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
  useNavigation: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    pathname: "/issues/issue-1",
    searchParams: new URLSearchParams(),
    hash: "",
    getShareableUrl: (p: string) => `https://app.multica.com${p}`,
  }),
  useBackOrReplace: () => vi.fn(),
  useIterationParticipationStoreApi: () => {
    navigationParticipation.store ??=
      createIterationParticipationStore("/issues/issue-1");
    return navigationParticipation.store;
  },
  NavigationProvider: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("../../editor", async () => ({
  ...(await vi.importActual<typeof import("../../editor/use-lazy-editor")>(
    "../../editor/use-lazy-editor",
  )),
  ...(await vi.importActual<typeof import("../../editor/use-upload-gate")>(
    "../../editor/use-upload-gate",
  )),
  ...(await vi.importActual<typeof import("../../editor/use-composer-submit")>(
    "../../editor/use-composer-submit",
  )),
  useEditorUpload: () => ({
    uploadWithToast: vi.fn(),
    upload: vi.fn(),
    uploading: false,
  }),
  useFileDropZone: () => ({ isDragOver: false, dropZoneProps: {} }),
  FileDropOverlay: () => null,
  useDownloadAttachment: () => vi.fn(),
  useAttachmentPreview: () => ({ open: vi.fn(), tryOpen: () => false, modal: null }),
  ImageSequenceProvider: ({ children }: { children: ReactNode }) => children,
  isPreviewable: () => false,
  ReadonlyContent: ({ content }: { content: string }) => <div>{content}</div>,
  ContentEditor: forwardRef(function MockContentEditor(
    { value, placeholder, "aria-label": ariaLabel }: { value?: string; placeholder?: string; "aria-label"?: string },
    ref,
  ) {
    useImperativeHandle(ref, () => ({
      isReady: () => true,
      isContentDirty: () => false,
      getDocumentBaseMarkdown: () => (value ?? "").trim(),
      flushPendingUpdate: () => null,
      adoptContent: () => {},
      focus: () => {},
      blur: () => {},
      hasActiveUploads: () => false,
      insertUploadPlaceholder: () => true,
      settleUploadPlaceholder: () => false,
      uploadFile: () => {},
    }));
    return (
      <textarea
        readOnly
        value={value ?? ""}
        placeholder={placeholder}
        aria-label={ariaLabel}
        data-testid="rich-text-editor"
      />
    );
  }),
  TitleEditor: forwardRef(function MockTitleEditor(
    { defaultValue, onReady }: { defaultValue?: string; onReady?: () => void },
    ref,
  ) {
    const [val] = useState(defaultValue ?? "");
    const valueRef = useRef(val);
    useEffect(() => {
      onReady?.();
    }, [onReady]);
    useImperativeHandle(ref, () => ({
      getText: () => valueRef.current,
      focus: () => {},
      focusAtCoords: () => {},
    }));
    return <input readOnly value={val} data-testid="title-editor" />;
  }),
}));

vi.mock("../../common/actor-avatar", () => ({
  ActorAvatar: ({ actorType, actorId }: { actorType: string; actorId: string }) => (
    <span>
      {actorType}:{actorId}
    </span>
  ),
}));

vi.mock("../../projects/components/project-picker", () => ({
  ProjectPicker: () => <span>Project</span>,
}));

const mockApiObj = vi.hoisted(() => ({
  getBaseUrl: () => "https://test.invalid",
  getSessionScope: () => "issue-detail-render-isolation",
  getIssue: vi.fn(),
  getIterationCapabilities: vi.fn().mockResolvedValue(null),
  listTimeline: vi.fn().mockResolvedValue([]),
  listComments: vi.fn().mockResolvedValue([]),
  listIssueSubscribers: vi.fn().mockResolvedValue([]),
  getActiveTasksForIssue: vi.fn().mockResolvedValue({ tasks: [] }),
  listTasksByIssue: vi.fn().mockResolvedValue([]),
  listTaskMessages: vi.fn().mockResolvedValue([]),
  listTaskCheckpoints: vi.fn().mockResolvedValue([]),
  listRuntimes: vi.fn().mockResolvedValue([]),
  listChildIssues: vi.fn().mockResolvedValue({ issues: [] }),
  getChildIssueProgress: vi.fn().mockResolvedValue({ progress: [] }),
  getAgentTaskSnapshot: vi.fn().mockResolvedValue([]),
  getIssueExecutionSummaries: vi.fn().mockResolvedValue([]),
  getWorkspaceWorkingAgents: vi.fn().mockResolvedValue([]),
  listProperties: vi.fn().mockResolvedValue({ properties: [], total: 0 }),
  listIssues: vi.fn().mockResolvedValue({ issues: [], total: 0 }),
  listIssueStatuses: vi.fn().mockResolvedValue([]),
  listLabels: vi.fn().mockResolvedValue([]),
  listIssueLabels: vi.fn().mockResolvedValue([]),
  listIssueReactions: vi.fn().mockResolvedValue([]),
  listAttachments: vi.fn().mockResolvedValue([]),
  listMembers: vi.fn().mockResolvedValue([
    { user_id: "user-1", name: "Test User", email: "test@test.com", role: "admin" },
  ]),
  listAgents: vi.fn().mockResolvedValue([
    { id: "agent-1", name: "Claude Agent", status: "online" },
  ]),
  listProjects: vi.fn().mockResolvedValue({ projects: [] }),
  listPins: vi.fn().mockResolvedValue([]),
  listIssueReminders: vi.fn().mockResolvedValue([]),
  listQuickActions: vi.fn().mockResolvedValue([]),
  listIssuePullRequests: vi.fn().mockResolvedValue([]),
}));

vi.mock("@multica/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/api")>()),
  api: mockApiObj,
  getApi: () => mockApiObj,
  setApiInstance: vi.fn(),
}));

vi.mock("@multica/core/issues/stores", async () => ({
  ...(await vi.importActual<
    typeof import("@multica/core/issues/stores/resolved-expand-store")
  >("@multica/core/issues/stores/resolved-expand-store")),
  ...(await vi.importActual<
    typeof import("@multica/core/issues/stores/sub-issue-display-store")
  >("@multica/core/issues/stores/sub-issue-display-store")),
  ...(await vi.importActual<
    typeof import("@multica/core/issues/stores/sub-issues-collapse-store")
  >("@multica/core/issues/stores/sub-issues-collapse-store")),
  useRecentIssuesStore: Object.assign(
    (selector?: (s: { byWorkspace: Record<string, never>; recordVisit: () => void; pruneWorkspaces: () => void }) => unknown) => {
      const state = { byWorkspace: {}, recordVisit: vi.fn(), pruneWorkspaces: vi.fn() };
      return selector ? selector(state) : state;
    },
    { getState: () => ({ byWorkspace: {}, recordVisit: vi.fn(), pruneWorkspaces: vi.fn() }) },
  ),
  selectRecentIssues: () => () => [],
  useCommentDraftStore: Object.assign(
    (selector?: (s: Record<string, unknown>) => unknown) => {
      const state = {
        drafts: {},
        getDraft: () => undefined,
        getAttachments: () => emptyDraftAttachments,
        getUploads: () => emptyDraftAttachments,
        setDraft: () => {},
        setAttachments: () => {},
        addUpload: () => {},
        settleUpload: () => {},
        failUpload: () => {},
        removeUpload: () => {},
        clearDraft: () => {},
      };
      return selector ? selector(state) : state;
    },
    {
      getState: () => ({
        drafts: {},
        getDraft: () => undefined,
        getAttachments: () => emptyDraftAttachments,
        getUploads: () => emptyDraftAttachments,
      }),
    },
  ),
  useCommentComposerStore: Object.assign(
    (selector?: (s: { sticky: boolean; toggleSticky: () => void }) => unknown) => {
      const state = { sticky: true, toggleSticky: () => {} };
      return selector ? selector(state) : state;
    },
    { getState: () => ({ sticky: true, toggleSticky: () => {} }) },
  ),
}));

vi.mock("react-virtuoso", () => ({
  Virtuoso: forwardRef(function MockVirtuoso(
    { data, itemContent }: { data: unknown[]; itemContent: (i: number, item: unknown) => ReactNode },
    ref,
  ) {
    useImperativeHandle(ref, () => ({ scrollIntoView: vi.fn(), scrollToIndex: vi.fn() }));
    return (
      <div data-testid="virtuoso-mock">
        {data.map((item, i) => (
          <div key={i}>{itemContent(i, item)}</div>
        ))}
      </div>
    );
  }),
}));

vi.mock("@multica/core/modals", () => ({
  useModalStore: Object.assign(
    (selector?: (s: { open: () => void }) => unknown) => {
      const state = { open: vi.fn() };
      return selector ? selector(state) : state;
    },
    { getState: () => ({ open: vi.fn() }) },
  ),
}));

vi.mock("@multica/core/realtime", () => ({
  useWSEvent: vi.fn(),
  useWSReconnect: vi.fn(),
  useWS: () => ({ subscribe: vi.fn(() => () => {}), onReconnect: vi.fn(() => () => {}) }),
  WSProvider: ({ children }: { children: ReactNode }) => children,
  useRealtimeSync: () => {},
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("react-resizable-panels", () => ({
  Group: ({ children, elementRef }: { children: ReactNode; elementRef?: React.Ref<HTMLDivElement> }) => (
    <div data-testid="panel-group" ref={elementRef}>
      {children}
    </div>
  ),
  Panel: ({ children, id }: { children: ReactNode; id?: string }) => (
    <div data-testid="panel" id={id}>
      {children}
    </div>
  ),
  Separator: ({ children, elementRef }: { children?: ReactNode; elementRef?: React.Ref<HTMLDivElement> }) => (
    <div data-testid="panel-handle" ref={elementRef}>
      {children}
    </div>
  ),
  useDefaultLayout: () => ({ defaultLayout: undefined, onLayoutChanged: vi.fn() }),
  usePanelRef: () => ({
    current: {
      isCollapsed: () => false,
      expand: vi.fn(),
      collapse: vi.fn(),
      resize: vi.fn(),
      getSize: () => ({ inPixels: 320, asPercentage: 25 }),
    },
  }),
}));

import { IssueDetail } from "./issue-detail";

const baseIssue: Issue = {
  id: "issue-1",
  workspace_id: "ws-1",
  number: 1,
  identifier: "TES-1",
  title: "Render isolation test issue",
  description: "Keep heavy zones isolated",
  status: "in_progress",
  priority: "high",
  assignee_type: "agent",
  assignee_id: "agent-1",
  creator_type: "member",
  creator_id: "user-1",
  parent_issue_id: null,
  project_id: null,
  position: 0,
  stage: null,
  start_date: null,
  due_date: null,
  metadata: {},
  properties: {},
  created_at: "2026-06-01T00:00:00Z",
  updated_at: "2026-06-01T00:00:00Z",
  revision: 1,
};

const RUNNING_TASK_ID = "11111111-1111-4111-8111-111111111111";

const runningTask: AgentTask = {
  id: RUNNING_TASK_ID,
  agent_id: "agent-1",
  runtime_id: "runtime-1",
  issue_id: "issue-1",
  status: "running",
  priority: 0,
  dispatched_at: "2026-06-08T08:00:00Z",
  started_at: "2026-06-08T08:00:05Z",
  completed_at: null,
  result: null,
  error: null,
  created_at: "2026-06-08T08:00:00Z",
  trigger_summary: "Assigned to agent",
};

const childIssue: Issue = {
  ...baseIssue,
  id: "child-1",
  number: 2,
  identifier: "TES-2",
  title: "Child task",
  parent_issue_id: "issue-1",
};

function resetCounts() {
  renderCounts.header = 0;
  renderCounts.descriptionEditor = 0;
  renderCounts.propertiesSidebar = 0;
  renderCounts.subIssuesSection = 0;
  renderCounts.reactionsBar = 0;
  renderCounts.executionBanner = 0;
  renderCounts.executionSidebarPanel = 0;
}

function snapshotCounts() {
  return { ...renderCounts };
}

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: Infinity,
      },
    },
  });
}

function renderWithClient(queryClient: QueryClient) {
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider resources={TEST_RESOURCES} locale="en">
        <IssueDetail issueId="issue-1" />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

async function flushMicrotasks() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function settleInitialQueries(queryClient: QueryClient) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await flushMicrotasks();
    if (queryClient.isFetching() === 0) break;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  await flushMicrotasks();
  expect(queryClient.isFetching()).toBe(0);
}

describe("IssueDetail subscription boundary render isolation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCounts();
    useIssueSelectionStore.getState().clear();
    useSubIssuesCollapseStore.setState({ collapsedIssueIds: new Set() });
    mockApiObj.getIssue.mockResolvedValue(baseIssue);
    mockApiObj.listTimeline.mockResolvedValue([]);
    mockApiObj.listIssueSubscribers.mockResolvedValue([]);
    mockApiObj.listIssueReactions.mockResolvedValue([]);
    mockApiObj.listTasksByIssue.mockResolvedValue([runningTask]);
    mockApiObj.listTaskMessages.mockResolvedValue([]);
    mockApiObj.listChildIssues.mockResolvedValue({ issues: [childIssue] });
    mockApiObj.getChildIssueProgress.mockResolvedValue({ progress: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("causes 0 re-renders on header, description editor, properties sidebar, and sub-issues across 1s live execution timer ticks", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-06-08T08:00:10Z"));

    const queryClient = createQueryClient();
    renderWithClient(queryClient);

    // Live execution banner + sidebar trace tab are mounted.
    await screen.findByRole("tab", { name: "Live trace" });
    await settleInitialQueries(queryClient);
    expect(renderCounts.executionBanner).toBeGreaterThan(0);
    expect(renderCounts.executionSidebarPanel).toBeGreaterThan(0);

    // Switch sidebar to Properties tab so IssuePropertiesSidebar is ALSO mounted
    // while the top banner keeps ticking at 1s.
    fireEvent.click(screen.getByRole("tab", { name: "Properties" }));
    await settleInitialQueries(queryClient);
    expect(renderCounts.propertiesSidebar).toBeGreaterThan(0);

    const beforeTicks = snapshotCounts();

    // Advance 5 full 1-second timer ticks.
    for (let sec = 0; sec < 5; sec += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
    }

    // The live execution banner MUST have re-rendered for the 5 ticks.
    expect(renderCounts.executionBanner - beforeTicks.executionBanner).toBeGreaterThanOrEqual(5);

    // Header, description editor, properties sidebar, sub-issues, and reactions
    // MUST incur 0 additional renders.
    expect(renderCounts.header - beforeTicks.header).toBe(0);
    expect(renderCounts.descriptionEditor - beforeTicks.descriptionEditor).toBe(0);
    expect(renderCounts.propertiesSidebar - beforeTicks.propertiesSidebar).toBe(0);
    expect(renderCounts.subIssuesSection - beforeTicks.subIssuesSection).toBe(0);
    expect(renderCounts.reactionsBar - beforeTicks.reactionsBar).toBe(0);
  });

  it("causes 0 re-renders on header, description editor, properties sidebar, and sub-issues when streaming task:message chunks arrive", async () => {
    const queryClient = createQueryClient();
    renderWithClient(queryClient);

    await screen.findByRole("tab", { name: "Live trace" });
    await settleInitialQueries(queryClient);
    const beforeStream = snapshotCounts();

    const messageKey = chatKeys.taskMessages(RUNNING_TASK_ID, "ws-1");
    for (let seq = 1; seq <= 3; seq += 1) {
      await act(async () => {
        queryClient.setQueryData<TaskMessagePayload[]>(
          messageKey,
          (old = []) =>
            mergeTaskMessagesBySeq(old, [
              {
                task_id: RUNNING_TASK_ID,
                issue_id: "issue-1",
                seq,
                type: "tool_use",
                tool: "Read",
                content: `Reading file ${seq}`,
              } as unknown as TaskMessagePayload,
            ]),
        );
        // Yield one macrotask so each streaming chunk commits independently.
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }

    // Both execution banner and sidebar trace panel received all 3 streaming updates.
    expect(renderCounts.executionBanner - beforeStream.executionBanner).toBeGreaterThanOrEqual(3);
    expect(
      renderCounts.executionSidebarPanel - beforeStream.executionSidebarPanel,
    ).toBeGreaterThanOrEqual(3);

    // Non-execution zones incurred 0 renders.
    expect(renderCounts.header - beforeStream.header).toBe(0);
    expect(renderCounts.descriptionEditor - beforeStream.descriptionEditor).toBe(0);
    expect(renderCounts.propertiesSidebar - beforeStream.propertiesSidebar).toBe(0);
    expect(renderCounts.subIssuesSection - beforeStream.subIssuesSection).toBe(0);
    expect(renderCounts.reactionsBar - beforeStream.reactionsBar).toBe(0);
  });

  it("isolates sub-issue selection/collapse, issue reactions, and unrelated workspace issue list updates from header, description editor, and properties sidebar", async () => {
    mockApiObj.listTasksByIssue.mockResolvedValue([]);
    const queryClient = createQueryClient();
    renderWithClient(queryClient);

    await screen.findByText("Child task");
    await settleInitialQueries(queryClient);
    expect(renderCounts.propertiesSidebar).toBeGreaterThan(0);

    const beforeInteractions = snapshotCounts();

    // 1. Toggle sub-issue selection checkbox + collapse sub-issues section.
    const checkbox = screen.getByLabelText("Select TES-2");
    fireEvent.click(checkbox);
    const collapseBtn = screen.getByRole("button", { name: /Sub-issues/i });
    fireEvent.click(collapseBtn);

    // 2. Push an issue reaction update into the reactions query cache.
    await act(async () => {
      queryClient.setQueryData<IssueReaction[]>(
        issueKeys.reactions("issue-1", "ws-1"),
        [
          {
            id: "rx-1",
            issue_id: "issue-1",
            actor_type: "member",
            actor_id: "user-1",
            emoji: "👍",
            created_at: "2026-06-08T08:00:00Z",
          },
        ],
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // 3. Mutate the workspace-wide issueListOptions cache with an unrelated issue.
    await act(async () => {
      queryClient.setQueryData(issueListOptions("ws-1").queryKey, {
        byStatus: {
          todo: {
            issues: [{ ...baseIssue, id: "unrelated-99", identifier: "TES-99" }],
            total: 1,
          },
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // Sub-issue collapse and reaction update took effect in their own isolated boundaries...
    expect(collapseBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("👍")).toBeInTheDocument();

    // ...while header, description editor, and properties sidebar incurred 0 renders!
    expect(renderCounts.header - beforeInteractions.header).toBe(0);
    expect(renderCounts.descriptionEditor - beforeInteractions.descriptionEditor).toBe(0);
    expect(renderCounts.propertiesSidebar - beforeInteractions.propertiesSidebar).toBe(0);
    expect(renderCounts.subIssuesSection - beforeInteractions.subIssuesSection).toBe(0);
    expect(renderCounts.reactionsBar - beforeInteractions.reactionsBar).toBe(0);
  });
});
