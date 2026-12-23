// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { SupportedLocale } from "@multica/core/i18n";
import { CORE_NAMESPACES, CORE_RESOURCES } from "./core-resources";
import { RESOURCES } from "./index";
import {
  ALL_LOCALE_NAMESPACES,
  getLoadedLocaleNamespace,
  loadLocaleNamespace,
} from "./namespace-loader";

describe("CORE_RESOURCES and per-namespace lazy loader", () => {
  it("registers every RESOURCES namespace in the per-namespace loader map", () => {
    expect(ALL_LOCALE_NAMESPACES).toEqual(Object.keys(RESOURCES.en).sort());
    expect(ALL_LOCALE_NAMESPACES).toEqual(
      Object.keys(RESOURCES["zh-Hans"]).sort(),
    );
  });

  it("includes only CORE_NAMESPACES in CORE_RESOURCES and trims SSR payload by >= 500 KB", () => {
    const expectedKeys = [...CORE_NAMESPACES].sort();
    for (const locale of ["en", "zh-Hans"] as const) {
      expect(Object.keys(CORE_RESOURCES[locale]).sort()).toEqual(expectedKeys);
      for (const ns of CORE_NAMESPACES) {
        expect(CORE_RESOURCES[locale][ns]).toBe(RESOURCES[locale][ns]);
      }

      const fullBytes = Buffer.byteLength(JSON.stringify(RESOURCES[locale]));
      const coreBytes = Buffer.byteLength(
        JSON.stringify(CORE_RESOURCES[locale]),
      );
      expect(fullBytes - coreBytes).toBeGreaterThanOrEqual(500 * 1024);
    }
  });

  it("loads individual namespaces on demand and caches them", async () => {
    const enSettings = await loadLocaleNamespace("en", "settings");
    expect(enSettings).toBe(RESOURCES.en.settings);
    expect(getLoadedLocaleNamespace("en", "settings")).toBe(
      RESOURCES.en.settings,
    );

    const zhAdmin = await loadLocaleNamespace("zh-Hans", "admin");
    expect(zhAdmin).toBe(RESOURCES["zh-Hans"].admin);
    expect(getLoadedLocaleNamespace("zh-Hans", "admin")).toBe(
      RESOURCES["zh-Hans"].admin,
    );
  });

  it("deduplicates concurrent loads for the same (locale, namespace)", async () => {
    const [a, b] = await Promise.all([
      loadLocaleNamespace("en", "collaboration"),
      loadLocaleNamespace("en", "collaboration"),
    ]);
    expect(a).toBe(b);
    expect(a).toBe(RESOURCES.en.collaboration);
  });

  it("returns undefined for unknown namespaces without throwing", async () => {
    const result = await loadLocaleNamespace(
      "en" as SupportedLocale,
      "nonexistent_ns",
    );
    expect(result).toBeUndefined();
  });
});
