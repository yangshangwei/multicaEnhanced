import type { LocaleResources, SupportedLocale } from "@multica/core/i18n";
import enAuth from "./en/auth.json";
import enCommon from "./en/common.json";
import enInvite from "./en/invite.json";
import enLayout from "./en/layout.json";
import enModals from "./en/modals.json";
import enOnboarding from "./en/onboarding.json";
import enSearch from "./en/search.json";
import enUi from "./en/ui.json";
import enWorkspace from "./en/workspace.json";
import zhHansAuth from "./zh-Hans/auth.json";
import zhHansCommon from "./zh-Hans/common.json";
import zhHansInvite from "./zh-Hans/invite.json";
import zhHansLayout from "./zh-Hans/layout.json";
import zhHansModals from "./zh-Hans/modals.json";
import zhHansOnboarding from "./zh-Hans/onboarding.json";
import zhHansSearch from "./zh-Hans/search.json";
import zhHansUi from "./zh-Hans/ui.json";
import zhHansWorkspace from "./zh-Hans/workspace.json";

/**
 * Shell and SSR-critical namespaces that Web RootLayout embeds synchronously
 * so public/auth/shell pages render with zero hydration mismatch while heavy
 * domain namespaces (settings, collaboration, issues, agents, projects, admin,
 * etc.) load on demand as cacheable client JS chunks via `loadLocaleNamespace`.
 */
export const CORE_NAMESPACES = [
  "common",
  "layout",
  "auth",
  "ui",
  "modals",
  "search",
  "workspace",
  "onboarding",
  "invite",
] as const;

export type CoreNamespace = (typeof CORE_NAMESPACES)[number];

export const CORE_RESOURCES: Record<SupportedLocale, LocaleResources> = {
  en: {
    common: enCommon,
    layout: enLayout,
    auth: enAuth,
    ui: enUi,
    modals: enModals,
    search: enSearch,
    workspace: enWorkspace,
    onboarding: enOnboarding,
    invite: enInvite,
  },
  "zh-Hans": {
    common: zhHansCommon,
    layout: zhHansLayout,
    auth: zhHansAuth,
    ui: zhHansUi,
    modals: zhHansModals,
    search: zhHansSearch,
    workspace: zhHansWorkspace,
    onboarding: zhHansOnboarding,
    invite: zhHansInvite,
  },
};
