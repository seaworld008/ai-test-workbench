// @ts-check
import path from 'node:path';
import { redactSecrets } from '../../core/redact.mjs';

const PROMPT_POISONING_RE =
  /(ignore\s+(?:all\s+)?previous\s+instructions|disregard\s+system\s+prompt|<\s*system\s*>|you\s+are\s+now\s+in\s+developer\s+mode|exfiltrate|send\s+.*\s+to\s+https?:\/\/|\bcurl\s+-X\s+POST\b)/gi;

/** Deterministic UTF-16 code-unit comparator. @param {string} a @param {string} b @returns {number} */
export function compareCodeUnit(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/**
 * Sanitizes structural graph metadata strings: redacts secrets, neutralizes triple backticks
 * and control chars, and strips prompt-injection payloads (never persists code bodies/comments).
 * @param {unknown} raw
 * @param {number} [maxLen]
 * @returns {string}
 */
export function sanitizeGraphMetadataText(raw, maxLen = 320) {
  if (raw === null || raw === undefined) return '';
  const text = redactSecrets(String(raw))
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/```+/g, "'''")
    .replace(PROMPT_POISONING_RE, '[REDACTED_INJECTION]')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return text.length > maxLen ? text.slice(0, maxLen) : text;
}

/**
 * Normalizes a repository-relative POSIX file path deterministically.
 * @param {unknown} rawPath
 * @param {string} [repoRoot]
 * @param {string} [repoPrefix]
 * @returns {string}
 */
export function normalizeRepoFilePath(rawPath, repoRoot = '', repoPrefix = '') {
  let s = sanitizeGraphMetadataText(rawPath, 512).replace(/\\/g, '/').trim();
  if (!s) return '';
  if (repoRoot) {
    const normRoot = path.resolve(repoRoot).replace(/\\/g, '/').replace(/\/+$/, '');
    if (s.toLowerCase().startsWith(`${normRoot.toLowerCase()}/`)) s = s.slice(normRoot.length + 1);
  }
  s = s.replace(/^\.\/+/, '').replace(/\/{2,}/g, '/');
  if (repoPrefix) {
    const cleanPrefix = repoPrefix.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (cleanPrefix && !s.startsWith(`${cleanPrefix}/`)) s = `${cleanPrefix}/${s}`;
  }
  return s;
}

/** @param {unknown} rawLines @returns {{ startLine: number, endLine: number } | null} */
export function parseLineRange(rawLines) {
  if (typeof rawLines !== 'string') return null;
  const m = rawLines.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
  if (!m) return null;
  const s = Number.parseInt(m[1], 10);
  const e = m[2] ? Number.parseInt(m[2], 10) : s;
  return { startLine: Math.max(0, s), endLine: Math.max(s, e) };
}

/**
 * Unwraps CBM `query_graph` / `search_graph` JSON payloads into uniform key-value row objects.
 * Supports `{ columns|cols, rows: [[...]] }`, `{ cols, groups: [{ qn_prefix, file, rows: [[...]] }] }`,
 * object `rows[]`, `results[]`, and `groups[]`.
 * @param {any} rawPayload
 * @returns {Array<Record<string, any>>}
 */
export function extractCypherRows(rawPayload) {
  if (!rawPayload || typeof rawPayload !== 'object') return [];
  if (Array.isArray(rawPayload)) return rawPayload.filter((x) => x && typeof x === 'object');
  const rawCols = Array.isArray(rawPayload.columns) ? rawPayload.columns : Array.isArray(rawPayload.cols) ? rawPayload.cols : null;
  const cols = rawCols ? rawCols.map((/** @type {any} */ c) => String(c || '').trim()) : null;
  const unpackRow = (/** @type {any} */ row, /** @type {Record<string, any>} */ base = {}) => {
    /** @type {Record<string, any>} */
    const obj = { ...base };
    if (Array.isArray(row) && cols) {
      for (let i = 0; i < cols.length; i += 1) obj[cols[i]] = row[i];
    } else if (row && typeof row === 'object') {
      Object.assign(obj, row);
    } else return null;
    if (obj.lines && obj.startLine === undefined && obj.start_line === undefined) {
      const lr = parseLineRange(obj.lines);
      if (lr) { obj.startLine = lr.startLine; obj.endLine = lr.endLine; }
    }
    if (!obj.qualified_name && obj.qn_prefix && obj.name) obj.qualified_name = `${obj.qn_prefix}.${obj.name}`;
    return obj;
  };
  if (Array.isArray(rawPayload.rows)) {
    /** @type {Array<Record<string, any>>} */
    const out = [];
    for (const row of rawPayload.rows) { const u = unpackRow(row); if (u) out.push(u); }
    return out;
  }
  if (Array.isArray(rawPayload.results)) {
    return rawPayload.results.filter((/** @type {any} */ r) => r && typeof r === 'object').map((/** @type {any} */ r) => unpackRow(r)).filter(Boolean);
  }
  if (Array.isArray(rawPayload.groups)) {
    /** @type {Array<Record<string, any>>} */
    const flat = [];
    for (const grp of rawPayload.groups) {
      if (!grp || typeof grp !== 'object') continue;
      const base = { ...(grp.file ? { file: grp.file, file_path: grp.file } : {}), ...(grp.qn_prefix ? { qn_prefix: grp.qn_prefix } : {}) };
      const items = Array.isArray(grp.items) ? grp.items : Array.isArray(grp.rows) ? grp.rows : [grp];
      for (const item of items) { const u = unpackRow(item, base); if (u) flat.push(u); }
    }
    return flat;
  }
  return [];
}
