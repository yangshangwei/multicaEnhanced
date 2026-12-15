import { act, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithI18n } from "../test/i18n";
import { PageLoading } from "./page-loading";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("leaves the Web fallback untouched and adds no refresh indicator", () => {
  const { container } = renderWithI18n(<><PageLoading><p>Original</p></PageLoading><PageLoading compact /></>);
  expect(container.innerHTML).toBe("<p>Original</p>");
});

it("only reveals the desktop mark after 120 ms and removes it as soon as data arrives", () => {
  vi.stubGlobal("desktopAPI", { pickDirectory: vi.fn() });
  vi.useFakeTimers();
  const { rerender } = renderWithI18n(<PageLoading label="Loading tasks"><p>Original</p></PageLoading>);
  expect(screen.queryByText("Original")).toBeNull();
  act(() => vi.advanceTimersByTime(119));
  expect(screen.queryByRole("status")).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  const status = screen.getByRole("status");
  expect(status).toHaveTextContent("Loading tasks");
  expect(status.querySelector('[data-slot="multica-mark"]')).toBeInTheDocument();
  rerender(<p>Loaded</p>);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByText("Loaded")).toBeVisible();
});

it("cancels the pending reveal on a fast response", () => {
  vi.useFakeTimers();
  const { unmount } = renderWithI18n(<PageLoading desktop />);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps the localized refresh label available without displacing visible text", () => {
  vi.useFakeTimers();
  renderWithI18n(<PageLoading desktop compact />, { locale: "zh-Hans" });
  act(() => vi.advanceTimersByTime(120));
  const indicator = screen.getByRole("status");
  expect(indicator).toHaveAttribute("data-compact", "true");
  expect(indicator.querySelector(".sr-only")).toHaveTextContent("加载中");
  expect(indicator.querySelector('[data-slot="multica-mark"]')).toBeNull();
});
