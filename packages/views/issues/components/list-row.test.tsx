import type { ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { issueKeys } from "@multica/core/issues/queries";
import { WorkspaceSlugProvider } from "@multica/core/paths";
import type { Issue } from "@multica/core/types";
import { NavigationProvider, type NavigationAdapter } from "../../navigation";
import { ListRow } from "./list-row";

vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
}));

vi.mock("@multica/core/issues/stores/view-store-context", () => ({
  useViewStore: (selector: (s: { cardProperties: Record<string, boolean>; cardPropertyIds: string[] }) => unknown) =>
    selector({
      cardProperties: {
        project: false,
        childProgress: false,
        assignee: false,
        startDate: false,
        dueDate: false,
        labels: false,
      },
      cardPropertyIds: [],
    }),
}));

vi.mock("@multica/core/properties", () => ({
  propertyListOptions: () => ({
    queryKey: ["properties", "ws-1"],
    queryFn: async () => [],
  }),
}));

vi.mock("../actions", () => ({
  IssueActionsContextMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("../surface/selection-context", () => ({
  useIssueSurfaceSelection: () => ({
    selectedIds: new Set<string>(),
    toggle: vi.fn(),
  }),
}));

vi.mock("./execution-trace", () => ({
  IssueMicroProgress: () => null,
}));

vi.mock("./issue-agent-activity-indicator", () => ({
  IssueAgentActivityIndicator: () => null,
}));

vi.mock("./custom-status-chip", () => ({
  CustomStatusChip: () => null,
}));

vi.mock("./issue-reminder-badge", () => ({
  IssueReminderBadge: () => null,
}));

vi.mock("../../i18n", () => ({
  useT: () => ({ t: () => "Select issue" }),
}));

function makeAdapter(): NavigationAdapter {
  return {
    pathname: "/acme/issues",
    searchParams: new URLSearchParams(),
    hash: "",
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    getShareableUrl: (path: string) => path,
  };
}

function makeIssue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: "issue-42",
    workspace_id: "ws-1",
    identifier: "MUL-42",
    number: 42,
    title: "Prefetch on intent",
    description: null,
    status: "todo",
    priority: "medium",
    assignee_type: null,
    assignee_id: null,
    creator_type: "member",
    creator_id: "u-1",
    parent_issue_id: null,
    project_id: null,
    position: 0,
    start_date: null,
    due_date: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  } as Issue;
}

// Timer dwell/cancel matrix lives in packages/core/hooks/use-intent-prefetch.test.ts.
describe("ListRow intent prefetch wiring", () => {
  it("highlights identifier and title matches without changing their navigation text", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={qc}>
        <WorkspaceSlugProvider slug="acme"><NavigationProvider value={makeAdapter()}>
          <ListRow issue={makeIssue({ title: "Login retry for 479", identifier: "MUL-4797" })} searchQuery="login 479" />
        </NavigationProvider></WorkspaceSlugProvider>
      </QueryClientProvider>,
    );
    expect(Array.from(view.container.querySelectorAll("mark"), (mark) => mark.textContent)).toEqual(["479", "Login", "479"]);
    expect(screen.getByRole("link", { name: /MUL-4797.*Login retry for 479/i })).toHaveAttribute("href", "/acme/issues/issue-42");
  });

  it("prefetches issue detail and timeline on focus/pointerDown", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const prefetchSpy = vi.spyOn(qc, "prefetchQuery").mockResolvedValue(undefined);

    render(
      <QueryClientProvider client={qc}>
        <WorkspaceSlugProvider slug="acme">
          <NavigationProvider value={makeAdapter()}>
            <ListRow issue={makeIssue()} />
          </NavigationProvider>
        </WorkspaceSlugProvider>
      </QueryClientProvider>,
    );

    const link = screen.getByRole("link", { name: /Prefetch on intent/i });
    fireEvent.pointerDown(link);

    const keys = prefetchSpy.mock.calls.map(([opts]) => opts.queryKey);
    expect(keys).toContainEqual(issueKeys.detail("ws-1", "issue-42"));
    expect(keys).toContainEqual(issueKeys.timeline("issue-42", "ws-1"));
  });

  it("protects title width from squeezing and upgrades identifier typography", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <WorkspaceSlugProvider slug="acme">
          <NavigationProvider value={makeAdapter()}>
            <ListRow issue={makeIssue({ title: "Long issue title that should remain readable" })} />
          </NavigationProvider>
        </WorkspaceSlugProvider>
      </QueryClientProvider>,
    );

    const identifier = screen.getByText("MUL-42");
    expect(identifier).toHaveClass("text-label", "tabular-nums");

    const title = screen.getByText("Long issue title that should remain readable");
    expect(title).toHaveClass("min-w-0", "truncate");
    expect(title.parentElement).toHaveClass("min-w-0", "sm:min-w-[180px]", "flex-1", "overflow-hidden");
  });
});
