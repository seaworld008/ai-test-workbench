// @ts-check
/** Mask SQL quotes and comments without changing offsets. Only the code mask is
 * used for structural punctuation; the source keeps quoted names and values.
 * @param {string} text
 */
export function maskSqlDdl(text) {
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
export function closingSqlParen(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === '(') depth += 1;
    else if (code[i] === ')' && --depth === 0) return i;
    else if (code[i] === ';') return -1;
  }
  return -1;
}

/** @param {string} text */
export function* scanSqlCreateTables(text) {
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
    yield { schema, table, tail, definitions };
  }
}
