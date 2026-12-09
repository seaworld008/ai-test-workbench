// @ts-check
import { waitPageSettled } from './transition-wait.mjs';

/**
 * Runs a strictly read-only round-trip scroll-position restoration check on a scrollable route:
 * measures scrollHeight/clientHeight, scrolls non-zero offsets, navigates to an adjacent route,
 * returns to `currentRoute`, records `before` vs `after` scroll offsets, and resets scroll to 0.
 * Returns `null` if no scrollable container (> 50px overflow) or adjacent route exists.
 * @param {any} page
 * @param {{ portalLabel: string, currentRoute: string, adjacentRoute: string | null, topology: any }} params
 */
export async function runScrollRestorationProbe(page, { portalLabel, currentRoute, adjacentRoute, topology }) {
  if (!adjacentRoute || adjacentRoute === currentRoute) return null;

  const before = await page
    .evaluate(async () => {
      const candidates = [
        { selector: 'window', el: document.scrollingElement },
        { selector: '.el-table__body-wrapper', el: document.querySelector('.el-table__body-wrapper') },
        { selector: '.ant-table-body', el: document.querySelector('.ant-table-body') },
        { selector: '.app-main', el: document.querySelector('.app-main') },
      ];
      /** @type {Array<{ selector: string, beforeScrollTop: number, scrollHeight: number, clientHeight: number }>} */
      const scrolled = [];
      for (const item of candidates) {
        const el = item.el;
        if (!el || el.scrollHeight <= el.clientHeight + 50) continue;
        const target = Math.min(200, Math.floor((el.scrollHeight - el.clientHeight) * 0.5));
        if (target < 20) continue;
        if (item.selector === 'window') window.scrollTo(0, target);
        else el.scrollTop = target;
        scrolled.push({
          selector: item.selector,
          beforeScrollTop: item.selector === 'window' ? window.scrollY : el.scrollTop,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
        });
      }
      if (scrolled.length === 0) return [];
      await new Promise((r) => setTimeout(r, 150));
      return scrolled.map((s) => ({
        ...s,
        beforeScrollTop:
          s.selector === 'window'
            ? window.scrollY
            : (document.querySelector(s.selector)?.scrollTop ?? s.beforeScrollTop),
      }));
    })
    .catch(() => []);

  if (!Array.isArray(before) || before.length === 0 || before.every((c) => c.beforeScrollTop === 0)) {
    return null;
  }

  const pushSpa = async (/** @type {string} */ dest) =>
    page
      .evaluate(async (/** @type {string} */ route) => {
        const appEl = /** @type {any} */ (document.querySelector('#app'));
        const router = appEl?.__vue__?.$router || appEl?.__vue_app__?.config?.globalProperties?.$router;
        if (router && typeof router.push === 'function') {
          await router.push(route).catch(() => {});
          return true;
        }
        return false;
      }, dest)
      .catch(() => false);

  const leftViaSpa = await pushSpa(adjacentRoute);
  if (!leftViaSpa) return null;
  await waitPageSettled(page, adjacentRoute, topology, { afterSpaNav: true, expectedRoute: adjacentRoute });

  await pushSpa(currentRoute);
  await waitPageSettled(page, currentRoute, topology, { afterSpaNav: true, expectedRoute: currentRoute });

  const after = await page
    .evaluate(async (/** @type {Array<{ selector: string, beforeScrollTop: number }>} */ measured) => {
      await new Promise((r) => setTimeout(r, 250));
      const out = measured.map((m) => {
        const afterVal =
          m.selector === 'window'
            ? window.scrollY
            : (document.querySelector(m.selector)?.scrollTop ?? 0);
        return {
          selector: m.selector,
          beforeScrollTop: m.beforeScrollTop,
          afterScrollTop: afterVal,
          restored: afterVal >= m.beforeScrollTop * 0.5,
        };
      });
      window.scrollTo(0, 0);
      for (const m of measured) {
        if (m.selector !== 'window') {
          const el = document.querySelector(m.selector);
          if (el) el.scrollTop = 0;
        }
      }
      return out;
    }, before)
    .catch(() => []);

  if (!Array.isArray(after) || after.length === 0) return null;
  const restored = after.some((c) => c.restored);
  return {
    portal: portalLabel,
    route: currentRoute,
    comparedWith: adjacentRoute,
    containers: after,
    restored,
  };
}
