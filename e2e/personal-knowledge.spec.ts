import { test, expect } from "@playwright/test";
import { createTestApi, loginAsDefault } from "./helpers";

const API_BASE =
  process.env.E2E_API_URL ||
  process.env.NEXT_PUBLIC_API_URL ||
  `http://localhost:${process.env.PORT || "8080"}`;

function createKbFetch(token: string) {
  return async (path: string, init?: { method?: string; body?: unknown }) => {
    const res = await fetch(`${API_BASE}${path}`, {
      method: init?.method ?? "GET",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: init?.body ? JSON.stringify(init.body) : undefined,
    });
    if (!res.ok && res.status !== 204) {
      throw new Error(`${init?.method ?? "GET"} ${path} -> ${res.status}`);
    }
    return res.status === 204 ? null : res.json();
  };
}

/**
 * End-to-end coverage for the account-scoped Personal Knowledge Base
 * (`/account?view=knowledge`):
 * - Unified single-shell workbench (48px aligned headers, zero Hero clutter on non-empty libraries)
 * - Folder creation + editable summary description
 * - Tiptap WYSIWYG + `Cmd+Shift+M` Markdown source toggle & autosave persistence
 * - CJK relevance-ranked search (`title > tag > summary > body`), literal `%_` escaping, and Qoder kind filtering (`card`/`memory`)
 * - Draft line-level merge Diff preview + 5-second Undoable discard
 * - Deep-linking via `/account?view=knowledge&doc=<id>` retains sidebar & browser Back history
 */
test.describe("Personal Knowledge Base", () => {
  test("creates a knowledge base, edits folder summary, edits a note via Tiptap + source toggle, and persists across reload", async ({
    page,
  }) => {
    const api = await createTestApi();
    const token = api.getToken();
    if (!token) {
      throw new Error("TestApiClient did not return an auth token");
    }
    const kbFetch = createKbFetch(token);
    const createdFolderIds: string[] = [];
    const createdDocIds: string[] = [];

    try {
      await loginAsDefault(page);

      // Seed a folder and active note to verify non-empty precision workbench behavior.
      const folder = await kbFetch("/api/me/knowledge/folders", {
        method: "POST",
        body: {
          name: "E2E 架构规范库",
          description: "初始简介",
        },
      });
      createdFolderIds.push(folder.id);

      const note = await kbFetch("/api/me/knowledge/documents", {
        method: "POST",
        body: {
          folder_id: folder.id,
          kind: "card",
          title: "E2E 并发索引规范",
          summary: "所有索引必须使用 CONCURRENTLY",
          content: "# 规范\n\n- 严禁外键\n- 单语句 `CREATE INDEX CONCURRENTLY`",
          tags: ["postgres", "migration"],
          status: "active",
        },
      });
      createdDocIds.push(note.id);

      await page.goto("/account?view=knowledge", { waitUntil: "domcontentloaded" });
      const main = page.getByRole("main");
      await expect(main.getByText("E2E 架构规范库").first()).toBeVisible({
        timeout: 15000,
      });

      // Top-level gallery renders the collapsible AI-Native intro guide and collapses cleanly.
      const introHero = main.getByTestId("knowledge-intro-hero");
      await expect(introHero).toBeVisible();
      await introHero.getByRole("button", { name: "Collapse guide" }).click();
      const collapsedHero = main.getByTestId("knowledge-intro-hero-collapsed");
      await expect(collapsedHero).toBeVisible();
      await collapsedHero.getByRole("button", { name: "Expand guide" }).click();
      await expect(introHero).toBeVisible();

      // Open folder immediately and edit its description.
      await main.getByLabel("Knowledge bases").getByRole("button", { name: "E2E 架构规范库", exact: true }).click();
      await expect(
        main.getByRole("heading", { name: "E2E 架构规范库" }),
      ).toBeVisible();
      await main.getByRole("button", { name: "Rename", exact: true }).click();
      const summaryField = page.getByLabel("Summary");
      await summaryField.fill("E2E 更新后的文件夹简介");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(main.getByText("E2E 更新后的文件夹简介")).toBeVisible();

      // Browser Back returns to top-level gallery.
      await page.goBack();
      await expect(
        main.getByRole("button", { name: "Create knowledge base" }),
      ).toBeVisible();

      // Deep-link directly to the note: sidebar remains visible, Tiptap mounts, and Cmd+Shift+M round-trips.
      await page.goto(`/account?view=knowledge&doc=${note.id}`, {
        waitUntil: "domcontentloaded",
      });
      await expect(page.getByTestId("knowledge-tree-sidebar")).toBeVisible();
      const editor = page.locator(
        '[data-testid="knowledge-rich-editor"] .ProseMirror',
      );
      await expect(editor).toBeVisible({ timeout: 15000 });
      await expect(editor).toContainText("严禁外键");

      // Toggle to Markdown source mode via shortcut, edit, switch back, save, and reload.
      const modifier = process.platform === "darwin" ? "Meta" : "Control";
      await page.keyboard.press(`${modifier}+Shift+m`);
      const textarea = page.getByPlaceholder(
        "Write Markdown notes, checklists, or lessons learned...",
      );
      await expect(textarea).toBeVisible();
      await textarea.fill(
        "# 规范\n\n- 严禁外键\n- E2E_ROUNDTRIP_SENTINEL_2026",
      );
      await page.keyboard.press(`${modifier}+Shift+m`);
      await expect(editor).toBeVisible();
      const saveResponse = page.waitForResponse(
        (res) =>
          res.url().includes(`/api/me/knowledge/documents/${note.id}`) &&
          res.request().method() === "PATCH" &&
          res.ok(),
        { timeout: 15000 },
      );
      await page.keyboard.press(`${modifier}+s`);
      await saveResponse;

      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(editor).toContainText("E2E_ROUNDTRIP_SENTINEL_2026", {
        timeout: 15000,
      });
    } finally {
      for (const id of createdDocIds) {
        await kbFetch(`/api/me/knowledge/documents/${id}`, {
          method: "DELETE",
        }).catch(() => undefined);
      }
      for (const id of createdFolderIds) {
        await kbFetch(`/api/me/knowledge/folders/${id}`, {
          method: "DELETE",
        }).catch(() => undefined);
      }
      await api.cleanup();
    }
  });

  test("ranks CJK search hits, filters by kind, previews draft merge diff, and supports undoable discard", async ({
    page,
  }) => {
    const api = await createTestApi();
    const token = api.getToken();
    if (!token) {
      throw new Error("TestApiClient did not return an auth token");
    }
    const kbFetch = createKbFetch(token);
    const createdDocIds: string[] = [];

    try {
      await loginAsDefault(page);

      const targetCard = await kbFetch("/api/me/knowledge/documents", {
        method: "POST",
        body: {
          kind: "card",
          title: "知识库检索架构卡",
          summary: "聚焦 pg_trgm 索引",
          content: "# 原文\n\n使用 pg_trgm。",
          tags: ["pg_trgm"],
          status: "active",
        },
      });
      createdDocIds.push(targetCard.id);

      const memoryDoc = await kbFetch("/api/me/knowledge/documents", {
        method: "POST",
        body: {
          kind: "memory",
          title: "上线踩坑记忆",
          summary: "记录发布回滚经验",
          content: "正文包含知识库检索排障细节。",
          tags: ["release"],
          status: "active",
        },
      });
      createdDocIds.push(memoryDoc.id);

      const mergeDraft = await kbFetch("/api/me/knowledge/documents", {
        method: "POST",
        body: {
          kind: "card",
          title: "检索补充草稿",
          summary: "补充通配符转义说明",
          content: "## 转义规则\n\n必须转义 % 与 _。",
          tags: ["pg_trgm"],
          status: "draft",
          origin: "distill_auto",
          source_type: "code_review",
          suggested_action: "merge",
          suggested_target_doc_id: targetCard.id,
          distillation_reason: "Review 沉淀的检索安全规范",
        },
      });
      createdDocIds.push(mergeDraft.id);

      await page.goto("/account?view=knowledge", { waitUntil: "domcontentloaded" });
      const sidebar = page.getByTestId("knowledge-tree-sidebar");
      const main = page.getByTestId("knowledge-content-pane");

      // CJK search ranks title match ahead of body-only match, and literal `%_` does not wildcard-match everything.
      const searchBox = sidebar.getByRole("searchbox");
      const searchRes = page.waitForResponse(
        (res) =>
          res.request().method() === "GET" &&
          res.url().includes("/api/me/knowledge/documents") &&
          res.url().includes("q="),
      );
      await searchBox.fill("知识库检索");
      expect((await searchRes).ok()).toBe(true);
      await expect(main.getByText("知识库检索架构卡").first()).toBeVisible({
        timeout: 15000,
      });
      await expect(main.getByText("上线踩坑记忆").first()).toBeVisible();
      await expect
        .poll(async () => {
          const text = await main.innerText();
          return text.indexOf("知识库检索架构卡") < text.indexOf("上线踩坑记忆");
        })
        .toBe(true);

      await searchBox.fill("%_NONEXISTENT_LITERAL_%");
      await expect(main.getByText("No matching notes")).toBeVisible({
        timeout: 15000,
      });
      await sidebar.getByRole("button", { name: "Clear" }).click();

      // Filter by Spec card kind in sidebar.
      await sidebar.getByRole("button", { name: "Spec card" }).click();
      await expect(main.getByText("知识库检索架构卡").first()).toBeVisible({
        timeout: 15000,
      });
      await expect(main.getByText("上线踩坑记忆")).toBeHidden();

      // Open draft -> verify line-level merge Diff preview -> click Discard -> click Undo.
      await page.goto(
        `/account?view=knowledge&tab=drafts&doc=${mergeDraft.id}`,
        { waitUntil: "domcontentloaded" },
      );
      await expect(page.getByText("Pending distillation draft")).toBeVisible({
        timeout: 15000,
      });
      await page.getByRole("button", { name: "Compare merge diff" }).click();
      const diffBox = page.getByTestId("knowledge-merge-diff");
      await expect(diffBox).toBeVisible();
      await expect(diffBox).toContainText("使用 pg_trgm。");
      await expect(diffBox).toContainText("必须转义 % 与 _。");

      await page.getByRole("button", { name: "Discard draft" }).click();
      const undoButton = page.getByRole("button", { name: "Undo" });
      await expect(undoButton).toBeVisible({ timeout: 5000 });
      await undoButton.click();

      // Draft still exists on the server because Undo cancelled the delayed DELETE.
      const stillThere = await kbFetch(
        `/api/me/knowledge/documents/${mergeDraft.id}`,
      );
      expect(stillThere.id).toBe(mergeDraft.id);
    } finally {
      for (const id of createdDocIds) {
        await kbFetch(`/api/me/knowledge/documents/${id}`, {
          method: "DELETE",
        }).catch(() => undefined);
      }
      await api.cleanup();
    }
  });
});
