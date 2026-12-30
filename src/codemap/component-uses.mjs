// @ts-check
import { stripJsComments, findBalancedClose } from './vue-extractor.mjs';

/**
 * @typedef {{target:string, symbol:string, line:number, through:'named-import'|'namespace-import'|'reference'|'unused', selector?:string}} ComponentUse
 * @typedef {{file:string,path:string,method?:string,fnName?:string,helperFnName?:string,unattributed?:boolean,line?:number}} ApiSite
 */

/** Keep the original line numbers, including both script blocks in Vue 3 SFCs.
 * @param {string} source */
export function vueScripts(source) {
  const blocks = [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)];
  if (!blocks.length) return source;
  const setup = /<script\b[^>]*\bsetup\b/i.test(source);
  /** @param {string} fragment */
  const outside = fragment => {
    const masked = fragment.replace(/[^\n]/g, ' ');
    if (!setup || !/<template\b/.test(fragment)) return masked;
    const html = fragment.replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' '));
    const out = masked.split('');
    for (const m of html.matchAll(/(?:@|:|v-)[\w.:-]+\s*=\s*(["'])([\s\S]*?)\1|\{\{([^{}]+)\}\}/g)) {
      const expr = m[2] ?? m[3];
      const idx = m.index + (m[1] ? m[0].indexOf(m[1]) + 1 : 2);
      for (let i = 0; i < expr.length; i++) out[idx + i] = expr[i];
    }
    return out.join('');
  };
  let last = 0, result = '';
  for (const block of blocks) {
    const start = block.index + block[0].indexOf('>') + 1;
    result += outside(source.slice(last, start)) + block[1];
    last = start + block[1].length;
  }
  return result + outside(source.slice(last));
}

/** @param {string} code */
export function lineNumbers(code) {
  const offsets = [0];
  for (let i = 0; i < code.length; i++) if (code[i] === '\n') offsets.push(i + 1);
  return (/** @type {number} */ pos) => {
    let lo = 0, hi = offsets.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (offsets[mid] <= pos) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
}

/**
 * Preserve the import site pair, alias and first use per configuration key.
 * Mask comments and literals before scanning for invocations. References can
 * represent callbacks but are not direct call evidence.
 * @param {string} stripped
 * @param {Map<string,{spec:string,importedName:string}>} bindings
 * @param {Map<string,string>} targets
 * @returns {ComponentUse[]}
 */
export function collectImportUses(stripped, bindings, targets) {
  if (!bindings.size || !targets.size) return [];
  const code = stripJsComments(stripped, true)
    .replace(/\bimport\s+[^;()]{1,8192}?\s+from\b/g, m => m.replace(/[^\n]/g, ' '));
  const lineAt = lineNumbers(code);
  const selectors = [];
  for (const m of code.matchAll(/\[\s*([\w$]+)\s*]\s*:\s*\{/g)) {
    const start = m.index + m[0].length - 1;
    const end = findBalancedClose(code, start, '{', '}');
    if (end !== -1) selectors.push({ start, end, key: m[1] });
  }
  /** @type {Map<string,ComponentUse>} */
  const sites = new Map();
  for (const m of code.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)(?:\s*\??\.\s*([A-Za-z_$][\w$]*))?(?:\s*\??\.\s*([A-Za-z_$][\w$]*))?/g)) {
    const binding = bindings.get(m[1]);
    if (!binding) continue;
    const target = targets.get(binding.spec);
    if (!target || (binding.importedName==='default' && !m[2])) continue;
    const ns = binding.importedName === '*';
    const symbol = ns ? [m[2],m[3]].filter(Boolean).join('.') : [binding.importedName,m[2]].filter(Boolean).join('.');
    if (!symbol) continue;
    const selector = selectors.find(s => m.index > s.start && m.index < s.end)?.key;
    const key = [target, symbol, selector].join('|');
    const suffix = code.slice(m.index + m[0].length, m.index + m[0].length + 810);
    const call = (ns || !m[3]) && /^\s*(?:\?\.\s*)?(?:<[^;()]{1,800}>\s*)?\(/.test(suffix);
    const prev = sites.get(key);
    if (prev && (!call || prev.through !== 'reference')) continue;
    sites.set(key, { target, symbol, line: lineAt(m.index), selector,
      through: call ? (ns ? 'namespace-import' : 'named-import') : 'reference' });
  }
  const used = new Set([...sites.values()].map(s => s.target + '|' + s.symbol.split('.')[0]));
  for (const { spec, importedName: symbol } of bindings.values()) {
    const target = targets.get(spec);
    if (!target || symbol === '*' || symbol === 'default' || used.has(target + '|' + symbol)) continue;
    sites.set(target + '|' + symbol, { target, symbol, through: 'unused', line: 0 });
  }
  return [...sites.values()];
}

/**
 * Limit a helper's dependencies to callbacks in the selected computed keys.
 * Unknown wrappers retain the legacy file-level fallback; known named exports
 * with no selected reference cannot import another function's API.
 * @param {ComponentUse[]|undefined} uses
 * @param {string} nextFile
 * @param {Set<string>|null} allowed
 * @param {string[]|undefined} fallback
 * @param {boolean} hasCalls
 */
export function selectedSymbols(uses, nextFile, allowed, fallback, hasCalls) {
  if (!uses?.length || !hasCalls) return fallback;
  const candidates = uses.filter(u => u.target === nextFile);
  if (!candidates.length || (fallback?.includes('default') && !candidates.some(u=>u.symbol.startsWith('default.')))) return fallback;
  const keyed = allowed && uses.some(u => u.selector && allowed.has(u.selector));
  return candidates.filter(u => u.through !== 'unused' && (!keyed || (u.selector && allowed.has(u.selector)))).map(u => u.symbol);
}

/** Named and unowned dynamic requests can share a module. Do not infer
 * unrelated named siblings from a missing match.
 * @param {ApiSite[]} calls @param {Set<string>|null} allowed */
export function selectApiSites(calls,allowed) {
  if (!allowed?.size) return calls;
  const matched=calls.filter(c=>c.fnName&&allowed.has(c.fnName));
  return matched.length?matched:calls.filter(c=>!c.fnName).map(c=>({...c,unattributed:true}));
}
