import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { issueKeys } from "@multica/core/issues/queries";
import { WorkspaceSlugProvider } from "@multica/core/paths";
import { buildIssueStatusCatalog } from "@multica/core/issue-statuses";
import type { InboxItem, IssueStatusEntry } from "@multica/core/types";
import { NavigationProvider } from "../../navigation";
import type { NavigationAdapter } from "../../navigation";
import { InboxListItem } from "./inbox-list-item";

// The catalog is server state; these suites render leaves without a
// QueryClientProvider, so it is stubbed like the other data hooks. The real
// `buildIssueStatusCatalog` is used rather than a hand-rolled object so the
// resolver semantics under test (category, entry, is_system) are the shipped
// ones. `undefined` is the cold-catalog case every test but the status suite
// exercises.
let catalogEntries: IssueStatusEntry[] | undefined;

vi.mock("@multica/core/issue-statuses/hooks", () => ({
  useIssueStatuses: () => buildIssueStatusCatalog(catalogEntries),
}));

vi.mock("../../issues/components/status-icon", () => ({
  StatusIcon: ({
    status,
    category,
    color,
  }: {
    status: string;
    category?: string;
    color?: string | null;
  }) => (
    <span
      data-testid="status-icon"
      data-status={status}
      data-category={category ?? ""}
      data-color={color ?? ""}
    />
  ),
}));
vi.mock("../../issues/components/issue-agent-activity-indicator", () => ({
  IssueAgentActivityIndicator: ({
    issueId,
    hoverCard,
  }: {
    issueId: string;
    hoverCard?: boolean;
  }) => (
    <span
      data-testid="issue-agent-activity"
      data-issue-id={issueId}
      data-hover-card={hoverCard === false ? "false" : "true"}
    />
  ),
}));
vi.mock("../../common/actor-avatar", () => ({
  ActorAvatar: ({
    actorType,
    actorId,
    showStatusDot,
  }: {
    actorType: string;
    actorId: string;
    showStatusDot?: boolean;
  }) => (
    <span
      data-testid="actor-avatar"
      data-actor-type={actorType}
      data-actor-id={actorId}
      data-show-status-dot={showStatusDot === true ? "true" : "false"}
    />
  ),
}));
vi.mock("./inbox-detail-label", () => ({
  InboxDetailLabel: ({ item }: { item: InboxItem }) => <span>{item.body}</span>,
}));
const { translate } = vi.hoisted(() => {
  const namespacePaths = new WeakMap<object, string>();
  const makeNamespace = (path: string): object => {
    const namespace = new Proxy({}, {
      get(_target, property: string | symbol) {
        if (typeof property !== "string") return undefined;
        return makeNamespace(path ? `${path}.${property}` : property);
      },
    });
    namespacePaths.set(namespace, path);
    return namespace;
  };
  const resources = makeNamespace("");
  const translations: Record<string, string> = {
    "list.attention.action_required": "Needs action",
    "list.attention.attention": "Needs attention",
    "list.attention.badges.blocked": "Blocked",
    "list.attention.badges.failed": "Run failed",
    "list.attention.badges.quick_create": "Create failed",
    "list.attention.badges.review": "In review",
    "list.attention.badges.follow_up": "Mentioned",
  };
  return {
    translate: (selector: unknown) => {
      if (typeof selector !== "function") return "label";
      const selected = selector(resources);
      if (typeof selected !== "object" || selected === null) return "label";
      return translations[namespacePaths.get(selected) ?? ""] ?? "label";
    },
  };
});
vi.mock("../../i18n", () => ({ useT: () => ({ t: translate }) }));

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
    read: false,
    archived: false,
    created_at: "2026-06-15T08:00:00Z",
    details: null,
    ...overrides,
  };
}

function makeAdapter(
  overrides: Partial<NavigationAdapter> = {},
): NavigationAdapter {
  return {
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    pathname: "/",
    searchParams: new URLSearchParams(),
    hash: "",
    getShareableUrl: (p) => p,
    ...overrides,
  };
}

function renderRow(props: {
  item: InboxItem;
  view: "inbox" | "archived";
  adapter?: NavigationAdapter;
  onClick?: () => void;
  isSelected?: boolean;
  attention?: import("@multica/core/inbox").InboxAttention | null;
}) {
  return render(
    <WorkspaceSlugProvider slug="acme">
      <NavigationProvider value={props.adapter ?? makeAdapter()}>
        <InboxListItem
          item={props.item}
          view={props.view}
          isSelected={props.isSelected ?? false}
          onClick={props.onClick ?? vi.fn()}
          onAction={vi.fn()}
          attention={props.attention}
        />
      </NavigationProvider>
    </WorkspaceSlugProvider>,
  );
}

const unreadDot = (container: HTMLElement) => container.querySelector(".bg-brand");
const title = (container: HTMLElement) => container.querySelector(".truncate");

describe("InboxListItem message preview", () => {
  it("previews a clipped comment without selecting the row", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const body = "Please keep the release notes and migration instructions together.";
    renderRow({ item: item({ body }), view: "inbox", onClick });
    const detail = screen.getByText(body).closest("p")!;
    Object.defineProperties(detail, { clientWidth: { value: 110 }, scrollWidth: { value: 430 } });

    await user.hover(detail);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    const preview = await screen.findByRole("tooltip");
    expect(preview).toHaveTextContent("Issue title");
    expect(preview).toHaveTextContent(body);
    expect(onClick).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(preview).not.toBeInTheDocument());
    await user.click(detail);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("shows a clipped title on keyboard focus and dismisses it on activation", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    renderRow({ item: item(), view: "inbox", onClick });
    const button = screen.getByRole("button", { name: "Issue title" });
    Object.defineProperties(button, { clientWidth: { value: 60 }, scrollWidth: { value: 100 } });
    await user.tab();
    expect(button).toHaveFocus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Issue title");
    await user.keyboard("{Enter}");
    expect(onClick).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeInTheDocument());
    await user.click(button);
    await user.tab();
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    await user.tab({ shift: true });
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Issue title");
  });

  it("rechecks clipping after moving from an action to the title within one row", async () => {
    renderRow({ item: item(), view: "inbox" });
    const action = screen.getByRole("button", { name: "label" });
    const button = screen.getByRole("button", { name: "Issue title" });
    Object.defineProperties(button, { clientWidth: { value: 60 }, scrollWidth: { value: 100 } });
    vi.useFakeTimers();
    try {
      fireEvent.mouseOver(action);
      fireEvent.mouseEnter(screen.getByRole("listitem"));
      fireEvent.mouseMove(action);
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
      fireEvent.mouseOver(button, { relatedTarget: action });
      fireEvent.mouseMove(button);
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(screen.getByRole("tooltip")).toHaveTextContent("Issue title");
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves a fully visible message alone", async () => {
    renderRow({ item: item(), view: "inbox" });
    vi.useFakeTimers();
    try {
      fireEvent.mouseEnter(screen.getByRole("listitem"));
      fireEvent.mouseMove(screen.getByRole("button", { name: "Issue title" }));
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("InboxListItem unread affordance", () => {
  it("marks an unread row in the main inbox", () => {
    const { container } = renderRow({ item: item({ read: false }), view: "inbox" });

    expect(unreadDot(container)).not.toBeNull();
    expect(title(container)?.className).toContain("font-medium");
  });

  it("leaves a read row unmarked in the main inbox", () => {
    const { container } = renderRow({ item: item({ read: true }), view: "inbox" });

    expect(unreadDot(container)).toBeNull();
    expect(title(container)?.className).not.toContain("font-medium");
  });

  it("renders an unread row as read in the archived view", () => {
    // Archiving preserves `read` so unarchiving can restore real unread state,
    // which left archived rows showing a dot no action in this view can clear.
    const { container } = renderRow({
      item: item({ read: false, archived: true }),
      view: "archived",
    });

    expect(unreadDot(container)).toBeNull();
    expect(title(container)?.className).not.toContain("font-medium");
  });
});

describe("InboxListItem issue activity", () => {
  it("shows issue-specific agent activity without an availability dot", () => {
    const { getByTestId } = renderRow({ item: item(), view: "inbox" });

    expect(getByTestId("actor-avatar").getAttribute("data-show-status-dot")).toBe(
      "false",
    );
    expect(
      getByTestId("issue-agent-activity").getAttribute("data-issue-id"),
    ).toBe("issue-1");
  });

  it("shows the activity badge without its hover card", () => {
    // Triage rows only need "an agent is on this". The card behind the badge
    // adds elapsed time, which does not change whether you open the row, and
    // the row already carries the actor hover card on the left.
    const { getByTestId } = renderRow({ item: item(), view: "inbox" });

    expect(
      getByTestId("issue-agent-activity").getAttribute("data-hover-card"),
    ).toBe("false");
  });

  it("omits issue activity for a notification without an issue", () => {
    const { queryByTestId } = renderRow({
      item: item({ issue_id: null }),
      view: "inbox",
    });

    expect(queryByTestId("issue-agent-activity")).toBeNull();
  });
});

describe("InboxListItem keyboard semantics", () => {
  it("exposes the current item through a native title button with independent controls", () => {
    renderRow({ item: item(), view: "inbox", isSelected: true });

    const row = screen.getByRole("listitem");
    const selection = screen.getByRole("button", { name: "Issue title" });
    expect(selection).toHaveAttribute("aria-current", "true");
    expect(selection.tagName).toBe("BUTTON");
    expect(selection.querySelector("button, a, [role=button]")).toBeNull();
    expect(row.querySelectorAll("button")).toHaveLength(2);
  });

  it("gates the archive affordance on hover capability, not viewport width", () => {
    // A width breakpoint hides this button on every wide surface, touch or
    // not. On a pointer that cannot hover — a phone in landscape clears `md` —
    // that left the row with no reachable archive at all, which is the whole
    // problem the compact menu exists to solve.
    const { container } = renderRow({ item: item(), view: "inbox" });

    const actionButton = container.querySelector('button[aria-label="label"]')!;

    expect(actionButton.className).toContain(
      "[@media(hover:hover)]:group-hover:inline-flex",
    );
    expect(actionButton.className).not.toMatch(/(^|\s)(sm|md|lg|xl|2xl):group-/);
  });

  it("activates on Enter and Space with native button behavior", async () => {
    const onClick = vi.fn();
    renderRow({ item: item(), view: "inbox", onClick });

    const selection = screen.getByRole("button", { name: "Issue title" });
    selection.focus();
    await userEvent.setup().keyboard("{Enter} ");

    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it("leaves keys pressed inside its own controls alone", () => {
    // Enter on the archive button must archive, not select the row.
    const onClick = vi.fn();
    const { container } = renderRow({ item: item(), view: "inbox", onClick });

    fireEvent.keyDown(container.querySelector('button[aria-label="label"]')!, { key: "Enter" });

    expect(onClick).not.toHaveBeenCalled();
  });

  it("runs the row action without selecting the row", () => {
    const onClick = vi.fn();
    const onAction = vi.fn();
    const { container } = render(
      <WorkspaceSlugProvider slug="acme">
        <NavigationProvider value={makeAdapter()}>
          <InboxListItem
            item={item()}
            view="inbox"
            isSelected={false}
            onClick={onClick}
            onAction={onAction}
          />
        </NavigationProvider>
      </WorkspaceSlugProvider>,
    );

    fireEvent.click(container.querySelector('button[aria-label="label"]')!);

    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe("InboxListItem link semantics", () => {
  it("plain click keeps the master-detail selection and does not navigate", () => {
    const onClick = vi.fn();
    const push = vi.fn();
    renderRow({ item: item(), view: "inbox", onClick, adapter: makeAdapter({ push }) });

    fireEvent.click(screen.getByRole("listitem"));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
  });

  it("cmd-click opens the referenced issue in a background tab (desktop)", () => {
    const onClick = vi.fn();
    const openInNewTab = vi.fn();
    renderRow({
      item: item(),
      view: "inbox",
      onClick,
      adapter: makeAdapter({ openInNewTab }),
    });

    fireEvent.click(screen.getByRole("listitem"), {
      metaKey: true,
    });
    expect(openInNewTab).toHaveBeenCalledWith("/acme/issues/issue-1", undefined);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("middle click opens the referenced issue in a background tab", () => {
    const openInNewTab = vi.fn();
    renderRow({ item: item(), view: "inbox", adapter: makeAdapter({ openInNewTab }) });

    const row = screen.getByRole("listitem");
    const event = new MouseEvent("auxclick", {
      bubbles: true,
      button: 1,
      cancelable: true,
    });
    row.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(openInNewTab).toHaveBeenCalledWith("/acme/issues/issue-1", undefined);
  });

  it("cmd-click on a row without an issue falls back to plain selection", () => {
    const onClick = vi.fn();
    const openInNewTab = vi.fn();
    renderRow({
      item: item({ issue_id: null }),
      view: "inbox",
      onClick,
      adapter: makeAdapter({ openInNewTab }),
    });

    fireEvent.click(screen.getByRole("listitem"), {
      metaKey: true,
    });
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(openInNewTab).not.toHaveBeenCalled();
  });
});


// ---------------------------------------------------------------------------
// MUL-6395 — the row's only status affordance is one glyph, and the glyph set
// is per CATEGORY. Without the status's own colour, switching an issue between
// two statuses that share a category (built-in "In Review" → custom "Human
// Review") repainted the row identically, so the inbox looked like it had
// simply not picked the change up.
// ---------------------------------------------------------------------------

const IN_REVIEW_BUILT_IN: IssueStatusEntry = {
  id: "in_review",
  workspace_id: "workspace-1",
  key: "in_review",
  name: "In Review",
  description: "",
  category: "in_review",
  color: "#8b5cf6",
  is_system: true,
  position: 0,
  archived_at: null,
  created_at: "",
  updated_at: "",
};

const HUMAN_REVIEW: IssueStatusEntry = {
  ...IN_REVIEW_BUILT_IN,
  id: "human_review",
  key: "human_review",
  name: "Human Review",
  color: "#ff0000",
  is_system: false,
  position: 1,
};

describe("InboxListItem status glyph", () => {
  it("paints a custom status in its own colour", () => {
    catalogEntries = [IN_REVIEW_BUILT_IN, HUMAN_REVIEW];

    const { getByTestId } = renderRow({
      item: item({ issue_status: "human_review" }),
      view: "inbox",
    });

    const icon = getByTestId("status-icon");
    expect(icon.getAttribute("data-category")).toBe("in_review");
    expect(icon.getAttribute("data-color")).toBe("#ff0000");
  });

  it("keeps actionable work visually prominent after it has been read", () => {
    const attention = { priority: "action_required", kind: "blocking", reason: "blocked" } as const;
    const unread = renderRow({
      item: item({ read: false, issue_status: "blocked" }),
      view: "inbox",
      attention,
    });
    const read = renderRow({
      item: item({ read: true, issue_status: "blocked" }),
      view: "inbox",
      attention,
    });

    const label = (container: HTMLElement) =>
      container.querySelector('[id$="-attention"] > span')?.textContent;
    expect(unread.container.querySelector('[data-inbox-attention="action_required"][data-inbox-attention-kind="blocking"]')).not.toBeNull();
    expect(read.container.querySelector('[data-inbox-attention="action_required"][data-inbox-attention-kind="blocking"]')).not.toBeNull();
    expect(title(read.container)?.className).toContain("font-medium");
    expect(title(read.container)?.className).toContain("text-foreground");
    expect(label(unread.container)).toBe("Blocked");
    expect(label(read.container)).toBe(label(unread.container));
    const status = read.container.querySelector('[role="listitem"] [data-testid="status-icon"]')?.parentElement;
    expect(status?.getAttribute("title")).toBe("label");
    expect(status?.textContent).toBe("label");
  });

  it("distinguishes blocking vs decision badges inside the action_required tier", () => {
    const blocking = renderRow({
      item: item({ type: "task_failed" }),
      view: "inbox",
      attention: { priority: "action_required", kind: "blocking", reason: "failed" },
    });
    const decision = renderRow({
      item: item({ type: "review_requested" }),
      view: "inbox",
      attention: { priority: "action_required", kind: "decision", reason: "code_review" },
    });
    const blockingBadge = blocking.container.querySelector('[id$="-attention"] > span');
    const decisionBadge = decision.container.querySelector('[id$="-attention"] > span');
    expect(blockingBadge?.className).toContain("text-destructive-foreground");
    expect(decisionBadge?.className).toContain("text-brand");
    expect(decision.container.querySelector('[data-inbox-attention="action_required"][data-inbox-attention-kind="decision"]')).not.toBeNull();
  });

  it("leaves ordinary read notifications quiet", () => {
    const { container } = renderRow({
      item: item({ read: true }),
      view: "inbox",
      attention: null,
    });

    expect(container.querySelector("[data-inbox-attention]")).toBeNull();
    expect(title(container)?.className).toContain("text-muted-foreground");
  });

  it("leaves a built-in status on its semantic token colour", () => {
    // The catalog seeds a colour for the built-ins too, but those are theme
    // tokens in the UI — passing the seeded hex would hard-code one theme.
    catalogEntries = [IN_REVIEW_BUILT_IN, HUMAN_REVIEW];

    const { getByTestId } = renderRow({
      item: item({ issue_status: "in_review" }),
      view: "inbox",
    });

    expect(getByTestId("status-icon").getAttribute("data-color")).toBe("");
  });

  it("names the status, so two statuses in one category stay distinguishable", () => {
    catalogEntries = [IN_REVIEW_BUILT_IN, HUMAN_REVIEW];

    const { container } = renderRow({
      item: item({ issue_status: "human_review" }),
      view: "inbox",
    });

    expect(container.querySelector('[title="Human Review"]')).not.toBeNull();
  });

  it("still renders a custom status before the catalog lands", () => {
    // categoryOf falls back to `todo` for an unresolved key; the row must show
    // the glyph anyway rather than dropping the status entirely.
    catalogEntries = undefined;

    const { getByTestId } = renderRow({
      item: item({ issue_status: "human_review" }),
      view: "inbox",
    });

    const icon = getByTestId("status-icon");
    expect(icon.getAttribute("data-status")).toBe("human_review");
    expect(icon.getAttribute("data-color")).toBe("");
  });
});

// Timer dwell/cancel matrix lives in packages/core/hooks/use-intent-prefetch.test.ts.
describe("InboxListItem intent prefetch wiring", () => {
  it("prefetches target issue detail and timeline on focus/pointerDown when QueryClient is present", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const prefetchSpy = vi.spyOn(qc, "prefetchQuery").mockResolvedValue(undefined);

    render(
      <QueryClientProvider client={qc}>
        <WorkspaceSlugProvider slug="acme">
          <NavigationProvider value={makeAdapter()}>
            <InboxListItem
              item={item({ workspace_id: "ws-9", issue_id: "issue-9" })}
              view="inbox"
              isSelected={false}
              onClick={vi.fn()}
              onAction={vi.fn()}
            />
          </NavigationProvider>
        </WorkspaceSlugProvider>
      </QueryClientProvider>,
    );

    fireEvent.pointerDown(screen.getByRole("listitem"));

    const keys = prefetchSpy.mock.calls.map(([opts]) => opts.queryKey);
    expect(keys).toContainEqual(issueKeys.detail("ws-9", "issue-9"));
    expect(keys).toContainEqual(issueKeys.timeline("issue-9", "ws-9"));
  });

  it("skips prefetching for notifications without a target issue", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const prefetchSpy = vi.spyOn(qc, "prefetchQuery").mockResolvedValue(undefined);

    render(
      <QueryClientProvider client={qc}>
        <WorkspaceSlugProvider slug="acme">
          <NavigationProvider value={makeAdapter()}>
            <InboxListItem
              item={item({ issue_id: null })}
              view="inbox"
              isSelected={false}
              onClick={vi.fn()}
              onAction={vi.fn()}
            />
          </NavigationProvider>
        </WorkspaceSlugProvider>
      </QueryClientProvider>,
    );

    fireEvent.pointerDown(screen.getByRole("listitem"));
    expect(prefetchSpy).not.toHaveBeenCalled();
  });
});

