import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

// Reuse the existing isolated native-service fixture, but install the real
// appearance controller/store and real dedicated-window argument contract.
const root = path.resolve(import.meta.dirname, '../..');
const desktop = path.join(root, 'apps/desktop');
const requireDesktop = createRequire(path.join(desktop, 'package.json'));
const requireVite = createRequire(createRequire(requireDesktop.resolve('electron-vite')).resolve('vite'));
const { buildSync } = requireVite('esbuild');
const profile = process.env.CHANGELOG_ELECTRON_PROFILE;
if (!profile) throw new Error('An isolated appearance profile is required');
const bootstrap = path.join(root, 'e2e/fixtures/desktop-appearance-bootstrap.cjs');
let fixture = readFileSync(path.join(root, 'e2e/fixtures/changelog-electron.cjs'), 'utf8');
fixture = fixture.replace('require("./desktop-appearance-bootstrap.cjs")', `require(${JSON.stringify(bootstrap)})`);
const ready = 'app.whenReady().then(async () => {';
if (!fixture.includes(ready)) throw new Error('Native fixture ready hook changed');
fixture = fixture.replace(ready, `${ready}
  // The detail preload synchronously requests its optional cached data before first paint.
  ipcMain.on(ISSUE_WINDOW_CONSUME_SEED_CHANNEL, (event) => { event.returnValue = null; });
  ipcMain.handle('window:open-issue', (_event, request) => {
    const context = parseIssueWindowRequest(request);
    if (!context) throw new Error('Invalid fixture detail destination');
    const detail = new BrowserWindow({width: 1000, height: 800, show: false,
      backgroundColor: appearance.backgroundColor(), titleBarStyle: 'hiddenInset',
      webPreferences: {preload: process.env.CHANGELOG_ELECTRON_PRELOAD,
        contextIsolation: true, sandbox: true,
        additionalArguments: [encodeIssueWindowArgument(context), '--multica-locale=zh-CN']}});
    appearance.attachWindow(detail);
    detail.once('ready-to-show', () => detail.show());
    void detail.loadURL(rendererUrl);
  });
`);
fixture = fixture.replace('width: 1380, height: 1000, show: true,', "width: 1380, height: 1000, show: false, titleBarStyle: 'hiddenInset',");
fixture = fixture.replace('await window.loadURL(rendererUrl);', "window.once('ready-to-show', () => window.show()); await window.loadURL(rendererUrl);");
const outfile = path.join(profile, 'appearance-acceptance.cjs');
buildSync({stdin: {contents: `
import { parseIssueWindowRequest, encodeIssueWindowArgument } from ${JSON.stringify(path.join(desktop, 'src/shared/issue-window.ts'))};
import { ISSUE_WINDOW_CONSUME_SEED_CHANNEL } from ${JSON.stringify(path.join(desktop, 'src/shared/issue-window-seed.ts'))};
${fixture}`, loader: 'ts', resolveDir: desktop}, bundle: true, platform: 'node', format: 'cjs', external: ['electron', bootstrap], outfile, logLevel: 'error'});
createRequire(import.meta.url)(outfile);
