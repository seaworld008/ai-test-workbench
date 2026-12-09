// @ts-check
import { sanitizeUntrustedDomText } from './safety.mjs';

/** @typedef {{ event: number, path: string | null, httpStatus?: number }} Witness */
/** @typedef {{ id: string, violations: number, firstViolation: Witness | null }} Property */

/**
 * Only retain a bounded, sanitized pathname in the first counterexample.
 * @param {string} url
 */
function documentPath(url) {
  const parsed = URL.parse(url);
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) return null;
  return sanitizeUntrustedDomText(parsed.pathname).slice(0, 256);
}

/**
 * Passive checks over the finite event stream of the existing read-only crawl.
 * Keep the first counterexample per property, even if later visits succeed.
 * @param {'live' | 'import'} source
 */
export function createBrowserPropertyMonitor(source) {
  /** @type {Property} */
  const http = { id: 'noDocumentHttpErrors', violations: 0, firstViolation: null };
  /** @type {Property} */
  const js = { id: 'noUncaughtPageErrors', violations: 0, firstViolation: null };
  let event = 0;
  let documentResponses = 0;
  let failedNavigations = 0;

  return {
    /** @param {string} url @param {number} status */
    documentResponse(url, status) {
      event++;
      documentResponses++;
      if (status >= 400) {
        http.violations++;
        http.firstViolation ??= { event, path: documentPath(url), httpStatus: status };
      }
    },
    /** @param {string} url */
    pageError(url) {
      event++;
      js.violations++;
      js.firstViolation ??= { event, path: documentPath(url) };
    },
    navigationFailed() {
      failedNavigations++;
    },
    /** @param {number} sampledPages */
    finish(sampledPages) {
      const checks = [http, js].map((p) => ({ ...p }));
      const covered = source === 'live' && documentResponses > 0 && sampledPages > 0 && failedNavigations === 0;
      const status = checks.some((p) => p.violations > 0) ? 'violated' : covered ? 'satisfied' : 'inconclusive';
      return { source, status, documentResponses, sampledPages, failedNavigations, checks };
    },
  };
}
