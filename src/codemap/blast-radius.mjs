// @ts-check
import { relatedOperations } from './lineage.mjs';
import { buildCallerLookup, matchSource } from './blast-resolver.mjs';
import { isReadOnlySelectSql } from './metric-cookbook.mjs';

/**
 * Blast Radius: answers "if I change X, what else can break?" for a file, symbol, API path, table,
 * or feature name, by walking the code map (APIs, service chains, routes), the graph impact index
 * (method caller traversal), the feature map (criticality, coverage) and the data atlas (table roles,
 * tenant keys, cron writers). Produces a risk verdict, a must-test list, and read-only post-change
 * data sanity SQL drafts.
 */

const SAFE_IDENT_RE = /^[A-Za-z0-9_$]+$/;
const EVENT_TIME_COLS = ['create_time', 'created_at', 'createtime', 'gmt_create', 'add_time', 'addtime', 'pay_time', 'paytime', 'check_in_time', 'sign_time', 'login_time', 'submit_time'];
const LIMIT = { apis: 40, routes: 25, features: 25, tables: 30, specs: 30, files: 40 };

/** @param {unknown} v @returns {string} */
const lc = (v) => String(v ?? '').trim().toLowerCase();
/** @param {string} p @returns {string} */
const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '');

/** @param {string} raw @returns {string[]} */
function splitTargets(raw) {
  return [...new Set(String(raw || '').split(/[,\n;]+/).map((s) => norm(s.trim())).filter(Boolean))];
}

/** @param {any} e @returns {string | null} */
function pickTimeCol(e) {
  const cols = new Map((e.columns || []).map((/** @type {any} */ c) => [lc(c.name), c]));
  for (const tc of e.timeColumns || []) if (!cols.has(lc(tc))) cols.set(lc(tc), { name: tc, type: '' });
  for (const c of EVENT_TIME_COLS) {
    const hit = cols.get(c);
    if (hit && SAFE_IDENT_RE.test(hit.name)) return hit;
  }
  return null;
}

/** @param {any} e @returns {string | null} */
function dataSanitySql(e) {
  if (!e?.inSchemaSnapshot || !SAFE_IDENT_RE.test(String(e.table || '')) || !SAFE_IDENT_RE.test(String(e.schema || ''))) return null;
  const col = /** @type {any} */ (pickTimeCol(e));
  if (!col) return null;
  const epoch = /\bint\b|bigint|integer/i.test(String(col.type || ''));
  const ref = `t.\`${col.name}\``;
  const day = epoch ? `DATE(FROM_UNIXTIME(${ref}))` : `DATE(${ref})`;
  const since = epoch ? `${ref} >= UNIX_TIMESTAMP(CURDATE() - INTERVAL 14 DAY)` : `${ref} >= CURDATE() - INTERVAL 14 DAY`;
  const sql = `SELECT ${day} AS d, COUNT(*) AS writes FROM \`${e.schema}\`.\`${e.table}\` t WHERE ${since} GROUP BY d ORDER BY d`;
  return isReadOnlySelectSql(sql) ? sql : null;
}

/**
 * Computes the blast radius of one or more change targets.
 * @param {string} rawTarget comma-separated files, symbols (`File#method`), API paths, tables, or feature names
 * @param {{ codeMap: any, graphIndex?: any, featureMap?: any, dataAtlas?: any, freshness?: { status?: string } }} ctx
 */
export function computeBlastRadius(rawTarget, ctx) {
  const requested = splitTargets(rawTarget);
  const targets = requested.slice(0, 20);
  const codeMap = ctx.codeMap || {};
  const apisAll = Object.entries(codeMap.apis || {});
  const chainsAll = Array.isArray(codeMap.serviceChains) ? codeMap.serviceChains : [];
  const features = Array.isArray(ctx.featureMap?.features) ? ctx.featureMap.features : [];
  const entities = Array.isArray(ctx.dataAtlas?.entities) ? ctx.dataAtlas.entities : [];
  /** @type {Map<string, any>} */
  const entityByTable = new Map();
  for (const e of entities) {
    for (const k of [lc(e.table), lc(e.shardingBase)]) if (k) entityByTable.set(k, entityByTable.has(k) && entityByTable.get(k) !== e ? null : e);
    if (e.id) entityByTable.set(lc(e.id), e);
  }

  /** @type {string[]} */ const ambiguities = [];
  /** @type {Set<string>} */ const problems = new Set();
  if (!targets.length) problems.add('empty-target');
  if (requested.length > targets.length) problems.add('target-limit');
  if (codeMap.meta?.truncated) problems.add('truncated-source');
  if (codeMap.meta?.scanCoverage?.complete===false) problems.add('incomplete-scan');
  if (ctx.freshness && ctx.freshness.status !== 'fresh') problems.add('stale-or-unknown-map');
  if (ctx.graphIndex?.coverage?.complete === false) problems.add('incomplete-graph');
  const lookup = buildCallerLookup(ctx.graphIndex, apisAll);
  const entries = new Map();
  const callerFiles = new Set();
  const linkedFiles = new Set();
  const seeds = { files: new Set(), tables: new Set(), apis: new Set(), features: new Set(), unmatched: /** @type {string[]} */ ([]) };
  const fileList = new Set();
  const tableNames = new Set(apisAll.flatMap(([,a])=>a?.linkedDbTables||[]));
  for (const [, a] of apisAll) {
    if (a?.controllerFile) fileList.add(norm(a.controllerFile));
    for (const file of a?.frontendApiFiles || []) fileList.add(norm(file));
  }
  for (const ch of chainsAll) for (const f of [ch.viewFile, ch.frontendApiFile, ch.controllerFile, ...(ch.serviceFiles || []), ...(ch.feignFiles || []), ...(ch.mapperFiles || []), ...(ch.xmlFiles || [])]) if (f) fileList.add(norm(f));
  for (const f of Object.keys(ctx.graphIndex?.fileSymbols || {})) fileList.add(norm(f));

  for (const t of targets) {
    const tl = lc(t);
    const filepart = t.split('#')[0];
    if (entityByTable.has(tl) && !entityByTable.get(tl)) ambiguities.push(t);
    if (tl.includes('.') && entityByTable.get(tl)) { seeds.tables.add(tl); continue; }
    // An exact lowercase table is more specific than guessing a Java suffix.
    // Keep the collision visible, require full validation and accept Type.java explicitly.
    if(SAFE_IDENT_RE.test(t) && t===tl && (tableNames.has(t)||entityByTable.get(tl)?.table===t)){
      const entity=entityByTable.get(tl);
      seeds.tables.add(tl);
      if(entity?.shardingBase)seeds.tables.add(lc(entity.shardingBase));
      if(matchSource(t,fileList).files.length || features.some((/** @type {any} */ f)=>lc(f.name)===tl)) ambiguities.push(t);
      continue;
    }
    let matched = false;
    // Bare PHP functions and short method names need an exact symbol, never a file stem guess.
    if (SAFE_IDENT_RE.test(t)) {
      const owners=Object.entries(ctx.graphIndex?.fileSymbols||{}).filter(([file,list])=>
        file.endsWith('.php') && Array.isArray(list) && list.some(s=>lc(s.name)===tl));
      if(owners.length>1)ambiguities.push(t);
      if(owners.length>50)problems.add('file-limit');
      for(const [file] of owners.slice(0,50)){
        const result=lookup.resolve(file,t);
        for(const reason of result.reasons)problems.add(reason);
        for(const api of result.keys)seeds.apis.add(api);
        for(const f of result.files)callerFiles.add(f);
        if(!result.keys.length)problems.add('unresolved-callers');
        matched=true;
      }
    }
    if (filepart && !filepart.startsWith('/') && !/^[A-Z]+\s+\//i.test(t)) {
      const result = matchSource(t, fileList);
      if (result.files.length && result.ambiguous) ambiguities.push(t);
      if (result.files.length > 50) problems.add('file-limit');
      for (const f of result.files.slice(0, 50)) {
        const resolved = lookup.resolve(f, result.method);
        for (const reason of resolved.reasons) problems.add(reason);
        if (result.method !== undefined && !resolved.found) {
          problems.add('unresolved-method');
          continue;
        }
        if (result.method === undefined) seeds.files.add(f);
        else if (!resolved.keys.length && !resolved.entries.length) problems.add('unresolved-callers');
        if (resolved.keys.length || resolved.entries.length) linkedFiles.add(f);
        for (const e of resolved.entries) entries.set(JSON.stringify(e), e);
        for (const k of resolved.keys) seeds.apis.add(k);
        for (const cf of resolved.files) if (cf !== f) callerFiles.add(cf);
        matched = true;
      }
    }
    if (t.startsWith('/') || /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY)\s+\//i.test(t)) {
      for (const [k, a] of apisAll) if (t.startsWith('/') ? lc(a.path) === tl || lc(a.path).startsWith(tl + '/') : lc(k) === tl) { seeds.apis.add(k); matched = true; }
    }
    if (SAFE_IDENT_RE.test(t)) {
      const e = entityByTable.get(tl);
      if (e) { seeds.tables.add(lc(e.table)); if (e.shardingBase) seeds.tables.add(lc(e.shardingBase)); matched = true; }
      for (const [, a] of apisAll) for (const tb of a.linkedDbTables || []) if (lc(tb) === tl) { seeds.tables.add(tl); matched = true; }
    }
    for (const f of features) {
      if (lc(f.name) === tl || lc(f.id) === tl || (tl.length >= 2 && !/[/.]/.test(t) && lc(f.name).includes(tl))) { seeds.features.add(f.id); matched = true; }
    }
    if (!matched) seeds.unmatched.push(t);
  }

  // Reverse callers have already contributed exact endpoint keys. Do not use their
  // entire files as seeds, which would include unrelated handlers of the same class.
  const expandedFiles = new Set(seeds.files);
  for (const fid of seeds.features) {
    const f = features.find((/** @type {any} */ x) => x.id === fid);
    if (f?.controllerFile) expandedFiles.add(norm(f.controllerFile));
  }

  for (const k of [...seeds.tables]) {
    const e = entityByTable.get(k);
    if (e && lc(e.table) !== k) {
      if (entityByTable.get(lc(e.table)) === e) seeds.tables.add(lc(e.table));
      else ambiguities.push(k);
    }
  }
  const affectedApis = new Set(seeds.apis);
  const affectedRoutes = new Set();
  const affectedViews = new Set();
  const affectedTables = new Set(seeds.tables);
  const specs = new Set();
  let crossService = false;
  for (const [k, a] of apisAll) {
    const hits = [a.controllerFile, ...(a.frontendApiFiles || [])].filter(f => f && expandedFiles.has(norm(f)));
    for (const f of hits) linkedFiles.add(norm(f));
    const hitTable = (a.linkedDbTables || []).some((/** @type {string} */ t) => seeds.tables.has(lc(t)));
    if (hits.length || hitTable || seeds.apis.has(k)) {
      if(a.handlerCandidates?.length>1)ambiguities.push(k);
      affectedApis.add(k);
      for (const r of a.linkedRoutes || []) affectedRoutes.add(r);
      for (const t of a.linkedDbTables || []) affectedTables.add(lc(t));
      for (const s of a.coveringSpecs || []) specs.add(s);
    }
  }
  for (const ch of chainsAll) {
    const files = [ch.viewFile, ch.frontendApiFile, ch.controllerFile, ...(ch.serviceFiles || []), ...(ch.feignFiles || []), ...(ch.mapperFiles || []), ...(ch.xmlFiles || [])].filter(Boolean).map(norm);
    const apiKey = `${String(ch.apiMethod || 'ANY').toUpperCase()} ${ch.apiPath}`;
    const scopedTables=ch.methodTables || ch.dbTables || [];
    const hit = files.some((f) => expandedFiles.has(f)) || scopedTables.some((/** @type {string} */ t) => seeds.tables.has(lc(t))) || seeds.apis.has(apiKey) || affectedApis.has(apiKey);
    if (!hit) continue;
    for (const f of files) if (expandedFiles.has(f)) linkedFiles.add(f);
    if (ch.apiPath) affectedApis.add(apiKey);
    if (ch.route) affectedRoutes.add(ch.route);
    if (ch.viewFile) affectedViews.add(ch.viewFile);
    for (const t of scopedTables) affectedTables.add(lc(t));
    for (const s of ch.coveringSpecs || []) specs.add(s);
    if ((ch.feignFiles || []).length) crossService = true;
  }
  for (const f of seeds.files) if (!linkedFiles.has(f)) problems.add('unresolved-callers');
  for (const r of affectedRoutes) for (const s of codeMap.routes?.[r]?.coveringSpecs || []) specs.add(s);

  const affectedFeatures = features
    .filter((/** @type {any} */ f) => seeds.features.has(f.id) || expandedFiles.has(norm(f.controllerFile)) || f.operations.some((/** @type {any} */ o) => affectedApis.has(o.api)) || f.tables.some((/** @type {any} */ t) => seeds.tables.has(lc(t.table))))
    .sort((/** @type {any} */ a, /** @type {any} */ b) => b.criticality.score - a.criticality.score || a.id.localeCompare(b.id));

  const lineage = relatedOperations(codeMap, ctx.dataAtlas, affectedApis, affectedTables);
  if (lineage.paths.some(p => p.kind === 'direct' && p.partial)) problems.add('partial-service-chain');
  for (const c of lineage.candidates) specs.add(c.spec);
  const tableDetails = [...affectedTables].sort().map((t) => {
    const e = entityByTable.get(t);
    return {
      table: t,
      system: e?.system || null,
      role: e?.operationalRole || null,
      tenantKey: e?.tenantKey || null,
      cronWrittenBy: (e?.cronWrittenBy || []).slice(0, 4),
      rows: Number(e?.tableRows || 0) || null,
      seed: seeds.tables.has(t),
      sanitySql: e ? dataSanitySql(e) : null,
    };
  }).sort((a, b) => Number(b.seed) - Number(a.seed) || Number(b.role === 'ACTIVITY_SIGNAL_PRIMARY') - Number(a.role === 'ACTIVITY_SIGNAL_PRIMARY') || Number(b.rows || 0) - Number(a.rows || 0) || a.table.localeCompare(b.table));
  // Feature repo labels are repo/module dirs, not system names; mixing them would overcount systems.
  const systems = new Set(tableDetails.map((t) => t.system).filter(Boolean));

  /** @type {string[]} */
  const reasons = [];
  let score = 0;
  const untested = affectedFeatures.filter((/** @type {any} */ f) => !f.tested);
  const p0 = affectedFeatures.filter((/** @type {any} */ f) => f.criticality.tier === 'P0');
  const p1 = affectedFeatures.filter((/** @type {any} */ f) => f.criticality.tier === 'P1');
  if (p0.length) { score += 4; reasons.push(`${p0.length} P0 feature(s): ${p0.slice(0, 3).map((/** @type {any} */ f) => f.name).join(', ')}`); }
  if (p1.length) { score += 2; reasons.push(`${p1.length} P1 feature(s)`); }
  if (untested.some((/** @type {any} */ f) => ['P0', 'P1'].includes(f.criticality.tier))) { score += 2; reasons.push('critical features without covering specs'); }
  if (affectedApis.size > 20) { score += 2; reasons.push(`${affectedApis.size} APIs reachable`); } else if (affectedApis.size > 0) score += 1;
  const coreTables = tableDetails.filter((t) => t.role === 'ACTIVITY_SIGNAL_PRIMARY');
  if (coreTables.length) { score += 1; reasons.push(`${coreTables.length} core business table(s)`); }
  if (tableDetails.some((t) => t.cronWrittenBy.length)) { score += 1; reasons.push('tables also written by scheduled jobs'); }
  if (crossService) { score += 1; reasons.push('cross-service (Feign/RPC) calls on the path'); }
  if (systems.size > 1) { score += 1; reasons.push(`spans ${systems.size} systems`); }
  const entryPoints = [...entries.values()].sort((a,b) => a.id.localeCompare(b.id, 'en'));
  if (entryPoints.length) { score += 2; reasons.push('scheduled job or message entry point'); }
  if (ambiguities.length) problems.add('ambiguous-target');
  if (seeds.unmatched.length) problems.add('unmatched-target');
  if (lineage.edges.some(e => e.kind === 'ambiguous')) problems.add('ambiguous-relation');
  const knownImpact = Boolean(affectedApis.size || affectedTables.size || entryPoints.length || affectedFeatures.length);
  if (!knownImpact) problems.add('no-reachable-impact');
  // A zero score alone cannot prove absence of impact. Keep known risks for partially
  // resolved multi-target requests and always recommend a full run for unknowns.
  const level = !knownImpact ? 'UNKNOWN' : score >= 8 ? 'CRITICAL' : score >= 5 ? 'HIGH' : score >= 2 ? 'MEDIUM' : 'LOW';
  const analysisReasons = [...problems].sort();
  const analysisIncomplete = analysisReasons.length > 0;
  const matchStatus = !targets.length || targets.length === seeds.unmatched.length ? 'unmatched'
    : seeds.unmatched.length || ambiguities.length || requested.length > targets.length ? 'partial' : 'matched';
  const recommendedMode = analysisIncomplete || !specs.size || entryPoints.length || lineage.paths.some(p => p.kind === 'direct' && !p.specs.length) ? 'full' : 'impact';
  if (analysisIncomplete) reasons.push('Incomplete analysis: ' + analysisReasons.join(', '));

  const required = affectedFeatures.filter((/** @type {any} */ f) => f.criticality.tier !== 'P3' || !f.tested);
  const mustTest = required
    .slice(0, 15)
    .map((/** @type {any} */ f) => ({
      featureId: f.id,
      name: f.name,
      tier: f.criticality.tier,
      tested: f.tested,
      entry: f.routes[0] || f.operations[0]?.api || f.controllerFile,
      action: f.tested ? 'rerun-covering-specs' : f.views.length ? 'write-e2e-ui-flow' : 'write-api-contract',
    }));

  const expanded = [...new Set([...expandedFiles, ...callerFiles])].filter(f => !seeds.files.has(f)).sort();
  const displayReasons = Object.entries({
    evidencePaths: lineage.paths.length > 40, relationships: lineage.edges.length > 40, coverageGaps: lineage.missing.length > 40,
    apis: affectedApis.size > LIMIT.apis, routes: affectedRoutes.size > LIMIT.routes, views: affectedViews.size > LIMIT.routes,
    features: affectedFeatures.length > LIMIT.features, tables: tableDetails.length > LIMIT.tables, specs: specs.size > LIMIT.specs,
    files: seeds.files.size > LIMIT.files, expandedFiles: expanded.length > LIMIT.files, mustTest: required.length > 15,
    entryPoints: entryPoints.length > 40,
  }).filter(([, clipped]) => clipped).map(([field]) => field);
  const displayTruncated = displayReasons.length > 0;
  return {
    targets,
    evidencePaths: lineage.paths.slice(0, 40), relationships: lineage.edges.slice(0, 40),
    coverageGaps: lineage.missing.slice(0, 40), ambiguities: [...new Set(ambiguities)],
    incomplete: analysisIncomplete || displayTruncated,
    analysisIncomplete, analysisReasons, displayTruncated, displayReasons, recommendedMode, matchStatus,
    entryPoints: entryPoints.slice(0, 40),
    seeds: { files: [...seeds.files].slice(0, LIMIT.files), tables: [...seeds.tables], apis: [...seeds.apis].slice(0, LIMIT.apis), features: [...seeds.features], unmatched: seeds.unmatched },
    expandedFiles: expanded.slice(0, LIMIT.files),
    risk: { level, score, reasons },
    counts: { apis: affectedApis.size, routes: affectedRoutes.size, views: affectedViews.size, features: affectedFeatures.length, tables: tableDetails.length, specs: specs.size, untestedFeatures: untested.length,
      evidencePaths: lineage.paths.length, relationships: lineage.edges.length, coverageGaps: lineage.missing.length,
      entryPoints: entryPoints.length, targets: requested.length, expandedFiles: expanded.length, mustTest: required.length },
    affected: {
      apis: [...affectedApis].sort().slice(0, LIMIT.apis),
      routes: [...affectedRoutes].sort().slice(0, LIMIT.routes),
      views: [...affectedViews].sort().slice(0, LIMIT.routes),
      features: affectedFeatures.slice(0, LIMIT.features).map((/** @type {any} */ f) => ({ id: f.id, name: f.name, tier: f.criticality.tier, score: f.criticality.score, tested: f.tested, apiCount: f.apiCount })),
      tables: tableDetails.slice(0, LIMIT.tables),
      specs: [...specs].sort().slice(0, LIMIT.specs),
    },
    mustTest,
    nextActions: [
      ...(recommendedMode === 'full' ? ['Use full regression. Do not narrow the suite using this analysis.'] : ['Run aitest_verify_change(target) to select tests from the actual change.']),
      ...(untested.length ? [`${untested.length} affected feature(s) have no covering spec; add tests for the mustTest entries before merging.`] : []),
      ...(tableDetails.some((t) => t.sanitySql) ? ['After deploy, run the read-only sanitySql drafts on a replica and compare daily write volume with the previous week.'] : []),
      ...(seeds.unmatched.length ? [`Unmatched targets (${seeds.unmatched.join(', ')}): re-run aitw map to refresh the map, or pass a longer path / exact table name.`] : []),
    ],
  };
}

/**
 * Renders a compact Markdown report for a blast radius result.
 * @param {ReturnType<typeof computeBlastRadius>} br @param {string} [lang]
 */
export function generateBlastRadiusMarkdown(br, lang = 'zh') {
  const zh = lang !== 'en';
  const lines = [
    `# ${zh ? '变更爆炸半径' : 'Change Blast Radius'}: ${br.targets.join(', ')}`,
    '',
    `- **${zh ? '风险' : 'Risk'}**: ${br.risk.level} (score ${br.risk.score}) — ${br.risk.reasons.join('; ') || '-'}`,
    `- **${zh ? '匹配' : 'Match'}** ${br.matchStatus} · ${zh ? '建议回归模式' : 'Regression'} ${br.recommendedMode}`,
    `- **${zh ? '影响' : 'Affected'}** APIs ${br.counts.apis} | routes ${br.counts.routes} | features ${br.counts.features} (${zh ? '未关联用例' : 'without specs'} ${br.counts.untestedFeatures}) | tables ${br.counts.tables} | specs ${br.counts.specs}`,
    `- **${zh ? '证据路径' : 'Evidence paths'}** ${br.evidencePaths.length}/${br.counts.evidencePaths}`,
    ...(br.displayTruncated ? [`- ${zh ? '仅展示部分内容' : 'Limited display'} · ${br.displayReasons.join(', ')}`] : []),
    ...br.entryPoints.map(e => `- ${e.kind} · \`${e.id}\` · L${e.line || '?'}`),
    '',
    `## ${zh ? '必测清单' : 'Must Test'}`,
    '',
  ];
  for (const m of br.mustTest) lines.push(`- [${m.tier}] ${m.name} → \`${m.entry}\` (${m.tested ? 'spec linked' : '**no spec**'}, ${m.action})`);
  lines.push('', `## ${zh ? '受影响数据表' : 'Affected Tables'}`, '');
  for (const t of br.affected.tables) {
    lines.push(`- \`${t.table}\`${t.role ? ` [${t.role}]` : ''}${t.tenantKey ? ` tenant=\`${t.tenantKey}\`` : ''}${t.cronWrittenBy.length ? ` cron=${t.cronWrittenBy.join(',')}` : ''}`);
    if (t.sanitySql) lines.push('', '```sql', t.sanitySql, '```', '');
  }
  return lines.join('\n');
}
