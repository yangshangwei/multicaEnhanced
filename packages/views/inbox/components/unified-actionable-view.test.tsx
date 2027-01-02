import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createChatStore, registerChatStore, useChatStore } from "@multica/core/chat";
import { useWorkspaceInboxRealtime, type UnifiedActionableItem } from "@multica/core/inbox";
import { useWorkspaceScope, type AccountInboxDestination } from "@multica/core/paths";
import { workspaceKeys } from "@multica/core/workspace/queries";
import { renderWithI18n } from "../../test/i18n";
import { UnifiedActionableView } from "./unified-actionable-view";

const mockPush = vi.fn();
const mockReplace = vi.fn();
const mockMarkRead = vi.fn();
const mockArchiveAsync = vi.fn();
const mockSnoozeAsync = vi.fn();
const mockCollabUpdate = vi.fn();
const mockCollabUpdateAsync = vi.fn();
const mockCollabPrefAsync = vi.fn();

let mockItems: UnifiedActionableItem[] = [];

vi.mock("react-resizable-panels", () => ({
  useDefaultLayout: () => ({ defaultLayout: undefined, onLayoutChanged: vi.fn() }),
  Group: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Panel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Separator: () => <div />,
}));

vi.mock("@multica/ui/hooks/use-mobile", () => ({
  useIsCompact: () => false,
}));

vi.mock("../../navigation", () => ({
  useNavigation: () => ({
    pathname: "/account",
    push: mockPush,
    replace: mockReplace,
    back: vi.fn(),
    openInNewTab: vi.fn(),
  }),
}));

vi.mock("@multica/core/realtime", () => ({
  useCollaborationRealtime: vi.fn(),
}));

vi.mock("@multica/core/collaboration", () => ({
  useCollaborationScope: () => ({ apiScope: "https://api.test", userId: "user-1" }),
  collaborationIssueOptions: (_client: unknown, _scope: unknown, id: string) => ({ queryKey: ["collab-issue", id], queryFn: vi.fn() }),
  personalWorkIssueOptions: (_client: unknown, _scope: unknown, id: string) => ({ queryKey: ["personal-work", id], queryFn: vi.fn() }),
  useUpdateCollaborationIssueNotifications: () => ({
    mutate: mockCollabUpdate,
    mutateAsync: mockCollabUpdateAsync,
    isPending: false,
  }),
  useCollaborationNotificationPreference: () => ({
    mutateAsync: mockCollabPrefAsync,
    isPending: false,
    pendingIssueId: null,
  }),
}));

vi.mock("@multica/core/inbox", () => ({
  accountActionableInboxOptions: () => ({
    queryKey: ["inbox-actionable", "https://api.test", "user-1"],
    queryFn: async () => ({ items: mockItems }),
  }),
  useWorkspaceInboxRealtime: vi.fn(),
  useMarkInboxRead: () => ({ mutate: mockMarkRead, isPending: false }),
  useArchiveInbox: () => ({ mutateAsync: mockArchiveAsync, isPending: false }),
  useSnoozeInboxItem: () => ({ mutateAsync: mockSnoozeAsync, isPending: false }),
}));

vi.mock("../../issues/components", () => ({
  IssueDetail: ({ issueId }: { issueId: string }) => <div data-testid="issue-detail">{issueId}</div>,
}));

vi.mock("../../collaboration/collaboration-detail", () => ({
  CollaborationDetail: () => <div data-testid="collab-detail">{useWorkspaceScope()?.id}</div>,
}));

vi.mock("../../modals/registry", () => ({
  ModalRegistry: () => null,
}));

vi.mock("../../selection-actions/selection-action-host", () => ({
  SelectionActionHost: () => <div data-testid="selection-host">{useWorkspaceScope()?.id}</div>,
}));

vi.mock("../../chat/components/chat-window", () => ({
  ChatWindow: () => <div data-testid="chat-window">{useWorkspaceScope()?.id}</div>,
}));

vi.mock("./inbox-snooze-picker", () => ({
  InboxSnoozePicker: ({
    target,
    onSave,
    onClose,
  }: {
    target: { key: string } | null;
    onSave: (until: string, note?: string) => Promise<void>;
    onClose: () => void;
  }) =>
    target ? (
      <div data-testid="snooze-picker" data-target-key={target.key}>
        <button
          type="button"
          onClick={() => {
            void onSave("2027-01-02T09:00:00.000Z", "later").then(onClose);
          }}
        >
          Confirm mock snooze
        </button>
      </div>
    ) : null,
}));

const BASE_DEST: AccountInboxDestination = {
  view: "inbox",
  source: "actionable",
  workspaceId: null,
  inboxFilter: "all",
  itemId: null,
  notificationId: null,
  windowPosition: null,
  issueId: null,
  commentId: null,
};

const WS_ID_1 = "11111111-1111-4111-8111-111111111111";
const WS_ID_99 = "99999999-9999-4999-8999-999999999999";
const ITEM_ID_1 = "22222222-2222-4222-8222-222222222222";
const ITEM_ID_DELETED = "33333333-3333-4333-8333-333333333333";
const ISSUE_ID_1 = "44444444-4444-4444-8444-444444444444";
const NOTIF_ID_2 = "55555555-5555-4555-8555-555555555555";
const COLLAB_ISSUE_ID_2 = "66666666-6666-4666-8666-666666666666";

function makeWorkspaceEntry(id: string, wsId: string, read = false): UnifiedActionableItem {
  return {
    source: "workspace",
    workspace_id: wsId,
    workspace_slug: `slug-${wsId}`,
    workspace_name: `Workspace ${wsId.slice(0, 4)}`,
    attention_kind: "blocking",
    attention_reason: "approval",
    attention_at: "2026-12-21T10:00:00Z",
    pinned_at: null,
    item: {
      id,
      workspace_id: wsId,
      recipient_type: "member",
      recipient_id: "user-1",
      actor_type: "agent",
      actor_id: "agent-1",
      type: "agent_approval_required",
      severity: "action_required",
      issue_id: ISSUE_ID_1,
      title: `Approval item ${id}`,
      body: null,
      issue_status: "in_progress",
      read,
      archived: false,
      snooze_revision: 2,
      created_at: "2026-12-21T10:00:00Z",
      details: null,
    },
  };
}

function makeCollabEntry(id: string, issueId: string): UnifiedActionableItem {
  return {
    source: "collaboration",
    attention_kind: "decision",
    attention_reason: "information_requested",
    attention_at: "2026-12-21T09:00:00Z",
    pinned_at: null,
    notification_count: 1,
    unread_count: 1,
    notification: {
      id,
      issue_id: issueId,
      issue_title: `Collab issue ${id}`,
      source_kind: "comment",
      source_id: "comment-1",
      read_at: null,
      can_open: true,
      snooze_revision: 4,
    } as never,
  };
}

function renderView(destination: AccountInboxDestination = BASE_DEST) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = renderWithI18n(
    <QueryClientProvider client={qc}>
      <UnifiedActionableView
        destination={destination}
        renderHeader={() => <div data-testid="header" />}
        onBrowseAll={vi.fn()}
      />
    </QueryClientProvider>,
  );
  return { ...result, queryClient: qc };
}

registerChatStore(createChatStore({ storage: localStorage }));

describe("UnifiedActionableView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useChatStore.getState().setOpen(false);
    mockArchiveAsync.mockResolvedValue(undefined);
    mockSnoozeAsync.mockResolvedValue(undefined);
    mockCollabUpdateAsync.mockResolvedValue(undefined);
    mockCollabPrefAsync.mockResolvedValue(undefined);
    mockItems = [
      makeWorkspaceEntry(ITEM_ID_1, WS_ID_1, false),
      makeCollabEntry(NOTIF_ID_2, COLLAB_ISSUE_ID_2),
    ];
  });

  it("opens the chat drawer in the selected workspace without leaving the actionable issue", async () => {
    renderView();
    expect(await screen.findByTestId("selection-host")).toHaveTextContent(WS_ID_1);
    act(() => useChatStore.getState().setOpen(true));
    expect(await screen.findByTestId("chat-window")).toHaveTextContent(WS_ID_1);
    expect(screen.getByTestId("issue-detail")).toHaveTextContent(ISSUE_ID_1);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("shares the collaboration issue's source workspace across its detail, selection actions and chat", async () => {
    const { queryClient } = renderView({ ...BASE_DEST, notificationId: NOTIF_ID_2 });
    queryClient.setQueryData(workspaceKeys.list(), [
      { id: WS_ID_1, slug: "first" }, { id: WS_ID_99, slug: "source" },
    ]);
    queryClient.setQueryData(["collab-issue", COLLAB_ISSUE_ID_2], { source_workspace: { id: WS_ID_99 } });
    expect(await screen.findByTestId("collab-detail")).toHaveTextContent(WS_ID_99);
    expect(screen.getByTestId("selection-host")).toHaveTextContent(WS_ID_99);
    act(() => useChatStore.getState().setOpen(true));
    expect(await screen.findByTestId("chat-window")).toHaveTextContent(WS_ID_99);
    expect(useWorkspaceInboxRealtime).toHaveBeenLastCalledWith(WS_ID_99);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("auto-marks selected unread workspace items as read without auto-reading collaboration items", async () => {
    renderView();

    await waitFor(() => {
      expect(mockMarkRead).toHaveBeenCalledWith({ id: ITEM_ID_1, workspaceId: WS_ID_1 });
    });

    // Click the second (collaboration) item to push its deep link; collaboration
    // notifications keep their unread state until explicitly marked read.
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`Collab issue ${NOTIF_ID_2}`) }));
    expect(mockPush).toHaveBeenCalledWith(
      expect.stringContaining(`notification=${NOTIF_ID_2}`),
    );
    expect(mockCollabUpdate).not.toHaveBeenCalled();
  });

  it("supports inline Archive and Snooze without nested buttons", async () => {
    const { container } = renderView();
    await screen.findByText(`Approval item ${ITEM_ID_1}`);

    // No invalid nested <button> inside <button>.
    expect(container.querySelector("button button")).toBeNull();

    const archiveButtons = screen.getAllByRole("button", { name: "Archive" });
    fireEvent.click(archiveButtons[0]!);
    await waitFor(() => {
      expect(mockArchiveAsync).toHaveBeenCalledWith({ id: ITEM_ID_1, workspaceId: WS_ID_1 });
    });

    fireEvent.click(archiveButtons[1]!);
    await waitFor(() => {
      expect(mockCollabUpdateAsync).toHaveBeenCalledWith({
        issueId: COLLAB_ISSUE_ID_2,
        action: "archive",
      });
    });

    const snoozeButtons = screen.getAllByRole("button", { name: "Snooze" });
    fireEvent.click(snoozeButtons[0]!);
    expect(screen.getByTestId("snooze-picker")).toHaveAttribute("data-target-key", `ws:${WS_ID_1}:${ITEM_ID_1}`);
    fireEvent.click(screen.getByRole("button", { name: "Confirm mock snooze" }));
    await waitFor(() => {
      expect(mockSnoozeAsync).toHaveBeenCalledWith({
        id: ITEM_ID_1,
        workspaceId: WS_ID_1,
        snoozedUntil: "2027-01-02T09:00:00.000Z",
        expectedRevision: 2,
        note: "later",
      });
    });
  });

  it("replaces stale URL selection when referenced item is no longer present", async () => {
    renderView({
      ...BASE_DEST,
      workspaceId: WS_ID_99,
      itemId: ITEM_ID_DELETED,
    });

    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith(expect.stringContaining(`item=${ITEM_ID_1}`));
    });
  });

  it("filters items by category and workspace and clears empty filter results", async () => {
    const ITEM_ID_WS2 = "77777777-7777-4777-8777-777777777777";
    const ws2Review = makeWorkspaceEntry(ITEM_ID_WS2, WS_ID_99, true);
    if (ws2Review.source === "workspace") {
      ws2Review.attention_reason = "code_review";
      ws2Review.attention_kind = "decision";
    }
    mockItems = [
      makeWorkspaceEntry(ITEM_ID_1, WS_ID_1, false),
      ws2Review,
      makeCollabEntry(NOTIF_ID_2, COLLAB_ISSUE_ID_2),
    ];

    renderView();
    await screen.findByText(`Approval item ${ITEM_ID_1}`);

    // Filter by category: Code review.
    const filterBar = screen.getByRole("region", { name: "Filter actionable items" });
    fireEvent.click(within(filterBar).getByRole("button", { name: /Code review/ }));
    expect(screen.getByText(`Approval item ${ITEM_ID_WS2}`)).toBeInTheDocument();
    expect(screen.queryByText(`Approval item ${ITEM_ID_1}`)).not.toBeInTheDocument();
    expect(screen.queryByText(`Collab issue ${NOTIF_ID_2}`)).not.toBeInTheDocument();

    // Combine with workspace 1 -> 0 matches -> clear filters restores all.
    fireEvent.change(screen.getByLabelText("Filter by workspace"), {
      target: { value: WS_ID_1 },
    });
    expect(screen.getByText("No matching actionable items")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText(`Approval item ${ITEM_ID_1}`)).toBeInTheDocument();
    expect(screen.getByText(`Approval item ${ITEM_ID_WS2}`)).toBeInTheDocument();
    expect(screen.getByText(`Collab issue ${NOTIF_ID_2}`)).toBeInTheDocument();
  });

  it("supports j/k navigation, e archive, and h snooze while ignoring editable inputs", async () => {
    renderView();
    await screen.findByText(`Approval item ${ITEM_ID_1}`);

    // Move down to the collaboration item via 'j'.
    fireEvent.keyDown(document, { key: "j" });
    expect(mockPush).toHaveBeenCalledWith(expect.stringContaining(`notification=${NOTIF_ID_2}`));

    // Move back up via 'k'.
    fireEvent.keyDown(document, { key: "k" });
    expect(mockPush).toHaveBeenCalledWith(expect.stringContaining(`item=${ITEM_ID_1}`));

    // Archive active item via 'e'.
    fireEvent.keyDown(document, { key: "e" });
    await waitFor(() => {
      expect(mockArchiveAsync).toHaveBeenCalledWith({ id: ITEM_ID_1, workspaceId: WS_ID_1 });
    });

    // Open snooze picker via 'h'.
    fireEvent.keyDown(document, { key: "h" });
    expect(screen.getByTestId("snooze-picker")).toHaveAttribute(
      "data-target-key",
      `ws:${WS_ID_1}:${ITEM_ID_1}`,
    );

    // Editable input target must not trigger shortcuts.
    const input = document.createElement("input");
    document.body.appendChild(input);
    mockPush.mockClear();
    mockArchiveAsync.mockClear();
    fireEvent.keyDown(input, { key: "j" });
    fireEvent.keyDown(input, { key: "e" });
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockArchiveAsync).not.toHaveBeenCalled();
    input.remove();
  });

  it("falls back workspace filter to 'all' when selected workspace has no remaining actionable items", async () => {
    const WS_ID_3 = "88888888-8888-4888-8888-888888888888";
    const ITEM_ID_WS2 = "77777777-7777-4777-8777-777777777777";
    const ITEM_ID_WS3 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    mockItems = [
      makeWorkspaceEntry(ITEM_ID_1, WS_ID_1, false),
      makeWorkspaceEntry(ITEM_ID_WS2, WS_ID_99, false),
      makeWorkspaceEntry(ITEM_ID_WS3, WS_ID_3, false),
      makeCollabEntry(NOTIF_ID_2, COLLAB_ISSUE_ID_2),
    ];

    const { queryClient } = renderView();
    await screen.findByText(`Approval item ${ITEM_ID_1}`);

    const wsSelect = screen.getByLabelText("Filter by workspace") as HTMLSelectElement;
    fireEvent.change(wsSelect, { target: { value: WS_ID_1 } });
    expect(wsSelect.value).toBe(WS_ID_1);
    expect(screen.getByText(`Approval item ${ITEM_ID_1}`)).toBeInTheDocument();
    expect(screen.queryByText(`Approval item ${ITEM_ID_WS2}`)).not.toBeInTheDocument();

    // Case 1: Selected workspace empties while >1 other workspaces remain.
    mockItems = [
      makeWorkspaceEntry(ITEM_ID_WS2, WS_ID_99, false),
      makeWorkspaceEntry(ITEM_ID_WS3, WS_ID_3, false),
      makeCollabEntry(NOTIF_ID_2, COLLAB_ISSUE_ID_2),
    ];
    await queryClient.invalidateQueries({ queryKey: ["inbox-actionable"] });

    await screen.findByText(`Approval item ${ITEM_ID_WS2}`);
    expect(screen.getByText(`Approval item ${ITEM_ID_WS3}`)).toBeInTheDocument();
    expect(screen.getByText(`Collab issue ${NOTIF_ID_2}`)).toBeInTheDocument();
    expect((screen.getByLabelText("Filter by workspace") as HTMLSelectElement).value).toBe("all");
    expect(screen.queryByText("No matching actionable items")).not.toBeInTheDocument();

    // Case 2: Select WS_ID_99, then WS_ID_99 empties leaving <=1 workspace + collaboration.
    fireEvent.change(screen.getByLabelText("Filter by workspace"), { target: { value: WS_ID_99 } });
    expect(screen.queryByText(`Approval item ${ITEM_ID_WS3}`)).not.toBeInTheDocument();

    mockItems = [
      makeWorkspaceEntry(ITEM_ID_WS3, WS_ID_3, false),
      makeCollabEntry(NOTIF_ID_2, COLLAB_ISSUE_ID_2),
    ];
    await queryClient.invalidateQueries({ queryKey: ["inbox-actionable"] });

    await screen.findByText(`Approval item ${ITEM_ID_WS3}`);
    expect(screen.getByText(`Collab issue ${NOTIF_ID_2}`)).toBeInTheDocument();
    expect(screen.queryByLabelText("Filter by workspace")).not.toBeInTheDocument();
    expect(screen.queryByText("No matching actionable items")).not.toBeInTheDocument();
  });

  it("keeps the workspace selector visible when another workspace clears while a workspace filter is still active", async () => {
    const ITEM_ID_WS2 = "77777777-7777-4777-8777-777777777777";
    mockItems = [
      makeWorkspaceEntry(ITEM_ID_1, WS_ID_1, false),
      makeWorkspaceEntry(ITEM_ID_WS2, WS_ID_99, false),
      makeCollabEntry(NOTIF_ID_2, COLLAB_ISSUE_ID_2),
    ];

    const { queryClient } = renderView();
    await screen.findByText(`Approval item ${ITEM_ID_1}`);

    fireEvent.change(screen.getByLabelText("Filter by workspace"), { target: { value: WS_ID_1 } });
    expect(screen.queryByText(`Collab issue ${NOTIF_ID_2}`)).not.toBeInTheDocument();

    // WS_ID_99 clears, leaving only WS_ID_1 + collaboration.
    mockItems = [
      makeWorkspaceEntry(ITEM_ID_1, WS_ID_1, false),
      makeCollabEntry(NOTIF_ID_2, COLLAB_ISSUE_ID_2),
    ];
    await queryClient.invalidateQueries({ queryKey: ["inbox-actionable"] });

    await waitFor(() => {
      expect(screen.queryByText(`Approval item ${ITEM_ID_WS2}`)).not.toBeInTheDocument();
    });
    const wsSelect = screen.getByLabelText("Filter by workspace") as HTMLSelectElement;
    expect(wsSelect.value).toBe(WS_ID_1);

    // User can still switch back to "all" to see the collaboration item.
    fireEvent.change(wsSelect, { target: { value: "all" } });
    expect(screen.getByText(`Collab issue ${NOTIF_ID_2}`)).toBeInTheDocument();
  });
});
