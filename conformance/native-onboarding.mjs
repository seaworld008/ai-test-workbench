import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolvePlatformAsset } from '../src/codemap/providers/engine-manifest.mjs';
import { downloadArchive } from '../src/core/download-archive.mjs';
import { runProcess, runNpm } from '../src/core/proc.mjs';
import { WORKBENCH_VERSION } from '../src/core/version.mjs';
import { startInstallProxy } from './install-proxy.mjs';
import { readCodexProject, nativeCodex } from './codex-root.mjs';
import { verifyClients } from './setup-clients.mjs';

function noNodeEnv(temp, env) {
  const win = process.platform === 'win32';
  let systemPath;
  if (win) {
    const windows = process.env.SystemRoot;
    systemPath = [path.join(windows, 'System32'), windows, path.join(windows, 'System32/WindowsPowerShell/v1.0')].join(';');
  } else {
    const bin = path.join(temp, 'system-bin');
    fs.mkdirSync(bin);
    for (const dir of ['/usr/bin', '/bin', '/usr/sbin', '/sbin']) {
      for (const name of fs.readdirSync(dir)) {
        if (/^(node(js)?|npm|npx|corepack|codex)$/.test(name)) continue;
        const target = path.join(bin, name);
        if (!fs.lstatSync(target, { throwIfNoEntry: false })) fs.symlinkSync(path.join(dir, name), target);
      }
    }
    systemPath = bin;
  }
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !/^(path|node_path|npm_execpath|npm_node_execpath|aitw_portable_node|aitw_node_archive|aitw_node_mirror)$/i.test(k)));
  return { ...clean, PATH: systemPath };
}

export async function nativeOnboarding({ scratch, project, qa, env, install, tarball, checked }) {
  const coldEnv = noNodeEnv(scratch, env);
  const win = process.platform === 'win32';
  const absent = await runProcess(win ? 'where.exe' : '/bin/sh', win ? ['node.exe'] : ['-c', 'command -v node || command -v npm'], { env: coldEnv });
  assert.notEqual(absent.code, 0, 'A system Node is visible to the clean installer');
  const osCommand = win ? path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe') : '/bin/sh';
  const script = path.join(install, 'node_modules/ai-test-workbench/installers', win ? 'install.ps1' : 'install.sh');
  const shellArgs = win ? ['-NoProfile', '-NonInteractive', '-File', script] : [script];
  const asset = resolvePlatformAsset();
  const archive = path.join(scratch, asset.asset);
  await downloadArchive(asset.downloadUrl, archive, env);
  const proxy = await startInstallProxy(asset.asset, archive);
  const installer = (args, extraEnv) => runProcess(osCommand, [...shellArgs, ...args], {
    cwd: project, env: { ...coldEnv, AITW_PACKAGE_TGZ: tarball, ...extraEnv }, timeoutMs: 600000,
  });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'playwright.config.ts'), 'export default { testDir: "./application-tests" };\n');
  let cold;
  try {
    const version = await checked(installer(['--version'], {
      HTTPS_PROXY: proxy.url, https_proxy: proxy.url, NO_PROXY: '', no_proxy: '',
    }));
    assert.equal(version.trim(), WORKBENCH_VERSION);
    assert.ok(proxy.stats.nodeConnections >= 1, 'Portable Node download did not use the authenticated proxy');
    const mirrorEnv = { http_proxy: proxy.url, HTTP_PROXY: proxy.url, NO_PROXY: '', no_proxy: '' };
    const setup = async () => JSON.parse(await checked(installer(['setup', '--target', project, '--mirror-url', 'http://127.0.0.1:1', '--json'], mirrorEnv)));
    cold = await setup();
    assert.ok(proxy.stats.interrupted && proxy.stats.archiveRequests >= 2, 'Expected a retried graph download');
    assert.equal(cold.ok, true);
    const before = proxy.stats.archiveRequests;
    assert.deepEqual((await setup()).data, cold.data);
    assert.equal(proxy.stats.archiveRequests, before);
    assert.ok(!JSON.stringify(cold).includes(proxy.password));
    console.log('No system Node/npm: authenticated Node download, interrupted graph transfer, retry and cached reinstall passed.');
  } finally {
    await proxy.close();
  }
  assert.equal(cold.data.agents.length, 3);
  assert.equal(cold.data.skill, 'linked');
  assert.equal(cold.data.projectSkill, 'linked');
  const smoke = JSON.parse(await checked(installer(['run', '--target', project, '--suite', 'smoke', '--audit', '--json'], {})));
  assert.equal(smoke.ok, true);
  console.log(smoke.summary);

  const codexDir = path.join(scratch, 'codex-client');
  await checked(runNpm(['install', '--prefix', codexDir, '--no-audit', '--no-fund', '@openai/codex@0.175.0'], { env }));
  const codexHome = path.join(scratch, 'codex-home');
  fs.mkdirSync(codexHome);
  const trusted = fs.realpathSync.native(project);
  fs.writeFileSync(path.join(codexHome, 'config.toml'), '[projects.' + JSON.stringify(trusted) + ']\ntrust_level="trusted"\n');
  const clientEnv = { ...coldEnv, CODEX_HOME: codexHome };
  const servers = await readCodexProject(nativeCodex(codexDir), trusted, clientEnv);
  for (const spec of Object.values(servers)) assert.ok(path.isAbsolute(spec.command), 'Portable Node must work after the installer exits');
  const agentDir = path.join(project, '.codex/agents');
  const agents = fs.readdirSync(agentDir).filter(n => n.endsWith('.toml'));
  assert.equal(agents.length, 3);
  for (const name of agents) assert.match(fs.readFileSync(path.join(agentDir, name), 'utf8'), /relative to that QA workspace/);
  assert.ok(fs.existsSync(path.join(project, '.agents/skills/ai-test-workbench/SKILL.md')));
  // GUI-like launch: no browser-cache override and no Node on PATH.
  const launchEnv = { ...clientEnv };
  delete launchEnv.PLAYWRIGHT_BROWSERS_PATH;
  delete launchEnv.AITEST_DATA_DIR;
  await verifyClients(trusted, servers, launchEnv);
  await verifyClients(qa, JSON.parse(fs.readFileSync(path.join(qa, '.mcp.json'), 'utf8')).mcpServers, launchEnv);
  return cold;
}
