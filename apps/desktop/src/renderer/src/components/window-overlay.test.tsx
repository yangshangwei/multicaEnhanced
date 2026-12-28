import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@multica/core/i18n/react";
import { RESOURCES } from "@multica/views/locales";
import { useWindowOverlayStore } from "@/stores/window-overlay-store";
import { WindowOverlay } from "./window-overlay";

const mocks = vi.hoisted(() => ({
  changePassword: vi.fn(),
  listWorkspaces: vi.fn(),
  syncPassword: vi.fn(),
  load: vi.fn(),
  resolvePassword: vi.fn(),
  save: vi.fn(),
  clear: vi.fn(),
}));

vi.mock("@multica/core/auth", () => {
  const state = {
    user: { id: "u1", username: "alice", requires_password_change: true },
    status: "password_change_required",
    changePassword: mocks.changePassword,
  };
  return {
    userAuthStatus: () => "authenticated",
    useAuthStore: Object.assign(
      (selector?: (s: typeof state) => unknown) =>
        selector ? selector(state) : state,
      { getState: () => state },
    ),
  };
});

vi.mock("@multica/core/api", () => ({
  ApiError: class ApiError extends Error {},
  api: {
    listWorkspaces: mocks.listWorkspaces,
  },
}));

describe("WindowOverlay password-change credential sync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.changePassword.mockResolvedValue({
      id: "u1",
      username: "alice",
      requires_password_change: false,
    });
    mocks.listWorkspaces.mockResolvedValue([]);
    mocks.syncPassword.mockResolvedValue(undefined);

    Object.defineProperty(window, "desktopAPI", {
      configurable: true,
      value: {
        runtimeConfig: {
          ok: true,
          config: {
            schemaVersion: 1,
            apiUrl: "https://multica.example.com",
            appUrl: "https://app.multica.example.com",
            wsUrl: "wss://multica.example.com/ws",
          },
        },
        loginCredentials: {
          load: mocks.load,
          resolvePassword: mocks.resolvePassword,
          save: mocks.save,
          clear: mocks.clear,
          syncPassword: mocks.syncPassword,
        },
      },
    });
    useWindowOverlayStore.getState().open({ type: "password-change" });
  });

  afterEach(() => {
    useWindowOverlayStore.getState().close();
  });

  it("wires Desktop credentialAdapter so forced password change syncs saved credentials", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider locale="en" resources={{ en: RESOURCES.en }}>
          <WindowOverlay />
        </I18nProvider>
      </QueryClientProvider>,
    );

    // Finish the lazy form import before starting DOM-query deadlines.
    await act(async () => {
      await vi.dynamicImportSettled();
    });

    const currentInput = await screen.findByLabelText("Current password");
    const nextInput = screen.getByLabelText("New password");

    fireEvent.change(currentInput, { target: { value: "temp-pass-1" } });
    fireEvent.change(nextInput, { target: { value: "new-permanent-pass" } });
    fireEvent.click(screen.getByRole("button", { name: "Set a new password" }));

    await waitFor(() =>
      expect(mocks.changePassword).toHaveBeenCalledWith(
        "temp-pass-1",
        "new-permanent-pass",
      ),
    );
    await waitFor(() =>
      expect(mocks.syncPassword).toHaveBeenCalledWith({
        apiUrl: "https://multica.example.com",
        username: "alice",
        password: "new-permanent-pass",
      }),
    );
    await waitFor(() =>
      expect(useWindowOverlayStore.getState().overlay).toBeNull(),
    );
  });
});
