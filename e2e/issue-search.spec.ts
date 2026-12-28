import { randomUUID } from "node:crypto";
import { expect, test as base, type Locator, type Page, type Response } from "@playwright/test";
import pg from "pg";
import { TestApiClient, type TestTableIssueSeed } from "./fixtures";
import { switchToFullMode } from "./fixtures/sidebar-navigation";

type SearchLocale = "en" | "zh-Hans";
type ViewMode = "board" | "list" | "table" | "swimlane";
type SearchIssue = { id: string; title: string; number: number; identifier: string; status: string };
type SearchFixture = { api: TestApiClient; slug: string; userId: string };
type SearchRows = { total: number; next_cursor: string | null; rows: Array<{ issue: { id: string; title: string } }> };

const COPY = {
  en: {
    search: "Search title or issue ID…", clear: "Clear search", fields: "Title / issue ID",
    empty: "No matching issues", unavailable: "Search results unavailable", all: "All",
    members: "Members", assigned: "Assigned", created: "Created", issues: "Issues", my: "My Issues",
    moreViews: "More views", builtin: "Built-in",
    modes: { board: "Board", list: "List", table: "Table", swimlane: "Swimlane" },
    count: (total: number) => `Matching issues: ${total}`,
  },
  "zh-Hans": {
    search: "搜索标题或任务编号…", clear: "清空搜索", fields: "标题 / 任务编号",
    empty: "没有找到匹配的任务", unavailable: "暂时无法读取搜索结果", all: "全部",
    members: "成员", assigned: "已分配", created: "我创建的", issues: "任务", my: "我的任务",
    moreViews: "更多视图", builtin: "内置",
    modes: { board: "看板", list: "列表", table: "表格", swimlane: "泳道" },
    count: (total: number) => `${total} 个匹配任务`,
  },
};

async function verifySearchEnvironment(baseURL: string | undefined) {
  const database = process.env.TASK_DATABASE_NAME?.trim();
  const databaseURL = process.env.DATABASE_URL?.trim();
  const port = process.env.PORT?.trim();
  const frontendPort = process.env.FRONTEND_PORT?.trim();
  if (!database || !databaseURL || !baseURL || !port || !frontendPort) {
    throw new Error("Issue search E2E requires an explicitly recorded TASK_DATABASE_NAME, DATABASE_URL, PORT, FRONTEND_PORT and browser target");
  }
  const source = new URL(databaseURL);
  const api = new URL(process.env.NEXT_PUBLIC_API_URL || `http://localhost:${port}`);
  const browser = new URL(baseURL);
  const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);
  const protocols = new Set(["http:", "https:"]);
  if (!loopback.has(source.hostname) || decodeURIComponent(source.pathname.slice(1)) !== database
    || !loopback.has(api.hostname) || !protocols.has(api.protocol) || api.port !== port || api.username || api.password
    || !loopback.has(browser.hostname) || !protocols.has(browser.protocol) || browser.port !== frontendPort || browser.username || browser.password) {
    throw new Error("Issue search E2E target does not match the recorded loopback allocation");
  }
  const client = new pg.Client({ connectionString: databaseURL, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
    const proof = await client.query<{ database: string }>("SELECT current_database() AS database");
    if (proof.rows[0]?.database !== database) throw new Error("Issue search E2E database identity mismatch");
  } catch {
    throw new Error("Issue search E2E could not verify its recorded database; fixtures were not started");
  } finally {
    await client.end();
  }
}

const test = base.extend<{ searchFixture: SearchFixture; searchLocale: SearchLocale }>({
  searchLocale: ["en", { option: true }],
  searchFixture: async ({ page, baseURL, searchLocale }, use, testInfo) => {
    await verifySearchEnvironment(baseURL);
    const api = new TestApiClient();
    const slug = `e2e-issue-search-${randomUUID().slice(0, 10)}`;
    await api.login(`${slug}@example.invalid`, "Issue search verifier");
    const workspace = await api.ensureWorkspace("Issue search verification", slug);
    expect(workspace.slug, "search fixture must own its feature workspace").toBe(slug);
    try {
      // Keep numeric-fragment assertions independent of the generated slug prefix.
      const configuredWorkspace = await api.requestJSON<{ issue_prefix: string }>(`/api/workspaces/${workspace.id}`, {
        method: "PATCH", body: { issue_prefix: "MUL" },
      });
      expect(configuredWorkspace.issue_prefix, "numeric search fixture requires a letters-only prefix").toBe("MUL");
      await api.markUserOnboarded();
      const user = await api.requestJSON<{ id: string }>("/api/me", {
        method: "PATCH", body: { language: searchLocale },
      });
      const token = api.getToken();
      if (!token || !baseURL) throw new Error("Issue search fixture session is incomplete");
      await page.context().addCookies([
        { name: "multica_logged_in", value: "1", url: baseURL },
        { name: "multica-locale", value: searchLocale, url: baseURL },
      ]);
      await page.addInitScript(({ token, locale }) => {
        localStorage.setItem("multica_token", token);
        localStorage.setItem("multica-locale", locale);
        localStorage.setItem("multica:chat:isOpen", "false");
        localStorage.setItem("theme", "light");
      }, { token, locale: searchLocale });
      await use({ api, slug, userId: user.id });
    } finally {
      if (testInfo.status !== testInfo.expectedStatus) {
        await testInfo.attach("issue-search-failure", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
      }
      await api.cleanup();
      await api.deleteFeatureWorkspace(workspace.id);
    }
  },
});

test.use({ locale: "en-US", viewport: { width: 1440, height: 900 }, trace: "retain-on-failure", screenshot: "only-on-failure" });

function searchbox(page: Page, locale: SearchLocale) {
  return page.getByRole("searchbox", { name: COPY[locale].search, exact: true });
}

function summary(page: Page, locale: SearchLocale) {
  return page.getByRole("status").filter({ hasText: COPY[locale].fields });
}

async function expectCount(page: Page, locale: SearchLocale, total: number) {
  await expect(summary(page, locale)).toHaveCount(1);
  await expect(summary(page, locale)).toContainText(COPY[locale].count(total));
}

async function openCollection(page: Page, fixture: SearchFixture, collection: "issues" | "my-issues", locale: SearchLocale) {
  await page.goto(`/${fixture.slug}/${collection}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { level: 1, name: collection === "issues" ? COPY[locale].issues : COPY[locale].my, exact: true })).toBeVisible();
  await expect(searchbox(page, locale)).toBeVisible();
  await expect(page.getByRole("searchbox")).toHaveCount(1);
}

// My Issues starts in Assigned. Tests of all created tasks explicitly select
// All through the same built-in action in full, overflow and compact controls.
async function selectMyRelation(page: Page, relation: "all" | "assigned" | "created", locale: SearchLocale) {
  const label = COPY[locale][relation];
  const direct = page.getByRole("button", { name: label, exact: true });
  const more = page.getByRole("button", { name: COPY[locale].moreViews, exact: true });
  const compact = page.getByRole("button", { name: /^(All|Assigned|Created|全部|已分配|我创建的)$/ })
    .filter({ has: page.locator("svg") });
  await expect.poll(async () => await direct.isVisible() || await more.isVisible() || await compact.isVisible()).toBe(true);
  if (await direct.isVisible() && await direct.getAttribute("aria-haspopup") !== "menu") {
    await direct.click();
  } else if (await more.isVisible()) {
    await more.click();
    await page.getByRole("button", { name: new RegExp(`^${label}(?:\\s*${COPY[locale].builtin})?$`) }).click();
  } else {
    await compact.click();
    await page.getByRole("menuitemradio", { name: label, exact: true }).click();
  }
}

async function switchView(page: Page, mode: ViewMode, locale: SearchLocale) {
  const name = COPY[locale].modes[mode];
  const selected = page.getByRole("button", { name, exact: true });
  if (await selected.isVisible()) return;
  const current = page.getByRole("button", { name: /^(Board|List|Table|Swimlane|看板|列表|表格|泳道)$/ });
  await expect(current).toHaveCount(1);
  await current.click();
  await page.getByRole("menuitemradio", { name, exact: true }).click();
  await expect(selected).toBeVisible();
}

function queryFromResponse(response: Response): string | undefined {
  if (response.request().method() !== "POST") return undefined;
  const path = new URL(response.url()).pathname;
  if (!["/api/issues/table/rows", "/api/issues/table/groups", "/api/issues/table/facets"].includes(path)) return undefined;
  const body = response.request().postDataJSON() as { query?: { search?: string } } | null;
  return body?.query?.search;
}

async function fillQuery(page: Page, locale: SearchLocale, raw: string) {
  await searchbox(page, locale).fill(raw);
}

async function assertInsideViewport(input: Locator) {
  await expect.poll(() => input.evaluate(element => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.left >= 0 && box.right <= innerWidth + 1;
  })).toBe(true);
}

for (const locale of ["en", "zh-Hans"] as const) {
  test.describe(`Issue search ${locale}`, () => {
    test.use({ searchLocale: locale });
    test("retains one title query across both pages, every view, and relation changes", async ({ page, searchFixture }, testInfo) => {
      test.setTimeout(120_000);
      const { api, userId } = searchFixture;
      const assigned = await api.createIssue("修复登录失败后的重试策略", { status: "todo", assignee_type: "member", assignee_id: userId }) as SearchIssue;
      const created = await api.createIssue("完善登录页面的错误提示", { status: "in_progress" }) as SearchIssue;
      const excluded = await api.createIssue("调整账号安全设置", { status: "todo", description: "登录关键词只存在于描述中" }) as SearchIssue;
      const observedSearches: string[] = [];
      page.on("response", response => {
        const query = queryFromResponse(response);
        if (query) observedSearches.push(query);
      });

      for (const collection of ["issues", "my-issues"] as const) {
        await openCollection(page, searchFixture, collection, locale);
        await expect(searchbox(page, locale)).toHaveValue("");
        if (collection === "issues") await switchToFullMode(page);
        else await selectMyRelation(page, "all", locale);
        await fillQuery(page, locale, "  登录  ");
        for (const mode of ["board", "list", "table", "swimlane"] as const) {
          await switchView(page, mode, locale);
          await expect(page.getByRole("searchbox")).toHaveCount(1);
          await expect(searchbox(page, locale)).toHaveValue("  登录  ");
          await expectCount(page, locale, 2);
          await expect(page.getByText(assigned.title, { exact: true }).first()).toBeVisible();
          await expect(page.getByText(created.title, { exact: true }).first()).toBeVisible();
          await expect(page.getByText(excluded.title, { exact: true })).toHaveCount(0);
          await expect(page.locator("mark").filter({ hasText: /^登录$/ }).first()).toBeVisible();
        }
        if (collection === "issues") {
          await page.getByRole("button", { name: COPY[locale].members, exact: true }).click();
          await expect(searchbox(page, locale)).toHaveValue("  登录  ");
          await expectCount(page, locale, 1);
          await page.getByRole("button", { name: COPY[locale].all, exact: true }).click();
          await expectCount(page, locale, 2);
          await switchView(page, "board", locale);
          await page.screenshot({ path: testInfo.outputPath(`issues-title-${locale}.png`), animations: "disabled" });
        } else {
          await selectMyRelation(page, "assigned", locale);
          await expect(searchbox(page, locale)).toHaveValue("  登录  ");
          await expectCount(page, locale, 1);
          await expect(page.getByText(created.title, { exact: true })).toHaveCount(0);
          await selectMyRelation(page, "created", locale);
          await expectCount(page, locale, 2);
          await switchView(page, "table", locale);
          await page.screenshot({ path: testInfo.outputPath(`my-issues-title-${locale}.png`), animations: "disabled" });
        }
      }
      expect(observedSearches).toContain("登录");
      expect(observedSearches.every(query => query === query.trim())).toBe(true);
      if (locale === "zh-Hans") {
        await page.setViewportSize({ width: 390, height: 844 });
        await assertInsideViewport(searchbox(page, locale));
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
        await searchbox(page, locale).click();
        await expect(searchbox(page, locale)).toBeFocused();
        await page.screenshot({ path: testInfo.outputPath("my-issues-search-zh-narrow.png"), animations: "disabled" });
      }
    });
  });
}

test("finds an unloaded task and searches partial and mixed-case visible identifiers in My Issues", async ({ page, searchFixture }, testInfo) => {
  const fixtureSize = 1001;
  const seeds: TestTableIssueSeed[] = Array.from({ length: fixtureSize }, (_, index) => ({
    title: index === fixtureSize - 1 ? "Windowneedle task beyond the first page" : `Ordinary fixture ${String.fromCharCode(65 + Math.floor(index / 26))}${String.fromCharCode(65 + index % 26)}`,
    status: "todo", position: index + 1,
  }));
  const inserted = await searchFixture.api.seedTableIssues(seeds);
  const target = inserted.find(issue => issue.title.startsWith("Windowneedle"));
  if (!target) throw new Error("Missing beyond-window search fixture");
  const firstWindow = await searchFixture.api.requestJSON<SearchRows>("/api/issues/table/rows", {
    method: "POST", body: {
      query: { scope: { kind: "workspace" }, filters: {}, sort: { field: "position", direction: "asc" } },
      group: { kind: "none" }, hierarchy: { enabled: false }, page: { limit: 50 },
    },
  });
  expect(firstWindow.total).toBe(fixtureSize);
  expect(firstWindow.rows).toHaveLength(50);
  expect(firstWindow.next_cursor).not.toBeNull();
  expect(firstWindow.rows.some(row => row.issue.id === target.id)).toBe(false);

  await openCollection(page, searchFixture, "issues", "en");
  const searchedFacetsResponse = page.waitForResponse(response => {
    if (queryFromResponse(response) !== "windowneedle"
      || new URL(response.url()).pathname !== "/api/issues/table/facets" || !response.ok()) return false;
    const request = response.request().postDataJSON() as { include_total?: boolean; facets?: Array<{ kind: string }> } | null;
    return request?.include_total === true && request.facets?.some(facet => facet.kind === "status") === true;
  });
  const searchedResponse = page.waitForResponse(async response => {
    if (queryFromResponse(response) !== "windowneedle"
      || new URL(response.url()).pathname !== "/api/issues/table/rows" || !response.ok()) return false;
    const rows = await response.json() as SearchRows;
    return rows.rows.some(row => row.issue.id === target.id);
  });
  await fillQuery(page, "en", "windowneedle");
  await expectCount(page, "en", 1);
  await expect(page.getByText(target.title, { exact: true }).first()).toBeVisible();
  const response = await searchedResponse;
  await response.finished();
  const searched = await response.json() as SearchRows;
  expect(searched.rows.map(row => row.issue.id)).toContain(target.id);
  const facetsResponse = await searchedFacetsResponse;
  await facetsResponse.finished();
  const searchedFacets = await facetsResponse.json() as { total: number };
  expect(searchedFacets.total).toBe(1);
  await testInfo.attach("searched-server-window", {
    body: JSON.stringify({ fixtureSize, endpoint: new URL(response.url()).pathname, status: response.status(), query: "windowneedle", initialTotal: firstWindow.total, initialRows: firstWindow.rows.length, searchedTotal: searchedFacets.total, branchTotal: searched.total, branchRows: searched.rows.length, rows: searched.rows.map(row => row.issue.id), durationMs: response.request().timing().responseEnd, timing: response.request().timing(), globalCountEndpoint: new URL(facetsResponse.url()).pathname, globalCountStatus: facetsResponse.status(), globalCountDurationMs: facetsResponse.request().timing().responseEnd, globalCountTiming: facetsResponse.request().timing() }),
    contentType: "application/json",
  });

  await openCollection(page, searchFixture, "my-issues", "en");
  await selectMyRelation(page, "all", "en");
  await switchView(page, "table", "en");
  const fragment = String(target.number).slice(-1);
  const expected = inserted.filter(issue => String(issue.number).includes(fragment));
  expect(expected.length).toBeGreaterThan(50);
  const firstVisibleMatch = expected.reduce((first, issue) => issue.number < first.number ? issue : first);
  const numericResponse = page.waitForResponse(async response => {
    if (queryFromResponse(response) !== fragment
      || new URL(response.url()).pathname !== "/api/issues/table/rows" || !response.ok()) return false;
    const rows = await response.json() as SearchRows;
    return rows.rows.some(row => row.issue.id === firstVisibleMatch.id);
  });
  await fillQuery(page, "en", fragment);
  await expectCount(page, "en", expected.length);
  await expect(page.getByText(firstVisibleMatch.title, { exact: true }).first()).toBeVisible();
  await expect(page.locator("mark").filter({ hasText: new RegExp(`^${fragment}$`) }).first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("my-issues-number-search.png"), animations: "disabled" });
  const numberResponse = await numericResponse;
  await numberResponse.finished();
  const numericWindow = await numberResponse.json() as SearchRows;
  expect(numericWindow.total).toBe(expected.length);
  await testInfo.attach("numeric-server-window", {
    body: JSON.stringify({ fixtureSize, endpoint: new URL(numberResponse.url()).pathname, status: numberResponse.status(), query: fragment, searchedTotal: numericWindow.total, pageRows: numericWindow.rows.length, durationMs: numberResponse.request().timing().responseEnd, timing: numberResponse.request().timing() }),
    contentType: "application/json",
  });

  const detail = await searchFixture.api.requestJSON<SearchIssue>(`/api/issues/${target.id}`);
  await fillQuery(page, "en", detail.identifier.toLowerCase());
  await expectCount(page, "en", 1);
  await expect(page.getByText(target.title, { exact: true }).first()).toBeVisible();
});

test("clear and Escape recover an empty search while retaining the selected status", async ({ page, searchFixture }, testInfo) => {
  const todo = await searchFixture.api.createIssue("Recovery login task", { status: "todo" }) as SearchIssue;
  const progress = await searchFixture.api.createIssue("Recovery login progress", { status: "in_progress" }) as SearchIssue;
  const other = await searchFixture.api.createIssue("Other todo task", { status: "todo" }) as SearchIssue;
  await openCollection(page, searchFixture, "issues", "en");
  await fillQuery(page, "en", "Recovery");
  await expectCount(page, "en", 2);
  await page.getByRole("button", { name: /filter/i }).click();
  await page.getByRole("menuitem", { name: /^Status\b/ }).hover();
  const selected = page.getByRole("menuitemcheckbox", { name: /^Todo\b/ });
  await selected.click();
  await expect(selected).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expectCount(page, "en", 1);
  await expect(page.getByText(progress.title, { exact: true })).toHaveCount(0);

  await fillQuery(page, "en", "missing-search-result");
  await expectCount(page, "en", 0);
  await expect(page.getByRole("heading", { name: COPY.en.empty, exact: true })).toBeVisible();
  await expect(searchbox(page, "en")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("issues-search-empty.png"), animations: "disabled" });
  await page.getByRole("button", { name: COPY.en.clear, exact: true }).filter({ hasText: COPY.en.clear }).click();
  await expect(searchbox(page, "en")).toHaveValue("");
  await expect(page.getByText(todo.title, { exact: true }).first()).toBeVisible();
  await expect(page.getByText(other.title, { exact: true }).first()).toBeVisible();
  await expect(page.getByText(progress.title, { exact: true })).toHaveCount(0);

  await fillQuery(page, "en", "Recovery");
  await expectCount(page, "en", 1);
  await page.getByRole("button", { name: COPY.en.clear, exact: true }).click();
  await expect(searchbox(page, "en")).toBeFocused();
  await expect(searchbox(page, "en")).toHaveValue("");
  await fillQuery(page, "en", "Recovery");
  await expectCount(page, "en", 1);
  await searchbox(page, "en").press("Escape");
  await expect(searchbox(page, "en")).toHaveValue("");
  await expect(page.getByText(other.title, { exact: true }).first()).toBeVisible();
  await expect(page.getByText(progress.title, { exact: true })).toHaveCount(0);
});

test("failed membership reads do not claim that an active search has no matches", async ({ page, searchFixture }) => {
  await searchFixture.api.createIssue("Read failure recovery task", { status: "todo" });
  await openCollection(page, searchFixture, "issues", "en");
  await page.route("**/api/issues/table/**", async route => {
    const body = route.request().postDataJSON() as { query?: { search?: string } } | null;
    if (body?.query?.search === "unavailable-search") {
      await route.fulfill({ status: 503, json: { error: "Search verification read unavailable" } });
    } else {
      await route.continue();
    }
  });
  await fillQuery(page, "en", "unavailable-search");
  await expect(page.getByRole("alert").filter({ hasText: COPY.en.unavailable })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("heading", { name: COPY.en.empty, exact: true })).toHaveCount(0);
  await expect(searchbox(page, "en")).toHaveValue("unavailable-search");
});
