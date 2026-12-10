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
import { configureLocalClients, LOCAL_SERVERS, projectServers, writeChanged } from './setup/client-config.mjs';
import { bindAgent, configureProjectAgents, linkSkill } from './setup/project-agents.mjs';
import { checkDestination } from './setup/paths.mjs';
import { prepareBrowser, prepareDependencies, prepareGraphEngine } from './setup/runtime.mjs';

/** @param {{ target?: string, qaDir?: string, lang?: string, json?: boolean, dryRun?: boolean, withDeps?: boolean, fromFile?: string, mirrorUrl?: string }} options */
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
        path.basename(qaDir).startsWith('.') || fs.lstatSync(qaDir, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('Choose a direct QA subdirectory of the target repository.');
    }
    if (!resolvePlatformAsset()) throw new Error('Unsupported graph engine platform: ' + process.platform + '-' + process.arch);
    if (!options.dryRun) {
      if (process.env.AITEST_MCP_CHILD === '1') throw new Error('Run setup from the local terminal.');
      if (fs.existsSync(qaDir) && fs.readdirSync(qaDir).some(name => name !== '.aitest') &&
          !fs.existsSync(path.join(qaDir, '.aitest/governance.lock'))) {
        throw new Error('Existing QA directory is not a managed workspace. Choose another --qa-dir.');
      }
      for (const dir of [qaDir, target]) {
        for (const rel of ['.codex/config.toml', '.codex/agents', '.agents/skills']) checkDestination(dir, path.join(dir, rel));
      }
      checkDestination(qaDir, path.join(qaDir, '.mcp.json'));
      checkDestination(qaDir, path.join(qaDir, '.aitest/toolchain'));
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
        const agents = await syncOfficialAgents(qaDir, { loops: ['codex'], lang,
          renderCodexAgent: source => bindAgent(source, projectServers('.', process.env.AITW_PORTABLE_NODE === '1' ? process.execPath : 'node')['playwright-test'], qaDir) });
        const actions = agents.results.flatMap(result => result.actions);
        data.preservedAgents = actions.filter(action => action.status === 'CONFLICT').map(action => path.join(qaDir, action.file));
        data.agents = agents.results.flatMap(result => result.actions.filter(action => action.file.startsWith('.codex/agents/')).map(action => action.file));
        start('graph-engine');
        data.engine = await prepareGraphEngine(options.fromFile, options.mirrorUrl);
        writeChanged(path.join(tools.dir, 'runtime.json'), JSON.stringify({ chromium: data.browser.devtoolsExecutable, engine: data.engine,
          browserCache: process.env.PLAYWRIGHT_BROWSERS_PATH === '0' ? '0' : process.env.PLAYWRIGHT_BROWSERS_PATH ? path.resolve(process.env.INIT_CWD || qaDir, process.env.PLAYWRIGHT_BROWSERS_PATH) : undefined,
          dataDir: process.env.AITEST_DATA_DIR ? path.resolve(process.env.AITEST_DATA_DIR) : undefined }, null, 2) + '\n');
        start('clients');
        data.skill = linkSkill(qaDir, tools.dir);
        data.clients = configureLocalClients(qaDir, target);
        data.projectSkill = linkSkill(target, tools.dir);
        data.preservedAgents.push(...configureProjectAgents(qaDir, actions));
        if (!options.json) {
          for (const entry of [...data.clients.preserved, ...data.preservedAgents]) console.log('[setup] Preserved: ' + entry);
        }
      });
    }
    const summary = options.dryRun ? 'Setup preview: ' + components.join(', ') :
      (lang === 'zh' ? '工具已就绪。在此目录启动 Codex' : 'Tools ready. Start Codex in') + ' ' + target;
    if (!options.json) console.log(summary);
    return emitCommandResult(buildCommandResult({ tool: 'setup', outcome: 'pass', ok: true, exitCode: 0, summary, data }), { asJson: options.json });
  } catch (error) {
    const summary = redactSecrets(error instanceof Error ? error.message : String(error));
    const recoverySteps = step === 'chromium' && process.platform === 'linux'
      ? ['Rerun setup with --with-deps to install the system libraries required by Chromium.']
      : step === 'graph-engine' ? ['Check HTTPS_PROXY / NO_PROXY, use --mirror-url <HTTPS directory>, or pass --from-file <official release archive> for an offline graph engine installation.']
      : ['Resolve the reported issue and rerun setup with the same target.'];
    if (!options.json) console.error('[setup] ' + summary + '\n' + recoverySteps.join('\n'));
    return emitCommandResult(buildCommandResult({ tool: 'setup', outcome: 'blocked', ok: false, exitCode: 2, summary,
      blockerKind: 'setup-' + step, recoverySteps, data: { ...data, step } }), { asJson: options.json });
  }
}
