// @ts-check
import { closeVisibleOverlays } from './transition-wait.mjs';
import { sanitizeUntrustedDomText } from './safety.mjs';

export const PORTAL_CIRCUIT_BREAKER_REASON = 'AUTH_SWITCH_BLOCKED_OR_UNAUTHORIZED';
export const PORTAL_AUTH_EXCHANGE_RE = /(?:refresh[-_]?token|switch[-_]?tenant|exchange[-_]?token)/i;

/**
 * Waits cleanly after clicking a tenant/platform switcher until interstitial routes such as `/loading`
 * complete and either the portal title, pathname, or router links hydrate.
 * @param {any} page
 * @param {{ beforeUrl?: string, beforePortalTitle?: string, timeoutMs?: number }} [options]
 * @returns {Promise<{ settled: boolean, currentTitle: string, currentPath: string }>}
 */
export async function waitForPortalSwitchSettled(page, options = {}) {
  const beforeUrl = String(options.beforeUrl || '');
  const beforeTitle = String(options.beforePortalTitle || '');
  const timeoutMs = Math.max(1_000, Math.min(20_000, Number(options.timeoutMs || 12_000)));
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const snap = await page
      .evaluate(() => {
        const title = document.querySelector('.sidebar-title')?.textContent?.trim() || '';
        const pathname = window.location.pathname || '/';
        const appEl = /** @type {any} */ (document.querySelector('#app'));
        const routersCount = Array.isArray(appEl?.__vue__?.$store?.getters?.sidebarRouters)
          ? appEl.__vue__.$store.getters.sidebarRouters.length
          : 0;
        const navCount = document.querySelectorAll('.el-menu-item, .menu-row a, nav a').length;
        return { title, pathname, href: window.location.href, routersCount, navCount };
      })
      .catch(() => null);

    if (snap && !/^\/(?:loading|redirect)(?:\/|$)/i.test(snap.pathname)) {
      const changed =
        (beforeTitle && snap.title && snap.title !== beforeTitle) ||
        (beforeUrl && snap.href !== beforeUrl);
      if (changed && (snap.routersCount > 0 || snap.navCount > 0)) {
        return { settled: true, currentTitle: snap.title, currentPath: snap.pathname };
      }
    }
    await page.waitForTimeout(250).catch(() => {});
  }

  const finalSnap = await page
    .evaluate(() => ({
      title: document.querySelector('.sidebar-title')?.textContent?.trim() || '',
      pathname: window.location.pathname || '/',
    }))
    .catch(() => ({ title: '', pathname: '/' }));
  return { settled: false, currentTitle: finalSnap.title, currentPath: finalSnap.pathname };
}

/**
 * Probes generic multi-portal / tenant / workspace switcher drawers or popovers and `/console` portal cards,
 * returning discovered switchable portal entries.
 * @param {any} page
 * @returns {Promise<{ selector: string | null, options: string[], currentPortalTitle: string }>}
 */
export async function discoverPortalSwitcherOptions(page) {
  const currentPortalTitle = await page
    .evaluate(() => document.querySelector('.sidebar-title')?.textContent?.trim() || '')
    .catch(() => '');
  const switcherSelectors = [
    '.sidebar-logo-container',
    '[class*="tenant-switch"]',
    '[class*="workspace-switch"]',
    '[class*="org-switch"]',
    '[class*="portal-switch"]',
    '[class*="school-switch"]',
    '[data-testid*="tenant-switcher"]',
    '[data-testid*="workspace-switcher"]',
  ];
  /** @type {{ clicked: boolean, selector: string | null }} */
  const found = await page
    .evaluate((/** @type {string[]} */ sels) => {
      for (const sel of sels) {
        const el = /** @type {HTMLElement | null} */ (document.querySelector(sel));
        if (el && el.offsetParent !== null) {
          el.click();
          return { clicked: true, selector: sel };
        }
      }
      return { clicked: false, selector: null };
    }, switcherSelectors)
    .catch(() => ({ clicked: false, selector: null }));

  if (!found.clicked) {
    // Also probe static hub portal cards (e.g. multi-platform `/console` selector screen)
    const hubOptions = await page
      .evaluate(() =>
        Array.from(document.querySelectorAll('.page .list .item .name, [data-portal-card] .name'))
          .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim())
          .filter(Boolean)
          .slice(0, 20)
      )
      .catch(() => []);
    return {
      selector: hubOptions.length > 0 ? '.page .list .item' : null,
      options: hubOptions,
      currentPortalTitle,
    };
  }
  await page.waitForTimeout(450).catch(() => {});

  /** @type {string[]} */
  const optionsFound = await page
    .evaluate(() => {
      const overlay = Array.from(
        document.querySelectorAll('.el-drawer, .el-dialog, .ant-drawer, .ant-modal, [role="dialog"], [role="listbox"], .el-popover')
      ).find((el) => {
        const h = /** @type {HTMLElement} */ (el);
        return h.offsetParent !== null && getComputedStyle(h).display !== 'none';
      });
      if (!overlay) return [];
      const items = Array.from(
        overlay.querySelectorAll(
          '[role="option"], [data-portal], [data-tenant], li, button, [class*="item"], [class*="school"], [class*="tenant"], [class*="workspace"], .el-card'
        )
      )
        .filter((el) => {
          const h = /** @type {HTMLElement} */ (el);
          if (h.offsetParent === null) return false;
          const txt = (h.textContent || '').replace(/\s+/g, ' ').trim();
          if (!txt || txt.length > 60) return false;
          if (/^(关闭|取消|确定|保存|进入平台|close|cancel|ok)$/i.test(txt)) return false;
          if (h.querySelector('[role="option"], [data-portal], [data-tenant]')) return false;
          return true;
        })
        .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim());
      return [...new Set(items)].slice(0, 20);
    })
    .catch(() => []);

  await closeVisibleOverlays(page);
  return { selector: found.selector, options: optionsFound, currentPortalTitle };
}

/** @param {any} page @param {string} selector @param {string} optionLabel @returns {Promise<boolean>} */
export async function switchPortalOption(page, selector, optionLabel) {
  const beforeState = await page
    .evaluate(() => ({
      beforeUrl: window.location.href,
      beforePortalTitle: document.querySelector('.sidebar-title')?.textContent?.trim() || '',
    }))
    .catch(() => ({ beforeUrl: '', beforePortalTitle: '' }));

  const clicked = await page
    .evaluate(
      async (/** @type {{ sel: string, optText: string }} */ { sel, optText }) => {
        if (sel === '.page .list .item') {
          const card = Array.from(document.querySelectorAll('.page .list .item')).find((el) =>
            (el.textContent || '').replace(/\s+/g, ' ').includes(optText)
          );
          const btn = card?.querySelector('.btn, button') || card;
          if (!btn) return false;
          /** @type {HTMLElement} */ (btn).click();
          return true;
        }
        const trigger = /** @type {HTMLElement | null} */ (document.querySelector(sel));
        if (!trigger) return false;
        trigger.click();
        await new Promise((r) => setTimeout(r, 400));
        const overlay = Array.from(
          document.querySelectorAll('.el-drawer, .el-dialog, .ant-drawer, .ant-modal, [role="dialog"], [role="listbox"], .el-popover')
        ).find((el) => {
          const h = /** @type {HTMLElement} */ (el);
          return h.offsetParent !== null && getComputedStyle(h).display !== 'none';
        });
        if (!overlay) return false;
        const match = Array.from(
          overlay.querySelectorAll(
            '[role="option"], [data-portal], [data-tenant], li, button, [class*="item"], [class*="school"], [class*="tenant"], [class*="workspace"], .el-card'
          )
        ).find((el) => (el.textContent || '').replace(/\s+/g, ' ').trim() === optText);
        if (!match) return false;
        /** @type {HTMLElement} */ (match).click();
        return true;
      },
      { sel: selector, optText: optionLabel }
    )
    .catch(() => false);

  if (!clicked) return false;
  await waitForPortalSwitchSettled(page, beforeState);
  return true;
}

/**
 * Returns deduplicated blocked auth/token-exchange POST endpoints observed during portal switch probing
 * so reports can guide human review for `EXPLORE_SAFE_POST_PATHS`.
 * @param {Array<{ method?: string, endpoint?: string }>} blockedWriteRequests
 * @returns {string[]}
 */
export function collectBlockedAuthExchangeEndpoints(blockedWriteRequests) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const r of blockedWriteRequests || []) {
    const ep = String(r?.endpoint || '').trim();
    if (String(r?.method || '').toUpperCase() === 'POST' && ep && PORTAL_AUTH_EXCHANGE_RE.test(ep)) {
      out.add(ep.split('?')[0]);
    }
  }
  return [...out];
}

/**
 * Checks whether a portal switch triggered a blocked auth/token-exchange POST request.
 * @param {Array<{ method?: string, endpoint?: string }>} blockedWriteRequests
 * @param {number} beforeCount
 * @returns {{ tripped: boolean, reason: string | null, endpoint: string | null }}
 */
export function detectBlockedPortalAuthExchange(blockedWriteRequests, beforeCount) {
  const recent = (blockedWriteRequests || []).slice(Math.max(0, beforeCount));
  const hit = recent.find(
    (r) => String(r?.method || '').toUpperCase() === 'POST' && PORTAL_AUTH_EXCHANGE_RE.test(String(r?.endpoint || ''))
  );
  if (!hit) return { tripped: false, reason: null, endpoint: null };
  return {
    tripped: true,
    reason: PORTAL_CIRCUIT_BREAKER_REASON,
    endpoint: String(hit.endpoint || ''),
  };
}

/**
 * Trips the sub-portal circuit breaker when the first 3 probed routes all fail with HTTP 401/403
 * or envelope `{ code: 401 | 403 }`.
 * @param {{ isPrimaryPortal: boolean, probedCount: number, unauthorizedInFirstThree: number }} stats
 */
export function shouldTripPortalUnauthorizedBreaker(stats) {
  return !stats.isPrimaryPortal && stats.probedCount <= 3 && stats.probedCount >= 3 && stats.unauthorizedInFirstThree >= 3;
}

/**
 * Traverses candidate portal switcher options within the configured portal/page budgets
 * while enforcing the auth-exchange circuit breaker.
 * @param {{ page: any, switcherInfo: { selector?: string | null, options: string[] }, candidatePortals: string[], perPortalBudget: number, globalPageCap: number, topology: Record<string, any>, portalMap: Map<string, any>, observers: any, waitPageSettled: (page: any, reason: string, topology: any) => Promise<any>, crawlPortalContext: (portalLabel: string, initialRoute: string, portalPageBudget: number, isPrimaryPortal: boolean) => Promise<{ crawledInPortal: number, abortedReason: string | null }> }} ctx
 */
export async function traverseCandidatePortals(ctx) {
  const { page, switcherInfo, candidatePortals, perPortalBudget, globalPageCap, topology, portalMap, observers, waitPageSettled, crawlPortalContext } = ctx;
  for (const optionLabel of candidatePortals) {
    if (topology.pages.length >= globalPageCap) break;
    const beforeBlockedCount = topology.blockedWriteRequests.length;
    const switched = await switchPortalOption(page, switcherInfo.selector || '', optionLabel);
    if (!switched) continue;
    await waitPageSettled(page, `portal:${optionLabel}`, topology);
    await observers.awaitRouteTelemetry();
    const blockedAuth = detectBlockedPortalAuthExchange(topology.blockedWriteRequests, beforeBlockedCount);
    if (blockedAuth.tripped) {
      topology.portalCircuitBreakers.push({
        portal: optionLabel,
        abortedReason: PORTAL_CIRCUIT_BREAKER_REASON,
        detail: `Blocked auth/token-exchange POST ${blockedAuth.endpoint}`,
      });
      portalMap.set(`switcher-option:${optionLabel}`, {
        name: sanitizeUntrustedDomText(optionLabel),
        mode: 'portal-aborted',
        abortedReason: PORTAL_CIRCUIT_BREAKER_REASON,
        notes: `Circuit-breaker tripped on blocked auth exchange (${blockedAuth.endpoint}).`,
      });
      continue;
    }
    const afterSwitchPath = new URL(page.url()).pathname + new URL(page.url()).search;
    const subRes = await crawlPortalContext(optionLabel, afterSwitchPath, perPortalBudget, false);
    portalMap.set(`switcher-option:${optionLabel}`, {
      name: sanitizeUntrustedDomText(optionLabel),
      mode: subRes.abortedReason ? 'portal-aborted' : 'portal-explored',
      ...(subRes.abortedReason ? { abortedReason: subRes.abortedReason } : {}),
      notes: subRes.abortedReason
        ? `Circuit-breaker tripped (${subRes.abortedReason}) after ${subRes.crawledInPortal} route(s).`
        : `Switched via ${switcherInfo.selector}; explored ${subRes.crawledInPortal} route(s).`,
    });
  }
}
