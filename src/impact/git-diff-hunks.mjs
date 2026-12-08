// @ts-check
import path from 'node:path';
import { runProcess } from '../core/proc.mjs';
import { canonicalFsPath, resolveGitRoot } from '../kernel/gate-kernel.mjs';
import { buildLabeledRepoRoots } from './global-infra-guard.mjs';

/** @param {string} p @returns {string} */
const normPath = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '');

/**
 * Parses `git diff -U0` unified output into per-file changed line ranges (UTF-8/Chinese path safe).
 * @param {string} diffText @param {string} [repoPrefix]
 * @returns {Record<string, Array<{ startLine: number, endLine: number }>>}
 */
export function parseUnifiedDiffHunks(diffText, repoPrefix = '') {
  /** @type {Record<string, Array<{ startLine: number, endLine: number }>>} */ const out = {};
  let cur = '';
  for (const line of String(diffText || '').split(/\r?\n/)) {
    if (line.startsWith('+++ ')) {
      const raw = line.slice(4).trim().replace(/^"(.*)"$/, '$1');
      cur = raw === '/dev/null' ? '' : (repoPrefix ? `${repoPrefix}/${normPath(raw.replace(/^b\//, ''))}` : normPath(raw.replace(/^b\//, '')));
    } else if (cur && line.startsWith('@@ ')) {
      const m = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
      if (m) { const s = Math.max(1, Number(m[1])); const c = m[2] === undefined ? 1 : Number(m[2]); (out[cur] || (out[cur] = [])).push({ startLine: s, endLine: c === 0 ? s : s + c - 1 }); }
    }
  }
  return out;
}

/**
 * Collects changed line hunks across one or more Git repos using `-c core.quotepath=false diff -U0`.
 * @param {string[]} repoRoots @param {string} [baseRef]
 */
export async function collectGitDiffHunks(repoRoots, baseRef = 'HEAD~1') {
  /** @type {Record<string, Array<{ startLine: number, endLine: number }>>} */ const hunksByFile = {};
  const merge = (/** @type {Record<string, Array<{ startLine: number, endLine: number }>>} */ part, /** @type {string} */ relSub, /** @type {string} */ label) => {
    for (const [k, v] of Object.entries(part)) {
      const s = relSub && k.startsWith(`${relSub}/`) ? k.slice(relSub.length + 1) : k;
      if (s && !s.startsWith('..')) (hunksByFile[label ? `${label}/${s}` : s] || (hunksByFile[label ? `${label}/${s}` : s] = [])).push(...v);
    }
  };
  try {
    await Promise.all(buildLabeledRepoRoots(repoRoots || []).map(async ({ root, label }) => {
      const gitRoot = resolveGitRoot(root);
      if (!gitRoot) return;
      const relSub = normPath(path.relative(gitRoot, canonicalFsPath(root)));
      if (baseRef?.startsWith('-')) throw new Error('Base ref must be a Git revision.');
      const [vRes, wtDiff] = await Promise.all([
        baseRef ? runProcess('git', ['rev-parse', '--verify', '--end-of-options', `${baseRef}^{commit}`], { cwd: gitRoot, timeoutMs: 4000 }) : Promise.resolve(null),
        runProcess('git', ['-c', 'core.quotepath=false', 'diff', '-U0', 'HEAD', '--'], { cwd: gitRoot, timeoutMs: 6000 }),
      ]);
      const sha = vRes?.code === 0 ? vRes.stdout.trim() : '';
      if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) {
        const branchDiff = await runProcess('git', ['-c', 'core.quotepath=false', 'diff', '-U0', `${sha}...HEAD`, '--'], { cwd: gitRoot, timeoutMs: 6000 });
        if (branchDiff.code !== 0) throw new Error('Cannot compute diff hunks against base ref.');
        if (branchDiff.stdout) merge(parseUnifiedDiffHunks(branchDiff.stdout), relSub, label);
      }
      if (wtDiff?.code === 0 && wtDiff.stdout) merge(parseUnifiedDiffHunks(wtDiff.stdout), relSub, label);
    }));
    return { ok: true, hunksByFile };
  } catch (err) { return { ok: false, hunksByFile: {}, reason: err instanceof Error ? err.message : String(err) }; }
}
