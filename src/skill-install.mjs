// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveQaDirectory } from './agents.mjs';
import { buildCommandResult, emitCommandResult } from './core/outcome.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILL_SRC_DIR = path.resolve(__dirname, '..', 'skills', 'ai-test-workbench');

/**
 * Verified project-scoped skill paths per official documentation:
 * - Claude Code: `<repo>/.claude/skills/ai-test-workbench/`
 * - Codex CLI:   `<repo>/.codex/skills/ai-test-workbench/` (or cross-agent `<repo>/.agents/skills/ai-test-workbench/`)
 * - QA-isolated: `<repo>/qa/skills/ai-test-workbench/` (default zero-root-footprint mode)
 * @param {string} targetDir
 * @param {string} [client]
 * @param {string} [qaDirName]
 * @returns {string}
 */
export function resolveSkillDestination(targetDir, client = 'qa', qaDirName = 'qa') {
  const root = path.resolve(targetDir);
  switch (String(client).toLowerCase()) {
    case 'claude':
      return path.join(root, '.claude', 'skills', 'ai-test-workbench');
    case 'codex':
      return path.join(root, '.codex', 'skills', 'ai-test-workbench');
    case 'agents':
      return path.join(root, '.agents', 'skills', 'ai-test-workbench');
    case 'gemini':
      return path.join(root, '.gemini', 'skills', 'ai-test-workbench');
    case 'copilot':
      return path.join(root, '.github', 'skills', 'ai-test-workbench');
    case 'qa': {
      const qaDir = resolveQaDirectory(root, qaDirName) || path.join(root, qaDirName);
      return path.join(qaDir, 'skills', 'ai-test-workbench');
    }
    default:
      throw new Error(`Unsupported --client "${client}". Allowed: qa, codex, claude, agents, gemini, copilot.`);
  }
}

/**
 * @param {{
 *   lang?: 'zh' | 'en' | string,
 *   target?: string,
 *   client?: string,
 *   qaDir?: string,
 *   dryRun?: boolean,
 *   force?: boolean,
 *   json?: boolean,
 * }} [options]
 * @returns {Promise<number>}
 */
export async function runSkillInstallCommand(options = {}) {
  const lang = options.lang === 'zh' ? 'zh' : 'en';
  const asJson = Boolean(options.json);
  /** @param {number} exitCode @param {string} msg @param {'fail' | 'usage'} [outcome] */
  const failSkill = (exitCode, msg, outcome = exitCode === 64 ? 'usage' : 'fail') => {
    if (!asJson) console.error(msg);
    return emitCommandResult(
      buildCommandResult({ tool: 'skill-install', outcome, ok: false, exitCode, summary: msg, data: { error: msg } }),
      { asJson, compatSpreadData: false }
    );
  };
  if (!options.target) {
    return failSkill(1, lang === 'zh' ? '缺少 --target 参数' : 'Missing --target option');
  }
  if (!fs.existsSync(SKILL_SRC_DIR)) {
    return failSkill(1, `Bundled skill source missing: ${SKILL_SRC_DIR}`);
  }

  const client = options.client || 'qa';
  let destDir;
  try {
    destDir = resolveSkillDestination(options.target, client, options.qaDir);
  } catch (err) {
    if (asJson) return failSkill(64, err instanceof Error ? err.message : String(err), 'usage');
    throw err;
  }
  const dryRun = Boolean(options.dryRun);
  const force = Boolean(options.force);

  if (fs.existsSync(destDir) && !force) {
    if (!options.json) {
      console.log(
        lang === 'zh'
          ? `[PRESERVED] 技能目录已存在 (${destDir})。如需覆盖更新请传 --force。`
          : `[PRESERVED] Skill directory already exists (${destDir}). Pass --force to overwrite.`
      );
    }
    return emitCommandResult(
      buildCommandResult({
        tool: 'skill-install',
        outcome: 'pass',
        ok: true,
        exitCode: 0,
        summary: `Skill directory already exists (${client}); preserved.`,
        data: { status: 'preserved', client, destination: destDir },
      }),
      { asJson: Boolean(options.json) }
    );
  }

  if (dryRun) {
    if (!options.json) {
      console.log(`[DRY-RUN] Would copy skill "${SKILL_SRC_DIR}" -> "${destDir}"`);
    }
    return emitCommandResult(
      buildCommandResult({
        tool: 'skill-install',
        outcome: 'pass',
        ok: true,
        exitCode: 0,
        summary: `Dry-run: would install skill to ${destDir}`,
        data: { status: 'dry-run', client, destination: destDir, source: SKILL_SRC_DIR },
      }),
      { asJson: Boolean(options.json) }
    );
  }

  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  // Use the asynchronous copy path for Unicode directories on Windows Node 22.
  await fs.promises.cp(SKILL_SRC_DIR, destDir, { recursive: true, force: true });
  if (!options.json) {
    console.log(
      lang === 'zh'
        ? `[OK] 已安装 ai-test-workbench 技能到: ${destDir}`
        : `[OK] Installed ai-test-workbench skill to: ${destDir}`
    );
  }
  return emitCommandResult(
    buildCommandResult({
      tool: 'skill-install',
      outcome: 'pass',
      ok: true,
      exitCode: 0,
      summary: `Installed ai-test-workbench skill (${client}) -> ${destDir}`,
      data: { status: 'installed', client, destination: destDir },
    }),
    { asJson: Boolean(options.json) }
  );
}
