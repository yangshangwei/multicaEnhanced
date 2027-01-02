// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import {
  bindChatHostWorkspaceSlug,
  CHAT_MIN_H,
  CHAT_MIN_W,
  createChatStore,
  DEFAULT_CHAT_WORKBENCH,
  DRAFT_NEW_SESSION,
  getChatHostWorkspaceSlug,
  type ChatWorkbenchPreferences,
} from "./store";
import { resetAllRegisteredDrafts } from "../drafts/cleanup-registry";
import type { StorageAdapter } from "../types";
import type { Attachment } from "../types";

function memStorage(): StorageAdapter {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => {
      m.set(k, v);
    },
    removeItem: (k) => {
      m.delete(k);
    },
  };
}

function makeAttachment(id: string): Attachment {
  return {
    id,
    workspace_id: "ws-1",
    issue_id: null,
    comment_id: null,
    chat_session_id: null,
    chat_message_id: null,
    uploader_type: "member",
    uploader_id: "user-1",
    filename: `${id}.png`,
    url: `/uploads/${id}.png`,
    download_url: `/api/attachments/${id}/download`,
    markdown_url: `/api/attachments/${id}/download`,
    content_type: "image/png",
    size_bytes: 1,
    created_at: new Date(0).toISOString(),
  };
}

// The pre-MUL-4864 scheme kept one new-chat draft per agent, in `__new__:<id>`
// slots. Those slots have no timestamp, so on upgrade only one can survive:
// the one for the agent the workspace has selected — the draft the user would
// have been shown. The rest were the invisible multi-draft state, and go.
describe("chat store — legacy per-agent new-chat draft migration", () => {
  const DRAFTS_KEY = "multica:chat:drafts";
  const ATTACHMENTS_KEY = "multica:chat:draft-attachments";
  const AGENT_KEY = "multica:chat:selectedAgentId";

  it("adopts the selected agent's legacy draft into the single new-chat slot", () => {
    const storage = memStorage();
    storage.setItem(AGENT_KEY, "agent-1");
    storage.setItem(
      DRAFTS_KEY,
      JSON.stringify({ "__new__:agent-1": "mine", "__new__:agent-2": "other" }),
    );

    const store = createChatStore({ storage });

    expect(store.getState().inputDrafts).toEqual({ [DRAFT_NEW_SESSION]: "mine" });
  });

  it("migrates the matching attachments with the text, not another agent's", () => {
    const storage = memStorage();
    storage.setItem(AGENT_KEY, "agent-1");
    storage.setItem(DRAFTS_KEY, JSON.stringify({ "__new__:agent-1": "mine" }));
    storage.setItem(
      ATTACHMENTS_KEY,
      JSON.stringify({
        "__new__:agent-1": [makeAttachment("att-mine")],
        "__new__:agent-2": [makeAttachment("att-other")],
      }),
    );

    const store = createChatStore({ storage });

    // Legacy bare Attachment rows load as `uploaded` entries (MUL-5181 L2).
    expect(
      store
        .getState()
        .inputDraftAttachments[DRAFT_NEW_SESSION]?.map((u) =>
          u.status === "uploaded" ? u.attachment.id : u.clientUploadId,
        ),
    ).toEqual(["att-mine"]);
    expect(store.getState().inputDraftAttachments["__new__:agent-2"]).toBeUndefined();
  });

  it("persists the migration so the legacy slots do not come back on reload", () => {
    const storage = memStorage();
    storage.setItem(AGENT_KEY, "agent-1");
    storage.setItem(
      DRAFTS_KEY,
      JSON.stringify({ "__new__:agent-1": "mine", "__new__:agent-2": "other" }),
    );

    createChatStore({ storage });
    // A second store reads what the first one wrote — this is the reload.
    const reloaded = createChatStore({ storage });

    expect(JSON.parse(storage.getItem(DRAFTS_KEY) ?? "{}")).toEqual({ [DRAFT_NEW_SESSION]: "mine" });
    expect(reloaded.getState().inputDrafts).toEqual({ [DRAFT_NEW_SESSION]: "mine" });
  });

  it("drops every legacy slot when no agent is selected", () => {
    const storage = memStorage();
    storage.setItem(DRAFTS_KEY, JSON.stringify({ "__new__:agent-1": "a", "__new__:agent-2": "b" }));

    const store = createChatStore({ storage });

    expect(store.getState().inputDrafts).toEqual({});
    expect(storage.getItem(DRAFTS_KEY)).toBeNull();
  });

  it("leaves real session drafts untouched", () => {
    const storage = memStorage();
    storage.setItem(AGENT_KEY, "agent-1");
    storage.setItem(
      DRAFTS_KEY,
      JSON.stringify({ "session-a": "draft A", "session-b": "draft B", "__new__:agent-1": "mine" }),
    );

    const store = createChatStore({ storage });

    expect(store.getState().inputDrafts).toEqual({
      "session-a": "draft A",
      "session-b": "draft B",
      [DRAFT_NEW_SESSION]: "mine",
    });
  });

  it("keeps a current-scheme draft rather than overwriting it with a legacy one", () => {
    const storage = memStorage();
    storage.setItem(AGENT_KEY, "agent-1");
    storage.setItem(
      DRAFTS_KEY,
      JSON.stringify({ [DRAFT_NEW_SESSION]: "current", "__new__:agent-1": "stale" }),
    );

    const store = createChatStore({ storage });

    expect(store.getState().inputDrafts).toEqual({ [DRAFT_NEW_SESSION]: "current" });
  });

  it("does not touch storage when there is nothing to migrate", () => {
    const storage = memStorage();
    storage.setItem(DRAFTS_KEY, JSON.stringify({ [DRAFT_NEW_SESSION]: "typed" }));
    const before = storage.getItem(DRAFTS_KEY);

    createChatStore({ storage });

    expect(storage.getItem(DRAFTS_KEY)).toBe(before);
  });
});

describe("chat store — open/closed default", () => {
  it("starts closed when no preference is stored", () => {
    const store = createChatStore({ storage: memStorage() });
    expect(store.getState().isOpen).toBe(false);
  });

  it("honours an explicit stored 'open' preference", () => {
    const storage = memStorage();
    storage.setItem("multica:chat:isOpen", "true");
    const store = createChatStore({ storage });
    expect(store.getState().isOpen).toBe(true);
  });

  it("persists a toggle so the choice survives reload", () => {
    const storage = memStorage();
    const store = createChatStore({ storage });
    store.getState().setOpen(true);
    expect(storage.getItem("multica:chat:isOpen")).toBe("true");

    const reloaded = createChatStore({ storage });
    expect(reloaded.getState().isOpen).toBe(true);
  });
});

describe("floating chat window", () => {
  it("only marks a previously open window as minimized and restores the same session", () => {
    const storage = memStorage();
    storage.setItem("multica:chat:isOpen", "false");
    const store = createChatStore({ storage });
    const chat = store.getState();
    chat.setOpen(false);
    expect(store.getState().isMinimized).toBe(false);
    chat.setActiveSession("session-a");
    chat.setInputDraft("session-a", "Unsent");
    chat.setOpen(true);
    chat.setOpen(false);
    expect(store.getState()).toMatchObject({ isOpen: false, isMinimized: true });
    chat.toggle();
    expect(store.getState()).toMatchObject({
      isOpen: true, isMinimized: false, activeSessionId: "session-a", inputDrafts: { "session-a": "Unsent" },
    });
    chat.toggle();
    expect(store.getState().isMinimized).toBe(true);
    chat.setFloatingChatEnabled(false);
    chat.setFloatingChatEnabled(true);
    expect(store.getState()).toMatchObject({ isOpen: false, isMinimized: false });
  });

  it("keeps minimized windows local to their workspace and clears them on logout", () => {
    const store = createChatStore({ storage: memStorage() });
    const chat = store.getState();
    const releaseA = bindChatHostWorkspaceSlug("space-a");
    chat.setOpen(true);
    chat.toggle();
    const releaseB = bindChatHostWorkspaceSlug("space-b");
    try {
      releaseA();
      expect(getChatHostWorkspaceSlug()).toBe("space-b");
      expect(store.getState()).toMatchObject({ isOpen: false, isMinimized: false });
      chat.setOpen(true);
    } finally {
      releaseB();
    }
    const releaseAgain = bindChatHostWorkspaceSlug("space-a");
    try {
      expect(store.getState()).toMatchObject({ isOpen: false, isMinimized: true });
      resetAllRegisteredDrafts();
      expect(store.getState().isMinimized).toBe(false);
    } finally {
      releaseAgain();
    }
    expect(getChatHostWorkspaceSlug()).toBeNull();
  });

  it("preserves the last manual position and size across maximize, restore and reload", () => {
    const storage = memStorage();
    const store = createChatStore({ storage });
    expect(store.getState()).toMatchObject({ chatWidth: 420, chatHeight: 600, chatPosition: null });
    expect([CHAT_MIN_W, CHAT_MIN_H]).toEqual([360, 420]);
    store.getState().setChatBounds(0, 91, 514, 536);
    store.getState().setExpanded(true);
    const restored = createChatStore({ storage });
    expect(restored.getState().isExpanded).toBe(true);
    restored.getState().setExpanded(false);
    expect(restored.getState()).toMatchObject({ chatWidth: 514, chatHeight: 536, chatPosition: { x: 0, y: 91 } });
    restored.getState().setChatSize(390, 500);
    expect(createChatStore({ storage }).getState()).toMatchObject({
      chatWidth: 390, chatHeight: 500, chatPosition: { x: 0, y: 91 },
    });
  });

  it("ignores invalid bounds and reads valid legacy dimensions independently", () => {
    const storage = memStorage();
    storage.setItem("multica:chat:width", "380");
    storage.setItem("multica:chat:height", "Infinity");
    storage.setItem("multica:chat:position", '{"x":-5,"y":0}');
    const store = createChatStore({ storage });
    store.getState().setChatBounds(NaN, 10, 500, 500);
    store.getState().setChatBounds(20, 10, 500, -1);
    expect(store.getState()).toMatchObject({ chatWidth: 380, chatHeight: 600, chatPosition: null });
    storage.setItem("multica:chat:position", "{");
    expect(createChatStore({ storage }).getState().chatPosition).toBeNull();
  });
});

describe("chat store — workbench", () => {
  const prefs: ChatWorkbenchPreferences = {
    layout: "focus",
    sessionIds: ["second", "first"],
    columns: 2,
    fontSize: 16,
  };

  it("restores the ordered panels and layout only for their workspace and viewer", () => {
    const storage = memStorage();
    const chat = createChatStore({ storage }).getState();
    chat.setActiveSession("ordinary");
    chat.setWorkbench("ws", "viewer", prefs);
    const reloaded = createChatStore({ storage }).getState();
    expect(reloaded.getWorkbench("ws", "viewer")).toEqual(prefs);
    expect(reloaded.getWorkbench("other", "viewer")).toEqual(DEFAULT_CHAT_WORKBENCH);
    expect(reloaded.getWorkbench("ws", "other")).toEqual(DEFAULT_CHAT_WORKBENCH);
    expect(reloaded.activeSessionId).toBe("ordinary");
  });

  it("repairs malformed fields independently and deduplicates before applying the limit", () => {
    const storage = memStorage();
    const chat = createChatStore({ storage }).getState();
    const key = "multica:chat:workbench:ws:viewer";
    storage.setItem(key, "{");
    expect(chat.getWorkbench("ws", "viewer")).toEqual({
      layout: "parallel", sessionIds: [], columns: 0, fontSize: 14,
    });
    storage.setItem(key, JSON.stringify({
      layout: "invalid", columns: -2, fontSize: 13,
      sessionIds: ["b", 42, " ", "a", "b", null, "c", "d", "e", "f", "g"],
    }));
    expect(chat.getWorkbench("ws", "viewer")).toEqual({
      layout: "parallel", sessionIds: ["b", "a", "c", "d", "e", "f"], columns: 0, fontSize: 13,
    });
  });

  it("does not store message data or share a slot while identity is unresolved", () => {
    const storage = memStorage();
    const chat = createChatStore({ storage }).getState();
    const mixed = { ...prefs, messages: ["private"] };
    chat.setWorkbench("ws", "", mixed);
    chat.setWorkbench("", "viewer", mixed);
    expect(chat.getWorkbench("ws", "")).toEqual(DEFAULT_CHAT_WORKBENCH);
    expect(chat.getWorkbench("", "viewer")).toEqual(DEFAULT_CHAT_WORKBENCH);
    chat.setWorkbench("ws", "viewer", mixed);
    expect(JSON.parse(storage.getItem("multica:chat:workbench:ws:viewer") ?? "null")).toEqual(prefs);
  });
});

describe("chat store — selected project", () => {
  it("persists and clears the next chat's project per workspace", () => {
    const storage = memStorage();
    const store = createChatStore({ storage });

    store.getState().setSelectedProjectId("project-1");
    expect(storage.getItem("multica:chat:selectedProjectId")).toBe("project-1");
    expect(createChatStore({ storage }).getState().selectedProjectId).toBe("project-1");

    store.getState().setSelectedProjectId(null);
    expect(storage.getItem("multica:chat:selectedProjectId")).toBeNull();
  });
});

describe("chat store — draft attachments", () => {
  let store: ReturnType<typeof createChatStore>;

  beforeEach(() => {
    store = createChatStore({ storage: memStorage() });
  });

  it("deduplicates attachment drafts by id", () => {
    store.getState().addInputDraftAttachment("draft-1", makeAttachment("att-1"));
    store.getState().addInputDraftAttachment("draft-1", {
      ...makeAttachment("att-1"),
      filename: "updated.png",
    });

    expect(store.getState().inputDraftAttachments["draft-1"]).toHaveLength(1);
    expect(store.getState().inputDraftAttachments["draft-1"]?.[0]?.filename).toBe("updated.png");
  });

  it("clearInputDraft clears both text and attachment records", () => {
    store.getState().setInputDraft("draft-1", "hello");
    store.getState().addInputDraftAttachment("draft-1", makeAttachment("att-1"));

    store.getState().clearInputDraft("draft-1");

    expect(store.getState().inputDrafts["draft-1"]).toBeUndefined();
    expect(store.getState().inputDraftAttachments["draft-1"]).toBeUndefined();
  });
});

describe("chat store — floating window preference", () => {
  it("defaults ON when no preference is stored", () => {
    const store = createChatStore({ storage: memStorage() });
    expect(store.getState().floatingChatEnabled).toBe(true);
  });

  it("honours an explicit stored 'false' preference (opt-out)", () => {
    const storage = memStorage();
    storage.setItem("multica:chat:floatingChatEnabled", "false");
    const store = createChatStore({ storage });
    expect(store.getState().floatingChatEnabled).toBe(false);
  });

  it("honours an explicit stored 'true' preference", () => {
    const storage = memStorage();
    storage.setItem("multica:chat:floatingChatEnabled", "true");
    const store = createChatStore({ storage });
    expect(store.getState().floatingChatEnabled).toBe(true);
  });

  it("persists an enable, then collapses an open overlay when disabled again", () => {
    const storage = memStorage();
    storage.setItem("multica:chat:floatingChatEnabled", "true");
    storage.setItem("multica:chat:isOpen", "true");
    const store = createChatStore({ storage });
    expect(store.getState().floatingChatEnabled).toBe(true);
    expect(store.getState().isOpen).toBe(true);

    store.getState().setFloatingChatEnabled(false);
    expect(store.getState().floatingChatEnabled).toBe(false);
    expect(store.getState().isOpen).toBe(false);
    expect(storage.getItem("multica:chat:floatingChatEnabled")).toBe("false");

    // A fresh store rehydrates the persisted preference.
    const reopened = createChatStore({ storage });
    expect(reopened.getState().floatingChatEnabled).toBe(false);

    store.getState().setFloatingChatEnabled(true);
    expect(store.getState().floatingChatEnabled).toBe(true);
    expect(storage.getItem("multica:chat:floatingChatEnabled")).toBe("true");
  });
});

// The ledger is what makes a durable draft restore (#5219) apply at most once.
// A consume request can be lost — retries exhausted, app closed mid-flight — and
// the row then comes back on the next fetch. Without a record that survives the
// reload, the prompt would be restored into the composer a second time, after
// the user has already sent it.
describe("chat store — applied draft-restore ledger", () => {
  it("survives a reload so a lost consume cannot re-offer the restore", () => {
    const storage = memStorage();
    const store = createChatStore({ storage });

    store.getState().markDraftRestoreApplied("restore-1");
    expect(store.getState().appliedDraftRestoreIds).toEqual(["restore-1"]);

    const reloaded = createChatStore({ storage });
    expect(reloaded.getState().appliedDraftRestoreIds).toEqual(["restore-1"]);
  });

  it("is idempotent and drops the entry once the row is confirmed gone", () => {
    const store = createChatStore({ storage: memStorage() });

    store.getState().markDraftRestoreApplied("restore-1");
    store.getState().markDraftRestoreApplied("restore-1");
    expect(store.getState().appliedDraftRestoreIds).toEqual(["restore-1"]);

    store.getState().forgetDraftRestoreApplied("restore-1");
    expect(store.getState().appliedDraftRestoreIds).toEqual([]);
  });

  // Every entry in here is an unconfirmed consume: its row is still on the
  // server. Evicting one to cap the ledger would re-arm the restore it was
  // suppressing — the next fetch offers an already-applied prompt again and the
  // user can send it twice. Only server confirmation may compact this.
  it("never evicts an unconfirmed entry, however many pile up", () => {
    const store = createChatStore({ storage: memStorage() });
    for (let i = 0; i < 60; i++) store.getState().markDraftRestoreApplied(`r-${i}`);

    const ids = store.getState().appliedDraftRestoreIds;
    expect(ids).toHaveLength(60);
    expect(ids[0]).toBe("r-0");
    expect(ids[59]).toBe("r-59");

    // The one exit: the server confirmed the row is gone.
    store.getState().forgetDraftRestoreApplied("r-0");
    expect(store.getState().appliedDraftRestoreIds).toHaveLength(59);
    expect(store.getState().appliedDraftRestoreIds[0]).toBe("r-1");
  });
});

// Coordinator-owned upload lifecycle in the draft slots (MUL-5181 L2).
describe("chat store — draft upload ops", () => {
  const ATTACHMENTS_KEY = "multica:chat:draft-attachments";

  function freshStore() {
    const storage = memStorage();
    return { storage, store: createChatStore({ storage }) };
  }

  it("add → settle keeps the clientUploadId and strips the signed download_url", () => {
    const { storage, store } = freshStore();
    const s = store.getState();
    s.addInputDraftUpload("session-1", {
      clientUploadId: "c1",
      status: "uploading",
      filename: "shot.png",
      size: 9,
    });
    expect(store.getState().inputDraftAttachments["session-1"]?.[0]?.status).toBe("uploading");

    s.settleInputDraftUpload("session-1", "c1", {
      ...makeAttachment("att-1"),
      download_url: "/uploads/att-1.png?Signature=short-lived",
    });

    const settled = store.getState().inputDraftAttachments["session-1"]?.[0];
    expect(settled).toMatchObject({ clientUploadId: "c1", status: "uploaded" });
    expect(settled?.status === "uploaded" && settled.attachment.id).toBe("att-1");
    // Drafts survive restarts; a response-scoped signed URL must not.
    expect(settled?.status === "uploaded" && settled.attachment.download_url).toBe("");
    // And the persisted blob agrees with memory.
    expect(storage.getItem(ATTACHMENTS_KEY)).toContain('"c1"');
    expect(storage.getItem(ATTACHMENTS_KEY)).not.toContain("Signature=");
  });

  it("addInputDraftUpload dedupes by clientUploadId", () => {
    const { store } = freshStore();
    const s = store.getState();
    const placeholder = {
      clientUploadId: "c1",
      status: "uploading" as const,
      filename: "a.png",
      size: 1,
    };
    s.addInputDraftUpload("session-1", placeholder);
    s.addInputDraftUpload("session-1", placeholder);
    expect(store.getState().inputDraftAttachments["session-1"]).toHaveLength(1);
  });

  it("failInputDraftUpload marks the placeholder failed with its reason", () => {
    const { store } = freshStore();
    const s = store.getState();
    s.addInputDraftUpload("session-1", {
      clientUploadId: "c1",
      status: "uploading",
      filename: "a.png",
      size: 1,
    });
    s.failInputDraftUpload("session-1", "c1", "network down");
    expect(store.getState().inputDraftAttachments["session-1"]?.[0]).toMatchObject({
      status: "failed",
      error: "network down",
      filename: "a.png",
    });
  });

  it("removeInputDraftUpload drops the entry and prunes an empty slot", () => {
    const { storage, store } = freshStore();
    const s = store.getState();
    s.addInputDraftUpload("session-1", {
      clientUploadId: "c1",
      status: "uploading",
      filename: "a.png",
      size: 1,
    });
    s.removeInputDraftUpload("session-1", "c1");
    expect(store.getState().inputDraftAttachments["session-1"]).toBeUndefined();
    expect(storage.getItem(ATTACHMENTS_KEY)).toBeNull();
  });

  it("appendToInputDraft lands after trimmed text, or bare on an empty slot", () => {
    const { store } = freshStore();
    const s = store.getState();
    s.setInputDraft("session-1", "wip text  \n");
    s.appendToInputDraft("session-1", "![shot.png](/api/attachments/att-1/download)");
    expect(store.getState().inputDrafts["session-1"]).toBe(
      "wip text\n\n![shot.png](/api/attachments/att-1/download)",
    );

    s.appendToInputDraft("session-2", "[doc.pdf](/api/attachments/att-2/download)");
    expect(store.getState().inputDrafts["session-2"]).toBe(
      "[doc.pdf](/api/attachments/att-2/download)",
    );
  });
});

describe("chat store — explicit host workspace slug binding", () => {
  it("isolates activeSessionId and drafts per explicit workspace slug and rehydrates on switch", () => {
    const storage = memStorage();
    const store = createChatStore({ storage });

    const unbindA = bindChatHostWorkspaceSlug("space-a");
    store.getState().setActiveSession("session-a");
    store.getState().setInputDraft("session-a", "Draft in A");
    expect(storage.getItem("multica:chat:activeSessionId:space-a")).toBe("session-a");

    const unbindB = bindChatHostWorkspaceSlug("space-b");
    expect(store.getState().activeSessionId).toBeNull();
    expect(store.getState().inputDrafts).toEqual({});
    store.getState().setActiveSession("session-b");
    store.getState().setInputDraft("session-b", "Draft in B");

    // Stale unbind from A must not disrupt B.
    unbindA();
    expect(store.getState().activeSessionId).toBe("session-b");

    // Switching back to A restores A's session and draft.
    const unbindA2 = bindChatHostWorkspaceSlug("space-a");
    expect(store.getState().activeSessionId).toBe("session-a");
    expect(store.getState().inputDrafts["session-a"]).toBe("Draft in A");

    unbindB();
    unbindA2();
    expect(store.getState().activeSessionId).toBeNull();
  });
});
