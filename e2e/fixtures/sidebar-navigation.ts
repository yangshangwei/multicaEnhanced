import { expect, type Page } from "@playwright/test";

interface SidebarOptions {
  timeout?: number;
}

const navigationName = /^(Application navigation|应用导航)$/;
const moreName = /^(More|更多功能)$/;
const startCollaborationName = /^(Start collaboration|发起协作)$/;

export function sidebarNewButton(page: Page) {
  return page.getByRole("navigation", { name: navigationName }).getByRole("button", { name: /^(New Issue|新建任务)$/ });
}

export async function openSidebarNavigation(page: Page, { timeout = 15_000 }: SidebarOptions = {}) {
  const navigation = page.getByRole("navigation", { name: navigationName });
  // The trigger can mount before the navigation. Only an explicitly closed
  // sidebar needs a click, otherwise the click collapses the just-loaded rail.
  const openTrigger = page.locator('[data-slot="sidebar-trigger"][aria-expanded="false"]:enabled:visible').first();
  const compact = await page.evaluate(() => matchMedia("(max-width: 1023px)").matches);
  if (compact) {
    // A breakpoint change first retires the desktop branch. A closed sheet's
    // portal need not contain a navigation element until it is opened.
    await expect(page.locator('[data-slot="sidebar-container"]')).toHaveCount(0, { timeout });
  }
  await expect.poll(async () => await navigation.isVisible() || await openTrigger.isVisible(), { timeout }).toBe(true);
  if (await openTrigger.isVisible()) await openTrigger.click({ timeout });
  await expect(navigation).toBeVisible({ timeout });
  if (compact) {
    const sheet = page.locator('[data-slot="sidebar"][data-mobile="true"]');
    await expect.poll(() => sheet.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const overlay = document.querySelector<HTMLElement>('[data-slot="sheet-overlay"]');
      const surfaces = overlay ? [element, overlay] : [element];
      return bounds.width > 0 && bounds.left >= -0.5 && bounds.right <= innerWidth + 0.5
        && bounds.top >= -0.5 && bounds.bottom <= innerHeight + 0.5
        && surfaces.every((surface) => getComputedStyle(surface).opacity === "1"
          && !surface.hasAttribute("data-starting-style") && !surface.hasAttribute("data-ending-style")
          && surface.getAnimations().every((animation) => animation.playState !== "running" && !animation.pending))
        && element.contains(document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2));
    }), { timeout, message: "Compact navigation must be painted inside the viewport after its sheet transition" }).toBe(true);
  }
  return navigation;
}

export async function openNewIssue(page: Page, options: SidebarOptions = {}) {
  await openSidebarNavigation(page, options);
  await sidebarNewButton(page).click(options);
}

export async function switchToFullMode(page: Page) {
  const navigation = await openSidebarNavigation(page);
  const groups = navigation.getByRole("button", {
    name: /^(Resources & connections|资源与连接|AI Team|AI 团队)$/,
  }).first();
  const customize = navigation.getByRole("button", { name: /^(Customize sidebar|自定义侧栏)$/ });
  const more = navigation.getByRole("button", { name: moreName });
  await expect(customize.or(more).or(groups).first()).toBeVisible({ timeout: 15_000 });
  if (await groups.isVisible()) return;
  if (await customize.isVisible()) {
    await customize.click();
    const fullOption = page.getByRole("menuitemradio", { name: /^(Full|完整|完整模式)$/ });
    await expect(fullOption).toBeVisible();
    await fullOption.click();
    await expect(fullOption).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(groups).toBeVisible();
    return;
  }
  await more.click();
  const panel = page.getByRole("dialog", { name: moreName });
  await panel.getByRole("button", { name: /^(Switch to full mode|切换到完整模式)$/ }).click();
  await expect(groups).toBeVisible();
  await expect(more).toBeHidden();
}

export async function openNewCollaborationIssue(page: Page, options: SidebarOptions = {}) {
  const navigation = await openSidebarNavigation(page, options);
  const start = navigation.getByRole("button", { name: startCollaborationName });
  const railCollaboration = navigation.locator('[data-rail-item="collaboration"]');
  const collaborationName = /^(Collaboration|协作)$/;
  const collaboration = navigation.getByRole("button", { name: collaborationName });
  await expect(start.or(railCollaboration).or(collaboration).first()).toBeVisible({ timeout: options.timeout ?? 15_000 });
  if (await start.isVisible()) return start.click(options);
  if (await railCollaboration.isVisible()) {
    await railCollaboration.click(options);
    await expect(start).toBeVisible({ timeout: options.timeout ?? 15_000 });
    return start.click(options);
  }
  await collaboration.click(options);
  await page.getByRole("dialog", { name: collaborationName })
    .getByRole("button", { name: startCollaborationName }).click(options);
}

export async function openAccountMenu(page: Page, options: SidebarOptions & { keyboard?: boolean; preserveCollapsed?: boolean } = {}) {
  const navigation = options.preserveCollapsed
    ? page.getByRole("navigation", { name: navigationName })
    : await openSidebarNavigation(page, options);
  await expect(navigation).toBeVisible({ timeout: options.timeout ?? 15_000 });
  const account = navigation.getByRole("button")
    .filter({ has: page.locator('[data-slot="avatar"]') });
  await expect(account).toHaveCount(1);
  await expect(account).toHaveAccessibleName(/\S/);
  if (options.keyboard) await account.press("ArrowDown");
  else await account.click();
  await expect(page.getByRole("menuitem", { name: /^(Log out|退出登录)$/ })).toBeVisible();
  return account;
}

export async function openHelpMenu(page: Page, options: SidebarOptions & { keyboard?: boolean; preserveCollapsed?: boolean } = {}) {
  const account = await openAccountMenu(page, options);
  const trigger = page.getByRole("menuitem", { name: /^(Help and feedback|帮助与反馈)$/ });
  if (options.keyboard) {
    await trigger.focus();
    await trigger.press("ArrowRight");
  } else await trigger.click();
  // Feedback exists in account scope too; workspace reference links do not.
  const feedback = page.getByRole("menuitem", { name: /^(Feedback|意见反馈)$/ });
  const menu = page.getByRole("menu").filter({ has: feedback });
  await expect(menu).toBeVisible();
  return { account, trigger, menu };
}
