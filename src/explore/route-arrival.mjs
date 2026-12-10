// @ts-check
import { sanitizeUntrustedDomText } from './safety.mjs';

const AUTH_OR_ERROR_PATH = /\/(?:login|signin|sso|auth|passport|401|403|404|500|error)(?:[/?#]|$)/i;

/** @param {string} pathname */
function trimSlash(pathname) {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') || '/' : pathname;
}

/** @param {URL} url */
function hashRoute(url) {
  return url.hash.startsWith('#/') ? trimSlash(url.hash.slice(1).split('?')[0]) : null;
}

/** @param {URL} url */
function arrivalPath(url) {
  const hash = hashRoute(url);
  return sanitizeUntrustedDomText(url.pathname + (hash ? '#' + hash : '')).slice(0, 256);
}

/**
 * Decides whether the browser actually rendered the requested route. SPAs often answer every
 * path with HTTP 200 and then redirect on the client, so a clean HTTP/JS sample alone does not
 * show that the target page was observed. Only the root entry may redirect, and never to an
 * auth or error view.
 * @param {string} expectedUrl @param {string} actualUrl @param {{ allowRootRedirect?: boolean }} [options]
 * @returns {{ reached: boolean, expected: string | null, actual: string | null }}
 */
export function evaluateRouteArrival(expectedUrl, actualUrl, { allowRootRedirect = false } = {}) {
  const expected = URL.parse(expectedUrl);
  const actual = URL.parse(actualUrl);
  if (!expected || !actual || !['http:', 'https:'].includes(actual.protocol) || actual.origin !== expected.origin) {
    return { reached: false, expected: expected ? arrivalPath(expected) : null, actual: null };
  }
  const expectedHash = hashRoute(expected);
  const actualHash = hashRoute(actual);
  const samePath = trimSlash(expected.pathname) === trimSlash(actual.pathname);
  const sameHash = expectedHash === null || expectedHash === actualHash;
  // A hash router can redirect to its login view without changing the pathname.
  let reached = samePath && sameHash && !(expectedHash === null && actualHash !== null && AUTH_OR_ERROR_PATH.test(actualHash));
  if (!reached && allowRootRedirect && trimSlash(expected.pathname) === '/' && expectedHash === null) {
    reached = !AUTH_OR_ERROR_PATH.test(actual.pathname) && !AUTH_OR_ERROR_PATH.test(actualHash || '');
  }
  return { reached, expected: arrivalPath(expected), actual: arrivalPath(actual) };
}

/**
 * Explains why a measured navigation did not observe the requested page, or returns null.
 * @param {string} expectedUrl @param {string} actualUrl @param {number | null} status @param {string | null} error
 */
export function describeNavigationFailure(expectedUrl, actualUrl, status, error) {
  if (error) return `navigation error: ${error}`;
  if (status !== null && status >= 400) return `document HTTP ${status}`;
  const arrival = evaluateRouteArrival(expectedUrl, actualUrl, { allowRootRedirect: true });
  return arrival.reached ? null : `landed on ${arrival.actual ?? 'a non-http page'} instead of ${arrival.expected}`;
}
