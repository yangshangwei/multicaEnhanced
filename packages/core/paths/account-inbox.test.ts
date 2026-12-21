// @vitest-environment node
import { describe, expect, it } from "vitest";
import { accountRouteKey, inboxPath, legacyNotificationsToInbox, parseAccountPath } from "./account";

const id = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const position = `ni1.eyJ2ZXJzaW9uIjoxfQ.${"a".repeat(43)}`;

describe("unified inbox routes", () => {
  it("distinguishes a new entry from manual source navigation", () => {
    expect(parseAccountPath(inboxPath({ workspaceId: id }))).toMatchObject({ view: "inbox", source: null, workspaceId: id, inboxFilter: null });
    expect(parseAccountPath(inboxPath({ source: "workspace", workspaceId: id }))).toMatchObject({ source: "workspace", inboxFilter: "all" });
    expect(parseAccountPath(inboxPath({ source: "collaboration" }))).toMatchObject({ source: "collaboration", workspaceId: null, inboxFilter: "unread" });
  });

  it("round-trips the collaboration snoozed filter in the unified inbox", () => {
    const path = inboxPath({ source: "collaboration", inboxFilter: "snoozed" });
    expect(path).toBe("/account?view=inbox&source=collaboration&filter=snoozed");
    expect(parseAccountPath(path)).toMatchObject({ source: "collaboration", inboxFilter: "snoozed" });
  });

  it.each([
    { commentId: other }, { runId: other }, { submissionId: other },
    { informationHandoffId: other }, { anchor: "description" as const },
    { anchor: "memory" as const }, { memoryVersion: "9007199254740993" },
  ])("retains the exact explicit content target %j", (target) => {
    const path = inboxPath({ source: "collaboration", issueId: id, notificationId: other, windowPosition: position, ...target });
    expect(parseAccountPath(path)).toMatchObject({ source: "collaboration", issueId: id, notificationId: other, windowPosition: position, ...target });
    expect(accountRouteKey(path)).toBe(path.split("#")[0]);
  });

  it.each([
    "&source=workspace", "&source=collaboration&workspace=" + id,
    "&source=collaboration&item=" + id,
    "&source=workspace&workspace=" + id + "&notification=" + other,
    "&source=collaboration&window=ni2.invalid", "&filter=all", "&issue=" + id,
    "&workspace=invalid", "&source=collaboration&source=workspace", "&unknown=1",
    "&source=collaboration#comment-" + id,
  ])("refuses ambiguous or cross-source state %s", (query) => {
    expect(parseAccountPath(`/account?view=inbox${query}`)).toBeNull();
  });

  it("keeps source, workspace, filter and stable center separate in memento keys", () => {
    const paths = [
      inboxPath({ source: "workspace", workspaceId: id }),
      inboxPath({ source: "workspace", workspaceId: other }),
      inboxPath({ source: "workspace", workspaceId: id, inboxFilter: "snoozed" }),
      inboxPath({ source: "collaboration", windowPosition: position }),
      inboxPath({ source: "collaboration" }),
    ];
    expect(new Set(paths.map(accountRouteKey)).size).toBe(paths.length);
  });

  it("maps old collaboration links without dropping exact anchors", () => {
    const legacy = parseAccountPath(`/account?view=notifications&filter=archived&notification=${other}&issue=${id}#information-${other}`);
    expect(legacy?.view).toBe("notifications");
    if (legacy?.view !== "notifications") throw new Error("Fixture route");
    expect(legacyNotificationsToInbox(legacy)).toMatchObject({ view: "inbox", source: "collaboration", inboxFilter: "archived", notificationId: other, informationHandoffId: other });
  });

  it("supports the cross-source actionable inbox view and rejects invalid parameters", () => {
    const base = inboxPath({ source: "actionable" });
    expect(base).toBe("/account?view=inbox&source=actionable");
    expect(parseAccountPath(base)).toMatchObject({
      view: "inbox",
      source: "actionable",
      workspaceId: null,
      inboxFilter: null,
      itemId: null,
      notificationId: null,
    });

    const withWorkspaceItem = inboxPath({ source: "actionable", workspaceId: id, itemId: other, issueId: id });
    expect(parseAccountPath(withWorkspaceItem)).toMatchObject({
      view: "inbox",
      source: "actionable",
      workspaceId: id,
      itemId: other,
      issueId: id,
      inboxFilter: null,
    });

    expect(parseAccountPath("/account?view=inbox&source=actionable&filter=all")).toBeNull();
    expect(parseAccountPath(`/account?view=inbox&source=actionable&window=${position}`)).toBeNull();
    expect(parseAccountPath(`/account?view=inbox&source=actionable&item=${id}&notification=${other}`)).toBeNull();
  });
});
