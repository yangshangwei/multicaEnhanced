import i18next, { type BackendModule, type i18n as I18n } from "i18next";
import { initReactI18next } from "react-i18next";
import type {
  LocaleResources,
  NamespaceLoader,
  SupportedLocale,
} from "./types";

export interface CreateI18nOptions {
  /**
   * Optional async loader for namespaces omitted from the initial `resources`
   * payload (for example Web's lazy domain chunks). When omitted, i18next
   * stays strictly synchronous against the provided `resources`.
   */
  namespaceLoader?: NamespaceLoader;
}

function isSupportedLocale(lang: string): lang is SupportedLocale {
  return lang === "en" || lang === "zh-Hans";
}

function createNamespaceBackend(
  namespaceLoader: NamespaceLoader,
): BackendModule {
  return {
    type: "backend",
    init() {
      // No external backend config needed.
    },
    read(language, namespace, callback) {
      if (!isSupportedLocale(language)) {
        callback(null, {});
        return;
      }
      namespaceLoader(language, namespace)
        .then((bundle) => {
          callback(null, bundle ?? {});
        })
        .catch((err) => {
          callback(err instanceof Error ? err : new Error(String(err)), null);
        });
    },
  };
}

function cloneResourceMap(
  resources: Record<string, LocaleResources>,
): Record<string, LocaleResources> {
  const cloned: Record<string, LocaleResources> = {};
  for (const [language, namespaces] of Object.entries(resources)) {
    cloned[language] = { ...namespaces };
  }
  return cloned;
}

// Both server (RSC) and client must call this with the SAME locale + resources
// to avoid hydration mismatch. `initAsync: false` forces synchronous init
// (renamed from `initImmediate` in i18next v25+); `useSuspense: false`
// prevents fallback rendering during hydration.
export function createI18n(
  locale: SupportedLocale,
  resources: Record<string, LocaleResources>,
  options?: CreateI18nOptions,
): I18n {
  const instance = i18next.createInstance();
  const namespaceLoader = options?.namespaceLoader;
  // Shallow-clone the outer locale and namespace maps so i18next's in-place
  // store mutations (lazy namespace loads, addResourceBundle) never pollute
  // shared module-level singletons like CORE_RESOURCES across SSR requests.
  const isolatedResources = cloneResourceMap(resources);

  if (!namespaceLoader) {
    instance.use(initReactI18next).init({
      lng: locale,
      fallbackLng: "en",
      resources: isolatedResources,
      interpolation: { escapeValue: false },
      initAsync: false,
      react: { useSuspense: false },
    });
    return instance;
  }

  const initialNamespaces = Object.keys(isolatedResources[locale] ?? {});
  // Avoid fetching a duplicate English chunk for every zh-Hans lazy namespace
  // when English resources aren't bundled (parity.test.ts enforces 100% key
  // parity across locales).
  const fallbackLng =
    locale === "en" || isolatedResources.en !== undefined ? "en" : false;

  instance
    .use(createNamespaceBackend(namespaceLoader))
    .use(initReactI18next)
    .init({
      lng: locale,
      fallbackLng,
      load: "currentOnly",
      defaultNS: "common",
      ns: initialNamespaces.length > 0 ? initialNamespaces : ["common"],
      resources: isolatedResources,
      partialBundledLanguages: true,
      interpolation: { escapeValue: false },
      initAsync: false,
      react: {
        useSuspense: false,
        bindI18n: "languageChanged loaded",
        bindI18nStore: "added",
      },
    });
  return instance;
}
