"use client";

import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { I18nContext, I18nextProvider } from "react-i18next";
import { createI18n } from "./create-i18n";
import type {
  LocaleResources,
  NamespaceLoader,
  SupportedLocale,
} from "./types";

export interface I18nProviderProps {
  locale: SupportedLocale;
  resources: Record<string, LocaleResources>;
  namespaceLoader?: NamespaceLoader;
  children: ReactNode;
}

export function I18nProvider({
  locale,
  resources,
  namespaceLoader,
  children,
}: I18nProviderProps) {
  const [instance] = useState(() =>
    createI18n(locale, resources, { namespaceLoader }),
  );
  const previous = useRef({ locale, resources });

  // Fast Refresh can update locale JSON without remounting this provider.
  // Synchronize changed bundles into the live instance, then emit the event
  // react-i18next subscribes to so newly added translations replace raw keys.
  useEffect(() => {
    if (
      previous.current.locale === locale &&
      previous.current.resources === resources
    ) {
      return;
    }

    for (const [language, namespaces] of Object.entries(resources)) {
      for (const [namespace, bundle] of Object.entries(namespaces)) {
        instance.addResourceBundle(
          language,
          namespace,
          bundle,
          true,
          true,
        );
      }
    }

    if (instance.language !== locale) {
      void instance.changeLanguage(locale);
    } else {
      instance.emit("languageChanged", locale);
    }
    previous.current = { locale, resources };
  }, [instance, locale, resources]);

  return <I18nextProvider i18n={instance}>{children}</I18nextProvider>;
}

/**
 * Triggers background loading of the given namespaces on the active i18next
 * instance without suspending. Safe to call when no `I18nProvider` is mounted
 * (e.g. unit tests mocking `CoreProvider`) or when namespaces are already loaded.
 */
export function usePreloadI18nNamespaces(namespaces: readonly string[]): void {
  const context = useContext(I18nContext);
  const i18n = context?.i18n;
  const key = namespaces.join("|");

  useEffect(() => {
    if (!i18n || namespaces.length === 0) return;
    if (typeof i18n.loadNamespaces !== "function") return;
    const loadMissing = () => {
      const missing = namespaces.filter(
        (ns) => !i18n.hasResourceBundle(i18n.language, ns),
      );
      if (missing.length > 0) {
        void i18n.loadNamespaces(missing);
      }
    };
    loadMissing();
    if (typeof i18n.on === "function" && typeof i18n.off === "function") {
      i18n.on("languageChanged", loadMissing);
      return () => {
        i18n.off("languageChanged", loadMissing);
      };
    }
    return undefined;
    // `key` captures the exact ordered namespace list cleanly without depending
    // on caller array identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [i18n, key]);
}
