// @vitest-environment node
import { describe, expect, it } from "vitest";
import { SIDEBAR_NAVIGATION_ENTRIES, sidebarEntryAvailability, sidebarEntryHref, currentSidebarEntry, sidebarMoreIsActive, resolveSidebarContext, isRailOnlySidebarContext, personalNav, workNav, aiTeamNav, resourceNav, bottomNav } from "./sidebar-navigation-model";

describe("sidebar navigation catalog", () => {
  it("preserves the complete directory and exposes every customizable workspace module", () => {
    expect(personalNav.map(x => x.key)).toEqual(["myIssues"]);
    expect(workNav.map(x => x.key)).toEqual(["issues", "projects", "iterations", "triage"]);
    expect(aiTeamNav.map(x => x.key)).toEqual(["agents", "squads", "autopilots"]);
    expect(resourceNav.map(x => x.key)).toEqual(["skills", "mcp", "runtimes", "marketplace"]);
    expect(bottomNav.map(x => x.key)).toEqual(["usage", "settings"]);
    expect(Object.keys(SIDEBAR_NAVIGATION_ENTRIES)).toHaveLength(14);
    expect(sidebarEntryHref("projects", "acme")).toBe("/acme/projects");
    expect(sidebarEntryHref("projects", null)).toBeNull();
  });
  it("never guesses unknown workspace capabilities", () => {
    expect(sidebarEntryAvailability("projects", {hasWorkspace:false})).toBe("unavailable");
    expect(sidebarEntryAvailability("iterations", {hasWorkspace:true})).toBe("unknown");
    expect(sidebarEntryAvailability("iterations", {hasWorkspace:true,iterationEnabled:false})).toBe("unavailable");
    expect(sidebarEntryAvailability("triage", {hasWorkspace:true,triageEnabled:true})).toBe("available");
  });
  it("keeps child routes selected and marks unpinned current destinations in More", () => {
    expect(currentSidebarEntry("/acme/projects/one?view=x#anchor", "acme")).toBe("projects");
    expect(sidebarMoreIsActive("/acme/projects/one", "acme", ["myIssues"])).toBe(true);
    expect(sidebarMoreIsActive("/acme/projects/one", "acme", ["myIssues","projects"])).toBe(false);
    expect(sidebarMoreIsActive("/acme/settings", "acme", ["myIssues"])).toBe(false);
  });
  it("resolves global rail contexts and excludes account routes from workspace More", () => {
    expect(resolveSidebarContext("/acme/issues")).toBe("workspace");
    expect(resolveSidebarContext("/account?view=participating")).toBe("collaboration");
    expect(resolveSidebarContext("/account?view=current&issue=11111111-1111-4111-8111-111111111111#description")).toBe("collaboration");
    expect(resolveSidebarContext("/account?view=inbox&source=collaboration&filter=all")).toBe("inbox");
    expect(resolveSidebarContext("/account?view=notifications")).toBe("inbox");
    expect(resolveSidebarContext("/account?view=knowledge")).toBe("knowledge");
    expect(resolveSidebarContext("/account?view=current&help=docs")).toBe("help");
    expect(resolveSidebarContext("/account?administration=collaboration")).toBe("workspace");
    expect(isRailOnlySidebarContext("inbox")).toBe(true);
    expect(isRailOnlySidebarContext("knowledge")).toBe(true);
    expect(isRailOnlySidebarContext("help")).toBe(true);
    expect(isRailOnlySidebarContext("collaboration")).toBe(false);
    expect(isRailOnlySidebarContext("workspace")).toBe(false);
    expect(currentSidebarEntry("/account?view=participating", null)).toBeNull();
    expect(currentSidebarEntry("/account?view=inbox", null)).toBeNull();
    expect(currentSidebarEntry("/account?view=knowledge", null)).toBeNull();
  });
});
