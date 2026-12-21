import { isCollaborationNotificationView, type CollaborationNotificationView } from "../collaboration/notification-view";

/** Account routes are independent of workspace membership and identifiers. */
export type AccountView = "current" | "participating";
export interface AccountTarget {
  issueId: string | null;
  commentId: string | null;
  runId?: string | null;
  /** Exact formal delivery; opens retained submission history when needed. */
  submissionId?: string | null;
  /** Exact information request or return, including an earlier exchange. */
  informationHandoffId?: string | null;
  anchor?: "description" | "memory" | "knowledge";
  /** Exact shared-context version; implies the memory section. */
  memoryVersion?: string | null;
  /** Exact knowledge candidate; implies the knowledge section. */
  knowledgeCandidateId?: string | null;
  /** Deployment help remains reachable when the viewer has no active workspace. */
  help?: "docs" | "changelog";
  helpPage?: string;
  helpQuery?: string;
  helpVersion?: string;
  helpReleaseId?: string;
  helpAnchor?: string;
}

export interface AccountWorkbenchDestination extends AccountTarget {
  view: AccountView;
  administration?: true;
}

export interface AccountNotificationsDestination extends AccountTarget {
  view: "notifications";
  notificationView: CollaborationNotificationView;
  notificationId: string | null;
  administration?: never;
}

export type InboxSource = "actionable" | "workspace" | "collaboration";
export type InboxFilter = "all" | "unread" | "snoozed" | "archived";
export interface AccountInboxDestination extends AccountTarget {
  view: "inbox";
  /** A missing source is a fresh entry intent, never a default source. */
  source: InboxSource | null;
  workspaceId: string | null;
  inboxFilter: InboxFilter | null;
  itemId: string | null;
  notificationId: string | null;
  windowPosition: string | null;
  administration?: never;
}

export type KnowledgeTab = "all" | "drafts" | "archived";
export interface AccountKnowledgeDestination extends AccountTarget {
  view: "knowledge";
  knowledgeTab: KnowledgeTab;
  knowledgeDocId: string | null;
  knowledgeFolderId: string | null;
  knowledgeTag: string | null;
  administration?: never;
}

export type AccountDestination =
  | AccountWorkbenchDestination
  | AccountNotificationsDestination
  | AccountInboxDestination
  | AccountKnowledgeDestination;

/** Position tokens are navigation coordinates, not an authorization grant. */
export function isNotificationWindowPosition(value: string): boolean {
  return value.length <= 2048 && /^ni1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(value);
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Shared-context versions are positive signed-64-bit decimal strings.
function memoryVersion(value: string): boolean {
  return /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;
}

function decodeHelpHash(hash: string): string | null {
  if (!hash) return null;
  try {
    const value = decodeURIComponent(hash.slice(1));
    return value.length <= 2048 ? value : null;
  } catch {
    return null;
  }
}

function containsControlCharacters(value: string): boolean {
  return [...value].some((character) => character.charCodeAt(0) < 32);
}

function validHelpPage(value: string | null): value is string {
  return value !== null && value.length > 0 && value.length <= 512 &&
    value.split("/").every((segment) => segment.length > 0 && segment !== "." && segment !== ".." && !segment.includes("\\") && !containsControlCharacters(segment));
}

export function parseAccountPath(path: string): AccountDestination | null {
  if (!/^\/account(?:[?#]|$)/.test(path)) return null;
  const url = new URL(path, "https://account.invalid");
  if (url.pathname !== "/account" || url.origin !== "https://account.invalid") return null;
  const { searchParams: query } = url;
  if ([...query.keys()].some((key) => !["view", "issue", "administration", "filter", "notification", "source", "workspace", "item", "window", "help", "page", "q", "version", "tab", "doc", "folder", "tag"].includes(key) || query.getAll(key).length !== 1)) return null;
  const view = query.get("view") ?? "current";
  if (view !== "current" && view !== "participating" && view !== "notifications" && view !== "inbox" && view !== "knowledge") return null;
  const help = query.get("help");
  if (help !== null) {
    const helpHash = decodeHelpHash(url.hash);
    if ((help !== "docs" && help !== "changelog") || view !== "current" || query.has("issue") || query.has("administration") || url.hash && !helpHash) return null;
    const allowedKeys = help === "docs" ? ["view", "help", "page", "q"] : ["view", "help", "version"];
    if ([...query.keys()].some((key) => !allowedKeys.includes(key))) return null;
    const page = query.get("page");
    const searchQuery = query.get("q");
    const version = query.get("version");
    if (help === "docs") {
      if (version !== null || page !== null && !validHelpPage(page) || searchQuery !== null && searchQuery.length > 512) return null;
      return {
        view: "current", issueId: null, commentId: null, help,
        ...(page !== null ? { helpPage: page } : {}),
        ...(searchQuery !== null ? { helpQuery: searchQuery } : {}),
        ...(helpHash !== null ? { helpAnchor: helpHash } : {}),
      };
    }
    if (page !== null || searchQuery !== null || version !== null && (version.length === 0 || version.length > 128 || containsControlCharacters(version))) return null;
    return {
      view: "current", issueId: null, commentId: null, help,
      ...(version !== null ? { helpVersion: version } : {}),
      ...(helpHash !== null ? { helpReleaseId: helpHash } : {}),
    };
  }
  if (query.has("page") || query.has("q") || query.has("version")) return null;
  if (view === "knowledge") {
    if ([...query.keys()].some((key) => !["view", "tab", "doc", "folder", "tag"].includes(key)) || url.hash) return null;
    const rawTab = query.get("tab") ?? "all";
    if (rawTab !== "all" && rawTab !== "drafts" && rawTab !== "archived") return null;
    const docId = query.get("doc");
    if (docId !== null && !uuid.test(docId)) return null;
    const folderId = query.get("folder");
    if (folderId !== null && folderId !== "unfiled" && !uuid.test(folderId)) return null;
    const tag = query.get("tag");
    if (tag !== null && (tag.length === 0 || tag.length > 64 || containsControlCharacters(tag))) return null;
    return {
      view: "knowledge",
      issueId: null,
      commentId: null,
      knowledgeTab: rawTab,
      knowledgeDocId: docId?.toLowerCase() ?? null,
      knowledgeFolderId: folderId ? (folderId === "unfiled" ? "unfiled" : folderId.toLowerCase()) : null,
      knowledgeTag: tag,
    };
  }
  if (["tab", "doc", "folder", "tag"].some((key) => query.has(key))) return null;
  if (view !== "inbox" && ["source", "workspace", "item", "window"].some((key) => query.has(key))) return null;
  if (view !== "notifications" && view !== "inbox" && (query.has("filter") || query.has("notification"))) return null;
  const notificationView = query.get("filter") ?? "unread";
  if (view !== "inbox" && !isCollaborationNotificationView(notificationView)) return null;
  const notificationId = query.get("notification");
  if (notificationId !== null && !uuid.test(notificationId)) return null;
  const issueId = query.get("issue");
  if (issueId !== null && !uuid.test(issueId)) return null;
  if (query.has("administration")) {
    if (query.get("administration") !== "collaboration" || view !== "current" || url.hash) return null;
    return { view, administration: true, issueId: issueId?.toLowerCase() ?? null, commentId: null };
  }
  const target = { issueId: issueId?.toLowerCase() ?? null, commentId: null };
  let inbox: AccountInboxDestination | null = null;
  if (view === "inbox") {
    const source = query.get("source");
    const workspaceId = query.get("workspace");
    const itemId = query.get("item");
    const windowPosition = query.get("window");
    const filter = query.get("filter");
    if (source !== null && source !== "actionable" && source !== "workspace" && source !== "collaboration") return null;
    if (workspaceId !== null && !uuid.test(workspaceId)) return null;
    if (itemId !== null && !uuid.test(itemId)) return null;
    if (!source && (filter !== null || itemId !== null || notificationId !== null || issueId !== null || windowPosition !== null || url.hash)) return null;
    if (source === "actionable" && (filter !== null || windowPosition !== null || (itemId !== null && notificationId !== null))) return null;
    if (source === "workspace" && (!workspaceId || notificationId !== null || windowPosition !== null ||
      (filter !== null && !["all", "unread", "snoozed", "archived"].includes(filter)))) return null;
    if (source === "collaboration" && (itemId !== null || workspaceId !== null || (filter !== null && !isCollaborationNotificationView(filter)))) return null;
    if (windowPosition !== null && !isNotificationWindowPosition(windowPosition)) return null;
    inbox = { view, source, workspaceId: workspaceId?.toLowerCase() ?? null, itemId: itemId?.toLowerCase() ?? null,
      notificationId: notificationId?.toLowerCase() ?? null, windowPosition,
      inboxFilter: source && source !== "actionable" ? (filter ?? (source === "workspace" ? "all" : "unread")) as InboxFilter : null, ...target };
  }
  const destination: AccountDestination = inbox ?? (view === "notifications"
    ? { view, notificationView: notificationView as CollaborationNotificationView, notificationId: notificationId?.toLowerCase() ?? null, ...target }
    : { view: view as AccountView, ...target });
  if (url.hash === "#description" || url.hash === "#memory" || url.hash === "#knowledge") {
    return issueId ? { ...destination, anchor: url.hash.slice(1) as "description" | "memory" | "knowledge" } : null;
  }
  if (url.hash.startsWith("#memory-v")) {
    const version = url.hash.slice("#memory-v".length);
    return issueId && memoryVersion(version) ? { ...destination, memoryVersion: version } : null;
  }
  if (url.hash.startsWith("#knowledge-")) {
    const knowledgeCandidateId = url.hash.slice("#knowledge-".length);
    return issueId && uuid.test(knowledgeCandidateId) ? { ...destination, knowledgeCandidateId: knowledgeCandidateId.toLowerCase() } : null;
  }
  if (url.hash.startsWith("#run-")) {
    const runId = url.hash.slice("#run-".length);
    return issueId && uuid.test(runId) ? { ...destination, runId: runId.toLowerCase() } : null;
  }
  if (url.hash.startsWith("#delivery-")) {
    const submissionId = url.hash.slice("#delivery-".length);
    return issueId && uuid.test(submissionId) ? { ...destination, submissionId: submissionId.toLowerCase() } : null;
  }
  if (url.hash.startsWith("#information-")) {
    const informationHandoffId = url.hash.slice("#information-".length);
    return issueId && uuid.test(informationHandoffId) ? { ...destination, informationHandoffId: informationHandoffId.toLowerCase() } : null;
  }
  const commentId = url.hash ? url.hash.slice("#comment-".length) : null;
  if (url.hash && (!issueId || !url.hash.startsWith("#comment-") || !uuid.test(commentId ?? ""))) return null;
  return { ...destination, commentId: commentId?.toLowerCase() ?? null };
}

export function accountPath(input: Partial<AccountDestination> = {}): string {
  if (input.help !== undefined) {
    const hasOtherTarget = [input.issueId, input.commentId, input.runId, input.submissionId, input.informationHandoffId, input.anchor, input.memoryVersion, input.knowledgeCandidateId, input.administration].some(Boolean);
    if ((input.help !== "docs" && input.help !== "changelog") || input.view && input.view !== "current" || hasOtherTarget) {
      throw new TypeError("Invalid account help destination");
    }

    const query = new URLSearchParams({ view: "current", help: input.help });
    let hash = "";
    if (input.help === "docs") {
      if (input.helpPage && !validHelpPage(input.helpPage) || input.helpVersion || input.helpReleaseId) {
        throw new TypeError("Invalid documentation destination");
      }
      if (input.helpPage) query.set("page", input.helpPage);
      if (input.helpQuery !== undefined) {
        if (input.helpQuery.length > 512) throw new TypeError("Invalid documentation query");
        query.set("q", input.helpQuery);
      }
      if (input.helpAnchor) hash = `#${encodeURIComponent(input.helpAnchor)}`;
    } else {
      if (input.helpPage || input.helpQuery || input.helpAnchor || input.helpVersion !== undefined && (input.helpVersion.length === 0 || input.helpVersion.length > 128 || containsControlCharacters(input.helpVersion))) {
        throw new TypeError("Invalid changelog destination");
      }
      if (input.helpVersion) query.set("version", input.helpVersion);
      if (input.helpReleaseId) hash = `#${encodeURIComponent(input.helpReleaseId)}`;
    }
    if (input.helpAnchor && input.helpReleaseId || input.helpReleaseId && input.helpReleaseId.length > 2048) {
      throw new TypeError("Invalid account help anchor");
    }
    const path = `/account?${query}${hash}`;
    if (!parseAccountPath(path)) throw new TypeError("Invalid account help destination");
    return path;
  }
  if (input.helpPage || input.helpQuery || input.helpVersion || input.helpReleaseId || input.helpAnchor) {
    throw new TypeError("Help parameters require a help destination");
  }
  if ([input.runId, input.submissionId, input.informationHandoffId, input.commentId, input.anchor, input.memoryVersion, input.knowledgeCandidateId].filter(Boolean).length > 1) throw new TypeError("Invalid account destination");
  const query = new URLSearchParams({ view: input.view ?? "current" });
  if (input.view === "notifications") {
    query.set("filter", input.notificationView ?? "unread");
    if (input.notificationId) query.set("notification", input.notificationId.toLowerCase());
  }
  if (input.view === "inbox") {
    if (input.source) query.set("source", input.source);
    if (input.workspaceId) query.set("workspace", input.workspaceId.toLowerCase());
    if (input.source && input.source !== "actionable") query.set("filter", input.inboxFilter ?? (input.source === "workspace" ? "all" : "unread"));
    else if (input.inboxFilter) throw new TypeError("Invalid account destination");
    if (input.itemId) query.set("item", input.itemId.toLowerCase());
    if (input.notificationId) query.set("notification", input.notificationId.toLowerCase());
    if (input.windowPosition) query.set("window", input.windowPosition);
  }
  if (input.view === "knowledge") {
    if (input.knowledgeTab && input.knowledgeTab !== "all") query.set("tab", input.knowledgeTab);
    if (input.knowledgeDocId) query.set("doc", input.knowledgeDocId.toLowerCase());
    if (input.knowledgeFolderId) {
      query.set("folder", input.knowledgeFolderId === "unfiled" ? "unfiled" : input.knowledgeFolderId.toLowerCase());
    }
    if (input.knowledgeTag) query.set("tag", input.knowledgeTag);
  }
  if (input.administration) query.set("administration", "collaboration");
  if (input.issueId) query.set("issue", input.issueId.toLowerCase());
  const hash = input.informationHandoffId ? `#information-${input.informationHandoffId.toLowerCase()}`
    : input.submissionId ? `#delivery-${input.submissionId.toLowerCase()}` : input.runId ? `#run-${input.runId.toLowerCase()}`
    : input.commentId ? `#comment-${input.commentId.toLowerCase()}`
      : input.memoryVersion ? `#memory-v${input.memoryVersion}`
        : input.knowledgeCandidateId ? `#knowledge-${input.knowledgeCandidateId.toLowerCase()}`
          : input.anchor ? `#${input.anchor}` : "";
  const path = `/account?${query}${hash}`;
  if (!parseAccountPath(path)) throw new TypeError("Invalid account destination");
  return path;
}

/** One tab, but independent scroll/view state for every selected issue and list. */
export function accountRouteKey(path: string): string | null {
  const parsed = parseAccountPath(path);
  if (!parsed) return null;
  if (parsed.help === "docs") return accountPath({ help: "docs", helpPage: parsed.helpPage });
  if (parsed.help === "changelog") return accountPath({ help: "changelog" });
  if (parsed.view === "inbox") return inboxPath({ source: parsed.source, workspaceId: parsed.workspaceId,
    inboxFilter: parsed.inboxFilter, itemId: parsed.itemId, notificationId: parsed.notificationId,
    windowPosition: parsed.windowPosition, issueId: parsed.issueId });
  if (parsed.view === "knowledge") return knowledgePath({
    knowledgeTab: parsed.knowledgeTab,
    knowledgeDocId: parsed.knowledgeDocId,
    knowledgeFolderId: parsed.knowledgeFolderId,
    knowledgeTag: parsed.knowledgeTag,
  });
  return parsed.view === "notifications"
    ? accountPath({ view: parsed.view, notificationView: parsed.notificationView, notificationId: parsed.notificationId, issueId: parsed.issueId })
    : accountPath({ view: parsed.view, issueId: parsed.issueId, administration: parsed.administration });
}

export function clearAccountTargetAnchors<T extends Partial<AccountDestination>>(
  destination: T,
): T {
  return {
    ...destination,
    runId: null,
    submissionId: null,
    informationHandoffId: null,
    commentId: null,
    anchor: undefined,
    memoryVersion: null,
    knowledgeCandidateId: null,
  };
}

export function inboxPath(input: Omit<Partial<AccountInboxDestination>, "view"> = {}): string {
  return accountPath({ ...input, view: "inbox" });
}

export function knowledgePath(input: Omit<Partial<AccountKnowledgeDestination>, "view"> = {}): string {
  return accountPath({ ...input, view: "knowledge" });
}

export function legacyNotificationsToInbox(destination: AccountNotificationsDestination): AccountInboxDestination {
  return { ...destination, view: "inbox", source: "collaboration", workspaceId: null,
    inboxFilter: destination.notificationView, itemId: null, windowPosition: null };
}
