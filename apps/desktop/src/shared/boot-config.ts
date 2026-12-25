import type { AppearanceSnapshot } from "./appearance";
import type { DeviceIdentity } from "./device-identity";

export const BOOT_CONFIG_ARGUMENT_PREFIX = "--multica-boot-config=";

export interface DesktopAppInfo {
  version: string;
  os: "macos" | "windows" | "linux" | "unknown";
}

export interface DesktopBootConfig {
  appInfo: DesktopAppInfo;
  deviceIdentity: DeviceIdentity | null;
  appearance: AppearanceSnapshot;
}

export function encodeBootConfigArgument(config: DesktopBootConfig): string {
  return `${BOOT_CONFIG_ARGUMENT_PREFIX}${encodeURIComponent(JSON.stringify(config))}`;
}

export function readDesktopBootConfig(
  argv: readonly string[],
): DesktopBootConfig | null {
  const argument = argv.find((item) =>
    item.startsWith(BOOT_CONFIG_ARGUMENT_PREFIX),
  );
  if (!argument) return null;

  try {
    const encoded = argument.slice(BOOT_CONFIG_ARGUMENT_PREFIX.length);
    const parsed = JSON.parse(decodeURIComponent(encoded)) as Partial<DesktopBootConfig> | null;
    if (!parsed || typeof parsed !== "object") return null;
    if (
      !parsed.appInfo ||
      typeof parsed.appInfo.version !== "string" ||
      typeof parsed.appInfo.os !== "string"
    ) {
      return null;
    }
    if (
      !parsed.appearance ||
      typeof parsed.appearance.resolvedTheme !== "string" ||
      typeof parsed.appearance.revision !== "number"
    ) {
      return null;
    }
    const deviceIdentity =
      parsed.deviceIdentity && typeof parsed.deviceIdentity.deviceId === "string"
        ? parsed.deviceIdentity
        : null;
    return {
      appInfo: parsed.appInfo,
      deviceIdentity,
      appearance: parsed.appearance,
    };
  } catch {
    return null;
  }
}
