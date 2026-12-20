import { openNewCollaborationIssue } from "./fixtures/sidebar-navigation";
import { selectCollaborationSource } from "./fixtures/collaboration-editing";
import { randomUUID } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { CollaborationCommentReceipt, CollaborationDeliveryHistory, CollaborationIssue, CollaborationMentionTargets } from "@multica/core/collaboration";
import { directedFormThroughUI } from "./fixtures/collaboration-handoff-chain";
import { selectCollaborationRecipient, offlineHandoffEnvironment } from "./fixtures/collaboration-offline-handoff";
import { commentThroughUI, gapWorkflowObservations, lifecycleThroughUI } from "./fixtures/collaboration-human-workflow";
import { saveMemoryInUI } from "./fixtures/collaboration-memory";
import { approveKnowledge, chooseCandidate, fillKnowledge, observeKnowledgeHints, sourcePanel, submitKnowledge } from "./fixtures/collaboration-knowledge";
import { revealCollaborationDisclosure } from "./fixtures/collaboration-disclosures";
import { bizActor, Evidence, notifications, openActor, rawCall, readIssue, removeParticipantInUI, sha256, showIssue, workbench,
  decideClosureResult, simpleWorkflow, issueRoot, type BizActor } from "./fixtures/collaboration-business-scenarios";

// Human delivery across independent accounts and workspaces. No runtime or provider is provisioned.

test.use({ actionTimeout: 20_000, viewport: { width: 1440, height: 1100 }, screenshot: "only-on-failure", trace: "off" });

async function createInUI(page: Page, baseURL: string, input: { workspace: { id: string; slug: string }; title: string; description: string;
  recipient: BizActor; file?: { name: string; body: string } }) {
  await page.goto(new URL("/account", baseURL).href);
  await openNewCollaborationIssue(page);
  const creation = page.getByRole("dialog", { name: "New collaboration issue", exact: true });
  await selectCollaborationSource(creation, input.workspace);
  await creation.getByLabel("Title", { exact: true }).fill(input.title);
  await creation.getByLabel("Description", { exact: true }).fill(input.description);
  await selectCollaborationRecipient(page, creation, input.recipient);
  if (input.file) {
    await creation.getByLabel("Attach files", { exact: true }).setInputFiles({ name: input.file.name, mimeType: "text/plain", buffer: Buffer.from(input.file.body) });
    await expect(creation.getByRole("checkbox", { name: `Include ${input.file.name}`, exact: true })).toBeChecked();
  }
  const pending = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/collaboration/issues" && response.request().method() === "POST");
  await creation.getByRole("button", { name: "Create collaboration issue", exact: true }).click();
  const response = await pending;
  expect(response.status()).toBe(201);
  const created: CollaborationIssue = await response.json();
  return { id: created.id, title: input.title };
}

/** A human comment that shares one file, sent through the real composer. */
async function commentWithFileInUI(page: Page, issueId: string, text: string, file: { name: string; body: string }) {
  const composer = page.getByRole("form", { name: "Comments", exact: true });
  await composer.getByLabel("Add comment", { exact: true }).fill(text);
  const uploadPending = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/collaboration/attachments/drafts" && response.request().method() === "POST");
  await composer.getByRole("button", { name: "Attachments", exact: true }).click();
  await composer.getByLabel("Attach files", { exact: true }).setInputFiles({ name: file.name, mimeType: "text/plain", buffer: Buffer.from(file.body) });
  const upload = await uploadPending;
  expect(upload.status()).toBe(201);
  const uploaded: { id: string } = await upload.json();
  await expect(composer.getByRole("checkbox", { name: `Include ${file.name}`, exact: true })).toBeChecked();
  const sent = page.waitForResponse((response) => new URL(response.url()).pathname === `${issueRoot(issueId)}/comments` && response.request().method() === "POST");
  await composer.getByRole("button", { name: "Send comment", exact: true }).click();
  const response = await sent;
  expect(response.status()).toBe(201);
  const receipt: CollaborationCommentReceipt = await response.json();
  expect(receipt.attachment_ids).toEqual([uploaded.id]);
  expect(receipt.targets).toEqual([]);
  return { attachmentId: uploaded.id, receipt };
}

async function finish(input: { ev: Evidence; contexts: BrowserContext[]; errors: string[]; passed: boolean }) {
  input.ev.data.page_errors = input.errors;
  const cleanup = await Promise.allSettled(input.contexts.map(context => context.close()));
  const failures = cleanup.filter(result => result.status === "rejected");
  await input.ev.write(input.passed && failures.length === 0 ? "passed" : "failed", { cleanup_failures: failures.length, provider_processes: 0 });
  expect(failures).toEqual([]);
}

async function failureShots(ev: Evidence, contexts: BrowserContext[], error: unknown) {
  ev.data.failure = error instanceof Error ? error.message : String(error);
  for (const [index, context] of contexts.entries()) {
    for (const [pageIndex, page] of context.pages().entries()) await ev.shot(page, `failure-actor-${index + 1}-page-${pageIndex + 1}`);
  }
}

test("S2 support ticket: humans exchange information and files, accept delivery, then reopen for rework", async ({ browser }, info) => {
  test.setTimeout(600_000);
  test.skip(process.env.E2E_PASSWORD_AUTH !== "1", "Requires task-owned password production services");
  const env = offlineHandoffEnvironment();
  const baseURL = info.project.use.baseURL!;
  const contexts: BrowserContext[] = [], errors: string[] = [];
  const ev = new Evidence("s2-support-ticket", info);
  let passed = false;
  try {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const S = await bizActor(env.apiUrl, "support", "Support lead S", suffix);
    const D = await bizActor(env.apiUrl, "developer", "Developer D", suffix);
    const X = await bizActor(env.apiUrl, "outsider", "Unrelated account X", suffix);
    const supportWs = await S.client.ensureWorkspace("Customer support center", `biz-support-${suffix}`);
    if (!supportWs) throw new Error("Support workspace missing");
    const devWorkspace = await D.client.ensureWorkspace("R&D platform", `biz-rnd-${suffix}`);
    ev.data.topology = { support: { account_id: S.id, workspace_id: supportWs.id }, developer: { account_id: D.id, workspace_id: devWorkspace.id }, unrelated_account_id: X.id };
    const s = await openActor(browser, S, contexts, errors), d = await openActor(browser, D, contexts, errors);

    // Intake with the customer's log.
    const log = { name: "customer-log.txt", body: `Ticket ${suffix}: ERROR export timed out after 30s for account ACME-42 (synthetic)\n` };
    const issue = await createInUI(s, baseURL, { workspace: supportWs, title: `Customer export fails ${suffix}`, recipient: D, file: log,
      description: "Synthetic support ticket: a customer's CSV export times out. Reproduce, fix and confirm with support." });
    const root = issueRoot(issue.id);
    let current = await readIssue(S, issue.id);
    expect(current).toMatchObject({ handler: { user_id: D.id }, creator: { user_id: S.id } });
    expect(await workbench(D, "current")).toContain(issue.id);
    expect((await notifications(D, issue.id)).map((item) => item.kind)).toContain("assigned");
    await showIssue(s, baseURL, issue); await showIssue(d, baseURL, issue);
    ev.record("support creates a ticket for development with the customer log", { issue_id: issue.id });

    // 2. Information round trip; the sample arrives as a shared comment file.
    const asked = await directedFormThroughUI(d, issue.id, "request_information", "Which export format and date range does the customer use?", S);
    expect(asked.receipt.code).toBe("information_requested");
    expect((await readIssue(S, issue.id)).handler.user_id).toBe(S.id);
    const answered = await directedFormThroughUI(s, issue.id, "return_information", "CSV, last 90 days. A sample export follows in the comments.");
    expect(answered.receipt.code).toBe("information_returned");
    expect((await readIssue(S, issue.id)).handler.user_id).toBe(D.id);
    const sample = { name: "sample-export.csv", body: `account,rows\nACME-42,184000\n# ${suffix}\n` };
    await showIssue(s, baseURL, issue);
    const shared = await commentWithFileInUI(s, issue.id, "Sample export from the customer (synthetic).", sample);
    const files = await S.client.requestJSON<{ attachments: { id: string; name: string }[] }>(`${root}/attachments`);
    const logFile = files.attachments.find((item) => item.name === log.name);
    expect(files.attachments.map((item) => item.id).sort()).toEqual([logFile?.id, shared.attachmentId].sort());
    ev.record("information requested and returned; sample shared as a comment file", { requested: asked.receipt.code, returned: answered.receipt.code,
      files: files.attachments });

    expect((await D.client.requestJSON<CollaborationMentionTargets>(`${root}/mention-targets`)).targets).toEqual([]);
    for (const file of files.attachments) {
      const response = await fetch(`${env.apiUrl}${root}/attachments/${file.id}/content`, { headers: { Authorization: `Bearer ${D.client.getToken()!}` } });
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer()).toString()).toBe(file.id === logFile!.id ? log.body : sample.body);
    }
    await commentThroughUI(d, issue.id, "Reproduced the timeout with both shared files and checked the fix.");

    // 6. Delivery and acceptance.
    const submitted = await directedFormThroughUI(d, issue.id, "submit_acceptance", "Fixed: export streams in pages; timeout no longer reproduces.", undefined,
      "Customer log and sample both checked by the developer.");
    expect(submitted.receipt.code).toBe("acceptance_submitted");
    const accepted = await decideClosureResult(s, issue.id);
    current = await readIssue(S, issue.id);
    expect(current.status_category).toBe("done");
    expect(current.capabilities.submit_command).toBe(false);
    await ev.shot(s, "s2-first-acceptance");
    ev.record("first delivery accepted", { submission_id: accepted.submission_id });

    // Reopening preserves responsibility until an explicit human transfer.
    const reopened = await lifecycleThroughUI(s, issue.id, "reopen");
    current = await readIssue(S, issue.id);
    expect(current.status_category).not.toBe("done");
    // Acceptance handed responsibility to support; reopening does not return it to development.
    expect(current.handler.user_id).toBe(S.id);
    expect((await readIssue(D, issue.id)).capabilities.submit_acceptance).toBe(false);
    const rework = await simpleWorkflow(s, issue.id, "transfer", D, "Customer reproduced the issue; return to development for rework.");
    current = await readIssue(D, issue.id);
    expect(current.handler.user_id).toBe(D.id);
    expect(current.capabilities.submit_acceptance).toBe(true);
    expect(current.delivery?.latest).toMatchObject({ id: accepted.submission_id, decision: { kind: "accepted" } });
    ev.record("reopen preserved support's responsibility; support explicitly transferred rework to development", {
      receipt: rework.receipt.code, from_user_id: S.id, to_user_id: D.id, prior_submission_id: accepted.submission_id });
    await showIssue(d, baseURL, issue);
    const second = await commentThroughUI(d, issue.id, "Customer reports the timeout for 180-day exports; extended and checked the fix.");
    expect(second.receipt.targets).toEqual([]);
    expect((await readIssue(S, issue.id)).status_category).not.toBe("done");
    const resubmitted = await directedFormThroughUI(d, issue.id, "submit_acceptance", "Rework: 180-day exports now stream; regression closed.", undefined,
      "Developer checked the 180-day sample and regression result.");
    expect(resubmitted.receipt.code).toBe("acceptance_submitted");
    const reaccepted = await decideClosureResult(s, issue.id);
    current = await readIssue(S, issue.id);
    expect(current.status_category).toBe("done");
    const history = await S.client.requestJSON<CollaborationDeliveryHistory>(`${root}/acceptance-submissions?limit=100`);
    expect(history.items.map((item) => [item.id, item.author_user_id, item.decision?.kind]).sort())
      .toEqual([[accepted.submission_id, D.id, "accepted"], [reaccepted.submission_id, D.id, "accepted"]].sort());
    expect((await rawCall(env.apiUrl, X, root)).status).toBe(404);
    expect(await S.client.countIssueDispatches(issue.id)).toBe(0);
    await ev.shot(s, "s2-reaccepted-support"); await ev.shot(d, "s2-reaccepted-developer");
    ev.data.delivery_history = history.items;
    ev.record("reopened ticket reworked and accepted again; unrelated account denied", { reopened: reopened.receipt.code, final_status: current.status });
    expect(errors).toEqual([]);
    passed = true;
  } catch (error) { await failureShots(ev, contexts, error); throw error; }
  finally { await finish({ ev, contexts, errors, passed }); }
});

test("S3 governance: participant removal revokes access while cancellation and reopening preserve human delivery", async ({ browser }, info) => {
  test.setTimeout(300_000);
  test.skip(process.env.E2E_PASSWORD_AUTH !== "1", "Requires task-owned password production services");
  const env = offlineHandoffEnvironment();
  const baseURL = info.project.use.baseURL!;
  const contexts: BrowserContext[] = [], errors: string[] = [];
  const ev = new Evidence("s3-governance", info);
  let passed = false;
  try {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const L = await bizActor(env.apiUrl, "lead", "Program lead L", suffix);
    const O1 = await bizActor(env.apiUrl, "partnerone", "Partner O1", suffix);
    const O2 = await bizActor(env.apiUrl, "partnertwo", "Partner O2", suffix);
    const leadWs = await L.client.ensureWorkspace("Program office", `biz-program-${suffix}`);
    const l = await openActor(browser, L, contexts, errors), o1 = await openActor(browser, O1, contexts, errors), o2 = await openActor(browser, O2, contexts, errors);
    const issue = await createInUI(l, baseURL, { workspace: leadWs, title: `Partner integration governance ${suffix}`, recipient: O1,
      description: "Two partners contribute work; the lead manages participation and accepts the result." });
    const root = issueRoot(issue.id);
    await showIssue(l, baseURL, issue);
    await simpleWorkflow(l, issue.id, "invite", O2);
    await showIssue(o2, baseURL, issue);
    const note = await commentThroughUI(o2, issue.id, "Partner two reviewed the shared schema and reported its findings.");
    const removed = await removeParticipantInUI(l, issue.id, O2);
    await expect(o2.getByText("You no longer have access to this issue.", { exact: true })).toBeVisible();
    const lost = await rawCall(env.apiUrl, O2, root);
    expect(lost.status).toBe(404);
    expect(lost.text).not.toContain(issue.title);
    expect((await notifications(O2, issue.id)).find(item => item.kind === "removed")).toMatchObject({ can_open: false, issue_title: null });
    expect(await L.client.requestJSON(`${root}/comments/${note.receipt.comment_id}`)).toMatchObject({ content: note.content });
    const cancelled = await lifecycleThroughUI(l, issue.id, "cancel");
    const closed = await readIssue(O1, issue.id);
    expect(closed.status_category).toBe("cancelled");
    const options = await L.client.requestJSON<{ default_status: string; status_options_version: string }>(`${root}/status-options?action=reopen`);
    const refused = await rawCall(env.apiUrl, O1, `${root}/lifecycle`, "POST", { ...gapWorkflowObservations(closed), action: "reopen",
      status: options.default_status, status_options_version: options.status_options_version });
    expect(refused.status).toBe(403);
    await lifecycleThroughUI(l, issue.id, "reopen");
    await showIssue(o1, baseURL, issue);
    await directedFormThroughUI(o1, issue.id, "submit_acceptance", "Adapter integrated with retry metrics and handover notes.", undefined,
      "Checked the adapter requirements and retained schema discussion.");
    await decideClosureResult(l, issue.id);
    expect((await readIssue(L, issue.id)).status_category).toBe("done");
    expect(await L.client.countIssueDispatches(issue.id)).toBe(0);
    ev.record("removed participant loses access; creator cancels, reopens and accepts human delivery", { removed, cancelled: cancelled.receipt, refused_status: refused.status });
    expect(errors).toEqual([]);
    passed = true;
  } catch (error) { await failureShots(ev, contexts, error); throw error; }
  finally { await finish({ ev, contexts, errors, passed }); }
});

test("S1 outsourcing: client, vendor manager and workspace-less engineer revise delivery and preserve approved knowledge", async ({ browser }, info) => {
  test.setTimeout(720_000);
  test.skip(process.env.E2E_PASSWORD_AUTH !== "1", "Requires task-owned password production services");
  const env = offlineHandoffEnvironment();
  const baseURL = info.project.use.baseURL!;
  const contexts: BrowserContext[] = [], errors: string[] = [];
  const ev = new Evidence("s1-outsourcing", info);
  let passed = false;
  try {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const A = await bizActor(env.apiUrl, "clienta", "Client lead A", suffix);
    const B = await bizActor(env.apiUrl, "vendorb", "Vendor manager B", suffix);
    const C = await bizActor(env.apiUrl, "vendorc", "Vendor engineer C", suffix);
    const Y = await bizActor(env.apiUrl, "rivaly", "Rival vendor Y", suffix);
    const clientWs = await A.client.ensureWorkspace("Client product office", `biz-client-${suffix}`);
    if (!clientWs) throw new Error("Client workspace missing");
    const vendorWorkspace = await B.client.ensureWorkspace("Vendor delivery center", `biz-vendor-${suffix}`);
    await Y.client.ensureWorkspace("Rival vendor", `biz-rival-${suffix}`);
    expect(await C.client.getWorkspaces()).toEqual([]);
    ev.data.topology = { client: { account_id: A.id, workspace_id: clientWs.id }, vendor_manager: { account_id: B.id, workspace_id: vendorWorkspace.id },
      vendor_engineer: { account_id: C.id, workspaces: [] }, rival_account_id: Y.id };
    const a = await openActor(browser, A, contexts, errors), b = await openActor(browser, B, contexts, errors), c = await openActor(browser, C, contexts, errors);
    observeKnowledgeHints(c);

    // 1. The client hands phase one to the vendor manager.
    const spec = { name: "phase-one-requirements.md", body: `# Phase one ${suffix}\nPaginate the order export; keep totals stable. (synthetic)\n` };
    const issue = await createInUI(a, baseURL, { workspace: clientWs, title: `Order export pagination phase one ${suffix}`, recipient: B, file: spec,
      description: "Synthetic outsourcing: the vendor delivers paginated order exports; the client accepts the result." });
    const root = issueRoot(issue.id);
    expect(await workbench(B, "current")).toContain(issue.id);
    expect((await notifications(B, issue.id)).map((item) => item.kind)).toContain("assigned");

    // 2. Vendor-internal relay to an engineer who belongs to no workspace.
    await showIssue(b, baseURL, issue);
    await simpleWorkflow(b, issue.id, "invite", C);
    await simpleWorkflow(b, issue.id, "transfer", C, "Implement the requirements and submit the result to the client.");
    expect((await readIssue(A, issue.id)).handler.user_id).toBe(C.id);
    expect(await workbench(C, "current")).toContain(issue.id);
    expect(await workbench(B, "current")).not.toContain(issue.id);
    expect(await workbench(B, "participating")).toContain(issue.id);
    expect((await notifications(C, issue.id)).map((item) => item.kind)).toEqual(expect.arrayContaining(["participant_added", "transferred"]));
    expect(await C.client.getWorkspaces()).toEqual([]);
    ev.record("client assigned the vendor manager; the manager relayed to a workspace-less engineer", { issue_id: issue.id });

    await showIssue(c, baseURL, issue);
    await commentThroughUI(c, issue.id, "Cursor pagination delivered; export totals are stable across pages.");
    expect((await readIssue(A, issue.id)).status_category).not.toBe("done");

    // 5. First delivery is returned by the client.
    const first = await directedFormThroughUI(c, issue.id, "submit_acceptance", "Phase one: paginated export delivered.", undefined,
      "Checked cursor paging and totals across pages.");
    expect(first.receipt.code).toBe("acceptance_submitted");
    const returned = await decideClosureResult(a, issue.id, C, "Add accessibility acceptance notes for the export screen before final delivery.");
    expect((await readIssue(A, issue.id)).handler.user_id).toBe(C.id);
    await ev.shot(a, "s1-first-delivery-returned");

    // Revision remains a human decision, recorded with its original sources.
    await showIssue(c, baseURL, issue);
    await commentThroughUI(c, issue.id, "Accessibility notes added: keyboard paging and screen-reader totals.");
    const conclusion = `Export pagination rule ${suffix}: use cursor pages and recompute totals per page; document keyboard paging for accessibility.`;
    await c.getByRole("group", { name: "Issue resources", exact: true }).getByRole("button", { name: "Handoff notes", exact: true }).click();
    await saveMemoryInUI(c, conclusion, "0");
    await c.keyboard.press("Escape");
    await expect(c.getByRole("dialog").filter({ has: c.getByRole("group", { name: "Browse issue resources", exact: true }) })).toBeHidden();
    await revealCollaborationDisclosure(c, "Task learnings");
    await sourcePanel(c).getByRole("button", { name: "Capture a learning", exact: true }).click();
    await fillKnowledge(c, `Export pagination rule ${suffix}`, conclusion, "Handoff notes", /^Source workspace:/);
    const proposed = await submitKnowledge(c);
    expect(proposed.sent.target).toMatchObject({ kind: "workspace", workspace_id: clientWs.id });
    const candidateId = proposed.receipt.candidate_id;
    const vendorApproval = await rawCall(env.apiUrl, B, `/api/collaboration/knowledge-candidates/${candidateId}/approve`, "POST", { protocol_version: 1,
      request_id: randomUUID(), expected_version: proposed.receipt.version, expected_state_revision: proposed.receipt.state_revision, expected_content_sha256: sha256(conclusion) });
    expect(vendorApproval).toMatchObject({ status: 403, body: { code: "knowledge_permission_denied" } });
    const second = await directedFormThroughUI(c, issue.id, "submit_acceptance", "Phase one revised: accessibility notes added.", undefined,
      "Keyboard paging and screen-reader totals checked; first return retained.");
    expect(second.receipt.code).toBe("acceptance_submitted");
    ev.record("engineer revised the delivery and proposed knowledge to the client workspace; the vendor manager cannot approve it",
      { candidate_id: candidateId, target: proposed.sent.target, sources: proposed.sent.sources, vendor_approval_status: vendorApproval.status,
        vendor_approval_code: vendorApproval.body?.code });

    // 7. The client approves the exact knowledge version and accepts the revision.
    await showIssue(a, baseURL, issue);
    await revealCollaborationDisclosure(a, "Task learnings");
    await chooseCandidate(a, `Export pagination rule ${suffix}`);
    await approveKnowledge(a, A.client, candidateId);
    const accepted = await decideClosureResult(a, issue.id);
    const closed = await readIssue(A, issue.id);
    expect(closed.status_category).toBe("done");
    const history = await A.client.requestJSON<CollaborationDeliveryHistory>(`${root}/acceptance-submissions?limit=100`);
    expect(history.items.find((item) => item.id === returned.submission_id)).toMatchObject({ author_user_id: C.id, decision: { kind: "returned", actor_user_id: A.id, target_user_id: C.id } });
    expect(history.items.find((item) => item.id === accepted.submission_id)).toMatchObject({ author_user_id: C.id, decision: { kind: "accepted", actor_user_id: A.id } });
    await ev.shot(a, "s1-phase-one-accepted-client"); await ev.shot(c, "s1-phase-one-accepted-engineer");
    ev.record("client approved the knowledge and accepted the revised delivery", { accepted: accepted.submission_id, final_status: closed.status });

    // 8. The rival vendor sees nothing.
    const rival = await rawCall(env.apiUrl, Y, root);
    expect(rival.status).toBe(404);
    expect(rival.text).not.toContain(issue.title);

    // The accepted knowledge and its provenance stay available after delivery.
    const approved = await A.client.requestJSON(`/api/collaboration/knowledge-candidates/${candidateId}`);
    ev.data.approved_knowledge = approved;
    expect(await A.client.countIssueDispatches(issue.id)).toBe(0);
    expect(errors).toEqual([]);
    passed = true;
  } catch (error) { await failureShots(ev, contexts, error); throw error; }
  finally { await finish({ ev, contexts, errors, passed }); }
});
