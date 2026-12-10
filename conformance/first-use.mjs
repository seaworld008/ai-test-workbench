import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runNpm, runProcess } from '../src/core/proc.mjs';
import { REPO_ROOT } from '../src/core/version.mjs';

const base = process.platform === 'darwin' ? '/private/tmp' : os.tmpdir();
const scratch = fs.mkdtempSync(path.join(base, 'aitw-new-'));
const project = path.join(scratch, 'sample project');
const qa = path.join(project, 'qa');
const home = path.join(scratch, 'home');
fs.mkdirSync(home);
const env = { ...process.env, HOME: home, USERPROFILE: home, PLAYWRIGHT_BROWSERS_PATH: path.join(scratch, 'browsers'),
  npm_config_cache: path.join(scratch, 'npm-cache'), AITEST_DATA_DIR: path.join(scratch, 'data') };

async function checked(promise) {
  const result = await promise;
  assert.equal(result.code, 0, result.stderr + '\n' + result.stdout);
  return result.stdout;
}

try {
  const packed = JSON.parse(await checked(runNpm(['pack', '--json', '--pack-destination', scratch], { cwd: REPO_ROOT, env })));
  const install = path.join(scratch, 'install');
  await checked(runNpm(['install', '--prefix', install, '--no-audit', '--no-fund', path.join(scratch, packed[0].filename)], { env }));
  const cli = path.join(install, 'node_modules/ai-test-workbench/tools/aitest.mjs');
  const setup = async () => JSON.parse(await checked(runProcess(process.execPath, [cli, 'setup', '--target', project, '--json'], { env, timeoutMs: 600000 })));
  const cold = await setup();
  assert.equal(cold.data.agents.length, 3);
  assert.equal(cold.data.skill, 'linked');
  assert.equal(cold.data.clients.servers.length, 4);
  const repeat = await setup();
  assert.deepEqual(repeat.data, cold.data);
  const smoke = JSON.parse(await checked(runProcess(process.execPath, [cli, 'run', '--target', project, '--suite', 'smoke', '--audit', '--json'], { env })));
  assert.equal(smoke.ok, true);
  console.log(smoke.summary);
  console.log(await checked(runProcess(process.execPath, [path.join(REPO_ROOT, 'conformance/setup-clients.mjs'), qa], { env, timeoutMs: 120000 })));

  // The preceding public release has neither DevTools nor a TOML reader in its governed lockfile.
  const legacyTools = path.join(scratch, 'previous');
  const legacyProject = path.join(scratch, 'previous project');
  const legacyQa = path.join(legacyProject, 'qa');
  await checked(runNpm(['install', '--prefix', legacyTools, '--no-audit', '--no-fund', 'ai-test-workbench@6.9.8'], { env }));
  await checked(runProcess(process.execPath, [path.join(legacyTools, 'node_modules/ai-test-workbench/tools/aitest.mjs'),
    'init', '--target', legacyProject, '--loop', 'none', '--skip-install', '--json'], { env }));
  const originalLock = fs.readFileSync(path.join(legacyQa, '.aitest/governance.lock'));
  await checked(runProcess(process.execPath, [cli, 'setup', '--target', legacyProject, '--json'], { env }));
  await checked(runProcess(process.execPath, [cli, 'governance', 'verify', '--target', legacyProject, '--json'], { env }));
  assert.deepEqual(fs.readFileSync(path.join(legacyQa, '.aitest/governance.lock')), originalLock);
  console.log('v6.9.8 upgrade verified with the original governance lock');
  console.log(await checked(runProcess(process.execPath, [path.join(REPO_ROOT, 'conformance/setup-clients.mjs'), legacyQa], { env, timeoutMs: 120000 })));
} finally {
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
}
