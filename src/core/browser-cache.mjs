// @ts-check
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** @param {string} [qaDir] */
export function getBrowserCacheCandidates(qaDir = process.cwd()) {
  const override = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (override === '0') return [path.resolve(qaDir, 'node_modules/playwright-core/.local-browsers')];
  if (override) return [path.resolve(process.env.INIT_CWD || qaDir, override)];
  if (process.platform === 'win32') return [path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData/Local'), 'ms-playwright')];
  if (process.platform === 'darwin') return [path.join(os.homedir(), 'Library/Caches/ms-playwright')];
  return [path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'ms-playwright')];
}

/** Read installation markers only. The setup command tests whether Chromium can launch.
 * @param {string} [qaDir] */
export function inspectBrowserCache(qaDir) {
  const [dir] = getBrowserCacheCandidates(qaDir);
  /** @type {string[]} */
  let expected = [];
  if (qaDir) {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(qaDir, 'node_modules/playwright-core/browsers.json'), 'utf8'));
      expected = manifest.browsers.filter((/** @type {{name:string}} */ browser) =>
        ['chromium', 'chromium-headless-shell'].includes(browser.name)).map((/** @type {{name:string,revision:string}} */ browser) =>
        browser.name.replaceAll('-', '_') + '-' + browser.revision);
    } catch { /* A cold workspace has no installed Playwright package. */ }
  }
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const chromiumEntries = entries.filter(entry => entry.isDirectory() && /^chromium(?:_headless_shell)?-\d+$/.test(entry.name) &&
      fs.existsSync(path.join(dir, entry.name, 'INSTALLATION_COMPLETE'))).map(entry => entry.name);
    const ready = expected.length > 0 ? expected.every((/** @type {string} */ name) => chromiumEntries.includes(name)) : chromiumEntries.length > 0;
    return { exists: true, dir, entries: entries.map(entry => entry.name), chromiumEntries, ready };
  } catch {
    return { exists: false, dir, entries: [], chromiumEntries: [], ready: false };
  }
}
