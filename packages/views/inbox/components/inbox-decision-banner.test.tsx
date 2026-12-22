import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { InboxItem } from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";
import { InboxApprovalDetail, InboxDecisionBanner } from "./inbox-decision-banner";

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

const mockDecideMutateAsync = vi.fn();
const mockGetAgentApproval = vi.fn();
const mockListTasksByIssue = vi.fn();

vi.mock("@multica/core/agent-approvals", () => ({
  useDecideAgentApproval: () => ({
    mutateAsync: mockDecideMutateAsync,
    isPending: false,
  }),
  agentApprovalDetailOptions: (wsId: string, id: string) => ({
    queryKey: ["agent-approvals", wsId, "detail", id],
    queryFn: () => mockGetAgentApproval(id),
    enabled: Boolean(wsId && id),
  }),
}));

vi.mock("@multica/core/api", () => ({
  api: {
    listTasksByIssue: (...args: unknown[]) => mockListTasksByIssue(...args),
  },
}));

vi.mock("../../issues/components/execution-trace/execution-topology-dialog", () => ({
  ExecutionTopologyDialog: ({
    open,
    initialViewMode,
    issue,
  }: {
    open: boolean;
    initialViewMode?: string;
    issue?: { id: string } | null;
  }) =>
    open ? (
      <div
        data-testid="execution-topology-dialog"
        data-view-mode={initialViewMode}
        data-issue-id={issue?.id ?? ""}
      />
    ) : null,
}));

vi.mock("../../code-review/task-code-review-dialog", () => ({
  TaskCodeReviewDialog: ({
    open,
    task,
  }: {
    open: boolean;
    task: { id: string };
  }) =>
    open ? (
      <div data-testid="task-code-review-dialog" data-task-id={task.id} />
    ) : null,
}));

function makeItem(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    id: "inbox-1",
    workspace_id: "ws-1",
    recipient_type: "member",
    recipient_id: "member-1",
    actor_type: "agent",
    actor_id: "agent-1",
    type: "review_requested",
    severity: "action_required",
    issue_id: "issue-1",
    title: "Ship release",
    body: null,
    issue_status: "in_progress",
    read: false,
    archived: false,
    created_at: "2026-12-21T10:00:00Z",
    details: null,
    ...overrides,
  };
}

function renderWithQuery(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderWithI18n(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("InboxDecisionBanner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDecideMutateAsync.mockResolvedValue({ id: "approval-1", status: "approved" });
    mockListTasksByIssue.mockResolvedValue([]);
    mockGetAgentApproval.mockResolvedValue({
      id: "approval-1",
      workspace_id: "ws-1",
      agent_id: "agent-1",
      risk_class: "production_release",
      summary: "Deploy release to production",
      plan: "1. Tag release\n2. Roll out canary",
      status: "pending",
      created_at: "2026-12-21T10:00:00Z",
    });
  });

  it("renders nothing when no live gates are active or item is archived", () => {
    const empty = renderWithQuery(<InboxDecisionBanner item={makeItem()} workspaceId="ws-1" />);
    expect(empty.container.querySelector("[data-inbox-decision-banner]")).toBeNull();

    const archived = renderWithQuery(
      <InboxDecisionBanner
        item={makeItem({ archived: true, pending_approval_id: "approval-1" })}
        workspaceId="ws-1"
      />,
    );
    expect(archived.container.querySelector("[data-inbox-decision-banner]")).toBeNull();
  });

  it("stacks multiple gates in precedence order: Approval -> Fork -> Code Review", () => {
    const { container } = renderWithQuery(
      <InboxDecisionBanner
        item={makeItem({
          pending_approval_id: "approval-1",
          pending_approval_risk_class: "production_release",
          pending_approval_summary: "Push production tag",
          pending_fork_candidate_count: 2,
          pending_fork_root_task_id: "root-1",
          pending_code_review_task_id: "task-review-1",
          pending_code_review_files: 3,
          pending_code_review_additions: 45,
          pending_code_review_deletions: 12,
        })}
        workspaceId="ws-1"
      />,
    );

    const gates = Array.from(container.querySelectorAll<HTMLElement>("[data-decision-gate]"))
      .map((el) => el.dataset.decisionGate);
    expect(gates).toEqual(["approval", "fork", "code_review"]);
    expect(screen.getByText("Push production tag")).toBeInTheDocument();
    expect(screen.getByText("2 candidate branches ready to compare")).toBeInTheDocument();
    expect(screen.getByText("3 files changed")).toBeInTheDocument();
    expect(screen.getByText("+45")).toBeInTheDocument();
    expect(screen.getByText("-12")).toBeInTheDocument();
  });

  it("executes inline Approve and Reject (with optional note) decisions for pending approvals", async () => {
    renderWithQuery(
      <InboxDecisionBanner
        item={makeItem({
          pending_approval_id: "approval-1",
          pending_approval_summary: "Drop legacy index",
        })}
        workspaceId="ws-1"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(mockDecideMutateAsync).toHaveBeenCalledWith({
        id: "approval-1",
        decision: "approve",
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    const noteInput = screen.getByLabelText("Reason for rejecting (optional)");
    fireEvent.change(noteInput, { target: { value: "Wait for maintenance window" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm reject" }));
    await waitFor(() =>
      expect(mockDecideMutateAsync).toHaveBeenCalledWith({
        id: "approval-1",
        decision: "reject",
        note: "Wait for maintenance window",
      }),
    );
  });

  it("handles 409 already decided by refreshing queries and 403 forbidden with explicit toast", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    renderWithI18n(
      <QueryClientProvider client={qc}>
        <InboxDecisionBanner
          item={makeItem({
            pending_approval_id: "approval-1",
            pending_approval_summary: "Deploy hotfix",
          })}
          workspaceId="ws-1"
        />
      </QueryClientProvider>,
    );

    mockDecideMutateAsync.mockRejectedValueOnce(Object.assign(new Error("conflict"), { status: 409 }));
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => {
      expect(toast.info).toHaveBeenCalledWith("This approval request has already been decided.");
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["inbox-actionable"] });
    });

    mockDecideMutateAsync.mockRejectedValueOnce(Object.assign(new Error("forbidden"), { status: 403 }));
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("You do not have permission to decide this approval.");
    });
  });

  it("opens ExecutionTopologyDialog in compare mode for pending fork candidates", () => {
    renderWithQuery(
      <InboxDecisionBanner
        item={makeItem({
          pending_fork_candidate_count: 2,
          pending_fork_root_task_id: "root-1",
        })}
        workspaceId="ws-1"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Compare & adopt" }));
    const dialog = screen.getByTestId("execution-topology-dialog");
    expect(dialog).toHaveAttribute("data-view-mode", "compare");
    expect(dialog).toHaveAttribute("data-issue-id", "issue-1");
  });

  it("opens TaskCodeReviewDialog directly for pending code review", () => {
    renderWithQuery(
      <InboxDecisionBanner
        item={makeItem({
          pending_code_review_task_id: "task-review-99",
          pending_code_review_files: 1,
        })}
        workspaceId="ws-1"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Review code" }));
    const dialog = screen.getByTestId("task-code-review-dialog");
    expect(dialog).toHaveAttribute("data-task-id", "task-review-99");
  });
});

describe("InboxApprovalDetail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDecideMutateAsync.mockResolvedValue({ id: "approval-1", status: "approved" });
    mockGetAgentApproval.mockResolvedValue({
      id: "approval-1",
      workspace_id: "ws-1",
      agent_id: "agent-1",
      risk_class: "production_release",
      summary: "Deploy release to production",
      plan: "1. Tag release\n2. Roll out canary",
      status: "pending",
      created_at: "2026-12-21T10:00:00Z",
    });
  });

  it("renders issue-less approval detail card with plan and inline decision controls", async () => {
    renderWithQuery(
      <InboxApprovalDetail
        item={makeItem({
          type: "agent_approval_required",
          issue_id: null,
          pending_approval_id: "approval-1",
          pending_approval_risk_class: "production_release",
          pending_approval_summary: "Deploy release to production",
        })}
        workspaceId="ws-1"
      />,
    );

    expect(screen.getByText("Deploy release to production")).toBeInTheDocument();
    expect(await screen.findByText(/Roll out canary/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(mockDecideMutateAsync).toHaveBeenCalledWith({
        id: "approval-1",
        decision: "approve",
      }),
    );
  });
});
