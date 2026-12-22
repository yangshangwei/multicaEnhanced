export type SupportedLocale = "en" | "zh-Hans";

export const SUPPORTED_LOCALES: SupportedLocale[] = ["en", "zh-Hans"];
export const DEFAULT_LOCALE: SupportedLocale = "en";

export type LocaleResources = Record<string, Record<string, unknown>>;

/**
 * Loads a single i18next namespace bundle on demand for a given locale.
 * Returning `undefined` signals an unknown namespace (treated as empty).
 */
export type NamespaceLoader = (
  locale: SupportedLocale,
  namespace: string,
) => Promise<Record<string, unknown> | undefined>;

export interface LocaleAdapter {
  getUserChoice(): string | null;
  getSystemPreferences(): string[];
  persist(locale: SupportedLocale): void;
  /** Overrides browser reload when the platform needs to coordinate it. */
  reload?(): void;
}
