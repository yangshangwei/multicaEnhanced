// @vitest-environment node
import { describe, expect, it } from "vitest";
import { DEFAULT_SIDEBAR_NAVIGATION, normalizeSidebarNavigation, sidebarNavigationOwner } from "./sidebar-navigation";

describe("sidebar navigation preferences", () => {
  it("defaults to simple with the five recommended workspace entries and an unseen hint", () => {
    expect(DEFAULT_SIDEBAR_NAVIGATION).toEqual({ mode: "simple", pinnedEntryIds: ["chat", "myIssues", "issues", "projects", "agents"], simpleModeHintSeen: false });
    expect(normalizeSidebarNavigation(undefined)).toBe(DEFAULT_SIDEBAR_NAVIGATION);
  });

  it.each([null, false, 17, "simple", []])("uses a stable fallback for a malformed record %j", (value) => {
    expect(normalizeSidebarNavigation(value)).toBe(DEFAULT_SIDEBAR_NAVIGATION);
  });

  it("retains valid order, drops unknown and repeated IDs, and restores mandatory My issues once", () => {
    expect(normalizeSidebarNavigation({ mode: "simple", pinnedEntryIds: ["usage", "unknown", "usage", null, "chat"] })).toEqual({ mode: "simple", pinnedEntryIds: ["usage", "chat", "myIssues"], simpleModeHintSeen: false });
    expect(normalizeSidebarNavigation({ mode: "simple", pinnedEntryIds: ["projects", "myIssues", "myIssues"] }).pinnedEntryIds).toEqual(["projects", "myIssues"]);
  });

  it("distinguishes a deliberately minimal menu from missing or malformed entries", () => {
    expect(normalizeSidebarNavigation({ mode: "simple", pinnedEntryIds: [] })).toEqual({ mode: "simple", pinnedEntryIds: ["myIssues"], simpleModeHintSeen: false });
    expect(normalizeSidebarNavigation({ mode: "other", pinnedEntryIds: false })).toEqual(DEFAULT_SIDEBAR_NAVIGATION);
    expect(normalizeSidebarNavigation({ mode: "simple" }).pinnedEntryIds).toEqual(DEFAULT_SIDEBAR_NAVIGATION.pinnedEntryIds);
  });

  it("offers the new hint to legacy simple-mode owners without repeating it for full-mode owners", () => {
    expect(normalizeSidebarNavigation({ mode: "full", pinnedEntryIds: ["myIssues"] })).toEqual({ mode: "full", pinnedEntryIds: ["myIssues"], simpleModeHintSeen: true });
    expect(normalizeSidebarNavigation({ mode: "simple", pinnedEntryIds: ["myIssues"] })).toEqual({ mode: "simple", pinnedEntryIds: ["myIssues"], simpleModeHintSeen: false });
    expect(normalizeSidebarNavigation({ mode: "simple", pinnedEntryIds: ["myIssues"], simpleModeHintSeen: false }).simpleModeHintSeen).toBe(false);
    expect(normalizeSidebarNavigation({ mode: "simple", pinnedEntryIds: ["myIssues"], simpleModeHintSeen: true }).simpleModeHintSeen).toBe(true);
  });

  it("uses only the server and viewer as the durable owner, accepting same-origin Web", () => {
    expect(sidebarNavigationOwner("", "viewer")).toBe('["","viewer"]');
    expect(sidebarNavigationOwner("https://a", "viewer")).not.toBe(sidebarNavigationOwner("https://b", "viewer"));
    expect(sidebarNavigationOwner("https://a", "viewer")).not.toBe(sidebarNavigationOwner("https://a", "other"));
    expect(sidebarNavigationOwner(undefined, "viewer")).toBeNull();
    expect(sidebarNavigationOwner("", " ")).toBeNull();
    expect(sidebarNavigationOwner("", null)).toBeNull();
  });
});
