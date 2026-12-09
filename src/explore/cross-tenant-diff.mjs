// @ts-check
import { sanitizeUntrustedDomText } from './safety.mjs';

/**
 * Builds a Cross-Tenant / Multi-Portal diff matrix comparing discovered feature menus,
 * populated record counts, and asymmetric runtime failures across >= 2 portals.
 * Returns `null` when only a single portal context was explored.
 * @param {any} topology
 */
export function buildCrossTenantDiff(topology) {
  const pages = Array.isArray(topology?.pages) ? topology.pages : [];
  /** @type {Map<string, any[]>} */
  const pagesByPortal = new Map();
  for (const p of pages) {
    const portal = String(p?.portal || 'default');
    let list = pagesByPortal.get(portal);
    if (!list) {
      list = [];
      pagesByPortal.set(portal, list);
    }
    list.push(p);
  }
  const portalNames = [...pagesByPortal.keys()];
  if (portalNames.length < 2) return null;

  /** @type {Map<string, Map<string, any>>} */
  const routeMapByPortal = new Map();
  /** @type {Set<string>} */
  const allRoutes = new Set();

  const portalSummaries = portalNames.map((portal) => {
    const list = pagesByPortal.get(portal) || [];
    /** @type {Map<string, any>} */
    const rMap = new Map();
    /** @type {Record<string, { total: number, populated: number, empty: number, config: number, errors: number }>} */
    const byModule = {};
    let populatedTables = 0;
    let emptyTables = 0;
    let configPages = 0;
    let brokenCount = 0;
    let errorRouteCount = 0;

    for (const p of list) {
      const route = String(p?.route || '/');
      allRoutes.add(route);
      if (!rMap.has(route)) rMap.set(route, p);
      const mod = String(p?.module || p?.breadcrumbs?.[0] || 'general');
      if (!byModule[mod]) byModule[mod] = { total: 0, populated: 0, empty: 0, config: 0, errors: 0 };
      byModule[mod].total += 1;

      const hasTable = Boolean(p?.hasTable || (Array.isArray(p?.tableHeaders) && p.tableHeaders.length > 0));
      const rowCount = Number(p?.tableRowCount || 0);
      if (hasTable && rowCount > 0) {
        populatedTables += 1;
        byModule[mod].populated += 1;
      } else if (hasTable) {
        emptyTables += 1;
        byModule[mod].empty += 1;
      } else {
        configPages += 1;
        byModule[mod].config += 1;
      }
      const isBroken = Boolean(p?.actualPath && p?.route && p.actualPath !== p.route);
      if (isBroken) brokenCount += 1;
      const hasErr =
        isBroken ||
        (Array.isArray(p?.pageErrors) && p.pageErrors.length > 0) ||
        (Array.isArray(p?.errorToasts) && p.errorToasts.length > 0);
      if (hasErr) {
        errorRouteCount += 1;
        byModule[mod].errors += 1;
      }
    }

    routeMapByPortal.set(portal, rMap);
    return {
      portal,
      totalRoutes: rMap.size,
      populatedTables,
      emptyTables,
      configPages,
      brokenCount,
      errorRouteCount,
      byModule,
    };
  });

  /** @type {Record<string, Array<{ route: string, module: string, title: string, paginationTotal: string | null, tableRowCount: number, missingFrom: string[] }>>} */
  const exclusiveRoutes = {};
  for (const portal of portalNames) exclusiveRoutes[portal] = [];

  /** @type {Array<{ route: string, module: string, title: string, byPortal: Record<string, { paginationTotal: string | null, tableRowCount: number, hasErrors: boolean, isBroken: boolean }>, dataDiffers: boolean, asymmetricFailure: boolean }>} */
  const sharedRouteDiffs = [];

  for (const route of allRoutes) {
    /** @type {string[]} */
    const presentIn = [];
    /** @type {string[]} */
    const missingFrom = [];
    for (const portal of portalNames) {
      if (routeMapByPortal.get(portal)?.has(route)) presentIn.push(portal);
      else missingFrom.push(portal);
    }

    if (missingFrom.length > 0) {
      for (const portal of presentIn) {
        const p = routeMapByPortal.get(portal)?.get(route);
        exclusiveRoutes[portal].push({
          route,
          module: String(p?.module || ''),
          title: sanitizeUntrustedDomText(String(p?.title || '')).slice(0, 60),
          paginationTotal: p?.paginationTotal ? String(p.paginationTotal) : null,
          tableRowCount: Number(p?.tableRowCount || 0),
          missingFrom,
        });
      }
      continue;
    }

    /** @type {Record<string, { paginationTotal: string | null, tableRowCount: number, hasErrors: boolean, isBroken: boolean }>} */
    const byPortal = {};
    /** @type {Set<string>} */
    const countSignatures = new Set();
    let healthyCount = 0;
    let failingCount = 0;
    let samplePage = null;

    for (const portal of portalNames) {
      const p = routeMapByPortal.get(portal)?.get(route);
      if (!samplePage) samplePage = p;
      const isBroken = Boolean(p?.actualPath && p?.route && p.actualPath !== p.route);
      const hasErrors =
        isBroken ||
        (Array.isArray(p?.pageErrors) && p.pageErrors.length > 0) ||
        (Array.isArray(p?.errorToasts) && p.errorToasts.length > 0);
      const paginationTotal = p?.paginationTotal ? String(p.paginationTotal) : null;
      const tableRowCount = Number(p?.tableRowCount || 0);
      byPortal[portal] = { paginationTotal, tableRowCount, hasErrors, isBroken };
      countSignatures.add(`${paginationTotal || ''}::${tableRowCount}`);
      if (hasErrors) failingCount += 1;
      else healthyCount += 1;
    }

    const asymmetricFailure = healthyCount > 0 && failingCount > 0;
    const dataDiffers = countSignatures.size > 1;
    if (dataDiffers || asymmetricFailure) {
      sharedRouteDiffs.push({
        route,
        module: String(samplePage?.module || ''),
        title: sanitizeUntrustedDomText(String(samplePage?.title || '')).slice(0, 60),
        byPortal,
        dataDiffers,
        asymmetricFailure,
      });
    }
  }

  const asymmetricFailures = sharedRouteDiffs.filter((r) => r.asymmetricFailure);
  return {
    portalCount: portalNames.length,
    portals: portalSummaries,
    exclusiveRoutes,
    sharedRouteDiffs,
    asymmetricFailures,
  };
}

/**
 * Renders the Cross-Tenant / Multi-Portal diff matrix as bilingual Markdown for `system-overview.md`.
 * @param {ReturnType<typeof buildCrossTenantDiff>} diff
 * @param {string} [lang]
 * @returns {string}
 */
export function renderCrossTenantDiffMarkdown(diff, lang = 'zh') {
  if (!diff || diff.portalCount < 2) return '';
  const isZh = lang === 'zh';
  const lines = [
    isZh ? '## 6. 跨租户 / 多端对比与数据隔离矩阵' : '## 6. Cross-Tenant / Multi-Portal Diff & Isolation Matrix',
    '',
    isZh
      ? '| 租户 / 门户上下文 | 路由数 | 有数据表格 | 空态表格 | 配置/大屏页 | 异常/断链路由 |'
      : '| Portal / Tenant Context | Routes | Populated Tables | Empty Tables | Config / Charts | Broken / Error Routes |',
    '|---|---|---|---|---|---|',
  ];

  for (const ps of diff.portals) {
    lines.push(
      `| **${sanitizeUntrustedDomText(ps.portal).replace(/\|/g, '\\|')}** | ${ps.totalRoutes} | ${ps.populatedTables} | ${ps.emptyTables} | ${ps.configPages} | ${ps.errorRouteCount} |`
    );
  }
  lines.push('');

  for (const ps of diff.portals) {
    const ex = diff.exclusiveRoutes[ps.portal] || [];
    if (ex.length > 0) {
      lines.push(
        isZh
          ? `- **\`${sanitizeUntrustedDomText(ps.portal)}\` 独享菜单（+${ex.length}）**：${ex.slice(0, 8).map((r) => `\`${r.route}\` (${r.paginationTotal || `行:${r.tableRowCount}`})`).join('、')}`
          : `- **Exclusive to \`${sanitizeUntrustedDomText(ps.portal)}\` (+${ex.length})**: ${ex.slice(0, 8).map((r) => `\`${r.route}\` (${r.paginationTotal || `rows:${r.tableRowCount}`})`).join(', ')}`
      );
    }
  }

  if (diff.asymmetricFailures.length > 0) {
    lines.push(
      isZh ? '- **跨租户非对称异常（部分租户报错）**：' : '- **Asymmetric Failures Across Tenants**:'
    );
    for (const af of diff.asymmetricFailures.slice(0, 10)) {
      const states = Object.entries(af.byPortal)
        .map(([pName, st]) => `${pName}=${st.hasErrors ? 'ERROR' : 'OK'}`)
        .join(', ');
      lines.push(`  - \`${af.route}\`: ${states}`);
    }
  }

  if (diff.sharedRouteDiffs.length > 0) {
    lines.push(
      '',
      isZh
        ? `> 跨租户共享路由数据差异样本（共 ${diff.sharedRouteDiffs.length} 项存在条目数或状态差异，前 20 项）：`
        : `> Cross-tenant shared route variance (${diff.sharedRouteDiffs.length} route(s) differ; top 20):`,
      '',
      `| ${isZh ? '路由' : 'Route'} | ${diff.portals.map((p) => sanitizeUntrustedDomText(p.portal).replace(/\|/g, '\\|')).join(' | ')} |`,
      `|---|${diff.portals.map(() => '---').join('|')}|`
    );
    for (const row of diff.sharedRouteDiffs.slice(0, 20)) {
      const cells = diff.portals.map((p) => {
        const s = row.byPortal[p.portal];
        if (!s) return '-';
        const countStr = s.paginationTotal || `rows:${s.tableRowCount}`;
        return s.hasErrors ? `${countStr} (ERR)` : countStr;
      });
      lines.push(`| \`${row.route}\` | ${cells.join(' | ')} |`);
    }
  }

  lines.push('');
  return lines.join('\n');
}
