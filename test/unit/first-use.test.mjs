import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runProcess } from '../../src/core/proc.mjs';
import { inspectBrowserCache } from '../../src/core/browser-cache.mjs';
import { runMcpDoctorReadOnly } from '../../src/mcp-hub/auditor.mjs';
import { resolveQaDirectory } from '../../src/domains/workspace/resolve.mjs';
import { recoverToolchain } from '../../src/setup/toolchain-install.mjs';
import { configureLocalClients, LOCAL_SERVERS } from '../../src/setup/client-config.mjs';

const cli = fileURLToPath(new URL('../../tools/aitest.mjs', import.meta.url));
const modules = fileURLToPath(new URL('../../templates/playwright-qa/node_modules', import.meta.url));

test('setup and bootstrap previews leave a cold target absent and emit one JSON result', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-preview-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const target = path.join(temp, 'cold');
  for (const cmd of ['setup', 'bootstrap']) {
    const res = await runProcess(process.execPath, [cli, cmd, '--target', target, '--dry-run', '--json']);
    assert.equal(res.code, 0, res.stdout);
    assert.equal(JSON.parse(res.stdout).data.dryRun, true);
    assert.equal(fs.existsSync(target), false);
  }
  const apply = await runProcess(process.execPath, [cli, 'bootstrap', '--target', target, '--skip-install', '--json']);
  assert.equal(apply.code, 0, apply.stdout);
  assert.equal(JSON.parse(apply.stdout).tool, 'bootstrap');
});

test('project client setup preserves settings and comments and is stable on repeat', t => {
  const qa = fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-clients-'));
  t.after(() => fs.rmSync(qa, { recursive: true, force: true }));
  fs.symlinkSync(modules, path.join(qa, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  fs.mkdirSync(path.join(qa, '.codex'));
  const file = path.join(qa, '.codex/config.toml');
  const original = '# My settings\n[mcp_servers.custom]\ncommand = "local"\n';
  fs.writeFileSync(file, original);
  const first = configureLocalClients(qa);
  const written = fs.readFileSync(file, 'utf8');
  assert.ok(written.startsWith(original));
  assert.deepEqual(JSON.parse(fs.readFileSync(first.jsonFile, 'utf8')).mcpServers, LOCAL_SERVERS);
  configureLocalClients(qa);
  assert.equal(fs.readFileSync(file, 'utf8'), written);
  const custom = "[ mcp_servers . 'chrome-devtools' ]\ncommand = 'custom-chrome'\n";
  fs.writeFileSync(file, custom);
  fs.unlinkSync(first.jsonFile);
  const partial = configureLocalClients(qa);
  assert.deepEqual(partial.preserved, [file + '#chrome-devtools']);
  assert.ok(fs.readFileSync(file, 'utf8').startsWith(custom));
  assert.ok(fs.existsSync(first.jsonFile));
  fs.writeFileSync(file, '[invalid');
  fs.unlinkSync(first.jsonFile);
  assert.throws(() => configureLocalClients(qa));
  assert.equal(fs.existsSync(first.jsonFile), false);
});

test('setup protects an existing QA project and refuses a workspace outside the target', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-existing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'qa'));
  fs.writeFileSync(path.join(dir, 'qa/package.json'), '{"private":true}');
  for (const args of [[], ['--qa-dir', '..']]) {
    const res = await runProcess(process.execPath, [cli, 'setup', '--target', dir, ...args, '--json']);
    assert.equal(res.code, 2);
    assert.equal(JSON.parse(res.stdout).blockerKind, 'setup-workspace');
    assert.equal(fs.readFileSync(path.join(dir, 'qa/package.json'), 'utf8'), '{"private":true}');
  }
});

test('doctor requires browser installation markers for the workspace version and blocks malformed MCP locks', t => {
  const qa = fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-cache-'));
  t.after(() => fs.rmSync(qa, { recursive: true, force: true }));
  const before = process.env.PLAYWRIGHT_BROWSERS_PATH;
  process.env.PLAYWRIGHT_BROWSERS_PATH = '0';
  t.after(() => { if (before === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH; else process.env.PLAYWRIGHT_BROWSERS_PATH = before; });
  const core = path.join(qa, 'node_modules/playwright-core');
  const cache = path.join(core, '.local-browsers');
  fs.mkdirSync(path.join(cache, 'chromium-12'), { recursive: true });
  fs.writeFileSync(path.join(core, 'browsers.json'), JSON.stringify({ browsers: [{ name: 'chromium', revision: '13' }] }));
  fs.writeFileSync(path.join(cache, 'chromium-12/INSTALLATION_COMPLETE'), '');
  assert.equal(inspectBrowserCache(qa).ready, false);
  fs.mkdirSync(path.join(cache, 'chromium-13'));
  fs.writeFileSync(path.join(cache, 'chromium-13/INSTALLATION_COMPLETE'), '');
  assert.equal(inspectBrowserCache(qa).ready, true);
  fs.mkdirSync(path.join(qa, '.aitest'));
  for (const lock of ['{', '{"hashes":[]}']) {
    fs.writeFileSync(path.join(qa, '.aitest/mcp.lock'), lock);
    assert.equal(runMcpDoctorReadOnly(qa).ok, false);
  }
});

test('bootstrap respects an explicit QA subdirectory beside an existing root Playwright project', async t => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-root-pw-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  fs.writeFileSync(path.join(repo, 'playwright.config.ts'), 'export default {};');
  const res = await runProcess(process.execPath, [cli, 'bootstrap', '--target', repo, '--qa-dir', 'checks', '--skip-install', '--json']);
  assert.equal(res.code, 0, res.stdout);
  assert.equal(JSON.parse(res.stdout).data.qaDir, path.join(repo, 'checks'));
  assert.equal(fs.existsSync(path.join(repo, 'aitest.runtime.json')), false);
});

test('workspace resolution uses the sealed QA project beside a host Playwright config', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-select-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const qa = path.join(root, 'qa');
  fs.mkdirSync(path.join(qa, '.aitest'), { recursive: true });
  for (const dir of [root, qa]) fs.writeFileSync(path.join(dir, 'playwright.config.ts'), 'export default {};');
  fs.writeFileSync(path.join(qa, '.aitest/governance.lock'), '{}');
  assert.equal(resolveQaDirectory(root), qa);
  assert.equal(resolveQaDirectory(qa), qa);
  assert.equal(resolveQaDirectory(root, 'misspelled'), null);
});

test('interrupted toolchain switch restores the old complete directory', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-swap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const previous = path.join(dir, '.previous-node_modules');
  fs.mkdirSync(previous);
  fs.writeFileSync(path.join(previous, 'old'), 'intact');
  recoverToolchain(dir);
  assert.equal(fs.readFileSync(path.join(dir, 'node_modules/old'), 'utf8'), 'intact');
  fs.mkdirSync(previous);
  recoverToolchain(dir);
  assert.equal(fs.existsSync(previous), false);
});
