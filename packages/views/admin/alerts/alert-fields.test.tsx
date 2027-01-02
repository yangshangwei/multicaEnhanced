import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { AdminAlertFields } from "./alert-fields";
import en from "../../locales/en/admin.json";

const state = vi.hoisted(() => ({ searches: [] as string[] }));
vi.mock("@multica/core/admin", async original => ({
  ...await original<typeof import("@multica/core/admin")>(),
  useAdminUsers: (_scope: unknown, { q }: { q?: string }) => {
    if (q && state.searches.at(-1) !== q) state.searches.push(q);
    return { data: { items: q ? [] : [{ id: "alice", name: "Alice", username: "alice" }] } };
  },
}));
afterEach(() => { vi.useRealTimers(); state.searches = []; });
it("debounces committed text, waits for composition and retains the explicit selection", () => {
  vi.useFakeTimers();
  render(<I18nProvider locale="en" resources={{ en: { admin: en } }}>
    <AdminAlertFields scope={{ apiScope: "server", userId: "actor", organizationId: "org" }} action="assign" locked={false} requiresResolution={false} />
  </I18nProvider>);
  const search = screen.getByRole("textbox");
  const owner = screen.getByRole("combobox");
  fireEvent.change(owner, { target: { value: "alice" } });
  for (let i = 1; i <= 8; i++) fireEvent.change(search, { target: { value: "operator".slice(0, i) } });
  expect(state.searches).toEqual([]);
  act(() => vi.advanceTimersByTime(400));
  expect(state.searches).toEqual(["operator"]);
  expect(owner).toHaveValue("alice");
  expect(screen.getByRole("option", { name: /Alice/ })).toBeInTheDocument();
  fireEvent.compositionStart(search);
  fireEvent.change(search, { target: { value: "zhang" } });
  act(() => vi.advanceTimersByTime(400));
  expect(state.searches).toEqual(["operator"]);
  fireEvent.change(search, { target: { value: "张" } });
  fireEvent.compositionEnd(search);
  act(() => vi.advanceTimersByTime(400));
  expect(state.searches).toEqual(["operator", "张"]);
});
