import { expect, test } from "@playwright/test";
import { loginLegacyOwner, openLegacySession } from "./fixtures/lane-guards";

const marketingPaths = ["/", "/homepage", "/usecases/engineering", "/changelog", "/about", "/contact-sales"];

test.use({ locale: "en-US", trace: "retain-on-failure", screenshot: "only-on-failure" });

test("disabled marketing routes send anonymous visitors to login without retaining campaign parameters", async ({ page }) => {
  for (const path of marketingPaths) {
    await page.goto(`${path}?utm_source=regression`);
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("textbox", { name: "Email", exact: true })).toBeVisible();
  }
});

test("disabled marketing routes reopen the authenticated workspace and preserve its own changelog route", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("Requires the owned production Web origin");
  const actor = await loginLegacyOwner("marketing-redirect", "Marketing redirect owner");
  try {
    await openLegacySession(page, baseURL, actor.token);
    await page.goto(`/${actor.workspace.slug}/issues`);
    await expect.poll(async () => (await page.context().cookies()).find((cookie) => cookie.name === "last_workspace_slug")?.value).toBe(actor.workspace.slug);
    for (const path of marketingPaths) {
      await page.goto(`${path}?utm_source=regression`);
      await expect(page).toHaveURL(`${baseURL}/${actor.workspace.slug}/issues`);
    }
    const response = await page.goto(`/${actor.workspace.slug}/changelog`);
    expect(response?.status()).toBe(200);
    await expect(page).toHaveURL(`${baseURL}/${actor.workspace.slug}/changelog`);
  } finally {
    await actor.api.deleteFeatureWorkspace(actor.workspace.id);
  }
});
