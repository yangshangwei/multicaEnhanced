import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

// Reuse the isolated native-service fixture and install both the real
// appearance controller and the real desktop AI assist controller against the
// test-owned userData profile. Daemon/updater/external hosts remain blocked.
const root = path.resolve(import.meta.dirname, "../..");
const desktop = path.join(root, "apps/desktop");
const requireDesktop = createRequire(path.join(desktop, "package.json"));
const requireVite = createRequire(createRequire(requireDesktop.resolve("electron-vite")).resolve("vite"));
const { buildSync } = requireVite("esbuild");
const profile = process.env.CHANGELOG_ELECTRON_PROFILE;
if (!profile) throw new Error("An isolated Electron profile is required");

const bootstrap = path.join(root, "e2e/fixtures/desktop-appearance-bootstrap.cjs");
const aiAssistOutfile = path.join(profile, "ai-assist-controller.cjs");
buildSync({
  entryPoints: [path.join(desktop, "src/main/ai-assist/controller.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron"],
  outfile: aiAssistOutfile,
  logLevel: "error",
});

let fixture = readFileSync(path.join(root, "e2e/fixtures/changelog-electron.cjs"), "utf8");
fixture = fixture.replace('require("./desktop-appearance-bootstrap.cjs")', `require(${JSON.stringify(bootstrap)})`);
const ready = "app.whenReady().then(async () => {";
if (!fixture.includes(ready)) throw new Error("Native fixture ready hook changed");
fixture = fixture.replace(
  ready,
  `${ready}
  const { registerAIAssistController } = require(${JSON.stringify(aiAssistOutfile)});
  const aiAssist = await registerAIAssistController(app.getPath("userData"));
  globalThis.aiAssistAcceptance = { aiAssist };
`,
);
fixture = fixture.replace(
  "appearance.attachWindow(window);",
  "appearance.attachWindow(window);\n  aiAssist.attachWindow(window);",
);
fixture = fixture.replace(
  "width: 1380, height: 1000, show: true,",
  "width: 1380, height: 1000, show: false, titleBarStyle: 'hiddenInset',",
);
fixture = fixture.replace(
  "await window.loadURL(rendererUrl);",
  "window.once('ready-to-show', () => window.show()); await window.loadURL(rendererUrl);",
);

const outfile = path.join(profile, "ai-assist-acceptance.cjs");
buildSync({
  stdin: { contents: fixture, loader: "ts", resolveDir: desktop },
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron", bootstrap, aiAssistOutfile],
  outfile,
  logLevel: "error",
});
createRequire(import.meta.url)(outfile);
