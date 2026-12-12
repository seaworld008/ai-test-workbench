// @ts-check
import path from 'node:path';
import { redactSecrets } from '../core/redact.mjs';
import { sanitizeUntrustedCodeMetadata } from '../mcp-hub/auditor.mjs';
import { normalizeRoutePath } from './route-matcher.mjs';

const SKIP_CTRL_METHODS = new Set(['__construct', '__destruct', '__call', '__callstatic', '_initialize', 'initialize', '_empty']);
const FASTADMIN_BASE_CRUD_ACTIONS = ['index', 'add', 'edit', 'del', 'multi'];
const FASTADMIN_CRUD_BASE_RE = /\bextends\s+(?:\\?app\\common\\controller\\)?Backend\b|\buse\s+\\?app\\admin\\library\\traits\\Backend\w*\b/;

/** @param {unknown} raw @param {number} [maxLen] @returns {string} */
function cleanMeta(raw, maxLen = 220) {
  const s = sanitizeUntrustedCodeMetadata(redactSecrets(String(raw ?? ''))).replace(/\s+/g, ' ').trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

/** @param {string} name @returns {string} */
function toSnakeCase(name) {
  return String(name || '')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase();
}

/** @param {string} tbl @param {string} prefix @returns {string} */
function applyTablePrefix(tbl, prefix) {
  const clean = String(tbl || '').trim().replace(/^[`"']|[`"']$/g, '');
  if (!clean) return '';
  if (prefix && !clean.startsWith(prefix)) return `${prefix}${clean}`;
  return clean;
}

/** @param {string} rawDoc @returns {string} */
function cleanPhpDoc(rawDoc) {
  return cleanMeta(
    String(rawDoc || '')
      .replace(/^\/\*\*?|\*\/$/g, '')
      .replace(/^\s*\*\s?/gm, ' ')
      .replace(/@[a-zA-Z_]+\b[^\n]*/g, ' '),
    200
  );
}

/**
 * Strips PHP `//`, `#`, and `/* ... *\/` comments in O(N) while preserving single/double-quoted string literals.
 * @param {string} source
 * @returns {string}
 */
export function stripPhpComments(source) {
  const s = String(source || '');
  const out = [];
  let chunkStart = 0;
  for (let i = 0; i < s.length; ) {
    const ch = s[i];
    if (ch === "'" || ch === '"') {
      i += 1;
      while (i < s.length) {
        if (s[i] === '\\') { i += 2; continue; }
        if (s[i] === ch) { i += 1; break; }
        i += 1;
      }
    } else if (ch === '#') {
      if (i > chunkStart) out.push(s.slice(chunkStart, i));
      while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i += 1;
      chunkStart = i;
    } else if (ch === '/' && s[i + 1] === '/') {
      if (i > chunkStart) out.push(s.slice(chunkStart, i));
      while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i += 1;
      chunkStart = i;
    } else if (ch === '/' && s[i + 1] === '*') {
      if (i > chunkStart) out.push(s.slice(chunkStart, i));
      const closeIdx = s.indexOf('*/', i + 2);
      i = closeIdx === -1 ? s.length : closeIdx + 2;
      out.push(' ');
      chunkStart = i;
    } else {
      i += 1;
    }
  }
  if (chunkStart < s.length) out.push(s.slice(chunkStart));
  return out.join('');
}

/**
 * Extracts table prefix (e.g. `bmxt_`) from ThinkPHP/Laravel `database.php` config files.
 * @param {string} text
 * @returns {string}
 */
export function extractPhpDatabasePrefix(text) {
  const stripped = stripPhpComments(text);
  const envCall = stripped.match(/['"]prefix['"]\s*=>\s*(?:Env::get|env)\s*\(\s*['"][^'"]+['"]\s*,\s*['"]([a-zA-Z0-9_]+)['"]\s*\)/i);
  if (envCall) return envCall[1];
  const literal = stripped.match(/['"]prefix['"]\s*=>\s*['"]([a-zA-Z0-9_]+)['"]/i);
  return literal ? literal[1] : '';
}

/** @param {string} rawVal @returns {string} */
function cleanPhpEnumLabel(rawVal) {
  const inner = String(rawVal || '').trim().replace(/^__\s*\(\s*['"]([\s\S]*?)['"]\s*\)$/, '$1');
  return cleanMeta(inner.replace(/^['"]|['"]$/g, ''), 80);
}

/**
 * Extracts Laravel / ThinkPHP / FastAdmin endpoints, prefixed DB tables, ORM relations, and status dictionaries.
 * @param {{ relFile: string, text: string, tablePrefix?: string }} ctx
 */
export function extractPhpEndpointsAndEntities(ctx) {
  const relFile = String(ctx?.relFile || '').replace(/\\/g, '/');
  const rawText = String(ctx?.text || '');
  const tablePrefix = String(ctx?.tablePrefix || '');
  const stripped = stripPhpComments(rawText);

  /** @type {Array<{ method: string, path: string, file: string, framework: string, handler?: string, aliasedPaths?: string[] }>} */
  const endpoints = [];
  /** @type {Array<{ table: string, file: string, source: string, className?: string }>} */
  const entities = [];
  /** @type {Array<{ fromTable: string, toTable: string, toModel: string, foreignKey: string, type: string, file: string }>} */
  const relations = [];
  /** @type {Array<{ name: string, dictType: string, system: string, file: string, comment: string, entries: Array<{ code: string, name: string, label: string }>, caveats: string[] }>} */
  const enums = [];

  const seenEp = new Set();
  /** @param {string} method @param {string} routePath @param {string} framework @param {string} [handler] @param {string[]} [aliasedPaths] */
  const pushEp = (method, routePath, framework, handler, aliasedPaths) => {
    const norm = normalizeRoutePath(routePath);
    const key = `${method} ${norm}`;
    if (!seenEp.has(key)) {
      seenEp.add(key);
      endpoints.push({
        method,
        path: norm,
        file: relFile,
        framework,
        ...(handler ? { handler } : {}),
        ...(aliasedPaths && aliasedPaths.length > 0 ? { aliasedPaths } : {}),
      });
    }
  };

  // 1. Explicit Laravel / ThinkPHP Route::* declarations
  for (const m of stripped.matchAll(/\bRoute::(get|post|put|delete|patch|any|rule|resource)\s*\(\s*['"]([^'"]+)['"]/gi)) {
    const kind = m[1].toLowerCase();
    const method = kind === 'rule' || kind === 'resource' || kind === 'any' ? 'ANY' : kind.toUpperCase();
    pushEp(method, m[2], 'php-route');
  }

  // 2. ThinkPHP / FastAdmin convention controllers (`application/<mod>/controller/...`)
  const ctrlMatch = relFile.match(/(?:^|\/)(?:application|app)\/([a-z0-9_-]+)\/controller\/(.+)\.php$/i);
  if (ctrlMatch) {
    const mod = ctrlMatch[1].toLowerCase();
    const rawSegs = ctrlMatch[2].split('/');
    const ctrlSub = rawSegs.map((s) => s.toLowerCase()).join('/');
    const ctrlSubSnake = rawSegs.map((s) => toSnakeCase(s)).join('/');
    const hasSnakeAlias = ctrlSubSnake !== ctrlSub;
    const seenActions = new Set();
    /** @param {string} fnName */
    const pushCtrlAction = (fnName) => {
      const fnLower = fnName.toLowerCase();
      if (seenActions.has(fnLower)) return;
      seenActions.add(fnLower);
      const aliases = hasSnakeAlias ? [normalizeRoutePath(`/${mod}/${ctrlSubSnake}/${fnLower}`)] : undefined;
      pushEp('ANY', `/${mod}/${ctrlSub}/${fnLower}`, 'thinkphp', fnName, aliases);
    };
    for (const fm of stripped.matchAll(/\bpublic\s+function\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g)) {
      const fn = fm[1];
      if (SKIP_CTRL_METHODS.has(fn.toLowerCase()) || fn.startsWith('__')) continue;
      pushCtrlAction(fn);
    }
    if (FASTADMIN_CRUD_BASE_RE.test(stripped)) {
      for (const baseAct of FASTADMIN_BASE_CRUD_ACTIONS) pushCtrlAction(baseAct);
    }
  }

  // 3. Class metadata & table extraction
  const classMatch = rawText.match(/(?:\/\*\*([\s\S]*?)\*\/\s*)?(?:abstract\s+)?class\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+extends\s+([A-Za-z0-9_\\]+))?/);
  const classDoc = classMatch?.[1] ? cleanPhpDoc(classMatch[1]) : '';
  const className = classMatch?.[2] || path.basename(relFile, '.php');
  const extendsBase = classMatch?.[3] ? classMatch[3].split('\\').pop() || classMatch[3] : '';
  const isModelFile = /(?:^|\/)(?:application|app)\/[^/]+\/model\/|(?:^|\/)models?\//i.test(relFile) || /^(?:Model|Pivot|Authenticatable)$/.test(extendsBase);

  const seenTables = new Set();
  let primaryTable = '';
  /** @param {string} tbl @param {string} source @param {boolean} [isPrimary] */
  const pushEntity = (tbl, source, isPrimary = false) => {
    const clean = String(tbl || '').trim().replace(/^[`"']|[`"']$/g, '');
    if (!clean || clean.length < 2) return;
    if (isPrimary && !primaryTable) primaryTable = clean;
    if (!seenTables.has(clean)) {
      seenTables.add(clean);
      entities.push({ table: clean, file: relFile, source, className });
    }
  };

  const explicitTable = stripped.match(/(?:protected|public)\s+\$table\s*=\s*['"]([a-zA-Z0-9_.]+)['"]/);
  if (explicitTable) pushEntity(explicitTable[1], 'php-model', true);

  const modelNameProp = stripped.match(/(?:protected|public)\s+\$name\s*=\s*['"]([a-zA-Z0-9_.]+)['"]/);
  if (modelNameProp) pushEntity(applyTablePrefix(modelNameProp[1], tablePrefix), 'php-model', !primaryTable);

  if (!primaryTable && isModelFile && !ctrlMatch && /^(?:Model|Pivot|BaseModel|Authenticatable)$/i.test(extendsBase)) {
    const inferred = applyTablePrefix(toSnakeCase(className), tablePrefix);
    if (inferred) pushEntity(inferred, 'php-model-inferred', true);
  }

  for (const m of stripped.matchAll(/\bDb::name\s*\(\s*['"]([a-zA-Z0-9_.]+)['"]\s*\)/g)) {
    pushEntity(applyTablePrefix(m[1], tablePrefix), 'thinkphp-db');
  }
  for (const m of stripped.matchAll(/\bDb::table\s*\(\s*['"]([a-zA-Z0-9_.]+)['"]\s*\)/g)) {
    pushEntity(m[1], 'thinkphp-db');
  }
  for (const m of stripped.matchAll(/\bSchema::create\s*\(\s*['"]([a-zA-Z0-9_.]+)['"]/g)) {
    pushEntity(m[1], 'laravel-schema');
  }

  // 4. Model ORM metadata & relationships
  const createColM = stripped.match(/\$createTime\s*=\s*['"]([a-zA-Z0-9_]+)['"]/);
  const updateColM = stripped.match(/\$updateTime\s*=\s*['"]([a-zA-Z0-9_]+)['"]/);
  const deleteColM = stripped.match(/\$deleteTime\s*=\s*(?:false|['"]([a-zA-Z0-9_]+)['"])/);
  const hasSoftDeleteTrait = /\buse\s+[A-Za-z0-9_\\]*SoftDelete\b/.test(stripped);
  const softDeleteColumn = deleteColM ? (deleteColM[1] || null) : hasSoftDeleteTrait ? 'deletetime' : null;
  const readonlyM = stripped.match(/\$readonly\s*=\s*\[([^\]]*)\]/);
  const readonlyCols = readonlyM ? [...readonlyM[1].matchAll(/['"]([a-zA-Z0-9_]+)['"]/g)].map((m) => m[1]) : [];
  const timeColumns = [createColM?.[1], updateColM?.[1], ...(stripped.match(/\b(?:createtime|updatetime|sign_time|pay_time|login_time|create_time|update_time)\b/g) || [])].filter(v => typeof v === 'string');
  const tenantKey = readonlyCols.includes('school_id') || /\bschool_id\b/.test(stripped) ? 'school_id' : /\btenant_id\b/.test(stripped) ? 'tenant_id' : null;

  if (primaryTable) {
    for (const rm of stripped.matchAll(/\$this->(belongsTo|hasMany|hasOne|belongsToMany)\s*\(\s*['"]?([A-Za-z0-9_\\:]+)['"]?(?:\s*,\s*['"]([a-zA-Z0-9_]+)['"])?/g)) {
      const targetModel = (rm[2].replace(/::class$/i, '').split('\\').pop() || rm[2]).trim();
      if (!targetModel) continue;
      relations.push({
        fromTable: primaryTable,
        toTable: applyTablePrefix(toSnakeCase(targetModel), tablePrefix),
        toModel: targetModel,
        foreignKey: rm[3] || `${toSnakeCase(targetModel)}_id`,
        type: rm[1],
        file: relFile,
      });
    }
  }

  // 5. Business dictionaries (`get*List()` maps & PHP 8.1+ enums)
  for (const lm of stripped.matchAll(/\bfunction\s+(get([A-Za-z0-9_]+)List)\s*\([^)]*\)\s*(?::\s*array\s*)?\{([\s\S]{1,1500}?)\}/g)) {
    const retM = lm[3].match(/\breturn\s+\[([\s\S]*?)\]\s*;/);
    if (!retM) continue;
    const entries = [];
    for (const kv of retM[1].matchAll(/['"]?(-?\d+|[a-zA-Z0-9_]+)['"]?\s*=>\s*([^\n,]+?)(?:,|$)/gm)) {
      entries.push({ code: kv[1], name: kv[1], label: cleanPhpEnumLabel(kv[2]) });
    }
    if (entries.length > 0 && entries.length <= 40) {
      enums.push({
        name: `${className}#${lm[1]}`,
        dictType: cleanMeta(toSnakeCase(lm[2]), 80),
        system: 'PHP',
        file: relFile,
        comment: classDoc || cleanMeta(`${className} ${lm[2]} dictionary`),
        entries,
        caveats: [],
      });
    }
  }

  for (const em of stripped.matchAll(/\benum\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s*:\s*(?:int|string))?\s*\{([\s\S]*?)\}/g)) {
    const entries = [];
    for (const cm of em[2].matchAll(/\bcase\s+([A-Za-z0-9_]+)\s*(?:=\s*([^;]+))?;/g)) {
      const val = cleanMeta((cm[2] || cm[1]).replace(/^['"]|['"]$/g, ''), 60);
      entries.push({ code: val, name: cm[1], label: cleanMeta(cm[1]) });
    }
    if (entries.length > 0) {
      enums.push({ name: em[1], dictType: cleanMeta(toSnakeCase(em[1]), 80), system: 'PHP', file: relFile, comment: classDoc, entries, caveats: [] });
    }
  }

  const dataEntities = entities.map((e) => ({
    table: e.table,
    file: relFile,
    source: e.source,
    system: 'PHP',
    className: e.className || className,
    comment: e.table === primaryTable ? classDoc : '',
    tenantKey,
    softDeleteColumn: e.table === primaryTable ? softDeleteColumn : null,
    timeColumns: [...new Set(timeColumns)],
    foreignKeyHints: [...new Set([...readonlyCols, ...(relations.filter((r) => r.fromTable === e.table).map((r) => r.foreignKey))])],
    columns: [],
    shardingBase: null,
  }));

  return { endpoints, entities, dataEntities, relations, enums };
}
