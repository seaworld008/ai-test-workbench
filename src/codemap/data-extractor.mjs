// @ts-check
import path from 'node:path';
import { redactSecrets } from '../core/redact.mjs';
import { sanitizeUntrustedCodeMetadata } from '../mcp-hub/auditor.mjs';

const TIME_COL_RE = /(?:(?:^|_)(?:time|date|at|timestamp)|^(?:create|update|delete|add|reg|register|login|pay|sign|check|start|end)time)$/i;
const FK_COL_RE = /(?:_id|^uid$|^openid$|^unionid$)$/i;

const CRON_SCHEMA_RE = /(?:^|_)(?:batch|job|canal|liteflow)$/i;
const CRON_TABLE_PATTERNS = [
  /_stats_detail/i,
  /_attend_class_stats/i,
  /_student_age_stats/i,
  /_data_stats_record$/i,
  /_data_statistics$/i,
  /_stat_(?:daily|hourly|monthly|weekly)$/i,
  /^system_job/i,
  /^onlineclass_study_(?:day|week|month|total)_(?:count|time)$/i,
  /^onlineclass_cloud_resource_count$/i,
  /^export_error_log$/i,
  /^meta_(?:history|snapshot)$/i,
  /^(?:batch|xxl_job|lite|act|flw)_/i,
  /_sync_log$/i,
];
const ARCHIVE_TABLE_RE = /(?:_bak$|_\d{10,13}$|^test_|_test$)/i;
const PRIMARY_ACTIVITY_NAME_RE =
  /(?:login_log|operate_log|admin_log|sms_log|export_record|_apply_order|_order$|_order_record|return_order|return_money|wechat_payment|fund_flow|invoice_main|check_in_log|check_in_repair|class_sign|teacher_class_sign|teaching_log|course_comment|survey_submit|leave$|leaver$|activity_apply|moments_publish|user_tenant|user_student|user_teacher|user_staff|bmxt_user|bmxt_teacher|bmxt_classes|onlineclass_order|study_record|venue_use_log|venue_booking|borrow_record|door_record|card_record|seewo_record|notice_record|user_problem|leaver_message|bpm_process_instance)/i;

/** @param {unknown} raw @param {number} [maxLen] @returns {string} */
function cleanMeta(raw, maxLen = 220) {
  const s = sanitizeUntrustedCodeMetadata(redactSecrets(String(raw ?? ''))).replace(/\s+/g, ' ').trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

/** @param {string} name @returns {string} */
export function toSnakeCase(name) {
  return String(name || '')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase();
}

/** @param {string} raw @returns {string} */
function cleanJavadoc(raw) {
  return cleanMeta(
    String(raw || '')
      .replace(/^\/\*\*?|\*\/$/g, '')
      .replace(/^\s*\*\s?/gm, ' ')
      .replace(/@[a-zA-Z]+\b[^\n]*/g, ' '),
    200
  );
}

/** @param {string} table @returns {string | null} */
export function extractShardingBase(table) {
  const m = String(table || '').match(/^(.+?)(?:_sharding_\w+|_20\d{2}(?:\d{2,4})?)$/i);
  return m ? m[1] : null;
}

/**
 * Infers static JPA/MyBatis Java entity schema details, Javadoc comments, tenant/soft-delete keys, and time/FK hints.
 * @param {string} relFile
 * @param {string} text
 */
export function extractJavaEntityDetails(relFile, text) {
  if (!/@(?:TableName|Table|Entity)\b/.test(text)) return [];
  const pkgM = text.match(/^\s*package\s+([a-zA-Z0-9_.]+)\s*;/m);
  const pkg = pkgM ? pkgM[1] : '';
  const dsM = text.match(/@DS\s*\(\s*["']([^"']+)["']\s*\)/);
  const dataSource = dsM ? cleanMeta(dsM[1], 80) : '';
  const clsM = text.match(/(?:\/\*\*([\s\S]*?)\*\/\s*)?(?:@[A-Za-z0-9_.$]+(?:\([^)]*\))?\s*)*\bpublic\s+class\s+([A-Za-z0-9_$]+)(?:\s+extends\s+([A-Za-z0-9_$]+))?/);
  const classDoc = clsM?.[1] ? cleanJavadoc(clsM[1]) : '';
  const className = clsM?.[2] || path.basename(relFile).replace(/\.(java|kt)$/i, '');
  const extendsType = clsM?.[3] || '';

  const tables = [];
  for (const tm of text.matchAll(/@(?:TableName|Table)\s*\(([^)]*)\)/g)) {
    const args = tm[1];
    const nameM = args.match(/\b(?:value|name)\s*=\s*["']([a-zA-Z0-9_.]+)["']/) || args.match(/^\s*["']([a-zA-Z0-9_.]+)["']/);
    if (nameM) tables.push(nameM[1]);
  }
  if (tables.length === 0) return [];

  /** @type {Array<{ name: string, type: string, comment: string, isPrimary?: boolean }>} */
  const columns = [];
  const timeColumns = new Set();
  const foreignKeyHints = new Set();
  let softDeleteColumn = /TenantBaseDO|BaseDO/.test(extendsType) || /@TableLogic\b/.test(text) ? 'deleted' : null;
  let tenantKey = extendsType === 'TenantBaseDO' ? 'tenant_id' : null;

  const fieldRe = /(?:\/\*\*([\s\S]*?)\*\/\s*)?((?:@[A-Za-z0-9_.$]+(?:\([^)]*\))?\s*)*)\bprivate\s+(?!static\b|final\b)([A-Za-z0-9_$.<>?,\s[\]]+?)\s+([a-zA-Z_$][A-Za-z0-9_$]*)\s*;/g;
  for (const fm of text.matchAll(fieldRe)) {
    const fName = fm[4];
    const anns = fm[2] || '';
    if (/\bexist\s*=\s*false\b/.test(anns)) continue;
    const tfM = anns.match(/@TableField\s*\(\s*(?:value\s*=\s*)?["']([a-zA-Z0-9_]+)["']/);
    const colName = tfM ? tfM[1] : toSnakeCase(fName);
    const fDoc = fm[1] ? cleanJavadoc(fm[1]) : '';
    const fType = cleanMeta(fm[3], 60);
    const isPk = /@TableId\b/.test(anns) || colName === 'id';
    if (/@TableLogic\b/.test(anns) || colName === 'deleted' || colName === 'is_deleted') softDeleteColumn = colName;
    if (colName === 'tenant_id') tenantKey = 'tenant_id';
    else if (!tenantKey && colName === 'school_id') tenantKey = 'school_id';
    if (TIME_COL_RE.test(colName) || /Date|LocalDateTime|LocalDate|Instant|Timestamp/.test(fType)) timeColumns.add(colName);
    if (FK_COL_RE.test(colName) && colName !== 'id') foreignKeyHints.add(colName);
    columns.push({ name: colName, type: fType, comment: fDoc, ...(isPk ? { isPrimary: true } : {}) });
  }
  if (/TenantBaseDO/.test(extendsType)) tenantKey = 'tenant_id';

  return tables.map((table) => ({
    table,
    file: relFile,
    source: 'jpa/mybatis',
    system: 'JAVA',
    packageName: pkg,
    className,
    dataSource,
    comment: classDoc,
    tenantKey,
    softDeleteColumn,
    timeColumns: [...timeColumns],
    foreignKeyHints: [...foreignKeyHints],
    columns: columns.slice(0, 80),
    shardingBase: extractShardingBase(table),
  }));
}

/**
 * Extracts Java business status/type enums (`_0(0, "...")`, `DICT_TYPE = "..."`) and detects inverted 0=disabled/1=enabled traps.
 * @param {string} relFile
 * @param {string} text
 */
export function extractJavaEnumDetails(relFile, text) {
  const enumM = text.match(/(?:\/\*\*([\s\S]*?)\*\/\s*)?(?:@[A-Za-z0-9_.$]+(?:\([^)]*\))?\s*)*\bpublic\s+enum\s+([A-Za-z0-9_$]+)[^{]*\{([\s\S]*?)(?:;|\})/);
  if (!enumM) return [];
  const doc = enumM[1] ? cleanJavadoc(enumM[1]) : '';
  const name = enumM[2];
  const dictM = text.match(/\bDICT_TYPE\s*=\s*["']([^"']+)["']/);
  const dictType = dictM ? cleanMeta(dictM[1], 80) : toSnakeCase(name);

  /** @type {Array<{ code: string, name: string, label: string }>} */
  const entries = [];
  for (const cm of enumM[3].matchAll(/(?:\/\*\*([\s\S]*?)\*\/\s*)?\b([A-Z_][A-Z0-9_]*)\s*\(([^)]*)\)/g)) {
    const rawArgs = cm[3].split(',').map((s) => s.trim());
    const code = cleanMeta((rawArgs[0] || cm[2]).replace(/^["']|["']$/g, ''), 60);
    const argLabel = rawArgs[1] ? cleanMeta(rawArgs[1].replace(/^["']|["']$/g, ''), 100) : '';
    const docLabel = cm[1] ? cleanJavadoc(cm[1]) : '';
    entries.push({ code, name: cm[2], label: argLabel || docLabel || cm[2] });
  }
  if (entries.length === 0) return [];

  const caveats = [];
  const e0 = entries.find((e) => e.code === '0');
  const e1 = entries.find((e) => e.code === '1');
  if (e0 && e1 && /(关闭|禁用|停用|disabled|off|closed|inactive)/i.test(e0.label) && /(开启|启用|正常|enabled|on|open|active)/i.test(e1.label)) {
    caveats.push(`INVERTED_STATUS_TRAP: 0=${e0.label}, 1=${e1.label} (do not assume 0=enabled)`);
  }

  return [{ name, dictType, system: 'JAVA', file: relFile, comment: doc, entries, caveats }];
}

/** Mask SQL quotes and comments without changing offsets. Only the code mask is
 * used for structural punctuation; the source keeps quoted names and values.
 * @param {string} text
 */
function maskSqlDdl(text) {
  const source = text.split('');
  const code = source.slice();
  for (let i = 0; i < text.length;) {
    const start = i;
    const ch = text[i++];
    const next = text[i];
    let comment = false;
    if (ch === "'" || ch === '"' || ch === '`') {
      while (i < text.length) {
        const c = text[i++];
        if (c === '\\') { i = Math.min(text.length, i + 1); continue; }
        if (c !== ch) continue;
        if (text[i] !== ch) break;
        i += 1;
      }
    } else if (ch === '#' || (ch === '-' && next === '-')) {
      comment = true;
      while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i += 1;
    } else if (ch === '/' && next === '*') {
      comment = true;
      const end = text.indexOf('*/', i + 1);
      i = end < 0 ? text.length : end + 2;
    } else {
      continue;
    }
    for (let j = start; j < i; j += 1) {
      if (text[j] === '\n' || text[j] === '\r') continue;
      code[j] = ' ';
      if (comment) source[j] = ' ';
    }
  }
  return { code: code.join(''), source: source.join('') };
}

/** @param {string} code @param {number} open */
function closingSqlParen(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === '(') depth += 1;
    else if (code[i] === ')' && --depth === 0) return i;
    else if (code[i] === ';') return -1;
  }
  return -1;
}

/**
 * Extracts SQL `CREATE TABLE` DDL entities, columns, comments, and `FOREIGN KEY` constraints.
 * @param {string} relFile
 * @param {string} text
 */
export function extractSqlDdlDetails(relFile, text) {
  /** @type {any[]} */
  const dataEntities = [];
  /** @type {Array<{ fromTable: string, toTable: string, foreignKey: string, type: string, file: string }>} */
  const relations = [];

  const { code, source } = maskSqlDdl(text);
  const candidate = /\bCREATE\s+TABLE\b/gi;
  const header = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[`"']?([a-zA-Z0-9_]+)[`"']?\.)?[`"']?([a-zA-Z0-9_]+)[`"']?\s*\(/iy;
  let match;
  while ((match = candidate.exec(code)) !== null) {
    header.lastIndex = match.index;
    const m = header.exec(source);
    if (!m) continue;
    const open = header.lastIndex - 1;
    const close = closingSqlParen(code, open);
    if (close < 0) continue;
    const semicolon = code.indexOf(';', close + 1);
    const tail = source.slice(close + 1, semicolon < 0 ? code.length : semicolon);
    candidate.lastIndex = close + 1;
    const schema = m[1] || '';
    const table = m[2];
    /** @type {string[]} */
    const definitions = [];
    let start = open + 1;
    let depth = 0;
    for (let i = start; i < close; i += 1) {
      if (code[i] === '(') depth += 1;
      else if (code[i] === ')') depth -= 1;
      else if (code[i] === ',' && depth === 0) {
        definitions.push(source.slice(start, i));
        start = i + 1;
      }
    }
    definitions.push(source.slice(start, close));
    const tblCommentM = tail.match(/\bCOMMENT\s*=?\s*['"]([^'"]*)['"]/i);
    const comment = tblCommentM ? cleanMeta(tblCommentM[1], 200) : '';

    const columns = [];
    const timeColumns = [];
    const foreignKeyHints = [];
    let tenantKey = null;
    let softDeleteColumn = null;

    for (const line of definitions) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const fkM = trimmed.match(/FOREIGN\s+KEY\s*\([`"']?([a-zA-Z0-9_]+)[`"']?\)\s*REFERENCES\s+(?:[`"']?[a-zA-Z0-9_]+[`"']?\.)?[`"']?([a-zA-Z0-9_]+)[`"']?/i);
      if (fkM) {
        relations.push({ fromTable: table, toTable: fkM[2], foreignKey: fkM[1], type: 'FOREIGN_KEY', file: relFile });
        foreignKeyHints.push(fkM[1]);
        continue;
      }
      if (/^(?:PRIMARY|UNIQUE|KEY|INDEX|CONSTRAINT|FULLTEXT|SPATIAL|CHECK)\b/i.test(trimmed)) continue;
      const colM = trimmed.match(/^[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?\s+([a-zA-Z0-9_]+)/i);
      if (colM) {
        const cName = colM[1];
        const typeStart = colM[0].length - colM[2].length;
        let typeEnd = colM[0].length;
        const param = /^\s*\(/.exec(trimmed.slice(typeEnd));
        if (param) {
          typeEnd = closingSqlParen(maskSqlDdl(trimmed).code, typeEnd + param[0].length - 1) + 1;
          if (typeEnd === 0) continue;
        }
        typeEnd += /^\s+UNSIGNED\b/i.exec(trimmed.slice(typeEnd))?.[0].length || 0;
        const cComM = trimmed.match(/\bCOMMENT\s+['"]([^'"]*)['"]/i);
        columns.push({ name: cName, type: cleanMeta(trimmed.slice(typeStart, typeEnd), 40), comment: cComM ? cleanMeta(cComM[1], 120) : '' });
        const inlineFk = trimmed.match(/\bREFERENCES\s+(?:[`"']?[a-zA-Z0-9_]+[`"']?\.)?[`"']?([a-zA-Z0-9_]+)[`"']?/i);
        if (inlineFk) {
          relations.push({ fromTable: table, toTable: inlineFk[1], foreignKey: cName, type: 'FOREIGN_KEY', file: relFile });
          foreignKeyHints.push(cName);
        }
        if (cName === 'tenant_id' || cName === 'school_id') tenantKey = cName;
        if (cName === 'deleted' || cName === 'is_deleted' || cName === 'delete_time') softDeleteColumn = cName;
        if (TIME_COL_RE.test(cName)) timeColumns.push(cName);
        if (FK_COL_RE.test(cName) && cName !== 'id') foreignKeyHints.push(cName);
      }
    }

    dataEntities.push({
      table,
      schema,
      file: relFile,
      source: 'sql',
      className: '',
      comment,
      tenantKey,
      softDeleteColumn,
      timeColumns,
      foreignKeyHints: [...new Set(foreignKeyHints)],
      columns: columns.slice(0, 80),
      shardingBase: extractShardingBase(table),
    });
  }
  return { dataEntities, relations };
}

/**
 * Extracts Spring `@Scheduled` and `@XxlJob` job-to-table writer clues so cron-written tables are flagged.
 * @param {string} relFile
 * @param {string} text
 */
export function extractScheduledAnnotations(relFile, text) {
  if (!/@Scheduled\b|@XxlJob\b/.test(text)) return [];
  const clsM = text.match(/\bclass\s+([A-Za-z0-9_$]+)/);
  const className = clsM ? clsM[1] : path.basename(relFile).replace(/\.[a-z0-9]+$/i, '');
  const mapperTypes = [...text.matchAll(/\b([A-Z][A-Za-z0-9_$]*(?:Mapper|Repository|Dao))\b/g)].map((m) => m[1]);
  const jobNames = [...text.matchAll(/@XxlJob\s*\(\s*["']([^"']+)["']/g)].map((m) => cleanMeta(m[1], 80));
  const cronExprs = [...text.matchAll(/@Scheduled\s*\(([^)]*)\)/g)].map((m) => cleanMeta(m[1], 80));
  return [{ file: relFile, className, mapperTypes: [...new Set(mapperTypes)], jobNames, cronExprs }];
}

/**
 * @typedef {{ name: string, type: string, comment: string, isPrimary?: boolean }} ExtractedColumnMeta
 * @typedef {{
 *   table: string, schema?: string, file: string, source: string, system?: string,
 *   packageName?: string, className?: string, dataSource?: string, comment?: string,
 *   tenantKey?: string | null, softDeleteColumn?: string | null, timeColumns?: string[],
 *   foreignKeyHints?: string[], columns?: ExtractedColumnMeta[], shardingBase?: string | null
 * }} ExtractedDataEntity
 * @typedef {{ fromTable: string, toTable: string, toModel?: string, foreignKey: string, type: string, file: string }} ExtractedRelation
 * @typedef {{ name: string, dictType: string, system: string, file: string, comment: string, entries: Array<{ code: string, name: string, label: string }>, caveats: string[] }} ExtractedDomainEnum
 * @typedef {{ file: string, className: string, mapperTypes: string[], jobNames: string[], cronExprs: string[] }} ExtractedScheduledJob
 */

/**
 * Extracts Prisma / TypeORM / Drizzle / TS enum metadata and relations cleanly.
 * @param {string} relFile
 * @param {string} ext
 * @param {string} text
 */
export function extractTsAndPrismaDetails(relFile, ext, text) {
  /** @type {ExtractedDataEntity[]} */
  const dataEntities = [];
  /** @type {ExtractedRelation[]} */
  const relations = [];
  /** @type {ExtractedDomainEnum[]} */
  const domainEnums = [];

  if (ext === '.prisma') {
    for (const pm of text.matchAll(/^\s*model\s+([A-Za-z0-9_]+)\s*\{([\s\S]*?)\}/gm)) {
      const mapM = pm[2].match(/@@map\s*\(\s*["']([^"']+)["']\s*\)/);
      const tbl = mapM ? mapM[1] : pm[1];
      /** @type {ExtractedColumnMeta[]} */
      const columns = [];
      for (const ln of pm[2].split(/\r?\n/)) {
        const relM = ln.match(/@relation\s*\([^)]*fields:\s*\[([^\]]+)\]/);
        const fm = ln.trim().match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s+([A-Za-z0-9_\[\]?]+)/);
        if (fm) {
          columns.push({ name: fm[1], type: fm[2], comment: '' });
          if (relM) relations.push({ fromTable: tbl, toTable: fm[2].replace(/[\[\]?]/g, ''), foreignKey: relM[1].trim(), type: 'ORM_RELATION', file: relFile });
        }
      }
      dataEntities.push({ table: tbl, file: relFile, source: 'prisma', className: pm[1], comment: '', tenantKey: null, softDeleteColumn: null, timeColumns: [], foreignKeyHints: [], columns, shardingBase: null });
    }
  } else if (ext === '.ts' || ext === '.js' || ext === '.mjs') {
    for (const em of text.matchAll(/\bexport\s+enum\s+([A-Za-z0-9_$]+)\s*\{([\s\S]*?)\}/g)) {
      const entries = [];
      for (const kv of em[2].matchAll(/\b([A-Za-z0-9_]+)\s*=\s*([^,\n}]+)/g)) {
        entries.push({ code: cleanMeta(kv[2].replace(/^['"]|['"]$/g, ''), 60), name: kv[1], label: kv[1] });
      }
      if (entries.length > 0) domainEnums.push({ name: em[1], dictType: toSnakeCase(em[1]), system: 'TS', file: relFile, comment: '', entries, caveats: [] });
    }
  }
  return { dataEntities, relations, domainEnums };
}

/**
 * Extracts SQLAlchemy / Django column hints, ForeignKey relations, and Python Enum classes.
 * @param {string} relFile
 * @param {string} text
 */
export function extractPythonDataDetails(relFile, text) {
  /** @type {ExtractedDataEntity[]} */
  const dataEntities = [];
  /** @type {ExtractedRelation[]} */
  const relations = [];
  /** @type {ExtractedDomainEnum[]} */
  const domainEnums = [];

  for (const cm of text.matchAll(/\bclass\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*:([\s\S]*?)(?=\r?\n(?:class|def)\s|(?![\s\S]))/g)) {
    const clsName = cm[1];
    const bases = cm[2] || '';
    const body = cm[3] || '';
    if (/\b(?:IntEnum|StrEnum|Enum)\b/.test(bases)) {
      const entries = [];
      for (const km of body.matchAll(/^[ \t]+([A-Z_][A-Z0-9_]*)\s*=\s*([^\n#]+)/gm)) {
        const val = cleanMeta(km[2].replace(/^r?['"]|['"]$/g, ''), 60);
        entries.push({ code: val, name: km[1], label: km[1] });
      }
      if (entries.length > 0) domainEnums.push({ name: clsName, dictType: toSnakeCase(clsName), system: 'PYTHON', file: relFile, comment: '', entries, caveats: [] });
      continue;
    }
    const tblM = body.match(/\b__tablename__\s*=\s*r?['"]([a-zA-Z0-9_.]+)['"]/) || body.match(/\bdb_table\s*=\s*r?['"]([a-zA-Z0-9_.]+)['"]/);
    if (!tblM) continue;
    const table = tblM[1];
    /** @type {ExtractedColumnMeta[]} */
    const columns = [];
    const fkHints = [];
    const timeColumns = [];
    let tenantKey = null;
    for (const fm of body.matchAll(/^[ \t]+([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(?:Column|mapped_column|models\.\w+Field)\s*\(([^)]*)\)/gm)) {
      const colName = fm[1];
      columns.push({ name: colName, type: cleanMeta(fm[2].split(',')[0], 40), comment: '' });
      if (colName === 'tenant_id' || colName === 'school_id') tenantKey = colName;
      if (TIME_COL_RE.test(colName)) timeColumns.push(colName);
      const fkM = fm[2].match(/ForeignKey\s*\(\s*['"]([a-zA-Z0-9_]+)\.([a-zA-Z0-9_]+)['"]/);
      if (fkM) {
        fkHints.push(colName);
        relations.push({ fromTable: table, toTable: fkM[1], foreignKey: colName, type: 'FOREIGN_KEY', file: relFile });
      }
    }
    dataEntities.push({ table, file: relFile, source: 'python-orm', system: 'PYTHON', className: clsName, comment: '', tenantKey, softDeleteColumn: null, timeColumns, foreignKeyHints: fkHints, columns, shardingBase: extractShardingBase(table) });
  }
  return { dataEntities, relations, domainEnums };
}

/**
 * Shared empty repository index factory for `adapters.mjs` (keeps modules compact and uniformly typed).
 * @param {string} repoDir
 * @param {string[]} repos
 */
export function createEmptySourceIndex(repoDir, repos) {
  return {
    repoDir: String(repoDir || '').replace(/\\/g, '/'),
    repos,
    fileCount: 0,
    truncated: false,
    warnings: /** @type {string[]} */ ([]),
    frontendRoutes: /** @type {any[]} */ ([]),
    brokenRouteImports: /** @type {any[]} */ ([]),
    frontendApiCalls: /** @type {any[]} */ ([]),
    backendEndpoints: /** @type {any[]} */ ([]),
    dbEntities: /** @type {any[]} */ ([]),
    dataEntities: /** @type {ExtractedDataEntity[]} */ ([]),
    ormRelations: /** @type {ExtractedRelation[]} */ ([]),
    domainEnums: /** @type {ExtractedDomainEnum[]} */ ([]),
    scheduledJobs: /** @type {ExtractedScheduledJob[]} */ ([]),
    backendFileTexts: /** @type {Record<string, string>} */ ({}),
    viewFiles: /** @type {string[]} */ ([]),
    frontendImports: /** @type {Record<string, string[]>} */ ({}),
    frontendNamedImports: /** @type {Record<string, Record<string, string[]>>} */ ({}),
    axiosPrefixes: /** @type {string[]} */ ([]),
    axiosPrefixByFile: /** @type {Record<string, string>} */ ({}),
    springPackagePrefixes: /** @type {any[]} */ ([]),
    springPrefixRules: /** @type {any[]} */ ([]),
    javaFileInfos: /** @type {Record<string, any>} */ ({}),
    mybatisMappers: /** @type {any[]} */ ([]),
    mybatisXmlLinks: /** @type {any[]} */ ([]),
    feignBridges: /** @type {any[]} */ ([]),
    feignMethodCallers: /** @type {any[]} */ ([]),
    dubboServices: /** @type {any[]} */ ([]),
    dubboReferences: /** @type {any[]} */ ([]),
    mqEdges: /** @type {any[]} */ ([]),
    xxlJobs: /** @type {any[]} */ ([]),
    globalComponents: /** @type {any[]} */ ([]),
    vueTemplateRefs: /** @type {Record<string, string[]>} */ ({}),
    layoutRoutes: /** @type {Record<string, string>} */ ({}),
    layoutFile: /** @type {string | null} */ (null),
    apiModules: /** @type {Record<string, any>} */ ({}),
    controllerChains: /** @type {Record<string, any>} */ ({}),
  };
}

/**
 * Classifies a table's operational role for AI analytics & last-active-time accuracy
 * (`CRON_SNAPSHOT_EXCLUDE` | `ARCHIVE_OR_BACKUP` | `ACTIVITY_SIGNAL_PRIMARY` | `ACTIVITY_SIGNAL_SECONDARY` | `PLATFORM_OR_SHARED`).
 * @param {{ table: string, schema?: string, columns?: string[], tenantKey?: string | null, timeColumns?: string[], cronWrittenBy?: string[], tableOverrides?: Record<string, { role?: string, reason?: string, filterHint?: string }> }} input
 */
export function classifyTableActivityRole(input) {
  const table = String(input?.table || '').trim();
  const schema = String(input?.schema || '').trim();
  const ov = input?.tableOverrides?.[`${schema}.${table}`] || input?.tableOverrides?.[table];
  if (ov?.role) {
    return { role: ov.role, reason: cleanMeta(ov.reason || 'Configured semantic rule override'), filterHint: cleanMeta(ov.filterHint || '') };
  }
  if (CRON_SCHEMA_RE.test(schema) || CRON_TABLE_PATTERNS.some((re) => re.test(table))) {
    return { role: 'CRON_SNAPSHOT_EXCLUDE', reason: 'Scheduled stats/aggregation snapshot or job/sync infra table (exclude from last_active_time)', filterHint: 'EXCLUDE_FROM_ACTIVE_SIGNAL' };
  }
  if (ARCHIVE_TABLE_RE.test(table)) {
    return { role: 'ARCHIVE_OR_BACKUP', reason: 'Backup, timestamped archive, or test table', filterHint: 'EXCLUDE_FROM_ACTIVE_SIGNAL' };
  }
  const cols = new Set((input?.columns || []).map((c) => String(c).toLowerCase()));
  const hasTenant = Boolean(input?.tenantKey) || cols.has('tenant_id') || cols.has('school_id');
  const hasTime = (input?.timeColumns?.length || 0) > 0 || ['create_time', 'update_time', 'createtime', 'updatetime', 'pay_time', 'sign_time', 'login_date'].some((c) => cols.has(c));
  const shardingBase = extractShardingBase(table);
  if (PRIMARY_ACTIVITY_NAME_RE.test(table) || (shardingBase && PRIMARY_ACTIVITY_NAME_RE.test(shardingBase))) {
    const cronHint = (input?.cronWrittenBy?.length || 0) > 0 ? `Caution: touched by cron (${input.cronWrittenBy?.slice(0, 2).join(', ')}); filter real user status/create_time` : '';
    return { role: 'ACTIVITY_SIGNAL_PRIMARY', reason: 'Core real business activity/transaction signal table', filterHint: cronHint };
  }
  if ((input?.cronWrittenBy?.length || 0) > 0) {
    return { role: 'ACTIVITY_SIGNAL_SECONDARY', reason: `Tenant table with scheduled writer (${input.cronWrittenBy?.slice(0, 2).join(', ')})`, filterHint: 'Verify whether timestamps reflect cron or user action' };
  }
  if (hasTenant && hasTime) {
    return { role: 'ACTIVITY_SIGNAL_SECONDARY', reason: 'Tenant-scoped business/configuration table with timestamps', filterHint: '' };
  }
  return { role: 'PLATFORM_OR_SHARED', reason: 'Platform-level, dictionary, or shared mapping table', filterHint: '' };
}
