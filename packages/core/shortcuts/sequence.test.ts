// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  createSequenceTracker,
  DEFAULT_SEQUENCE_TIMEOUT_MS,
  type SequenceBinding,
} from "./sequence";

const BINDINGS: readonly SequenceBinding[] = [
  { id: "goInbox", sequence: ["G", "I"] },
  { id: "goMyIssues", sequence: ["G", "M"] },
  { id: "goIssues", sequence: ["G", "T"] },
  { id: "goKnowledge", sequence: ["G", "K"] },
  { id: "goCollaboration", sequence: ["G", "L"] },
];

describe("createSequenceTracker", () => {
  it("arms on prefix and matches a 2-key sequence within the timeout window", () => {
    let clock = 1000;
    const tracker = createSequenceTracker({
      timeoutMs: DEFAULT_SEQUENCE_TIMEOUT_MS,
      now: () => clock,
    });

    expect(tracker.handleKey({ key: "g" }, BINDINGS)).toEqual({
      status: "armed",
      prefix: "G",
    });
    expect(tracker.getPendingPrefix()).toBe("G");

    clock += 400;
    expect(tracker.handleKey({ key: "i" }, BINDINGS)).toEqual({
      status: "matched",
      id: "goInbox",
    });
    expect(tracker.getPendingPrefix()).toBeNull();
  });

  it("expires a pending prefix after timeoutMs and ignores the stale follow-up", () => {
    let clock = 1000;
    const tracker = createSequenceTracker({ timeoutMs: 800, now: () => clock });

    expect(tracker.handleKey({ key: "g" }, BINDINGS)).toEqual({
      status: "armed",
      prefix: "G",
    });

    clock += 801;
    expect(tracker.getPendingPrefix()).toBeNull();
    expect(tracker.handleKey({ key: "i" }, BINDINGS)).toEqual({
      status: "idle",
    });
  });

  it("matches right at the inclusive timeout boundary", () => {
    let clock = 1000;
    const tracker = createSequenceTracker({ timeoutMs: 800, now: () => clock });

    tracker.handleKey({ key: "g" }, BINDINGS);
    clock += 800;
    expect(tracker.handleKey({ key: "k" }, BINDINGS)).toEqual({
      status: "matched",
      id: "goKnowledge",
    });
  });

  it("resets cleanly on mismatch so a later key does not reuse the old prefix", () => {
    const tracker = createSequenceTracker({ now: () => 1000 });

    expect(tracker.handleKey({ key: "g" }, BINDINGS)).toEqual({
      status: "armed",
      prefix: "G",
    });
    expect(tracker.handleKey({ key: "x" }, BINDINGS)).toEqual({
      status: "idle",
    });
    expect(tracker.getPendingPrefix()).toBeNull();
    expect(tracker.handleKey({ key: "i" }, BINDINGS)).toEqual({
      status: "idle",
    });
  });

  it.each([
    { label: "meta", input: { key: "g", metaKey: true } },
    { label: "ctrl", input: { key: "g", ctrlKey: true } },
    { label: "alt", input: { key: "g", altKey: true } },
    { label: "shift", input: { key: "G", shiftKey: true } },
    { label: "repeat", input: { key: "g", repeat: true } },
    { label: "defaultPrevented", input: { key: "g", defaultPrevented: true } },
    { label: "isComposing", input: { key: "g", isComposing: true } },
    { label: "Safari IME keyCode 229", input: { key: "g", keyCode: 229 } },
    { label: "non-letter digit", input: { key: "1" } },
    { label: "non-letter Escape", input: { key: "Escape" } },
  ])("ignores $label events and clears any armed prefix", ({ input }) => {
    const tracker = createSequenceTracker({ now: () => 1000 });

    expect(tracker.handleKey({ key: "g" }, BINDINGS)).toEqual({
      status: "armed",
      prefix: "G",
    });
    expect(tracker.handleKey(input, BINDINGS)).toEqual({ status: "idle" });
    expect(tracker.getPendingPrefix()).toBeNull();
  });

  it("allows explicit reset() to discard an armed prefix", () => {
    const tracker = createSequenceTracker({ now: () => 1000 });

    tracker.handleKey({ key: "g" }, BINDINGS);
    tracker.reset();
    expect(tracker.getPendingPrefix()).toBeNull();
    expect(tracker.handleKey({ key: "i" }, BINDINGS)).toEqual({
      status: "idle",
    });
  });
});
