// @ts-check
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isLoopbackHttpUrl, loadRuntimeConfig } from '../core/runtime-config.mjs';
import { redactSecrets } from '../core/redact.mjs';
import {
  capturePageSnapshot,
  evictSpaViewCaches,
  expandCollapsedMenus,
  explorePageTabs,
  exploreSafeReadonlyDialogs,
} from './dom-probes.mjs';
import { attachExploreObservers } from './observers.mjs';
import {
  PORTAL_CIRCUIT_BREAKER_REASON,
  collectBlockedAuthExchangeEndpoints,
  discoverPortalSwitcherOptions,
  shouldTripPortalUnauthorizedBreaker,
  traverseCandidatePortals,
} from './portal-switcher.mjs';
import {
  MAX_EXPLORE_PAGES,
  classifyActionSafety,
  createStratifiedRouteQueue,
  isNonCrawlableSystemRoute,
  sanitizeUntrustedDomText,
} from './safety.mjs';
import { buildCrawledPageEntry, createInitialTopology } from './topology-builder.mjs';
import { runScrollRestorationProbe } from './scroll-probe.mjs';
import { navigateExploreRoute, waitPageSettled } from './transition-wait.mjs';

/** @param {string} filePath */
function loadJsonIfValid(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Runs a bounded, strictly read-only multi-portal crawl inside a Playwright browser instance.
 * Enforces HTTP/WebSocket egress & mutation firewalls and captures topology + redacted ARIA snapshots.
 * @param {{ browser: any, safety: any, guardConfig: any, sessionData: any, userAuthPath: string, maxPages: number, exploreTabs: boolean, exploreDialogs: boolean, explorePortals: boolean, maxTabsPerPage: number, maxDialogsPerPage: number, maxPortals: number, entryPath: string, portalMode?: string, maxPagesPerPortal?: number, probeScroll?: boolean, evictCacheEvery?: number }} params
 */
export async function executeExploreCrawl({
  browser,
  safety,
  guardConfig,
  sessionData,
  userAuthPath,
  maxPages,
  exploreTabs,
  exploreDialogs,
  explorePortals,
  maxTabsPerPage,
  maxDialogsPerPage,
  maxPortals,
  entryPath,
  portalMode = 'sampled',
  maxPagesPerPortal,
  probeScroll = false,
  evictCacheEvery = 15,
}) {
  const baseOrigin = new URL(safety.baseURL).origin;
  const exploredAt = new Date().toISOString();
  const snapshotId = `exp_${crypto.randomBytes(6).toString('hex')}`;
  const isFullPortalMode = portalMode === 'full' || Number(maxPagesPerPortal || 0) > 0;
  const effectivePerPortalCap = isFullPortalMode
    ? Math.max(1, Math.min(MAX_EXPLORE_PAGES, Number(maxPagesPerPortal || maxPages)))
    : maxPages;
  const globalPageCap = isFullPortalMode
    ? Math.min(MAX_EXPLORE_PAGES * Math.max(1, maxPortals), effectivePerPortalCap * Math.max(1, maxPortals))
    : maxPages;
  const topology = createInitialTopology({
    snapshotId,
    baseURL: safety.baseURL,
    exploredAt,
    maxPages,
    exploreOptions: {
      exploreTabs,
      exploreDialogs,
      explorePortals,
      maxTabsPerPage,
      maxDialogsPerPage,
      maxPortals,
      portalMode: isFullPortalMode ? 'full' : 'sampled',
      ...(maxPagesPerPortal ? { maxPagesPerPortal: Number(maxPagesPerPortal) } : {}),
      probeScroll: Boolean(probeScroll),
    },
  });

  /** @type {Record<string, any>} */
  const contextOpts = {
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
  };
  if (loadJsonIfValid(userAuthPath)) {
    contextOpts.storageState = userAuthPath;
  }

  const context = await browser.newContext(contextOpts);
  const qaDirForRuntime = userAuthPath ? path.resolve(userAuthPath, '..', '..', '..') : null;
  if (qaDirForRuntime && isLoopbackHttpUrl(safety.baseURL)) {
    const rt = loadRuntimeConfig(qaDirForRuntime);
    const authCfg = rt.ok ? rt.config?.auth : null;
    if (authCfg?.loginEndpoint && authCfg.email && authCfg.password && !loadJsonIfValid(userAuthPath)) {
      try {
        const loginUrl = new URL(authCfg.loginEndpoint, safety.baseURL).toString();
        await context.request.post(loginUrl, {
          data: { email: authCfg.email, password: authCfg.password },
        });
      } catch {
        // non-fatal loopback warmup attempt
      }
    }
  }
  const observers = await attachExploreObservers({
    context,
    safety,
    guardConfig,
    sessionData,
    topology,
    entryPath,
  });
  const { page } = observers;

  /** @type {Set<string>} */
  const visited = new Set();
  /** @type {Set<string>} */
  const stackSet = new Set();
  /** @type {Set<string>} */
  const authKeysSet = new Set();
  /** @type {Map<string, { name: string, mode: string, id?: string | number, abortedReason?: string | null, notes?: string }>} */
  const portalMap = new Map();

  /** @param {string} portalLabel @param {string} initialRoute @param {number} portalPageBudget @param {boolean} isPrimaryPortal */
  const crawlPortalContext = async (portalLabel, initialRoute, portalPageBudget, isPrimaryPortal) => {
    const routeQueue = createStratifiedRouteQueue();
    routeQueue.enqueue(initialRoute, 'primary');
    let crawledInPortal = 0;
    let probedInPortal = 0;
    let unauthorizedInFirstThree = 0;
    /** @type {string | null} */
    let abortedReason = null;
    let effectivePortalBudget = portalPageBudget;
    let consecutiveAuthRedirects = 0;
    let capturedAuthPortalOnce = false;
    let scrollProbedInPortal = false;
    /** @type {Record<string, { module?: string, title?: string }>} */
    const routeMetaMap = {};
    /** @type {{ selector: string | null, options: string[], currentPortalTitle?: string }} */
    let switcherInfo = { selector: null, options: [] };

    while (routeQueue.size() > 0 && topology.pages.length < globalPageCap && crawledInPortal < effectivePortalBudget) {
      const nextRoute = routeQueue.dequeue();
      if (!nextRoute) break;
      const targetUrl = new URL(nextRoute, safety.baseURL).toString();
      const expectedPathname = new URL(targetUrl).pathname;
      const normalizedKey = expectedPathname + new URL(targetUrl).search;
      const visitKey = `${portalLabel}::${normalizedKey}`;
      if (visited.has(visitKey)) continue;
      visited.add(visitKey);
      observers.beginRoute(normalizedKey);
      const navResult = await navigateExploreRoute(page, {
        targetUrl,
        normalizedKey,
        portalLabel,
        useSpa: crawledInPortal > 0,
        shouldGoto: isPrimaryPortal,
        topology,
        redactSecrets,
      });
      if (!navResult.ok || navResult.routerError) observers.properties.navigationFailed();
      if (!navResult.ok) continue;

      await waitPageSettled(page, normalizedKey, topology, {
        afterSpaNav: navResult.usedSpaNavigation,
        expectedRoute: normalizedKey,
      });
      await observers.awaitRouteTelemetry();
      if (crawledInPortal === 0) {
        await expandCollapsedMenus(page);
      }

      let ariaSnapshot = '';
      try {
        const rootLoc = page.locator('main, [role="main"], .app-main, body').first();
        if (typeof rootLoc.ariaSnapshot === 'function') {
          ariaSnapshot = redactSecrets(await rootLoc.ariaSnapshot({ timeout: 3_000 }));
        }
      } catch {
        ariaSnapshot = '';
      }

      const snap = await capturePageSnapshot(page);
      observers.properties.routeVisited(targetUrl, page.url(), { allowRootRedirect: isPrimaryPortal && crawledInPortal === 0 });
      Object.assign(routeMetaMap, snap.routeMeta || {});
      const routeErrors = typeof observers.getRouteErrors === 'function' ? observers.getRouteErrors() : { pageErrors: [], consoleErrors: [] };
      const allRouteRuntimeErrors = [...(routeErrors.pageErrors || []), ...(routeErrors.consoleErrors || [])];
      const missingModuleErr = allRouteRuntimeErrors.find((e) => /Cannot find module/i.test(e));

      if (
        (crawledInPortal > 0 &&
          snap.actualPath &&
          snap.actualPath !== expectedPathname &&
          !/\/(login|signin|sso|auth|401|403)\b/i.test(snap.actualPath)) ||
        missingModuleErr
      ) {
        const existingBr = topology.brokenRoutes.find((b) => b.portal === portalLabel && b.route === normalizedKey);
        if (!existingBr) {
          topology.brokenRoutes.push({
            portal: portalLabel,
            route: normalizedKey,
            actualPath: snap.actualPath,
            reason: missingModuleErr || `Expected pathname "${expectedPathname}" but browser remained on "${snap.actualPath}"`,
          });
        } else if (missingModuleErr && !/Cannot find module/i.test(existingBr.reason || '')) {
          existingBr.reason = `${existingBr.reason}; ${missingModuleErr}`;
        }
      }

      const tabsExplored =
        exploreTabs && maxTabsPerPage > 0 && snap.tabs.length > 1
          ? await explorePageTabs(page, maxTabsPerPage)
          : [];

      const dialogsExplored =
        exploreDialogs && maxDialogsPerPage > 0
          ? await exploreSafeReadonlyDialogs(page, snap.buttons, maxDialogsPerPage, targetUrl, normalizedKey, topology)
          : [];

      for (const tName of snap.tech) stackSet.add(tName);
      for (const k of snap.authKeyNames) authKeysSet.add(k);
      for (const dp of snap.detectedPortals || []) {
        portalMap.set(`${dp.mode}:${dp.id ?? dp.name}`, dp);
      }

      if (isPrimaryPortal && crawledInPortal === 0 && explorePortals) {
        switcherInfo = await discoverPortalSwitcherOptions(page);
        for (const optName of switcherInfo.options) {
          portalMap.set(`switcher-option:${optName}`, {
            name: sanitizeUntrustedDomText(optName),
            mode: 'switcher-option',
            notes: `Discovered via ${switcherInfo.selector}`,
          });
        }
        const plannedExtraPortals = Math.min(Math.max(0, maxPortals - 1), switcherInfo.options.length);
        if (!isFullPortalMode && plannedExtraPortals > 0 && maxPages > plannedExtraPortals + 1) {
          effectivePortalBudget = Math.max(1, Math.floor(maxPages / (1 + plannedExtraPortals)));
        }
      }

      const currentApiCounts = observers.getRouteApiCounts();
      const apisObserved = [...currentApiCounts.keys()];
      for (const [epPath, count] of currentApiCounts.entries()) {
        if (count >= 2) {
          topology.duplicateWaterfalls.push({ route: normalizedKey, endpoint: epPath, count });
        }
      }

      const readonlyButtons = snap.buttons.filter((b) => classifyActionSafety(b) === 'readonly');
      const mutationButtons = snap.buttons.filter((b) => classifyActionSafety(b) === 'mutation');
      const rMeta = routeMetaMap[expectedPathname] || routeMetaMap[normalizedKey] || null;

      const pageEntry = buildCrawledPageEntry({
        portalLabel,
        rMeta,
        normalizedKey,
        snap,
        allRouteRuntimeErrors,
        tabsExplored,
        dialogsExplored,
        readonlyButtons,
        mutationButtons,
        apisObserved,
        observedOperations: observers.operations(),
        ariaSnapshot,
      });

      const landedOnLogin =
        Boolean(snap.actualPath) &&
        (pageEntry.archetype === 'auth-portal' || /\/(login|signin|sso|auth)\b/i.test(snap.actualPath));
      const isAuthRedirect = landedOnLogin && snap.actualPath !== expectedPathname;

      if (isAuthRedirect) {
        topology.authRedirectCount += 1;
        if (!topology.authRedirectRoutes.includes(normalizedKey)) {
          topology.authRedirectRoutes.push(normalizedKey);
        }
        if (!topology.loginRoute) {
          topology.loginRoute = snap.actualPath;
        }
        if (crawledInPortal === 0) {
          topology.authRequired = true;
        }
        consecutiveAuthRedirects += 1;
      } else {
        consecutiveAuthRedirects = 0;
      }

      const isDuplicateLoginRedirect = isAuthRedirect && capturedAuthPortalOnce;
      if (landedOnLogin) {
        capturedAuthPortalOnce = true;
        if (!topology.loginRoute && snap.actualPath) topology.loginRoute = snap.actualPath;
      }

      if (!isDuplicateLoginRedirect) {
        topology.pages.push(pageEntry);
        crawledInPortal += 1;
      }

      probedInPortal += 1;
      if (
        !isPrimaryPortal &&
        probedInPortal <= 3 &&
        (observers.isRouteUnauthorized() || /\/(401|403)\b/.test(String(snap.actualPath || '')))
      ) {
        unauthorizedInFirstThree += 1;
      }
      if (shouldTripPortalUnauthorizedBreaker({ isPrimaryPortal, probedCount: probedInPortal, unauthorizedInFirstThree })) {
        abortedReason = PORTAL_CIRCUIT_BREAKER_REASON;
        topology.portalCircuitBreakers.push({
          portal: portalLabel,
          abortedReason,
          detail: 'First 3 probed sub-portal routes all returned 401/403',
        });
        break;
      }

      // Stop burning page budget when an unauthenticated session redirects repeatedly to the same login screen
      if (consecutiveAuthRedirects >= 4) {
        topology.authRequired = true;
        break;
      }

      const enqueueLinks = (/** @type {string[]} */ links, /** @type {'primary' | 'secondary' | 'fallback'} */ tier) => {
        for (const rawHref of links || []) {
          try {
            const resolved = new URL(rawHref, safety.baseURL);
            if (resolved.origin !== baseOrigin) continue;
            if (isNonCrawlableSystemRoute(resolved.pathname)) continue;
            const rel = resolved.pathname + resolved.search;
            if (!visited.has(`${portalLabel}::${rel}`)) {
              routeQueue.enqueue(rel, tier);
            }
          } catch {
            // ignore malformed href
          }
        }
      };
      enqueueLinks(snap.primaryLinks || snap.discoveredLinks, 'primary');
      enqueueLinks(snap.secondaryLinks || [], 'secondary');
      enqueueLinks(snap.fallbackLinks || [], 'fallback');

      if (probeScroll && !scrollProbedInPortal && crawledInPortal >= 1 && !landedOnLogin && !missingModuleErr) {
        const portalPages = topology.pages.filter((p) => p.portal === portalLabel && p.route !== normalizedKey);
        const adjacent = portalPages[0]?.route || null;
        if (adjacent) {
          const probe = await runScrollRestorationProbe(page, { portalLabel, currentRoute: normalizedKey, adjacentRoute: adjacent, topology });
          if (probe) {
            topology.scrollProbeResults.push(probe);
            scrollProbedInPortal = true;
          }
        }
      }
      if (evictCacheEvery > 0 && crawledInPortal > 0 && crawledInPortal % evictCacheEvery === 0) {
        await evictSpaViewCaches(page);
      }
    }

    return { crawledInPortal, switcherInfo, abortedReason };
  };

  const primaryRes = await crawlPortalContext('default', entryPath, effectivePerPortalCap, true);

  if (
    explorePortals &&
    primaryRes.switcherInfo.selector &&
    primaryRes.switcherInfo.options.length > 0 &&
    topology.pages.length < globalPageCap
  ) {
    const candidatePortals = primaryRes.switcherInfo.options.slice(0, Math.max(0, maxPortals - 1));
    const perPortalBudget = isFullPortalMode
      ? effectivePerPortalCap
      : Math.max(1, Math.floor((maxPages - topology.pages.length) / Math.max(1, candidatePortals.length)));
    await traverseCandidatePortals({
      page,
      switcherInfo: primaryRes.switcherInfo,
      candidatePortals,
      perPortalBudget,
      globalPageCap,
      topology,
      portalMap,
      observers,
      waitPageSettled,
      crawlPortalContext,
    });
  }

  topology.techStack = [...stackSet];
  topology.authKeyNames = [...authKeysSet];
  topology.blockedApiHosts = observers.getBlockedApiHosts();
  topology.blockedAuthExchangeEndpoints = collectBlockedAuthExchangeEndpoints(topology.blockedWriteRequests);
  topology.portals =
    portalMap.size > 0
      ? [...portalMap.values()]
      : [
          {
            name: topology.pages[0]?.title || 'Default Web Context',
            mode: 'default',
            notes: `${topology.pages.length} route(s) explored cleanly.`,
          },
        ];

  return {
    ...topology, browserProperties: observers.properties.finish(topology.pages.length),
    failureTrace: observers.properties.failureTrace(snapshotId),
  };
}
