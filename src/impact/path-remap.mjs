// @ts-check
import path from 'node:path';
import { canonicalFsPath, resolveGitRoot } from '../kernel/gate-kernel.mjs';

/** @param {string[]} repos */
export function assignRepoLabels(repos) {
  const multi = repos.length > 1;
  const used = new Set();
  return repos.map((root) => {
    const resolved = path.resolve(root);
    if (!multi) return { root: resolved, realRoot: canonicalFsPath(resolved), label: '' };
    const base = path.basename(resolved) || 'repo';
    let label = base;
    for (let n = 2; used.has(label); n += 1) label = `${base}-${n}`;
    used.add(label);
    return { root: resolved, realRoot: canonicalFsPath(resolved), label };
  });
}

/**
 * Remaps explicit `--files` / `options.files` paths for multi-repo / shared-`.git` monorepo workspaces
 * into `<repoLabel>/<innerPath>` (matching `collectMultiRepoGitChangedFiles` / `buildReverseImportGraph`).
 * @param {string[] | undefined | null} rawFiles
 * @param {string[] | undefined | null} repos
 * @param {string} [effectiveRepoDir]
 * @returns {string[]}
 */
export function remapMultiRepoFilePaths(rawFiles, repos, effectiveRepoDir = '') {
  const input = Array.isArray(rawFiles) ? rawFiles : [];
  if (!Array.isArray(repos) || repos.length <= 1) return [...input];
  const uniqueRepos = [...new Set(repos.filter(Boolean).map((r) => path.resolve(r)))];
  if (uniqueRepos.length <= 1) return [...input];

  const realEffective = effectiveRepoDir ? canonicalFsPath(effectiveRepoDir) : '';
  const baseDirsSet = new Set(realEffective ? [realEffective] : []);
  const entries = assignRepoLabels(uniqueRepos).map(({ root, realRoot, label }) => {
    const gitRoot = resolveGitRoot(root);
    const realGitRoot = gitRoot ? canonicalFsPath(gitRoot) : '';
    if (realGitRoot) baseDirsSet.add(realGitRoot);
    /** @type {string[]} */
    const relPrefixes = [];
    for (const baseDir of [realEffective, realGitRoot]) {
      if (!baseDir) continue;
      const rel = path.relative(baseDir, realRoot).replace(/\\/g, '/').replace(/\/+$/, '');
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !relPrefixes.includes(rel)) relPrefixes.push(rel);
    }
    return { realRoot: realRoot.replace(/\\/g, '/').replace(/\/+$/, ''), label, relPrefixes };
  });

  const knownLabels = new Set(entries.map((e) => e.label));
  const entriesByRealRoot = [...entries].sort((a, b) => b.realRoot.length - a.realRoot.length);
  const prefixRules = entries
    .flatMap((e) => e.relPrefixes.map((prefix) => ({ prefix, label: e.label })))
    .sort((a, b) => b.prefix.length - a.prefix.length);
  const baseDirs = [...baseDirsSet];
  const isWin = process.platform === 'win32';
  const eqOrStarts = (/** @type {string} */ a, /** @type {string} */ b) =>
    isWin ? a.toLowerCase() === b.toLowerCase() || a.toLowerCase().startsWith(`${b.toLowerCase()}/`) : a === b || a.startsWith(`${b}/`);
  const remapRel = (/** @type {string} */ relNorm) => {
    const hit = prefixRules.find((r) => eqOrStarts(relNorm, r.prefix));
    if (!hit) return relNorm;
    const inner = relNorm.length === hit.prefix.length ? '' : relNorm.slice(hit.prefix.length + 1);
    return inner ? `${hit.label}/${inner}` : hit.label;
  };

  /** @type {string[]} */
  const out = [];
  for (const raw of input) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    const norm = trimmed.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!norm) continue;
    const slashIdx = norm.indexOf('/');
    if (slashIdx > 0 && knownLabels.has(norm.slice(0, slashIdx))) { out.push(norm); continue; }
    if (path.isAbsolute(trimmed)) {
      const realRaw = canonicalFsPath(trimmed).replace(/\\/g, '/');
      const rootHit = entriesByRealRoot.find((e) => eqOrStarts(realRaw, e.realRoot));
      if (rootHit) {
        const inner = realRaw.length === rootHit.realRoot.length ? '' : realRaw.slice(rootHit.realRoot.length + 1);
        out.push(inner ? `${rootHit.label}/${inner}` : rootHit.label);
        continue;
      }
      const baseHit = baseDirs
        .map((b) => path.relative(b, realRaw).replace(/\\/g, '/').replace(/^\.\//, ''))
        .find((rel) => rel && !rel.startsWith('..') && !path.isAbsolute(rel));
      out.push(baseHit ? remapRel(baseHit) : norm);
      continue;
    }
    out.push(remapRel(norm));
  }
  return out;
}
