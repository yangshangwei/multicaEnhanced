import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const directory = new URL("./", import.meta.url);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 760 }, deviceScaleFactor: 1.5 });
const errors = [];
page.on("pageerror", error => errors.push(error.message));

try {
  for (const [name, params, expected] of [
    ["issues-title-search", { page: "issues", view: "board", query: "登录" }, 6],
    ["my-issues-number-search", { page: "my", view: "table", query: "479" }, 4],
    ["search-empty", { page: "issues", view: "board", query: "不存在的任务" }, 0],
    ["search-default", { page: "issues", view: "board", query: "" }, 12],
  ]) {
    const url = new URL("index.html", directory);
    url.search = new URLSearchParams({ ...params, capture: "1" }).toString();
    await page.goto(url.href);
    await page.waitForFunction(() => window.previewReady === true);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator(".result-count").textContent(), `${expected} 个${params.query ? "匹配" : ""}任务`);
    await page.screenshot({ path: fileURLToPath(new URL(`${name}.png`, directory)) });
  }

  const url = new URL("index.html", directory);
  await page.goto(url.href);
  const input = page.getByRole("searchbox", { name: "搜索标题或任务编号" });
  await input.fill("  登陆  ");
  await page.waitForFunction(() => document.querySelector(".result-count").textContent === "0 个匹配任务");
  await page.getByRole("button", { name: "清空搜索", exact: true }).first().click();
  assert.equal(await input.inputValue(), "");
  assert.equal(await page.locator(".result-count").textContent(), "12 个任务");
  await input.fill("mUl-4797");
  await page.waitForFunction(() => document.querySelector(".result-count").textContent === "1 个匹配任务");
  await page.getByLabel("任务视图").selectOption("table");
  assert.equal(await page.locator("tbody tr").count(), 1);
  await page.getByLabel("任务视图").selectOption("list");
  assert.equal(await page.locator(".list-row").count(), 1);
  await page.getByLabel("任务视图").selectOption("swimlane");
  assert.equal(await page.locator(".card").count(), 1);
  await input.fill("登录");
  await page.waitForFunction(() => document.querySelector(".result-count").textContent === "6 个匹配任务");
  await page.getByRole("button", { name: "筛选", exact: true }).click();
  await page.locator('#status-options input[value="progress"]').check();
  assert.equal(await page.locator(".result-count").textContent(), "1 个匹配任务");
  assert.equal(await page.locator(".card-title").textContent(), "修复登录失败后的重试策略");
  assert.deepEqual(errors, []);
  console.log("Rendered 4 screenshots. Checked search, clearing, case handling, view switching, filter composition, and page errors.");
} finally {
  await browser.close();
}
