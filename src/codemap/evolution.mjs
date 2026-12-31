// @ts-check
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SCHEMA_VERSIONS } from '../core/version.mjs';
import { isIgnoredWorkbenchArtifactPath } from '../core/workbench-paths.mjs';
import { canonicalFsPath, execGitSync } from '../kernel/gate/git-exec.mjs';

/**
 * Map Evolution & Freshness: records which source revisions each map was built from, diffs the new
 * map against the previous compact snapshot (APIs, tables, features, criticality tiers, coverage),
 * keeps a bounded changelog, and tells agents when the map is stale relative to the repos' HEADs.
 */

const MAX_HISTORY = 30;
const MAX_LIST = 60;
const MAX_HASHED_UNTRACKED_FILES = 100;
const MAX_HASHED_UNTRACKED_BYTES = 262_144;

/** @param {string | Buffer} value */
function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * Parses `git status --porcelain=v1 -z` into normalized `{ xy, filePath, origPath }` entries.
 * @param {string} stdout
 */
function parsePorcelainZ(stdout) {
  const tokens = String(stdout || '').split('\0');
  /** @type {Array<{ xy: string, filePath: string, origPath: string | null }>} */
  const entries = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!tok) continue;
    const xy = tok.slice(0, 2);
    const filePath = tok.slice(3).replace(/\\/g, '/');
    let origPath = null;
    if (xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') {
      origPath = typeof tokens[i + 1] === 'string' ? tokens[i + 1].replace(/\\/g, '/') : null;
      i += 1;
    }
    entries.push({ xy, filePath, origPath });
  }
  return entries;
}

/**
 * Computes fail-closed working-tree dirtiness count and sha256 fingerprint excluding QA/workbench outputs.
 * @param {string} repoAbs
 * @param {string} gitToplevel
 * @param {string} repoSubdirPrefix
 * @param {string[]} excludePaths
 * @param {number | undefined} timeoutMs
 * @returns {{ dirtyFiles: number | null, dirtyFingerprint: string | null }}
 */
function collectDirtyState(repoAbs, gitToplevel, repoSubdirPrefix, excludePaths, timeoutMs) {
  const repoReal = canonicalFsPath(repoAbs);
  /** @type {string[]} */
  const qaRelPrefixes = [];
  /** @type {string[]} */
  const excludePathspecs = [];
  for (const ex of excludePaths || []) {
    if (typeof ex !== 'string' || !ex) continue;
    const rel = path.relative(repoReal, canonicalFsPath(ex)).replace(/\\/g, '/').replace(/\/+$/, '');
    if (rel && rel !== '.' && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      if (!qaRelPrefixes.includes(rel)) qaRelPrefixes.push(rel);
      const spec = `:(exclude,literal)${rel}`;
      if (!excludePathspecs.includes(spec)) excludePathspecs.push(spec);
    }
  }

  const st = execGitSync(
    repoAbs,
    ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.', ...excludePathspecs],
    { timeoutMs: timeoutMs ?? 15_000 }
  );
  if (st.error || st.status !== 0) return { dirtyFiles: null, dirtyFingerprint: null };

  /** @type {Array<{ xy: string, filePath: string, origPath: string | null }>} */
  const filteredEntries = [];
  /** @type {Set<string>} */
  const diffExcludeSet = new Set();

  for (const entry of parsePorcelainZ(st.stdout)) {
    const relInRepo = repoSubdirPrefix && entry.filePath.startsWith(`${repoSubdirPrefix}/`)
      ? entry.filePath.slice(repoSubdirPrefix.length + 1)
      : entry.filePath;
    const inExcludedQa = qaRelPrefixes.some((p) => relInRepo === p || relInRepo.startsWith(`${p}/`));
    const isWbArtifact =
      isIgnoredWorkbenchArtifactPath(relInRepo, '') ||
      qaRelPrefixes.some((p) => isIgnoredWorkbenchArtifactPath(relInRepo, p));
    if (inExcludedQa || isWbArtifact) {
      if (entry.xy !== '??' && relInRepo && !relInRepo.startsWith('..')) {
        diffExcludeSet.add(`:(exclude,literal)${relInRepo}`);
      }
      continue;
    }
    filteredEntries.push(entry);
  }

  filteredEntries.sort((a, b) =>
    a.filePath.localeCompare(b.filePath) || a.xy.localeCompare(b.xy) || (a.origPath || '').localeCompare(b.origPath || '')
  );
  const dirtyFiles = filteredEntries.length;

  let diffHash = sha256Hex('');
  const hasTrackedDirty = filteredEntries.some((e) => e.xy !== '??');
  if (hasTrackedDirty) {
    const diffRes = execGitSync(
      repoAbs,
      ['diff', 'HEAD', '--binary', '--', '.', ...excludePathspecs, ...diffExcludeSet],
      { timeoutMs: timeoutMs ?? 10_000 }
    );
    if (diffRes.error || diffRes.status !== 0) return { dirtyFiles, dirtyFingerprint: null };
    diffHash = sha256Hex(diffRes.stdout);
  }

  const untracked = filteredEntries.filter((e) => e.xy === '??');
  const hashSmallUntracked = untracked.length <= MAX_HASHED_UNTRACKED_FILES;
  /** @type {Array<[string, string, number, number, string]>} */
  const untrackedMeta = [];
  for (const u of untracked) {
    const fullPath = path.join(gitToplevel, u.filePath);
    let stat;
    try {
      stat = fs.lstatSync(fullPath);
    } catch {
      return { dirtyFiles, dirtyFingerprint: null };
    }
    const kind = stat.isSymbolicLink() ? 'symlink' : stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : 'other';
    let contentHash = '';
    if (hashSmallUntracked && kind === 'file' && stat.size <= MAX_HASHED_UNTRACKED_BYTES) {
      try {
        contentHash = sha256Hex(fs.readFileSync(fullPath));
      } catch {
        return { dirtyFiles, dirtyFingerprint: null };
      }
    }
    untrackedMeta.push([u.filePath, kind, stat.size, stat.mtimeMs, contentHash]);
  }

  const dirtyFingerprint = sha256Hex(
    JSON.stringify({
      status: filteredEntries.map((e) => [e.xy, e.filePath, e.origPath]),
      diffHash,
      untrackedMeta,
    })
  );
  return { dirtyFiles, dirtyFingerprint };
}

/**
 * Reads HEAD, branch, last commit time and worktree dirtiness for each source repo (never throws).
 * @param {string[]} repos
 * @param {{ checkDirty?: boolean, excludePaths?: string[], timeoutMs?: number }} [options]
 */
export function collectRepoRevisions(repos, options = {}) {
  const used = new Set();
  return (repos || []).map((repo) => {
    const abs = path.resolve(repo);
    let label = path.basename(abs) || 'repo';
    for (let i = 2; used.has(label); i += 1) label = `${path.basename(abs)}-${i}`;
    used.add(label);
    if (!fs.existsSync(abs)) {
      return { label, path: abs, head: null, branch: null, committedAt: null, dirtyFiles: null, dirtyFingerprint: null };
    }
    const head = execGitSync(abs, ['log', '-1', '--format=%H%n%cI'], { timeoutMs: options.timeoutMs ?? 8000 });
    if (head.error || head.status !== 0 || !head.stdout.trim()) {
      return { label, path: abs, head: null, branch: null, committedAt: null, dirtyFiles: null, dirtyFingerprint: null };
    }
    const [sha, committedAt] = head.stdout.trim().split(/\r?\n/);
    const br = execGitSync(abs, ['rev-parse', '--abbrev-ref', 'HEAD', '--show-toplevel'], {
      timeoutMs: options.timeoutMs ?? 5000,
    });
    const brLines = !br.error && br.status === 0 ? br.stdout.trim().split(/\r?\n/) : [];
    const branch = brLines[0] || null;
    const gitToplevel = brLines[1] ? path.resolve(brLines[1]) : abs;
    const topReal = canonicalFsPath(gitToplevel);
    const repoReal = canonicalFsPath(abs);
    const repoSubdirPrefix = topReal === repoReal ? '' : path.relative(topReal, repoReal).replace(/\\/g, '/').replace(/\/+$/, '');
    let dirtyFiles = null;
    let dirtyFingerprint = null;
    if (options.checkDirty !== false) {
      ({ dirtyFiles, dirtyFingerprint } = collectDirtyState(
        abs,
        gitToplevel,
        repoSubdirPrefix,
        options.excludePaths || [],
        options.timeoutMs
      ));
    }
    return { label, path: abs, head: sha || null, branch, committedAt: committedAt || null, dirtyFiles, dirtyFingerprint };
  });
}

/**
 * Compact snapshot used for revision-to-revision diffs.
 * @param {{ codeMap: any, dataAtlas?: any, featureMap?: any, revisions?: any[], nowIso?: string, flow?:any }} input
 */
export function buildMapSnapshot(input) {
  const cm = input.codeMap || {};
  return {
    schemaVersion: SCHEMA_VERSIONS.mapEvolution,
    takenAt: input.nowIso || new Date().toISOString(),
    codeMapRevision: cm.revision ?? null,
    revisions: (input.revisions || []).map((r) => ({
      label: r.label,
      path: r.path,
      head: r.head,
      branch: r.branch,
      committedAt: r.committedAt,
      dirtyFiles: r.dirtyFiles,
      ...(r.dirtyFingerprint !== undefined ? { dirtyFingerprint: r.dirtyFingerprint } : {}),
    })),
    apis: Object.keys(cm.apis || {}).sort(),
    ...(input.flow ? {calls:input.flow.edges.map((/** @type {any} */ e)=>
      [e.fromId,e.toId,e.kind,e.line,e.evidence]), scanComplete:cm.meta?.scanCoverage?.complete===true} : {}),
    routes: Object.keys(cm.routes || {}).sort(),
    tables: [...new Set((input.dataAtlas?.entities || []).map((/** @type {any} */ e) => String(e.id || e.table)))].sort(),
    features: Object.fromEntries((input.featureMap?.features || []).map((/** @type {any} */ f) => [f.id, { name: f.name, tier: f.criticality?.tier || null, tested: Boolean(f.tested), apis: f.apiCount }])),
    coverage: { totalRoutes: cm.coverage?.totalRoutes ?? 0, coveredRoutes: cm.coverage?.coveredRoutes ?? 0, coveragePct: cm.coverage?.coveragePct ?? 0, featureCoveragePct: input.featureMap?.summary?.featureCoveragePct ?? 0 },
  };
}

/** @param {string[]} prev @param {string[]} next */
function setDiff(prev, next) {
  const p = new Set(prev || []);
  const n = new Set(next || []);
  return { added: [...n].filter((x) => !p.has(x)), removed: [...p].filter((x) => !n.has(x)) };
}

/**
 * Diffs two compact map snapshots.
 * @param {any} prev @param {any} next
 */
export function diffMapSnapshots(prev, next) {
  const calls=diffCalls(prev,next);
  if (!prev) return { calls,baseline: true, changed: true, apis: { added: [], removed: [] }, routes: { added: [], removed: [] }, tables: { added: [], removed: [] }, features: { added: [], removed: [], tierChanged: [], coverageChanged: [] }, repoChanges: [], coverageDelta: null };
  const apis = setDiff(prev.apis, next.apis);
  const routes = setDiff(prev.routes, next.routes);
  const tables = setDiff(prev.tables, next.tables);
  const fp = prev.features || {};
  const fn = next.features || {};
  const fAdded = Object.keys(fn).filter((k) => !fp[k]);
  const fRemoved = Object.keys(fp).filter((k) => !fn[k]);
  const tierChanged = Object.keys(fn).filter((k) => fp[k] && fp[k].tier !== fn[k].tier).map((k) => ({ id: k, name: fn[k].name, from: fp[k].tier, to: fn[k].tier }));
  const coverageChanged = Object.keys(fn).filter((k) => fp[k] && fp[k].tested !== fn[k].tested).map((k) => ({ id: k, name: fn[k].name, tested: fn[k].tested }));
  const prevRev = new Map((prev.revisions || []).map((/** @type {any} */ r) => [r.label, r]));
  const repoChanges = (next.revisions || [])
    .filter((/** @type {any} */ r) => prevRev.get(r.label)?.head !== r.head)
    .map((/** @type {any} */ r) => ({ label: r.label, from: prevRev.get(r.label)?.head || null, to: r.head }));
  const coverageDelta = {
    routeCoveragePct: Math.round(((next.coverage?.coveragePct ?? 0) - (prev.coverage?.coveragePct ?? 0)) * 10) / 10,
    featureCoveragePct: Math.round(((next.coverage?.featureCoveragePct ?? 0) - (prev.coverage?.featureCoveragePct ?? 0)) * 10) / 10,
  };
  const changed = Boolean(apis.added.length || apis.removed.length || routes.added.length || routes.removed.length || tables.added.length || tables.removed.length || fAdded.length || fRemoved.length || tierChanged.length || coverageChanged.length || repoChanges.length || coverageDelta.routeCoveragePct || coverageDelta.featureCoveragePct);
  return { calls,baseline: false, changed:changed||!!(calls.added.length||calls.removed.length), apis, routes, tables, features: { added: fAdded, removed: fRemoved, tierChanged, coverageChanged }, repoChanges, coverageDelta };
}

/** Compare directed relationships, not offsets or duplicate call sites.
 * Legacy snapshots cannot testify that the old graph had zero edges.
 * @param {any} prev @param {any} next */
export function diffCalls(prev,next){
  const comparable=Array.isArray(prev?.calls)&&Array.isArray(next?.calls);
  /** @param {any[]} rows */
  function index(rows){
    const byKey=new Map();
    for(const [fromId,toId,kind,line,evidence] of rows){
      const key=JSON.stringify([fromId,toId,kind]);
      if(!byKey.has(key))byKey.set(key,{fromId,toId,kind,line,evidence});
    }
    return byKey;
  }
  const before=index(comparable?prev.calls:[]),after=index(comparable?next.calls:[]);
  return {comparable,partial:!comparable||!prev.scanComplete||!next.scanComplete,
    added:[...after].filter(([k])=>!before.has(k)).map(([,v])=>v),
    removed:[...before].filter(([k])=>!after.has(k)).map(([,v])=>v)};
}

/** @param {{ added: any[], removed: any[] }} d */
const cap = (d) => ({ added: d.added.slice(0, MAX_LIST), removed: d.removed.slice(0, MAX_LIST), addedCount: d.added.length, removedCount: d.removed.length });

/**
 * Appends a changelog entry (only when something changed) to the bounded evolution log.
 * @param {any} previousEvolution @param {any} prevSnapshot @param {any} nextSnapshot
 */
export function buildMapEvolution(previousEvolution, prevSnapshot, nextSnapshot) {
  const diff = diffMapSnapshots(prevSnapshot, nextSnapshot);
  const history = Array.isArray(previousEvolution?.history) ? [...previousEvolution.history] : [];
  if (diff.changed) {
    history.unshift({
      at: nextSnapshot.takenAt,
      codeMapRevision: nextSnapshot.codeMapRevision,
      baseline: diff.baseline,
      revisions: nextSnapshot.revisions,
      repoChanges: diff.repoChanges,
      apis: cap(diff.apis),
      calls:{...cap(diff.calls),comparable:diff.calls.comparable,partial:diff.calls.partial},
      routes: cap(diff.routes),
      tables: cap(diff.tables),
      features: { added: diff.features.added.slice(0, MAX_LIST), removed: diff.features.removed.slice(0, MAX_LIST), addedCount: diff.features.added.length, removedCount: diff.features.removed.length, tierChanged: diff.features.tierChanged.slice(0, MAX_LIST), coverageChanged: diff.features.coverageChanged.slice(0, MAX_LIST) },
      coverageDelta: diff.coverageDelta,
      totals: { apis: nextSnapshot.apis.length, routes: nextSnapshot.routes.length, tables: nextSnapshot.tables.length, features: Object.keys(nextSnapshot.features).length },
    });
  }
  const trimmed = history.slice(0, MAX_HISTORY);
  return {
    schemaVersion: SCHEMA_VERSIONS.mapEvolution,
    updatedAt: nextSnapshot.takenAt,
    latestRevisions: nextSnapshot.revisions,
    contentFingerprint: crypto.createHash('sha256').update(JSON.stringify(trimmed.map((h) => [h.at, h.codeMapRevision, h.totals]))).digest('hex'),
    history: trimmed,
    changed: diff.changed,
  };
}

/**
 * Compares the revisions a map was built from with the repos' current HEADs.
 * @param {any[]} mappedRevisions @param {any[]} currentRevisions @param {{ builtAt?: string | null, nowMs?: number }} [options]
 */
export function assessMapFreshness(mappedRevisions, currentRevisions, options = {}) {
  const mapped = new Map((mappedRevisions || []).map((r) => [r.label, r]));
  const staleRepos = [];
  const observed = new Set();
  let uncertain = mapped.size === 0;
  for (const cur of currentRevisions || []) {
    observed.add(cur.label);
    const m = mapped.get(cur.label);
    if (!m) staleRepos.push({ label: cur.label, mappedHead: null, currentHead: cur.head, reason: 'not-in-map' });
    else if(cur.path&&m.path&&cur.path!==m.path)staleRepos.push({label:cur.label,mappedHead:m.head,currentHead:cur.head,reason:'roots-changed'});
    else if(cur.branch&&m.branch&&cur.branch!==m.branch&&cur.head===m.head)staleRepos.push({label:cur.label,mappedHead:m.head,currentHead:cur.head,reason:'branch-changed'});
    else if (cur.head && m.head && cur.head !== m.head) staleRepos.push({ label: cur.label, mappedHead: m.head, currentHead: cur.head, reason: 'head-moved' });
    else if (!cur.head || !m.head) uncertain = true;
    else if (cur.dirtyFingerprint === null || m.dirtyFingerprint === null) uncertain = true;
    else if (typeof cur.dirtyFingerprint === 'string' && typeof m.dirtyFingerprint === 'string') {
      if (cur.dirtyFingerprint !== m.dirtyFingerprint) {
        staleRepos.push({ label: cur.label, mappedHead: m.head, currentHead: cur.head, reason: 'uncommitted-changes' });
      }
    } else if (cur.dirtyFiles == null || m.dirtyFiles == null) uncertain = true;
    else if (cur.dirtyFiles !== m.dirtyFiles) staleRepos.push({ label: cur.label, mappedHead: m.head, currentHead: cur.head, reason: 'uncommitted-changes' });
    else if (cur.dirtyFiles > 0) uncertain = true; // Legacy snapshots without dirtyFingerprint cannot identify working-tree contents.
  }
  const builtMs = options.builtAt ? Date.parse(options.builtAt) : NaN;
  const ageHours = Number.isFinite(builtMs) ? Math.round((((options.nowMs ?? Date.now()) - builtMs) / 3_600_000) * 10) / 10 : null;
  const status = staleRepos.length ? 'stale' : uncertain || [...mapped.keys()].some((label) => !observed.has(label)) ? 'unknown' : 'fresh';
  return {
    status,
    ageHours,
    staleRepos,
    advice: status === 'unknown'
      ? 'Cannot verify all source revisions and working trees. Run aitw map --force before relying on cached answers.'
      : staleRepos.length
        ? `Map is stale for ${staleRepos.map((r) => r.label).join(', ')}; run aitw map (or aitest_map_sync) before trusting impact/blast answers.`
        : 'Map matches the current source revisions.',
  };
}

/**
 * Renders `knowledge/MAP_CHANGELOG.md`.
 * @param {any} evo @param {string} [lang]
 */
export function generateMapChangelogMarkdown(evo, lang = 'zh') {
  const zh = lang !== 'en';
  const lines = [zh ? '# 活体地图演进日志 (Map Changelog)' : '# Living Map Changelog', ''];
  lines.push(zh ? '## 当前源码版本' : '## Current Source Revisions', '', '| Repo | Branch | HEAD | Committed | Dirty |', '| --- | --- | --- | --- | --- |');
  for (const r of evo.latestRevisions || []) lines.push(`| ${r.label} | ${r.branch || '-'} | \`${String(r.head || '-').slice(0, 10)}\` | ${r.committedAt || '-'} | ${r.dirtyFiles ?? '-'} |`);
  lines.push('');
  for (const h of evo.history || []) {
    lines.push(`## ${h.at} — code map rev #${h.codeMapRevision}${h.baseline ? (zh ? '（基线）' : ' (baseline)') : ''}`, '');
    lines.push(`- totals: APIs ${h.totals.apis}, routes ${h.totals.routes}, tables ${h.totals.tables}, features ${h.totals.features}`);
    if (!h.baseline) {
      if(h.calls?.comparable)lines.push('- '+(zh?'静态调用边':'Static call edges')+' +'+h.calls.addedCount+' / -'+h.calls.removedCount);
      for (const rc of h.repoChanges || []) lines.push(`- repo \`${rc.label}\`: \`${String(rc.from || '-').slice(0, 10)}\` → \`${String(rc.to || '-').slice(0, 10)}\``);
      lines.push(`- APIs +${h.apis.addedCount}/-${h.apis.removedCount}, routes +${h.routes.addedCount}/-${h.routes.removedCount}, tables +${h.tables.addedCount}/-${h.tables.removedCount}, features +${h.features.addedCount}/-${h.features.removedCount}`);
      lines.push(`- coverage delta: routes ${h.coverageDelta.routeCoveragePct >= 0 ? '+' : ''}${h.coverageDelta.routeCoveragePct}pp, features ${h.coverageDelta.featureCoveragePct >= 0 ? '+' : ''}${h.coverageDelta.featureCoveragePct}pp`);
      for (const a of h.apis.added.slice(0, 15)) lines.push(`  - + \`${a}\``);
      for (const a of h.apis.removed.slice(0, 15)) lines.push(`  - − \`${a}\``);
      for (const t of h.features.tierChanged.slice(0, 15)) lines.push(`  - ${zh ? '关键度变化' : 'tier'} ${t.name}: ${t.from} → ${t.to}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
