// @ts-check
import { detectPageArchetype } from './safety.mjs';

/**
 * Creates the canonical empty ExploreTopology container before Playwright traversal begins.
 * @param {{ snapshotId: string, baseURL: string, exploredAt: string, maxPages: number, exploreOptions: Record<string, any> }} params
 */
export function createInitialTopology({ snapshotId, baseURL, exploredAt, maxPages, exploreOptions }) {
  return {
    snapshotId,
    baseURL,
    exploredAt,
    readOnly: true,
    maxPages,
    exploreOptions,
    techStack: /** @type {string[]} */ ([]),
    authKeyNames: /** @type {string[]} */ ([]),
    portals: /** @type {Array<{ name: string, mode: string, id?: string | number, abortedReason?: string | null, notes?: string }>} */ ([]),
    portalCircuitBreakers: /** @type {Array<{ portal: string, abortedReason: string, detail: string }>} */ ([]),
    pages: /** @type {Array<{ portal: string, module?: string | null, route: string, actualPath: string, component?: string | null, title: string, breadcrumbs: string[], tableHeaders: string[], hasTable: boolean, tableRowCount: number, paginationTotal?: string | null, emptyStateText?: string | null, errorToasts?: string[], pageErrors?: string[], kpiSummary?: string[], filterLabels: string[], buttons: string[], tabs: string[], tabsExplored: string[], dialogsExplored: any[], readonlyButtons: string[], mutationButtons: string[], observedOperations?: string[], apisObserved: string[], hasPasswordInput: boolean, hasChart: boolean, a11y: any, ariaSnapshot: string | null, archetype: string }>} */ ([]),
    brokenRoutes: /** @type {Array<{ portal: string, route: string, actualPath: string | null, reason: string }>} */ ([]),
    endpoints: /** @type {Array<{ method: string, endpoint: string, status: number }>} */ ([]),
    blockedWriteRequests: /** @type {Array<{ method: string, endpoint: string, reason: string | null, suspectedReadQueryPost?: boolean }>} */ ([]),
    blockedAuthExchangeEndpoints: /** @type {string[]} */ ([]),
    blockedApiHosts: /** @type {string[]} */ ([]),
    jsonCaptures: /** @type {Array<{ method: string, pathname: string, status: number, sample: unknown }>} */ ([]),
    envelopeErrors: /** @type {Array<{ route: string, method: string, endpoint: string, httpStatus: number, code: number | null, message: string | null }>} */ ([]),
    queryAnomalies: /** @type {Array<{ route: string, detail: string, endpoint: string }>} */ ([]),
    duplicateWaterfalls: /** @type {Array<{ route: string, endpoint: string, count: number }>} */ ([]),
    consoleErrors: /** @type {Array<{ route: string, message: string }>} */ ([]),
    firewallAbortedConsoleCount: 0,
    authRequired: false,
    loginRoute: /** @type {string | null} */ (null),
    authRedirectCount: 0,
    authRedirectRoutes: /** @type {string[]} */ ([]),
    serverErrors: /** @type {string[]} */ ([]),
    scrollProbeResults: /** @type {any[]} */ ([]),
    waitNotes: /** @type {Array<{ route: string, stage: string, note: string }>} */ ([]),
  };
}

/**
 * Builds a normalized crawled page record with resolved module metadata, runtime errors, and archetype.
 * @param {{ portalLabel: string, rMeta: { module?: string, title?: string } | null, normalizedKey: string, snap: any, allRouteRuntimeErrors: string[], tabsExplored: string[], dialogsExplored: any[], readonlyButtons: string[], mutationButtons: string[], apisObserved: string[], observedOperations?: string[], ariaSnapshot: string }} params
 */
export function buildCrawledPageEntry({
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
  observedOperations = [],
  ariaSnapshot,
}) {
  const pageEntry = {
    portal: portalLabel,
    module: rMeta?.module || null,
    route: normalizedKey,
    actualPath: snap.actualPath,
    component: snap.component || null,
    title: snap.title || rMeta?.title || '',
    breadcrumbs: snap.breadcrumbs,
    tableHeaders: snap.tableHeaders,
    hasTable: snap.hasTable,
    tableRowCount: snap.tableRowCount,
    paginationTotal: snap.paginationTotal ?? null,
    emptyStateText: snap.emptyStateText ?? null,
    errorToasts: snap.errorToasts || [],
    pageErrors: [...new Set(allRouteRuntimeErrors)].slice(0, 12),
    kpiSummary: snap.kpiSummary || [],
    filterLabels: snap.filterLabels,
    buttons: snap.buttons,
    tabs: snap.tabs,
    tabsExplored,
    dialogsExplored,
    readonlyButtons,
    mutationButtons,
    apisObserved, observedOperations,
    hasPasswordInput: snap.hasPasswordInput,
    hasChart: snap.hasChart,
    a11y: snap.a11y,
    ariaSnapshot: ariaSnapshot ? ariaSnapshot.slice(0, 4000) : null,
    archetype: '',
  };
  pageEntry.archetype = detectPageArchetype(pageEntry);
  return pageEntry;
}
