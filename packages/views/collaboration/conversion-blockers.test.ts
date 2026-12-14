// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ApiError } from "@multica/core/api";
import { CollaborationUnavailableError, type ConversionOptions } from "@multica/core/collaboration";
import {
  classifyConversionOptionsError,
  resolveConversionBlockers,
  resolvePreparationBlockedKey,
} from "./conversion-blockers";

type OptionsSlice = Pick<ConversionOptions, "blockers" | "status_category" | "admission_status">;

describe("resolveConversionBlockers", () => {
  it("maps collaboration_unavailable without filtering it out", () => {
    const result = resolveConversionBlockers({
      blockers: ["collaboration_unavailable"],
      status_category: "todo",
      admission_status: "accepted",
    });
    expect(result).toEqual([
      {
        code: "collaboration_unavailable",
        reasonKey: "collaboration_unavailable",
        suggestionKey: "collaboration_unavailable",
      },
    ]);
  });

  it("maps issue_already_collaboration with an open_transfer action", () => {
    const result = resolveConversionBlockers({
      blockers: ["issue_already_collaboration"],
      status_category: "in_progress",
      admission_status: "accepted",
    });
    expect(result).toEqual([
      {
        code: "issue_already_collaboration",
        reasonKey: "issue_already_collaboration",
        suggestionKey: "issue_already_collaboration",
        action: "open_transfer",
      },
    ]);
  });

  it("maps conversion_execution_pending with execution recovery advice", () => {
    const result = resolveConversionBlockers({
      blockers: ["conversion_execution_pending"],
      status_category: "in_progress",
      admission_status: "not_required",
    });
    expect(result).toEqual([
      {
        code: "conversion_execution_pending",
        reasonKey: "conversion_execution_pending",
        suggestionKey: "conversion_execution_pending",
      },
    ]);
  });

  it.each([
    ["done", "accepted", "stateDone", "stateDone"],
    ["cancelled", "not_required", "stateCancelled", "stateCancelled"],
    ["backlog", "pending", "stateTriageAcceptanceInvalid", "stateTriageAcceptanceInvalid"],
    ["todo", "accepted", undefined, "stateGeneric"],
  ] as const)(
    "specializes conversion_state_unsupported for status_category=%s admission_status=%s",
    (statusCategory, admissionStatus, detailKey, suggestionKey) => {
      const result = resolveConversionBlockers({
        blockers: ["conversion_state_unsupported"],
        status_category: statusCategory,
        admission_status: admissionStatus,
      });
      expect(result).toEqual([
        {
          code: "conversion_state_unsupported",
          reasonKey: "conversion_state_unsupported",
          ...(detailKey ? { detailKey } : {}),
          suggestionKey,
        },
      ]);
    },
  );

  it.each([
    ["rejected", "triageRejected", "triageRejected"],
    ["duplicate", "triageDuplicate", "triageDuplicate"],
    ["pending", undefined, "triageGeneric"],
  ] as const)(
    "specializes triage_review_required for admission_status=%s",
    (admissionStatus, detailKey, suggestionKey) => {
      const result = resolveConversionBlockers({
        blockers: ["triage_review_required"],
        status_category: "backlog",
        admission_status: admissionStatus,
      });
      expect(result).toEqual([
        {
          code: "triage_review_required",
          reasonKey: "triage_review_required",
          ...(detailKey ? { detailKey } : {}),
          suggestionKey,
        },
      ]);
    },
  );

  it("maps conversion_unavailable as derived personal work and attachment_unavailable", () => {
    const result = resolveConversionBlockers({
      blockers: ["conversion_unavailable", "attachment_unavailable"],
      status_category: "todo",
      admission_status: "accepted",
    });
    expect(result).toEqual([
      {
        code: "conversion_unavailable",
        reasonKey: "conversion_unavailable",
        detailKey: "personalWorkDerived",
        suggestionKey: "conversion_unavailable",
      },
      {
        code: "attachment_unavailable",
        reasonKey: "attachment_unavailable",
        suggestionKey: "attachment_unavailable",
      },
    ]);
  });

  it("falls back safely for unknown future server blocker codes", () => {
    const input = {
      blockers: ["future_unknown_blocker"],
      status_category: "todo",
      admission_status: "accepted",
    } as unknown as OptionsSlice;
    const result = resolveConversionBlockers(input);
    expect(result).toEqual([
      {
        code: "future_unknown_blocker",
        reasonKey: "conversion_unavailable",
        suggestionKey: "conversion_unavailable",
      },
    ]);
  });
});

describe("classifyConversionOptionsError", () => {
  it("prioritizes contentDenied and 401/403 as denied", () => {
    expect(classifyConversionOptionsError(new Error("boom"), true)).toBe("denied");
    expect(classifyConversionOptionsError(new ApiError("forbidden", 403, "Forbidden"), false)).toBe("denied");
    expect(classifyConversionOptionsError(new ApiError("unauthorized", 401, "Unauthorized"), false)).toBe("denied");
  });

  it("classifies capability errors and 404/501 as unsupported", () => {
    expect(classifyConversionOptionsError(new CollaborationUnavailableError(), false)).toBe("unsupported");
    expect(classifyConversionOptionsError(new ApiError("not found", 404, "Not Found"), false)).toBe("unsupported");
    expect(classifyConversionOptionsError(new ApiError("not implemented", 501, "Not Implemented"), false)).toBe("unsupported");
  });

  it("classifies 5xx as service_unavailable and other errors as network", () => {
    expect(classifyConversionOptionsError(new ApiError("unavailable", 503, "Service Unavailable"), false)).toBe("service_unavailable");
    expect(classifyConversionOptionsError(new ApiError("internal", 500, "Internal Server Error"), false)).toBe("service_unavailable");
    expect(classifyConversionOptionsError(new TypeError("Failed to fetch"), false)).toBe("network");
  });
});

describe("resolvePreparationBlockedKey", () => {
  it("maps known preparation reason codes and falls back to generic", () => {
    expect(resolvePreparationBlockedKey("attachment_unavailable")).toBe("attachment_unavailable");
    expect(resolvePreparationBlockedKey("preparation_expired")).toBe("preparation_expired");
    expect(resolvePreparationBlockedKey("preparation_stale")).toBe("preparation_stale");
    expect(resolvePreparationBlockedKey("preparation_cancelled")).toBe("generic");
    expect(resolvePreparationBlockedKey(null)).toBe("generic");
    expect(resolvePreparationBlockedKey(undefined)).toBe("generic");
  });
});
