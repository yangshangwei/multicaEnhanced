import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "@multica/core/i18n/react";
import enCommon from "../locales/en/common.json";
import enOnboarding from "../locales/en/onboarding.json";
import enWorkspace from "../locales/en/workspace.json";

const TEST_RESOURCES = {
  en: { common: enCommon, onboarding: enOnboarding, workspace: enWorkspace },
};

const mocks = vi.hoisted(() => ({
  questionnaire: {} as Record<string, unknown>,
  saveQuestionnaire: vi.fn(),
  completeOnboarding: vi.fn(),
  createWorkspaceMutate: vi.fn(),
  sessionScope: "session-1",
  logout: vi.fn(),
}));

vi.mock("../auth", () => ({ useLogout: () => mocks.logout }));

vi.mock("@multica/core/config", () => ({
  useConfigStore: (
    selector: (s: { workspaceCreationDisabled: boolean; daemonAppUrl: string }) => unknown,
  ) => selector({ workspaceCreationDisabled: false, daemonAppUrl: "" }),
}));

vi.mock("@multica/core/api", () => ({
  api: { getBaseUrl: () => "https://multica.ai", getSessionScope: () => mocks.sessionScope },
}));

vi.mock("@multica/core/workspace/mutations", () => ({
  useCreateWorkspace: () => ({ mutate: mocks.createWorkspaceMutate, isPending: false }),
}));

vi.mock("@multica/core/auth", () => ({
  useAuthStore: Object.assign(
    (selector: (s: { user: unknown }) => unknown) =>
      selector({ user: { id: "u-1", onboarding_questionnaire: mocks.questionnaire } }),
    { getState: () => ({ user: { id: "u-1" } }) },
  ),
}));

// Returning one workspace proves new-workspace mode does not offer to
// continue with it, while first_run mode still sees it.
vi.mock("@multica/core/workspace", () => {
  return {
    useWorkspaceList: () => ({
      workspaces: [{ id: "ws-1", name: "Existing", slug: "existing" }],
      ready: true,
    }),
  };
});

vi.mock("@multica/core/onboarding", async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    "@multica/core/onboarding",
  );
  return {
    ...actual,
    useBootstrapMika: () => ({ mutateAsync: vi.fn() }),
    completeOnboarding: mocks.completeOnboarding,
    saveQuestionnaire: mocks.saveQuestionnaire,
  };
});

import { OnboardingFlow } from "./onboarding-flow";

function renderFlow(props: Record<string, unknown>) {
  return render(
    <I18nProvider locale="en" resources={TEST_RESOURCES}>
      <OnboardingFlow onComplete={vi.fn()} {...props} />
    </I18nProvider>,
  );
}

describe("OnboardingFlow — first-run and new-workspace modes", () => {
  beforeEach(() => {
    mocks.questionnaire = {};
    mocks.sessionScope = "session-1";
    mocks.saveQuestionnaire.mockReset().mockResolvedValue(undefined);
    mocks.completeOnboarding.mockReset().mockResolvedValue(undefined);
    mocks.createWorkspaceMutate.mockReset();
    mocks.logout.mockReset();
  });

  it.each(["first_run", "new_workspace"])("keeps one logout in the header for %s", async (mode) => {
    const user = userEvent.setup();
    renderFlow({ mode, onCancel: vi.fn() });
    const header = screen.getByRole("banner");
    const logout = within(header).getByRole("button", { name: "Log out" });
    expect(screen.getAllByRole("button", { name: "Log out" })).toHaveLength(1);
    expect(logout).not.toHaveClass("fixed");
    if (mode === "new_workspace") {
      const cancel = within(header).getByRole("button", { name: "Cancel" });
      expect(cancel.parentElement).toBe(logout.parentElement);
    }
    await user.click(logout);
    expect(mocks.logout).toHaveBeenCalledOnce();
  });

  it("opens new_workspace directly on the single-step workspace form without onboarding chrome", () => {
    const { container } = renderFlow({ mode: "new_workspace", onCancel: vi.fn() });

    expect(screen.getByLabelText("Workspace name")).toBeInTheDocument();
    expect(screen.getByLabelText("URL")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start setup" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("radiogroup", { name: "What's your role in the development process?" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /Existing/i })).not.toBeInTheDocument();
    expect(container.querySelector('[aria-current="step"]')).toBeNull();
  });

  it("does not offer cancellation in new_workspace mode without a return destination", () => {
    renderFlow({ mode: "new_workspace" });
    expect(screen.getByLabelText("Workspace name")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
  });

  it("cancels from the single-step new_workspace header", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    renderFlow({ mode: "new_workspace", onCancel });

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("creates a workspace in 1 step and navigates directly to issues in new_workspace mode", async () => {
    const user = userEvent.setup();
    const onComplete = vi.fn();
    const created = { id: "ws-new", name: "Second Lab", slug: "second-lab" };
    mocks.createWorkspaceMutate.mockImplementation(
      (_payload: unknown, options?: { onSuccess?: (ws: typeof created) => void }) => {
        options?.onSuccess?.(created);
      },
    );

    renderFlow({ mode: "new_workspace", onCancel: vi.fn(), onComplete });

    await user.type(screen.getByLabelText("Workspace name"), "Second Lab");
    await user.click(screen.getByRole("button", { name: "Create Second Lab" }));

    expect(mocks.createWorkspaceMutate).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Second Lab", slug: "second-lab" }),
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
    expect(onComplete).toHaveBeenCalledWith(created, { kind: "issues" });
    expect(mocks.completeOnboarding).not.toHaveBeenCalled();
    expect(mocks.saveQuestionnaire).not.toHaveBeenCalled();
  });

  it("does not send queued answers using a replacement session in first_run mode", async () => {
    let release!: () => void;
    mocks.saveQuestionnaire.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    const user = userEvent.setup();
    renderFlow({ mode: "first_run" });
    await user.click(screen.getByRole("button", { name: "Start setup" }));
    await user.click(screen.getByRole("radio", { name: "Engineer" }));
    await user.click(screen.getByRole("checkbox", { name: /code & test with agents/i }));
    mocks.sessionScope = "replacement-session";
    await act(async () => { release(); });
    expect(mocks.saveQuestionnaire).toHaveBeenCalledTimes(1);
  });

  it("serializes whole-questionnaire snapshots in first_run mode so later answers cannot be overwritten", async () => {
    let releaseFirst!: () => void;
    const persisted: Record<string, unknown>[] = [];
    mocks.saveQuestionnaire.mockImplementationOnce(async (answers) => {
      await new Promise<void>((resolve) => { releaseFirst = resolve; });
      persisted.push(answers);
    }).mockImplementation(async (answers) => { persisted.push(answers); });
    const user = userEvent.setup();
    renderFlow({ mode: "first_run" });
    await user.click(screen.getByRole("button", { name: "Start setup" }));
    await user.click(screen.getByRole("radio", { name: "Engineer" }));
    await user.click(screen.getByRole("checkbox", { name: /code & test with agents/i }));
    await user.click(screen.getByRole("radio", { name: enOnboarding.questions.role.designer }));
    expect(mocks.saveQuestionnaire).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("checkbox", { name: /code & test with agents/i })).toBeChecked();
    await act(async () => { releaseFirst(); });
    await waitFor(() => expect(persisted).toHaveLength(3));
    expect(persisted.at(-1)).toMatchObject({ role: "designer", use_case: ["ship_code"] });
  });

  it("persists each selection once in first_run mode when React checks state updater purity", async () => {
    const user = userEvent.setup();
    render(<StrictMode><I18nProvider locale="en" resources={TEST_RESOURCES}>
      <OnboardingFlow mode="first_run" onComplete={vi.fn()} />
    </I18nProvider></StrictMode>);
    await user.click(screen.getByRole("button", { name: "Start setup" }));
    await user.click(screen.getByRole("radio", { name: "Engineer" }));
    await user.click(screen.getByRole("checkbox", { name: /code & test with agents/i }));
    expect(mocks.saveQuestionnaire).toHaveBeenCalledTimes(2);
  });

  it("starts first_run at Welcome, pre-fills saved answers, and advances to workspace", async () => {
    const user = userEvent.setup();
    mocks.questionnaire = { role: "engineer", use_case: ["ship_code"] };
    const { container } = renderFlow({ mode: "first_run" });

    expect(screen.getByRole("button", { name: "Start setup" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: enOnboarding.welcome.skip_existing })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Start setup" }));

    expect(container.querySelector('[aria-current="step"]')).toHaveTextContent("About you");
    expect(screen.getByRole("radio", { name: "Engineer" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /code & test with agents/i })).toBeChecked();
    await user.click(screen.getByRole("button", { name: /^Continue$/i }));

    expect(screen.getByRole("radio", { name: /Existing/i })).toBeInTheDocument();
  });

  it("allows explicitly skipping About you in first_run mode", async () => {
    const user = userEvent.setup();
    renderFlow({ mode: "first_run" });
    await user.click(screen.getByRole("button", { name: "Start setup" }));

    await user.click(screen.getByRole("button", { name: /^Skip$/i }));

    expect(screen.getByRole("radio", { name: /Existing/i })).toBeInTheDocument();
    expect(mocks.saveQuestionnaire).toHaveBeenCalledWith(expect.objectContaining({
      role_skipped: true,
      use_case_skipped: true,
    }));
  });

  it.each(["back", "rail"])("returns from workspace to About you via %s in first_run mode and keeps answers", async (navigation) => {
    const user = userEvent.setup();
    renderFlow({ mode: "first_run" });
    await user.click(screen.getByRole("button", { name: "Start setup" }));
    await user.click(screen.getByRole("radio", { name: "Engineer" }));
    await user.click(screen.getByRole("button", { name: /^Continue$/i }));

    await user.click(navigation === "back"
      ? screen.getAllByRole("button", { name: "Back" })[0]!
      : screen.getByRole("button", { name: /About you/i }));

    expect(screen.getByRole("radio", { name: "Engineer" })).toBeChecked();
  });

  it("returns to Welcome from About you in first_run mode", async () => {
    const user = userEvent.setup();
    renderFlow({ mode: "first_run" });

    expect(screen.getByRole("button", { name: enOnboarding.welcome.skip_existing })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Start setup" }));
    expect(screen.getByRole("radio", { name: "Engineer" })).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "Back" })[0]!);

    expect(screen.getByRole("button", { name: "Start setup" })).toBeInTheDocument();
  });
});
