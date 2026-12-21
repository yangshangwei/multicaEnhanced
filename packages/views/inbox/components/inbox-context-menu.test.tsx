import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { WorkspaceSlugProvider } from "@multica/core/paths";
import type { InboxItem } from "@multica/core/types";
import type { InboxAttention } from "@multica/core/inbox";
import { NavigationProvider } from "../../navigation";
import { I18nProvider } from "@multica/core/i18n/react";
import enInbox from "../../locales/en/inbox.json";

vi.mock("@multica/core/issue-statuses/hooks", () => ({
  // The catalog is server state; these suites render leaves without a
  // QueryClientProvider, so it is stubbed like the other data hooks. Built-in
  // keys are their own category, which is what this fixture asserts on.
  useIssueStatuses: () => ({
    statuses: [],
    activeStatuses: [],
    categoryOf: (key: string) => key,
    labelOf: (key: string) => key,
    entryOf: () => undefined,
    inCategory: () => [],
    isLoaded: true,
  }),
}));

vi.mock("../../issues/components", () => ({ StatusIcon: () => null }));
vi.mock("../../issues/components/issue-agent-activity-indicator", () => ({
  IssueAgentActivityIndicator: () => null,
}));
vi.mock("../../common/actor-avatar", () => ({ ActorAvatar: () => null }));
vi.mock("./inbox-detail-label", () => ({ InboxDetailLabel: () => null }));

// Import after mocks.
import { InboxContextMenuProvider } from "./inbox-context-menu";
import type { InboxRowActions } from "./inbox-item-actions";
import { InboxListItem } from "./inbox-list-item";

const TEST_RESOURCES = { en: { inbox: enInbox } };

function item(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    id: "inbox-1",
    workspace_id: "workspace-1",
    recipient_type: "member",
    recipient_id: "member-1",
    actor_type: "agent",
    actor_id: "agent-1",
    type: "new_comment",
    severity: "info",
    issue_id: "issue-1",
    title: "Issue title",
    body: null,
    issue_status: null,
    read: true,
    archived: false,
    created_at: "2026-06-15T08:00:00Z",
    details: null,
    ...overrides,
  };
}

const navigationAdapter = {
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  pathname: "/",
  searchParams: new URLSearchParams(),
  hash: "",
  getShareableUrl: (p: string) => p,
  openInNewTab: vi.fn(),
};

function wrap(ui: ReactNode) {
  return (
    <I18nProvider locale="en" resources={TEST_RESOURCES}>
      <WorkspaceSlugProvider slug="acme">
        <NavigationProvider value={navigationAdapter}>{ui}</NavigationProvider>
      </WorkspaceSlugProvider>
    </I18nProvider>
  );
}

function renderRow({
  entry = item(),
  view = "inbox" as const,
  actions = {},
}: {
  entry?: InboxItem;
  view?: "inbox" | "snoozed" | "archived";
  actions?: Partial<InboxRowActions>;
} = {}) {
  const rowActions: InboxRowActions = {
    onMarkRead: vi.fn(),
    onMarkUnread: vi.fn(),
    onAction: vi.fn(),
    onSnooze: vi.fn(),
    onUnsnooze: vi.fn(),
    ...actions,
  };
  render(
    wrap(
      <InboxContextMenuProvider view={view} actions={rowActions}>
        <InboxListItem
          item={entry}
          view={view}
          isSelected={false}
          onClick={vi.fn()}
          onAction={vi.fn()}
        />
      </InboxContextMenuProvider>,
    ),
  );
  const row = screen.getByRole("listitem");
  return { rowActions, row };
}

describe("inbox row context menu", () => {
  it("shows the latest grouped row's attention reason while the menu is open", async () => {
    const actions: InboxRowActions = {
      onMarkRead: vi.fn(),
      onMarkUnread: vi.fn(),
      onAction: vi.fn(),
    };
    const groupKey = "workspace-1:issue:issue-1";
    const contents = (entry: InboxItem, reason: InboxAttention["reason"]) => wrap(
      <InboxContextMenuProvider
        view="inbox"
        actions={actions}
        items={[entry]}
        attentionByKey={new Map<string, InboxAttention>([[groupKey, { priority: "action_required", kind: "blocking", reason }]])}
      >
        <InboxListItem item={entry} view="inbox" isSelected={false} onClick={vi.fn()} onAction={() => actions.onAction(entry.id)} />
      </InboxContextMenuProvider>,
    );
    const first = item({ id: "inbox-old", created_at: "2026-06-15T08:00:00Z" });
    const view = render(contents(first, "blocked"));

    fireEvent.contextMenu(screen.getByRole("listitem"));
    expect(await screen.findByRole("menuitem", { name: "Waiting for you to unblock this task" })).toBeInTheDocument();

    const latest = item({ id: "inbox-new", created_at: "2026-06-15T09:00:00Z" });
    view.rerender(contents(latest, "failed"));

    expect(await screen.findByRole("menuitem", { name: "Agent run failed; review or retry" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Waiting for you to unblock this task" })).toBeNull();
  });

  it("shares pin and unpin between hover, context and touch without selecting", async () => {
    const onTogglePin = vi.fn();
    const onSelect = vi.fn();
    const entry = item();
    const actions = { onMarkRead: vi.fn(), onMarkUnread: vi.fn(), onAction: vi.fn(), onTogglePin };
    const contents = (current: InboxItem) => wrap(
      <InboxContextMenuProvider view="inbox" actions={actions} items={[current]}>
        <InboxListItem item={current} view="inbox" isSelected={false} onClick={onSelect} onAction={actions.onAction} />
      </InboxContextMenuProvider>,
    );
    const view = render(contents(entry));
    const pin = screen.getByRole("button", { name: "Pin" });
    expect(pin).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(pin);
    fireEvent(pin, new MouseEvent("auxclick", { button: 1, bubbles: true }));
    expect(onTogglePin).toHaveBeenCalledExactlyOnceWith(entry);
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.contextMenu(screen.getByRole("listitem"));
    expect(await screen.findByRole("menuitem", { name: "Pin" })).toBeInTheDocument();
    const pinned = { ...entry, pinned_at: "2026-12-08T00:00:00Z", pin_revision: 1 };
    view.rerender(contents(pinned));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Unpin" }));
    expect(onTogglePin).toHaveBeenLastCalledWith(pinned);
    expect(screen.getByRole("button", { name: "Unpin" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Notification actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Unpin" }));
    expect(onTogglePin).toHaveBeenCalledTimes(3);
    expect(onSelect).not.toHaveBeenCalled();
    expect(actions.onMarkRead).not.toHaveBeenCalled();
  });

  it("disables the same pending pin in hover and context menu", async () => {
    const onTogglePin = vi.fn();
    const { row } = renderRow({ actions: { onTogglePin, isPinPending: () => true } });
    expect(screen.getByRole("button", { name: "Pin" })).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByRole("button", { name: "Pin" }));
    fireEvent.contextMenu(row);
    expect(await screen.findByRole("menuitem", { name: "Pin" })).toHaveAttribute("aria-disabled", "true");
    expect(onTogglePin).not.toHaveBeenCalled();
  });

  it("keeps the pin button focusable during a pending request without repeating it", () => {
    const onTogglePin = vi.fn();
    const entry = item();
    const contents = (pending: boolean) => wrap(
      <InboxContextMenuProvider view="inbox"
        actions={{ onMarkRead: vi.fn(), onMarkUnread: vi.fn(), onAction: vi.fn(), onTogglePin, isPinPending: () => pending }}
        items={[entry]}>
        <InboxListItem item={entry} view="inbox" isSelected={false} onClick={vi.fn()} onAction={vi.fn()} />
      </InboxContextMenuProvider>,
    );
    const view = render(contents(false));
    const pin = screen.getByRole("button", { name: "Pin" });
    pin.focus();
    view.rerender(contents(true));
    expect(pin).toHaveFocus();
    expect(pin).not.toBeDisabled();
    expect(pin).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(pin);
    expect(onTogglePin).not.toHaveBeenCalled();
    view.rerender(contents(false));
    expect(pin).toHaveFocus();
    expect(pin).toHaveAttribute("aria-disabled", "false");
  });

  it("offers snooze for the notification group without selecting its row", async () => {
    const onSnooze = vi.fn();
    const { row } = renderRow({ entry: item({ id: "snooze-1" }), actions: { onSnooze } });

    fireEvent.contextMenu(row);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Snooze..." }));

    expect(onSnooze).toHaveBeenCalledWith("snooze-1");
  });

  it("offers change time and remind now in the snoozed view", async () => {
    const onUnsnooze = vi.fn();
    const { row } = renderRow({ entry: item({ id: "snooze-2" }), view: "snoozed", actions: { onUnsnooze } });

    fireEvent.contextMenu(row);
    expect(await screen.findByRole("menuitem", { name: "Change time..." })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Remind now" }));

    expect(onUnsnooze).toHaveBeenCalledWith("snooze-2");
  });

  it("offers mark-as-unread on a read row and reports the item id", async () => {
    const onMarkUnread = vi.fn();
    const { row } = renderRow({
      entry: item({ id: "inbox-7", read: true }),
      actions: { onMarkUnread },
    });

    fireEvent.contextMenu(row);
    fireEvent.click(await screen.findByText("Mark as unread"));

    expect(onMarkUnread).toHaveBeenCalledWith("inbox-7");
  });

  it("offers mark-as-read on an unread row instead", async () => {
    // One toggle, not two entries: the row is either read or unread, and
    // offering the no-op direction is noise the user has to read past.
    const { row } = renderRow({ entry: item({ read: false }) });

    fireEvent.contextMenu(row);

    expect(await screen.findByText("Mark as read")).toBeInTheDocument();
    expect(screen.queryByText("Mark as unread")).toBeNull();
  });

  it("archives from the menu in the main view", async () => {
    const onAction = vi.fn();
    const { row } = renderRow({ entry: item({ id: "inbox-3" }), actions: { onAction } });

    fireEvent.contextMenu(row);
    fireEvent.click(await screen.findByText("Archive"));

    expect(onAction).toHaveBeenCalledWith("inbox-3");
  });

  it("drops the read toggle in the archived view and offers unarchive", async () => {
    // Archived rows deliberately render as read and the unread count excludes
    // them, so a read toggle there would report success and change nothing.
    const { row } = renderRow({
      entry: item({ read: true, archived: true }),
      view: "archived",
    });

    fireEvent.contextMenu(row);

    expect(await screen.findByText("Unarchive")).toBeInTheDocument();
    expect(screen.queryByText("Mark as unread")).toBeNull();
    expect(screen.queryByText("Mark as read")).toBeNull();
  });

  it("suppresses the browser's native menu so ours is the only one", async () => {
    const { row } = renderRow();

    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    await act(async () => { row.dispatchEvent(event); });

    expect(event.defaultPrevented).toBe(true);
  });

  it("offers Open in new tab as a foreground open when the row references an issue", async () => {
    const { row } = renderRow({ entry: item({ issue_id: "issue-9" }) });

    fireEvent.contextMenu(row);
    fireEvent.click(await screen.findByText("Open in new tab"));

    expect(navigationAdapter.openInNewTab).toHaveBeenCalledWith(
      "/acme/issues/issue-9",
      undefined,
      { activate: true },
    );
  });

  it("omits Open in new tab for a row without an issue", async () => {
    const { row } = renderRow({ entry: item({ issue_id: null }) });

    fireEvent.contextMenu(row);
    await screen.findByText("Archive");

    expect(screen.queryByText("Open in new tab")).toBeNull();
  });
});

// A touch pointer has neither hover nor right-click, so the row's compact menu
// is the only way in. It must therefore offer what right-click offers.
describe("inbox row compact menu", () => {
  const openMenu = () =>
    fireEvent.click(screen.getByRole("button", { name: "Notification actions" }));

  it("offers the same snooze operation as the right-click menu", async () => {
    const onSnooze = vi.fn();
    renderRow({ entry: item({ id: "touch-snooze" }), actions: { onSnooze } });

    openMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Snooze..." }));

    expect(onSnooze).toHaveBeenCalledWith("touch-snooze");
  });

  it("opens snooze from the row clock without selecting the notification", () => {
    const onSnooze = vi.fn();
    renderRow({ entry: item({ id: "clock-snooze" }), actions: { onSnooze } });

    const clock = screen.getByRole("button", { name: "Snooze" });
    fireEvent.click(clock);

    expect(onSnooze).toHaveBeenCalledWith("clock-snooze", clock);
    expect(clock.closest('[role="listitem"]')?.querySelector("[aria-current]" )).toBeNull();
  });

  it("archives from the menu in the main view", async () => {
    const onAction = vi.fn();
    renderRow({ entry: item({ id: "inbox-3" }), actions: { onAction } });

    openMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));

    expect(onAction).toHaveBeenCalledWith("inbox-3");
  });

  it("toggles read state from the menu", async () => {
    const onMarkUnread = vi.fn();
    renderRow({ entry: item({ id: "inbox-7", read: true }), actions: { onMarkUnread } });

    openMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Mark as unread" }));

    expect(onMarkUnread).toHaveBeenCalledWith("inbox-7");
  });

  it("offers unarchive and drops the read toggle in the archived view", async () => {
    renderRow({ entry: item({ read: true, archived: true }), view: "archived" });

    openMenu();

    expect(await screen.findByRole("menuitem", { name: "Unarchive" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Mark as unread" })).toBeNull();
  });

  it("opens the referenced issue in a new tab", async () => {
    renderRow({ entry: item({ issue_id: "issue-9" }) });

    openMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open in new tab" }));

    expect(navigationAdapter.openInNewTab).toHaveBeenCalledWith(
      "/acme/issues/issue-9",
      undefined,
      { activate: true },
    );
  });

  it("does not select the row when the menu opens", () => {
    const onClick = vi.fn();
    render(
      wrap(
        <InboxContextMenuProvider
          view="inbox"
          actions={{ onMarkRead: vi.fn(), onMarkUnread: vi.fn(), onAction: vi.fn() }}
        >
          <InboxListItem
            item={item()}
            view="inbox"
            isSelected={false}
            onClick={onClick}
            onAction={vi.fn()}
          />
        </InboxContextMenuProvider>,
      ),
    );

    openMenu();

    expect(onClick).not.toHaveBeenCalled();
  });
});
