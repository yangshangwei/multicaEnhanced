import { randomUUID } from "node:crypto";
import { expect, test, type BrowserContext, type Request, type Route } from "@playwright/test";
import { CollaborationDeliveryHistorySchema, CollaborationOperationSchema,
  type CollaborationCommentReceipt } from "../packages/core/collaboration";
import { commentThroughUI, gapWorkflowObservations, lifecycleThroughUI } from "./fixtures/collaboration-human-workflow";
import { directedFormThroughUI } from "./fixtures/collaboration-handoff-chain";
import { decideClosureResult, notifications, rawCall, readIssue, removeParticipantInUI, showIssue, simpleWorkflow, workbench } from "./fixtures/collaboration-business-scenarios";
import { revealCollaborationMentions } from "./fixtures/collaboration-disclosures";
import { saveMemoryInUI } from "./fixtures/collaboration-memory";
import { notificationRow, openCollaborationNotifications } from "./fixtures/collaboration-notifications";
import { apiFourRoleSubmission, assertFourRoleNoExecution, attachFourRoleFile, createFourRoleIssue,
  FourRoleEvidence, fourRoleEnvironment, fourRoleOptions, fourRoleWrite, loadFourRoleActors, openFourRolePages,
  prepareFourRoleActors, readFourRoleManifest, resultForm, retainFourRoleIssue, submitFourRoleResult } from "./fixtures/collaboration-four-role-acceptance";

test.use({ viewport: { width: 1440, height: 1100 }, actionTimeout: 20_000, screenshot: "only-on-failure", trace: "off" });
test.describe.configure({ mode: "serial" });
test.skip(process.env.E2E_FOUR_ROLE_ACCEPTANCE !== "1", "Explicit retained four-role password environment required");

const root = (id: string) => `/api/collaboration/issues/${id}`;
const title = (label: string) => `[四角色验收-20261201] ${label} · ${randomUUID().slice(0, 6)}`;

async function closeContexts(contexts: BrowserContext[]) {
  const closed = await Promise.allSettled(contexts.map(context => context.close()));
  expect(closed.filter(item => item.status === "rejected")).toEqual([]);
}

async function finishEvidence(ev: FourRoleEvidence, contexts: BrowserContext[], failure: unknown) {
  try { await closeContexts(contexts); }
  catch (error) { await ev.finish("failed", failure ?? error); throw error; }
  await ev.finish(failure ? "failed" : "passed", failure);
}

async function attachmentBytes(actor: Awaited<ReturnType<typeof loadFourRoleActors>>["dev"], id: string, attachmentId: string) {
  const response = await fetch(`${fourRoleEnvironment().api}${root(id)}/attachments/${attachmentId}/content`, {
    headers: { Authorization: `Bearer ${actor.client.getToken()!}` },
  });
  expect(response.status).toBe(200);
  return Buffer.from(await response.arrayBuffer()).toString();
}

test("four real roles complete handoffs, information, QA rework, exact V1 return and V2 acceptance", async ({ browser }, info) => {
  test.setTimeout(900_000);
  const contexts: BrowserContext[] = [], errors: string[] = [];
  const actors = await prepareFourRoleActors();
  const ev = new FourRoleEvidence("four-role-main", info);
  const { web, api } = fourRoleEnvironment();
  let failure: unknown;
  try {
    const pages = await openFourRolePages(browser, actors, contexts, errors);
    const requirements = { name: "需求说明-合成样例.md", body: "# 合成业务材料\n订单导出CSV需保留订单号、日期、金额，覆盖空数据和大数据量；总计正确。\n" };
    const issue = await createFourRoleIssue(pages.product, "main", title("订单导出 · 四岗位完整交付"), actors.project, requirements);
    ev.facts.issue_id = issue.id;
    for (const role of ["product", "project"] as const) await showIssue(pages[role], web, issue);
    expect(await workbench(actors.project, "current")).toContain(issue.id);
    expect((await notifications(actors.project, issue.id)).map(item => item.kind)).toContain("assigned");
    expect((await rawCall(api, actors.test, root(issue.id))).status).toBe(404);
    ev.record("产品创建含需求附件的任务并交给项目；未加入的测试无访问权", { creator: actors.product.id, handler: actors.project.id });

    const projectComment = await commentThroughUI(pages.project, issue.id, "【项目】交付安排：研发澄清需求并实现，测试验证，产品最终验收。合成场景。 ");
    expect(await actors.product.client.requestJSON(`${root(issue.id)}/comments/${projectComment.receipt.comment_id}`)).toMatchObject({ author: { user_id: actors.project.id } });
    await simpleWorkflow(pages.project, issue.id, "transfer", actors.dev, "安排研发负责订单导出实现与交付。");
    await simpleWorkflow(pages.product, issue.id, "invite", actors.test);
    for (const role of ["dev", "test"] as const) await showIssue(pages[role], web, issue);
    await expect.poll(async () => (await readIssue(actors.dev, issue.id)).handler.user_id).toBe(actors.dev.id);
    const former = await readIssue(actors.project, issue.id);
    expect(former.capabilities.submit_acceptance).toBe(false);
    const submitOptions = await fourRoleOptions(actors.dev, issue.id, "submit_acceptance");
    const forbidden = await fourRoleWrite(actors.project, `${root(issue.id)}/acceptance-submissions`, {
      ...gapWorkflowObservations(former), expected_status: submitOptions.default_status, status_options_version: submitOptions.status_options_version,
      note: "非处理人不应代提交", basis: "负向权限验收", attachment_ids: [],
    });
    expect(forbidden).toMatchObject({ status: 403, body: { code: "forbidden" } });
    ev.record("项目转交研发；产品邀请测试；旧处理人代提交被服务端拒绝", forbidden);

    await directedFormThroughUI(pages.dev, issue.id, "request_information", "【研发】请确认导出时间范围、时区和空数据格式。", actors.product);
    expect((await readIssue(actors.product, issue.id)).handler.user_id).toBe(actors.product.id);
    expect((await readIssue(actors.product, issue.id)).current_information_request).not.toBeNull();
    await directedFormThroughUI(pages.product, issue.id, "return_information", "【产品】最近90天，Asia/Shanghai；空数据只输出表头，金额以元为单位。 ");
    expect((await readIssue(actors.dev, issue.id)).handler.user_id).toBe(actors.dev.id);
    ev.record("研发请求补充，产品说明后责任返回研发");

    const composer = pages.dev.getByRole("form", { name: "Comments", exact: true });
    await composer.getByLabel("Add comment", { exact: true }).fill("【研发】实现材料准备完毕，请测试检查空数据场景。 ");
    await revealCollaborationMentions(composer);
    await composer.getByRole("button", { name: actors.test.name, exact: true }).click();
    const mentionResponse = pages.dev.waitForResponse(response => new URL(response.url()).pathname === `${root(issue.id)}/comments` && response.request().method() === "POST");
    await composer.getByRole("button", { name: "Send comment", exact: true }).click();
    const mention = await mentionResponse;
    expect(mention.status()).toBe(201);
    const mentionReceipt: CollaborationCommentReceipt = await mention.json();
    await expect.poll(async () => (await actors.test.client.requestJSON<{ items: { source_id: string; is_mention: boolean }[] }>("/api/me/collaboration-notifications?limit=100")).items
      .some(item => item.source_id === mentionReceipt.comment_id && item.is_mention)).toBe(true);
    const mentionNotice = (await actors.test.client.requestJSON<{ items: { id: string; source_id: string; is_mention: boolean }[] }>("/api/me/collaboration-notifications?limit=100")).items
      .find(item => item.source_id === mentionReceipt.comment_id && item.is_mention)!;
    await openCollaborationNotifications(pages.test);
    await notificationRow(pages.test, mentionNotice.id).getByRole("link", { name: issue.title, exact: true }).click();
    await expect(pages.test.getByRole("heading", { name: issue.title, exact: true })).toBeVisible();
    await expect(pages.test.locator(`#comment-${mentionReceipt.comment_id}`)).toBeVisible();
    ev.record("研发通过真实提及控件通知测试；测试从通知打开精确任务与评论", { comment_id: mentionReceipt.comment_id, notification_id: mentionNotice.id });

    await pages.dev.getByRole("group", { name: "Issue resources", exact: true }).getByRole("button", { name: "Handoff notes", exact: true }).click();
    await expect(pages.dev.locator("#memory")).toBeVisible();
    const memory = await actors.dev.client.requestJSON<{ version: string }>(`${root(issue.id)}/memory`);
    await saveMemoryInUI(pages.dev, "# 四岗位共享上下文\n合成订单导出：90天、上海时区、空数据保留表头。", memory.version);
    expect((await actors.test.client.requestJSON<{ content: string }>(`${root(issue.id)}/memory`)).content).toContain("上海时区");
    await showIssue(pages.dev, web, issue);

    await simpleWorkflow(pages.dev, issue.id, "transfer", actors.test, "开发说明已附，转测试验证合成用例。");
    await showIssue(pages.test, web, issue);
    const qaForm = pages.test.getByRole("form", { name: "Comments", exact: true });
    await qaForm.getByLabel("Add comment", { exact: true }).fill("【测试】首轮发现模拟缺陷：空数据缺少CSV表头，转研发修订。");
    await qaForm.getByRole("button", { name: "Attachments", exact: true }).click();
    const report = { name: "首轮测试报告-合成样例.md", body: "# 合成测试报告\n正常导出：通过。空数据表头：失败（模拟缺陷）。需研发修订。\n" };
    const reportId = await attachFourRoleFile(pages.test, qaForm, report);
    const qaPending = pages.test.waitForResponse(response => new URL(response.url()).pathname === `${root(issue.id)}/comments` && response.request().method() === "POST");
    await qaForm.getByRole("button", { name: "Send comment", exact: true }).click();
    expect((await qaPending).status()).toBe(201);
    expect((await readIssue(actors.product, issue.id)).delivery?.current).toBeNull();
    expect(await attachmentBytes(actors.dev, issue.id, reportId)).toBe(report.body);
    await simpleWorkflow(pages.test, issue.id, "transfer", actors.dev, "请修复合成缺陷：空数据需导出表头。");
    await showIssue(pages.dev, web, issue);
    await commentThroughUI(pages.dev, issue.id, "【研发】已修订空数据分支，补充表头检查说明，申请复测。");
    await simpleWorkflow(pages.dev, issue.id, "transfer", actors.test, "空数据表头已修订，请复测。");
    await showIssue(pages.test, web, issue);
    await commentThroughUI(pages.test, issue.id, "【测试】复测记录：正常数据与空数据符合样例验收条件；建议补充大数据量依据。");
    await simpleWorkflow(pages.test, issue.id, "transfer", actors.dev, "合成复测通过，请整理结果并提交产品验收。");
    ev.record("测试附件真实上传并可下载；首轮缺陷→研发修订→测试复测→返回研发，普通评论没有形成正式交付", { report_id: reportId });

    await showIssue(pages.dev, web, issue);
    const v1File = { name: "交付V1-合成样例.md", body: "# V1交付\n正常导出及空数据验证记录；暂缺大数据量验证依据。\n" };
    const v1 = await submitFourRoleResult(pages.dev, issue.id, "【研发V1】订单导出与空数据表头完成。", "首轮测试及复测报告可查，暂未附大数据量验证。", v1File);
    const pendingIssue = await readIssue(actors.product, issue.id);
    expect(pendingIssue.delivery?.current?.id).toBe(v1.receipt.delivery_confirmation?.submission_id);
    const completion = await fourRoleOptions(actors.product, issue.id, "complete");
    for (const role of ["dev", "project", "test"] as const) {
      const seen = await readIssue(actors[role], issue.id);
      const denial = await fourRoleWrite(actors[role], `${root(issue.id)}/lifecycle`, { ...gapWorkflowObservations(seen), action: "complete",
        status: completion.default_status, status_options_version: completion.status_options_version, submission_id: pendingIssue.delivery!.current!.id });
      expect(denial).toMatchObject({ status: 403, body: { code: "forbidden" } });
    }
    const bypass = await fourRoleWrite(actors.product, `${root(issue.id)}/handoffs`, { ...gapWorkflowObservations(pendingIssue), purpose: "transfer",
      target_user_id: actors.dev.id, note: "负向验收：不能绕过待验收直接转交" });
    expect(bypass).toMatchObject({ status: 409, body: { code: "acceptance_pending" } });
    const statusBypass = await fourRoleWrite(actors.product, root(issue.id), { ...gapWorkflowObservations(pendingIssue),
      status: completion.default_status, status_options_version: completion.status_options_version }, undefined, "PATCH");
    expect(statusBypass).toMatchObject({ status: 409, body: { code: "acceptance_pending" } });
    await decideClosureResult(pages.product, issue.id, actors.dev, "缺少大数据量验证依据，请补充100万行样例验证说明后重新交付。");
    ev.record("研发正式交付V1；三个非发起人验收被拒绝，待验收不能直接转交；产品明确退回研发", { submission_id: pendingIssue.delivery!.current!.id });

    await showIssue(pages.dev, web, issue);
    const v2File = { name: "交付V2-合成样例.md", body: "# V2合成验收材料\n正常数据、空数据、大数据量（100万行）的模拟验证条件与结论完整。本材料不声称执行真实业务性能测试。\n" };
    const v2 = await submitFourRoleResult(pages.dev, issue.id, "【研发V2】补齐大数据量验证说明，交付材料完整。", "需求说明、首轮测试、复测记录和V2合成验证说明相互对应。", v2File);
    const accepted = await decideClosureResult(pages.product, issue.id);
    expect(accepted.submission_id).toBe(v2.receipt.delivery_confirmation?.submission_id);
    const completed = await readIssue(actors.product, issue.id);
    expect(completed.status_category).toBe("done");
    const history = CollaborationDeliveryHistorySchema.parse(await actors.product.client.requestJSON(`${root(issue.id)}/acceptance-submissions?limit=100`));
    expect(history.items).toHaveLength(2);
    expect(history.items.map(item => [item.id, item.author_user_id, item.decision?.kind])).toEqual([
      [accepted.submission_id, actors.dev.id, "accepted"], [v1.receipt.delivery_confirmation!.submission_id, actors.dev.id, "returned"],
    ]);
    expect(history.items[0]).toMatchObject({ result: "【研发V2】补齐大数据量验证说明，交付材料完整。", basis: "需求说明、首轮测试、复测记录和V2合成验证说明相互对应。",
      attachment_ids: [v2.attachmentId], decision: { actor_user_id: actors.product.id, submission_id: accepted.submission_id } });
    expect(history.items[1]).toMatchObject({ result: "【研发V1】订单导出与空数据表头完成。", basis: "首轮测试及复测报告可查，暂未附大数据量验证。",
      attachment_ids: [v1.attachmentId], decision: { actor_user_id: actors.product.id, target_user_id: actors.dev.id,
        reason: "缺少大数据量验证依据，请补充100万行样例验证说明后重新交付。" } });
    expect(await attachmentBytes(actors.product, issue.id, v2.attachmentId!)).toBe(v2File.body);
    for (const role of ["product", "dev", "project", "test"] as const) {
      await showIssue(pages[role], web, issue);
      expect((await readIssue(actors[role], issue.id)).delivery?.latest?.decision?.kind).toBe("accepted");
      await ev.shot(pages[role], `completed-${role}`);
    }
    retainFourRoleIssue("main", issue, "done: V1 returned, V2 accepted");
    ev.facts.history = history.items;
    ev.record("产品验收确切V2，四账号读取一致；所有交付和附件保留", await assertFourRoleNoExecution([issue.id]));
    expect(errors).toEqual([]);
  } catch (error) { failure = error; throw error; }
  finally { await finishEvidence(ev, contexts, failure); }
});

test("retains seven additional lifecycle and permission samples with real UI and API checks", async ({ browser }, info) => {
  test.setTimeout(900_000);
  const actors = await loadFourRoleActors();
  const contexts: BrowserContext[] = [], errors: string[] = [];
  const ev = new FourRoleEvidence("four-role-retained-states", info);
  const { web, api } = fourRoleEnvironment();
  let failure: unknown;
  try {
    const pages = await openFourRolePages(browser, actors, contexts, errors);
    const waiting = await createFourRoleIssue(pages.product, "waiting-information", title("等待产品补充信息"), actors.dev);
    await showIssue(pages.dev, web, waiting);
    await directedFormThroughUI(pages.dev, waiting.id, "request_information", "合成样例：等待产品确认字段脱敏规则。", actors.product);
    expect((await readIssue(actors.product, waiting.id)).current_information_request).not.toBeNull();
    retainFourRoleIssue("waiting-information", waiting, "blocked: waiting for product information");

    const pending = await createFourRoleIssue(pages.product, "pending-acceptance", title("待产品验收"), actors.dev);
    await apiFourRoleSubmission(actors.dev, pending.id, "合成样例：实现与测试材料已提交，等待产品验收。");
    await showIssue(pages.product, web, pending);
    await expect(pages.product.getByRole("button", { name: "Accept and complete", exact: true })).toBeVisible();
    retainFourRoleIssue("pending-acceptance", pending, "in_review: pending product acceptance");

    const returned = await createFourRoleIssue(pages.product, "returned", title("退回研发修改"), actors.dev);
    await apiFourRoleSubmission(actors.dev, returned.id, "合成样例：首版交付材料。");
    await showIssue(pages.product, web, returned);
    await decideClosureResult(pages.product, returned.id, actors.dev, "合成样例：请补充异常路径说明。");
    expect((await readIssue(actors.dev, returned.id)).delivery?.latest?.decision?.kind).toBe("returned");
    retainFourRoleIssue("returned", returned, "returned: development rework");

    const cancelled = await createFourRoleIssue(pages.product, "cancelled", title("已取消的协作"), actors.project);
    await showIssue(pages.product, web, cancelled);
    await lifecycleThroughUI(pages.product, cancelled.id, "cancel");
    expect((await readIssue(actors.product, cancelled.id)).status_category).toBe("cancelled");
    retainFourRoleIssue("cancelled", cancelled, "cancelled");

    const reopened = await createFourRoleIssue(pages.product, "reopened", title("重开后研发处理中"), actors.dev);
    await apiFourRoleSubmission(actors.dev, reopened.id, "合成样例：第一轮已完成。");
    await showIssue(pages.product, web, reopened);
    const first = await decideClosureResult(pages.product, reopened.id);
    await lifecycleThroughUI(pages.product, reopened.id, "reopen");
    expect((await readIssue(actors.product, reopened.id)).handler.user_id).toBe(actors.product.id);
    await simpleWorkflow(pages.product, reopened.id, "transfer", actors.dev, "合成样例：明确转交研发处理新增反馈。");
    const current = await readIssue(actors.dev, reopened.id);
    expect(current.handler.user_id).toBe(actors.dev.id);
    expect(current.delivery?.latest?.id).toBe(first.submission_id);
    expect(current.delivery?.latest?.decision?.kind).toBe("accepted");
    await showIssue(pages.dev, web, reopened);
    const started = pages.dev.waitForResponse(response => new URL(response.url()).pathname === root(reopened.id) && response.request().method() === "PATCH");
    await pages.dev.getByRole("button", { name: "Start work", exact: true }).click();
    expect((await started).status()).toBe(200);
    expect((await readIssue(actors.dev, reopened.id)).status_category).toBe("in_progress");
    retainFourRoleIssue("reopened", reopened, "in_progress: reopened and development started work");

    const self = await createFourRoleIssue(pages.product, "self-complete", title("产品自行完成需求核对"), actors.product);
    await showIssue(pages.product, web, self);
    await submitFourRoleResult(pages.product, self.id, "【产品】已核对并完善样例验收条件，字段、边界和交付责任均已列明。", "", undefined, true);
    expect((await readIssue(actors.product, self.id)).delivery?.latest?.decision?.kind).toBe("accepted");
    retainFourRoleIssue("self-complete", self, "done: creator self-result");

    const restricted = await createFourRoleIssue(pages.product, "removed-participant", title("测试参与者已移除"), actors.dev,
      { name: "权限验收材料.txt", body: "合成私有附件：只有当前获授权人员可下载。\n" });
    await showIssue(pages.product, web, restricted);
    const attachments = await actors.product.client.requestJSON<{ attachments: { id: string }[] }>(`${root(restricted.id)}/attachments`);
    expect(attachments.attachments).toHaveLength(1);
    const attachmentId = attachments.attachments[0]!.id;
    const filePath = `${root(restricted.id)}/attachments/${attachmentId}/content`;
    expect((await rawCall(api, actors.test, root(restricted.id))).status).toBe(404);
    expect((await rawCall(api, actors.test, filePath)).status).toBe(404);
    await simpleWorkflow(pages.product, restricted.id, "invite", actors.test);
    await showIssue(pages.test, web, restricted);
    await commentThroughUI(pages.test, restricted.id, "【测试】在参与期间留下的核对记录；移除后历史仍保留。");
    expect(await attachmentBytes(actors.test, restricted.id, attachmentId)).toContain("合成私有附件");
    await removeParticipantInUI(pages.product, restricted.id, actors.test);
    await expect(pages.test.getByText("You no longer have access to this issue.", { exact: true })).toBeVisible();
    expect((await rawCall(api, actors.test, root(restricted.id))).status).toBe(404);
    expect((await rawCall(api, actors.test, filePath)).status).toBe(404);
    const comments = await actors.product.client.requestJSON<{ items: { content: string }[] }>(`${root(restricted.id)}/comments?limit=100`);
    expect(comments.items.some(item => item.content.includes("在参与期间留下"))).toBe(true);
    expect((await readIssue(actors.project, restricted.id)).capabilities.comment).toBe(true);
    expect((await readIssue(actors.project, restricted.id)).write_context ?? null).toBeNull();
    retainFourRoleIssue("removed-participant", restricted, "active: test access revoked, prior contribution retained");
    ev.record("移除测试撤回详情/文件权限；项目作为来源成员仍可讨论且没有参与者上下文", { issue: restricted.id, file: attachmentId });

    const samples = [waiting, pending, returned, cancelled, reopened, self, restricted];
    for (const sample of samples) {
      await showIssue(pages.product, web, sample);
      await ev.shot(pages.product, `retained-${sample.id}`);
    }
    ev.facts.samples = samples.map(item => item.id);
    ev.record("七种样例状态通过API及页面复查，连同主线至少八任务留存", await assertFourRoleNoExecution(samples.map(item => item.id)));
    expect(readFourRoleManifest().issues.length).toBeGreaterThanOrEqual(8);
    expect(errors).toEqual([]);
  } catch (error) { failure = error; throw error; }
  finally { await finishEvidence(ev, contexts, failure); }
});

test("concurrent actors reject stale intent and recover one committed delivery without duplicate writes", async ({ browser }, info) => {
  test.setTimeout(600_000);
  const actors = await loadFourRoleActors();
  const contexts: BrowserContext[] = [], errors: string[] = [];
  const ev = new FourRoleEvidence("four-role-recovery", info);
  const { web } = fourRoleEnvironment();
  let failure: unknown;
  try {
    const pages = await openFourRolePages(browser, actors, contexts, errors);
    const issue = await createFourRoleIssue(pages.product, "recovery", title("并发与原交付恢复"), actors.dev);
    await showIssue(pages.product, web, issue);
    await simpleWorkflow(pages.product, issue.id, "invite", actors.project);
    await simpleWorkflow(pages.product, issue.id, "invite", actors.test);
    for (const role of ["dev", "project", "test"] as const) await showIssue(pages[role], web, issue);
    const stale = await readIssue(actors.product, issue.id);
    const formerHandler = await readIssue(actors.dev, issue.id);
    await simpleWorkflow(pages.dev, issue.id, "transfer", actors.test, "并发验收：研发已将责任转给测试。");
    const denied = await fourRoleWrite(actors.product, `${root(issue.id)}/handoffs`, { ...gapWorkflowObservations(stale), purpose: "transfer",
      target_user_id: actors.project.id, note: "旧页面已过期，不应覆盖新的责任人。" });
    expect(denied.status).toBe(409);
    expect(denied.body.code).toBe("stale_revision");
    const authorityDenied = await fourRoleWrite(actors.dev, `${root(issue.id)}/handoffs`, { ...gapWorkflowObservations(formerHandler), purpose: "transfer",
      target_user_id: actors.project.id, note: "原处理人权限已失效，不应覆盖责任。" });
    expect(authorityDenied).toMatchObject({ status: 403, body: { code: "forbidden" } });
    expect((await readIssue(actors.product, issue.id)).handler.user_id).toBe(actors.test.id);
    await simpleWorkflow(pages.test, issue.id, "transfer", actors.dev, "并发检查完成，明确交回研发。");
    ev.record("四会话同时在线，旧产品快照转交409；原研发处理权限403，处理人未被覆盖", { stale: denied, former_handler: authorityDenied });

    await showIssue(pages.dev, web, issue);
    const composer = pages.dev.getByRole("form", { name: "Comments", exact: true });
    const draft = "【研发草稿】这是恢复验收样例，页面重载后应保留。";
    await composer.getByLabel("Add comment", { exact: true }).fill(draft);
    await pages.dev.reload();
    await expect(pages.dev.getByRole("form", { name: "Comments", exact: true }).getByLabel("Add comment", { exact: true })).toHaveValue(draft);
    const responsePromise = pages.dev.waitForResponse(response => new URL(response.url()).pathname === `${root(issue.id)}/comments` && response.request().method() === "POST");
    await pages.dev.getByRole("button", { name: "Send comment", exact: true }).click();
    const sent = await responsePromise;
    expect(sent.status()).toBe(201);
    const comment = await sent.json();
    const replay = await fourRoleWrite(actors.dev, `${root(issue.id)}/comments`, sent.request().postDataJSON(), sent.request().headers()["idempotency-key"]!);
    expect(replay.body).toEqual(comment);
    const comments = await actors.product.client.requestJSON<{ items: { content: string }[] }>(`${root(issue.id)}/comments?limit=100`);
    expect(comments.items.filter(item => item.content === draft)).toHaveLength(1);
    ev.record("草稿重载保留；同key重复评论返回原结果且仅一条记录", { comment_id: comment.comment_id });

    const opened = await resultForm(pages.dev, issue.id, "【研发】响应丢失恢复验收的正式结果。", "真实提交已写入，客户端只恢复原回执。");
    const posts: Request[] = [];
    const observe = (request: Request) => { if (new URL(request.url()).pathname === opened.endpoint && request.method() === "POST") posts.push(request); };
    pages.dev.on("request", observe);
    let resolveCapture!: (value: { receipt: ReturnType<typeof CollaborationOperationSchema.parse>; input: unknown; requestId: string }) => void;
    let rejectCapture!: (error: unknown) => void;
    const captured = new Promise<{ receipt: ReturnType<typeof CollaborationOperationSchema.parse>; input: unknown; requestId: string }>((resolve, reject) => { resolveCapture = resolve; rejectCapture = reject; });
    const matches = (url: URL) => url.pathname === opened.endpoint;
    const lose = async (route: Route) => {
      if (route.request().method() !== "POST") { await route.continue(); return; }
      try {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const receipt = CollaborationOperationSchema.parse(await response.json());
        const requestId = route.request().headers()["idempotency-key"]!;
        const input = route.request().postDataJSON();
        await route.abort("failed");
        resolveCapture({ receipt, input, requestId });
      } catch (error) { await route.abort("failed").catch(() => undefined); rejectCapture(error); }
    };
    await pages.dev.route(matches, lose);
    let original: Awaited<typeof captured>;
    try {
      await opened.form.getByRole("button", { name: "Submit result", exact: true }).click();
      original = await captured;
      await expect(pages.dev.getByText("The result is not confirmed. Keep this request and check its original outcome.", { exact: true })).toBeVisible();
      await pages.dev.unroute(matches, lose);
      await pages.dev.reload();
      const recover = pages.dev.getByRole("button", { name: "Check original result", exact: true });
      await expect(recover).toBeVisible();
      const recoveredPromise = pages.dev.waitForResponse(response => new URL(response.url()).pathname === `${root(issue.id)}/operations/${original.requestId}` && response.request().method() === "GET");
      await recover.click();
      const recovered = await recoveredPromise;
      expect(recovered.status()).toBe(200);
      expect(CollaborationOperationSchema.parse(await recovered.json())).toEqual(original.receipt);
      await expect(recover).toHaveCount(0);
      expect(posts).toHaveLength(1);
    } finally { await pages.dev.unroute(matches, lose); pages.dev.off("request", observe); }
    const duplicate = await fourRoleWrite(actors.dev, opened.endpoint, original.input, original.requestId);
    expect(CollaborationOperationSchema.parse(duplicate.body)).toEqual(original.receipt);
    const history = CollaborationDeliveryHistorySchema.parse(await actors.product.client.requestJSON(`${root(issue.id)}/acceptance-submissions?limit=100`));
    expect(history.items).toHaveLength(1);
    await decideClosureResult(pages.product, issue.id);
    retainFourRoleIssue("recovery", issue, "done: lost response recovered through original GET");
    ev.record("真实交付成功后丢弃响应，重载只GET恢复；同key重放仍只有一次交付", { request_id: original.requestId,
      submission_id: original.receipt.delivery_confirmation!.submission_id, ui_posts: posts.length, submission_count: history.items.length });
    await ev.shot(pages.product, "recovered-and-accepted");
    ev.record("恢复场景未产生共享执行", await assertFourRoleNoExecution([issue.id]));
    expect(errors).toEqual([]);
  } catch (error) { failure = error; throw error; }
  finally { await finishEvidence(ev, contexts, failure); }
});
