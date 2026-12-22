import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UnifiedActionableItem } from "@multica/core/inbox";
import type { AccountInboxDestination } from "@multica/core/paths";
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
  CollaborationDetail: () => <div data-testid="collab-detail" />,
}));

vi.mock("../../modals/registry", () => ({
  ModalRegistry: () => null,
}));

vi.mock("../../selection-actions/selection-action-host", () => ({
  SelectionActionHost: () => null,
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
  return renderWithI18n(
    <QueryClientProvider client={qc}>
      <UnifiedActionableView
        destination={destination}
        renderHeader={() => <div data-testid="header" />}
        onBrowseAll={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

describe("UnifiedActionableView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockArchiveAsync.mockResolvedValue(undefined);
    mockSnoozeAsync.mockResolvedValue(undefined);
    mockCollabUpdateAsync.mockResolvedValue(undefined);
    mockCollabPrefAsync.mockResolvedValue(undefined);
    mockItems = [
      makeWorkspaceEntry(ITEM_ID_1, WS_ID_1, false),
      makeCollabEntry(NOTIF_ID_2, COLLAB_ISSUE_ID_2),
    ];
  });

  it("auto-marks selected unread items as read and syncs selection URL on click", async () => {
    renderView();

    await waitFor(() => {
      expect(mockMarkRead).toHaveBeenCalledWith({ id: ITEM_ID_1, workspaceId: WS_ID_1 });
    });

    // Click the second (collaboration) item to push its deep link and mark it read.
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`Collab issue ${NOTIF_ID_2}`) }));
    expect(mockPush).toHaveBeenCalledWith(
      expect.stringContaining(`notification=${NOTIF_ID_2}`),
    );
    await waitFor(() => {
      expect(mockCollabUpdate).toHaveBeenCalledWith({
        issueId: COLLAB_ISSUE_ID_2,
        action: "read",
      });
    });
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
});
