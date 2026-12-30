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
