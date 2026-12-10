// @ts-check
import fs from 'node:fs';
import { redactEndpointUrl, sanitizeUntrustedDomText } from './safety.mjs';

export const MAX_IMPORT_BYTES = 32 * 1024 * 1024;
export const PAGE_ARCHETYPES = ['auth-portal', 'dashboard', 'crud-table', 'form-config', 'content-page'];
// Control, bidi-override and line-separator characters let one imported field break out of a
// single-line Markdown/TypeScript context, so they are flattened to spaces.
const LINE_BREAKING_RE = /[\u0000-\u001f\u007f\u0085\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g;

/** @param {string} filePath */
export function readBoundedImportFile(filePath) {
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) throw new Error(`Topology import must be a regular file: ${filePath}`);
  if (stat.size > MAX_IMPORT_BYTES) throw new Error(`Topology import exceeds ${MAX_IMPORT_BYTES} bytes: ${filePath}`);
  return fs.readFileSync(filePath, 'utf8');
}

/** @param {unknown} value @param {number} [max] */
export function importText(value, max = 240) {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') return '';
  return sanitizeUntrustedDomText(String(value).slice(0, max * 4))
    .replace(LINE_BREAKING_RE, ' ')
    .replace(/`/g, "'")
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, max);
}

/** Multi-line text (ARIA YAML) keeps newlines but drops other control characters. @param {unknown} value */
export function importMultilineText(value, max = 4000) {
  if (typeof value !== 'string') return null;
  return sanitizeUntrustedDomText(value.slice(0, max * 2))
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u0085\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .slice(0, max);
}

/** @param {unknown} value @param {number} [max] */
export function importCount(value, max = 1e9) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.min(max, Math.floor(n)) : 0;
}

/** @param {unknown} value @param {number} min @param {number} max @param {number | null} fallback */
export function importInt(value, min, max, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

/** @param {unknown} value */
export function importMethod(value) {
  const m = String(value || 'GET').toUpperCase();
  return /^[A-Z]{1,10}$/.test(m) ? m : 'GET';
}

/**
 * @template T
 * @param {unknown} value @param {number} max @param {(item: any) => T | null | undefined} map
 * @returns {T[]}
 */
export function importList(value, max, map) {
  if (!Array.isArray(value)) return [];
  /** @type {T[]} */
  const out = [];
  for (const item of value.slice(0, max)) {
    const mapped = map(item);
    if (mapped !== null && mapped !== undefined && mapped !== '') out.push(mapped);
  }
  return out;
}

/** @param {unknown} value @param {number} [max] @param {number} [len] */
export function importTextList(value, max = 50, len = 160) {
  return importList(value, max, (v) => importText(v, len));
}

/**
 * Parses the imported base URL and drops credentials, query and fragment.
 * @param {unknown} value
 */
export function importBaseUrl(value) {
  const parsed = URL.parse(String(value || 'http://127.0.0.1').trim());
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Imported baseURL must be an absolute http(s) URL.');
  }
  return new URL(parsed.origin + parsed.pathname);
}

/**
 * Normalizes an imported route to a same-origin path (with an optional `#/` hash route).
 * Absolute routes on another origin are rejected so drafts never navigate elsewhere.
 * @param {unknown} value @param {URL} base
 * @returns {string | null}
 */
export function importRoute(value, base) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) return null;
  const parsed = URL.parse(value.trim(), base);
  if (!parsed || parsed.origin !== base.origin) return null;
  const hashRoute = parsed.hash.startsWith('#/') ? parsed.hash.split('?')[0] : '';
  const route = redactEndpointUrl(parsed.pathname + parsed.search) + hashRoute;
  return sanitizeUntrustedDomText(route).replace(LINE_BREAKING_RE, '').replace(/`/g, '%60').slice(0, 512) || null;
}

/** @param {unknown} value */
export function importSnapshotId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value) ? value : null;
}

/** @param {unknown} value */
export function importTimestamp(value) {
  const ms = typeof value === 'string' || typeof value === 'number' ? Date.parse(String(value)) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : new Date().toISOString();
}

/** @param {any} a */
export function importA11y(a) {
  if (!a || typeof a !== 'object') return null;
  return {
    hasMainLandmark: Boolean(a.hasMainLandmark),
    hasH1: Boolean(a.hasH1),
    inputsMissingLabel: importCount(a.inputsMissingLabel, 10_000),
    imagesMissingAlt: importCount(a.imagesMissingAlt, 10_000),
  };
}

/** @param {unknown} value */
export function importHost(value) {
  const host = String(value || '').trim().toLowerCase();
  return /^[a-z0-9.-]{1,253}(?::\d{1,5})?$/.test(host) ? host : null;
}
