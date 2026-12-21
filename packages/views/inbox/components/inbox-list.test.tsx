import { forwardRef, useImperativeHandle, useLayoutEffect, useState } from "react";
import { act, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildIssueStatusCatalog } from "@multica/core/issue-statuses";
import type { InboxItem } from "@multica/core/types";
import { NavigationProvider, type NavigationAdapter } from "../../navigation";
import { renderWithI18n } from "../../test/i18n";
import { InboxList } from "./inbox-list";
import { InboxContextMenuProvider } from "./inbox-context-menu";

// Model Virtuoso's mount boundary, deferred data and destination mount. Browser
// acceptance owns actual geometry; these tests exercise real row controls and
// focus ownership while the virtualizer removes and replaces their DOM nodes.
const virtual = vi.hoisted(() => ({
  scrollIntoView: vi.fn(),
  windowSize: Infinity,
  deferMount: false,
  mountPending: null as (() => void) | null,
  deferData: false,
  applyPendingData: null as (() => void) | null,
  scrollWindow: null as ((start: number) => void) | null,
}));

vi.mock("react-virtuoso", () => ({
  Virtuoso: forwardRef(function MockVirtuoso(
    { data, itemContent, components, computeItemKey }: {
      data: unknown[];
      itemContent: (index: number, item: unknown) => React.ReactNode;
      computeItemKey: (index: number, item: unknown) => React.Key;
      components?: { Footer?: React.ComponentType };
    },
    ref: React.Ref<unknown>,
  ) {
    const [start, setStart] = useState(0);
    const [committedData, setCommittedData] = useState(data);
    useLayoutEffect(() => {
      virtual.scrollWindow = setStart;
      if (virtual.deferData && data !== committedData) {
        // The parent commits new indices before Virtuoso removes the old row
        // in its own later commit; no parent rerender is triggered by this flush.
        virtual.applyPendingData = () => setCommittedData(data);
      }
    }, [data, committedData]);
    useImperativeHandle(ref, () => ({
      scrollIntoView: (options: { index: number }) => {
        virtual.scrollIntoView(options);
        const mount = () => setStart(Math.floor(options.index / virtual.windowSize) * virtual.windowSize || 0);
        if (virtual.deferMount) virtual.mountPending = mount;
        else mount();
      },
    }));
    const Footer = components?.Footer;
    const renderedData = virtual.deferData ? committedData : data;
    return <div>{renderedData.slice(start, start + virtual.windowSize).map((item, index) => (
      <div key={computeItemKey(start + index, item)}>{itemContent(start + index, item)}</div>
    ))}{Footer && <Footer />}</div>;
  }),
}));

vi.mock("@multica/core/issue-statuses/hooks", () => ({
  useIssueStatuses: () => buildIssueStatusCatalog(undefined),
}));
vi.mock("../../issues/components", () => ({ StatusIcon: () => null }));
vi.mock("../../issues/components/issue-agent-activity-indicator", () => ({ IssueAgentActivityIndicator: () => null }));
vi.mock("../../common/actor-avatar", () => ({ ActorAvatar: () => <span /> }));
vi.mock("./inbox-detail-label", () => ({ InboxDetailLabel: () => <span>New comment</span> }));
vi.mock("./inbox-row-menu", () => ({
  InboxRowMenu: () => <button type="button" onClick={(event) => event.stopPropagation()}>Notification actions</button>,
}));

function item(id: string, overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    id, workspace_id: "workspace-1", recipient_type: "member", recipient_id: "member-1",
    actor_type: "agent", actor_id: "agent-1", type: "new_comment", severity: "info",
    issue_id: `issue-${id}`, title: `Issue ${id}`, body: null, issue_status: null,
    read: true, archived: false, created_at: "2026-06-15T08:00:00Z", details: null,
    ...overrides,
  };
}
const items = [item("a"), item("b"), item("c"), item("d")];
const adapter: NavigationAdapter = {
  push: vi.fn(), replace: vi.fn(), back: vi.fn(), pathname: "/", hash: "",
  searchParams: new URLSearchParams(), getShareableUrl: (path) => path,
};

function renderList(selectedKey: string, onSelect = vi.fn(), data = items, attentionByKey?: Map<string, import("@multica/core/inbox").InboxAttention>) {
  const onAction = vi.fn();
  function Harness() {
    const [selected, setSelected] = useState(selectedKey);
    return <NavigationProvider value={adapter}>
      <button type="button" onClick={() => setSelected("")}>Dismiss detail</button>
      <InboxList items={data} view="inbox" selectedKey={selected} archivedCount={0} attentionByKey={attentionByKey}
        onSelect={(next) => { onSelect(next); setSelected(next.issue_id ?? next.id); }}
        onAction={onAction} onOpenArchived={vi.fn()} />
    </NavigationProvider>;
  }
  const utils = renderWithI18n(<Harness />);
  const scroller = screen.getByRole("list", { name: "Inbox" });
  return { ...utils, scroller, onSelect, onAction };
}
const primary = (id: string) => screen.getByRole("button", { name: `Issue ${id}` });
function press(target: HTMLElement, key: string, init: KeyboardEventInit = {}) {
  return !fireEvent.keyDown(target, { key, ...init });
}

beforeEach(() => {
  virtual.scrollIntoView.mockClear();
  virtual.windowSize = Infinity;
  virtual.deferMount = false;
  virtual.mountPending = null;
  virtual.deferData = false;
  virtual.applyPendingData = null;
  virtual.scrollWindow = null;
});

describe("InboxList attention hierarchy", () => {
  it("renders action_required, waiting, and other groups in three tiers and supports collapsing", () => {
    const blocked = item("blocked", { issue_status: "blocked", read: false });
    const codeReview = item("code-review", { type: "review_requested", issue_status: "in_progress", read: false });
    const waiting = item("review", { issue_status: "in_review", read: false });
    renderList("", vi.fn(), [items[0]!, items[1]!, waiting, blocked, codeReview], new Map([
      ["workspace-1:issue:issue-blocked", { priority: "action_required", kind: "blocking", reason: "blocked" }],
      ["workspace-1:issue:issue-code-review", { priority: "action_required", kind: "decision", reason: "code_review" }],
      ["workspace-1:issue:issue-review", { priority: "waiting", kind: "follow_up", reason: "review" }],
    ]));
    const scroll = screen.getByRole("list", { name: "Inbox" });
    const actionRequiredGroup = scroll.querySelector('[data-inbox-group="action_required"]');
    const waitingGroup = scroll.querySelector('[data-inbox-group="waiting"]');
    const blockedRow = screen.getByRole("button", { name: "Issue blocked" }).closest('[role="listitem"]');
    const codeReviewRow = screen.getByRole("button", { name: "Issue code-review" }).closest('[role="listitem"]');
    const waitingRow = screen.getByRole("button", { name: "Issue review" }).closest('[role="listitem"]');
    const other = screen.getByRole("button", { name: "Other notifications 2" });
    expect(actionRequiredGroup).not.toBeNull();
    expect(actionRequiredGroup).toHaveAttribute("aria-label", "Action required 2");
    expect(waitingGroup).not.toBeNull();
    expect(blockedRow).not.toBeNull();
    expect(codeReviewRow).not.toBeNull();
    expect(waitingRow).not.toBeNull();
    if (!actionRequiredGroup || !waitingGroup || !blockedRow || !codeReviewRow || !waitingRow) {
      throw new Error("Expected tiered attention rows and group headings to render");
    }
    expect(actionRequiredGroup.compareDocumentPosition(blockedRow) & 4).toBe(4);
    expect(blockedRow.compareDocumentPosition(waitingGroup) & 4).toBe(4);
    expect(codeReviewRow.compareDocumentPosition(waitingGroup) & 4).toBe(4);
    expect(waitingGroup.compareDocumentPosition(waitingRow) & 4).toBe(4);
    expect(waitingRow.compareDocumentPosition(other) & 4).toBe(4);
    expect(other).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(actionRequiredGroup);
    expect(screen.queryByRole("button", { name: "Issue blocked" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Issue code-review" })).toBeNull();
    fireEvent.click(actionRequiredGroup);
    expect(primary("blocked")).toBeVisible();
    fireEvent.click(waitingGroup);
    expect(screen.queryByRole("button", { name: "Issue review" })).toBeNull();
    fireEvent.click(waitingGroup);
    expect(screen.getByRole("button", { name: "Issue review" })).toBeTruthy();
    fireEvent.click(other);
    expect(other).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "Issue a" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Issue b" })).toBeNull();
    fireEvent.click(other);
    expect(screen.getByRole("button", { name: "Issue a" })).toBeTruthy();
  });

  it("keeps the only ordinary section collapsible and skips its hidden messages", () => {
    const { scroller, onSelect } = renderList("issue-a");
    const heading = screen.getByRole("button", { name: "Other notifications 4" });
    fireEvent.click(heading);
    expect(heading).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
    press(scroller, "ArrowDown");
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(heading);
    expect(primary("a")).toHaveAttribute("aria-current", "true");
  });

  it("shows pinned actionable rows separately and restores their attention group when unpinned", () => {
    const pinnedBlocked = item("pinned-blocked", {
      issue_status: "blocked",
      pinned_at: "2026-12-10T11:00:00Z",
    });
    const blocked = item("blocked", { issue_status: "blocked" });
    const attentionByKey = new Map([
      ["workspace-1:issue:issue-pinned-blocked", { priority: "action_required" as const, kind: "blocking" as const, reason: "blocked" as const }],
      ["workspace-1:issue:issue-blocked", { priority: "action_required" as const, kind: "blocking" as const, reason: "blocked" as const }],
    ]);
    const renderContents = (data: InboxItem[]) => (
      <NavigationProvider value={adapter}>
        <InboxList
          items={data}
          view="inbox"
          selectedKey=""
          archivedCount={0}
          attentionByKey={attentionByKey}
          onSelect={vi.fn()}
          onAction={vi.fn()}
          onOpenArchived={vi.fn()}
        />
      </NavigationProvider>
    );
    const view = renderWithI18n(renderContents([pinnedBlocked, blocked]));
    const scroll = screen.getByRole("list", { name: "Inbox" });
    const pinnedHeading = screen.getByRole("button", { name: "Pinned 1" });
    const actionRequiredHeading = scroll.querySelector('[data-inbox-group="action_required"]');
    const pinnedRow = screen.getByRole("button", { name: "Issue pinned-blocked" }).closest('[role="listitem"]');
    const blockedRow = screen.getByRole("button", { name: "Issue blocked" }).closest('[role="listitem"]');

    expect(actionRequiredHeading).toHaveAttribute("aria-label", "Action required 1");
    expect(pinnedHeading.compareDocumentPosition(pinnedRow!) & 4).toBe(4);
    expect(pinnedRow!.compareDocumentPosition(actionRequiredHeading!) & 4).toBe(4);
    expect(actionRequiredHeading!.compareDocumentPosition(blockedRow!) & 4).toBe(4);

    view.rerender(renderContents([{ ...pinnedBlocked, pinned_at: null }, blocked]));

    expect(screen.queryByRole("button", { name: "Pinned 1" })).toBeNull();
    const restoredActionHeading = scroll.querySelector('[data-inbox-group="action_required"]');
    const restoredPinnedRow = screen.getByRole("button", { name: "Issue pinned-blocked" }).closest('[role="listitem"]');
    expect(restoredActionHeading).toHaveAttribute("aria-label", "Action required 2");
    expect(restoredActionHeading!.compareDocumentPosition(restoredPinnedRow!) & 4).toBe(4);
  });

  it("keeps pinned actionable rows in pin-time order", () => {
    const older = item("older", {
      issue_status: "blocked",
      created_at: "2026-12-10T08:00:00Z",
      pinned_at: "2026-12-10T11:00:00Z",
    });
    const middle = item("middle", {
      issue_status: "blocked",
      created_at: "2026-12-10T09:00:00Z",
      pinned_at: "2026-12-10T10:00:00Z",
    });
    const newest = item("newest", {
      issue_status: "blocked",
      created_at: "2026-12-10T10:00:00Z",
      pinned_at: "2026-12-10T09:00:00Z",
    });
    renderList("", vi.fn(), [older, middle, newest], new Map([
      ["workspace-1:issue:issue-older", { priority: "action_required", kind: "blocking", reason: "blocked" }],
      ["workspace-1:issue:issue-middle", { priority: "action_required", kind: "blocking", reason: "blocked" }],
      ["workspace-1:issue:issue-newest", { priority: "action_required", kind: "blocking", reason: "blocked" }],
    ]));

    const scroll = screen.getByRole("list", { name: "Inbox" });
    const rows = ["older", "middle", "newest"].map((id) =>
      screen.getByRole("button", { name: `Issue ${id}` }).closest('[role="listitem"]'),
    );
    expect(rows.every(Boolean)).toBe(true);
    expect(rows.map((row) => Array.from(scroll.querySelectorAll('[role="listitem"]')).indexOf(row as HTMLElement)))
      .toEqual([0, 1, 2]);
  });
});

describe("InboxList keyboard navigation", () => {
  it("uses one visible arrow sequence across headers and collapsed pins", () => {
    const pinned = item("c", { pinned_at: "2026-12-08T00:00:00Z" });
    const { onSelect } = renderList("issue-c", vi.fn(), [items[0]!, items[1]!, pinned]);
    primary("c").focus();
    press(primary("c"), "ArrowDown");
    expect(primary("a")).toHaveFocus();
    expect(virtual.scrollIntoView).toHaveBeenLastCalledWith({ index: 3 });
    const heading = screen.getByRole("button", { name: "Pinned 1" });
    heading.focus();
    fireEvent.click(heading);
    expect(heading).toHaveAttribute("aria-expanded", "false");
    expect(heading).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Issue c" })).not.toBeInTheDocument();
    onSelect.mockClear();
    expect(onSelect).not.toHaveBeenCalled();
    primary("b").focus();
    press(primary("b"), "ArrowUp");
    expect(primary("a")).toHaveFocus();
  });

  it("keeps the count and heading when every pin is collapsed", () => {
    const { onSelect } = renderList("issue-a", vi.fn(), [item("a", { pinned_at: "2026-12-08T00:00:00Z" })]);
    fireEvent.click(screen.getByRole("button", { name: "Pinned 1" }));
    expect(screen.getByRole("button", { name: "Pinned 1" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("No notifications")).not.toBeInTheDocument();
    expect(screen.queryByText("Other notifications")).not.toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("keeps a focused logical row when its representative and pin position change", () => {
    const onSelect = vi.fn();
    const contents = (data: InboxItem[]) => <NavigationProvider value={adapter}>
      <InboxList items={data} view="inbox" selectedKey="issue-a" archivedCount={0}
        onSelect={onSelect} onAction={vi.fn()} onOpenArchived={vi.fn()} />
    </NavigationProvider>;
    const view = renderWithI18n(contents(items));
    primary("c").focus();
    view.rerender(contents([items[0]!, items[1]!, { ...items[2]!, id: "new-c", pinned_at: "2026-12-08T00:00:00Z" }]));
    expect(primary("c")).toHaveFocus();
    expect(primary("a")).toHaveAttribute("aria-current", "true");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("restores the pin control after it moves across a virtual mount boundary", () => {
    virtual.windowSize = 3;
    const onSelect = vi.fn();
    const actions = { onTogglePin: vi.fn(), onMarkRead: vi.fn(), onMarkUnread: vi.fn(), onAction: vi.fn() };
    const contents = (data: InboxItem[]) => <NavigationProvider value={adapter}>
      <InboxContextMenuProvider view="inbox" actions={actions} items={data}>
        <InboxList items={data} view="inbox" selectedKey="issue-a" archivedCount={0}
          onSelect={onSelect} onAction={actions.onAction} onOpenArchived={vi.fn()} />
      </InboxContextMenuProvider>
    </NavigationProvider>;
    const view = renderWithI18n(contents(items));
    primary("b").focus();
    press(primary("b"), "ArrowDown");
    const pin = within(primary("d").closest('[role="listitem"]') as HTMLElement).getByRole("button", { name: "Pin" });
    pin.focus();
    onSelect.mockClear();
    view.rerender(contents([items[0]!, items[1]!, items[2]!, { ...items[3]!, pinned_at: "2026-12-08T00:00:00Z" }]));
    expect(screen.getByRole("button", { name: "Unpin" })).toHaveFocus();
    expect(virtual.scrollIntoView).toHaveBeenLastCalledWith({ index: 1 });
    expect(onSelect).not.toHaveBeenCalled();
    expect(actions.onMarkRead).not.toHaveBeenCalled();
  });

  it.each([false, true])("restores the pin control when reordered data commits after its parent (wasPinned=%s)", (wasPinned) => {
    virtual.windowSize = 2;
    virtual.deferData = true;
    const onSelect = vi.fn();
    const actions = { onTogglePin: vi.fn(), onMarkRead: vi.fn(), onMarkUnread: vi.fn(), onAction: vi.fn() };
    const contents = (data: InboxItem[]) => <NavigationProvider value={adapter}>
      <InboxContextMenuProvider view="inbox" actions={actions} items={data}>
        <InboxList items={data} view="inbox" selectedKey="issue-a" archivedCount={0}
          onSelect={onSelect} onAction={actions.onAction} onOpenArchived={vi.fn()} />
      </InboxContextMenuProvider>
    </NavigationProvider>;
    const withPin = [...items.slice(0, 3), { ...items[3]!, pinned_at: "2026-12-08T00:00:00Z" }];
    const view = renderWithI18n(contents(wasPinned ? withPin : items));
    if (!wasPinned) act(() => virtual.scrollWindow?.(3));
    const pin = within(primary("d").closest('[role="listitem"]') as HTMLElement)
      .getByRole("button", { name: wasPinned ? "Unpin" : "Pin" });
    pin.focus();
    virtual.scrollIntoView.mockClear();

    view.rerender(contents(wasPinned ? items : withPin));

    expect(pin).toHaveFocus();
    expect(virtual.scrollIntoView).not.toHaveBeenCalled();
    expect(virtual.applyPendingData).not.toBeNull();
    act(() => virtual.applyPendingData?.());

    expect(pin).not.toBeInTheDocument();
    expect(within(primary("d").closest('[role="listitem"]') as HTMLElement)
      .getByRole("button", { name: wasPinned ? "Pin" : "Unpin" })).toHaveFocus();
    expect(virtual.scrollIntoView).toHaveBeenLastCalledWith({ index: wasPinned ? 4 : 1 });
    expect(primary("d")).not.toHaveAttribute("aria-current");
    expect(onSelect).not.toHaveBeenCalled();
    expect(actions.onMarkRead).not.toHaveBeenCalled();
  });

  it("parks focus without scrolling back when the user scrolls its unchanged row out of view", () => {
    virtual.windowSize = 2;
    const { scroller, onSelect } = renderList("issue-a");
    primary("a").focus();

    act(() => virtual.scrollWindow?.(2));

    expect(screen.queryByRole("button", { name: "Issue a" })).not.toBeInTheDocument();
    expect(primary("c")).toBeInTheDocument();
    expect(scroller).toHaveFocus();
    expect(virtual.scrollIntoView).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    // A later manual return does not resurrect a completed focus handoff.
    act(() => virtual.scrollWindow?.(0));
    expect(primary("a")).toBeInTheDocument();
    expect(scroller).toHaveFocus();
    expect(virtual.scrollIntoView).not.toHaveBeenCalled();
  });

  it("cancels deferred reorder focus when another control takes focus before the destination mounts", () => {
    virtual.windowSize = 2;
    virtual.deferData = true;
    virtual.deferMount = true;
    const onSelect = vi.fn();
    const actions = { onTogglePin: vi.fn(), onMarkRead: vi.fn(), onMarkUnread: vi.fn(), onAction: vi.fn() };
    const contents = (data: InboxItem[]) => <NavigationProvider value={adapter}>
      <button type="button">Outside the list</button>
      <InboxContextMenuProvider view="inbox" actions={actions} items={data}>
        <InboxList items={data} view="inbox" selectedKey="issue-a" archivedCount={0}
          onSelect={onSelect} onAction={actions.onAction} onOpenArchived={vi.fn()} />
      </InboxContextMenuProvider>
    </NavigationProvider>;
    const view = renderWithI18n(contents(items));
    act(() => virtual.scrollWindow?.(3));
    within(primary("d").closest('[role="listitem"]') as HTMLElement).getByRole("button", { name: "Pin" }).focus();

    view.rerender(contents([...items.slice(0, 3), { ...items[3]!, pinned_at: "2026-12-08T00:00:00Z" }]));
    act(() => virtual.applyPendingData?.());

    expect(screen.getByRole("list", { name: "Inbox" })).toHaveFocus();
    expect(virtual.scrollIntoView).toHaveBeenLastCalledWith({ index: 1 });
    expect(virtual.mountPending).not.toBeNull();
    const outside = screen.getByRole("button", { name: "Outside the list" });
    outside.focus();
    act(() => virtual.mountPending?.());

    expect(primary("d")).toBeInTheDocument();
    expect(outside).toHaveFocus();
    expect(onSelect).not.toHaveBeenCalled();
    expect(actions.onMarkRead).not.toHaveBeenCalled();
  });

  it.each([false, true])("retains pin focus until expansion unless another control takes it (interrupted=%s)", (interrupted) => {
    const onSelect = vi.fn();
    const actions = { onTogglePin: vi.fn(), onMarkRead: vi.fn(), onMarkUnread: vi.fn(), onAction: vi.fn() };
    const pinned = { ...items[0]!, pinned_at: "2026-12-08T00:00:00Z" };
    const ordinary = items[1]!;
    const contents = (data: InboxItem[], collapsed: boolean) => <NavigationProvider value={adapter}>
      <button type="button">Outside the list</button>
      <InboxContextMenuProvider view="inbox" actions={actions} items={data}>
        <InboxList items={data} view="inbox" selectedKey="issue-a" archivedCount={0}
          pinsCollapsed={collapsed} onPinsCollapsedChange={vi.fn()}
          onSelect={onSelect} onAction={actions.onAction} onOpenArchived={vi.fn()} />
      </InboxContextMenuProvider>
    </NavigationProvider>;
    const view = renderWithI18n(contents([pinned, ordinary], true));
    screen.getByRole("button", { name: "Pin" }).focus();
    const confirmed = { ...ordinary, pinned_at: "2026-12-08T01:00:00Z" };
    view.rerender(contents([pinned, confirmed], true));
    expect(screen.getByRole("list", { name: "Inbox" })).toHaveFocus();
    if (interrupted) screen.getByRole("button", { name: "Outside the list" }).focus();
    view.rerender(contents([pinned, confirmed], false));
    if (interrupted) {
      expect(screen.getByRole("button", { name: "Outside the list" })).toHaveFocus();
    } else {
      expect(within(primary("b").closest('[role="listitem"]') as HTMLElement)
        .getByRole("button", { name: "Unpin" })).toHaveFocus();
    }
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("offers an empty snoozed view before the archive entry", () => {
    const onOpenSnoozed = vi.fn();
    renderWithI18n(<NavigationProvider value={adapter}>
      <InboxList items={[]} view="inbox" selectedKey="" archivedCount={2} snoozedCount={0}
        onSelect={vi.fn()} onAction={vi.fn()} onOpenArchived={vi.fn()} onOpenSnoozed={onOpenSnoozed} />
    </NavigationProvider>);

    const snoozed = screen.getByRole("button", { name: "Snoozed 0" });
    const archived = screen.getByRole("button", { name: "Archived 2" });
    expect(snoozed.compareDocumentPosition(archived) & 4).toBe(4);
    fireEvent.click(snoozed);
    expect(onOpenSnoozed).toHaveBeenCalledOnce();
  });

  it("retains the snoozed entry and its focus across selection updates", () => {
    const callbacks = { onSelect: vi.fn(), onAction: vi.fn(), onOpenArchived: vi.fn(), onOpenSnoozed: vi.fn() };
    const contents = (selectedKey: string) => <NavigationProvider value={adapter}>
      <InboxList items={items} view="inbox" selectedKey={selectedKey} archivedCount={0} snoozedCount={1} {...callbacks} />
    </NavigationProvider>;
    const view = renderWithI18n(contents("issue-a"));
    const footer = screen.getByRole("button", { name: "Snoozed 1" });
    footer.focus();

    view.rerender(contents("issue-b"));

    expect(screen.getByRole("button", { name: "Snoozed 1" })).toBe(footer);
    expect(footer).toHaveFocus();
  });

  it("keeps section navigation outside the notification list", async () => {
    const callbacks = { onSelect: vi.fn(), onAction: vi.fn(), onOpenArchived: vi.fn(), onOpenSnoozed: vi.fn() };
    renderWithI18n(<NavigationProvider value={adapter}>
      <InboxList items={items} view="inbox" selectedKey="issue-a" archivedCount={2} snoozedCount={1} {...callbacks} />
    </NavigationProvider>);

    const list = screen.getByRole("list", { name: "Inbox" });
    const snoozed = screen.getByRole("button", { name: "Snoozed 1" });
    const archived = screen.getByRole("button", { name: "Archived 2" });
    expect(list).not.toContainElement(snoozed);
    expect(list).not.toContainElement(archived);

    const user = userEvent.setup();
    snoozed.focus();
    expect(press(snoozed, "ArrowDown")).toBe(false);
    expect(callbacks.onSelect).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(callbacks.onOpenSnoozed).toHaveBeenCalledOnce();
    await user.tab();
    expect(archived).toHaveFocus();
    await user.keyboard(" ");
    expect(callbacks.onOpenArchived).toHaveBeenCalledOnce();
  });

  it("retains section focus when the last notification is removed and new ones arrive", () => {
    const callbacks = { onSelect: vi.fn(), onAction: vi.fn(), onOpenArchived: vi.fn(), onOpenSnoozed: vi.fn() };
    const contents = (data: InboxItem[]) => <NavigationProvider value={adapter}>
      <InboxList items={data} view="inbox" selectedKey="" archivedCount={2} snoozedCount={1} {...callbacks} />
    </NavigationProvider>;
    const view = renderWithI18n(contents(items));
    const snoozed = screen.getByRole("button", { name: "Snoozed 1" });
    const archived = screen.getByRole("button", { name: "Archived 2" });
    snoozed.focus();

    view.rerender(contents([]));

    expect(screen.getByRole("button", { name: "Snoozed 1" })).toBe(snoozed);
    expect(screen.getByRole("button", { name: "Archived 2" })).toBe(archived);
    expect(snoozed).toHaveFocus();

    view.rerender(contents(items));

    expect(screen.getByRole("button", { name: "Snoozed 1" })).toBe(snoozed);
    expect(screen.getByRole("button", { name: "Archived 2" })).toBe(archived);
    expect(snoozed).toHaveFocus();
  });

  it("moves current state and DOM focus with arrow keys", () => {
    const { onSelect } = renderList("issue-a");
    primary("a").focus();
    expect(press(primary("a"), "ArrowDown")).toBe(true);
    expect(onSelect).toHaveBeenLastCalledWith(items[1]);
    expect(primary("b")).toHaveFocus();
    expect(primary("b")).toHaveAttribute("aria-current", "true");
    expect(primary("a")).not.toHaveAttribute("aria-current");
    expect(press(primary("b"), "ArrowUp")).toBe(true);
    expect(primary("a")).toHaveFocus();
    expect(primary("a")).toHaveAttribute("aria-current", "true");
    expect(virtual.scrollIntoView).toHaveBeenCalledWith({ index: 1 });
  });

  it.each([["ArrowDown", "a"], ["ArrowUp", "d"]])("enters an unselected list with %s", (key, id) => {
    const { scroller } = renderList("");
    scroller.focus();
    press(scroller, key!);
    expect(primary(id!)).toHaveFocus();
    expect(primary(id!)).toHaveAttribute("aria-current", "true");
  });

  it("stops at the ends and retains row focus", () => {
    const { onSelect } = renderList("issue-d");
    primary("d").focus();
    expect(press(primary("d"), "ArrowDown")).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
    expect(primary("d")).toHaveFocus();
  });

  it("starts at the focused row after Tab, not the prior selection", () => {
    renderList("issue-a");
    primary("c").focus();
    press(primary("c"), "ArrowDown");
    expect(primary("d")).toHaveFocus();
    expect(primary("d")).toHaveAttribute("aria-current", "true");
  });

  it("ignores modified keys and IME composition", () => {
    const { onSelect } = renderList("issue-a");
    primary("a").focus();
    for (const modifier of [{ shiftKey: true }, { metaKey: true }, { ctrlKey: true }, { altKey: true }, { keyCode: 229 }]) {
      expect(press(primary("a"), "ArrowDown", modifier)).toBe(false);
    }
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("keeps archive, menu and text-field input independent", async () => {
    const { scroller, onSelect, onAction } = renderList("issue-a");
    const row = primary("b").closest('[role="listitem"]') as HTMLElement;
    const archive = within(row).getByRole("button", { name: "Archive" });
    const menu = within(row).getByRole("button", { name: "Notification actions" });
    for (const control of [archive, menu]) {
      control.focus();
      expect(press(control, "ArrowDown")).toBe(false);
      expect(control).toHaveFocus();
    }
    await userEvent.setup().click(archive);
    expect(onAction).toHaveBeenCalledWith("b");
    const input = document.createElement("input");
    scroller.appendChild(input);
    expect(press(input, "ArrowDown")).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("focuses the real row on click and leaves detail dismissal focus alone", async () => {
    renderList("");
    fireEvent.click(primary("b"));
    expect(primary("b")).toHaveFocus();
    expect(primary("b")).toHaveAttribute("aria-current", "true");
    const dismiss = screen.getByRole("button", { name: "Dismiss detail" });
    await userEvent.setup().click(dismiss);
    expect(dismiss).toHaveFocus();
    expect(primary("b")).not.toHaveAttribute("aria-current");
  });

  it("keeps notification-only identity and exposes virtual list positions", () => {
    renderList("notice", vi.fn(), [item("notice", { issue_id: null })]);
    const selection = primary("notice");
    expect(selection).toHaveAttribute("aria-current", "true");
    const row = selection.closest('[role="listitem"]');
    expect(row).toHaveAttribute("aria-posinset", "1");
    expect(row).toHaveAttribute("aria-setsize", "1");
  });

  it("mounts and focuses the next and previous rows across virtual boundaries", () => {
    virtual.windowSize = 3;
    renderList("issue-b");
    primary("b").focus();
    press(primary("b"), "ArrowDown");
    expect(screen.queryByRole("button", { name: "Issue b" })).not.toBeInTheDocument();
    expect(primary("c")).toHaveFocus();
    expect(primary("c")).toHaveAttribute("aria-current", "true");
    expect(primary("c").closest('[role="listitem"]')).toHaveAttribute("aria-posinset", "3");
    press(primary("c"), "ArrowUp");
    expect(primary("b")).toHaveFocus();
    expect(primary("b")).toHaveAttribute("aria-current", "true");
  });

  it("does not reclaim focus when a pending virtual row mounts after detail dismissal", async () => {
    virtual.windowSize = 3;
    virtual.deferMount = true;
    renderList("issue-b");
    primary("b").focus();
    press(primary("b"), "ArrowDown");
    const dismiss = screen.getByRole("button", { name: "Dismiss detail" });
    await userEvent.setup().click(dismiss);
    act(() => virtual.mountPending?.());
    expect(primary("c")).toBeInTheDocument();
    expect(dismiss).toHaveFocus();
    expect(primary("c")).not.toHaveAttribute("aria-current");
  });
});


describe("account target visibility", () => {
  it("reveals a distant selected row once and leaves later data updates in place", () => {
    virtual.windowSize = 1;
    const callbacks = { onSelect: vi.fn(), onAction: vi.fn(), onOpenArchived: vi.fn() };
    const view = renderWithI18n(<NavigationProvider value={adapter}>
      <InboxList items={items} view="inbox" selectedKey="issue-d" archivedCount={0} revealSelection {...callbacks} />
    </NavigationProvider>);
    expect(virtual.scrollIntoView).toHaveBeenCalledWith({ index: 4 });
    expect(primary("d")).toBeVisible();
    virtual.scrollIntoView.mockClear();
    view.rerender(<NavigationProvider value={adapter}>
      <InboxList items={[item("new"), ...items]} view="inbox" selectedKey="issue-d" archivedCount={0} revealSelection {...callbacks} />
    </NavigationProvider>);
    expect(virtual.scrollIntoView).not.toHaveBeenCalled();
    expect(callbacks.onSelect).not.toHaveBeenCalled();
  });

  it("expands only the pinned section for a pinned waiting target", () => {
    const pinned = item("pin", { pinned_at: "2026-12-09T00:00:00Z" });
    const attentionByKey = new Map([
      ["workspace-1:issue:issue-pin", { priority: "waiting" as const, kind: "follow_up" as const, reason: "review" as const }],
      ["workspace-1:issue:issue-a", { priority: "waiting" as const, kind: "follow_up" as const, reason: "review" as const }],
    ]);
    function Harness() {
      const [collapsed, setCollapsed] = useState(true);
      const [waitingCollapsed, setWaitingCollapsed] = useState(true);
      return <NavigationProvider value={adapter}><InboxList items={[...items, pinned]} view="inbox" selectedKey="issue-pin"
        attentionByKey={attentionByKey} waitingCollapsed={waitingCollapsed} onWaitingCollapsedChange={setWaitingCollapsed}
        archivedCount={0} revealSelection pinsCollapsed={collapsed} onPinsCollapsedChange={setCollapsed}
        onSelect={vi.fn()} onAction={vi.fn()} onOpenArchived={vi.fn()} /></NavigationProvider>;
    }
    renderWithI18n(<Harness />);
    expect(primary("pin")).toBeVisible();
    expect(screen.getByRole("button", { name: "Review & follow-up 1" })).toHaveAttribute("aria-expanded", "false");
    expect(virtual.scrollIntoView).toHaveBeenCalledWith({ index: 1 });
  });
});
