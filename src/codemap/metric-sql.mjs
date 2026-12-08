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

const SQL_DENY_KEYWORDS = new Set([
  // DML/DDL and transaction or session control
  'insert', 'update', 'delete', 'replace', 'merge', 'upsert', 'drop', 'alter', 'create',
  'truncate', 'rename', 'grant', 'revoke', 'call', 'exec', 'execute', 'handler',
  'lock', 'unlock', 'set', 'commit', 'rollback',
  // writes landing anywhere outside the result set
  'into', 'outfile', 'dumpfile', 'load', 'copy', 'procedure', 'for',
  // timing attacks and admin/file functions (MySQL + PostgreSQL)
  'sleep', 'benchmark', 'pg_sleep', 'load_file', 'get_lock', 'release_lock',
  'pg_read_file', 'pg_read_binary_file', 'pg_ls_dir', 'pg_ls_logdir', 'pg_ls_waldir',
  'pg_stat_file', 'pg_reload_conf', 'pg_terminate_backend', 'pg_cancel_backend',
]);

/** @param {string} tok lowercased bare word @returns {boolean} */
const isDeniedKeyword = (tok) => SQL_DENY_KEYWORDS.has(tok) || tok === 'dblink' || tok.startsWith('dblink_');

/**
 * Tokenizes conservative MySQL-style drafts. Ambiguous quoting and executable comments are rejected.
 * @param {string} sql
 * @returns {Array<{ t: 'word' | 'quoted' | 'punct', v: string }> | null}
 */
function tokenizeSql(sql) {
  /** @type {Array<{ t: 'word' | 'quoted' | 'punct', v: string }>} */
  const tokens = [];
  const n = sql.length;
  const wordRe = /[A-Za-z0-9_$]+/y;
  let i = 0;
  while (i < n) {
    const c = sql[i];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '\f' || c === '\v') { i++; continue; }
    if (c === '-' && sql[i + 1] === '-' && (i + 2 === n || /\s/.test(sql[i + 2]))) {
      i += 2;
      while (i < n && sql[i] !== '\r' && sql[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && sql[i + 1] === '*') {
      if (/^[!+]|^[mM]!/.test(sql.slice(i + 2, i + 4))) return null;
      const end = sql.indexOf('*/', i + 2);
      const nested = sql.indexOf('/*', i + 2);
      if (end === -1 || (nested !== -1 && nested < end)) return null;
      i = end + 2;
      continue;
    }
    if (c === '#' || c === '$' || c === '\\' || c === '@' || c === '\0') return null;
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      let j = i + 1;
      let closed = false;
      while (j < n) {
        const d = sql[j];
        if (d === '\\' || d === '\0') return null;
        if (d === q) {
          if (sql[j + 1] === q) { j += 2; continue; }
          closed = true;
          j++;
          break;
        }
        j++;
      }
      if (!closed) return null;
      tokens.push({ t: 'quoted', v: '' });
      i = j;
      continue;
    }
    wordRe.lastIndex = i;
    const word = wordRe.exec(sql)?.[0];
    if (word) {
      tokens.push({ t: 'word', v: word.toLowerCase() });
      i += word.length;
      continue;
    }
    tokens.push({ t: 'punct', v: c });
    i++;
  }
  return tokens;
}

/**
 * Screens a single SELECT/WITH draft for obvious write and unsafe constructs.
 * Database permissions and query limits must be enforced by the execution environment.
 * @param {string} sql
 * @returns {boolean}
 */
export function isReadOnlySelectSql(sql) {
  const tokens = tokenizeSql(String(sql || ''));
  if (!tokens || tokens.length === 0) return false;
  const semi = tokens.findIndex((tk) => tk.t === 'punct' && tk.v === ';');
  if (semi !== -1 && semi !== tokens.length - 1) return false;
  const body = semi === -1 ? tokens : tokens.slice(0, semi);
  let k = 0;
  while (body[k]?.t === 'punct' && body[k]?.v === '(') k++;
  const first = body[k];
  if (!first || first.t !== 'word' || (first.v !== 'select' && first.v !== 'with')) return false;
  for (const tk of body) {
    if (tk.t === 'word' && isDeniedKeyword(tk.v)) return false;
  }
  return true;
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
