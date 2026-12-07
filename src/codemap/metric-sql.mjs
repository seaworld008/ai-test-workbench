// @ts-check

/**
 * SQL building blocks for the Metrics Cookbook: identifier quoting, the read-only guard, column
 * picking, epoch/datetime time predicates, soft-delete/actor filters, perf warnings, and source selection.
 */


export const CREATE_COLS = ['create_time', 'created_at', 'createtime', 'gmt_create', 'add_time', 'addtime', 'reg_time', 'register_time', 'regtime', 'join_time', 'jointime', 'created', 'create_date'];
export const EVENT_COLS = [
  'pay_time', 'paytime', 'check_in_time', 'checkin_time', 'sign_time', 'signtime', 'login_time', 'logintime',
  'last_login_time', 'operate_time', 'borrow_time', 'submit_time', 'apply_time', 'order_time', 'use_time',
  ...CREATE_COLS,
];
export const NAME_COLS = ['name', 'tenant_name', 'school_name', 'org_name', 'company_name', 'title', 'nickname'];
export const AMOUNT_COL_RE = /^(?:(?:actually|actual|real|pay|paid|total|order)_?(?:amount|fee|price|money)|amount|total_fee|money)$/i;
export const USER_TABLE_RE = /(?:^|_)(?:users?|members?|students?|customers?|accounts?)(?:_(?:info|base|tenant|main|account))?$/i;
export const USER_TABLE_NOISE_RE = /(?:_log|_logs|_role|_roles|_dept|_post|_token|_session|_oauth|_social|_bind|_relation|_stats?|_record|_tag|_group|_label|_excel|_import|_campus|_classes?|_allow\w*)(?:_|$)/i;
/** Canonical identity tables (`user`, `bmxt_user`, `user_info`, `user_tenant`, `members`) outrank join tables like `teach_classes_user`. */
export const USER_CANONICAL_RE = /^(?:[a-z0-9]+_)?(?:users?|members?|customers?|accounts?|user_(?:info|base|tenant|main|account))$/i;
export const ORDER_TABLE_RE = /(?:^|_)orders?$/i;
export const ORDER_TABLE_NOISE_RE = /(?:_log|_item|_items|_detail|_details|_stats?|_snapshot|_refund|_record|_invoice)(?:_|$)/i;
export const SAFE_IDENT_RE = /^[A-Za-z0-9_$]+$/;
export const YEAR_SHARD_RE = /(?:_sharding_|_)(20\d{2})$/;
export const MAX_ACTIVITY_SOURCES = 12;
export const BIG_TABLE_ROWS = 1_000_000;

/** @param {unknown} v @returns {string} */
export const lc = (v) => String(v ?? '').trim().toLowerCase();

/** @param {string} name @returns {string | null} */
export function qi(name) {
  return SAFE_IDENT_RE.test(String(name || '')) ? `\`${name}\`` : null;
}

/** @param {any} e @returns {string | null} */
export function qualifiedTable(e) {
  const t = qi(e.table);
  if (!t) return null;
  if (!e.inSchemaSnapshot) return t;
  const s = qi(e.schema);
  return s ? `${s}.${t}` : t;
}

/** @param {string} v @returns {string} */
export function sqlString(v) {
  return `'${String(v).replace(/\\/g, '').replace(/'/g, "''")}'`;
}

/**
 * Returns true only for a single read-only `SELECT`/`WITH` statement (string literals and comments
 * are masked before keyword checks so `update_time` or `'%Y-01-01'` never trip the guard).
 * @param {string} sql
 * @returns {boolean}
 */
export function isReadOnlySelectSql(sql) {
  const masked = String(sql || '')
    .replace(/'(?:[^'\\]|\\.|'')*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/--[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\//g, ' ')
    .trim()
    .replace(/;\s*$/, '');
  if (!masked || masked.includes(';')) return false;
  if (!/^(?:select|with)\b/i.test(masked) && !/^\(\s*select\b/i.test(masked)) return false;
  return !/\b(?:insert|update|delete|replace|merge|upsert|drop|alter|create|truncate|rename|grant|revoke|call|exec|execute|load|handler|lock|unlock|set|commit|rollback|sleep|benchmark|outfile|dumpfile|into|pg_sleep|copy)\b/i.test(masked);
}

/** @param {any} e @returns {Map<string, { name: string, type: string, comment: string }>} */
export function columnIndex(e) {
  /** @type {Map<string, any>} */
  const m = new Map();
  for (const c of e.columns || []) m.set(lc(c.name), c);
  // Schema-backed tables are authoritative: code-only time columns (ORM fields, traits) may not exist in the DB.
  if (e.inSchemaSnapshot && m.size > 0) return m;
  for (const tc of e.timeColumns || []) if (!m.has(lc(tc))) m.set(lc(tc), { name: tc, type: '', comment: '' });
  return m;
}


/** @param {Map<string, any>} cols @param {string[]} candidates @returns {{ name: string, type: string } | null} */
export function pickColumn(cols, candidates) {
  for (const c of candidates) {
    const hit = cols.get(c);
    if (hit && SAFE_IDENT_RE.test(hit.name)) return hit;
  }
  return null;
}

/** @param {{ type?: string }} col @returns {boolean} */
export function isIntegerEpoch(col) {
  return /\b(?:tiny|small|medium|big)?int(?:eger)?\b/i.test(String(col?.type || ''));
}

/**
 * Builds time predicates/projections for native datetime or integer unix-epoch columns (FastAdmin style).
 * @param {string} alias @param {{ name: string, type?: string }} col
 */
export function timeOps(alias, col) {
  const ref = `${alias}.${qi(col.name)}`;
  if (isIntegerEpoch(col)) {
    return {
      ref,
      epoch: true,
      sinceDays: `${ref} >= UNIX_TIMESTAMP(NOW() - INTERVAL {{days}} DAY)`,
      sinceYearStart: `${ref} >= UNIX_TIMESTAMP(DATE_FORMAT(NOW(), '%Y-01-01'))`,
      present: `${ref} > 0`,
      maxAsDatetime: `FROM_UNIXTIME(MAX(${ref}))`,
    };
  }
  return {
    ref,
    epoch: false,
    sinceDays: `${ref} >= NOW() - INTERVAL {{days}} DAY`,
    sinceYearStart: `${ref} >= DATE_FORMAT(NOW(), '%Y-01-01')`,
    present: `${ref} IS NOT NULL`,
    maxAsDatetime: `MAX(${ref})`,
  };
}

/** @param {any} e @param {string} alias @param {Map<string, any>} cols @param {any[]} excludedActors */
export function baseFilters(e, alias, cols, excludedActors) {
  /** @type {string[]} */
  const where = [];
  /** @type {string[]} */
  const applied = [];
  const sd = e.softDeleteColumn && SAFE_IDENT_RE.test(e.softDeleteColumn) && (!e.inSchemaSnapshot || cols.has(lc(e.softDeleteColumn))) ? e.softDeleteColumn : null;
  if (sd) {
    if (/delete_?time|deleted_?at/i.test(sd)) where.push(`${alias}.${qi(sd)} IS NULL`);
    else where.push(`${alias}.${qi(sd)} = 0`);
    applied.push(`soft-delete:${sd}`);
  }
  /** @type {Map<string, string[]>} */
  const actorsByField = new Map();
  for (const a of excludedActors || []) {
    const f = lc(a.filterField);
    if (!f || !cols.has(f) || !a.name) continue;
    const list = actorsByField.get(f) || [];
    list.push(String(a.name));
    actorsByField.set(f, list);
  }
  for (const [f, names] of actorsByField) {
    const real = cols.get(f).name;
    where.push(`${alias}.${qi(real)} NOT IN (${names.slice(0, 50).map(sqlString).join(', ')})`);
    applied.push(`excluded-actors:${real}(${names.length})`);
  }
  return { where, applied };
}

/** @param {any} e @param {{ name: string }} timeCol @returns {string[]} */
export function perfWarnings(e, timeCol) {
  /** @type {string[]} */
  const out = [];
  const rows = Number(e.tableRows || 0);
  if (rows < BIG_TABLE_ROWS || !timeCol || !e.inSchemaSnapshot) return out;
  // A range filter only uses an index whose leading column is the time column; atlases built before
  // indexLeadColumns existed fall back to "appears in any index".
  const lead = Array.isArray(e.indexLeadColumns) ? e.indexLeadColumns : e.indexedColumns;
  const hasIndexMeta = (e.indexedColumns || []).length > 0 || (e.primaryKey || []).length > 0;
  const n = rows.toLocaleString('en-US');
  if (!hasIndexMeta) {
    out.push(`PERF: ${e.schema}.${e.table} has ~${n} rows and the schema snapshot has no index metadata for it; assume the '${timeCol.name}' filter scans the whole table and run on a read replica off-peak.`);
  } else if (!new Set((lead || []).map(lc)).has(lc(timeCol.name))) {
    out.push(`PERF: ${e.schema}.${e.table} has ~${n} rows and '${timeCol.name}' leads no index, so the time filter scans the whole table; run on a read replica off-peak or slice by primary key ranges.`);
  }
  return out;
}

/** @param {string[]} where @returns {string} */
export const whereClause = (where) => (where.length ? ` WHERE ${where.join(' AND ')}` : '');

/** @param {any} e @returns {string} */
export const baseName = (e) => String(e.shardingBase || e.table || '');

const AMOUNT_RANK = [/^(?:actually|actual|real|paid|pay)_?(?:amount|fee|price|money)$/i, /^(?:total|order)_?(?:amount|fee|price|money)$|^total_fee$/i, /^amount$/i, /^money$/i];

/**
 * Prefers the money actually paid (`actually_amount`, `pay_amount`) over list prices (`amount`).
 * @param {Map<string, any>} cols @returns {{ name: string } | null}
 */
export function pickAmountColumn(cols) {
  const all = [...cols.values()].filter((c) => AMOUNT_COL_RE.test(c.name) && SAFE_IDENT_RE.test(c.name));
  for (const re of AMOUNT_RANK) {
    const hit = all.find((c) => re.test(c.name));
    if (hit) return hit;
  }
  return all[0] || null;
}

/**
 * Parses `code=label` pairs from a column comment such as `状态:-3=管理员取消,-2=用户取消,3=报名完成`
 * (tolerating missing separators like `取消-2=用户取消`).
 * @param {string} comment @returns {{ code: string, label: string }[]}
 */
export function parseEnumComment(comment) {
  /** @type {{ code: string, label: string }[]} */
  const out = [];
  const re = /(-?\d+)\s*[=：:]\s*(.+?)(?=[,，;；、|/\s]|-?\d+\s*[=：:]|$)/g;
  for (const m of String(comment || '').matchAll(re)) out.push({ code: m[1], label: m[2].trim() });
  return out;
}

const SUCCESS_LABEL_RE = /完成|成功|已支付|已付款|已缴费|已付|\bpaid\b|success|succeeded|complete|finished/i;
const NOT_SUCCESS_LABEL_RE = /退|取消|失败|待|未|申请|中$|refund|cancel|fail|pending|unpaid|not\b/i;

/**
 * Derives "completed/paid" status codes for money metrics from the status column comment or a
 * matching code enum; list prices of cancelled, failed, or refunded orders otherwise inflate totals.
 * @param {any} e @param {Map<string, any>} cols @param {string} alias @param {any} [atlas]
 * @returns {{ where: string, applied: string, labels: string } | null}
 */
export function successStatusFilter(e, cols, alias, atlas) {
  const col = pickColumn(cols, ['status', 'order_status', 'pay_status', 'state']);
  if (!col) return null;
  let entries = parseEnumComment(/** @type {any} */ (col).comment);
  if (entries.length === 0) {
    const dict = lc(`${baseName(e)}_${col.name}`);
    const en = (atlas?.enums || []).find((/** @type {any} */ x) => x.system === e.system && lc(x.dictType) === dict);
    entries = (en?.entries || []).map((/** @type {any} */ x) => ({ code: String(x.code), label: String(x.label || x.name || '') }));
  }
  const ok = entries.filter((x) => /^-?\d+$/.test(x.code) && SUCCESS_LABEL_RE.test(x.label) && !NOT_SUCCESS_LABEL_RE.test(x.label));
  if (ok.length === 0) return null;
  const codes = [...new Set(ok.map((x) => x.code))];
  const labels = ok.map((x) => `${x.code}=${x.label}`).join(', ');
  return { where: `${alias}.${qi(col.name)} IN (${codes.join(', ')})`, applied: `success-status:${col.name} IN (${codes.join(',')})`, labels };
}

/** @param {any[]} entities @returns {string | null} */
export function dominantTenantKey(entities) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const e of entities) {
    if (e.tenantKey && SAFE_IDENT_RE.test(e.tenantKey)) counts.set(e.tenantKey, (counts.get(e.tenantKey) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] || null;
}

/** @param {any[]} entities @param {string | null} tenantKey */
export function detectTenantMaster(entities, tenantKey) {
  if (!tenantKey) return null;
  const stem = lc(tenantKey).replace(/_id$/, '');
  if (!stem) return null;
  const re = new RegExp(`(?:^|_)${stem.replace(/[^a-z0-9_]/g, '')}s?$`, 'i');
  const candidates = entities
    .filter((e) => re.test(e.table) && !e.shardingBase && e.operationalRole !== 'ARCHIVE_OR_BACKUP' && qi(e.table))
    .map((e) => {
      const cols = columnIndex(e);
      let score = 0;
      if (!cols.has(lc(tenantKey))) score += 4;
      if (pickColumn(cols, NAME_COLS)) score += 3;
      if (e.inSchemaSnapshot) score += 2;
      if (cols.has('status')) score += 1;
      score -= e.table.length / 100;
      return { e, cols, score };
    })
    .sort((a, b) => b.score - a.score || a.e.id.localeCompare(b.e.id));
  return candidates[0] || null;
}

/**
 * Picks activity sources: primary-signal tenant tables with a trustworthy event/creation column.
 * Year-sharded families keep only the current-year shard; `update_time`-style columns are never used.
 * @param {any[]} entities @param {string} tenantKey @param {number} currentYear
 */
export function selectActivitySources(entities, tenantKey, currentYear) {
  /** @type {Map<string, any[]>} */
  const families = new Map();
  for (const e of entities) {
    if (e.operationalRole !== 'ACTIVITY_SIGNAL_PRIMARY' || lc(e.tenantKey) !== lc(tenantKey) || !qualifiedTable(e)) continue;
    const cols = columnIndex(e);
    const timeCol = pickColumn(cols, EVENT_COLS);
    if (!timeCol || !cols.has(lc(tenantKey))) continue;
    const key = `${lc(e.schema)}|${lc(baseName(e))}`;
    const list = families.get(key) || [];
    list.push({ e, cols, timeCol });
    families.set(key, list);
  }
  const picked = [];
  for (const members of families.values()) {
    if (members.length === 1) { picked.push(members[0]); continue; }
    const yearly = members.filter((m) => YEAR_SHARD_RE.test(m.e.table));
    if (yearly.length > 0) {
      const cur = yearly.find((m) => Number(m.e.table.match(YEAR_SHARD_RE)?.[1]) === currentYear)
        || yearly.filter((m) => Number(m.e.table.match(YEAR_SHARD_RE)?.[1]) <= currentYear).sort((a, b) => b.e.table.localeCompare(a.e.table))[0];
      if (cur) picked.push({ ...cur, shardNote: `${members.length} shards; using ${cur.e.table} (add older shards for windows crossing year boundaries)` });
    } else {
      for (const m of members.slice(0, 6)) picked.push({ ...m, shardNote: `hash shard ${m.e.table} of ${members.length}` });
    }
  }
  const anyBacked = picked.some((m) => m.e.inSchemaSnapshot);
  return picked
    .filter((m) => !anyBacked || m.e.inSchemaSnapshot)
    .map((m) => ({ ...m, rank: Number(m.e.tableRows || 0) + (m.e.cronWrittenBy?.length ? -1 : 0) }))
    .sort((a, b) => b.rank - a.rank || a.e.id.localeCompare(b.e.id))
    .slice(0, MAX_ACTIVITY_SOURCES);
}

/** @param {any} atlas @param {string} system @returns {string[]} */
export function relevantEnumCaveats(atlas, system) {
  const out = new Set();
  for (const c of atlas?.semanticLayer?.caveats || []) {
    if (String(c.id || '').startsWith('enum-') && /status/i.test(String(c.title || ''))) out.add(`${c.title}: ${c.description}`);
  }
  for (const en of atlas?.enums || []) {
    if (en.system === system && /status/i.test(en.name) && (en.caveats || []).length) out.add(`${en.name}: ${en.caveats[0]}`);
  }
  return [...out].slice(0, 4);
}

/**
 * @typedef {{
 *   id: string, system: string, intent: { entity: string, measure: string },
 *   title: { zh: string, en: string }, sqlTemplate: string, defaultWindowDays: number | null,
 *   tables: string[], filtersApplied: string[], caveats: string[], warnings: string[],
 *   confidence: 'high' | 'medium' | 'low', needsReview: boolean, source: 'auto' | 'semantic-rules'
 * }} MetricRecipe
 */

/** @param {MetricRecipe} r @param {number | null} [days] @returns {string} */
export function renderRecipeSql(r, days = null) {
  const d = Math.max(1, Math.min(3650, Math.round(Number(days ?? r.defaultWindowDays ?? 30)) || 30));
  return r.sqlTemplate.replace(/\{\{days\}\}/g, String(d));
}
