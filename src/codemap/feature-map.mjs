// @ts-check
import crypto from 'node:crypto';
import {actionIndex} from './action-evidence.mjs';
import { SCHEMA_VERSIONS } from '../core/version.mjs';

/**
 * Living Feature Map: groups backend endpoints into business features (one per controller), names
 * them from source annotations (`@Api(tags)`, `@Tag(name)`, `@ApiTags`, PHP class docblocks) and
 * operation titles (`@ApiOperation`, `@Operation(summary)`, PHP method docblocks), joins frontend
 * views, DB tables and covering specs from the code map, scores business criticality, and derives a
 * regression queue of the riskiest untested features.
 */

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const WRITE_ACTION_RE = /(?:^|[/_-])(?:add|create|insert|save|edit|update|modify|del|delete|remove|destroy|multi|import|submit|audit|approve|pay|refund|cancel|reset|batch|sync|upload|enable|disable|bind|unbind|transfer|grant|assign)(?:[A-Z_/-]|$)/i;
const MONEY_RE = /(?:^|[_/-])(?:pay|payment|refund|order|orders|fee|fees|amount|wallet|balance|bill|invoice|settle|settlement|recharge|withdraw|price|coupon|finance|charge)(?:[_/-]|s?$)/i;
const AUTH_RE = /(?:^|[_/-])(?:login|logout|auth|oauth|token|permission|permissions|role|roles|password|passwd|sso|captcha|sms|tenant|tenants|menu|acl|access)(?:[_/-]|s?$)/i;
const PII_COL_RE = /^(?:mobile|phone|tel|telephone|id_?card|idcard|identity_?card|id_?no|cert_?no|email|password|passwd|real_?name|bank_?card|address|birthday|wechat|openid)$/i;
const GENERIC_PREFIXES = new Set(['admin-api', 'app-api', 'api', 'admin', 'app', 'open-api', 'openapi', 'rpc-api', 'web', 'mobile', 'h5', 'index', 'v1', 'v2', 'v3']);
const PORTAL_PREFIX_RE = /^\s*(管理后台|用户\s*App|用户端|商户端|移动端|小程序|开放平台|Admin|App|Open\s*API)\s*[-—:：]\s*/i;
const MAX_OPS = 40;
const MAX_TABLES = 30;
const MAX_VIEWS = 15;

/** @param {unknown} v @returns {string} */
const clean = (v) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

/** @param {string} doc @returns {string} */
function firstDocLine(doc) {
  for (const raw of String(doc || '').split(/\r?\n/)) {
    const line = raw.replace(/^\s*\/?\*+\s?/, '').replace(/\*\/\s*$/, '').trim();
    if (!line || line.startsWith('@') || /^[-=*#]+$/.test(line)) continue;
    if (/^(?:class|controller|控制器)$/i.test(line)) continue;
    return clean(line);
  }
  return '';
}

/**
 * Extracts a controller's business title and per-handler operation titles from source text.
 * @param {string} relFile
 * @param {string} text
 * @returns {{ title: string, portal: string, operations: Record<string, string> }}
 */
export function extractControllerDocs(relFile, text) {
  const src = String(text || '');
  /** @type {Record<string, string>} */
  const operations = {};
  let title = '';
  if (/\.php$/i.test(relFile)) {
    const cls = src.search(/\n\s*(?:abstract\s+|final\s+)?class\s+\w+/);
    if (cls > 0) {
      const before = src.slice(0, cls);
      const open = before.lastIndexOf('/**');
      const close = before.lastIndexOf('*/');
      if (open >= 0 && close > open && before.slice(close + 2).trim() === '') title = firstDocLine(before.slice(open, close));
    }
    const re = /\/\*\*((?:(?!\*\/)[\s\S]){0,2000})\*\/\s*(?:(?:public|protected|static|final)\s+)*function\s+([A-Za-z_]\w*)\s*\(/g;
    for (const m of src.matchAll(re)) {
      const t = firstDocLine(m[1]);
      if (t && !m[2].startsWith('_')) operations[m[2]] = t;
    }
  } else {
    const tag = src.match(/@(?:Api)\s*\(\s*(?:tags\s*=\s*)?\{?\s*"([^"]+)"/) ||
      src.match(/@Api\s*\([^)]*?\bvalue\s*=\s*"([^"]+)"/) ||
      src.match(/@Tag\s*\(\s*name\s*=\s*"([^"]+)"/) ||
      src.match(/@ApiTags\s*\(\s*['"`]([^'"`]+)['"`]/);
    if (tag) title = clean(tag[1]);
    if (!title) {
      const javadoc = src.match(/\/\*\*((?:(?!\*\/)[\s\S]){0,1500})\*\/\s*(?:@[\w.]+(?:\([^)]*\))?\s*)*(?:public\s+)?(?:abstract\s+|final\s+)?class\s+\w+/);
      if (javadoc) title = firstDocLine(javadoc[1]);
    }
    const re = /@(?:ApiOperation|Operation)\s*\(\s*(?:(?:value|summary)\s*=\s*)?"([^"]+)"[\s\S]{0,1200}?\b(?:public|protected|private|async)\s+(?:[\w<>,.?\[\]\s]+\s+)?([A-Za-z_]\w*)\s*\(/g;
    for (const m of src.matchAll(re)) if (!operations[m[2]]) operations[m[2]] = clean(m[1]);
  }
  let portal = '';
  const pm = title.match(PORTAL_PREFIX_RE);
  if (pm) {
    portal = clean(pm[1]);
    title = clean(title.slice(pm[0].length));
  }
  return { title, portal, operations };
}

/** @param {string} apiPath @returns {string} */
export function deriveFeatureModule(apiPath) {
  const segs = String(apiPath || '').split('/').map((s) => s.trim()).filter(Boolean).filter((s) => !/^[:{]/.test(s));
  let i = 0;
  while (i < segs.length - 1 && (GENERIC_PREFIXES.has(segs[i].toLowerCase()) || /^v\d+(?:\.\d+)*$/i.test(segs[i]))) i += 1;
  return (segs[i] || 'root').toLowerCase();
}

/** @param {string} file @returns {string} */
function controllerBase(file) {
  const base = String(file || '').split('/').pop() || '';
  return base.replace(/\.(?:java|kt|php|py|ts|js|go|cs)$/i, '').replace(/Controller$/, '') || base;
}

/** @param {string} file @returns {string} */
function repoLabelOf(file) {
  const first = String(file || '').split('/')[0] || '';
  return first.includes('.') ? '' : first;
}

/** @param {{ method?: string, path?: string, controllerMethod?: string }} api @returns {boolean} */
function isWriteApi(api) {
  const m = String(api.method || 'ANY').toUpperCase();
  if (WRITE_METHODS.has(m)) return true;
  if (m === 'GET') return false;
  const last = String(api.path || '').split('/').filter(Boolean).pop() || '';
  return WRITE_ACTION_RE.test(`/${last}`) || WRITE_ACTION_RE.test(`/${api.controllerMethod || ''}`);
}

/** @param {number} score @returns {'P0' | 'P1' | 'P2' | 'P3'} */
function tierOf(score) {
  return score >= 9 ? 'P0' : score >= 6 ? 'P1' : score >= 3 ? 'P2' : 'P3';
}

/**
 * Builds the Living Feature Map.
 * @param {{ codeMap: any, backendFileTexts?: Record<string, string>, dataAtlas?: any, nowIso?: string, phpGraph?:any }} input
 */
export function buildFeatureMap(input) {
  const codeMap = input.codeMap || {};
  const texts = input.backendFileTexts || {};
  const nowIso = input.nowIso || new Date().toISOString();
  /** @type {Map<string, any>} */
  const entityByTable = new Map();
  for (const e of input.dataAtlas?.entities || []) {
    const k = String(e.table || '').toLowerCase();
    if (k && !entityByTable.has(k)) entityByTable.set(k, e);
    const sb = String(e.shardingBase || '').toLowerCase();
    if (sb && !entityByTable.has(sb)) entityByTable.set(sb, e);
  }

  /** @type {Map<string, any[]>} */
  const chainsByController = new Map();
  for (const ch of Array.isArray(codeMap.serviceChains) ? codeMap.serviceChains : []) {
    if (!ch?.controllerFile) continue;
    const list = chainsByController.get(ch.controllerFile) || [];
    list.push(ch);
    chainsByController.set(ch.controllerFile, list);
  }

  /** @type {Map<string, { file: string, apis: Array<[string, any]> }>} */
  const byController = new Map();
  for (const [key, api] of Object.entries(codeMap.apis || {})) {
    const file = String(api?.controllerFile || '');
    if (!file) continue;
    const g = byController.get(file) || { file, apis: [] };
    g.apis.push([key, api]);
    byController.set(file, g);
  }

  /** @type {Map<string, any>} */
  const docCache = new Map();
  /** @type {Set<string>} */
  const usedIds = new Set();
  const features = [];
  const actions=[];
  const actionFor=actionIndex(input.phpGraph);
  for (const { file, apis } of [...byController.values()].sort((a, b) => a.file.localeCompare(b.file))) {
    const docs = docCache.get(file) || extractControllerDocs(file, texts[file] || '');
    docCache.set(file, docs);
    const moduleCounts = new Map();
    for (const [, a] of apis) {
      const m = deriveFeatureModule(a.path);
      moduleCounts.set(m, (moduleCounts.get(m) || 0) + 1);
    }
    const module = [...moduleCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] || 'root';
    const chains = chainsByController.get(file) || [];
    const tables = new Set();
    const writeTables = new Set();
    const views = new Set();
    const routes = new Set();
    const specs = new Set();
    const frontendApiFiles = new Set();
    let crossService = false;
    let writeCount = 0;
    const operations = [];
    for (const [key, a] of apis) {
      const write = isWriteApi(a);
      if (write) writeCount += 1;
      for (const t of a.linkedDbTables || []) { tables.add(t); if (write) writeTables.add(t); }
      for (const r of a.linkedRoutes || []) routes.add(r);
      for (const s of a.coveringSpecs || []) specs.add(s);
      for (const f of a.frontendApiFiles || []) frontendApiFiles.add(f);
      if ((a.crossServiceTargets || []).length) crossService = true;
      const action=actionFor(key,a,docs.operations[a.controllerMethod]||'');
      if(action)actions.push(action);
      operations.push({ api: key, title: action?.title || docs.operations[a.controllerMethod] || '', write, tested: (a.coveringSpecs || []).length > 0 });
    }
    for (const ch of chains) {
      const write = WRITE_METHODS.has(String(ch.apiMethod || '').toUpperCase());
      for (const t of ch.methodTables || ch.dbTables || []) { tables.add(t); if (write) writeTables.add(t); }
      if (ch.viewFile) views.add(ch.viewFile);
      if (ch.route) routes.add(ch.route);
      for (const s of ch.coveringSpecs || []) specs.add(s);
      if ((ch.feignFiles || []).length) crossService = true;
    }
    for (const r of routes) for (const s of codeMap.routes?.[r]?.coveringSpecs || []) specs.add(s);

    const tableInfos = [...tables].sort().map((t) => {
      const e = entityByTable.get(String(t).toLowerCase());
      return { table: t, role: e?.operationalRole || null, tenantKey: e?.tenantKey || null, cron: (e?.cronWrittenBy || []).length > 0, rows: Number(e?.tableRows || 0) || null, pii: (e?.columns || []).filter((/** @type {any} */ c) => PII_COL_RE.test(c.name)).map((/** @type {any} */ c) => c.name).slice(0, 6) };
    });
    const haystack = `${file} ${apis.map(([k]) => k).join(' ')} ${[...tables].join(' ')}`;
    const signals = [];
    let score = 0;
    const money = MONEY_RE.test(haystack.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`));
    if (money) { score += 3; signals.push('money'); }
    const auth = AUTH_RE.test(haystack.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`));
    if (auth) { score += 3; signals.push('auth-or-tenant'); }
    const piiTables = tableInfos.filter((t) => t.pii.length > 0);
    if (piiTables.length) { score += 2; signals.push('pii'); }
    score += Math.min(4, writeCount);
    if (writeCount) signals.push(`writes:${writeCount}`);
    const primary = tableInfos.filter((t) => t.role === 'ACTIVITY_SIGNAL_PRIMARY').length;
    score += Math.min(3, primary);
    if (primary) signals.push(`core-tables:${primary}`);
    if (crossService) { score += 1; signals.push('cross-service'); }
    if (tableInfos.some((t) => t.cron)) { score += 1; signals.push('cron-shared-tables'); }
    if (tables.size > 1) score += Math.min(2, Math.log2(tables.size));
    score = Math.round(score * 10) / 10;
    const repo = repoLabelOf(file);
    const base = controllerBase(file);
    let id = `${repo ? `${repo}:` : ''}${module}:${base}`;
    if (usedIds.has(id)) {
      const parent = file.split('/').slice(-2, -1)[0] || '';
      id = `${id}@${parent}`;
      for (let n = 2; usedIds.has(id); n += 1) id = `${id.replace(/~\d+$/, '')}~${n}`;
    }
    usedIds.add(id);
    features.push({
      id,
      familyKey: `${repo}|${module}|${(docs.title || base).toLowerCase()}`,
      name: docs.title || base,
      titled: Boolean(docs.title),
      portal: docs.portal || null,
      repo: repo || null,
      module,
      controllerFile: file,
      apiCount: apis.length,
      writeApiCount: writeCount,
      operationCoverage: { linked: operations.filter(o => o.tested).length, total: operations.length,
        missing: operations.filter(o => !o.tested).map(o => o.api).slice(0,MAX_OPS) },
      operations: operations.slice(0, MAX_OPS),
      tables: tableInfos.slice(0, MAX_TABLES),
      writeTables: [...writeTables].sort().slice(0, MAX_TABLES),
      views: [...views].sort().slice(0, MAX_VIEWS),
      routes: [...routes].sort().slice(0, MAX_VIEWS),
      frontendApiFiles: [...frontendApiFiles].sort().slice(0, MAX_VIEWS),
      specs: [...specs].sort(),
      tested: specs.size > 0,
      criticality: { score, tier: tierOf(score), signals },
    });
  }

  /** @type {Map<string, any>} */
  const modules = new Map();
  for (const f of features) {
    const key = `${f.repo || ''}|${f.module}`;
    const m = modules.get(key) || { repo: f.repo, module: f.module, features: 0, apis: 0, tables: new Set(), tested: 0, p0: 0, p1: 0, names: [] };
    m.features += 1;
    m.apis += f.apiCount;
    for (const t of f.tables) m.tables.add(t.table);
    if (f.tested) m.tested += 1;
    if (f.criticality.tier === 'P0') m.p0 += 1;
    if (f.criticality.tier === 'P1') m.p1 += 1;
    if (f.titled && m.names.length < 6) m.names.push(f.name);
    modules.set(key, m);
  }
  const moduleList = [...modules.values()]
    .map((m) => ({ ...m, tables: m.tables.size, coveragePct: m.features ? Math.round((m.tested / m.features) * 1000) / 10 : 0 }))
    .sort((a, b) => b.apis - a.apis || String(a.module).localeCompare(String(b.module)));

  // Versioned copies of one controller (e.g. api/v4..v11/User.php) are one regression item with variants.
  /** @type {Map<string, any[]>} */
  const families = new Map();
  for (const f of features.filter((x) => !x.tested && x.criticality.tier !== 'P3')) {
    const list = families.get(f.familyKey) || [];
    list.push(f);
    families.set(f.familyKey, list);
  }
  const regressionQueue = [...families.values()]
    .map((list) => ({ lead: [...list].sort((a, b) => b.criticality.score - a.criticality.score || b.writeApiCount - a.writeApiCount || a.id.localeCompare(b.id))[0], variants: list.map((x) => x.id) }))
    .sort((a, b) => b.lead.criticality.score - a.lead.criticality.score || b.lead.writeApiCount - a.lead.writeApiCount || a.lead.id.localeCompare(b.lead.id))
    .slice(0, 50)
    .map(({ lead: f, variants }, i) => ({
      rank: i + 1,
      featureId: f.id,
      variants: variants.length > 1 ? variants.slice(0, 12) : [],
      name: f.name,
      tier: f.criticality.tier,
      score: f.criticality.score,
      signals: f.criticality.signals,
      suggestedTest: f.views.length > 0 ? 'e2e-ui-flow' : f.writeApiCount > 0 ? 'api-contract-with-db-assertion' : 'api-read-contract',
      entry: f.routes[0] || f.operations[0]?.api || f.controllerFile,
      keyTables: f.writeTables.slice(0, 5).length ? f.writeTables.slice(0, 5) : f.tables.slice(0, 5).map((/** @type {any} */ t) => t.table),
    }));

  /** @type {Record<string, string[]>} */
  const tableGlossary = {};
  for (const f of features) {
    if (!f.titled) continue;
    for (const t of f.tables) {
      const list = tableGlossary[t.table] || (tableGlossary[t.table] = []);
      if (!list.includes(f.name) && list.length < 8) list.push(f.name);
    }
  }

  const byTier = { P0: 0, P1: 0, P2: 0, P3: 0 };
  for (const f of features) byTier[/** @type {'P0'|'P1'|'P2'|'P3'} */ (f.criticality.tier)] += 1;
  const tested = features.filter((f) => f.tested).length;
  const summary = {
    actions:actions.length,
    features: features.length,
    titledFeatures: features.filter((f) => f.titled).length,
    modules: moduleList.length,
    apis: features.reduce((s, f) => s + f.apiCount, 0),
    // Preserve the legacy tested* aliases for consumers of v1. These are static links.
    testedFeatures: tested, linkedFeatures: tested, coverageBasis: 'spec-link',
    featureCoveragePct: features.length ? Math.round((tested / features.length) * 1000) / 10 : 0,
    byTier,
    untestedP0: features.filter((f) => !f.tested && f.criticality.tier === 'P0').length,
    untestedP1: features.filter((f) => !f.tested && f.criticality.tier === 'P1').length,
  };
  const contentFingerprint = crypto.createHash('sha256').update(JSON.stringify([features,actions])).digest('hex');
  return {
    schemaVersion: SCHEMA_VERSIONS.featureMap,
    generatedAt: nowIso,
    contentFingerprint,
    summary,
    modules: moduleList,
    features,
    actions,
    regressionQueue,
    tableGlossary,
  };
}

/** @param {string} s @returns {string} */
const md = (s) => String(s ?? '').replace(/\|/g, '\\|');

/**
 * Renders `knowledge/FEATURE_MAP.md`.
 * @param {any} fm @param {string} [lang]
 */
export function generateFeatureMapMarkdown(fm, lang = 'zh') {
  const zh = lang !== 'en';
  const s = fm.summary;
  const lines = [
    zh ? '# 业务功能地图 (Living Feature Map)' : '# Living Feature Map',
    '',
    zh
      ? `> 每个后端 Controller 视为一个业务功能，名称取自 \`@Api(tags)\` / \`@Tag\` / PHP 类注释；关键度由资金、鉴权/租户、隐私字段、写接口、核心业务表、跨服务与定时任务共享表等信号计算。`
      : '> One backend controller = one business feature. Names come from `@Api(tags)` / `@Tag` / PHP class docblocks; criticality combines money, auth/tenant, PII, write APIs, core tables, cross-service calls and cron-shared tables.',
    '',
    `- **${zh ? '功能' : 'Features'}**: ${s.features} (${zh ? '有业务名' : 'titled'} ${s.titledFeatures}) | **${zh ? '模块' : 'Modules'}**: ${s.modules} | **APIs**: ${s.apis}`,
    `- **${zh ? '有关联用例的功能' : 'Features with linked specs'}** ${s.testedFeatures}/${s.features} (${s.featureCoveragePct}%) | **P0/P1/P2/P3** ${s.byTier.P0}/${s.byTier.P1}/${s.byTier.P2}/${s.byTier.P3} | **${zh ? '未关联用例 P0/P1' : 'Unlinked P0/P1'}** ${s.untestedP0}/${s.untestedP1}`,
    '',
    zh ? '## 1. 模块总览（按 API 数排序，前 40）' : '## 1. Modules (by API count, top 40)',
    '',
    zh ? '| 仓库 | 模块 | 功能数 | API | 表 | P0 | P1 | 用例关联率 | 代表功能 |' : '| Repo | Module | Features | APIs | Tables | P0 | P1 | Spec links | Sample Features |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const m of fm.modules.slice(0, 40)) {
    lines.push(`| ${md(m.repo || '-')} | \`${md(m.module)}\` | ${m.features} | ${m.apis} | ${m.tables} | ${m.p0} | ${m.p1} | ${m.coveragePct}% | ${md(m.names.slice(0, 4).join('、') || '-')} |`);
  }
  lines.push('', zh ? '## 2. 回归测试优先队列（没有关联用例且关键度最高，前 30）' : '## 2. Regression Queue (unlinked, highest criticality, top 30)', '');
  lines.push(zh ? '| # | 等级 | 分数 | 功能 | 建议测试 | 入口 | 关键表 | 信号 |' : '| # | Tier | Score | Feature | Suggested Test | Entry | Key Tables | Signals |', '| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const q of fm.regressionQueue.slice(0, 30)) {
    lines.push(`| ${q.rank} | ${q.tier} | ${q.score} | ${md(q.name)}${q.variants.length ? ` (×${q.variants.length})` : ''} | \`${q.suggestedTest}\` | \`${md(q.entry)}\` | ${q.keyTables.map((/** @type {string} */ t) => `\`${md(t)}\``).join(', ') || '-'} | ${q.signals.join(', ')} |`);
  }
  const p0 = fm.features.filter((/** @type {any} */ f) => f.criticality.tier === 'P0').sort((/** @type {any} */ a, /** @type {any} */ b) => b.criticality.score - a.criticality.score).slice(0, 25);
  lines.push('', zh ? '## 3. P0 关键功能明细（前 25）' : '## 3. P0 Critical Features (top 25)', '');
  for (const f of p0) {
    lines.push(`### ${f.name} (\`${f.id}\`)`, '');
    lines.push(`- controller: \`${f.controllerFile}\` | APIs: ${f.apiCount} (${zh ? '写' : 'write'} ${f.writeApiCount}) | ${zh ? '已关联用例' : 'spec linked'} ${f.tested ? 'yes' : '**no**'} | score: ${f.criticality.score} (${f.criticality.signals.join(', ')})`);
    if (f.tables.length) lines.push(`- tables: ${f.tables.slice(0, 10).map((/** @type {any} */ t) => `\`${t.table}\`${t.role === 'ACTIVITY_SIGNAL_PRIMARY' ? '★' : ''}${t.pii.length ? '🔒' : ''}`).join(', ')}`);
    if (f.views.length) lines.push(`- views: ${f.views.slice(0, 5).map((/** @type {string} */ v) => `\`${v}\``).join(', ')}`);
    const titledOps = f.operations.filter((/** @type {any} */ o) => o.title).slice(0, 8);
    if (titledOps.length) lines.push(`- ${zh ? '操作' : 'operations'}: ${titledOps.map((/** @type {any} */ o) => `${md(o.title)}${o.write ? '✎' : ''}`).join('、')}`);
    lines.push('');
  }
  const gloss = Object.entries(fm.tableGlossary || {}).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).slice(0, 60);
  if (gloss.length) {
    lines.push(zh ? '## 4. 表 → 业务功能词汇表（前 60）' : '## 4. Table → Business Feature Glossary (top 60)', '', zh ? '| 表 | 使用它的业务功能 |' : '| Table | Used By Features |', '| --- | --- |');
    for (const [t, names] of gloss) lines.push(`| \`${md(t)}\` | ${md(names.join('、'))} |`);
    lines.push('');
  }
  return lines.join('\n');
}
