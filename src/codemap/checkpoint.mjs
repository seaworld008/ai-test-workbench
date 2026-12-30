// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { assessMapFreshness, collectRepoRevisions } from './evolution.mjs';
import { isPathWithinRoot } from '../mcp/security.mjs';

/** @param {string} file @param {string} data */
export function replaceFile(file, data) {
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, data, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** @param {string} file */
export function readRecord(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Include QA inputs deliberately excluded from the Git freshness check. @param {string} qa */
export function qaInputs(qa) {
  const hash = crypto.createHash('sha256');
  /** @param {string} name */
  function visit(name) {
    const file = path.join(qa, name);
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!st) return;
    if (st.isDirectory()) {
      for (const child of fs.readdirSync(file).sort()) visit(path.join(name, child));
    } else if (st.isFile()) hash.update(JSON.stringify([name, st.size])).update(fs.readFileSync(file));
  }
  for (const name of ['tests', 'aitest.config.json', 'knowledge/semantic-rules.json']) visit(name);
  // Reconciliation and artifact errors are outputs, written after map sync.
  const topology = readRecord(path.join(qa, 'reports/system-topology.json'));
  if (topology) {
    const { reconciliation, artifactErrors, snapshotId, exploredAt, waitNotes, ...observed } = topology;
    hash.update(JSON.stringify(observed));
  }
  return hash.digest('hex');
}

const legacyArtifacts = [
  'code-map.json',
  'graph-impact-index.json',
  'data-atlas.json',
  'feature-map.json',
  'map-evolution.json',
  'metrics-cookbook.json',
];
const artifacts = [...legacyArtifacts, 'data-flow.json'];
/** @param {string} dir @param {string[]} [names] */
function digest(dir, names = artifacts) {
  const h = crypto.createHash('sha256');
  const block = Buffer.allocUnsafe(256 * 1024);
  for (const name of names) {
    const file = path.join(dir, name);
    if (!fs.lstatSync(file).isFile()) throw new Error('Incomplete map');
    h.update(name);
    const fd = fs.openSync(file, 'r');
    try {
      let size;
      while ((size = fs.readSync(fd, block, 0, block.length, null)) > 0) {
        h.update(block.subarray(0, size));
      }
    } finally { fs.closeSync(fd); }
  }
  return h.digest('hex');
}

/** Check the published generation even for read-only queries without a Git refresh.
 * @param {string} qa */
export function hasCompleteMap(qa) {
  const dir = path.join(qa, 'knowledge');
  const mark = readRecord(path.join(dir, 'sync-state.json'));
  try {
    return mark?.artifactsVersion === 2 && mark.digest === digest(dir);
  } catch {
    return false;
  }
}

/** @param {string} qa @param {string[]} repos @param {string[]} [roots] */
export function mapReadiness(qa, repos, roots) {
  const dir = path.join(qa, 'knowledge');
  const mark = readRecord(path.join(dir, 'sync-state.json'));
  const evolution = readRecord(path.join(dir, 'map-evolution.json'));
  const missing = !fs.existsSync(path.join(dir, 'code-map.json'));
  try {
    if (!mark || !evolution || missing || mark.digest !== digest(dir)) throw new Error('missing-or-incomplete');
    if (mark.truncated) throw new Error('truncated');
    if (mark.qa !== qaInputs(qa)) throw new Error('qa-inputs-changed');
    if (!roots && process.env.AITEST_INTERNAL_ATLAS_ROOTS) roots = JSON.parse(process.env.AITEST_INTERNAL_ATLAS_ROOTS);
    for (const input of mark.inputs) {
      if (roots && !roots.some((root) => isPathWithinRoot(input.path, root))) throw new Error('outside-workspace');
      if (crypto.createHash('sha256').update(fs.readFileSync(input.path)).digest('hex') !== input.digest)
        throw new Error('schema-or-rules-changed');
    }
    const current = collectRepoRevisions(repos, { excludePaths: [qa] });
    if (current.some((r, i) => r.path !== evolution.latestRevisions[i]?.path)) throw new Error('roots-changed');
    const status = assessMapFreshness(evolution.latestRevisions, current);
    return { ...status, revision: mark.revision, missing, reason: status.staleRepos[0]?.reason || status.status };
  } catch (e) {
    return {
      status: 'unknown',
      missing,
      reason: e instanceof Error && !('code' in e) ? e.message : 'missing-or-incomplete',
      advice: 'Refresh via aitest_map_sync before narrowing.',
    };
  }
}

/** @param {string[]} paths */
export function inputDigests(paths) {
  return paths
    .filter(Boolean)
    .map((file) => ({ path: file, digest: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') }));
}

/** Publish checksums last. Readers reject a mixed generation during interrupted updates.
 * @param {string} qa @param {any} cm @param {any[]} inputs @param {string} qaDigest */
export function publishMap(qa, cm, inputs, qaDigest) {
  const dir = path.join(qa, 'knowledge');
  replaceFile(
    path.join(dir, 'sync-state.json'),
    JSON.stringify({
      revision: cm.revision,
      artifactsVersion: 2,
      qa: qaDigest,
      inputs,
      digest: digest(dir),
      truncated: Boolean(cm.meta?.truncated || cm.meta?.chainsTruncated),
    })
  );
}

/** @param {string} dir */
export function preserveMap(dir) {
  const mark = readRecord(path.join(dir, 'sync-state.json'));
  if (!mark) return;
  const previous = mark.artifactsVersion === 2 ? artifacts : legacyArtifacts;
  try {
    if (mark.digest !== digest(dir, previous)) return;
  } catch {
    return;
  }
  const backup = path.join(dir, 'previous');
  if (fs.lstatSync(backup, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Invalid backup path');
  fs.mkdirSync(backup, { recursive: true });
  const extra = mark.artifactsVersion === 2 ? ['DATA_FLOW.md', 'project-viewer.html'] : [];
  for (const name of [...previous, ...extra, 'map-snapshot.json', 'sync-state.json']) {
    if (fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false })?.isFile()) {
      replaceFile(path.join(backup, name), fs.readFileSync(path.join(dir, name), 'utf8'));
    }
  }
}
