// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { ApiClient, setApiInstance } from "../api";
import { parseInboxEntryResponse, parseUnifiedActionableInboxResponse, type InboxEntry, type WorkspaceInboxCandidate, type CollaborationInboxCandidate } from "../api/inbox-entry-schema";
import { setSchemaLogger } from "../api/schema";
import { collaborationScope } from "../collaboration/access";
import { withHumanDeliveryContract } from "../collaboration/test-server";
import { noopLogger } from "../logger";
import { setCurrentWorkspace } from "../platform/workspace-storage";
import { inboxPath, parseAccountPath, type AccountInboxDestination } from "../paths/account";
import { cancelInboxEntryIntent, collaborationInboxDestination, commitInboxEntryIntent, createInboxEntryIntent, INBOX_ENTRY_STALE_TIME_MS, inboxEntryOptions, isInboxEntryIntentCurrent, recomputeInboxEntryIntent, resolveInboxEntry } from "./entry";
import { inboxEpochMicroseconds } from "./time-order";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const time = "2026-12-09T08:00:00.123456Z";
const auth = vi.hoisted(() => ({ userId: "00000000-0000-4000-8000-000000000001" }));
vi.mock("../auth", () => ({ useAuthStore: { getState: () => ({ user: { id: auth.userId } }) } }));
const clients: QueryClient[] = [];
afterEach(() => {
  clients.splice(0).forEach((client) => client.clear());
  auth.userId = id(1); setCurrentWorkspace(null, null); setSchemaLogger(noopLogger); vi.unstubAllGlobals();
});

function workspace(at = time): WorkspaceInboxCandidate {
  return { id: id(3), workspace_id: id(2), group_kind: "issue", group_id: id(4), attention_at: at, attention_order: inboxEpochMicroseconds(at).toString(),
    item: { id: id(3), workspace_id: id(2), recipient_id: id(1), recipient_type: "member", actor_id: null, actor_type: "system",
      issue_id: id(4), type: "new_comment", severity: "info", title: "Workspace issue", body: null, issue_status: null,
      read: false, archived: false, created_at: at, details: { comment_id: id(5) } } };
}
function collaboration(at = time): CollaborationInboxCandidate {
  return { id: id(6), attention_at: at, attention_order: inboxEpochMicroseconds(at).toString(), notification: {
    id: id(6), issue_id: id(7), event_seq: "9007199254740993", kind: "comment_created", is_mention: true,
    source_kind: "comment", source_id: id(8), issue_title: "Shared issue", can_open: true, created_at: at, read_at: null, archived_at: null,
  } };
}
function entry(ws: WorkspaceInboxCandidate | null = workspace(), co: CollaborationInboxCandidate | null = collaboration()): InboxEntry {
  return { entry_version: 1, evaluated_at: "2026-12-09T10:00:00Z", workspace: { status: "ready", workspace_id: id(2), unread_count: ws ? 1 : 0,
    active_count: ws ? 1 : 0, oldest_unread: ws, newest_active: ws }, collaboration: { status: "ready", unread_count: co ? 1 : 0, active_count: co ? 1 : 0, oldest_unread: co, newest_active: co } };
}
function noUnread(value = entry()): InboxEntry {
  value.workspace.unread_count = value.collaboration.unread_count = 0;
  value.workspace.oldest_unread = value.collaboration.oldest_unread = null;
  if (value.workspace.newest_active) value.workspace.newest_active.item.read = true;
  if (value.collaboration.newest_active) value.collaboration.newest_active.notification.read_at = time;
  return value;
}
function recent(input: Parameters<typeof inboxPath>[0]): AccountInboxDestination {
  const result = parseAccountPath(inboxPath(input));
  if (result?.view !== "inbox") throw new Error("Fixture route");
  return result;
}

describe("entry response boundary", () => {
  it("accepts exact timestamps and an item object while preserving unknown details", () => {
    const value = entry();
    const raw = { ...value, workspace: { ...value.workspace, oldest_unread: { ...value.workspace.oldest_unread!, item: { ...value.workspace.oldest_unread!.item, details: { comment_id: id(5), extra_revision: 2 } } } } };
    expect(parseInboxEntryResponse(raw, id(2))?.workspace.oldest_unread?.item.details).toEqual({ comment_id: id(5), extra_revision: 2 });
  });

  it.each([
    (value: InboxEntry) => ({ ...value, entry_version: 2 }),
    (value: InboxEntry) => ({ ...value, collaboration: { ...value.collaboration, unread_count: 0 } }),
    (value: InboxEntry) => ({ ...value, workspace: { ...value.workspace, active_count: -1 } }),
    (value: InboxEntry) => ({ ...value, workspace: { ...value.workspace, oldest_unread: { ...value.workspace.oldest_unread!, item: [value.workspace.oldest_unread!.item] } } }),
    (value: InboxEntry) => ({ ...value, workspace: { ...value.workspace, oldest_unread: { ...value.workspace.oldest_unread!, attention_order: "1" } } }),
    (value: InboxEntry) => ({ ...value, collaboration: { ...value.collaboration, oldest_unread: { ...value.collaboration.oldest_unread!, attention_at: "2026-12-09T09:00:00Z" } } }),
  ])("keeps malformed capabilities unavailable", (malform) => {
    expect(parseInboxEntryResponse(malform(entry()), id(2))).toBeNull();
  });

  it("rejects a candidate from another workspace and future snoozed membership", () => {
    expect(parseInboxEntryResponse(entry(), id(9))).toBeNull();
    const value = entry(); value.workspace.oldest_unread!.item.snoozed_until = "2026-12-09T11:00:00Z";
    expect(parseInboxEntryResponse(value, id(2))).toBeNull();
  });

  it("permits a denied record only after private identifiers have been removed", () => {
    const value = entry();
    Object.assign(value.collaboration.oldest_unread!.notification, { can_open: false, issue_title: null, source_kind: "issue", source_id: null });
    expect(parseInboxEntryResponse(value, id(2))).toBeNull();
    value.collaboration.oldest_unread!.notification.issue_id = null;
    expect(parseInboxEntryResponse(value, id(2))).not.toBeNull();
    expect(collaborationInboxDestination(value.collaboration.oldest_unread!.notification)).toMatchObject({ notificationId: id(6), issueId: null, commentId: null });
  });

  it("parses additive account and per-source action_required_count while keeping entry_version 1 legacy payloads valid", () => {
    const legacy = entry();
    expect(parseInboxEntryResponse(legacy, id(2))?.account).toBeUndefined();

    const extended = {
      ...legacy,
      account: {
        action_required_count: 4,
        unread_count: 7,
        all_workspaces_unread_count: 5,
        all_workspaces_action_required_count: 3,
      },
      workspace: { ...legacy.workspace, action_required_count: 2 },
      collaboration: { ...legacy.collaboration, action_required_count: 1 },
    };
    const parsed = parseInboxEntryResponse(extended, id(2));
    expect(parsed?.account).toEqual({
      action_required_count: 4,
      unread_count: 7,
      all_workspaces_unread_count: 5,
      all_workspaces_action_required_count: 3,
    });
    expect(parsed?.workspace.action_required_count).toBe(2);
    expect(parsed?.collaboration.action_required_count).toBe(1);

    // Malformed additive account count fails closed.
    expect(parseInboxEntryResponse({ ...extended, account: { ...extended.account, action_required_count: -1 } }, id(2))).toBeNull();
  });

  it("parses cross-source actionable inbox payloads and rejects malformed responses", () => {
    const valid = {
      evaluated_at: "2026-12-09T10:00:00Z",
      total_action_required: 2,
      items: [
        {
          source: "workspace",
          workspace_id: id(2),
          workspace_name: "Workspace A",
          workspace_slug: "workspace-a",
          attention_kind: "blocking",
          attention_reason: "approval",
          attention_at: time,
          pinned_at: null,
          item: workspace().item,
        },
        {
          source: "collaboration",
          workspace_id: id(2),
          workspace_name: "Workspace A",
          attention_kind: "decision",
          attention_reason: "acceptance_submitted",
          attention_at: time,
          pinned_at: time,
          notification: collaboration().notification,
          unread_count: 1,
          notification_count: 2,
        },
      ],
    };
    const parsed = parseUnifiedActionableInboxResponse(valid);
    expect(parsed?.total_action_required).toBe(2);
    expect(parsed?.items).toHaveLength(2);
    expect(parsed?.items[0]?.source).toBe("workspace");
    expect(parsed?.items[1]?.source).toBe("collaboration");

    expect(parseUnifiedActionableInboxResponse({ ...valid, total_action_required: -1 })).toBeNull();
    expect(parseUnifiedActionableInboxResponse({ ...valid, items: [{ source: "unknown" }] })).toBeNull();
    expect(parseUnifiedActionableInboxResponse("not-an-object")).toBeNull();
  });
});

describe("entry selection", () => {
  it("lands on actionable when account.action_required_count > 0", () => {
    const withActionable: InboxEntry = {
      ...entry(),
      account: {
        action_required_count: 2,
        unread_count: 2,
        all_workspaces_unread_count: 1,
        all_workspaces_action_required_count: 1,
      },
    };
    expect(resolveInboxEntry(withActionable, { workspaceId: id(2) })).toMatchObject({
      destination: { source: "actionable", workspaceId: null, inboxFilter: null },
      reason: "action-required",
      bypassFilters: false,
    });
  });
  it("compares microseconds within one millisecond and gives workspace exact ties", () => {
    expect(resolveInboxEntry(entry(workspace("2026-12-09T08:00:00.123999Z"), collaboration()), { workspaceId: id(2) }).destination.source).toBe("collaboration");
    expect(resolveInboxEntry(entry(), { workspaceId: id(2) })).toMatchObject({ destination: { source: "workspace", inboxFilter: "all", commentId: id(5) }, bypassFilters: true });
    expect(resolveInboxEntry(entry(null, collaboration()), { workspaceId: id(2) })).toMatchObject({ destination: { source: "collaboration", inboxFilter: "unread", commentId: id(8) }, bypassFilters: false });
  });

  it("shows all and latest for the sole active source even with valid archived memory", () => {
    const remembered = recent({ source: "collaboration", inboxFilter: "archived", notificationId: id(9), issueId: id(7) });
    expect(resolveInboxEntry(noUnread(entry(null, collaboration())), { workspaceId: id(2), recent: remembered, isRecentSelectionValid: () => true })).toMatchObject({ destination: { source: "collaboration", inboxFilter: "all", notificationId: id(6) }, reason: "collaboration-active" });
  });

  it("restores only a verified selection when both sources have active messages", () => {
    const remembered = recent({ source: "collaboration", inboxFilter: "all", notificationId: id(9), issueId: id(7) });
    expect(resolveInboxEntry(noUnread(), { workspaceId: id(2), recent: remembered }).destination.notificationId).toBe(id(6));
    expect(resolveInboxEntry(noUnread(), { workspaceId: id(2), recent: remembered, isRecentSelectionValid: () => true }).destination).toEqual(remembered);
    expect(resolveInboxEntry(noUnread(), { workspaceId: id(2) }).destination.source).toBe("workspace");
  });

  it("retains a valid source but no stale selection when both sources are empty", () => {
    const remembered = recent({ source: "collaboration", inboxFilter: "archived", notificationId: id(9), issueId: id(7) });
    expect(resolveInboxEntry(entry(null, null), { workspaceId: id(2), recent: remembered, isRecentSelectionValid: () => true })).toMatchObject({
      destination: { source: "collaboration", inboxFilter: "all", notificationId: null, issueId: null }, reason: "empty",
    });
    const value = entry(null, null); value.workspace = { ...value.workspace, status: "not_applicable", workspace_id: null };
    expect(resolveInboxEntry(value, { workspaceId: null }).destination.source).toBe("collaboration");
  });

  it("never treats scope disagreement as a zero-count selection", () => {
    expect(() => resolveInboxEntry(entry(), { workspaceId: id(9) })).toThrow("unavailable");
  });
});

describe("entry intent race fences", () => {
  const context = { apiScope: "server", userId: id(1), workspaceId: id(2), navigationKey: "first" };
  it("commits once even when auto-read, reconnect or new data finishes later", () => {
    const intent = createInboxEntryIntent(context);
    expect(commitInboxEntryIntent(intent, context)).toBe(true);
    expect(commitInboxEntryIntent(intent, context)).toBe(false);
    expect(recomputeInboxEntryIntent(intent, context)).toBe(false);
  });
  it("permits only one stale candidate recomputation before commit", () => {
    const intent = createInboxEntryIntent(context);
    expect(recomputeInboxEntryIntent(intent, context)).toBe(true);
    expect(recomputeInboxEntryIntent(intent, context)).toBe(false);
    expect(commitInboxEntryIntent(intent, context)).toBe(true);
  });
  it.each([{ userId: id(9) }, { apiScope: "other" }, { workspaceId: id(9) }, { navigationKey: "manual" }])("rejects a late result after %j", (change) => {
    const intent = createInboxEntryIntent(context);
    expect(isInboxEntryIntentCurrent(intent, { ...context, ...change })).toBe(false);
    expect(commitInboxEntryIntent(intent, { ...context, ...change })).toBe(false);
  });
  it("cancels manual takeover even before a route update arrives", () => {
    const intent = createInboxEntryIntent(context); cancelInboxEntryIntent(intent);
    expect(commitInboxEntryIntent(intent, context)).toBe(false);
  });
});

describe("entry query transport", () => {
  function setup() {
    setApiInstance(new ApiClient("https://server.example"));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); clients.push(client);
    return { client, options: inboxEntryOptions(client, collaborationScope(id(1)), id(2)) };
  }
  it("uses explicit workspace query, bounded freshness, and excludes ambient workspace headers", async () => {
    setCurrentWorkspace("ambient", id(9));
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(entry())));
    vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
    const { client, options } = setup();
    expect(options.staleTime).toBe(INBOX_ENTRY_STALE_TIME_MS);
    expect((await client.fetchQuery(options)).workspace.workspace_id).toBe(id(2));
    const [url, init] = fetch.mock.calls[0]!;
    expect(new URL(url).searchParams.get("workspace_id")).toBe(id(2));
    expect(new Headers(init.headers).has("X-Workspace-ID")).toBe(false);
    expect(new Headers(init.headers).has("X-Workspace-Slug")).toBe(false);
  });
  it.each([200, 404])("does not cache unsupported server response %s as zero", async (status) => {
    const { client, options } = setup();
    vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn().mockResolvedValue(new Response("{}", { status }))));
    await expect(client.fetchQuery(options)).rejects.toThrow();
    expect(client.getQueryData(options.queryKey)).toBeUndefined();
  });
  it("rejects an in-flight account result after identity changes", async () => {
    const { client, options } = setup();
    let finish!: (response: Response) => void; let began!: () => void;
    const started = new Promise<void>((resolve) => { began = resolve; });
    vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(() => { began(); return new Promise<Response>((resolve) => { finish = resolve; }); })));
    const pending = client.fetchQuery(options); await started; auth.userId = id(9);
    finish(new Response(JSON.stringify(entry())));
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(client.getQueryData(options.queryKey)).toBeUndefined();
  });
});
