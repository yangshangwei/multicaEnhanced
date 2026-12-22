// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("dotenv", () => ({ config: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("release build identity", () => {
  it("uses the full source commit for repeatable release builds", async () => {
    const commit = "8a7edc6250323624bc1690ef884f2ef619631584";
    vi.stubEnv("MULTICA_BUILD_COMMIT", commit);
    const { default: config } = await import("./next.config");
    expect(await config.generateBuildId?.()).toBe(commit);
    expect(await config.generateBuildId?.()).toBe(commit);
  });

  it("leaves ordinary local builds to Next when no source binding is set", async () => {
    vi.stubEnv("MULTICA_BUILD_COMMIT", "");
    const { default: config } = await import("./next.config");
    expect(await config.generateBuildId?.()).toBeNull();
  });

  it.each(["main", "8a7edc6", "unknown", "../release", "a".repeat(40) + "\n"])(
    "refuses a nonimmutable source binding %j",
    async (commit) => {
      vi.stubEnv("MULTICA_BUILD_COMMIT", commit);
      const { default: config } = await import("./next.config");
      await expect(config.generateBuildId?.()).rejects.toThrow(
        "MULTICA_BUILD_COMMIT must be a full lowercase Git commit",
      );
    },
  );
});
