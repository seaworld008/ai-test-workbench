// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { readSizedSource } from '../core/source-read.mjs';
import { normalizeSlash } from './route-matcher.mjs';

const standard = {
  fileBytes: 256 * 1024,
  rescanFileBytes: 2 * 1024 * 1024,
  rescanTotalBytes: 8 * 1024 * 1024,
  rescanFiles: 16,
};
const extended={...standard,rescanFiles:32,rescanFileBytes:4*1024*1024,rescanTotalBytes:16*1024*1024};

/** @param {string|string[]} [raw] @param {string} [profile] */
export function normalizeRescan(raw = [],profile='standard') {
  if(profile!=='standard'&&profile!=='extended')throw new Error('Use --rescan-profile standard or extended.');
  const limits=profile==='extended'?extended:standard;
  const entries = Array.isArray(raw) ? raw : [raw];
  if (entries.length > limits.rescanFiles) throw new Error('Too many --rescan paths (maximum '+limits.rescanFiles+').');
  const paths = entries.map(item => {
    const file = typeof item === 'string' ? normalizeSlash(item).replace(/^\.\//, '') : '';
    if (!file || file.length > 1024 || /[:*?\x00-\x1f]/.test(file) || file.split('/').some(p => !p || p === '.' || p === '..')) {
      throw new Error('Invalid --rescan selector. Use an exact, relative source file from scanCoverage.issues.');
    }
    return file;
  });
  return [...new Set(paths)].sort();
}

/** @type {Record<string,string>} */
const languages = {
  ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  py: 'python', kt: 'kotlin', yml: 'yaml',
};

/** @param {string} file */
function languageOf(file) {
  const ext = path.extname(file).slice(1).toLowerCase();
  return Object.hasOwn(languages, ext) ? languages[ext] : ext;
}

const counts = () => ({ discovered: 0, parsed: 0, partial: 0, skipped: 0, failed: 0 });
/**
 * @typedef {ReturnType<typeof counts>} Counts
 * @typedef {'parsed'|'partial'|'skipped'|'failed'} Status
 * @typedef {{file:string, repo:string, language:string, status:Status, reason:string,
 *   sizeBytes:number|null, limitBytes:number|null}} Result
 * @typedef {Result & {filePath:string,bareRel:string}} Candidate
 * @typedef {Counts & {repo:string, discoveryComplete:boolean, languages:Record<string,Counts>}} Repo
 */
/** @type {Record<string,string>} */
const recovery = {
  FILE_TOO_LARGE: 'Repeat map with --rescan and this exact file as a separate argument.',
  RESCAN_FILE_LIMIT: 'Review this file manually or split it in a separate source snapshot.',
  RESCAN_TOTAL_LIMIT: 'Request fewer large files per scan. Compare independent results before narrowing.',
  RESCAN_NOT_FOUND: 'Check spelling, repository label, ignored paths and discovery limits.',
  FILE_COUNT_LIMIT: 'Narrow --repo or increase maxScanFiles.',
  DIRECTORY_READ_FAILED: 'Check the repository and directory permissions, then refresh the map.',
  READ_FAILED: 'Check file permissions and concurrent writes, then refresh the map.',
  PARSE_FAILED: 'Check source syntax and the adapter, then refresh the map.',
  PARTIAL_PARSE: 'Review unresolved methods and branches in source before selecting tests.',
};

/** @param {Result} result */
function issue({ file, repo, language, status, reason, sizeBytes, limitBytes }) {
  const oversize = (reason==='FILE_TOO_LARGE'||reason==='RESCAN_FILE_LIMIT') && sizeBytes && sizeBytes > standard.rescanFileBytes;
  const impact = /^(html|vue|typescript|javascript|svelte|astro)$/.test(language)
    ? 'Pages, imports and API callers may be missing.'
    : 'Endpoints, callers and data dependencies may be missing.';
  return { file, repo, language, status, reason, sizeBytes, limitBytes, impact,
    recovery: oversize && sizeBytes && sizeBytes<=extended.rescanFileBytes ?
      'Use --rescan-profile extended with this exact --rescan file. Review the larger resource budget first.' :
      recovery[oversize ? 'RESCAN_FILE_LIMIT' : reason] };
}

/**
 * The selector only changes a size allowance for a discovered file. It never
 * supplies a filesystem path. One shared budget covers all repository roots.
 * @param {number} maxScanFiles @param {string|string[]} [selectors] @param {string} [profile]
 */
export function createSourceScan(maxScanFiles, selectors,profile='standard') {
  const rescan = normalizeRescan(selectors,profile);
  const limits=profile==='extended'?extended:standard;
  const remaining = new Set(rescan);
  const coverage = { version: 1, complete: true, discoveryComplete: true, directoryFailures: 0,
    ...counts(), repos: /** @type {Repo[]} */ ([]), issues: /** @type {ReturnType<typeof issue>[]} */ ([]),
    limits: { ...limits, maxScanFiles }, rescan, rescanProfile:profile, rescanBytes: 0 };
  /** @type {Array<{summary:Repo, files:Candidate[]}>} */
  const scans = [];

  /** @param {string} root @param {string} prefix @param {ReturnType<typeof import('./spec-indexer.mjs').walkSourceFiles>} walked */
  function discover(root, prefix, walked) {
    const repo = prefix || path.basename(root) || 'repo';
    const discoveryComplete = !walked.truncated && !walked.unreadableDirs.length;
    /** @type {Repo} */
    const summary = { repo, ...counts(), discoveryComplete, languages: {} };
    coverage.repos.push(summary);
    if (!discoveryComplete) coverage.discoveryComplete = false;
    coverage.directoryFailures += walked.unreadableDirs.length;
    for (const dir of walked.unreadableDirs) {
      coverage.issues.push(issue({ file: (prefix ? prefix + '/' : '') + (dir === '.' ? '' : dir + '/') || './',
        repo, language: '', reason: 'DIRECTORY_READ_FAILED', status: 'failed', sizeBytes: null, limitBytes: null }));
    }
    if (walked.truncated) coverage.issues.push(issue({ file: prefix ? prefix + '/' : './', repo, language: '',
      reason: 'FILE_COUNT_LIMIT', status: 'skipped', sizeBytes: null, limitBytes: null }));

    const relative = walked.files.map(p => normalizeSlash(path.relative(root, p)));
    const names = new Set(relative);
    const files = walked.files.map((filePath, i) => {
      const bareRel = relative[i];
      const file = prefix ? prefix + '/' + bareRel : bareRel;
      const qualified = repo + '/' + bareRel;
      // In single-repo mode an exact bare path takes precedence over a label alias.
      const alias = !prefix && !names.has(qualified) && remaining.delete(qualified);
      const targeted = remaining.delete(file) || alias;
      const limitBytes = targeted ? limits.rescanFileBytes : limits.fileBytes;
      /** @type {Candidate} */
      const c = { file, filePath, bareRel, repo, language: languageOf(file), status: 'parsed',
        sizeBytes: null, limitBytes, reason: '' };
      try {
        const stat = fs.lstatSync(filePath);
        if (!stat.isFile()) throw new Error('Source changed');
        c.sizeBytes = stat.size;
        if (stat.size > limitBytes) {
          c.status = 'skipped';
          c.reason = targeted ? 'RESCAN_FILE_LIMIT' : 'FILE_TOO_LARGE';
        } else if (targeted && stat.size > limits.fileBytes) {
          if (coverage.rescanBytes + stat.size > limits.rescanTotalBytes) {
            c.status = 'skipped';
            c.reason = 'RESCAN_TOTAL_LIMIT';
            c.limitBytes = limits.rescanTotalBytes;
          } else coverage.rescanBytes += stat.size;
        }
      } catch { c.status = 'failed'; c.reason = 'READ_FAILED'; }
      return c;
    });
    scans.push({ summary, files });
    return files;
  }

  /** @param {string[]} partialFiles @param {string[]} warnings */
  function finish(partialFiles, warnings) {
    const partial = new Set(partialFiles);
    for (const { summary, files } of scans) {
      for (const c of files) {
        if (c.status === 'parsed' && partial.has(c.file)) {
          c.status = 'partial';
          c.reason = 'PARTIAL_PARSE';
        }
        const language = (summary.languages[c.language] ||= counts());
        for (const group of [coverage, summary, language]) {
          group.discovered++;
          group[c.status]++;
        }
        if (c.reason) coverage.issues.push(issue(c));
      }
    }
    for (const file of remaining) coverage.issues.push(issue({ file, repo: '', language: languageOf(file),
      status: 'skipped', reason: 'RESCAN_NOT_FOUND', sizeBytes: null, limitBytes: null }));
    coverage.complete = coverage.issues.length === 0;
    const reasons = new Map();
    for (const item of coverage.issues) reasons.set(item.reason, (reasons.get(item.reason) || 0) + 1);
    for (const [reason, n] of reasons) warnings.push(reason + ' (' + n + '). See scanCoverage.issues before narrowing regression.');
    return coverage;
  }
  return { discover, finish };
}

/** Never let a growing file exceed its stat-time budget. @param {Candidate} c */
export function readSource(c) {
  if (c.status !== 'parsed' || c.sizeBytes === null) return null;
  try {
    return readSizedSource(c.filePath, c.sizeBytes);
  } catch {
    c.status = 'failed';
    c.reason = 'READ_FAILED';
    return null;
  }
}
