// @ts-check
/** Named columns only. Statement-level hints are not field-to-table assignments.
 * @param {string} input @param {string} operation
 */
export function sqlColumns(input,operation) {
  const sql=input.slice(0,65536).replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|--[^\r\n]*|[#$]\{[^}]*\}|<[^>]*>|'(?:''|[^'])*'|"(?:\\.|[^"\\])*"/g,' ').replace(/\x60/g,'');
  /** @param {string} list */
  function names(list) {
    return [...new Set(list.split(',').map(part=>part.trim().match(/^(?:[a-z_]\w*\.)?([a-z_]\w{0,63})(?:\s+(?:as\s+)?[a-z_]\w*)?$/i)?.[1]).filter(Boolean))].slice(0,64);
  }
  const selected=operation==='select'? names(sql.match(/\bselect\s+(?:distinct\s+)?([^()]*?)\bfrom\b/i)?.[1]||''):[];
  const assigned=operation==='insert'? names(sql.match(/\binto\s+[\w.]+\s*\(([^()]*)\)/i)?.[1]||''):
    operation==='update' ? [...new Set([...(sql.split(/\bwhere\b/i)[0].split(/\bset\b/i)[1]||'').matchAll(/(?:^|,)\s*(?:[a-z_]\w*\.)?([a-z_]\w{0,63})\s*=/gi)].map(m=>m[1]))].slice(0,64):[];
  const filters=[...new Set([...(sql.split(/\bwhere\b/i)[1]||'').matchAll(/\b(?:[a-z_]\w*\.)?([a-z_]\w{0,63})\s*(?:[=<>]|\b(?:in|is|like|between)\b)/gi)].map(m=>m[1]))].slice(0,64);
  return {selected,assigned,filters};
}

const SQL_KEYWORDS = new Set([
  'select', 'set', 'where', 'values', 'dual', 'lateral', 'unnest', 'json_table', 'information_schema',
  'as', 'on', 'and', 'or', 'null', 'true', 'false', 'case', 'when', 'then', 'else', 'end', 'if', 'in',
  'is', 'not', 'like', 'exists', 'between', 'distinct', 'all', 'any', 'some', 'union', 'order', 'group',
  'having', 'limit', 'offset', 'inner', 'left', 'right', 'outer', 'full', 'cross', 'using', 'by', 'asc',
  'desc', 'into', 'table', 'index', 'view', 'cursor', 'fetch', 'first', 'next', 'only', 'row', 'rows',
  'with', 'recursive', 'temp', 'temporary', 'each', 'new', 'old', 'result', 'count', 'sum', 'avg', 'min',
  'max', 'from', 'join', 'update', 'delete', 'insert', 'replace', 'truncate', 'alter', 'create', 'drop',
  'force', 'use', 'ignore', 'key', 'partition', 'virtual',
]);

/** @param {string} rawSql @returns {string[]} */
export function extractSqlTablesFromSnippet(rawSql) {
  const cleaned = rawSql.replace(/<!--[\s\S]*?-->/g,' ').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,' $1 ')
    .replace(/'(?:''|[^'])*'|\/\*[\s\S]*?\*\/|--[^\r\n]*/g,' ')
    .replace(/[#$]\{[^}]*\}/g, '?').replace(/<\/?[A-Za-z][^>]*>/g,' ');
  /** @type {Set<string>} */
  const tables = new Set();
  for (const m of cleaned.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+[`"']?([A-Za-z_][A-Za-z0-9_.]{1,63})[`"']?/gi)) {
    const raw = m[1].includes('.') ? m[1].split('.').pop() || m[1] : m[1];
    if (raw.length >= 2 && !SQL_KEYWORDS.has(raw.toLowerCase())) tables.add(raw);
  }
  return [...tables];
}
