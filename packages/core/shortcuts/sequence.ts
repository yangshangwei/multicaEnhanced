import type { ShortcutActionId } from "./definitions";

export const DEFAULT_SEQUENCE_TIMEOUT_MS = 800;

export interface SequenceKeyInput {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

export interface SequenceBinding<T extends string = ShortcutActionId> {
  id: T;
  sequence: readonly [string, string];
}

export type SequenceStepResult<T extends string = ShortcutActionId> =
  | { status: "matched"; id: T }
  | { status: "armed"; prefix: string }
  | { status: "idle" };

export interface SequenceTracker<T extends string = ShortcutActionId> {
  handleKey: (
    input: SequenceKeyInput,
    bindings: readonly SequenceBinding<T>[],
  ) => SequenceStepResult<T>;
  reset: () => void;
  getPendingPrefix: () => string | null;
}

function extractBareLetter(input: SequenceKeyInput): string | null {
  if (
    input.defaultPrevented ||
    input.repeat ||
    input.isComposing ||
    input.keyCode === 229 ||
    input.metaKey ||
    input.ctrlKey ||
    input.altKey ||
    input.shiftKey
  ) {
    return null;
  }
  if (typeof input.key !== "string" || input.key.length !== 1) return null;
  if (!/^[a-z]$/i.test(input.key)) return null;
  return input.key.toUpperCase();
}

/**
 * Pure two-key navigation sequence state machine (e.g. `G` then `I` within 800ms).
 * Accepts bare alphabetic keys with no modifiers and resets cleanly on mismatch or timeout.
 */
export function createSequenceTracker<T extends string = ShortcutActionId>(options?: {
  timeoutMs?: number;
  now?: () => number;
}): SequenceTracker<T> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_SEQUENCE_TIMEOUT_MS;
  const now = options?.now ?? (() => Date.now());
  let pendingPrefix: string | null = null;
  let pendingAt = 0;

  const expireIfNeeded = (current: number) => {
    if (pendingPrefix !== null && current - pendingAt > timeoutMs) {
      pendingPrefix = null;
      pendingAt = 0;
    }
  };

  return {
    handleKey(input, bindings) {
      const current = now();
      expireIfNeeded(current);

      const letter = extractBareLetter(input);
      if (!letter) {
        pendingPrefix = null;
        pendingAt = 0;
        return { status: "idle" };
      }

      if (pendingPrefix !== null) {
        const prefix = pendingPrefix;
        pendingPrefix = null;
        pendingAt = 0;

        const match = bindings.find(
          (binding) =>
            binding.sequence[0].toUpperCase() === prefix &&
            binding.sequence[1].toUpperCase() === letter,
        );
        if (match) {
          return { status: "matched", id: match.id };
        }
        return { status: "idle" };
      }

      const startsSequence = bindings.some(
        (binding) => binding.sequence[0].toUpperCase() === letter,
      );
      if (startsSequence) {
        pendingPrefix = letter;
        pendingAt = current;
        return { status: "armed", prefix: letter };
      }

      return { status: "idle" };
    },
    reset() {
      pendingPrefix = null;
      pendingAt = 0;
    },
    getPendingPrefix() {
      expireIfNeeded(now());
      return pendingPrefix;
    },
  };
}
