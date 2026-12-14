import type { Page } from "@playwright/test";

export function issueDetailButton(page: Page, name: string | RegExp) {
  return page.getByRole("button", { name, exact: true })
    .and(page.locator('button:not([data-slot="detail-floating-action-bar"] *)'));
}
