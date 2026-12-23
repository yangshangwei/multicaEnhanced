import { useState } from "react";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@multica/core/types";
import { useAuthStore } from "@multica/core/auth";
import { renderWithI18n } from "../test/i18n";

const mocks = vi.hoisted(() => ({
  updateMe: vi.fn(), getMe: vi.fn(), session: "session-1", path: "/account", notices: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@multica/core/api", async (importOriginal) => {
  const client = {
    updateMe: mocks.updateMe, getMe: mocks.getMe,
    getBaseUrl: () => "https://api.example.com", getSessionScope: () => mocks.session,
  };
  return { ...await importOriginal<typeof import("@multica/core/api")>(), api: client, getApi: () => client };
});
vi.mock("@multica/core/auth", async () => {
  const { create } = await import("zustand");
  return { useAuthStore: create<{ user: User | null; status: string; setUser: (user: User) => void }>((set) => ({
    user: null, status: "authenticated", setUser: (user) => set({ user }),
  })) };
});
vi.mock("../navigation", async (importOriginal) => ({
  ...await importOriginal<typeof import("../navigation")>(),
  useNavigation: () => ({ pathname: mocks.path, searchParams: new URLSearchParams(), hash: "" }),
}));
vi.mock("sonner", () => ({ toast: mocks.notices }));
// General preferences, notifications, tokens, and workspace settings tabs have their own dedicated test suites.
vi.mock("../settings/components/personal-preferences", () => ({ PersonalPreferences: () => <p>General personal preferences</p> }));
vi.mock("../settings/components/notifications-tab", () => ({ NotificationsTab: () => <p>Account notifications settings</p> }));
vi.mock("../settings/components/tokens-tab", () => ({ TokensTab: () => <p>Account API tokens settings</p> }));
vi.mock("../settings/components/workspace-tab", () => ({ WorkspaceTab: () => <p>Workspace general settings</p> }));
vi.mock("../settings/components/members-tab", () => ({ MembersTab: () => <p>Workspace members settings</p> }));
vi.mock("../settings/components/integrations-tab", () => ({
  IntegrationsTab: ({ selectedProvider, onSelectProvider }: { selectedProvider?: string | null; onSelectProvider?: (p: string | null) => void }) => (
    <div>
      <p>{selectedProvider ? `Integration detail: ${selectedProvider}` : "Workspace integrations catalog"}</p>
      {!selectedProvider && <button type="button" onClick={() => onSelectProvider?.("github")}>Open GitHub</button>}
    </div>
  ),
}));
vi.mock("@multica/core/hooks/use-file-upload", () => ({ useFileUpload: () => ({ upload: async () => ({ link: "/avatar.png" }) }) }));
// Keep actual crop Dialog and upload control; canvas geometry has canonical pure tests.
vi.mock("../common/avatar-crop", () => ({
  AVATAR_OUTPUT_SIZE: 256,
  pickOutputType: () => ({ type: "image/png", quality: 1 }),
  getCroppedAvatarBlob: async () => new Blob(["image"], { type: "image/png" }),
  blobToAvatarFile: () => new File(["image"], "avatar.png", { type: "image/png" }),
}));
vi.mock("react-easy-crop", async () => {
  const { useEffect, useRef } = await import("react");
  function TestCropper({ onCropComplete }: { onCropComplete: (area: object, pixels: object) => void }) {
    const complete = useRef(onCropComplete);
    useEffect(() => { complete.current({}, { x: 0, y: 0, width: 10, height: 10 }); }, []);
    return null;
  }
  return { default: TestCropper };
});

import { PersonalSettingsPanel, type PersonalSettingsExtraTab, type PersonalSettingsSection } from "./personal-settings-panel";

const account: User = {
  id: "user-1", name: "Alex", email: "alex@example.com", avatar_url: null,
  profile_description: "Original profile", timezone: null, language: "en",
  onboarded_at: null, onboarding_questionnaire: {}, starter_content_state: null,
  created_at: "2026-10-14T00:00:00Z", updated_at: "2026-10-14T00:00:00Z",
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, resolve, reject };
}

function Harness({
  initial = "profile",
  appearance = false,
  extraTabs,
  workspaceScope,
}: {
  initial?: PersonalSettingsSection;
  appearance?: boolean;
  extraTabs?: readonly PersonalSettingsExtraTab[];
  workspaceScope?: { id: string; slug: string } | null;
}) {
  const [section, setSection] = useState<PersonalSettingsSection | null>(initial);
  return <>
    <button onClick={() => setSection("profile")}>Open profile</button>
    <PersonalSettingsPanel
      section={section}
      onClose={() => setSection(null)}
      appearanceSlot={appearance ? <p>Native appearance controls</p> : undefined}
      extraTabs={extraTabs}
      workspaceScope={workspaceScope}
    />
  </>;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session = "session-1";
  mocks.path = "/account";
  URL.createObjectURL = vi.fn(() => "blob:avatar");
  URL.revokeObjectURL = vi.fn();
  useAuthStore.setState({ user: account, status: "authenticated" });
  mocks.updateMe.mockImplementation(async (patch: Partial<User>) => ({ ...account, ...patch }));
  mocks.getMe.mockResolvedValue(account);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("PersonalSettingsPanel", () => {
  it("opens the requested personal section without a workspace provider and exposes only injected appearance", async () => {
    renderWithI18n(<Harness initial="preferences" />);
    expect(await screen.findByRole("dialog", { name: "Personal settings" })).toBeVisible();
    expect(screen.getByRole("tab", { name: "Preferences" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("General personal preferences")).toBeVisible();
    expect(screen.queryByRole("tab", { name: "Appearance" })).not.toBeInTheDocument();
    expect(mocks.getMe).not.toHaveBeenCalled();
    cleanup();
    renderWithI18n(<Harness initial="preferences" appearance />);
    fireEvent.click(screen.getByRole("tab", { name: "Appearance" }));
    expect(await screen.findByText("Native appearance controls")).toBeVisible();
  });

  it("flushes a final keystroke before changing section and leaves a failed draft in place", async () => {
    const user = userEvent.setup();
    const pending = deferred<User>();
    mocks.updateMe.mockReturnValueOnce(pending.promise);
    renderWithI18n(<Harness />);
    const name = await screen.findByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Last keystroke" } });
    fireEvent.click(screen.getByRole("tab", { name: "Preferences" }));
    expect(mocks.updateMe).toHaveBeenCalledWith({ name: "Last keystroke", profile_description: "Original profile" });
    expect(name).toBeDisabled();
    await act(async () => pending.reject(new Error("offline")));
    expect(name).toHaveValue("Last keystroke");
    expect(screen.getByRole("tab", { name: "Profile" })).toHaveAttribute("aria-selected", "true");
    await user.click(screen.getByRole("button", { name: "Retry save" }));
    await waitFor(() => expect(screen.getByRole("tab", { name: "Preferences" })).toHaveAttribute("aria-selected", "true"));
    expect(screen.getByRole("tab", { name: "Preferences" })).toHaveFocus();
    expect(mocks.updateMe).toHaveBeenCalledTimes(2);
  });

  it("moves focus from an explicit discard action to the requested section before removing recovery controls", async () => {
    const user = userEvent.setup();
    renderWithI18n(<Harness />);
    fireEvent.change(await screen.findByRole("textbox", { name: "Name" }), { target: { value: "" } });
    await user.click(screen.getByRole("tab", { name: "Shortcuts" }));
    await user.click(await screen.findByRole("button", { name: "Discard unsaved changes" }));
    const shortcuts = screen.getByRole("tab", { name: "Shortcuts" });
    expect(shortcuts).toHaveAttribute("aria-selected", "true");
    expect(shortcuts).toHaveFocus();
    expect(mocks.updateMe).not.toHaveBeenCalled();
  });

  it("retains invalid drafts on Escape and only discards through the explicit action", async () => {
    const user = userEvent.setup();
    renderWithI18n(<Harness />);
    const name = await screen.findByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "" } });
    name.focus();
    await user.keyboard("{Escape}");
    expect(await screen.findByRole("button", { name: "Discard unsaved changes" })).toBeVisible();
    expect(name).toHaveValue("");
    expect(mocks.updateMe).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Discard unsaved changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Personal settings" })).not.toBeInTheDocument());
  });

  it("keeps an unresolved result visible across close/reopen and reconciles before accepting another edit", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const pending = deferred<User>();
    const refresh = deferred<User>();
    mocks.updateMe.mockReturnValueOnce(pending.promise);
    mocks.getMe.mockReturnValueOnce(refresh.promise);
    renderWithI18n(<Harness />);
    const name = await screen.findByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Unconfirmed name" } });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(mocks.updateMe).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(10_000));
    await user.click(screen.getByRole("button", { name: "Continue waiting" }));
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    act(() => vi.advanceTimersByTime(10_000));
    fireEvent.click(screen.getByRole("button", { name: "Close (save result unconfirmed)" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Personal settings" })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Open profile" }));
    expect(await screen.findByText("An earlier save is still pending. You can edit your draft after its result is confirmed.")).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Name" })).not.toBeInTheDocument();
    expect(mocks.getMe).not.toHaveBeenCalled();
    await act(async () => pending.resolve({ ...account, name: "Unconfirmed name" }));
    await waitFor(() => expect(mocks.getMe).toHaveBeenCalledOnce());
    expect(screen.queryByRole("textbox", { name: "Name" })).not.toBeInTheDocument();
    await act(async () => refresh.reject(new Error("Read unavailable")));
    mocks.getMe.mockResolvedValueOnce({ ...account, name: "Authoritative name" });
    await user.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("Authoritative name");
    expect(screen.getByRole("tab", { name: "Profile" })).toHaveFocus();
  });

  it("closes old content immediately on session replacement and rejects the old completion", async () => {
    const pending = deferred<User>();
    mocks.updateMe.mockReturnValueOnce(pending.promise);
    const rendered = renderWithI18n(<Harness />);
    fireEvent.change(await screen.findByRole("textbox", { name: "Name" }), { target: { value: "Old draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    mocks.session = "session-2";
    act(() => useAuthStore.setState({ user: { ...account, name: "New session" } }));
    rendered.rerender(<Harness />);
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Name" })).not.toBeInTheDocument());
    await act(async () => pending.resolve({ ...account, name: "Old draft" }));
    expect(useAuthStore.getState().user?.name).toBe("New session");
    expect(mocks.notices.success).not.toHaveBeenCalled();
    expect(mocks.notices.error).not.toHaveBeenCalled();
  });

  it("does not replace a newer personal preference while reconciling an earlier unconfirmed profile save", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const pending = deferred<User>();
    const refresh = deferred<User>();
    const latestRefresh = deferred<User>();
    mocks.updateMe.mockReturnValueOnce(pending.promise);
    mocks.getMe.mockReturnValueOnce(refresh.promise).mockReturnValueOnce(latestRefresh.promise);
    renderWithI18n(<Harness />);
    fireEvent.change(await screen.findByRole("textbox", { name: "Name" }), { target: { value: "Unconfirmed name" } });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    act(() => vi.advanceTimersByTime(10_000));
    fireEvent.click(screen.getByRole("button", { name: "Close (save result unconfirmed)" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Personal settings" })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Open profile" }));
    await act(async () => pending.resolve({ ...account, name: "Unconfirmed name" }));
    await waitFor(() => expect(mocks.getMe).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("tab", { name: "Preferences" }));
    // The General controls publish a successfully saved timezone into this
    // same account store; the delayed read below predates that save.
    act(() => useAuthStore.getState().setUser({ ...account, name: "Unconfirmed name", timezone: "Asia/Tokyo" }));
    await act(async () => refresh.resolve({ ...account, name: "Unconfirmed name", timezone: null }));
    expect(useAuthStore.getState().user?.timezone).toBe("Asia/Tokyo");
    await waitFor(() => expect(mocks.getMe).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("tab", { name: "Profile" }));
    expect(screen.queryByRole("textbox", { name: "Name" })).not.toBeInTheDocument();
    await act(async () => latestRefresh.resolve({ ...account, name: "Unconfirmed name", timezone: "Asia/Tokyo" }));
    expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("Unconfirmed name");
    expect(useAuthStore.getState().user?.timezone).toBe("Asia/Tokyo");
  });

  it("lets shortcut recording consume Escape before dismissing the panel", async () => {
    const user = userEvent.setup();
    renderWithI18n(<Harness initial="shortcuts" />);
    const recorder = await screen.findByRole("button", { name: "Change shortcut for Open search" });
    await user.click(recorder);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Personal settings" })).toBeVisible();
    expect(recorder).toHaveAttribute("aria-pressed", "false");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Personal settings" })).not.toBeInTheDocument());
  });

  it("keeps avatar crop confirmation and pending upload ahead of parent dismissal", async () => {
    const user = userEvent.setup();
    const pending = deferred<User>();
    mocks.updateMe.mockReturnValueOnce(pending.promise);
    renderWithI18n(<Harness />);
    await screen.findByRole("textbox", { name: "Name" });
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    if (!fileInput) throw new Error("Avatar input missing");
    fireEvent.change(fileInput, { target: { files: [new File(["image"], "avatar.png", { type: "image/png" })] } });
    expect(await screen.findByRole("dialog", { name: "Edit avatar" })).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit avatar" })).not.toBeInTheDocument());
    expect(screen.getByRole("dialog", { name: "Personal settings" })).toBeVisible();
    fireEvent.change(fileInput, { target: { files: [new File(["image"], "avatar.png", { type: "image/png" })] } });
    await user.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.updateMe).toHaveBeenCalledWith({ avatar_url: "/avatar.png" }));
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Edit avatar" })).toBeVisible();
    expect(document.querySelectorAll('[data-slot="dialog-content"][data-open]')).toHaveLength(2);
    await act(async () => pending.resolve({ ...account, avatar_url: "/avatar.png" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit avatar" })).not.toBeInTheDocument());
    expect(screen.getByRole("dialog", { name: "Personal settings" })).toBeVisible();
  });

  it("exposes account notifications and API tokens lazily without a workspace provider", async () => {
    const user = userEvent.setup();
    renderWithI18n(<Harness initial="preferences" />);
    expect(await screen.findByRole("dialog", { name: "Personal settings" })).toBeVisible();
    expect(screen.queryByText("Account notifications settings")).not.toBeInTheDocument();
    expect(screen.queryByText("Account API tokens settings")).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Notifications" }));
    expect(await screen.findByText("Account notifications settings")).toBeVisible();

    await user.click(screen.getByRole("tab", { name: "API Tokens" }));
    expect(await screen.findByText("Account API tokens settings")).toBeVisible();
  });

  it("renders injected desktop machine-level extraTabs lazily on selection and preserves profile leave guard", async () => {
    const user = userEvent.setup();
    const renderDaemon = vi.fn(() => <p>Desktop daemon settings</p>);
    const renderServer = vi.fn(() => <p>Desktop server settings</p>);
    const extraTabs: PersonalSettingsExtraTab[] = [
      { value: "appearance", label: "Appearance", content: () => <p>Desktop appearance settings</p> },
      { value: "daemon", label: "Daemon", content: renderDaemon },
      { value: "server", label: "Server", content: renderServer },
    ];
    renderWithI18n(<Harness initial="profile" extraTabs={extraTabs} />);
    const name = await screen.findByRole("textbox", { name: "Name" });
    expect(renderDaemon).not.toHaveBeenCalled();
    expect(renderServer).not.toHaveBeenCalled();

    // Unsaved profile edit is flushed before switching to an injected Desktop tab.
    fireEvent.change(name, { target: { value: "Edited before daemon" } });
    await user.click(screen.getByRole("tab", { name: "Daemon" }));
    await waitFor(() =>
      expect(mocks.updateMe).toHaveBeenCalledWith({
        name: "Edited before daemon",
        profile_description: "Original profile",
      }),
    );
    expect(await screen.findByText("Desktop daemon settings")).toBeVisible();
    expect(renderDaemon).toHaveBeenCalled();
    expect(renderServer).not.toHaveBeenCalled();

    await user.click(screen.getByRole("tab", { name: "Server" }));
    expect(await screen.findByText("Desktop server settings")).toBeVisible();
    expect(renderServer).toHaveBeenCalled();
  });

  it("still enforces the profile leave guard after falling back from a removed extra tab", async () => {
    const user = userEvent.setup();
    const daemonTab: PersonalSettingsExtraTab = {
      value: "daemon",
      label: "Daemon",
      content: () => <p>Desktop daemon settings</p>,
    };
    const view = renderWithI18n(<Harness initial="profile" extraTabs={[daemonTab]} />);
    await user.click(await screen.findByRole("tab", { name: "Daemon" }));
    expect(await screen.findByText("Desktop daemon settings")).toBeVisible();

    // Removing the active extra tab falls back to Profile; edits there must still flush on leave.
    view.rerender(<Harness initial="profile" extraTabs={[]} />);
    const name = await screen.findByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Edited after fallback" } });
    await user.click(screen.getByRole("tab", { name: "Notifications" }));
    await waitFor(() =>
      expect(mocks.updateMe).toHaveBeenCalledWith({
        name: "Edited after fallback",
        profile_description: "Original profile",
      }),
    );
    expect(await screen.findByText("Account notifications settings")).toBeVisible();
  });

  it("groups account and desktop tabs in a vertical navigation rail on desktop", async () => {
    renderWithI18n(<Harness initial="preferences" />);
    const tablist = await screen.findByRole("tablist", { name: "Settings sections" });
    expect(tablist).toHaveAttribute("aria-orientation", "vertical");
    expect(screen.getByRole("group", { name: "Account" })).toBeVisible();
    expect(screen.queryByRole("group", { name: "Desktop app" })).not.toBeInTheDocument();

    cleanup();
    const extraTabs: PersonalSettingsExtraTab[] = [
      { value: "appearance", label: "Appearance", content: () => <p>Desktop appearance settings</p> },
      { value: "daemon", label: "Daemon", content: () => <p>Desktop daemon settings</p> },
    ];
    renderWithI18n(<Harness initial="preferences" extraTabs={extraTabs} />);
    expect(await screen.findByRole("group", { name: "Account" })).toBeVisible();
    const desktopGroup = screen.getByRole("group", { name: "Desktop app" });
    expect(desktopGroup).toBeVisible();
    expect(desktopGroup).toContainElement(screen.getByRole("tab", { name: "Appearance" }));
    expect(desktopGroup).toContainElement(screen.getByRole("tab", { name: "Daemon" }));
  });

  it("renders all five settings groups when a workspace scope is active and lazily mounts workspace tabs", async () => {
    const user = userEvent.setup();
    const extraTabs: PersonalSettingsExtraTab[] = [
      { value: "appearance", label: "Appearance", content: () => <p>Desktop appearance settings</p> },
      { value: "behavior", label: "Behavior", content: () => <p>Desktop behavior settings</p> },
    ];
    renderWithI18n(
      <Harness
        initial="profile"
        extraTabs={extraTabs}
        workspaceScope={{ id: "ws-1", slug: "acme" }}
      />,
    );

    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeVisible();
    expect(screen.getByRole("group", { name: "Account" })).toBeVisible();
    expect(screen.getByRole("group", { name: "Workspace" })).toBeVisible();
    expect(screen.getByRole("group", { name: "Issues" })).toBeVisible();
    expect(screen.getByRole("group", { name: "Connections" })).toBeVisible();
    const desktopGroup = screen.getByRole("group", { name: "Desktop app" });
    expect(desktopGroup).toBeVisible();
    expect(desktopGroup).toContainElement(screen.getByRole("tab", { name: "Behavior" }));
    expect(screen.queryByText("Workspace members settings")).not.toBeInTheDocument();

    // Unsaved profile edits still flush before navigating to a workspace tab.
    fireEvent.change(await screen.findByRole("textbox", { name: "Name" }), { target: { value: "Before members" } });
    await user.click(screen.getByRole("tab", { name: "Members" }));
    await waitFor(() =>
      expect(mocks.updateMe).toHaveBeenCalledWith({
        name: "Before members",
        profile_description: "Original profile",
      }),
    );
    expect(await screen.findByText("Workspace members settings")).toBeVisible();

    // Embedded integrations keeps provider navigation inside the modal and resets on re-clicking Integrations.
    await user.click(screen.getByRole("tab", { name: "Integrations" }));
    expect(await screen.findByText("Workspace integrations catalog")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Open GitHub" }));
    expect(await screen.findByText("Integration detail: github")).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "Integrations" }));
    expect(await screen.findByText("Workspace integrations catalog")).toBeVisible();
  });

  it("closes on a complete route change without starting a workspace navigation", async () => {
    const rendered = renderWithI18n(<Harness />);
    expect(await screen.findByRole("textbox", { name: "Name" })).toBeVisible();
    mocks.path = "/account?view=other";
    rendered.rerender(<Harness />);
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Name" })).not.toBeInTheDocument());
    expect(mocks.updateMe).not.toHaveBeenCalled();
  });

  it("includes sidebar navigation preferences inside the Preferences section", async () => {
    renderWithI18n(<Harness initial="preferences" />);
    expect(await screen.findByText("Navigation")).toBeVisible();
    expect(screen.getByRole("button", { name: "Customize navigation" })).toBeVisible();
  });
});
