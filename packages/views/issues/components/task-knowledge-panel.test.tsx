import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { TaskKnowledgePreparationView } from "@multica/core/issues";
import { TooltipProvider } from "@multica/ui/components/ui/tooltip";
import { renderWithI18n } from "../../test/i18n";
import { TaskKnowledgePanel, TaskKnowledgeTrigger } from "./task-knowledge-panel";

const ISSUE_ID = "11111111-1111-4111-8111-111111111111";
const CANDIDATE_A = "22222222-2222-4222-8222-222222222222";
const CANDIDATE_B = "33333333-3333-4333-8333-333333333333";
const TASK_ID = "44444444-4444-4444-8444-444444444444";

const state = vi.hoisted(() => ({
  value: undefined as TaskKnowledgePreparationView | undefined,
  enabled: false,
  calls: 0,
}));

vi.mock("@multica/core/collaboration", () => ({
  useCollaborationScope: () => ({ server: "s", apiScope: "s", userId: "u" }),
}));

vi.mock("@multica/core/issues", () => ({
  useTaskKnowledgePreparation: (
    _scope: unknown,
    _ws: string,
    _issue: string,
    _task: string,
    enabled: boolean,
  ) => {
    state.calls += 1;
    state.enabled = enabled;
    return {
      data: state.value ? { value: state.value } : undefined,
      isError: false,
      isPending: false,
      refetch: vi.fn(),
    };
  },
}));

vi.mock("../../navigation", () => ({
  AppLink: ({
    children,
    href,
    className,
  }: {
    children: React.ReactNode;
    href: string;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

afterEach(() => {
  cleanup();
  state.value = undefined;
  state.enabled = false;
  state.calls = 0;
});

function openDisclosure() {
  const details = screen
    .getByText("Knowledge prepared for this run")
    .closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
}

it("only reads when expanded and stops reading on collapse", () => {
  renderWithI18n(
    <TaskKnowledgePanel workspaceId="ws" issueId={ISSUE_ID} taskId={TASK_ID} />,
  );
  expect(state.enabled).toBe(false);
  openDisclosure();
  expect(state.enabled).toBe(true);

  const details = screen
    .getByText("Knowledge prepared for this run")
    .closest("details")!;
  details.open = false;
  fireEvent(details, new Event("toggle"));
  expect(state.enabled).toBe(false);
});

it("keeps preparation, execution facts and restricted material distinct with zero count or expiry leakage", () => {
  state.value = {
    projection_version: 1,
    task_id: TASK_ID,
    projection_checked_at: "2026-12-07T00:00:00Z",
    valid_until: "2026-12-07T00:00:30Z",
    next_expiry_at: "2026-12-08T12:34:56Z",
    record_state: "recorded",
    preparations: [
      {
        claim_generation: "1",
        state: "prepared",
        prepared_at: "2026-12-06T00:00:00Z",
        entries_access: "restricted",
        entries: [],
        attempts: [
          {
            sequence: 1,
            authorized: true,
            process_started: true,
            session_observed: true,
            outcome: "open",
          },
        ],
      },
    ],
  };

  renderWithI18n(
    <TaskKnowledgePanel workspaceId="ws" issueId={ISSUE_ID} taskId={TASK_ID} />,
  );
  openDisclosure();

  expect(screen.getByText("Reference material cannot currently be viewed.")).toBeTruthy();
  expect(screen.queryByText("No available knowledge was prepared.")).toBeNull();
  expect(screen.queryByText(/2026-12-08/)).toBeNull();
  expect(screen.getByText(/does not prove that a model received/)).toBeTruthy();

  const auditDetails = screen
    .getByText("Execution & claim audit")
    .closest("details")!;
  expect(auditDetails.open).toBe(false);
  expect(screen.queryByText("Needs attention")).toBeNull();
  expect(screen.getByText("Process started")).toBeTruthy();
  expect(screen.getByText("Session confirmed")).toBeTruthy();
});

it("renders two-layer member cards with localized timestamps, deep-link candidate anchors, and collapsed audit", () => {
  const preparedAtGen1 = "2026-12-06T08:00:00Z";
  const preparedAtGen2 = "2026-12-06T09:30:00Z";
  state.value = {
    projection_version: 1,
    task_id: TASK_ID,
    projection_checked_at: "2026-12-07T00:00:00Z",
    valid_until: "2026-12-07T00:00:30Z",
    next_expiry_at: null,
    record_state: "recorded",
    preparations: [
      {
        claim_generation: "1",
        state: "prepared",
        prepared_at: preparedAtGen1,
        entries_access: "available",
        entries: [
          {
            candidate_id: CANDIDATE_A,
            version: "1",
            summary: "Older summary superseded by claim 2",
            target_label: "project",
            source_issue_id: ISSUE_ID,
            current_status: "superseded",
          },
        ],
        attempts: [
          {
            sequence: 1,
            authorized: true,
            process_started: true,
            session_observed: true,
            outcome: "ended",
          },
        ],
      },
      {
        claim_generation: "2",
        state: "prepared",
        prepared_at: preparedAtGen2,
        entries_access: "available",
        entries: [
          {
            candidate_id: CANDIDATE_A,
            version: "2",
            summary: "Always run sqlc after editing SQL queries",
            target_label: "project",
            source_issue_id: ISSUE_ID,
            current_status: "active",
          },
          {
            candidate_id: CANDIDATE_B,
            version: "1",
            summary: "Legacy deployment note",
            target_label: "workspace",
            source_issue_id: ISSUE_ID,
            current_status: "withdrawn",
          },
        ],
        attempts: [
          {
            sequence: 1,
            authorized: true,
            process_started: true,
            session_observed: true,
            outcome: "ended",
          },
        ],
      },
    ],
  };

  renderWithI18n(
    <TaskKnowledgePanel workspaceId="ws" issueId={ISSUE_ID} taskId={TASK_ID} />,
  );
  openDisclosure();

  // Latest claim generation wins per candidate_id
  expect(screen.queryByText("Older summary superseded by claim 2")).toBeNull();
  expect(screen.getByText("Always run sqlc after editing SQL queries")).toBeTruthy();
  expect(screen.getByText("Legacy deployment note")).toBeTruthy();

  // Badges
  expect(screen.getByText("Project knowledge")).toBeTruthy();
  expect(screen.getByText("Workspace knowledge")).toBeTruthy();
  expect(screen.getByText("Version 2")).toBeTruthy();
  expect(screen.getByText("Currently active")).toBeTruthy();
  expect(screen.getByText("Prepared then; now withdrawn")).toBeTruthy();

  // Localized timestamp, not raw ISO
  const expectedLocalized = new Date(preparedAtGen2).toLocaleString("en");
  const timeElements = screen.getAllByText(expectedLocalized);
  expect(timeElements.length).toBeGreaterThanOrEqual(2);
  expect(timeElements[0]?.tagName).toBe("TIME");
  expect(timeElements[0]?.getAttribute("datetime")).toBe(preparedAtGen2);
  expect(screen.queryByText(preparedAtGen2)).toBeNull();

  // Deep-link href includes exact #knowledge-<candidateId>
  const links = screen.getAllByRole("link", { name: "Open source" });
  expect(links).toHaveLength(2);
  expect(links[0]?.getAttribute("href")).toBe(
    `/account?view=participating&issue=${ISSUE_ID}#knowledge-${CANDIDATE_A}`,
  );
  expect(links[1]?.getAttribute("href")).toBe(
    `/account?view=participating&issue=${ISSUE_ID}#knowledge-${CANDIDATE_B}`,
  );

  // Audit disclosure is collapsed by default when no attempt is refused/unknown
  const auditDetails = screen
    .getByText("Execution & claim audit")
    .closest("details")!;
  expect(auditDetails.open).toBe(false);
  expect(screen.queryByText("Needs attention")).toBeNull();
});

it("auto-expands audit disclosure and shows attention badge on refused or unknown outcome", () => {
  state.value = {
    projection_version: 1,
    task_id: TASK_ID,
    projection_checked_at: "2026-12-07T00:00:00Z",
    valid_until: "2026-12-07T00:00:30Z",
    next_expiry_at: null,
    record_state: "recorded",
    preparations: [
      {
        claim_generation: "1",
        state: "prepared",
        prepared_at: "2026-12-06T08:00:00Z",
        entries_access: "available",
        entries: [],
        attempts: [
          {
            sequence: 1,
            authorized: true,
            process_started: false,
            session_observed: false,
            outcome: "refused",
          },
        ],
      },
    ],
  };

  renderWithI18n(
    <TaskKnowledgePanel workspaceId="ws" issueId={ISSUE_ID} taskId={TASK_ID} />,
  );
  openDisclosure();

  const auditDetails = screen
    .getByText("Execution & claim audit")
    .closest("details")!;
  expect(auditDetails.open).toBe(true);
  expect(screen.getByText("Needs attention")).toBeTruthy();
  expect(screen.getByText("Execution refused")).toBeTruthy();
});

it("auto-expands audit disclosure on unknown outcome", () => {
  state.value = {
    projection_version: 1,
    task_id: TASK_ID,
    projection_checked_at: "2026-12-07T00:00:00Z",
    valid_until: "2026-12-07T00:00:30Z",
    next_expiry_at: null,
    record_state: "recorded",
    preparations: [
      {
        claim_generation: "1",
        state: "prepared",
        prepared_at: "2026-12-06T08:00:00Z",
        entries_access: "available",
        entries: [],
        attempts: [
          {
            sequence: 1,
            authorized: true,
            process_started: true,
            session_observed: false,
            outcome: "unknown",
          },
        ],
      },
    ],
  };

  renderWithI18n(
    <TaskKnowledgePanel workspaceId="ws" issueId={ISSUE_ID} taskId={TASK_ID} />,
  );
  openDisclosure();

  const auditDetails = screen
    .getByText("Execution & claim audit")
    .closest("details")!;
  expect(auditDetails.open).toBe(true);
  expect(screen.getByText("Needs attention")).toBeTruthy();
  expect(screen.getByText("Outcome unknown")).toBeTruthy();
});

it("TaskKnowledgeTrigger does not query while closed and loads on demand when opened", () => {
  state.value = {
    projection_version: 1,
    task_id: TASK_ID,
    projection_checked_at: "2026-12-07T00:00:00Z",
    valid_until: "2026-12-07T00:00:30Z",
    next_expiry_at: null,
    record_state: "recorded",
    preparations: [
      {
        claim_generation: "1",
        state: "prepared",
        prepared_at: "2026-12-06T08:00:00Z",
        entries_access: "available",
        entries: [
          {
            candidate_id: CANDIDATE_A,
            version: "1",
            summary: "Prepared on demand",
            target_label: "project",
            source_issue_id: ISSUE_ID,
            current_status: "active",
          },
        ],
        attempts: [],
      },
    ],
  };

  renderWithI18n(
    <TaskKnowledgeTrigger workspaceId="ws" issueId={ISSUE_ID} taskId={TASK_ID} />,
  );

  // Zero queries while closed
  expect(state.calls).toBe(0);
  expect(state.enabled).toBe(false);

  // Open dialog
  fireEvent.click(screen.getByRole("button", { name: "Task knowledge" }));
  expect(state.calls).toBeGreaterThan(0);
  expect(state.enabled).toBe(true);
  expect(screen.getByText("Knowledge prepared for this run")).toBeTruthy();
  expect(screen.getByText("Prepared on demand")).toBeTruthy();
});

it("compact TaskKnowledgeTrigger stays idle until clicked", () => {
  renderWithI18n(
    <TooltipProvider>
      <TaskKnowledgeTrigger
        workspaceId="ws"
        issueId={ISSUE_ID}
        taskId={TASK_ID}
        compact
      />
    </TooltipProvider>,
  );

  expect(state.calls).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "Task knowledge" }));
  expect(state.calls).toBeGreaterThan(0);
  expect(state.enabled).toBe(true);
});

it("inline variant renders flush disclosure, stays lazy until expanded, and preserves restricted privacy", () => {
  state.value = {
    projection_version: 1,
    task_id: TASK_ID,
    projection_checked_at: "2026-12-07T00:00:00Z",
    valid_until: "2026-12-07T00:00:30Z",
    next_expiry_at: "2026-12-08T12:34:56Z",
    record_state: "recorded",
    preparations: [
      {
        claim_generation: "1",
        state: "prepared",
        prepared_at: "2026-12-06T00:00:00Z",
        entries_access: "restricted",
        entries: [],
        attempts: [],
      },
    ],
  };

  renderWithI18n(
    <TaskKnowledgePanel
      workspaceId="ws"
      issueId={ISSUE_ID}
      taskId={TASK_ID}
      variant="inline"
    />,
  );

  const details = screen
    .getByText("Knowledge prepared for this run")
    .closest("details")!;
  expect(details.hasAttribute("data-inline-slot")).toBe(true);
  expect(state.enabled).toBe(false);
  expect(screen.queryByText(/2026-12-08/)).toBeNull();

  openDisclosure();
  expect(state.enabled).toBe(true);
  expect(screen.getByText("Reference material cannot currently be viewed.")).toBeTruthy();
  expect(screen.queryByText(/2026-12-08/)).toBeNull();

  details.open = false;
  fireEvent(details, new Event("toggle"));
  expect(state.enabled).toBe(false);
});
