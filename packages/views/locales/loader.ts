import type { LocaleResources, SupportedLocale } from "@multica/core/i18n";

const inflightLoads = new Map<SupportedLocale, Promise<LocaleResources>>();
const loadedBundles = new Map<SupportedLocale, LocaleResources>();

/**
 * Returns a synchronously cached locale bundle if it has already been loaded.
 */
export function getLoadedLocaleResources(
  locale: SupportedLocale,
): LocaleResources | undefined {
  return loadedBundles.get(locale);
}

/**
 * Dynamically loads a single locale's resource bundle so bundlers split each
 * language into its own async chunk instead of shipping every locale in the
 * initial entry. Concurrent requests for the same locale share one import.
 */
export function loadLocaleResources(
  locale: SupportedLocale,
): Promise<LocaleResources> {
  const existing = loadedBundles.get(locale);
  if (existing) return Promise.resolve(existing);

  const pending = inflightLoads.get(locale);
  if (pending) return pending;

  const promise = (
    locale === "zh-Hans"
      ? import("./zh-Hans").then((mod) => mod.zhHansResources)
      : import("./en").then((mod) => mod.enResources)
  )
    .then((bundle) => {
      loadedBundles.set(locale, bundle);
      return bundle;
    })
    .finally(() => {
      inflightLoads.delete(locale);
    });

  inflightLoads.set(locale, promise);
  return promise;
}
