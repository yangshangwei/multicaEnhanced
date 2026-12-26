import { expect, test } from "@playwright/test";
import type { CommunitySkillDetail, Skill } from "../packages/core/types/agent";
import enSkills from "../packages/views/locales/en/skills.json" with { type: "json" };
import { legacyLaneMissing, loginLegacyOwner, openLegacySession } from "./fixtures/lane-guards";

test("community preview imports the embedded copy and assigns it when GitHub is unavailable", async ({ page, baseURL }) => {
  test.skip(legacyLaneMissing() !== null, legacyLaneMissing() ?? "");
  const { api, slug, token, workspace } = await loginLegacyOwner("e2e-community", "Community skills owner");
  try {
    const runtime = await api.seedProjectRuntime();
    const agent = await api.requestJSON<{ id: string; name: string }>("/api/agents", {
      method: "POST",
      body: { name: "Offline reviewer", runtime_id: runtime.id, permission_mode: "private" },
    });
    const detail = await api.requestJSON<CommunitySkillDetail>("/api/skills/community-catalog/backnotprop-pstack/unslop");
    expect(detail.repo.mode).toBe("embedded");
    expect(detail.content).toBeTruthy();
    expect(detail.license_text).toBeTruthy();

    // Only the GitHub fetch is unavailable. The catalog, preview, workspace
    // creation, agent assignment and subsequent readback use the running API.
    const attempts: unknown[] = [];
    await page.route("**/api/skills/import", async (route) => {
      attempts.push(route.request().postDataJSON());
      await route.fulfill({ status: 503, json: { error: "Skill source unavailable" } });
    });
    await openLegacySession(page, baseURL!, token);
    await page.goto(`/${slug}/marketplace?type=skills`);
    await page.getByRole("tab", { name: enSkills.market.source_community }).click();
    await page.getByRole("textbox", { name: enSkills.community.search_label }).fill(detail.skill.slug);
    await page.getByRole("button", { name: /backnotprop\/pstack/ }).click();
    const drawer = page.getByRole("dialog", { name: detail.repo.full_name });
    const option = drawer.getByRole("option", { name: /^unslop\b/ });
    await option.click();
    await expect(option).toHaveAttribute("aria-selected", "true");
    await drawer.getByRole("tab", { name: enSkills.community.tab_source }).click();
    await expect(drawer.getByRole("tabpanel", { name: enSkills.community.tab_source }).locator("pre")).toHaveText(detail.content!);
    await drawer.getByRole("tab", { name: enSkills.community.tab_license }).click();
    await expect(drawer.getByRole("tabpanel", { name: enSkills.community.tab_license }).locator("pre")).toHaveText(detail.license_text!);
    expect(await api.requestJSON("/api/skills")).toEqual([]);
    expect(attempts).toEqual([]);

    await drawer.getByRole("button", { name: agent.name }).click();
    await drawer.getByRole("button", { name: enSkills.community.import_and_assign.replace("{{count}}", "1") }).click();
    await expect(option.getByText(enSkills.community.status_imported, { exact: true })).toBeVisible();
    expect(attempts).toEqual([{ url: detail.skill.github_url, on_conflict: "fail" }]);
    const skills = await api.requestJSON<{ id: string }[]>("/api/skills");
    expect(skills).toHaveLength(1);
    const saved = await api.requestJSON<Skill>(`/api/skills/${skills[0]!.id}`);
    expect(saved.workspace_id).toBe(workspace.id);
    expect(saved.name).toBe(detail.skill.slug);
    expect(saved.content).toBe(detail.content);
    expect(saved.files.map(({ path, content }) => ({ path, content }))).toEqual(detail.files);
    expect(await api.requestJSON(`/api/agents/${agent.id}/skills`)).toEqual([
      expect.objectContaining({ id: saved.id, enabled: true }),
    ]);

    await drawer.getByRole("button", { name: enSkills.market.open_created }).click();
    await expect(page).toHaveURL(`/${slug}/skills/${saved.id}`);
    await expect(page.getByRole("link", { name: enSkills.detail.subline.origin_github })).toHaveAttribute("href", detail.skill.github_url);
    await expect(page.getByRole("button", { name: enSkills.detail.refresh.button, exact: true })).toBeVisible();
  } finally {
    await api.deleteFeatureWorkspace(workspace.id);
  }
});
