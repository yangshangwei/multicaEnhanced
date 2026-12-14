import { ApiError } from "@multica/core/api";
import {
  CollaborationUnavailableError,
  type ConversionOptions,
  type ConversionPreparation,
} from "@multica/core/collaboration";

export type ConversionBlockerCode = ConversionOptions["blockers"][number];
export type ConversionPreparationReasonCode = NonNullable<ConversionPreparation["reason_code"]>;

export type ConversionBlockerReasonKey =
  | "collaboration_unavailable"
  | "triage_review_required"
  | "conversion_state_unsupported"
  | "issue_already_collaboration"
  | "conversion_execution_pending"
  | "conversion_unavailable"
  | "attachment_unavailable";

export type ConversionBlockerDetailKey =
  | "stateDone"
  | "stateCancelled"
  | "stateTriageAcceptanceInvalid"
  | "triageRejected"
  | "triageDuplicate"
  | "personalWorkDerived";

export type ConversionBlockerSuggestionKey =
  | "collaboration_unavailable"
  | "issue_already_collaboration"
  | "conversion_execution_pending"
  | "stateDone"
  | "stateCancelled"
  | "stateTriageAcceptanceInvalid"
  | "stateGeneric"
  | "triageRejected"
  | "triageDuplicate"
  | "triageGeneric"
  | "conversion_unavailable"
  | "attachment_unavailable";

export interface ConversionBlockerAdvice {
  code: string;
  reasonKey: ConversionBlockerReasonKey;
  detailKey?: ConversionBlockerDetailKey;
  suggestionKey: ConversionBlockerSuggestionKey;
  action?: "open_transfer";
}

export type ConversionOptionsErrorKind = "denied" | "unsupported" | "service_unavailable" | "network";

export type ConversionPreparationBlockedKey =
  | "attachment_unavailable"
  | "preparation_expired"
  | "preparation_stale"
  | "generic";

/**
 * Resolve every server-reported blocker into a user-facing reason, optional
 * context-specific detail, and an actionable recovery suggestion.
 */
export function resolveConversionBlockers(
  options: Pick<ConversionOptions, "blockers" | "status_category" | "admission_status">,
): ConversionBlockerAdvice[] {
  return options.blockers.map((code) => resolveSingleBlocker(code, options));
}

function resolveSingleBlocker(
  code: ConversionBlockerCode,
  options: Pick<ConversionOptions, "status_category" | "admission_status">,
): ConversionBlockerAdvice {
  switch (code) {
    case "collaboration_unavailable":
      return {
        code,
        reasonKey: "collaboration_unavailable",
        suggestionKey: "collaboration_unavailable",
      };
    case "issue_already_collaboration":
      return {
        code,
        reasonKey: "issue_already_collaboration",
        suggestionKey: "issue_already_collaboration",
        action: "open_transfer",
      };
    case "conversion_execution_pending":
      return {
        code,
        reasonKey: "conversion_execution_pending",
        suggestionKey: "conversion_execution_pending",
      };
    case "conversion_state_unsupported": {
      if (options.status_category === "done") {
        return {
          code,
          reasonKey: "conversion_state_unsupported",
          detailKey: "stateDone",
          suggestionKey: "stateDone",
        };
      }
      if (options.status_category === "cancelled") {
        return {
          code,
          reasonKey: "conversion_state_unsupported",
          detailKey: "stateCancelled",
          suggestionKey: "stateCancelled",
        };
      }
      if (options.admission_status === "pending") {
        return {
          code,
          reasonKey: "conversion_state_unsupported",
          detailKey: "stateTriageAcceptanceInvalid",
          suggestionKey: "stateTriageAcceptanceInvalid",
        };
      }
      return {
        code,
        reasonKey: "conversion_state_unsupported",
        suggestionKey: "stateGeneric",
      };
    }
    case "triage_review_required": {
      if (options.admission_status === "rejected") {
        return {
          code,
          reasonKey: "triage_review_required",
          detailKey: "triageRejected",
          suggestionKey: "triageRejected",
        };
      }
      if (options.admission_status === "duplicate") {
        return {
          code,
          reasonKey: "triage_review_required",
          detailKey: "triageDuplicate",
          suggestionKey: "triageDuplicate",
        };
      }
      return {
        code,
        reasonKey: "triage_review_required",
        suggestionKey: "triageGeneric",
      };
    }
    case "conversion_unavailable":
      return {
        code,
        reasonKey: "conversion_unavailable",
        detailKey: "personalWorkDerived",
        suggestionKey: "conversion_unavailable",
      };
    case "attachment_unavailable":
      return {
        code,
        reasonKey: "attachment_unavailable",
        suggestionKey: "attachment_unavailable",
      };
    default: {
      // Defensive fallback for forward-compatible server blocker codes.
      const fallbackCode: never = code;
      return {
        code: String(fallbackCode),
        reasonKey: "conversion_unavailable",
        suggestionKey: "conversion_unavailable",
      };
    }
  }
}

/** Classify why fetching conversion options failed so the UI can explain cause and recovery. */
export function classifyConversionOptionsError(
  error: unknown,
  contentDenied: boolean,
): ConversionOptionsErrorKind {
  if (contentDenied) return "denied";
  if (error instanceof CollaborationUnavailableError) return "unsupported";
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) return "denied";
    if (error.status === 404 || error.status === 501) return "unsupported";
    if (error.status === 503 || error.status >= 500) return "service_unavailable";
  }
  return "network";
}

/** Map a blocked or failed preparation state into a specific explanation key. */
export function resolvePreparationBlockedKey(
  reasonCode: ConversionPreparationReasonCode | null | undefined,
): ConversionPreparationBlockedKey {
  switch (reasonCode) {
    case "attachment_unavailable":
      return "attachment_unavailable";
    case "preparation_expired":
      return "preparation_expired";
    case "preparation_stale":
      return "preparation_stale";
    default:
      return "generic";
  }
}
