import type { LocaleResources, SupportedLocale } from "@multica/core/i18n";
import { enResources } from "./en";
import { zhHansResources } from "./zh-Hans";

export { getLoadedLocaleResources, loadLocaleResources } from "./loader";

// Single source of truth for the resource bundle. Web layout and tests import
// from here so adding a locale or namespace happens in one place; Desktop uses
// `@multica/views/locales/loader` to split each language into an async chunk.
export const RESOURCES: Record<SupportedLocale, LocaleResources> = {
  en: enResources,
  "zh-Hans": zhHansResources,
};
