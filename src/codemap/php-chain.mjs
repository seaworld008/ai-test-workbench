// @ts-check
import path from 'node:path';
import { toSnakeCase } from './data-extractor.mjs';
import { stripPhpComments } from './php-extractor.mjs';
import { normalizeSlash } from './route-matcher.mjs';

const TARGET_NS_SEGMENT_RE = /\\(?:models?|services?|logic)\\/i;

/** @param {string} tbl @param {string} prefix @returns {string} */
function applyPrefix(tbl, prefix) {
  const clean = String(tbl || '').trim().replace(/^[`"']|[`"']$/g, '');
  if (!clean) return '';
  return prefix && !clean.startsWith(prefix) ? `${prefix}${clean}` : clean;
}

/** @param {Map<string, string[]>} map @param {string} key @param {string} val */
function pushUniqMap(map, key, val) {
  if (!key || !val) return;
  let arr = map.get(key);
  if (!arr) { arr = []; map.set(key, arr); }
  if (!arr.includes(val)) arr.push(val);
}

/**
 * Extracts lightweight PHP controller/service/model metadata and direct DB/dependency signals for B5 chains.
 * @param {string} relFile
 * @param {string} text
 * @param {string} [tablePrefix]
 */
export function extractPhpFileMeta(relFile, text, tablePrefix = '') {
  const normFile = normalizeSlash(relFile);
  const stripped = stripPhpComments(text);
  const nsMatch = stripped.match(/^\s*namespace\s+([A-Za-z0-9_\\]+)\s*;/m);
  const namespace = nsMatch ? nsMatch[1].replace(/^\\+|\\+$/g, '').toLowerCase() : '';
  const classM = stripped.match(/\b(?:abstract\s+)?(?:class|trait)\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+extends\s+([A-Za-z0-9_\\]+))?/);
  const className = classM?.[1] || path.posix.basename(normFile, '.php');
  const extendsBase = classM?.[2] ? classM[2].split('\\').pop() || classM[2] : '';
  const fqcn = namespace ? `${namespace}\\${className.toLowerCase()}` : className.toLowerCase();
  const modMatch = normFile.match(/(?:^|\/)(?:application|app)\/([a-z0-9_-]+)\//i);
  const moduleName = modMatch ? modMatch[1].toLowerCase() : '';

  /** @type {'controller' | 'service' | 'model' | 'other'} */
  let role = 'other';
  if (/(?:^|\/)(?:application|app)\/[^/]+\/controller\//i.test(normFile)) role = 'controller';
  else if (/(?:^|\/)(?:application|app)\/[^/]+\/(?:services?|logic)\//i.test(normFile)) role = 'service';
  else if (/(?:^|\/)(?:application|app)\/[^/]+\/models?\//i.test(normFile) || /(?:^|\/)models?\//i.test(normFile)) role = 'model';

  /** @type {Set<string>} */
  const directTables = new Set();
  const explicitTable = stripped.match(/(?:protected|public)\s+\$table\s*=\s*['"]([a-zA-Z0-9_.]+)['"]/);
  if (explicitTable) directTables.add(explicitTable[1]);
  const modelNameProp = stripped.match(/(?:protected|public)\s+\$name\s*=\s*['"]([a-zA-Z0-9_.]+)['"]/);
  if (modelNameProp) directTables.add(applyPrefix(modelNameProp[1], tablePrefix));
  if (directTables.size === 0 && role === 'model' && /^(?:Model|Pivot|BaseModel|Authenticatable)$/i.test(extendsBase)) {
    const inferred = applyPrefix(toSnakeCase(className), tablePrefix);
    if (inferred) directTables.add(inferred);
  }
  for (const m of stripped.matchAll(/\bDb::name\s*\(\s*['"]([a-zA-Z0-9_.]+)['"]\s*\)/g)) {
    directTables.add(applyPrefix(m[1], tablePrefix));
  }
  for (const m of stripped.matchAll(/\bDb::table\s*\(\s*['"]([a-zA-Z0-9_.]+)['"]\s*\)/g)) {
    directTables.add(m[1]);
  }

  /** @type {string[]} */
  const modelCalls = [];
  for (const m of stripped.matchAll(/\bmodel\s*\(\s*['"]([a-zA-Z0-9_\\\/]+)['"]/g)) {
    const arg = m[1].trim();
    if (arg && !modelCalls.includes(arg)) modelCalls.push(arg);
  }

  /** @type {string[]} */
  const fqcnRefs = [];
  for (const m of stripped.matchAll(/(?:\bnew\s+|(?<![A-Za-z0-9_$\\]))\\?(app\\[A-Za-z0-9_\\]+)\b/gi)) {
    const targetFqcn = m[1].toLowerCase().replace(/^\\+|\\+$/g, '');
    if (TARGET_NS_SEGMENT_RE.test(targetFqcn) && !fqcnRefs.includes(targetFqcn)) {
      fqcnRefs.push(targetFqcn);
    }
  }

  const withoutUses = stripped.replace(/^\s*use\s+[^;]+;/gm, '');
  /** @type {string[]} */
  const usedFqcns = [];
  for (const um of stripped.matchAll(/^\s*use\s+\\?(app\\[A-Za-z0-9_\\]+)(?:\s+as\s+([A-Za-z0-9_]+))?\s*;/gim)) {
    const targetFqcn = um[1].toLowerCase().replace(/^\\+|\\+$/g, '');
    if (!TARGET_NS_SEGMENT_RE.test(targetFqcn)) continue;
    const alias = um[2] || um[1].split('\\').pop() || '';
    if (!alias) continue;
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`).test(withoutUses) && !usedFqcns.includes(targetFqcn)) {
      usedFqcns.push(targetFqcn);
    }
  }

  return {
    relFile: normFile,
    moduleName,
    className,
    fqcn,
    role,
    directTables: [...directTables],
    modelCalls,
    fqcnRefs,
    usedFqcns,
  };
}

/**
 * Builds PHP `Controller -> Service/Logic -> Model/Db -> Table` resolution chains.
 * @param {Record<string, ReturnType<typeof extractPhpFileMeta>>} [phpFileInfos]
 * @param {Array<{ table: string, file: string }>} [dbEntities]
 * @param {string} [tablePrefix]
 */
export function buildPhpDbChainIndex(phpFileInfos = {}, dbEntities = [], tablePrefix = '') {
  /** @type {Map<string, string>} */ const byFqcn = new Map();
  /** @type {Map<string, string[]>} */ const modelByModName = new Map();
  /** @type {Map<string, string[]>} */ const modelBySimple = new Map();
  /** @type {Map<string, string[]>} */ const fileToTables = new Map();

  for (const ent of dbEntities || []) {
    if (ent?.file && ent?.table) pushUniqMap(fileToTables, normalizeSlash(ent.file), ent.table);
  }
  for (const meta of Object.values(phpFileInfos || {})) {
    if (!meta?.relFile) continue;
    for (const tbl of meta.directTables || []) pushUniqMap(fileToTables, meta.relFile, tbl);
    if (meta.fqcn) byFqcn.set(meta.fqcn, meta.relFile);
    const pm = meta.relFile.match(/(?:^|\/)(?:application|app)\/([a-z0-9_-]+)\/(controller|models?|services?|logic)\/(.+)\.php$/i);
    if (pm) {
      const mod = pm[1].toLowerCase();
      const kind = pm[2].toLowerCase().replace(/^models$/, 'model').replace(/^services$/, 'service');
      const subLower = pm[3].toLowerCase();
      byFqcn.set(`app\\${mod}\\${kind}\\${subLower.replace(/\//g, '\\')}`, meta.relFile);
      if (meta.role === 'model') {
        const clsLower = meta.className.toLowerCase();
        pushUniqMap(modelByModName, `${mod}/${subLower}`, meta.relFile);
        pushUniqMap(modelByModName, `${mod}/${clsLower}`, meta.relFile);
        pushUniqMap(modelBySimple, clsLower, meta.relFile);
      }
    } else if (meta.role === 'model') {
      pushUniqMap(modelBySimple, meta.className.toLowerCase(), meta.relFile);
    }
  }

  /** @param {string} arg @param {string} originModule */
  const resolveModelCallTarget = (arg, originModule) => {
    const rawTrimmed = String(arg || '').trim().replace(/^\\+/, '').replace(/\\/g, '/');
    const normArg = rawTrimmed.toLowerCase();
    if (!normArg) return { file: null, tableFallback: null };
    if (normArg.startsWith('app/')) {
      const hit = byFqcn.get(normArg.replace(/\//g, '\\'));
      if (hit) return { file: hit, tableFallback: null };
    }
    const parts = normArg.split('/').filter(Boolean);
    const hasExplicitMod = parts.length >= 2 && (modelByModName.has(normArg) || /^(?:admin|common|api|home|index)$/i.test(parts[0]));
    if (hasExplicitMod) {
      const hit = modelByModName.get(normArg)?.[0];
      if (hit) return { file: hit, tableFallback: null };
    }
    const cands = [
      originModule ? modelByModName.get(`${originModule}/${normArg}`)?.[0] : null,
      modelByModName.get(`common/${normArg}`)?.[0],
      modelByModName.get(`admin/${normArg}`)?.[0],
      modelBySimple.get(parts[parts.length - 1])?.[0],
    ].find(Boolean);
    if (cands) return { file: cands, tableFallback: null };
    const rawParts = rawTrimmed.split('/').filter(Boolean);
    const rawShort = rawParts[rawParts.length - 1] || rawTrimmed;
    return { file: null, tableFallback: applyPrefix(toSnakeCase(rawShort), tablePrefix) };
  };

  /** @type {Map<string, import('./correlator.mjs').ControllerDbChain>} */
  const memo = new Map();

  /** @param {string} startFile @returns {import('./correlator.mjs').ControllerDbChain} */
  const resolveChainForBackendFile = (startFile) => {
    const key = normalizeSlash(startFile);
    const cached = memo.get(key);
    if (cached) return cached;

    /** @type {Set<string>} */ const services = new Set();
    /** @type {Set<string>} */ const mappers = new Set();
    /** @type {Set<string>} */ const tables = new Set(fileToTables.get(key) || []);
    const visited = new Set([key]);

    const walkPhp = (/** @type {string} */ curFile, /** @type {number} */ depth) => {
      for (const t of fileToTables.get(curFile) || []) tables.add(t);
      if (depth >= 3) return;
      const meta = phpFileInfos[curFile];
      if (!meta) return;

      for (const mc of meta.modelCalls || []) {
        const res = resolveModelCallTarget(mc, meta.moduleName);
        if (res.file) {
          mappers.add(res.file);
          for (const t of fileToTables.get(res.file) || []) tables.add(t);
        } else if (res.tableFallback) {
          tables.add(res.tableFallback);
        }
      }

      for (const targetFqcn of [...(meta.fqcnRefs || []), ...(meta.usedFqcns || [])]) {
        const targetFile = byFqcn.get(targetFqcn);
        if (!targetFile || visited.has(targetFile)) continue;
        const targetMeta = phpFileInfos[targetFile];
        if (targetMeta?.role === 'model') {
          mappers.add(targetFile);
          for (const t of fileToTables.get(targetFile) || []) tables.add(t);
        } else if (targetMeta?.role === 'service') {
          visited.add(targetFile);
          services.add(targetFile);
          walkPhp(targetFile, depth + 1);
        }
      }
    };

    walkPhp(key, 0);
    const out = { controllerFile: startFile, services: [...services], mappers: [...mappers], tables: [...tables], crossServiceTargets: [] };
    memo.set(key, out);
    return out;
  };

  return { resolveTablesForBackendFile: (/** @type {string} */ f) => resolveChainForBackendFile(f).tables, resolveChainForBackendFile };
}

/**
 * Combines Java/L0/CBM chain resolution with PHP `Controller -> Service -> Model -> Table` chain resolution.
 * @param {{ resolveTablesForBackendFile: (file: string) => string[], resolveChainForBackendFile: (file: string) => import('./correlator.mjs').ControllerDbChain }} javaDbChain
 * @param {Record<string, any>} [phpFileInfos]
 * @param {Array<{ table: string, file: string }>} [dbEntities]
 * @param {string} [tablePrefix]
 */
export function buildCombinedDbChainIndex(javaDbChain, phpFileInfos = {}, dbEntities = [], tablePrefix = '') {
  const hasPhp = Boolean(phpFileInfos && Object.keys(phpFileInfos).length > 0);
  const phpChain = hasPhp ? buildPhpDbChainIndex(phpFileInfos, dbEntities, tablePrefix) : null;
  const resolveChainForBackendFile = (/** @type {string} */ file) =>
    phpChain && /\.php$/i.test(file) ? phpChain.resolveChainForBackendFile(file) : javaDbChain.resolveChainForBackendFile(file);
  return {
    resolveChainForBackendFile,
    resolveTablesForBackendFile: (/** @type {string} */ file) => resolveChainForBackendFile(file).tables,
  };
}
