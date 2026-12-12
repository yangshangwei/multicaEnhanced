import { expect, type Page, type Locator } from "@playwright/test";
import type { CollaborationCommentReceipt, CollaborationIssue, CollaborationOperation } from "@multica/core/collaboration";
import { revealCollaborationDisclosure } from "./collaboration-disclosures";
import { selectHandoffRecipient } from "./collaboration-offline-handoff";
import { readFileSync } from "node:fs";

export async function selectWorkflowStatus(page: Page, form: Locator, key: string, options: { key: string; name: string }[], locale = "en") {
  const copy = JSON.parse(readFileSync(new URL(`../../packages/views/locales/${locale}/collaboration.json`, import.meta.url), "utf8"));
  const label = copy.statuses[key] ?? options.find((option) => option.key === key)?.name ?? key;
  const status = form.getByRole("combobox", { name: copy.detail.status, exact: true })
    .or(form.getByRole("combobox", { name: copy.workflow.statusAfter, exact: true }));
  await status.click();
  await page.getByRole("option", { name: label, exact: true }).click();
  await expect(status.locator('[data-slot="select-value"]')).toHaveText(label);
}

const gapIssuePath = (issueId: string) => `/api/collaboration/issues/${issueId}`;
export function gapWorkflowObservations(issue: CollaborationIssue) {
  if (!issue.write_context) throw new Error("A workflow write requires the actor's current participant observations");
  return { expected_collaboration_revision: issue.collaboration_revision, expected_lifecycle_epoch: issue.lifecycle_epoch,
    expected_participant_epoch: issue.write_context.participant_epoch, expected_account_epoch: issue.write_context.account_epoch };
}
export async function submitResultThroughUI(page: Page, issueId: string, result: string, basis: string, file?: { name: string; body: string }) {
  const action = page.getByRole("button", { name: "Submit result", exact: true }).or(page.getByRole("menuitem", { name: "Submit result", exact: true }));
  if (!await action.isVisible()) await revealCollaborationDisclosure(page, "More actions");
  const optionsPending = page.waitForResponse((response) => new URL(response.url()).pathname === `${gapIssuePath(issueId)}/status-options`
    && new URL(response.url()).searchParams.get("action") === "submit_acceptance" && response.request().method() === "GET");
  await action.click();
  const optionsResponse = await optionsPending;
  expect(optionsResponse.status()).toBe(200);
  const options: { default_status: string; status_options_version: string; options: { key: string; name: string }[] } = await optionsResponse.json();
  const form = page.getByRole("form", { name: "Submit result", exact: true });
  await form.getByLabel("Result", { exact: true }).fill(result);
  await form.getByLabel("Basis", { exact: true }).fill(basis);
  await selectWorkflowStatus(page, form, options.default_status, options.options);
  let attachmentId: string | undefined;
  if (file) {
    const uploadPending = page.waitForResponse(response => new URL(response.url()).pathname === "/api/collaboration/attachments/drafts"
      && response.request().method() === "POST");
    await form.getByLabel("Attach files", { exact: true }).setInputFiles({ name: file.name, mimeType: "text/plain", buffer: Buffer.from(file.body) });
    const uploadResponse = await uploadPending;
    expect(uploadResponse.status()).toBe(201);
    attachmentId = (await uploadResponse.json()).id;
    await expect(form.getByRole("checkbox", { name: `Include ${file.name}`, exact: true })).toBeChecked();
  }
  const pending = page.waitForResponse((response) => new URL(response.url()).pathname === `${gapIssuePath(issueId)}/acceptance-submissions`
    && response.request().method() === "POST");
  await form.getByRole("button", { name: "Submit result", exact: true }).click();
  const response = await pending;
  expect(response.status()).toBe(200);
  const input = response.request().postDataJSON();
  expect(input).toMatchObject({ note: result, basis, attachment_ids: attachmentId ? [attachmentId] : [], expected_status: options.default_status,
    status_options_version: options.status_options_version });
  const receipt: CollaborationOperation = await response.json();
  expect(receipt.code).toBe("acceptance_submitted");
  const submissionId = receipt.delivery_confirmation?.submission_id;
  expect(submissionId).toMatch(/^[0-9a-f-]{36}$/i);
  expect(receipt.delivery_confirmation?.attachment_ids).toEqual(attachmentId ? [attachmentId] : []);
  await expect(form).toHaveCount(0);
  return { submissionId: submissionId!, receipt, input, attachmentId };
}
export async function lifecycleThroughUI(page: Page, issueId: string, action: "complete" | "cancel" | "reopen", submissionId?: string) {
  if (action === "complete" && !submissionId) throw new Error("Acceptance must identify the exact submitted result");
  const label = { complete: "Accept and complete", cancel: "Cancel issue", reopen: "Reopen issue" }[action];
  const actionButton = page.getByRole("button", { name: label, exact: true }).or(page.getByRole("menuitem", { name: label, exact: true }));
  if (!await actionButton.isVisible()) await revealCollaborationDisclosure(page, "More actions");
  const optionsPending = page.waitForResponse((response) => new URL(response.url()).pathname === `${gapIssuePath(issueId)}/status-options`
    && new URL(response.url()).searchParams.get("action") === action && response.request().method() === "GET");
  await actionButton.click();
  const optionsResponse = await optionsPending;
  expect(optionsResponse.status()).toBe(200);
  const options: { default_status: string; status_options_version: string; options: { key: string; name: string; category: string }[] } = await optionsResponse.json();
  const form = page.locator("form").filter({ has: page.getByRole("heading", { name: label, exact: true }) });
  if (submissionId) await expect(form.locator(`[data-submission-id="${submissionId}"]`)).toHaveCount(1);
  await selectWorkflowStatus(page, form, options.default_status, options.options);
  const pending = page.waitForResponse((response) => new URL(response.url()).pathname === `${gapIssuePath(issueId)}/lifecycle` && response.request().method() === "POST");
  await form.getByRole("button", { name: action === "complete" ? "Accept and complete" : "Confirm", exact: true }).click();
  const response = await pending;
  expect(response.status()).toBe(200);
  const receipt: CollaborationOperation = await response.json();
  expect(receipt.code).toBe({ complete: "completed", cancel: "cancelled", reopen: "reopened" }[action]);
  const requestId = response.request().headers()["idempotency-key"];
  if (!requestId) throw new Error("The lifecycle form omitted its original request key");
  const input: Record<string, unknown> = response.request().postDataJSON();
  expect(input).toMatchObject({ action, status: options.default_status, status_options_version: options.status_options_version });
  if (submissionId) {
    expect(input.submission_id).toBe(submissionId);
    expect(receipt.delivery_confirmation).toEqual({ submission_id: submissionId, attachment_ids: [] });
  }
  await expect(form).toHaveCount(0);
  return { receipt, requestId, input, options };
}
export async function leaveThroughUI(page: Page, issueId: string) {
  // A completed submission can briefly remount the action bar. Wait for its
  // actual primary action or disclosure before choosing where Leave lives.
  const directButton = page.getByRole("button", { name: "Leave issue", exact: true });
  const moreActions = page.getByRole("button", { name: "More actions", exact: true });
  await expect(directButton.or(moreActions).first()).toBeVisible();
  if (await directButton.isVisible()) {
    await expect(directButton).toBeVisible();
    await expect(directButton).toBeEnabled();
    await directButton.click();
  } else {
    await expect(moreActions).toBeVisible();
    await expect(moreActions).toBeEnabled();
    await revealCollaborationDisclosure(page, "More actions");
    const menuItem = page.getByRole("menuitem", { name: "Leave issue", exact: true });
    await expect(menuItem).toBeVisible();
    await menuItem.click();
  }
  const form = page.locator("form").filter({ has: page.getByRole("heading", { name: "Leave issue", exact: true }) });
  const pending = page.waitForResponse((response) => new URL(response.url()).pathname === `${gapIssuePath(issueId)}/leave` && response.request().method() === "POST");
  await form.getByRole("button", { name: "Confirm", exact: true }).click();
  const response = await pending;
  expect(response.status()).toBe(200);
  const receipt: CollaborationOperation = await response.json();
  const requestId = response.request().headers()["idempotency-key"];
  if (!requestId) throw new Error("Leave omitted its original request key");
  return { receipt, requestId, input: response.request().postDataJSON() as Record<string, unknown> };
}
export async function inviteThroughUI(page: Page, issueId: string, target: { id: string; name: string }) {
  const actionButton = page.getByRole("button", { name: "Add participant", exact: true }).or(page.getByRole("menuitem", { name: "Add participant", exact: true }));
  if (!await actionButton.isVisible()) await revealCollaborationDisclosure(page, "More actions");
  await actionButton.click();
  const form = page.locator("form").filter({ has: page.getByRole("heading", { name: "Add participant", exact: true }) });
  await selectHandoffRecipient(page, form, target);
  const pending = page.waitForResponse((response) => new URL(response.url()).pathname === `${gapIssuePath(issueId)}/participants` && response.request().method() === "POST");
  await form.getByRole("button", { name: "Confirm", exact: true }).click();
  const response = await pending;
  expect(response.status()).toBe(200);
  const receipt: CollaborationOperation = await response.json();
  expect(receipt.code).toBe("participant_added");
  await expect(form).toHaveCount(0);
  return { receipt, requestId: response.request().headers()["idempotency-key"] };
}

/** Submit one human discussion without a shared-execution preflight. */
export async function commentThroughUI(page: Page, issueId: string, marker: string) {
  const form = page.getByRole("form", { name: "Comments", exact: true });
  await form.getByLabel("Add comment", { exact: true }).fill(marker);
  await expect(form.getByRole("button", { name: "Preview delivery", exact: true })).toHaveCount(0);
  const sent = page.waitForResponse((response) => new URL(response.url()).pathname === `${gapIssuePath(issueId)}/comments` && response.request().method() === "POST");
  await form.getByRole("button", { name: "Send comment", exact: true }).click();
  const response = await sent;
  expect(response.status()).toBe(201);
  const receipt: CollaborationCommentReceipt = await response.json();
  expect(receipt.targets).toEqual([]);
  const published = page.locator(`[id="comment-${receipt.comment_id}"]`);
  await expect(published).toContainText(marker);
  await expect(published).toBeVisible();
  return { marker, content: marker, requestId: response.request().headers()["idempotency-key"], receipt };
}
