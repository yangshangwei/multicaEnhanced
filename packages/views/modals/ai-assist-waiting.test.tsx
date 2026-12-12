import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@multica/core/i18n/react";
import enModals from "../locales/en/modals.json";
import { AIAssistWaitStatus } from "./ai-assist-waiting";

describe("AIAssistWaitStatus", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("progresses through 0-3s, 3-10s, 10-20s, and 20s+ phases without fake percentages", () => {
    const onReturnManual = vi.fn();
    const onSwitchService = vi.fn();
    render(
      <I18nProvider locale="en" resources={{ en: { modals: enModals } }}>
        <AIAssistWaitStatus
          pending
          label="Preparing draft..."
          providerLabel="Server · gpt-5.6-luna"
          onReturnManual={onReturnManual}
          onSwitchService={onSwitchService}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("Preparing draft...")).toBeInTheDocument();
    expect(screen.getByText("Server · gpt-5.6-luna")).toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();

    act(() => { vi.advanceTimersByTime(3200); });
    expect(screen.getByText(/Waiting for model response \(3\.2s\)/)).toBeInTheDocument();

    act(() => { vi.advanceTimersByTime(7000); });
    expect(screen.getByText(/Model is responding slowly \(10\.2s\)/)).toBeInTheDocument();

    act(() => { vi.advanceTimersByTime(10000); });
    expect(screen.getByText(/Response is taking longer than expected \(20\.2s\)/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Keep waiting" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Switch service" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Return to manual editing" })).toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Switch service" }));
    expect(onSwitchService).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Return to manual editing" }));
    expect(onReturnManual).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Keep waiting" }));
    expect(screen.queryByRole("button", { name: "Keep waiting" })).not.toBeInTheDocument();
  });

  it("hides Switch service when no switch handler is provided", () => {
    render(
      <I18nProvider locale="en" resources={{ en: { modals: enModals } }}>
        <AIAssistWaitStatus pending label="Refining..." />
      </I18nProvider>,
    );
    act(() => { vi.advanceTimersByTime(20500); });
    expect(screen.getByRole("button", { name: "Keep waiting" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Switch service" })).not.toBeInTheDocument();
  });
});
