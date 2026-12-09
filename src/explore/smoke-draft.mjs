// @ts-check
import { sanitizeUntrustedDomText } from './safety.mjs';

/**
 * Escapes single-quoted string literals safely for generated TypeScript spec templates.
 * @param {string} val
 */
function escSingleQuote(val) {
  return String(val || '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r?\n/g, ' ');
}

/**
 * Generates an AST-gate-compliant read-only Playwright smoke draft (`*.spec.ts.draft`)
 * grounded in discovered non-auth, non-broken topology routes and observed APIs / table headers.
 * @param {any} topology
 * @param {{ lang?: string }} [options]
 * @returns {string}
 */
export function generateExploreSmokeDraft(topology, options = {}) {
  const isZh = options.lang !== 'en';
  const brokenSet = new Set((topology?.brokenRoutes || []).map((/** @type {any} */ b) => String(b?.route || '')));
  const candidatePages = (topology?.pages || [])
    .filter((/** @type {any} */ p) => p && !p.hasPasswordInput && p.archetype !== 'auth-portal' && p.route && !brokenSet.has(p.route))
    .slice(0, 5);

  if (candidatePages.length === 0) {
    candidatePages.push({ route: '/', title: 'Home', tableHeaders: [], apisObserved: [] });
  }

  const blocks = candidatePages.map((/** @type {any} */ p, /** @type {number} */ idx) => {
    const route = escSingleQuote(p.route);
    const label = escSingleQuote(sanitizeUntrustedDomText(p.title || p.breadcrumbs?.[0] || p.route).slice(0, 48));
    const reqId = `REQ-EXPLORE-${String(idx + 1).padStart(3, '0')}`;
    const apiPath = Array.isArray(p.apisObserved) && p.apisObserved[0] ? escSingleQuote(String(p.apisObserved[0]).split('?')[0]) : null;
    const header = Array.isArray(p.tableHeaders) && p.tableHeaders[0]
      ? escSingleQuote(sanitizeUntrustedDomText(p.tableHeaders[0]).slice(0, 32))
      : null;

    const lines = [
      `  test('[${reqId}] ${isZh ? '只读巡检' : 'Read-only smoke'} ${label} (${route}) @critical', async ({ page }) => {`,
    ];
    if (apiPath) {
      lines.push(`    const apiPromise = page.waitForResponse((res) => res.url().includes('${apiPath}') && res.request().method() === 'GET');`);
    }
    lines.push(
      `    const navRes = await page.goto('${route}', { waitUntil: 'domcontentloaded' });`,
      `    expect(navRes?.status()).toBe(200);`,
      `    await expect(page).not.toHaveURL(/\\/(?:login|401|403|404)(?:\\/|$)/);`
    );
    if (apiPath) {
      lines.push(
        `    const apiRes = await apiPromise;`,
        `    expect(apiRes.status()).toBe(200);`
      );
    }
    if (header) {
      lines.push(`    await expect(page.getByText('${header}').first()).toBeVisible();`);
    } else {
      lines.push(`    await expect(page.locator('main, [role="main"], .app-main, body').first()).toBeVisible();`);
    }
    lines.push('  });');
    return lines.join('\n');
  });

  return [
    `import { test, expect } from '../fixtures/base';`,
    '',
    `test.describe('${isZh ? 'Explore 自动生成只读巡检草案' : 'Auto-Generated Read-Only Smoke Draft'}', () => {`,
    ...blocks,
    '});',
    '',
  ].join('\n');
}
