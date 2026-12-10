import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runNpm, runProcess } from '../src/core/proc.mjs';
import { nativeOnboarding } from './native-onboarding.mjs';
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
  await nativeOnboarding({ scratch, project, qa, env, install, tarball: path.join(scratch, packed[0].filename), checked });

  // Existing v6.9.9 workspace with owner settings, custom MCP and a custom agent.
  const oldDir = path.join(scratch, 'v699');
  const oldProject = path.join(scratch, 'owner project');
  await checked(runNpm(['install', '--prefix', oldDir, '--no-audit', '--no-fund', 'ai-test-workbench@6.9.9'], { env }));
  await checked(runProcess(process.execPath, [path.join(oldDir, 'node_modules/ai-test-workbench/tools/aitest.mjs'),
    'setup', '--target', oldProject, '--json'], { env }));
  const oldQa = path.join(oldProject, 'qa');
  const seal = fs.readFileSync(path.join(oldQa, '.aitest/governance.lock'));
  fs.mkdirSync(path.join(oldProject, '.codex'), { recursive: true });
  const rootConfig = path.join(oldProject, '.codex/config.toml');
  const custom = '# Owner settings\n[mcp_servers.chrome-devtools]\ncommand = "owner-chrome"\n';
  fs.writeFileSync(rootConfig, custom);
  const agentFile = path.join(oldQa, '.codex/agents/playwright_test_planner.toml');
  const ownerAgent = '# Owner agent instructions\n' + fs.readFileSync(agentFile, 'utf8');
  fs.writeFileSync(agentFile, ownerAgent);
  const migrated = JSON.parse(await checked(runProcess(process.execPath, [cli, 'setup', '--target', oldProject, '--json'], { env })));
  assert.ok(migrated.data.clients.preserved.includes(rootConfig + '#chrome-devtools'));
  assert.ok(migrated.data.preservedAgents.includes(agentFile));
  assert.ok(fs.readFileSync(rootConfig, 'utf8').startsWith(custom));
  assert.equal(fs.readFileSync(agentFile, 'utf8'), ownerAgent);
  assert.deepEqual(fs.readFileSync(path.join(oldQa, '.aitest/governance.lock')), seal);
  await checked(runProcess(process.execPath, [cli, 'governance', 'verify', '--target', oldProject, '--json'], { env }));
  console.log('v6.9.9 upgrade verified with owner MCP settings, custom agent and original governance lock.');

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
} catch (error) {
  console.error('First-use acceptance failed:', error);
  throw error;
} finally {
  await fs.promises.rm(scratch, { recursive: true, force: true, maxRetries: 12, retryDelay: 300 });
}
