// @ts-check
import crypto from 'node:crypto';
import { createBrowserPropertyMonitor } from './browser-properties.mjs';
import fs from 'node:fs';
import { detectPageArchetype, redactEndpointUrl, sanitizeUntrustedDomText } from './safety.mjs';

/**
 * Loads and normalizes an external read-only exploration JSON file (supporting either native
 * `system-topology.json` OR custom multi-tenant crawler output with `routesData`/`consoleErrorGroups`)
 * into canonical `ExploreTopology` format with all endpoints redacted and untrusted DOM text sanitized.
 * @param {string} filePath
 */
export function loadImportedTopology(filePath) {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid topology JSON in ${filePath}`);
  }

  const baseURL = String(raw.baseURL || raw.targetBaseUrl || 'http://127.0.0.1').trim();
  const snapshotId = String(raw.snapshotId || `exp_imp_${crypto.randomBytes(4).toString('hex')}`);

  /** @type {any[]} */
  const normalizedPages = [];
  if (Array.isArray(raw.pages)) {
    for (const p of raw.pages) {
      if (!p || !p.route) continue;
      normalizedPages.push({
        portal: sanitizeUntrustedDomText(String(p.portal || 'default')),
        module: sanitizeUntrustedDomText(String(p.module || '')),
        route: String(p.route),
        actualPath: String(p.actualPath || p.route),
        component: p.component || null,
        title: sanitizeUntrustedDomText(String(p.title || '')),
        breadcrumbs: Array.isArray(p.breadcrumbs) ? p.breadcrumbs.map((/** @type {unknown} */ b) => sanitizeUntrustedDomText(String(b))) : [],
        tableHeaders: Array.isArray(p.tableHeaders) ? p.tableHeaders.map((/** @type {unknown} */ h) => sanitizeUntrustedDomText(String(h))) : [],
        hasTable: Boolean(p.hasTable || (Array.isArray(p.tableHeaders) && p.tableHeaders.length > 0)),
        tableRowCount: Number(p.tableRowCount ?? p.rowCount ?? 0),
        paginationTotal: p.paginationTotal ? sanitizeUntrustedDomText(String(p.paginationTotal)) : null,
        emptyStateText: (p.emptyStateText ?? p.emptyText) ? sanitizeUntrustedDomText(String(p.emptyStateText ?? p.emptyText)) : null,
        filterLabels: Array.isArray(p.filterLabels) ? p.filterLabels.map((/** @type {unknown} */ f) => sanitizeUntrustedDomText(String(f))) : [],
        buttons: Array.isArray(p.buttons) ? p.buttons : [],
        tabs: Array.isArray(p.tabs) ? p.tabs : [],
        tabsExplored: Array.isArray(p.tabsExplored) ? p.tabsExplored : [],
        dialogsExplored: Array.isArray(p.dialogsExplored) ? p.dialogsExplored : [],
        readonlyButtons: Array.isArray(p.readonlyButtons) ? p.readonlyButtons : [],
        mutationButtons: Array.isArray(p.mutationButtons) ? p.mutationButtons : [],
        errorToasts: Array.isArray(p.errorToasts) ? p.errorToasts.map((/** @type {unknown} */ t) => sanitizeUntrustedDomText(String(t))) : [],
        pageErrors: Array.isArray(p.pageErrors) ? p.pageErrors.map((/** @type {unknown} */ e) => sanitizeUntrustedDomText(String(e))) : [],
        kpiSummary: Array.isArray(p.kpiSummary) ? p.kpiSummary.map((/** @type {unknown} */ k) => sanitizeUntrustedDomText(String(k))) : [],
        apisObserved: Array.isArray(p.apisObserved) ? p.apisObserved.map((/** @type {unknown} */ a) => redactEndpointUrl(String(a))) : [],
        hasPasswordInput: Boolean(p.hasPasswordInput),
        hasChart: Boolean(p.hasChart),
        a11y: p.a11y || null,
        ariaSnapshot: typeof p.ariaSnapshot === 'string' ? sanitizeUntrustedDomText(p.ariaSnapshot) : null,
        archetype: p.archetype || detectPageArchetype({ route: p.route, actualPath: p.actualPath, tableHeaders: p.tableHeaders, hasChart: p.hasChart, hasTable: p.hasTable }),
      });
    }
  } else if (raw.routesData && typeof raw.routesData === 'object') {
    for (const [portalKey, list] of Object.entries(raw.routesData)) {
      if (!Array.isArray(list)) continue;
      for (const p of list) {
        if (!p || !p.route) continue;
        normalizedPages.push({
          portal: sanitizeUntrustedDomText(portalKey),
          module: sanitizeUntrustedDomText(String(p.module || '')),
          route: String(p.route),
          actualPath: String(p.actualPath || p.route),
          component: null,
          title: sanitizeUntrustedDomText(String(p.title || '')),
          breadcrumbs: p.module ? [sanitizeUntrustedDomText(String(p.module)), sanitizeUntrustedDomText(String(p.title || ''))] : [],
          tableHeaders: Array.isArray(p.tableHeaders) ? p.tableHeaders.map((/** @type {unknown} */ h) => sanitizeUntrustedDomText(String(h))) : [],
          hasTable: Boolean(p.hasTable || (Array.isArray(p.tableHeaders) && p.tableHeaders.length > 0)),
          tableRowCount: Number(p.rowCount ?? 0),
          paginationTotal: p.paginationTotal ? sanitizeUntrustedDomText(String(p.paginationTotal)) : null,
          emptyStateText: p.emptyText ? sanitizeUntrustedDomText(String(p.emptyText)) : null,
          filterLabels: [],
          buttons: [],
          tabs: Array.isArray(p.tabs) ? p.tabs : [],
          tabsExplored: [],
          dialogsExplored: [],
          readonlyButtons: [],
          mutationButtons: [],
          errorToasts: Array.isArray(p.errorToasts) ? p.errorToasts.map((/** @type {unknown} */ t) => sanitizeUntrustedDomText(String(t))) : [],
          pageErrors: Array.isArray(p.pageErrors) ? p.pageErrors.map((/** @type {unknown} */ e) => sanitizeUntrustedDomText(String(e))) : [],
          kpiSummary: [],
          apisObserved: [],
          hasPasswordInput: false,
          hasChart: Boolean(p.hasChart),
          a11y: null,
          ariaSnapshot: null,
          archetype: detectPageArchetype({ route: p.route, actualPath: p.actualPath, tableHeaders: p.tableHeaders, hasChart: p.hasChart, hasTable: p.hasTable }),
        });
      }
    }
  }

  /** @type {Array<{ portal: string, route: string, actualPath: string | null, reason: string }>} */
  const brokenRoutes = Array.isArray(raw.brokenRoutes) ? [...raw.brokenRoutes] : [];
  for (const p of normalizedPages) {
    if (p.actualPath && p.route && p.actualPath !== p.route && !brokenRoutes.some((b) => b.portal === p.portal && b.route === p.route)) {
      brokenRoutes.push({
        portal: p.portal,
        route: p.route,
        actualPath: p.actualPath,
        reason: `Expected "${p.route}" but remained on "${p.actualPath}"`,
      });
    }
  }

  const consoleErrors = Array.isArray(raw.consoleErrors)
    ? raw.consoleErrors
    : Array.isArray(raw.consoleErrorGroups)
      ? raw.consoleErrorGroups.map((/** @type {any} */ g) => ({
          route: '/',
          message: sanitizeUntrustedDomText(String(g?.message || '')),
        }))
      : [];

  const endpoints = Array.isArray(raw.endpoints)
    ? raw.endpoints.map((/** @type {any} */ ep) => ({
        method: String(ep.method || 'GET').toUpperCase(),
        endpoint: redactEndpointUrl(String(ep.endpoint || '')),
        status: Number(ep.status || 200),
      }))
    : [];

  const portals = Array.isArray(raw.portals)
    ? raw.portals
    : [...new Set(normalizedPages.map((p) => p.portal))].map((name) => ({
        name,
        mode: 'imported',
        notes: `${normalizedPages.filter((p) => p.portal === name).length} imported route(s).`,
      }));

  return {
    snapshotId,
    baseURL,
    exploredAt: String(raw.exploredAt || raw.generatedAt || new Date().toISOString()),
    readOnly: true,
    imported: true,
    browserProperties: createBrowserPropertyMonitor('import').finish(0),
    maxPages: normalizedPages.length,
    techStack: Array.isArray(raw.techStack) ? raw.techStack : ['Vue'],
    authKeyNames: Array.isArray(raw.authKeyNames) ? raw.authKeyNames : [],
    portals,
    portalCircuitBreakers: Array.isArray(raw.portalCircuitBreakers) ? raw.portalCircuitBreakers : [],
    pages: normalizedPages,
    brokenRoutes,
    endpoints,
    blockedWriteRequests: Array.isArray(raw.blockedWriteRequests) ? raw.blockedWriteRequests : [],
    blockedAuthExchangeEndpoints: [],
    blockedApiHosts: Array.isArray(raw.blockedApiHosts) ? raw.blockedApiHosts : [],
    jsonCaptures: [],
    envelopeErrors: Array.isArray(raw.envelopeErrors) ? raw.envelopeErrors : [],
    queryAnomalies: Array.isArray(raw.queryAnomalies) ? raw.queryAnomalies : [],
    duplicateWaterfalls: Array.isArray(raw.duplicateWaterfalls) ? raw.duplicateWaterfalls : [],
    consoleErrors,
    firewallAbortedConsoleCount: Number(raw.firewallAbortedConsoleCount || 0),
    authRequired: Boolean(raw.authRequired),
    loginRoute: raw.loginRoute || null,
    authRedirectCount: Number(raw.authRedirectCount || 0),
    authRedirectRoutes: Array.isArray(raw.authRedirectRoutes) ? raw.authRedirectRoutes : [],
    serverErrors: Array.isArray(raw.serverErrors) ? raw.serverErrors : [],
    scrollProbeResults: Array.isArray(raw.scrollProbeResults) ? raw.scrollProbeResults : [],
    waitNotes: Array.isArray(raw.waitNotes) ? raw.waitNotes : [],
  };
}
