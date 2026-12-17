import {
  registerLocalSourceCodeAdapter,
  type LocalSourceCodeAdapter,
} from "@multica/core/source-code/transport";

export function registerDesktopSourceCode(): void {
  const desktop = typeof window === "undefined"
    ? undefined
    : (window as Window & { desktopAPI?: { sourceCode?: LocalSourceCodeAdapter } }).desktopAPI;
  registerLocalSourceCodeAdapter(desktop?.sourceCode ?? null);
}
