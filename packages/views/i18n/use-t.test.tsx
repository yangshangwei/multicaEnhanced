// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import type { NamespaceLoader } from "@multica/core/i18n";
import { CORE_RESOURCES } from "../locales/core-resources";
import { RESOURCES } from "../locales";
import { useT } from "./use-t";

afterEach(cleanup);

function LazySettingsView() {
  const { t, ready } = useT("settings");
  const { t: tInbox } = useT("inbox");
  const reasons = tInbox(($) => $.actionable.reasons, {
    returnObjects: true,
  }) as Record<string, string>;

  return (
    <div>
      <span data-testid="ready">{String(ready)}</span>
      <span data-testid="title">{t(($) => $.shortcuts.title)}</span>
      <span data-testid="reason-keys">{Object.keys(reasons).length}</span>
    </div>
  );
}

describe("useT lazy namespace loading", () => {
  it("suppresses raw dotted key flash while a lazy namespace is pending, then renders translations", async () => {
    const resolvers = new Map<string, (bundle: Record<string, unknown>) => void>();
    const namespaceLoader = vi.fn<NamespaceLoader>(
      (_locale, ns) =>
        new Promise((resolve) => {
          resolvers.set(ns, resolve);
        }),
    );

    render(
      <I18nProvider
        locale="en"
        resources={{ en: CORE_RESOURCES.en }}
        namespaceLoader={namespaceLoader}
      >
        <LazySettingsView />
      </I18nProvider>,
    );

    // While pending: no raw key like "shortcuts.title" flashes and returnObjects
    // resolves to an empty object safely.
    expect(screen.getByTestId("ready").textContent).toBe("false");
    expect(screen.getByTestId("title").textContent).toBe("");
    expect(screen.getByTestId("reason-keys").textContent).toBe("0");

    await waitFor(() => {
      expect(resolvers.has("settings")).toBe(true);
      expect(resolvers.has("inbox")).toBe(true);
    });

    resolvers.get("settings")!(RESOURCES.en.settings!);
    resolvers.get("inbox")!(RESOURCES.en.inbox!);

    await waitFor(() => {
      expect(screen.getByTestId("ready").textContent).toBe("true");
      expect(screen.getByTestId("title").textContent).toBe(
        (RESOURCES.en.settings as { shortcuts: { title: string } }).shortcuts
          .title,
      );
      expect(
        Number(screen.getByTestId("reason-keys").textContent),
      ).toBeGreaterThan(0);
    });
  });

  it("renders synchronously when full RESOURCES are provided without a namespaceLoader", () => {
    render(
      <I18nProvider locale="en" resources={RESOURCES}>
        <LazySettingsView />
      </I18nProvider>,
    );

    expect(screen.getByTestId("ready").textContent).toBe("true");
    expect(screen.getByTestId("title").textContent).toBe(
      (RESOURCES.en.settings as { shortcuts: { title: string } }).shortcuts
        .title,
    );
  });

  it("honors defaultValue while pending and updates translations after en -> zh-Hans switch", async () => {
    const resolvers = new Map<string, (bundle: Record<string, unknown>) => void>();
    const namespaceLoader = vi.fn<NamespaceLoader>(
      (locale, ns) =>
        new Promise((resolve) => {
          resolvers.set(`${locale}:${ns}`, resolve);
        }),
    );

    function DefaultValueView() {
      const { t, ready } = useT("settings");
      return (
        <div>
          <span data-testid="ready">{String(ready)}</span>
          <span data-testid="fallback-obj">
            {t(($) => $.shortcuts.title, { defaultValue: "Fallback Title" })}
          </span>
        </div>
      );
    }

    const { rerender } = render(
      <I18nProvider
        locale="en"
        resources={{ en: CORE_RESOURCES.en }}
        namespaceLoader={namespaceLoader}
      >
        <DefaultValueView />
      </I18nProvider>,
    );

    expect(screen.getByTestId("ready").textContent).toBe("false");
    expect(screen.getByTestId("fallback-obj").textContent).toBe(
      "Fallback Title",
    );

    await waitFor(() => {
      expect(resolvers.has("en:settings")).toBe(true);
    });
    resolvers.get("en:settings")!(RESOURCES.en.settings!);

    await waitFor(() => {
      expect(screen.getByTestId("ready").textContent).toBe("true");
      expect(screen.getByTestId("fallback-obj").textContent).toBe(
        (RESOURCES.en.settings as { shortcuts: { title: string } }).shortcuts
          .title,
      );
    });

    rerender(
      <I18nProvider
        locale="zh-Hans"
        resources={{ "zh-Hans": CORE_RESOURCES["zh-Hans"] }}
        namespaceLoader={namespaceLoader}
      >
        <DefaultValueView />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(resolvers.has("zh-Hans:settings")).toBe(true);
    });
    resolvers.get("zh-Hans:settings")!(RESOURCES["zh-Hans"].settings!);

    await waitFor(() => {
      expect(screen.getByTestId("fallback-obj").textContent).toBe(
        (RESOURCES["zh-Hans"].settings as { shortcuts: { title: string } })
          .shortcuts.title,
      );
    });
  });
});
