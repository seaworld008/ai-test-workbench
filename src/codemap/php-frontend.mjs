// @ts-check
import { normalizeRoutePath, normalizeSlash } from './route-matcher.mjs';
import { findBalancedClose, stripJsComments } from './vue-extractor.mjs';

const BACKEND_JS_RE = /(?:^|\/)(?:public\/)?assets\/js\/backend\/(.+)\.js$/i;
const THINKPHP_VIEW_RE = /(?:^|\/)(?:application|app)\/([a-z0-9_-]+)\/view\/(.+)\.html$/i;
const SKIP_VIEW_PREFIX_RE = /^(?:common|layout|public)\//i;
const STATIC_ASSET_EXT_RE = /\.(?:js|css|png|jpe?g|svg|gif|ico|woff2?|ttf|eot|html?)$/i;
const FASTADMIN_READONLY_URL_KEYS = new Set(['index_url', 'detail_url']);
const FASTADMIN_WRITE_URL_KEYS = new Set(['add_url', 'edit_url', 'del_url', 'multi_url', 'import_url', 'dragsort_url']);

/** @type {WeakMap<Set<string>, { adminViewDirs: Set<string>, adminViewCompacts: Set<string>, backendJsBySub: Map<string, string>, backendJsByCompact: Map<string, string> }>} */
const phpIndexCache = new WeakMap();

/** @param {string} s @returns {string} */
const compactKey = (s) => String(s || '').toLowerCase().replace(/_/g, '');

/** @param {{ relSet?: Set<string> } | undefined} fileIndex */
function getPhpFileLookup(fileIndex) {
  const relSet = fileIndex?.relSet;
  if (!relSet) return null;
  const cached = phpIndexCache.get(relSet);
  if (cached) return cached;

  /** @type {Set<string>} */ const adminViewDirs = new Set();
  /** @type {Set<string>} */ const adminViewCompacts = new Set();
  /** @type {Map<string, string>} */ const backendJsBySub = new Map();
  /** @type {Map<string, string>} */ const backendJsByCompact = new Map();

  for (const rel of relSet) {
    const norm = normalizeSlash(rel);
    const vm = norm.match(/(?:^|\/)(?:application|app)\/admin\/view\/(.+)\/index\.html$/i);
    if (vm) {
      const dirLower = vm[1].toLowerCase();
      adminViewDirs.add(dirLower);
      adminViewCompacts.add(compactKey(dirLower));
    }
    const jm = norm.match(BACKEND_JS_RE);
    if (jm && !/\.min\.js$/i.test(norm)) {
      const subLower = jm[1].toLowerCase();
      const prev = backendJsBySub.get(subLower);
      if (!prev || /^public\//i.test(norm)) backendJsBySub.set(subLower, norm);
      const comp = compactKey(subLower);
      if (!backendJsByCompact.has(comp) || /^public\//i.test(norm)) backendJsByCompact.set(comp, norm);
    }
  }
  const built = { adminViewDirs, adminViewCompacts, backendJsBySub, backendJsByCompact };
  phpIndexCache.set(relSet, built);
  return built;
}

/** @param {string} rawUrl @returns {string | null} */
function normalizeFastAdminApiPath(rawUrl) {
  const clean = String(rawUrl || '').trim().split(/[?#]/)[0].trim();
  if (!clean || /^(?:https?:|\/\/|javascript:|mailto:|#)/i.test(clean) || /[{}$]/.test(clean) || STATIC_ASSET_EXT_RE.test(clean)) {
    return null;
  }
  const trimmed = clean.replace(/^\/+/, '');
  if (!trimmed) return null;
  return /^(?:admin|api|index|help|openapi)\//i.test(trimmed) ? normalizeRoutePath(`/${trimmed}`) : normalizeRoutePath(`/admin/${trimmed}`);
}

/** Only a literal field attribute plus an exact endpoint constitutes a form link.
 * @param {any[]} calls @param {any[]} endpoints */
export function filterFormSites(calls,endpoints) {
  const paths=new Set(endpoints.flatMap(e=>[e.path,...(e.aliasedPaths||[])]));
  return calls.filter(c=>c.fnName!=='data-source'||paths.has(c.path));
}

/** Preserve offsets when removing examples, scripts and commented-out controls.
 * @param {string} html @param {string} file */
function formSites(html,file) {
  const clean=html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|pre|code|template|textarea)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,
    s=>s.replace(/[^\n]/g,' '));
  const sites=[];
  let line=1,last=0;
  for(const tag of clean.matchAll(/<(?:input|select)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)){
    for(const attr of tag[0].matchAll(/\s+([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|[^\s>]+)/g)){
      if(attr[1].toLowerCase()!=='data-source')continue;
      const value=(attr[2]||attr[3]||'').trim();
      if(!/^\/?[\w-]+(?:\/[\w-]+)+(?:[?#][\w=&%.-]*)?$/.test(value))continue;
      const path=normalizeFastAdminApiPath(value.toLowerCase());
      if(!path)continue;
      const pos=tag.index+attr.index+attr[0].search(/\S/);
      line+=clean.slice(last,pos).split('\n').length-1;
      last=pos;
      sites.push({path,method:'ANY',file,fnName:'data-source',line});
    }
  }
  return sites;
}

/** @param {string} expr @returns {string | null} */
function extractLeadingStringLiteral(expr) {
  const m = String(expr || '').trim().match(/^(['"`])([^'"`]+)\1/);
  return m ? m[2] : null;
}

/** @param {string} urlKey @returns {string} */
function inferMethodFromUrlKey(urlKey) {
  const k = urlKey.toLowerCase();
  if (FASTADMIN_READONLY_URL_KEYS.has(k)) return 'GET';
  if (FASTADMIN_WRITE_URL_KEYS.has(k)) return 'POST';
  return 'ANY';
}

/** @param {string} stripped @param {string} relFile */
function extractFastAdminBackendJsApis(stripped, relFile) {
  /** @type {Array<{ method: string, path: string, file: string, fnName?: string }>} */
  const apiCalls = [];
  const seen = new Set();
  const pushCall = (/** @type {string} */ method, /** @type {string | null} */ rawUrl, /** @type {string} */ fnName) => {
    const apiPath = rawUrl ? normalizeFastAdminApiPath(rawUrl) : null;
    if (!apiPath) return;
    const key = `${method}|${apiPath}|${fnName}`;
    if (seen.has(key)) return;
    seen.add(key);
    apiCalls.push({ method, path: apiPath, file: relFile, fnName });
  };

  for (const tm of stripped.matchAll(/\bTable\.api\.init\s*\(/g)) {
    const openParen = (tm.index || 0) + tm[0].length - 1;
    const closeParen = findBalancedClose(stripped, openParen, '(', ')');
    if (closeParen <= openParen) continue;
    const initBody = stripped.slice(openParen + 1, closeParen);
    for (const em of initBody.matchAll(/\bextend\s*:\s*\{/g)) {
      const openBrace = (em.index || 0) + em[0].length - 1;
      const closeBrace = findBalancedClose(initBody, openBrace, '{', '}');
      if (closeBrace <= openBrace) continue;
      const extendBody = initBody.slice(openBrace + 1, closeBrace);
      for (const kv of extendBody.matchAll(/\b([a-zA-Z0-9_]+_url)\s*:\s*([^\n,}]+)/g)) {
        const lit = extractLeadingStringLiteral(kv[2]);
        if (lit) pushCall(inferMethodFromUrlKey(kv[1]), lit, kv[1]);
      }
    }
  }

  for (const am of stripped.matchAll(/(?:\bFast\.api\.ajax|(?<![A-Za-z0-9_$])\$\.(?:ajax|post|get))\s*\(/g)) {
    const openParen = (am.index || 0) + am[0].length - 1;
    const closeParen = findBalancedClose(stripped, openParen, '(', ')');
    if (closeParen <= openParen) continue;
    const argsText = stripped.slice(openParen + 1, closeParen).trim();
    const isGet = /^\$\.get\b/.test(am[0]);
    const isPost = /^\$\.post\b/.test(am[0]);
    const defaultMethod = isGet ? 'GET' : isPost ? 'POST' : 'ANY';
    if (argsText.startsWith('{')) {
      const urlM = argsText.match(/\burl\s*:\s*([^\n,}]+)/);
      const lit = urlM ? extractLeadingStringLiteral(urlM[1]) : null;
      const typeM = argsText.match(/\b(?:type|method)\s*:\s*['"`](GET|POST|PUT|DELETE|PATCH)['"`]/i);
      const method = typeM ? typeM[1].toUpperCase() : defaultMethod;
      if (lit) pushCall(method, lit, isGet ? 'jquery_get' : isPost ? 'jquery_post' : 'fastadmin_ajax');
    } else {
      const lit = extractLeadingStringLiteral(argsText.split(',')[0]);
      if (lit) pushCall(defaultMethod, lit, isGet ? 'jquery_get' : isPost ? 'jquery_post' : 'fastadmin_ajax');
    }
  }
  return apiCalls;
}

/**
 * Extracts ThinkPHP/FastAdmin HTML view routes and `public/assets/js/backend/**` `Table.api.init` APIs.
 * @param {{ relFile: string, ext: string, text: string, fileIndex?: { relSet?: Set<string> } }} ctx
 */
export function extractFastAdminFrontendData({ relFile, ext, text, fileIndex }) {
  const normFile = normalizeSlash(relFile);

  if (ext === '.js' && BACKEND_JS_RE.test(normFile) && !/\.min\.js$/i.test(normFile)) {
    const jsMatch = normFile.match(BACKEND_JS_RE);
    const subPath = jsMatch ? jsMatch[1].toLowerCase() : '';
    const stripped = stripJsComments(text);
    const apiCalls = extractFastAdminBackendJsApis(stripped, normFile);
    const lookup = getPhpFileLookup(fileIndex);
    const hasOwningView = Boolean(
      lookup && (lookup.adminViewDirs.has(subPath) || lookup.adminViewCompacts.has(compactKey(subPath)))
    );
    const routes =
      subPath && !hasOwningView
        ? [{ route: normalizeRoutePath(`/admin/${subPath}`), file: normFile, kind: 'fastadmin-js' }]
        : [];
    return { routes, apiCalls, imports: /** @type {string[]} */ ([]), axiosPrefixes: /** @type {string[]} */ ([]) };
  }

  if (ext === '.html') {
    const vm = normFile.match(THINKPHP_VIEW_RE);
    if (!vm) return null;
    const mod = vm[1].toLowerCase();
    const sub = vm[2].toLowerCase().replace(/\\/g, '/');
    if (SKIP_VIEW_PREFIX_RE.test(sub) || sub.split('/').pop()?.startsWith('_')) return null;

    const parts = sub.split('/').filter(Boolean);
    const action = parts.length === 1 ? 'index' : parts.pop() || 'index';
    const ctrlPath = parts.join('/');
    if (!ctrlPath) return null;

    const route = action === 'index'
      ? normalizeRoutePath(`/${mod}/${ctrlPath}`)
      : normalizeRoutePath(`/${mod}/${ctrlPath}/${action}`);
    const routes = [{ route, file: normFile, kind: 'thinkphp-view' }];

    /** @type {string[]} */
    const imports = [];
    /** @type {Array<{ method: string, path: string, file: string, fnName?: string }>} */
    const apiCalls = [];

    if (action === 'index') {
      const lookup = mod === 'admin' ? getPhpFileLookup(fileIndex) : null;
      const matchedJs = lookup
        ? lookup.backendJsBySub.get(ctrlPath) || lookup.backendJsByCompact.get(compactKey(ctrlPath)) || null
        : null;
      if (matchedJs) {
        imports.push(matchedJs);
      } else {
        apiCalls.push({ method: 'GET', path: normalizeRoutePath(`/${mod}/${ctrlPath}/index`), file: normFile, fnName: 'index' });
      }
    } else {
      apiCalls.push({
        method: action === 'detail' ? 'GET' : 'ANY',
        path: normalizeRoutePath(`/${mod}/${ctrlPath}/${action}`),
        file: normFile,
        fnName: action,
      });
    }
    if(mod==='admin')apiCalls.push(...formSites(text,normFile));
    return { routes, apiCalls, imports, axiosPrefixes: /** @type {string[]} */ ([]) };
  }

  return null;
}
