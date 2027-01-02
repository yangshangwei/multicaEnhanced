import { expect } from "@playwright/test";
import { callJSON, SimulatedDaemon, test } from "./fixtures/core-journeys";

test.use({ locale: "zh-CN", viewport: { width: 1440, height: 940 } });

// The daemon speaks the actual task protocol. No agent CLI or provider runs.
test("workbench routes live replies to the correct panels and keeps other drafts intact", async ({ page, owner, baseURL }, info) => {
  await callJSON(owner, "/api/me", "PATCH", { language: "zh-Hans" });
  const token = owner.api.getToken();
  if (!token || !baseURL) throw new Error("Missing workbench test session");
  await page.context().addCookies([
    { name: "multica-locale", value: "zh-Hans", url: baseURL },
    { name: "multica_logged_in", value: "1", url: baseURL },
  ]);
  await page.addInitScript((value) => {
    localStorage.setItem("multica_token", value);
    localStorage.setItem("multica-locale", "zh-Hans");
    localStorage.setItem("theme", "light");
  }, token);
  const daemon = new SimulatedDaemon(owner);
  const runtime = await daemon.register();
  const create = async (name: string, title: string) => {
    const agent = await callJSON<{ id: string }>(owner, "/api/agents", "POST", {
      name, runtime_id: runtime, visibility: "workspace",
    });
    return callJSON<{ id: string }>(owner, "/api/chat/sessions", "POST", { agent_id: agent.id, title });
  };
  const design = await create("设计助手", "搜索浮层设计");
  const speed = await create("开发助手", "搜索性能优化");
  const release = await create("测试助手", "发布前验收");
  const data = await create("数据助手", "搜索使用趋势");
  const board = page.locator("[data-chat-workbench]");
  const panel = ({ id }: { id: string }) => board.locator(`[data-workbench-panel="${id}"]`);
  const input = (s: { id: string }) => panel(s).locator('[contenteditable="true"]');
  const choose = ({ id }: { id: string }) => board.locator(`[data-chat-session-row="${id}"]`).getByRole("checkbox").click();
  const transcript = (s: { id: string }) => panel(s).getByTestId("virtuoso-item-list");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const capture = (name: string) => page.screenshot({ path: info.outputPath(name), animations: "disabled" });

  await page.goto(`/${owner.workspace.slug}/chat`, { waitUntil: "domcontentloaded" });
  await expect(button("多屏工作台")).toBeVisible();
  await expect(page.getByText("发布前验收", { exact: true }).first()).toBeVisible();
  await capture("entry-zh.png");
  await button("多屏工作台").click();
  await expect(button("选择对话")).toBeVisible();
  await capture("empty-zh.png");
  for (const s of [design, speed, release]) await choose(s);
  await input(release).fill("先验证最近搜索的排序规则。");
  const start = async (s: { id: string }, prompt: string) => {
    await input(s).fill(prompt);
    await panel(s).getByRole("button", { name: "发送", exact: true }).click();
    await expect(transcript(s)).toContainText(prompt);
    const task = await daemon.claim();
    expect(task?.chat_session_id).toBe(s.id);
    await daemon.start(task!.id);
    return task!.id;
  };
  const designTask = await start(design, "搜索框获得焦点后应该显示什么？");
  await input(release).click();
  await daemon.complete(designTask, "先显示最近 5 次搜索，按时间倒序排列。输入关键词后，切换到匹配结果。");
  await expect(transcript(design)).toContainText("最近 5 次搜索");
  await expect(input(release)).toBeFocused();
  await expect(input(release)).toHaveText("先验证最近搜索的排序规则。");
  await expect(panel(release)).not.toContainText("最近 5 次搜索");
  const releaseTask = await start(release, "先验证最近搜索的排序规则。");
  await daemon.complete(releaseTask, "已验证排序和去重。再次选择同一个关键词后，它会移动到最上方。");
  await expect(transcript(release)).toContainText("已验证排序和去重");
  const speedTask = await start(speed, "请比较调整前后的搜索耗时。");
  await daemon.messages(speedTask, "正在对比相同数据集下的两轮查询。");
  await expect(transcript(speed)).toContainText("正在对比");
  await input(design).fill("再补一版没有匹配结果时的交互。");
  await expect(panel(design)).toHaveAttribute("data-focused", "true");
  await capture("parallel-zh.png");
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect.poll(async () => new Set(await board.getByRole("article").evaluateAll((items) =>
    items.map((item) => item.getBoundingClientRect().top))).size).toBe(1);
  await button("主次").click();
  await expect(board.getByRole("button", { name: "设为主屏" })).toHaveCount(2);
  await capture("focus-zh.png");
  await button("总览").click();
  await button("添加对话").click();
  await choose(data);
  await button("收起对话列表").click();
  await expect(board.getByRole("article")).toHaveCount(4);
  await capture("overview-zh.png");
  // Once a turn streams, the visible transcript comes from its ordered events.
  const result = "搜索耗时从 428 ms 降到 156 ms。";
  await callJSON(owner, `/api/daemon/tasks/${speedTask}/messages`, "POST", {
    messages: [{ seq: 2, type: "text", content: result }],
  });
  await daemon.complete(speedTask, result);
  await expect(transcript(speed)).toContainText("156 ms");
  await expect(input(design)).toHaveText("再补一版没有匹配结果时的交互。");
  await board.getByRole("button", { name: /已完成 3/ }).click();
  await expect(board.getByRole("article")).toHaveCount(3);
  await expect(panel(data)).not.toBeVisible();
});
