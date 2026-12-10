// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { syncOfficialAgents } from './agents.mjs';
import { resolvePlatformAsset } from './codemap/providers/engine-manifest.mjs';
import { probeToolVersion, runProcess } from './core/proc.mjs';
import { buildCommandResult, emitCommandResult } from './core/outcome.mjs';
import { redactSecrets } from './core/redact.mjs';
import { REPO_ROOT } from './core/version.mjs';
import { withWorkspaceWriteLock } from './jobs/workspace-lock.mjs';
import { configureLocalClients, LOCAL_SERVERS, writeChanged } from './setup/client-config.mjs';
import { prepareBrowser, prepareDependencies, prepareGraphEngine } from './setup/runtime.mjs';

/** @param {string} qaDir @param {string} toolDir */
function linkSkill(qaDir, toolDir) {
  const dest = path.join(qaDir, '.agents/skills/ai-test-workbench');
  const source = path.join(toolDir, 'node_modules/ai-test-workbench/skills/ai-test-workbench');
  const existing = fs.lstatSync(dest, { throwIfNoEntry: false });
  if (existing) {
    if (!fs.existsSync(path.join(dest, 'SKILL.md'))) throw new Error('Incomplete skill at ' + dest);
    return fs.realpathSync(dest) === fs.realpathSync(source) ? 'linked' : 'preserved';
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.symlinkSync(process.platform === 'win32' ? source : path.relative(path.dirname(dest), source), dest,
    process.platform === 'win32' ? 'junction' : 'dir');
  return 'linked';
}

/** @param {{ target?: string, qaDir?: string, lang?: string, json?: boolean, dryRun?: boolean, withDeps?: boolean, fromFile?: string }} options */
export async function runSetup(options) {
  const target = path.resolve(options.target || '.');
  const folder = options.qaDir || 'qa';
  const qaDir = path.resolve(target, folder);
  const lang = options.lang === 'zh' ? 'zh' : 'en';
  const components = Object.keys(LOCAL_SERVERS);
  /** @type {Record<string,string>} */
  const labels = { workspace: '初始化 QA 工作区', dependencies: '安装锁定版本的工具', chromium: '安装并启动 Chromium',
    'playwright-agents': '生成 Playwright Agents', 'graph-engine': '安装并检查图谱引擎', clients: '写入项目客户端配置' };
  let step = 'workspace';
  /** @type {Record<string, any>} */
  const data = { target, qaDir, components, dryRun: Boolean(options.dryRun) };
  /** @param {string} name */
  const start = name => {
    step = name;
    if (!options.json) console.log('[setup] ' + (lang === 'zh' ? labels[name] : name));
  };
  try {
    if (path.isAbsolute(folder) || path.dirname(qaDir) !== target || qaDir === target ||
        folder.startsWith('.') || fs.lstatSync(qaDir, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('Choose a direct QA subdirectory of the target repository.');
    }
    if (!resolvePlatformAsset()) throw new Error('Unsupported graph engine platform: ' + process.platform + '-' + process.arch);
    if (!options.dryRun) {
      if (process.env.AITEST_MCP_CHILD === '1') throw new Error('Run setup from the local terminal.');
      if (fs.existsSync(qaDir) && fs.readdirSync(qaDir).some(name => name !== '.aitest') &&
          !fs.existsSync(path.join(qaDir, '.aitest/governance.lock'))) {
        throw new Error('Existing QA directory is not a managed workspace. Choose another --qa-dir.');
      }
      fs.mkdirSync(qaDir, { recursive: true });
      await withWorkspaceWriteLock(qaDir, async () => {
        start('workspace');
        const git = await probeToolVersion('git');
        data.prerequisites = { node: process.version, git: git.installed ? git.version : null };
        if (!git.installed && !options.json) console.log(lang === 'zh' ? '安装 Git 后可使用差异分析与提交基线。' : 'Install Git to use diff impact and commit baselines.');
        const existing = fs.existsSync(path.join(qaDir, '.aitest/governance.lock'));
        const command = existing ? ['governance', 'verify'] : ['init', '--loop', 'none', '--skip-install'];
        const init = await runProcess(process.execPath, [path.join(REPO_ROOT, 'tools/aitest.mjs'), ...command,
          '--target', target, '--qa-dir', folder, '--json']);
        if (init.code !== 0) throw new Error(JSON.parse(init.stdout).summary);
        start('dependencies');
        const tools = await prepareDependencies(qaDir);
        writeChanged(path.join(tools.dir, '.gitignore'), '*\n');
        data.packages = { workbench: tools.version, playwright: tools.playwright, devtools: tools.devtools };
        start('chromium');
        data.browser = await prepareBrowser(qaDir, Boolean(options.withDeps));
        start('playwright-agents');
        const agents = await syncOfficialAgents(qaDir, { loops: ['codex'], lang });
        if (agents.conflictCount) throw new Error('Review generated Playwright Agent .aitest-new files before retrying setup.');
        data.agents = agents.results.flatMap(result => result.actions.filter(action => action.file.startsWith('.codex/agents/')).map(action => action.file));
        start('graph-engine');
        data.engine = await prepareGraphEngine(options.fromFile);
        writeChanged(path.join(tools.dir, 'runtime.json'), JSON.stringify({ chromium: data.browser.devtoolsExecutable, engine: data.engine }, null, 2) + '\n');
        start('clients');
        data.skill = linkSkill(qaDir, tools.dir);
        data.clients = configureLocalClients(qaDir);
      });
    }
    const summary = options.dryRun ? 'Setup preview: ' + components.join(', ') :
      (lang === 'zh' ? '工具已就绪。在此目录启动 Codex' : 'Tools ready. Start Codex in') + ' ' + qaDir;
    if (!options.json) console.log(summary);
    return emitCommandResult(buildCommandResult({ tool: 'setup', outcome: 'pass', ok: true, exitCode: 0, summary, data }), { asJson: options.json });
  } catch (error) {
    const summary = redactSecrets(error instanceof Error ? error.message : String(error));
    const recoverySteps = step === 'chromium' && process.platform === 'linux'
      ? ['Rerun setup with --with-deps to install the system libraries required by Chromium.']
      : step === 'graph-engine' ? ['Retry setup or pass --from-file <official release archive> for an offline graph engine installation.']
      : ['Resolve the reported issue and rerun setup with the same target.'];
    if (!options.json) console.error('[setup] ' + summary + '\n' + recoverySteps.join('\n'));
    return emitCommandResult(buildCommandResult({ tool: 'setup', outcome: 'blocked', ok: false, exitCode: 2, summary,
      blockerKind: 'setup-' + step, recoverySteps, data: { ...data, step } }), { asJson: options.json });
  }
}
