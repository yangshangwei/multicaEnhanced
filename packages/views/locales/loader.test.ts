// @vitest-environment node
import { describe, expect, it } from "vitest";
import { RESOURCES } from "./index";
import { getLoadedLocaleResources, loadLocaleResources } from "./loader";

describe("per-locale async loader", () => {
  it("loads English resources on demand and caches them", async () => {
    const bundle = await loadLocaleResources("en");
    expect(bundle).toBe(RESOURCES.en);
    expect(getLoadedLocaleResources("en")).toBe(RESOURCES.en);
  });

  it("loads Simplified Chinese resources on demand and caches them", async () => {
    const bundle = await loadLocaleResources("zh-Hans");
    expect(bundle).toBe(RESOURCES["zh-Hans"]);
    expect(getLoadedLocaleResources("zh-Hans")).toBe(RESOURCES["zh-Hans"]);
  });

  it("deduplicates concurrent loads for the same locale", async () => {
    const [a, b] = await Promise.all([
      loadLocaleResources("en"),
      loadLocaleResources("en"),
    ]);
    expect(a).toBe(b);
  });
});
