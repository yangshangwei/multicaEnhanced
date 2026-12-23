// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTranslation } from "react-i18next";
import { I18nProvider, usePreloadI18nNamespaces } from "./provider";
import type { LocaleResources, NamespaceLoader } from "./types";

afterEach(cleanup);

function DialogTitle() {
  const { t } = useTranslation("settings");
  return <span>{t("shortcuts.reset_confirm.title")}</span>;
}

function CommonAndSettings() {
  const { t: tCommon } = useTranslation("common");
  const { t: tSettings, ready } = useTranslation("settings");
  return (
    <div>
      <span data-testid="common">{tCommon("save")}</span>
      <span data-testid="settings-ready">{String(ready)}</span>
      <span data-testid="settings">
        {ready ? tSettings("shortcuts.title") : ""}
      </span>
    </div>
  );
}

describe("I18nProvider", () => {
  it("rebuilds its i18n instance when resources change", async () => {
    const initialResources: Record<string, LocaleResources> = {
      en: { settings: { shortcuts: { title: "Keyboard Shortcuts" } } },
    };
    const updatedResources: Record<string, LocaleResources> = {
      en: {
        settings: {
          shortcuts: {
            title: "Keyboard Shortcuts",
            reset_confirm: { title: "Restore all shortcut defaults?" },
          },
        },
      },
    };

    const { rerender } = render(
      <I18nProvider locale="en" resources={initialResources}>
        <DialogTitle />
      </I18nProvider>,
    );
    expect(screen.queryByText("shortcuts.reset_confirm.title")).not.toBeNull();

    rerender(
      <I18nProvider locale="en" resources={updatedResources}>
        <DialogTitle />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(
        screen.queryByText("Restore all shortcut defaults?"),
      ).not.toBeNull();
    });
  });

  it("loads missing namespaces on demand via namespaceLoader while keeping core namespaces synchronous", async () => {
    let resolveSettings!: (bundle: Record<string, unknown>) => void;
    const namespaceLoader = vi.fn<NamespaceLoader>(
      () =>
        new Promise((resolve) => {
          resolveSettings = resolve;
        }),
    );

    const coreResources: Record<string, LocaleResources> = {
      en: { common: { save: "Save" } },
    };

    render(
      <I18nProvider
        locale="en"
        resources={coreResources}
        namespaceLoader={namespaceLoader}
      >
        <CommonAndSettings />
      </I18nProvider>,
    );

    // Core namespace is immediately available without calling namespaceLoader.
    expect(screen.getByTestId("common").textContent).toBe("Save");
    expect(screen.getByTestId("settings-ready").textContent).toBe("false");

    await waitFor(() => {
      expect(namespaceLoader).toHaveBeenCalledWith("en", "settings");
    });
    expect(namespaceLoader).not.toHaveBeenCalledWith("en", "common");

    resolveSettings({ shortcuts: { title: "Keyboard Shortcuts" } });

    await waitFor(() => {
      expect(screen.getByTestId("settings-ready").textContent).toBe("true");
      expect(screen.getByTestId("settings").textContent).toBe(
        "Keyboard Shortcuts",
      );
    });
  });

  it("does not double-fetch English fallback chunks for zh-Hans when only zh-Hans is bundled", async () => {
    const namespaceLoader = vi.fn<NamespaceLoader>(async (locale, ns) => {
      if (locale === "zh-Hans" && ns === "settings") {
        return { shortcuts: { title: "快捷键" } };
      }
      return {};
    });

    render(
      <I18nProvider
        locale="zh-Hans"
        resources={{ "zh-Hans": { common: { save: "保存" } } }}
        namespaceLoader={namespaceLoader}
      >
        <CommonAndSettings />
      </I18nProvider>,
    );

    expect(screen.getByTestId("common").textContent).toBe("保存");

    await waitFor(() => {
      expect(screen.getByTestId("settings").textContent).toBe("快捷键");
    });

    expect(namespaceLoader).toHaveBeenCalledTimes(1);
    expect(namespaceLoader).toHaveBeenCalledWith("zh-Hans", "settings");
  });

  it("loads the new locale's lazy namespace cleanly when switching en <-> zh-Hans at runtime", async () => {
    const namespaceLoader = vi.fn<NamespaceLoader>(async (locale, ns) => {
      if (ns === "settings") {
        return locale === "zh-Hans"
          ? { shortcuts: { title: "快捷键" } }
          : { shortcuts: { title: "Keyboard Shortcuts" } };
      }
      return {};
    });

    const { rerender } = render(
      <I18nProvider
        locale="en"
        resources={{ en: { common: { save: "Save" } } }}
        namespaceLoader={namespaceLoader}
      >
        <CommonAndSettings />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("settings").textContent).toBe(
        "Keyboard Shortcuts",
      );
    });

    // Switch en -> zh-Hans
    rerender(
      <I18nProvider
        locale="zh-Hans"
        resources={{ "zh-Hans": { common: { save: "保存" } } }}
        namespaceLoader={namespaceLoader}
      >
        <CommonAndSettings />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("common").textContent).toBe("保存");
      expect(screen.getByTestId("settings").textContent).toBe("快捷键");
    });
    expect(namespaceLoader).toHaveBeenCalledWith("zh-Hans", "settings");

    // Switch back zh-Hans -> en (already cached in instance)
    rerender(
      <I18nProvider
        locale="en"
        resources={{ en: { common: { save: "Save" } } }}
        namespaceLoader={namespaceLoader}
      >
        <CommonAndSettings />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("common").textContent).toBe("Save");
      expect(screen.getByTestId("settings").textContent).toBe(
        "Keyboard Shortcuts",
      );
    });
  });

  it("loads English lazy namespaces cleanly when starting in zh-Hans and switching to en", async () => {
    const namespaceLoader = vi.fn<NamespaceLoader>(async (locale, ns) => {
      if (ns === "settings") {
        return locale === "zh-Hans"
          ? { shortcuts: { title: "快捷键" } }
          : { shortcuts: { title: "Keyboard Shortcuts" } };
      }
      return {};
    });

    const { rerender } = render(
      <I18nProvider
        locale="zh-Hans"
        resources={{ "zh-Hans": { common: { save: "保存" } } }}
        namespaceLoader={namespaceLoader}
      >
        <CommonAndSettings />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("settings").textContent).toBe("快捷键");
    });

    rerender(
      <I18nProvider
        locale="en"
        resources={{ en: { common: { save: "Save" } } }}
        namespaceLoader={namespaceLoader}
      >
        <CommonAndSettings />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("common").textContent).toBe("Save");
      expect(screen.getByTestId("settings").textContent).toBe(
        "Keyboard Shortcuts",
      );
    });
    expect(namespaceLoader).toHaveBeenCalledWith("en", "settings");
  });

  it("usePreloadI18nNamespaces preloads missing namespaces on mount and after language switch", async () => {
    const namespaceLoader = vi.fn<NamespaceLoader>(async (locale, ns) => ({
      loaded: `${locale}:${ns}`,
    }));

    function Preloader({ namespaces }: { namespaces: readonly string[] }) {
      usePreloadI18nNamespaces(namespaces);
      return null;
    }

    const { rerender } = render(
      <I18nProvider
        locale="en"
        resources={{ en: { common: { save: "Save" } } }}
        namespaceLoader={namespaceLoader}
      >
        <Preloader namespaces={["issues", "common"]} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(namespaceLoader).toHaveBeenCalledWith("en", "issues");
    });
    expect(namespaceLoader).not.toHaveBeenCalledWith("en", "common");

    rerender(
      <I18nProvider
        locale="zh-Hans"
        resources={{ "zh-Hans": { common: { save: "保存" } } }}
        namespaceLoader={namespaceLoader}
      >
        <Preloader namespaces={["issues", "common"]} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(namespaceLoader).toHaveBeenCalledWith("zh-Hans", "issues");
    });
  });
});
