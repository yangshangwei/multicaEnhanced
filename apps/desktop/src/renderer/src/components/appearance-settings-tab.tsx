import type { SettingsIntroductionProps } from "@multica/views/settings/layout";
import { useId, useRef, useState } from "react";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { useTheme } from "@multica/ui/components/common/theme-provider";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsTab,
} from "@multica/views/settings/layout";
import { useT } from "@multica/views/i18n";
import { useDesktopAppearance } from "../platform/desktop-appearance-provider";
import {
  CLASSIC_DESKTOP_SKINS,
  SPATIAL_DESKTOP_SKINS,
  isSpatialDesktopSkin,
  type ClassicDesktopSkin,
  type DesktopSkin,
  type SpatialDesktopSkin,
} from "../../../shared/appearance";

interface SpatialStageConfig {
  stageBackground: string;
  topRim: string;
  seamAccent: string;
  tagStyle: {
    backgroundColor: string;
    color: string;
  };
}

type OpticalSpatialSkin = Exclude<SpatialDesktopSkin, "soft-spatial">;

const SPATIAL_STAGE_CONFIG: Record<OpticalSpatialSkin, SpatialStageConfig> = {
  prism: {
    stageBackground:
      "radial-gradient(circle at 20% 20%, rgba(56, 189, 248, 0.45), transparent 55%), radial-gradient(circle at 85% 80%, rgba(139, 92, 246, 0.42), transparent 55%), linear-gradient(135deg, #0b1428 0%, #172a4f 52%, #dce9fa 100%)",
    topRim:
      "linear-gradient(90deg, transparent 4%, #38bdf8 30%, #2563eb 58%, #8b5cf6 88%, transparent)",
    seamAccent: "#38bdf8",
    tagStyle: { backgroundColor: "rgba(37, 99, 235, 0.1)", color: "#2563eb" },
  },
  obsidian: {
    stageBackground:
      "radial-gradient(circle at 28% 72%, rgba(255, 107, 44, 0.48), transparent 56%), radial-gradient(circle at 85% 20%, rgba(243, 204, 140, 0.42), transparent 52%), linear-gradient(135deg, #08090d 0%, #1a1514 54%, #efe5d6 100%)",
    topRim:
      "linear-gradient(90deg, transparent 8%, rgba(255, 255, 255, 0.65) 36%, #ff6b2c 70%, transparent 95%)",
    seamAccent: "#ff6b2c",
    tagStyle: { backgroundColor: "rgba(217, 93, 36, 0.1)", color: "#c2410c" },
  },
  vanguard: {
    stageBackground:
      "radial-gradient(circle at 22% 28%, rgba(0, 229, 204, 0.34), transparent 52%), radial-gradient(circle at 88% 82%, rgba(245, 158, 11, 0.3), transparent 52%), linear-gradient(135deg, #070b10 0%, #101b24 54%, #dfece9 100%)",
    topRim:
      "linear-gradient(90deg, #00e5cc 0%, transparent 50%, #f59e0b 100%)",
    seamAccent: "#00e5cc",
    tagStyle: { backgroundColor: "rgba(12, 109, 99, 0.1)", color: "#0c6d63" },
  },
  hologram: {
    stageBackground:
      "radial-gradient(circle at 24% 30%, rgba(42, 245, 184, 0.38), transparent 55%), radial-gradient(circle at 84% 78%, rgba(8, 145, 178, 0.34), transparent 54%), linear-gradient(135deg, #05110d 0%, #0e2820 52%, #d8f1e6 100%)",
    topRim:
      "linear-gradient(90deg, transparent 6%, #2af5b8 44%, #38bdf8 80%, transparent 96%)",
    seamAccent: "#2af5b8",
    tagStyle: { backgroundColor: "rgba(5, 150, 105, 0.1)", color: "#059669" },
  },
  titanium: {
    stageBackground:
      "linear-gradient(125deg, #171b22 0%, #2a323f 34%, #475365 52%, #cfd7e3 78%, #eef2f7 100%)",
    topRim:
      "linear-gradient(90deg, transparent 5%, rgba(255, 255, 255, 0.85) 45%, #58a6ff 80%, transparent 96%)",
    seamAccent: "#58a6ff",
    tagStyle: { backgroundColor: "rgba(36, 93, 196, 0.1)", color: "#245dc4" },
  },
  nebula: {
    stageBackground:
      "radial-gradient(circle at 22% 25%, rgba(168, 85, 247, 0.5), transparent 55%), radial-gradient(circle at 75% 75%, rgba(236, 72, 153, 0.36), transparent 52%), radial-gradient(circle at 85% 20%, rgba(56, 189, 248, 0.38), transparent 48%), linear-gradient(135deg, #090616 0%, #1a1136 52%, #ebe4f9 100%)",
    topRim:
      "linear-gradient(90deg, transparent 4%, #38bdf8 26%, #a855f7 56%, #ec4899 88%, transparent)",
    seamAccent: "#c084fc",
    tagStyle: { backgroundColor: "rgba(124, 58, 237, 0.1)", color: "#7c3aed" },
  },
};

function SpatialDarkMotif({ skin }: { skin: SpatialDesktopSkin }) {
  switch (skin) {
    case "prism":
      return (
        <span
          className="pointer-events-none absolute -top-3 left-[22%] h-[130%] w-14 -skew-x-[18deg]"
          style={{
            background:
              "linear-gradient(110deg, transparent 25%, rgba(56, 189, 248, 0.24) 48%, rgba(167, 139, 250, 0.24) 56%, transparent 75%)",
          }}
        />
      );
    case "obsidian":
      return (
        <>
          <span className="pointer-events-none absolute bottom-5 left-[10%] flex items-end gap-[3px]">
            <span className="h-[7px] w-[2.5px] rounded-[1px] bg-[#ff6b2c] opacity-55" />
            <span
              className="h-[13px] w-[2.5px] rounded-[1px] bg-[#ff854f]"
              style={{ boxShadow: "0 0 6px #ff6b2c" }}
            />
            <span className="h-[9px] w-[2.5px] rounded-[1px] bg-[#ff6b2c] opacity-70" />
            <span
              className="h-[16px] w-[2.5px] rounded-[1px] bg-[#ff9666]"
              style={{ boxShadow: "0 0 8px #ff6b2c" }}
            />
            <span className="h-[6px] w-[2.5px] rounded-[1px] bg-[#60a5fa] opacity-80" />
          </span>
          <span
            className="pointer-events-none absolute bottom-3 left-[8%] right-[44%] h-[2px] rounded-full"
            style={{
              background:
                "linear-gradient(90deg, transparent, #ff6b2c, #ffb088, transparent)",
              boxShadow: "0 0 10px #ff6b2c",
            }}
          />
        </>
      );
    case "vanguard":
      return (
        <>
          <span
            className="pointer-events-none absolute inset-0"
            style={{
              backgroundImage:
                "radial-gradient(rgba(0, 229, 204, 0.24) 1px, transparent 1px)",
              backgroundSize: "7px 7px",
            }}
          />
          <span className="pointer-events-none absolute top-2 left-[10%] size-[18px] rounded-[2px] border border-[#00e5cc]/55">
            <span className="absolute top-1/2 -left-1 -right-1 h-px bg-[#00e5cc]/60" />
            <span className="absolute left-1/2 -top-1 -bottom-1 w-px bg-[#00e5cc]/60" />
          </span>
          <span
            className="pointer-events-none absolute bottom-2 left-[10%] font-mono tracking-wider text-[#00e5cc]/90"
            style={{ fontSize: "6.5px" }}
          >
            HUD // 53.2
          </span>
        </>
      );
    case "hologram":
      return (
        <>
          <span
            className="pointer-events-none absolute inset-0"
            style={{
              backgroundImage:
                "linear-gradient(rgba(42, 245, 184, 0.14) 1px, transparent 1px), linear-gradient(90deg, rgba(42, 245, 184, 0.14) 1px, transparent 1px)",
              backgroundSize: "10px 10px",
            }}
          />
          <span
            className="pointer-events-none absolute top-[46%] left-[6%] right-[42%] h-[1.5px]"
            style={{
              background:
                "linear-gradient(90deg, transparent, #2af5b8, #6ee7b7, transparent)",
              boxShadow: "0 0 12px #2af5b8",
            }}
          />
        </>
      );
    case "titanium":
      return (
        <span
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              "repeating-linear-gradient(-35deg, rgba(255, 255, 255, 0.03) 0px, rgba(255, 255, 255, 0.03) 1px, transparent 1px, transparent 4px)",
          }}
        />
      );
    case "nebula":
      return (
        <>
          <span
            className="pointer-events-none absolute top-2 left-[10%] size-12 rounded-full blur-[4px]"
            style={{
              background:
                "radial-gradient(circle, rgba(168, 85, 247, 0.52), rgba(236, 72, 153, 0.22) 52%, transparent 72%)",
            }}
          />
          <span
            className="pointer-events-none absolute bottom-2.5 left-[8%] h-[1.5px] w-[48%] rounded-full"
            style={{
              background:
                "linear-gradient(90deg, #38bdf8, #a855f7, #ec4899, transparent)",
              boxShadow: "0 0 8px #a855f7",
            }}
          />
        </>
      );
    default:
      return null;
  }
}

/** Dual-polarity spatial preview: ambient optical stage + diagonal Night/Day split. */
function SpatialSkinPreview({ skin }: { skin: OpticalSpatialSkin }) {
  const config = SPATIAL_STAGE_CONFIG[skin];
  const lightTexture =
    skin === "vanguard"
      ? {
          backgroundImage:
            "radial-gradient(color-mix(in srgb, var(--skin-muted-ink) 26%, transparent) 1px, transparent 1px)",
          backgroundSize: "7px 7px",
        }
      : skin === "hologram"
        ? {
            backgroundImage:
              "linear-gradient(color-mix(in srgb, var(--skin-energy) 14%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in srgb, var(--skin-energy) 14%, transparent) 1px, transparent 1px)",
            backgroundSize: "9px 9px",
          }
        : undefined;

  return (
    <span
      aria-hidden="true"
      data-skin-stage={skin}
      className="relative block aspect-[16/10] overflow-hidden rounded-[calc(var(--radius)+2px)] p-2"
      style={{
        background: config.stageBackground,
        boxShadow:
          "inset 0 1px 0 rgba(255, 255, 255, 0.35), inset 0 0 0 1px rgba(15, 23, 42, 0.14)",
      }}
    >
      <span
        className="relative block size-full overflow-hidden rounded-[var(--radius)]"
        style={{
          boxShadow:
            "0 10px 24px rgba(2, 6, 23, 0.36), 0 0 0 1px rgba(255, 255, 255, 0.22)",
        }}
      >
        {/* Specular optical top rim */}
        <span
          className="pointer-events-none absolute inset-x-0 top-0 z-20 h-[2px]"
          style={{ background: config.topRim }}
        />

        {/* NIGHT layer (Primary optical identity) */}
        <span
          data-skin-preview={skin}
          data-polarity="night"
          className="dark absolute inset-0 flex flex-col bg-[var(--page-canvas)]"
        >
          <span
            className="flex h-1/5 items-center gap-1 border-b border-[var(--surface-border)] px-2"
            style={{ backgroundColor: "var(--skin-glass-shell)" }}
          >
            <span
              className="size-1.5 rounded-[2px]"
              style={{
                backgroundColor: "var(--skin-energy)",
                boxShadow: "0 0 7px var(--skin-energy)",
              }}
            />
            <span className="h-1 w-[18%] rounded-full bg-[var(--muted-foreground)] opacity-70" />
            <span
              className="ml-1.5 font-bold tracking-wider opacity-90"
              style={{ color: "var(--skin-energy)", fontSize: "6.5px" }}
            >
              NIGHT
            </span>
          </span>
          <span className="relative flex flex-1">
            <span
              className="flex w-[28%] flex-col gap-1.5 border-r border-[var(--surface-border)] px-1.5 py-2"
              style={{ backgroundColor: "var(--skin-glass-shell)" }}
            >
              <span className="flex items-center gap-1">
                <span
                  className="size-1.5 shrink-0 rounded-[2px]"
                  style={{
                    backgroundColor:
                      "color-mix(in srgb, var(--skin-energy) 24%, transparent)",
                    border:
                      "1px solid color-mix(in srgb, var(--skin-energy) 55%, transparent)",
                  }}
                />
                <span className="h-1 flex-1 rounded-full bg-[var(--muted-foreground)] opacity-55" />
              </span>
              <span
                className="flex items-center gap-1 rounded-[4px] border px-1 py-0.5"
                style={{
                  backgroundColor: "var(--surface-selected)",
                  borderColor: "var(--skin-selection-line)",
                  boxShadow:
                    "0 0 8px color-mix(in srgb, var(--skin-energy) 28%, transparent)",
                }}
              >
                <span
                  className="size-1.5 shrink-0 rounded-[2px]"
                  style={{ backgroundColor: "var(--skin-energy)" }}
                />
                <span className="h-1 flex-1 rounded-full bg-[var(--foreground)] opacity-90" />
              </span>
              <span className="flex items-center gap-1">
                <span className="size-1.5 shrink-0 rounded-[2px] bg-white/10" />
                <span className="h-1 w-[55%] rounded-full bg-[var(--muted-foreground)] opacity-45" />
              </span>
            </span>
            <span className="relative flex flex-1 flex-col gap-1.5 p-2">
              <SpatialDarkMotif skin={skin} />
              <span className="relative z-10 h-1 w-[44%] rounded-full bg-[var(--foreground)]" />
              <span
                className="relative z-10 h-3.5 w-[66%] rounded-[4px] border"
                style={{
                  backgroundColor:
                    "color-mix(in srgb, var(--surface-selected) 85%, transparent)",
                  borderColor: "var(--skin-selection-line)",
                  boxShadow: "inset 0 1px 0 var(--skin-specular)",
                }}
              />
              <span className="relative z-10 h-1 w-[52%] rounded-full bg-[var(--muted-foreground)] opacity-65" />
            </span>
          </span>
        </span>

        {/* DAY diagonal wedge overlay (Light ceramic / optical daylight polarity) */}
        <span
          data-skin-preview={skin}
          data-polarity="day"
          className="absolute inset-0 z-10 flex flex-col bg-[var(--page-canvas)]"
          style={{ clipPath: "polygon(64% 0%, 100% 0%, 100% 100%, 46% 100%)" }}
        >
          <span
            className="flex h-1/5 items-center justify-end border-b border-[var(--surface-border)] px-2"
            style={{ backgroundColor: "var(--skin-glass-shell)" }}
          >
            <span
              className="font-bold tracking-wider text-[var(--brand)]"
              style={{ fontSize: "6.5px" }}
            >
              DAY
            </span>
          </span>
          <span
            className="relative flex flex-1 flex-col items-end gap-1.5 p-2"
            style={lightTexture}
          >
            <span className="h-1 w-[40%] rounded-full bg-[var(--foreground)] opacity-85" />
            <span
              className="flex h-3.5 w-[44%] items-center justify-end rounded-[4px] border px-1.5"
              style={{
                backgroundColor: "var(--surface-selected)",
                borderColor: "var(--skin-selection-line)",
              }}
            >
              <span className="h-1 w-3.5 rounded-full bg-[var(--brand)]" />
            </span>
            <span className="h-1 w-[38%] rounded-full bg-[var(--muted-foreground)] opacity-55" />
            <span className="h-1 w-[28%] rounded-full bg-[var(--muted-foreground)] opacity-40" />
          </span>
        </span>

        {/* Luminous diagonal prism seam */}
        <svg
          viewBox="0 0 160 100"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 z-20 size-full"
        >
          <line
            x1="102.4"
            y1="0"
            x2="73.6"
            y2="100"
            stroke="rgba(255, 255, 255, 0.85)"
            strokeWidth="1.3"
          />
          <line
            x1="101.2"
            y1="0"
            x2="72.4"
            y2="100"
            stroke={config.seamAccent}
            strokeWidth="1.6"
            strokeOpacity="0.72"
          />
        </svg>
      </span>
    </span>
  );
}

/** Edge-to-edge solid flat preview highlighting each classic skin's signature craft. */
function ClassicSkinPreview({
  skin,
  dark,
}: {
  skin: ClassicDesktopSkin;
  dark: boolean;
}) {
  const isGlass = skin === "glass";
  const isGrove = skin === "grove";
  const isPaper = skin === "paper";
  const hasInsetRing = skin === "paper" || skin === "nord";

  return (
    <span
      aria-hidden="true"
      data-skin-preview={skin}
      className={`relative flex aspect-[16/10] flex-col overflow-hidden rounded-[var(--radius)] border border-[var(--surface-border)] bg-[var(--page-canvas)] ${dark ? "dark" : ""}`}
      style={
        isGlass
          ? {
              background:
                "radial-gradient(ellipse at 0% 35%, var(--skin-glass-blue), transparent 65%), radial-gradient(ellipse at 24% 95%, var(--skin-glass-pink), transparent 62%), var(--skin-glass-base)",
            }
          : undefined
      }
    >
      {/* Flat window titlebar */}
      <span
        className="flex h-[17%] items-center gap-1 border-b border-[var(--surface-border)] bg-[var(--app-shell)] px-2"
        style={isGlass ? { backgroundColor: "var(--skin-glass-shell)" } : undefined}
      >
        <span className="size-1.5 rounded-full bg-[var(--muted-foreground)] opacity-45" />
        <span className="size-1.5 rounded-full bg-[var(--muted-foreground)] opacity-35" />
        <span className="size-1.5 rounded-full bg-[var(--muted-foreground)] opacity-25" />
        <span className="ml-auto h-1 w-1/4 rounded-full bg-[var(--muted-foreground)] opacity-30" />
      </span>

      <span className="flex flex-1">
        {/* Classic sidebar */}
        <span
          className="flex w-[26%] flex-col gap-1.5 border-r border-[var(--surface-border)] bg-[var(--sidebar)] px-1.5 py-2"
          style={isGlass ? { backgroundColor: "var(--skin-glass-shell)" } : undefined}
        >
          <span className="h-1 w-4/5 rounded-full bg-[var(--muted-foreground)] opacity-45" />
          <span
            className="flex h-2.5 w-full items-center rounded-[3px] px-1"
            style={{
              backgroundColor: isGrove
                ? "var(--brand)"
                : isGlass
                  ? "var(--surface)"
                  : "var(--surface-selected)",
              boxShadow: isGlass
                ? "var(--surface-shadow)"
                : hasInsetRing
                  ? "inset 0 0 0 1px var(--skin-selection-line)"
                  : undefined,
            }}
          >
            <span
              className="h-1 w-2/3 rounded-full"
              style={{
                backgroundColor: isGrove
                  ? "var(--brand-foreground)"
                  : "var(--brand)",
                opacity: isGrove ? 0.95 : 0.85,
              }}
            />
          </span>
          <span className="h-1 w-2/3 rounded-full bg-[var(--muted-foreground)] opacity-35" />
          <span className="h-1 w-1/2 rounded-full bg-[var(--muted-foreground)] opacity-25" />
        </span>

        {/* Classic solid reading canvas */}
        <span className="flex flex-1 flex-col gap-1.5 bg-[var(--page-canvas)] p-2.5">
          {isPaper ? (
            <span className="flex items-center gap-1 font-serif text-caption font-bold leading-none tracking-wide text-[var(--foreground)]">
              <span>Aa</span>
              <span className="h-1 w-[44%] rounded-full bg-[var(--foreground)] opacity-80" />
            </span>
          ) : (
            <span className="h-1.5 w-[46%] rounded-full bg-[var(--foreground)] opacity-85" />
          )}
          <span
            className="flex h-3.5 w-full items-center gap-1.5 rounded-[4px] border border-[var(--surface-border)] px-1.5"
            style={{
              backgroundColor:
                skin === "nord"
                  ? "var(--skin-detail-fill)"
                  : "var(--surface-selected)",
            }}
          >
            <span className="size-1.5 rounded-[2px] bg-[var(--brand)]" />
            <span className="h-1 w-1/2 rounded-full bg-[var(--foreground)] opacity-45" />
          </span>
          <span className="h-1 w-[82%] rounded-full bg-[var(--muted-foreground)] opacity-40" />
          <span className="h-1 w-[62%] rounded-full bg-[var(--muted-foreground)] opacity-30" />
        </span>
      </span>
    </span>
  );
}

function SoftSpatialSkinPreview({ dark }: { dark: boolean }) {
  const polarity = (mode: "day" | "night") => (
    <span className="flex items-center gap-1.5 rounded-full border border-[var(--surface-border)] bg-[var(--surface-raised)] px-2 py-1 shadow-surface">
      <span className="size-1.5 rounded-full bg-[var(--brand)]" />
      <span className="h-1 w-10 rounded-full bg-[var(--muted-foreground)] opacity-45" />
      <span className="ml-auto text-[5px] font-semibold tracking-widest text-[var(--muted-foreground)]">{mode}</span>
    </span>
  );

  const desktop = (mode: "day" | "night", isDark: boolean) => (
    <span
      data-skin-preview="soft-spatial"
      data-polarity={mode}
      className={`absolute inset-0 flex flex-col rounded-[calc(var(--radius)+2px)] border border-white/35 p-1.5 shadow-floating ${isDark ? "dark" : ""}`}
      style={{ background: "var(--page-canvas)" }}
    >
      {polarity(mode)}
      <span className="mt-1.5 flex min-h-0 flex-1 gap-1.5">
        <span className="flex w-[27%] flex-col gap-1 rounded-[12px] border border-[var(--surface-border)] bg-[var(--sidebar)] p-1.5 shadow-surface">
          <span className="mb-0.5 h-1 w-4/5 rounded-full bg-[var(--muted-foreground)] opacity-40" />
          <span className="flex items-center gap-1 rounded-lg border border-[var(--skin-selection-line)] bg-[var(--surface-selected)] px-1.5 py-1">
            <span className="size-1.5 rounded-full bg-[var(--brand)]" />
            <span className="h-1 w-4 rounded-full bg-[var(--brand)] opacity-60" />
          </span>
          <span className="h-1 w-3/5 rounded-full bg-[var(--muted-foreground)] opacity-25" />
        </span>
        <span className="flex flex-1 flex-col gap-1.5 rounded-[12px] border border-[var(--surface-border)] bg-[var(--surface)] p-1.5 shadow-floating">
          <span className="h-1.5 w-2/3 rounded-full bg-[var(--foreground)] opacity-75" />
          <span className="h-1 w-2/5 rounded-full bg-[var(--muted-foreground)] opacity-40" />
          <span className="mt-auto grid grid-cols-2 gap-1.5">
            <span className="h-4 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-raised)] shadow-surface" />
            <span className="h-4 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-raised)] shadow-surface" />
          </span>
        </span>
      </span>
    </span>
  );

  return (
    <span
      aria-hidden="true"
      data-skin-stage="soft-spatial"
      data-skin-preview="soft-spatial"
      className={`relative block aspect-[16/10] overflow-hidden rounded-[calc(var(--radius)+2px)] p-2 ${dark ? "dark" : ""}`}
      style={{
        background:
          "radial-gradient(ellipse at 14% 18%, rgba(255,255,255,.78), transparent 56%), radial-gradient(ellipse at 86% 84%, rgba(157,166,192,.3), transparent 61%), var(--skin-glass-base)",
      }}
    >
      <span className="relative block size-full overflow-hidden rounded-[calc(var(--radius)+3px)] border border-white/55 shadow-floating">
        {desktop("night", true)}
        <span className="absolute inset-0 z-10" style={{ clipPath: "polygon(65% 0%, 100% 0%, 100% 100%, 45% 100%)" }}>
          {desktop("day", false)}
        </span>
      </span>
    </span>
  );
}

function SkinPreview({ skin, dark }: { skin: DesktopSkin; dark: boolean }) {
  if (skin === "soft-spatial") return <SoftSpatialSkinPreview dark={dark} />;
  if (isSpatialDesktopSkin(skin)) {
    return <SpatialSkinPreview skin={skin} />;
  }
  return <ClassicSkinPreview skin={skin} dark={dark} />;
}

export function AppearanceSettingsTab({ introduction }: SettingsIntroductionProps = {}) {
  const { t } = useT("settings");
  const { skin, setSkin } = useDesktopAppearance();
  const { theme, resolvedTheme, setTheme } = useTheme();
  const id = useId();
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  const selectSkin = async (next: DesktopSkin) => {
    if (savingRef.current || next === skin) return;
    savingRef.current = true;
    setSaving(true);
    setSaveFailed(false);
    try {
      await setSkin(next);
      toast.success(t(($) => $.auto_save.toast_saved), { id: "desktop-appearance-saved" });
    } catch {
      setSaveFailed(true);
      toast.error?.(t(($) => $.desktop.appearance.save_failed), { id: "desktop-appearance-saved" });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const modeOptions = [
    { value: "light", label: t(($) => $.preferences.theme.light) },
    { value: "dark", label: t(($) => $.preferences.theme.dark) },
    { value: "system", label: t(($) => $.preferences.theme.system) },
  ];

  const skinGroups = [
    {
      key: "spatial" as const,
      title: t(($) => $.desktop.appearance.groups.spatial),
      badge: t(($) => $.desktop.appearance.groups.spatial_badge),
      hint: t(($) => $.desktop.appearance.groups.spatial_hint),
      options: SPATIAL_DESKTOP_SKINS,
    },
    {
      key: "classic" as const,
      title: t(($) => $.desktop.appearance.groups.classic),
      badge: t(($) => $.desktop.appearance.groups.classic_badge),
      hint: t(($) => $.desktop.appearance.groups.classic_hint),
      options: CLASSIC_DESKTOP_SKINS,
    },
  ];

  return (
    <SettingsTab
      introduction={introduction}
      title={t(($) => $.desktop.tabs.appearance)}
      description={t(($) => $.desktop.appearance.description)}
    >
      <SettingsSection>
        <SettingsCard>
          <SettingsRow
            label={t(($) => $.desktop.appearance.mode)}
            description={t(($) => $.desktop.appearance.mode_hint)}
            size="select"
          >
            <Select
              items={modeOptions}
              value={theme ?? "system"}
              onValueChange={(next) => {
                if (next && next !== theme) void setTheme(next);
              }}
            >
              <SelectTrigger size="sm" className="w-full" aria-label={t(($) => $.desktop.appearance.mode)}>
                <SelectValue>{modeOptions.find((option) => option.value === (theme ?? "system"))?.label}</SelectValue>
              </SelectTrigger>
              <SelectContent align="end">
                {modeOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <fieldset className="min-w-0" aria-describedby={`${id}-skin-hint`} aria-busy={saving}>
        <legend className="text-body font-semibold">{t(($) => $.desktop.appearance.skin)}</legend>
        <p id={`${id}-skin-hint`} className="mt-1 text-caption leading-5 text-muted-foreground">
          {t(($) => $.desktop.appearance.skin_hint)}
        </p>

        <div className="mt-4 space-y-6">
          {skinGroups.map((group) => (
            <div key={group.key} data-skin-group={group.key}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-label font-medium text-foreground">{group.title}</h3>
                  <span
                    className={
                      group.key === "spatial"
                        ? "rounded-full border border-brand/25 bg-brand/10 px-2 py-0.5 text-micro font-semibold leading-4 text-brand"
                        : "rounded-full border border-surface-border bg-surface-hover px-2 py-0.5 text-micro font-medium leading-4 text-muted-foreground"
                    }
                  >
                    {group.badge}
                  </span>
                </div>
                <span className="hidden text-caption text-muted-foreground sm:inline">
                  {group.hint}
                </span>
              </div>

              <div className="mt-2.5 grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-3">
                {group.options.map((option) => {
                  const spatialOption = isSpatialDesktopSkin(option) ? option : null;
                  const spatialConfig = spatialOption && spatialOption !== "soft-spatial"
                    ? SPATIAL_STAGE_CONFIG[spatialOption]
                    : null;
                  return (
                    <label
                      key={option}
                      data-selected={skin === option}
                      className="relative min-w-0 cursor-pointer rounded-lg border border-surface-border p-2.5 hover:bg-surface-hover has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring data-[selected=true]:border-brand data-[selected=true]:bg-surface-selected"
                    >
                      <SkinPreview skin={option} dark={resolvedTheme === "dark"} />
                      <span className="mt-2 flex items-center gap-2">
                        <input
                          type="radio"
                          name={`${id}-skin`}
                          value={option}
                          checked={skin === option}
                          aria-labelledby={`${id}-${option}-name`}
                          aria-describedby={`${id}-${option}-description`}
                          aria-disabled={saving}
                          className="size-4 shrink-0 accent-brand"
                          onClick={(event) => { if (savingRef.current) event.preventDefault(); }}
                          onChange={() => void selectSkin(option)}
                        />
                        <span id={`${id}-${option}-name`} className="min-w-0 flex-1 break-words text-body font-medium">
                          {t(($) => $.desktop.appearance.skins[option].name)}
                        </span>
                        {spatialOption && (
                          <span
                            className={spatialConfig
                              ? "shrink-0 rounded px-1.5 py-0.5 text-micro font-semibold leading-3.5"
                              : "shrink-0 rounded border border-brand/20 bg-brand/10 px-1.5 py-0.5 text-micro font-semibold leading-3.5 text-brand"}
                            style={spatialConfig?.tagStyle}
                          >
                            {t(($) => $.desktop.appearance.skins[spatialOption].tag)}
                          </span>
                        )}
                        {skin === option && <Check aria-hidden="true" className="size-4 shrink-0 text-brand" />}
                      </span>
                      <span id={`${id}-${option}-description`} className="mt-1 block text-caption leading-5 text-muted-foreground">
                        {t(($) => $.desktop.appearance.skins[option].description)}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <p role="status" className="mt-3 min-h-5 text-caption text-muted-foreground">
          {saving ? t(($) => $.auto_save.saving) : saveFailed ? t(($) => $.desktop.appearance.save_failed) : ""}
        </p>
      </fieldset>

      <p className="max-w-2xl text-caption leading-5 text-muted-foreground">
        {t(($) => $.desktop.appearance.glass_hint)}
      </p>
    </SettingsTab>
  );
}
