// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DESKTOP_CANVAS_COLORS, DESKTOP_SKINS } from "../../shared/appearance";

const root = resolve(import.meta.dirname, "../../../../..");
const source = readFileSync(resolve(root, "packages/ui/styles/desktop-skins.css"), "utf8");
type RGB = [number, number, number];

function declarations(selector: string) {
  const start = source.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`Missing palette: ${selector}`);
  return Object.fromEntries(
    [...source.slice(start, source.indexOf("\n}", start)).matchAll(/(--[\w-]+):\s*([^;]+);/g)]
      .map(([, key, value]) => [key, value!.trim()]),
  );
}

const common = declarations(":is(html[data-desktop-skin], [data-skin-preview])");
const dark = declarations(":is(html[data-desktop-skin].dark, [data-skin-preview].dark)");
function colors(skin: string, mode: string) {
  const selector = `:is(html[data-desktop-skin="${skin}"], [data-skin-preview="${skin}"])${mode === "dark" ? ".dark" : ":not(.dark)"}`;
  const values = { ...common, ...(mode === "dark" ? dark : {}), ...declarations(selector) };
  return (token: string): string => {
    let value = values[token];
    for (let hops = 0; hops < 8 && value?.startsWith("var("); hops++) {
      value = values[value.slice(4, -1)];
    }
    if (!value) throw new Error(`Unresolved ${token}`);
    return value;
  };
}

function rgb(value: string): RGB {
  if (!/^#[\da-f]{6}([\da-f]{2})?$/i.test(value)) throw new Error(`Expected hex: ${value}`);
  return [1, 3, 5].map((offset) => parseInt(value.slice(offset, offset + 2), 16)) as RGB;
}
function luminance(color: RGB) {
  const linear = color.map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722;
}
function ratio(a: RGB, b: RGB) {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high! + 0.05) / (low! + 0.05);
}
function blend(foreground: RGB, background: RGB, alpha: number): RGB {
  return foreground.map((c, index) => c * alpha + background[index]! * (1 - alpha)) as RGB;
}

describe.each(DESKTOP_SKINS)("%s desktop palette", (skin) => {
  it.each(["light", "dark"] as const)("keeps %s text, selected states and form boundaries readable", (mode) => {
    const color = colors(skin, mode);
    expect(color("--page-canvas"), "native window and first CSS paint must agree").toBe(DESKTOP_CANVAS_COLORS[skin][mode]);
    const surfaces = ["--app-shell", "--page-canvas", "--surface", "--surface-raised", "--surface-hover", "--surface-selected", "--sidebar", "--sidebar-accent"];
    const text = ["--foreground", "--muted-foreground", "--brand", "--success-foreground", "--warning-foreground", "--info-foreground", "--destructive-foreground"];
    for (const surface of surfaces) {
      for (const ink of text) {
        expect(ratio(rgb(color(ink)), rgb(color(surface))), `${mode} ${ink} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
      for (const boundary of ["--input", "--ring", "--sidebar-ring", "--faint-foreground"]) {
        expect(ratio(rgb(color(boundary)), rgb(color(surface))), `${boundary} on ${surface}`).toBeGreaterThanOrEqual(3);
      }
    }
    expect(color("--primary"), "Signal-Not-Paint: --primary must stay distinct from --brand").not.toBe(color("--brand"));
    expect(color("--faint-foreground"), "--faint-foreground must step back from --muted-foreground").not.toBe(color("--muted-foreground"));
    expect(ratio(rgb(color("--primary-foreground")), rgb(color("--primary"))), "filled --primary").toBeGreaterThanOrEqual(4.5);
    for (const fill of ["--brand", "--brand-hover", "--brand-active"]) {
      expect(ratio(rgb(color("--brand-foreground")), rgb(color(fill))), `filled ${fill}`).toBeGreaterThanOrEqual(4.5);
    }
    // Lowlight ink roles above are already checked on all neutral surfaces.
    // Shiki exposes arbitrary per-token sRGB values. Bound the least-contrast
    // possible result of the desktop ink adjustment (white in light mode,
    // black in dark mode), rather than testing only today's language sample.
    const shikiInk = source.match(new RegExp(`color: color-mix\\(in srgb, var\\(--shiki-${mode}\\) (\\d+)%, (black|white)\\)`));
    expect(shikiInk, "Shiki ink must have a bounded contrast adjustment").not.toBeNull();
    const retainedInk = Number(shikiInk![1]) / 100;
    const worstChannel = mode === "dark" ? 255 * (1 - retainedInk) : 255 * retainedInk;
    const shikiWorstInk: RGB = [worstChannel, worstChannel, worstChannel];
    for (const surface of ["--page-canvas", "--surface", "--surface-hover"]) {
      expect(ratio(shikiWorstInk, rgb(color(surface))), `Shiki worst ink on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
    // Semantic badge/alert tinted fills (10% light; 20% dark status, 15% dark brand)
    // must preserve AA contrast across all desktop skins, alongside 30% dark destructive hover.
    const tintedPairs = [
      ["--destructive-foreground", "--destructive", 0.1, 0.2],
      ["--success-foreground", "--success", 0.1, 0.2],
      ["--warning-foreground", "--warning", 0.1, 0.2],
      ["--info-foreground", "--info", 0.1, 0.2],
      ["--brand-active", "--brand", 0.1, 0.15],
    ] as const;
    for (const surface of ["--page-canvas", "--surface", "--surface-raised"]) {
      for (const [fg, bg, lightAlpha, darkAlpha] of tintedPairs) {
        const fill = blend(rgb(color(bg)), rgb(color(surface)), mode === "dark" ? darkAlpha : lightAlpha);
        expect(ratio(rgb(color(fg)), fill), `${mode} ${fg} on ${bg} tint over ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    for (const surface of ["--page-canvas", "--surface"]) {
      const fill = blend(rgb(color("--destructive")), rgb(color(surface)), mode === "dark" ? 0.3 : 0.2);
      expect(ratio(rgb(color("--destructive-foreground")), fill), `destructive hover on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("desktop-only skin integration", () => {
  it("leaves the default Web stylesheet untouched", () => {
    const web = readFileSync(resolve(root, "apps/web/app/globals.css"), "utf8");
    const desktop = readFileSync(resolve(root, "apps/desktop/src/renderer/src/globals.css"), "utf8");
    expect(web).not.toContain("desktop-skins.css");
    expect(desktop).toContain('@import "@multica/ui/styles/desktop-skins.css"');
  });

  it("scans packages/ui .ts and .tsx sources in desktop globals.css so utility classes in .ts files are built", () => {
    const desktop = readFileSync(resolve(root, "apps/desktop/src/renderer/src/globals.css"), "utf8");
    expect(desktop).toContain('@source "../../../../../packages/ui/**/*.{ts,tsx}";');
  });

  it.each(["light", "dark"])("keeps Glass %s chrome readable over its strongest tints", (mode) => {
    const color = colors("glass", mode);
    const tint = color("--skin-glass-shell");
    const alpha = parseInt(tint.slice(7, 9), 16) / 255;
    for (const background of ["--skin-glass-blue", "--skin-glass-pink", "--skin-glass-base"]) {
      const painted = blend(rgb(tint), rgb(color(background)), alpha);
      for (const ink of ["--foreground", "--muted-foreground", "--brand"]) {
        expect(ratio(rgb(color(ink)), painted), `${ink} over ${background}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it.each(["light", "dark"])("keeps Soft Spatial %s chrome readable over ambient tints", (mode) => {
    const color = colors("soft-spatial", mode);
    const tint = color("--skin-glass-shell");
    const alpha = parseInt(tint.slice(7, 9), 16) / 255;
    for (const background of ["--skin-glass-blue", "--skin-glass-pink", "--skin-glass-base"]) {
      const painted = blend(rgb(tint), rgb(color(background)), alpha);
      for (const ink of ["--foreground", "--muted-foreground", "--brand"]) {
        expect(ratio(rgb(color(ink)), painted), `${ink} over ${background}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
