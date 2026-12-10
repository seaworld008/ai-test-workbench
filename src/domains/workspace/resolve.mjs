// @ts-check
import fs from 'node:fs';
import path from 'node:path';

/**
 * Canonicalizes a filesystem path with symlink resolution when the path exists on disk.
 * @param {string} targetPath
 * @returns {string}
 */
export function canonicalizeWorkspacePath(targetPath) {
  const abs = path.resolve(targetPath);
  if (!fs.existsSync(abs)) return abs;
  try {
    return typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(abs) : fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

/**
 * Resolves the active isolated `<qaDir>` given a repository root or QA directory path.
 * @param {string} targetPath
 * @param {string} [explicitQaDir]
 * @returns {string | null}
 */
export function resolveQaDirectory(targetPath, explicitQaDir) {
  const abs = path.resolve(targetPath);
  /** @param {string} dir */
  const hasConfig = dir => ['playwright.config.ts', 'playwright.config.js'].some(file => fs.existsSync(path.join(dir, file)));
  /** @param {string} dir */
  const isQa = dir => hasConfig(dir) || fs.existsSync(path.join(dir, 'package.json'));
  if (explicitQaDir) {
    const selected = path.resolve(abs, explicitQaDir);
    if (isQa(selected)) return selected;
    return path.basename(abs) === explicitQaDir && hasConfig(abs) ? abs : null;
  }
  const sub = path.join(abs, 'qa');
  if (hasConfig(abs) && fs.existsSync(path.join(abs, '.aitest/governance.lock'))) return abs;
  if (hasConfig(sub) && fs.existsSync(path.join(sub, '.aitest/governance.lock'))) return sub;
  if (hasConfig(abs)) return abs;
  return isQa(sub) ? sub : null;
}

/**
 * Resolves both `repoDir` and `qaDir` from a user-supplied CLI/MCP target.
 * @param {string} targetPath
 * @param {string} [explicitQaDir]
 * @returns {{ target: string, repoDir: string, qaDir: string | null }}
 */
export function resolveWorkspace(targetPath, explicitQaDir) {
  const target = path.resolve(targetPath);
  const qaDir = resolveQaDirectory(target, explicitQaDir);
  const repoDir = qaDir && target === qaDir ? path.dirname(qaDir) : target;
  return { target, repoDir, qaDir };
}
