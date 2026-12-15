import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@multica/core/i18n/react";
import { RESOURCES } from "@multica/views/locales";
import { AIServicesSettingsTab } from "./ai-services-settings-tab";

const getPolicy = vi.hoisted(() => vi.fn());
vi.mock("@multica/core/api", async (original) => ({
  ...await original<typeof import("@multica/core/api")>(),
  api: { getAIAssistPolicy: getPolicy },
}));
vi.mock("@multica/core/hooks", async (original) => ({
  ...await original<typeof import("@multica/core/hooks")>(),
  useWorkspaceId: () => "workspace",
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("waits for workspace policy and retries a failed read before showing the saved mode", async () => {
  vi.stubGlobal("desktopAPI", { aiAssist: {
    getState: async () => ({ mode: "local", providers: [], featureAssignments: {} }),
    getHealth: async () => ({ providers: {} }),
    onStateChange: () => () => {},
    onHealthChange: () => () => {},
  } });
  getPolicy.mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValue({
    server_enabled: false,
    policy: { allow_local_models: true, allow_external_models: false, allowed_external_hosts: [] },
  });
  render(<I18nProvider locale="en" resources={RESOURCES}><AIServicesSettingsTab /></I18nProvider>);
  expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  const radios = await screen.findAllByRole("radio");
  expect(radios[1]).toHaveAttribute("aria-checked", "true");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
