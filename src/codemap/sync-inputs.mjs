// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { loadAndValidateAitestConfigFile } from '../core/config.mjs';
import { DEFAULT_PER_REPO_SCAN_FILES } from './adapters.mjs';

/** Match the adapter's deterministic labels for sibling repos.
 * @param {string[]} repos */
export function buildLabeledRepoSpecs(repos) {
  const used = new Set();
  return repos.map((r) => {
    const resolved = path.resolve(r);
    const base = path.basename(resolved) || 'repo';
    let label = base;
    for (let idx = 2; used.has(label); idx += 1) label = base+'-'+idx;
    used.add(label);
    return { path: resolved, label };
  });
}

/** @param {string | null | undefined} raw @param {string} defaultRoot @param {string} qaDir @returns {string} */
function resolveOptionalFile(raw, defaultRoot, qaDir) {
  if (!raw || !String(raw).trim()) return '';
  if (path.isAbsolute(raw)) return raw;
  const s = String(raw).trim();
  if (path.isAbsolute(s)) return s;
  const fromCwd = path.resolve(process.cwd(), s);
  if (fs.existsSync(fromCwd)) return fromCwd;
  const fromParent = path.resolve(defaultRoot, s);
  return fs.existsSync(fromParent) ? fromParent : path.resolve(qaDir, s);
}

/** @param {string | string[] | undefined} raw @param {string} baseDir @returns {string[]} */
function parseRepoEntries(raw, baseDir) {
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : [raw];
  /** @type {string[]} */
  const out = [];
  for (const item of items) {
    const s = String(item || '').trim();
    if (!s) continue;
    const direct = path.isAbsolute(s) ? s : path.resolve(baseDir, s);
    if (fs.existsSync(direct)) {
      out.push(direct);
    } else if (s.includes(',')) {
      for (const part of s.split(',').map((p) => p.trim()).filter(Boolean)) {
        out.push(path.isAbsolute(part) ? part : path.resolve(baseDir, part));
      }
    } else {
      out.push(direct);
    }
  }
  return [...new Set(out)];
}

/**
 * Resolves `sourceRepos`, `maxScanFiles`, `apiPrefixes`, and `codeMap` engine config without mutating locked config.
 * @param {string} qaDir
 * @param {any} existingMap
 * @param {{ workspaceRoot?: string, repoDir?: string, repo?: string | string[], repos?: string[], maxScanFiles?: number, apiPrefixes?: string[], engine?: string }} options
 */
export function resolveCodeMapInputs(qaDir, existingMap, options) {
  // Source overrides select what to scan. Only the caller may select the signed workspace.
  const target = path.resolve(options.workspaceRoot || qaDir);
  const defaultRoot = target === path.resolve(qaDir) ? path.dirname(qaDir) : target;
  const cfgRes = loadAndValidateAitestConfigFile(qaDir);
  const cfg = cfgRes.config;

  const explicitRepos = [
    ...parseRepoEntries(options.repos, process.cwd()),
    ...parseRepoEntries(options.repo, process.cwd()),
    ...parseRepoEntries(options.repoDir, process.cwd()),
  ];
  const cfgRepos = (cfg.sourceRepos || []).map((/** @type {string} */ entry) => {
    if (path.isAbsolute(entry)) return entry;
    const fromParent = path.resolve(defaultRoot, entry);
    return fs.existsSync(fromParent) ? fromParent : path.resolve(qaDir, entry);
  });
  const metaRepos = Array.isArray(existingMap?.meta?.sourceRepos)
    ? existingMap.meta.sourceRepos.filter((/** @type {string} */ p) => typeof p === 'string' && fs.existsSync(p))
    : [];

  const sourceRepos = explicitRepos.length > 0
    ? [...new Set(explicitRepos)]
    : cfgRepos.length > 0
      ? [...new Set(cfgRepos)]
      : metaRepos.length > 0
        ? [...new Set(metaRepos)]
        : [fs.realpathSync(defaultRoot) === fs.realpathSync(os.tmpdir()) ? qaDir : defaultRoot];

  const maxScanFiles = options.maxScanFiles || cfg.maxScanFiles || existingMap?.meta?.maxScanFiles || DEFAULT_PER_REPO_SCAN_FILES;
  const apiPrefixes = [...new Set([...(options.apiPrefixes || []), ...(cfg.apiPrefixes || [])])];
  const codeMapConfig = cfg.codeMap || {};
  const engine = String(options.engine || codeMapConfig.engine || 'auto').trim() || 'auto';
  const schemaPath = resolveOptionalFile(/** @type {any} */ (options).schemaPath || codeMapConfig.schemaPath, defaultRoot, qaDir);
  const semanticRulesPath = resolveOptionalFile(/** @type {any} */ (options).semanticRulesPath || codeMapConfig.semanticRulesPath, defaultRoot, qaDir);
  return { workspaceRoot: defaultRoot, sourceRepos, maxScanFiles, apiPrefixes, engine, codeMapConfig, schemaPath, semanticRulesPath };
}
