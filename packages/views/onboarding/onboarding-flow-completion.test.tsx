import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithI18n } from "../test/i18n";

const mocks = vi.hoisted(() => ({
  workspace: { id: "new-workspace", slug: "new-workspace", name: "New workspace" },
  runtime: { id: "runtime-1" },
  bootstrapMika: vi.fn(),
  completeOnboarding: vi.fn(),
  saveQuestionnaire: vi.fn(),
  welcome: vi.fn(),
}));

vi.mock("@multica/core/api", () => ({ api: { getSessionScope: () => "session-1" } }));

vi.mock("@multica/core/auth", () => ({
  useAuthStore: Object.assign(
    (select: (state: unknown) => unknown) => select({ user: { id: "user-1", onboarding_questionnaire: {} } }),
    { getState: () => ({ user: { id: "user-1" } }) },
  ),
}));
vi.mock("@multica/core/workspace", () => ({
  useWorkspaceList: () => ({ workspaces: [], ready: true }),
}));
vi.mock("@multica/core/onboarding", async () => ({
  ...await vi.importActual<Record<string, unknown>>("@multica/core/onboarding"),
  useBootstrapMika: () => ({ mutateAsync: mocks.bootstrapMika }),
  completeOnboarding: mocks.completeOnboarding,
  saveQuestionnaire: mocks.saveQuestionnaire,
  useWelcomeStore: { getState: () => ({ set: mocks.welcome }) },
}));
vi.mock("./components/step-shell", () => ({
  StepShell: ({ children, onBack, onStepChange }: {
    children: React.ReactNode;
    onBack?: () => void;
    onStepChange?: (step: string) => void;
  }) => <div>
    {onBack && <button onClick={onBack}>Back</button>}
    {onStepChange && <button onClick={() => onStepChange("about_you")}>Return to About you</button>}
    {children}
  </div>,
}));
vi.mock("./components/onboarding-logout-button", () => ({ OnboardingLogoutButton: () => null }));
// The real questionnaire and navigation are covered by onboarding-flow-mode.test.tsx.
vi.mock("./steps/step-about-you", () => ({
  StepAboutYou: ({ onAdvance, onChange }: { onAdvance: () => void; onChange: (patch: { role: "engineer"; use_case: ["ship_code"] }) => void }) => (
    <button onClick={() => { onChange({ role: "engineer", use_case: ["ship_code"] }); onAdvance(); }}>Continue questionnaire</button>
  ),
}));
vi.mock("./steps/step-workspace", () => ({
  StepWorkspace: ({ onCreated }: { onCreated: (workspace: unknown) => void }) => (
    <button onClick={() => onCreated(mocks.workspace)}>Create workspace</button>
  ),
}));
vi.mock("./steps/step-runtime-connect", () => ({
  StepRuntimeConnect: ({ onNext }: { onNext: (runtime: unknown) => void }) => (
    <>
      <button onClick={() => onNext(mocks.runtime)}>Use runtime</button>
      <button onClick={() => onNext(null)}>Skip runtime</button>
    </>
  ),
}));

import { OnboardingFlow } from "./onboarding-flow";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.bootstrapMika.mockResolvedValue({ chatSession: { id: "mika-chat" } });
  mocks.completeOnboarding.mockResolvedValue(undefined);
  mocks.saveQuestionnaire.mockResolvedValue(undefined);
});

describe("first-run onboarding completion", () => {
  it.each(["Use runtime", "Skip runtime"])("waits for the latest questionnaire before completing through %s", async (choice) => {
    let release!: () => void;
    mocks.saveQuestionnaire.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    const user = userEvent.setup();
    const onComplete = vi.fn();
    renderWithI18n(<OnboardingFlow mode="first_run" onComplete={onComplete} />);
    await user.click(screen.getByRole("button", { name: /Start setup/ }));
    await user.click(screen.getByRole("button", { name: "Continue questionnaire" }));
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
    await user.click(screen.getByRole("button", { name: choice }));
    expect(mocks.completeOnboarding).not.toHaveBeenCalled();
    expect(mocks.saveQuestionnaire).toHaveBeenCalledTimes(1);
    await act(async () => { release(); });
    await waitFor(() => expect(onComplete).toHaveBeenCalled());
    expect(mocks.saveQuestionnaire).toHaveBeenLastCalledWith(expect.objectContaining({ role: "engineer", use_case: ["ship_code"] }));
    expect(mocks.saveQuestionnaire.mock.invocationCallOrder.at(-1)).toBeLessThan(mocks.completeOnboarding.mock.invocationCallOrder[0]!);
  });

  it("keeps runtime-skip completion available for retry when the final questionnaire save fails", async () => {
    const user = userEvent.setup();
    const onComplete = vi.fn();
    renderWithI18n(<OnboardingFlow mode="first_run" onComplete={onComplete} />);
    await user.click(screen.getByRole("button", { name: /Start setup/ }));
    await user.click(screen.getByRole("button", { name: "Continue questionnaire" }));
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
    mocks.saveQuestionnaire.mockRejectedValueOnce(new Error("Questionnaire unavailable"));
    await user.click(screen.getByRole("button", { name: "Skip runtime" }));
    expect(mocks.completeOnboarding).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Skip runtime" }));
    await waitFor(() => expect(onComplete).toHaveBeenCalled());
    expect(mocks.saveQuestionnaire).toHaveBeenLastCalledWith(expect.objectContaining({ role: "engineer", use_case: ["ship_code"] }));
    expect(mocks.completeOnboarding).toHaveBeenCalledTimes(1);
  });

  it.each([
    { locale: "en", language: "en", title: "Getting started with 小阿孚" },
    { locale: "zh-Hans", language: "zh", title: "开始使用小阿孚" },
  ] as const)("keeps the assistant available and lands on Projects after connecting a runtime ($locale)", async ({ locale, language, title }) => {
    const user = userEvent.setup();
    const onComplete = vi.fn();
    renderWithI18n(<OnboardingFlow mode="first_run" onComplete={onComplete} />, { locale });

    await user.click(screen.getByRole("button", { name: /Start setup|开始设置/ }));
    await user.click(screen.getByRole("button", { name: "Continue questionnaire" }));
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
    await user.click(screen.getByRole("button", { name: "Use runtime" }));

    await waitFor(() => expect(onComplete).toHaveBeenCalledWith(mocks.workspace, { kind: "projects" }));
    expect(mocks.bootstrapMika).toHaveBeenCalledWith(expect.objectContaining({ runtimeId: "runtime-1", workspaceSlug: "new-workspace", language, title }));
    expect(mocks.completeOnboarding).toHaveBeenCalledWith("full", "new-workspace");
  });

  it("lands on Projects when the runtime is skipped", async () => {
    const user = userEvent.setup();
    const onComplete = vi.fn();
    renderWithI18n(<OnboardingFlow mode="first_run" onComplete={onComplete} />);

    await user.click(screen.getByRole("button", { name: /Start setup|开始设置/ }));
    await user.click(screen.getByRole("button", { name: "Continue questionnaire" }));
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
    await user.click(screen.getByRole("button", { name: "Skip runtime" }));

    await waitFor(() => expect(onComplete).toHaveBeenCalledWith(mocks.workspace, { kind: "projects" }));
    expect(mocks.bootstrapMika).not.toHaveBeenCalled();
    expect(mocks.completeOnboarding).toHaveBeenCalledWith("runtime_skipped", "new-workspace");
    expect(mocks.welcome).toHaveBeenCalledWith({ workspaceId: "new-workspace", choice: "skip" });
  });
});

describe("new workspace 1-step completion", () => {
  it("lands directly on Issues after creation without questionnaire, runtime, or welcome side effects", async () => {
    const user = userEvent.setup();
    const onComplete = vi.fn();
    renderWithI18n(<OnboardingFlow mode="new_workspace" onComplete={onComplete} />);

    expect(screen.queryByRole("button", { name: /Start setup/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue questionnaire" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Create workspace" }));

    expect(onComplete).toHaveBeenCalledWith(mocks.workspace, { kind: "issues" });
    expect(mocks.saveQuestionnaire).not.toHaveBeenCalled();
    expect(mocks.bootstrapMika).not.toHaveBeenCalled();
    expect(mocks.completeOnboarding).not.toHaveBeenCalled();
    expect(mocks.welcome).not.toHaveBeenCalled();
  });
});
