// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "./client";

const FALLBACK = "API error: 409 Conflict";
const ISSUE = "aaaa2222-1111-4000-8000-000000000001";

function reply(body: string | null, status = 409, headers: Record<string, string> = {}) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status, statusText: "Conflict", headers: { "Content-Type": "application/json", ...headers } })));
}

async function failure(): Promise<ApiError> {
  const err = await new ApiClient("https://api.example.test").updateIssue(ISSUE, { status: "in_review" }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ApiError);
  return err as ApiError;
}

afterEach(() => vi.unstubAllGlobals());

describe("ApiError message from an error body", () => {
  it("shows a delivery refusal's recovery step and keeps the code in the body", async () => {
    const recovery = "Wait for the required checks to finish, then retry this transition.";
    reply(JSON.stringify({ code: "feature_delivery_checks_pending", error: "feature_delivery_checks_pending", message: recovery, recovery }));
    const err = await failure();
    expect(err.message).toBe(recovery);
    expect(err.body).toMatchObject({ code: "feature_delivery_checks_pending" });
  });

  it("keeps reading `error` for responses without a recovery step", async () => {
    reply(JSON.stringify({ error: "issue not found" }), 404);
    expect((await failure()).message).toBe("issue not found");
  });

  it("carries a 429 Retry-After with the recovery step", async () => {
    reply(JSON.stringify({ code: "feature_delivery_checks_rate_limited", error: "feature_delivery_checks_rate_limited", recovery: "Wait, then retry." }), 429, { "Retry-After": "90" });
    const err = await failure();
    expect(err.message).toBe("Wait, then retry.");
    expect(err.retryAfterSeconds).toBe(90);
  });

  it.each([
    ["a numeric recovery", JSON.stringify({ error: "feature_delivery_checks_stale", recovery: 42 }), "feature_delivery_checks_stale"],
    ["an empty recovery", JSON.stringify({ error: "feature_delivery_checks_stale", recovery: "" }), "feature_delivery_checks_stale"],
    ["a blank recovery", JSON.stringify({ error: "feature_delivery_checks_stale", recovery: "   " }), "feature_delivery_checks_stale"],
    ["a null error", JSON.stringify({ error: null }), FALLBACK],
    ["an object error", JSON.stringify({ error: { detail: "x" }, recovery: null }), FALLBACK],
    ["an array body", JSON.stringify(["feature_delivery_checks_stale"]), FALLBACK],
    ["a string body", JSON.stringify("feature_delivery_checks_stale"), FALLBACK],
    ["a null body", "null", FALLBACK],
    ["an empty body", null, FALLBACK],
    ["a non-JSON body", "<html>bad gateway</html>", FALLBACK],
  ])("falls back safely for %s", async (_name, body, message) => {
    reply(body);
    const err = await failure();
    expect(err.message).toBe(message);
    expect(err.status).toBe(409);
  });
});
