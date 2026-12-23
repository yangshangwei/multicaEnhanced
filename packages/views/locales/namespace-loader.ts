import type { SupportedLocale } from "@multica/core/i18n";

type JsonModule = { default: Record<string, unknown> };
type NamespaceImport = () => Promise<JsonModule>;

// Explicit static import map so Turbopack / Vite / Webpack split every
// namespace JSON into its own immutable, browser-cacheable async chunk.
const NAMESPACE_LOADERS: Record<
  SupportedLocale,
  Record<string, NamespaceImport>
> = {
  en: {
    admin: () => import("./en/admin.json"),
    agents: () => import("./en/agents.json"),
    auth: () => import("./en/auth.json"),
    autopilots: () => import("./en/autopilots.json"),
    billing: () => import("./en/billing.json"),
    changelog: () => import("./en/changelog.json"),
    chat: () => import("./en/chat.json"),
    collaboration: () => import("./en/collaboration.json"),
    common: () => import("./en/common.json"),
    desktop: () => import("./en/desktop.json"),
    docs: () => import("./en/docs.json"),
    editor: () => import("./en/editor.json"),
    inbox: () => import("./en/inbox.json"),
    invite: () => import("./en/invite.json"),
    issues: () => import("./en/issues.json"),
    knowledge: () => import("./en/knowledge.json"),
    labels: () => import("./en/labels.json"),
    layout: () => import("./en/layout.json"),
    members: () => import("./en/members.json"),
    modals: () => import("./en/modals.json"),
    "my-issues": () => import("./en/my-issues.json"),
    onboarding: () => import("./en/onboarding.json"),
    "page-guide": () => import("./en/page-guide.json"),
    projects: () => import("./en/projects.json"),
    runtimes: () => import("./en/runtimes.json"),
    search: () => import("./en/search.json"),
    "selection-actions": () => import("./en/selection-actions.json"),
    settings: () => import("./en/settings.json"),
    skills: () => import("./en/skills.json"),
    squads: () => import("./en/squads.json"),
    triage: () => import("./en/triage.json"),
    ui: () => import("./en/ui.json"),
    usage: () => import("./en/usage.json"),
    workspace: () => import("./en/workspace.json"),
  },
  "zh-Hans": {
    admin: () => import("./zh-Hans/admin.json"),
    agents: () => import("./zh-Hans/agents.json"),
    auth: () => import("./zh-Hans/auth.json"),
    autopilots: () => import("./zh-Hans/autopilots.json"),
    billing: () => import("./zh-Hans/billing.json"),
    changelog: () => import("./zh-Hans/changelog.json"),
    chat: () => import("./zh-Hans/chat.json"),
    collaboration: () => import("./zh-Hans/collaboration.json"),
    common: () => import("./zh-Hans/common.json"),
    desktop: () => import("./zh-Hans/desktop.json"),
    docs: () => import("./zh-Hans/docs.json"),
    editor: () => import("./zh-Hans/editor.json"),
    inbox: () => import("./zh-Hans/inbox.json"),
    invite: () => import("./zh-Hans/invite.json"),
    issues: () => import("./zh-Hans/issues.json"),
    knowledge: () => import("./zh-Hans/knowledge.json"),
    labels: () => import("./zh-Hans/labels.json"),
    layout: () => import("./zh-Hans/layout.json"),
    members: () => import("./zh-Hans/members.json"),
    modals: () => import("./zh-Hans/modals.json"),
    "my-issues": () => import("./zh-Hans/my-issues.json"),
    onboarding: () => import("./zh-Hans/onboarding.json"),
    "page-guide": () => import("./zh-Hans/page-guide.json"),
    projects: () => import("./zh-Hans/projects.json"),
    runtimes: () => import("./zh-Hans/runtimes.json"),
    search: () => import("./zh-Hans/search.json"),
    "selection-actions": () => import("./zh-Hans/selection-actions.json"),
    settings: () => import("./zh-Hans/settings.json"),
    skills: () => import("./zh-Hans/skills.json"),
    squads: () => import("./zh-Hans/squads.json"),
    triage: () => import("./zh-Hans/triage.json"),
    ui: () => import("./zh-Hans/ui.json"),
    usage: () => import("./zh-Hans/usage.json"),
    workspace: () => import("./zh-Hans/workspace.json"),
  },
};

export const ALL_LOCALE_NAMESPACES = Object.keys(NAMESPACE_LOADERS.en).sort();

const loadedNamespaces = new Map<string, Record<string, unknown>>();
const inflightNamespaces = new Map<
  string,
  Promise<Record<string, unknown> | undefined>
>();

function cacheKey(locale: SupportedLocale, namespace: string): string {
  return `${locale}:${namespace}`;
}

export function getLoadedLocaleNamespace(
  locale: SupportedLocale,
  namespace: string,
): Record<string, unknown> | undefined {
  return loadedNamespaces.get(cacheKey(locale, namespace));
}

/**
 * Dynamically imports a single `(locale, namespace)` JSON chunk and caches the
 * resolved object. Concurrent requests for the same key share one promise.
 */
export function loadLocaleNamespace(
  locale: SupportedLocale,
  namespace: string,
): Promise<Record<string, unknown> | undefined> {
  const key = cacheKey(locale, namespace);
  const cached = loadedNamespaces.get(key);
  if (cached) return Promise.resolve(cached);

  const pending = inflightNamespaces.get(key);
  if (pending) return pending;

  const importer = NAMESPACE_LOADERS[locale]?.[namespace];
  if (!importer) return Promise.resolve(undefined);

  const promise = importer()
    .then((mod) => {
      loadedNamespaces.set(key, mod.default);
      return mod.default;
    })
    .finally(() => {
      inflightNamespaces.delete(key);
    });

  inflightNamespaces.set(key, promise);
  return promise;
}
