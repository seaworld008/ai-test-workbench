// @ts-check
import { TRACE_EVENT_LIMIT, violatedProperty } from './trace-model.mjs';
/** @import { FailureTrace, Observation } from './trace-model.mjs' */
import { sanitizeUntrustedDomText } from './safety.mjs';
import { evaluateRouteArrival } from './route-arrival.mjs';

export { evaluateRouteArrival };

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
  let visitedRoutes = 0;
  let unreachedRoutes = 0;
  /** @type {{ expected: string | null, actual: string | null } | null} */
  let firstUnreached = null;

  /** @type {Observation[]} */
  const events = [];
  /** @type {Map<string, number>} */
  const routes = new Map();
  /** @param {string | null} path */
  function routeRef(path) {
    if (path === null) return null;
    let id = routes.get(path);
    if (id === undefined) {
      id = routes.size + 1;
      routes.set(path, id);
    }
    return id;
  }

  return {
    /** @param {string} url @param {number} status */
    documentResponse(url, status) {
      event++;
      documentResponses++;
      const path = event <= TRACE_EVENT_LIMIT || (status >= 400 && !http.firstViolation) ? documentPath(url) : null;
      if (event <= TRACE_EVENT_LIMIT) events.push({ event, kind: 'document', route: routeRef(path), httpStatus: status });
      if (violatedProperty('document', status)) {
        http.violations++;
        http.firstViolation ??= { event, path, httpStatus: status };
      }
    },
    /** @param {string} url */
    pageError(url) {
      event++;
      const path = event <= TRACE_EVENT_LIMIT || !js.firstViolation ? documentPath(url) : null;
      if (event <= TRACE_EVENT_LIMIT) events.push({ event, kind: 'page-error', route: routeRef(path) });
      js.violations++;
      js.firstViolation ??= { event, path };
    },
    /** @param {string} snapshotId @returns {FailureTrace | null} */
    failureTrace(snapshotId) {
      if (source !== 'live' || !(http.violations || js.violations)) return null;
      return {
        schemaVersion: 1, snapshotId, property: null, observedEvents: event, events: [...events],
        expected: {
          noDocumentHttpErrors: { count: http.violations, firstEvent: http.firstViolation?.event ?? null },
          noUncaughtPageErrors: { count: js.violations, firstEvent: js.firstViolation?.event ?? null },
        },
      };
    },
    navigationFailed() {
      failedNavigations++;
    },
    /** @param {string} expectedUrl @param {string} actualUrl @param {{ allowRootRedirect?: boolean }} [options] */
    routeVisited(expectedUrl, actualUrl, options) {
      const arrival = evaluateRouteArrival(expectedUrl, actualUrl, options);
      visitedRoutes++;
      if (!arrival.reached) {
        unreachedRoutes++;
        firstUnreached ??= { expected: arrival.expected, actual: arrival.actual };
      }
      return arrival.reached;
    },
    /** @param {number} sampledPages */
    finish(sampledPages) {
      const checks = [http, js].map((p) => ({ ...p }));
      /** @type {string[]} */
      const gaps = [];
      if (source !== 'live') gaps.push('imported-snapshot');
      if (documentResponses === 0) gaps.push('no-document-response');
      if (sampledPages === 0) gaps.push('no-sampled-pages');
      if (failedNavigations > 0) gaps.push('navigation-failed');
      if (unreachedRoutes > 0) gaps.push('target-not-reached');
      const status = checks.some((p) => p.violations > 0) ? 'violated' : gaps.length === 0 ? 'satisfied' : 'inconclusive';
      return {
        source, status, documentResponses, sampledPages, failedNavigations,
        arrival: { visitedRoutes, unreachedRoutes, firstUnreached: firstUnreached && { ...firstUnreached } },
        inconclusiveReasons: status === 'inconclusive' ? gaps : [],
        checks,
      };
    },
  };
}
