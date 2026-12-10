// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { resolveIsolatedEngineDirs, resolvePlatformAsset } from '../codemap/providers/engine-manifest.mjs';
import { createCbmClient } from '../codemap/providers/cbm-client.mjs';
import { installGraphEngine, probeEngineHealth, verifyBinaryChecksum } from '../codemap/providers/engine-installer.mjs';
import { runNpm, runPlaywright } from '../core/proc.mjs';
import { REPO_ROOT, WORKBENCH_VERSION } from '../core/version.mjs';
import { withWorkspaceWriteLock } from '../jobs/workspace-lock.mjs';

const template = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'templates/playwright-qa/package.json'), 'utf8'));

/** @param {string} file */
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** @param {import('../core/proc.mjs').RunProcessResult} result @param {string} label */
function check(result, label) {
  if (result.code !== 0) throw new Error(label + ' (exit ' + result.code + '): ' + (result.stderr || result.stdout).slice(-2000));
}

/** @param {string} qaDir */
export async function prepareDependencies(qaDir) {
  const pkg = readJson(path.join(qaDir, 'package.json'));
  const pins = template.devDependencies;
  const installed = readJson(path.join(qaDir, 'node_modules/.package-lock.json'));
  const lock = readJson(path.join(qaDir, 'package-lock.json'));
  if (!pkg || !lock) throw new Error('Restore the QA package manifest and its lockfile before running setup.');
  const matching = installed && Object.keys(pkg.devDependencies || {}).every(name => {
    const key = 'node_modules/' + name;
    return installed.packages?.[key]?.version === lock.packages?.[key]?.version &&
      readJson(path.join(qaDir, key, 'package.json'))?.version === lock.packages?.[key]?.version;
  });
  if (!matching || (await runNpm(['ls', '--all', '--include=dev', '--json'], { cwd: qaDir })).code !== 0) {
    check(await runNpm(['ci', '--include=dev', '--no-audit', '--no-fund'], { cwd: qaDir }), 'QA npm install');
  }

  const dir = path.join(qaDir, '.aitest/toolchain');
  const localPackage = path.join(dir, 'node_modules/ai-test-workbench');
  fs.mkdirSync(dir, { recursive: true });
  const addons = ['chrome-devtools-mcp', 'smol-toml'].filter(name =>
    readJson(path.join(qaDir, 'node_modules', name, 'package.json'))?.version !== pins[name]);
  const localMissing = addons.some(name => readJson(path.join(dir, 'node_modules', name, 'package.json'))?.version !== pins[name]);
  if (localMissing || readJson(path.join(localPackage, 'package.json'))?.version !== WORKBENCH_VERSION ||
      !fs.existsSync(path.join(localPackage, 'tools/qa-mcp.mjs'))) {
    // npm packs the executing release's files list. The installation remains usable after npx cache eviction.
    check(await runNpm(['install', '--prefix', dir, '--install-links', '--ignore-scripts', '--no-save',
      '--no-package-lock', '--no-audit', '--no-fund', REPO_ROOT, ...addons.map(name => name + '@' + pins[name])], { cwd: dir }), 'Local workbench install');
  }
  const playwright = readJson(path.join(qaDir, 'node_modules/@playwright/test/package.json'))?.version;
  if (!playwright) throw new Error('QA lockfile must include @playwright/test.');
  return { dir, version: WORKBENCH_VERSION, playwright, devtools: pins['chrome-devtools-mcp'] };
}

/** @param {string} qaDir @param {boolean} withDeps */
export async function prepareBrowser(qaDir, withDeps) {
  check(await runPlaywright(qaDir, ['install', ...(withDeps ? ['--with-deps'] : []), 'chromium']), 'Chromium install');
  const { chromium } = createRequire(path.join(qaDir, 'package.json'))('playwright');
  const executable = chromium.executablePath();
  fs.accessSync(executable, fs.constants.X_OK);
  const browser = await chromium.launch({ headless: true, timeout: 20000 });
  try {
    const page = await browser.newPage();
    await page.setContent('<title>QA ready</title>');
    if (await page.title() !== 'QA ready') throw new Error('Chromium page check failed');
    const version = browser.version();
    if (process.platform !== 'linux') return { executable, version, devtoolsExecutable: executable, devtoolsVersion: version };
    // Some distributions only grant Chrome a user namespace at the system package's installation path.
    // Check a real sandboxed page with the selected binary before registering it with DevTools.
    const candidates = [executable, '/opt/google/chrome/chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
    const failures = [];
    for (const candidate of candidates.filter(file => fs.existsSync(file))) {
      try {
        const sandboxed = await chromium.launch({ executablePath: candidate, chromiumSandbox: true, timeout: 15000 });
        try {
          const tab = await sandboxed.newPage();
          await tab.goto('about:blank');
          return { executable, version, devtoolsExecutable: candidate, devtoolsVersion: sandboxed.version() };
        } finally {
          await sandboxed.close();
        }
      } catch (err) {
        failures.push(candidate + ': ' + (err instanceof Error ? err.message : String(err)).slice(0, 240));
      }
    }
    throw new Error('Chrome DevTools needs a sandbox-enabled Chrome or Chromium. Install the distribution-supported browser and rerun setup. ' + failures.join(' | '));
  } finally {
    await browser.close();
  }
}

/** @param {string | undefined} fromFile */
export async function prepareGraphEngine(fromFile) {
  const asset = resolvePlatformAsset();
  if (!asset) throw new Error('No pinned graph engine available for ' + process.platform + '-' + process.arch);
  const dirs = resolveIsolatedEngineDirs();
  if (!dirs.safety.safe || !dirs.cacheSafety.safe) throw new Error([...dirs.safety.issues, ...dirs.cacheSafety.issues].join(' '));
  fs.mkdirSync(dirs.binBaseDir, { recursive: true });
  return withWorkspaceWriteLock(dirs.binBaseDir, async () => {
    const receipt = readJson(path.join(dirs.binDir, 'receipt.json'));
    const verified = receipt?.archiveSha256 === asset.sha256 &&
      verifyBinaryChecksum(dirs.binaryPath, receipt.binarySha256).ok;
    const install = !fromFile && verified ? receipt : await installGraphEngine({ fromFile });
    const health = await probeEngineHealth(asset.id, { binaryPath: dirs.binaryPath, binarySha256: install.binarySha256 });
    if (!health.ok || health.installedVersion !== asset.version) {
      throw new Error(health.reason || 'Unexpected graph engine version: ' + health.installedVersion);
    }
    const client = createCbmClient({ binaryPath: dirs.binaryPath });
    const projects = await client.listProjects({ limit: 1 });
    if (!projects.ok) throw new Error(projects.error || 'Graph engine list_projects failed');
    return { version: asset.version, binaryPath: dirs.binaryPath, binarySha256: install.binarySha256,
      runtimeDir: client.runtimeDir, cacheDir: client.cacheDir };
  });
}
