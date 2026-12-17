import { expect } from "@playwright/test";

// Packaged Main's Node controller cannot import the TypeScript fixture helper.
export async function selectCollaborationRecipient(page, form, recipient) {
  await form.getByRole("button", { name: "Recipient", exact: true }).click();
  const contacts = page.getByRole("button", { name: "Contacts", exact: true });
  const popup = page.locator('[data-slot="popover-content"]').filter({ has: contacts });
  await popup.getByRole("textbox", { name: "Filter options", exact: true }).fill(recipient.id);
  const lookupLabel = "Find by full username, email, or account ID";
  await popup.getByRole("button", { name: lookupLabel, exact: true }).click();
  await popup.getByLabel(lookupLabel, { exact: true }).fill(recipient.id);
  await popup.getByRole("button", { name: "Find account", exact: true }).click();
  const useAccount = popup.getByRole("button", { name: "Use this account", exact: true });
  const exactResult = useAccount.locator("..");
  await expect(exactResult.getByText(recipient.name, { exact: true })).toBeVisible();
  await expect(exactResult.getByText(`Account ID: ${recipient.id.toLowerCase()}`, { exact: true })).toBeVisible();
  await useAccount.click();
  const informationRequest = await form.getByRole("heading", { name: "Request information", exact: true }).count() === 1;
  const confirmation = informationRequest
    ? `${recipient.name} will handle the information request after it is sent.`
    : `Selected account: ${recipient.name}`;
  await expect(form.getByRole("status").filter({ hasText: confirmation })).toHaveText(confirmation);
  await expect(form.getByRole("button", { name: "Recipient", exact: true })).toContainText(`Account ID: ${recipient.id.toLowerCase()}`);
}
