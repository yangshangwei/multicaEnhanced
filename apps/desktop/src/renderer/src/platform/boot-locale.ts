import { pickLocale, type LocaleResources, type SupportedLocale } from "@multica/core/i18n";
import {
  getLoadedLocaleNamespace,
  loadLocaleNamespace,
} from "@multica/views/locales/namespace-loader";
import { createDesktopLocaleAdapter } from "./i18n-adapter";

/**
 * Minimal namespaces needed for the initial desktop frame (~70 KiB total vs
 * ~536 KiB for the monolithic all-namespaces locale bundle). Remaining
 * namespaces (settings, billing, admin, docs, changelog, etc.) load on demand
 * through CoreProvider's `namespaceLoader`.
 */
const BOOT_NAMESPACES = [
  "common",
  "layout",
  "auth",
  "ui",
  "desktop",
  "workspace",
  "issues",
] as const;

const bootBundles = new Map<SupportedLocale, LocaleResources>();
const inflightBoot = new Map<SupportedLocale, Promise<LocaleResources>>();

export function getLoadedBootLocaleResources(
  locale: SupportedLocale,
): LocaleResources | undefined {
  const cached = bootBundles.get(locale);
  if (cached) return cached;

  const bundle: LocaleResources = {};
  for (const ns of BOOT_NAMESPACES) {
    const loaded = getLoadedLocaleNamespace(locale, ns);
    if (!loaded) return undefined;
    bundle[ns] = loaded;
  }
  bootBundles.set(locale, bundle);
  return bundle;
}

export function loadBootLocaleResources(
  locale: SupportedLocale,
): Promise<LocaleResources> {
  const cached = getLoadedBootLocaleResources(locale);
  if (cached) return Promise.resolve(cached);

  const pending = inflightBoot.get(locale);
  if (pending) return pending;

  const promise = Promise.all(
    BOOT_NAMESPACES.map(async (ns) => [ns, await loadLocaleNamespace(locale, ns)] as const),
  )
    .then((entries) => {
      const bundle: LocaleResources = {};
      for (const [ns, data] of entries) {
        if (data) bundle[ns] = data;
      }
      bootBundles.set(locale, bundle);
      return bundle;
    })
    .finally(() => {
      inflightBoot.delete(locale);
    });

  inflightBoot.set(locale, promise);
  return promise;
}

/**
 * Kick off loading the boot locale namespaces as early as possible (module
 * evaluation in main.tsx, before React mounts) so they resolve in parallel
 * with initial rendering.
 */
export function prewarmDesktopBootLocale(): void {
  const systemLocale =
    typeof window !== "undefined" ? window.desktopAPI?.systemLocale ?? "en" : "en";
  const locale = pickLocale(createDesktopLocaleAdapter(systemLocale));
  void loadBootLocaleResources(locale);
}
