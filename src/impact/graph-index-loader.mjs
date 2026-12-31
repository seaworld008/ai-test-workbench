// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { PIPE_SHARDED_FORMAT, hydrateGraphImpactIndex } from './graph-index-codec.mjs';

export const GRAPH_IMPACT_INDEX_SCHEMA_VERSION = 1;

/** @param {any} parsed */
export function decodeGraphImpactIndex(parsed) {
  if (!parsed || parsed.schemaVersion !== GRAPH_IMPACT_INDEX_SCHEMA_VERSION ||
    (typeof parsed.fileSymbols !== 'object' && !Array.isArray(parsed._ft) && parsed._fmt !== PIPE_SHARDED_FORMAT)) return null;
  return hydrateGraphImpactIndex(parsed);
}

/**
 * Loads the precomputed graph impact index without spawning a graph engine.
 * @param {string} qaDir
 */
export function loadGraphImpactIndex(qaDir) {
  const t0 = performance.now();
  const indexPath = path.join(qaDir, 'knowledge', 'graph-impact-index.json');
  const res = (/** @type {boolean} */ ok, /** @type {any} */ index, /** @type {string | null} */ reason) =>
    ({ ok, index, reason, path: indexPath, readMs: Number((performance.now() - t0).toFixed(2)) });
  if (!fs.existsSync(indexPath)) return res(false, null, 'missing-graph-index');
  try {
    const index = decodeGraphImpactIndex(JSON.parse(fs.readFileSync(indexPath, 'utf8')));
    return index ? res(true, index, null) : res(false, null, 'incompatible-graph-index-schema');
  } catch { return res(false, null, 'corrupt-graph-index-json'); }
}
