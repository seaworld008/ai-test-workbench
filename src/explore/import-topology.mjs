// @ts-check
import crypto from 'node:crypto';
import { createBrowserPropertyMonitor } from './browser-properties.mjs';
import {
  PAGE_ARCHETYPES, importA11y, importBaseUrl, importCount, importHost, importInt, importList, importMethod,
  importMultilineText, importRoute, importSnapshotId, importText, importTextList, importTimestamp, readBoundedImportFile,
} from './import-normalize.mjs';
import { detectPageArchetype, redactEndpointUrl } from './safety.mjs';

const MAX_PAGES = 5_000;
const MAX_ROWS = 2_000;

/**
 * Loads an external exploration JSON file (native `system-topology.json` or custom crawler output
 * with `routesData`/`consoleErrorGroups`) into canonical `ExploreTopology` format.
 * The file is untrusted: every field is rebuilt from an allowlist, strings are redacted and
 * flattened, routes are reduced to same-origin paths, and the snapshot ID is only kept when it
 * is safe to embed in a report file name.
 * @param {string} filePath
 */
export function loadImportedTopology(filePath) {
  const raw = JSON.parse(readBoundedImportFile(filePath));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Invalid topology JSON in ${filePath}`);
  }

  const base = importBaseUrl(raw.baseURL || raw.targetBaseUrl);
  const baseURL = base.toString();
  const providedSnapshotId = raw.snapshotId ?? null;
  const snapshotId = importSnapshotId(providedSnapshotId) || `exp_imp_${crypto.randomBytes(4).toString('hex')}`;
  /** @param {unknown} v */
  const route = (v) => importRoute(v, base);
  /** @param {unknown} v */
  const endpoint = (v) => importText(redactEndpointUrl(String(v || '')), 512);
  let skippedPages = 0;

  /** @param {any} p @param {string} portal @param {boolean} native */
  const normalizePage = (p, portal, native) => {
    const r = p && typeof p === 'object' ? route(p.route) : null;
    if (!r) {
      skippedPages++;
      return null;
    }
    const module = importText(p.module, 120);
    const title = importText(p.title, 200);
    const tableHeaders = importTextList(p.tableHeaders, 40, 80);
    const filterLabels = native ? importTextList(p.filterLabels, 40, 80) : [];
    const buttons = native ? importTextList(p.buttons, 60, 80) : [];
    const hasChart = Boolean(p.hasChart);
    const hasTable = Boolean(p.hasTable || tableHeaders.length > 0);
    const hasPasswordInput = native && Boolean(p.hasPasswordInput);
    const actualPath = route(p.actualPath) || r;
    const emptyStateText = native ? (p.emptyStateText ?? p.emptyText) : p.emptyText;
    const page = {
      portal,
      module,
      route: r,
      actualPath,
      component: native && p.component ? importText(p.component, 200) || null : null,
      title,
      breadcrumbs: native ? importTextList(p.breadcrumbs, 12, 80) : module ? [module, title] : [],
      tableHeaders,
      hasTable,
      tableRowCount: importCount(native ? (p.tableRowCount ?? p.rowCount) : p.rowCount),
      paginationTotal: p.paginationTotal ? importText(p.paginationTotal, 80) || null : null,
      emptyStateText: emptyStateText ? importText(emptyStateText, 200) || null : null,
      filterLabels,
      buttons,
      tabs: importTextList(p.tabs, 24, 80),
      tabsExplored: native ? importTextList(p.tabsExplored, 24, 80) : [],
      dialogsExplored: native
        ? importList(p.dialogsExplored, 12, (d) => (d && typeof d === 'object'
          ? { trigger: importText(d.trigger, 80), title: importText(d.title, 120), navigatedTo: route(d.navigatedTo) || undefined }
          : null))
        : [],
      readonlyButtons: native ? importTextList(p.readonlyButtons, 60, 80) : [],
      mutationButtons: native ? importTextList(p.mutationButtons, 60, 80) : [],
      errorToasts: importTextList(p.errorToasts, 20, 240),
      pageErrors: importTextList(p.pageErrors, 20, 500),
      kpiSummary: native ? importTextList(p.kpiSummary, 20, 120) : [],
      apisObserved: native ? importList(p.apisObserved, 60, endpoint) : [],
      hasPasswordInput,
      hasChart,
      a11y: native ? importA11y(p.a11y) : null,
      ariaSnapshot: native ? importMultilineText(p.ariaSnapshot) : null,
      archetype: '',
    };
    page.archetype = native && PAGE_ARCHETYPES.includes(p.archetype)
      ? p.archetype
      : detectPageArchetype({ route: r, actualPath, tableHeaders, filterLabels, buttons, hasChart, hasTable, hasPasswordInput });
    return page;
  };

  /** @type {any[]} */
  const normalizedPages = [];
  if (Array.isArray(raw.pages)) {
    for (const p of raw.pages.slice(0, MAX_PAGES)) {
      const page = normalizePage(p, importText(p?.portal, 120) || 'default', true);
      if (page) normalizedPages.push(page);
    }
  } else if (raw.routesData && typeof raw.routesData === 'object') {
    for (const [portalKey, list] of Object.entries(raw.routesData).slice(0, 50)) {
      if (!Array.isArray(list)) continue;
      const portal = importText(portalKey, 120) || 'default';
      for (const p of list.slice(0, MAX_PAGES)) {
        if (normalizedPages.length >= MAX_PAGES) break;
        const page = normalizePage(p, portal, false);
        if (page) normalizedPages.push(page);
      }
    }
  }

  const brokenRoutes = importList(raw.brokenRoutes, MAX_ROWS, (b) => {
    const r = b && typeof b === 'object' ? route(b.route) : null;
    return r ? { portal: importText(b.portal, 120) || 'default', route: r, actualPath: route(b.actualPath), reason: importText(b.reason, 240) } : null;
  });
  for (const p of normalizedPages) {
    if (p.actualPath !== p.route && !brokenRoutes.some((b) => b.portal === p.portal && b.route === p.route)) {
      brokenRoutes.push({ portal: p.portal, route: p.route, actualPath: p.actualPath, reason: `Expected "${p.route}" but remained on "${p.actualPath}"` });
    }
  }

  const consoleErrors = Array.isArray(raw.consoleErrors)
    ? importList(raw.consoleErrors, MAX_ROWS, (c) => {
      if (typeof c === 'string') return { route: '/', message: importText(c, 500) };
      if (!c || typeof c !== 'object') return null;
      return { route: route(c.route) || '/', ...(c.portal ? { portal: importText(c.portal, 120) } : {}), message: importText(c.message, 500) };
    })
    : importList(raw.consoleErrorGroups, MAX_ROWS, (g) => ({ route: '/', message: importText(g?.message, 500) }));

  const endpoints = importList(raw.endpoints, MAX_ROWS, (ep) => (ep && typeof ep === 'object'
    ? { method: importMethod(ep.method), endpoint: endpoint(ep.endpoint), status: importInt(ep.status ?? 200, 100, 999, 200) }
    : null));

  const portals = Array.isArray(raw.portals)
    ? importList(raw.portals, 100, (p) => (p && typeof p === 'object'
      ? {
          name: importText(p.name, 120) || 'default',
          mode: importText(p.mode, 40) || 'imported',
          ...(p.id !== undefined && p.id !== null && importText(p.id, 80) ? { id: importText(p.id, 80) } : {}),
          ...(p.abortedReason ? { abortedReason: importText(p.abortedReason, 120) } : {}),
          notes: importText(p.notes, 240),
        }
      : null))
    : [...new Set(normalizedPages.map((p) => p.portal))].map((name) => ({
        name,
        mode: 'imported',
        notes: `${normalizedPages.filter((p) => p.portal === name).length} imported route(s).`,
      }));

  /** @param {any} x */
  const routeOrRoot = (x) => route(x) || '/';
  return {
    snapshotId,
    baseURL,
    exploredAt: importTimestamp(raw.exploredAt || raw.generatedAt),
    readOnly: true,
    imported: true,
    importDiagnostics: {
      skippedPages,
      snapshotIdReplaced: providedSnapshotId !== null && providedSnapshotId !== snapshotId,
    },
    browserProperties: createBrowserPropertyMonitor('import').finish(0),
    maxPages: normalizedPages.length,
    techStack: Array.isArray(raw.techStack) ? importTextList(raw.techStack, 20, 40) : ['Vue'],
    authKeyNames: importTextList(raw.authKeyNames, 20, 80),
    portals,
    portalCircuitBreakers: importList(raw.portalCircuitBreakers, 100, (b) => (b && typeof b === 'object'
      ? { portal: importText(b.portal, 120), abortedReason: importText(b.abortedReason, 120), detail: importText(b.detail, 240) }
      : null)),
    pages: normalizedPages,
    brokenRoutes,
    endpoints,
    blockedWriteRequests: importList(raw.blockedWriteRequests, 50, (b) => (b && typeof b === 'object'
      ? {
          method: importMethod(b.method), endpoint: endpoint(b.endpoint), reason: b.reason ? importText(b.reason, 240) : null,
          ...(b.suspectedReadQueryPost === true ? { suspectedReadQueryPost: true } : {}),
        }
      : null)),
    blockedAuthExchangeEndpoints: [],
    blockedApiHosts: importList(raw.blockedApiHosts, 50, importHost),
    jsonCaptures: [],
    envelopeErrors: importList(raw.envelopeErrors, 50, (e) => (e && typeof e === 'object'
      ? {
          ...(e.portal ? { portal: importText(e.portal, 120) } : {}),
          route: routeOrRoot(e.route), method: importMethod(e.method), endpoint: endpoint(e.endpoint),
          httpStatus: importInt(e.httpStatus, 100, 999, 200), code: importInt(e.code, -1e9, 1e9, null), message: e.message ? importText(e.message, 240) : null,
        }
      : null)),
    queryAnomalies: importList(raw.queryAnomalies, MAX_ROWS, (q) => (q && typeof q === 'object'
      ? { route: routeOrRoot(q.route), detail: importText(q.detail, 240), endpoint: endpoint(q.endpoint) } : null)),
    duplicateWaterfalls: importList(raw.duplicateWaterfalls, MAX_ROWS, (d) => (d && typeof d === 'object'
      ? { route: routeOrRoot(d.route), endpoint: endpoint(d.endpoint), count: importCount(d.count, 1e6) } : null)),
    consoleErrors,
    firewallAbortedConsoleCount: importCount(raw.firewallAbortedConsoleCount),
    authRequired: Boolean(raw.authRequired),
    loginRoute: route(raw.loginRoute),
    authRedirectCount: importCount(raw.authRedirectCount),
    authRedirectRoutes: importList(raw.authRedirectRoutes, 200, route),
    serverErrors: importTextList(raw.serverErrors, MAX_ROWS, 240),
    scrollProbeResults: importList(raw.scrollProbeResults, 100, (s) => (s && typeof s === 'object'
      ? {
          portal: importText(s.portal, 120) || 'default', route: routeOrRoot(s.route), comparedWith: route(s.comparedWith),
          restored: s.restored !== false,
          containers: importList(s.containers, 10, (c) => (c && typeof c === 'object'
            ? { selector: importText(c.selector, 120), beforeScrollTop: importCount(c.beforeScrollTop), afterScrollTop: importCount(c.afterScrollTop), restored: c.restored !== false }
            : null)),
        }
      : null)),
    waitNotes: importList(raw.waitNotes, MAX_ROWS, (w) => (w && typeof w === 'object'
      ? { route: routeOrRoot(w.route), stage: importText(w.stage, 40), note: importText(w.note, 240) } : null)),
  };
}
