// @ts-check
import crypto from 'node:crypto';
import { SCHEMA_VERSIONS } from '../core/version.mjs';
import {
  CREATE_COLS,
  NAME_COLS,
  USER_TABLE_RE,
  USER_TABLE_NOISE_RE,
  USER_CANONICAL_RE,
  ORDER_TABLE_RE,
  ORDER_TABLE_NOISE_RE,
  SAFE_IDENT_RE,
  lc,
  qi,
  qualifiedTable,
  isReadOnlySelectSql,
  columnIndex,
  pickColumn,
  timeOps,
  baseFilters,
  perfWarnings,
  whereClause,
  baseName,
  dominantTenantKey,
  detectTenantMaster,
  selectActivitySources,
  relevantEnumCaveats,
  renderRecipeSql,
  pickAmountColumn,
  successStatusFilter,
} from './metric-sql.mjs';

/**
 * Living Metrics Cookbook: turns the Data Atlas (tables, tenant keys, time columns, soft-delete
 * columns, operational roles, cron writers, shards, enum traps) plus optional semantic rules into
 * reviewed, read-only SQL recipes for recurring operations questions ("how many tenants are active
 * in the last 30 days?", "new users this week?"). Recipes are drafts: they are never executed here.
 */
/** @typedef {import('./metric-sql.mjs').MetricRecipe} MetricRecipe */
export { isReadOnlySelectSql, renderRecipeSql } from './metric-sql.mjs';
export { buildSuggestedSemanticRules, generateMetricsCookbookMarkdown, matchMetricQuestion, parseQuestionWindow } from './metric-ask.mjs';

/**
 * Builds the Living Metrics Cookbook from a Data Atlas and optional loaded semantic rules.
 * @param {any} atlas
 * @param {{ semanticRules?: any, nowIso?: string }} [options]
 */
export function buildMetricsCookbook(atlas, options = {}) {
  const nowIso = options.nowIso || new Date().toISOString();
  const currentYear = Number(nowIso.slice(0, 4)) || new Date().getUTCFullYear();
  const semanticRules = options.semanticRules || null;
  const excludedActors = [...(semanticRules?.excludedActors || atlas?.semanticLayer?.excludedActors || [])];
  const entities = Array.isArray(atlas?.entities) ? atlas.entities : [];
  /** @type {MetricRecipe[]} */
  const recipes = [];
  /** @type {string[]} */
  const warnings = [];

  for (const m of semanticRules?.metrics || atlas?.semanticLayer?.metrics || []) {
    const sql = String(m.sqlHint || '').trim();
    const safe = sql && isReadOnlySelectSql(sql);
    if (sql && !safe) warnings.push(`Semantic metric '${m.id}' sqlHint is not a single read-only SELECT and was not published as runnable SQL.`);
    recipes.push({
      id: `semantic.${m.id}`,
      system: 'SEMANTIC',
      intent: { entity: 'custom', measure: 'custom' },
      title: { zh: m.name || m.id, en: m.name || m.id },
      sqlTemplate: safe ? sql : '',
      defaultWindowDays: null,
      tables: m.targetTables || [],
      filtersApplied: m.filters || [],
      caveats: [...(m.caveats || []), ...(m.description ? [m.description] : [])],
      warnings: safe || !sql ? [] : ['sqlHint rejected by read-only guard'],
      confidence: 'high',
      needsReview: !safe,
      source: 'semantic-rules',
    });
  }

  const systems = [...new Set(entities.map((/** @type {any} */ e) => e.system).filter(Boolean))].sort();
  /** @type {any[]} */
  const systemProfiles = [];
  for (const system of systems) {
    const ents = entities.filter((/** @type {any} */ e) => e.system === system);
    const tenantKey = dominantTenantKey(ents);
    const master = detectTenantMaster(ents, tenantKey);
    const sysLc = lc(system);
    const statusCaveats = relevantEnumCaveats(atlas, system);
    const profile = { system, tenantKey, tenantTable: master ? `${master.e.schema}.${master.e.table}` : null, userTables: /** @type {string[]} */ ([]), orderTables: /** @type {string[]} */ ([]), activityTables: /** @type {string[]} */ ([]) };

    if (master) {
      const mt = qualifiedTable(master.e);
      const f = baseFilters(master.e, 'm', master.cols, excludedActors);
      const conf = master.e.inSchemaSnapshot ? 'high' : 'medium';
      recipes.push({
        id: `${sysLc}.tenant.count`, system, intent: { entity: 'tenant', measure: 'count' },
        title: { zh: `${system} 租户/机构总数`, en: `${system} total tenants` },
        sqlTemplate: `SELECT COUNT(*) AS tenant_count FROM ${mt} m${whereClause(f.where)}`,
        defaultWindowDays: null, tables: [profile.tenantTable || ''], filtersApplied: f.applied,
        caveats: ['Confirm test/demo/internal tenants are excluded (add them to semantic-rules.json excludedActors or a tableOverrides filterHint).'],
        warnings: [], confidence: conf, needsReview: !master.e.inSchemaSnapshot, source: 'auto',
      });
      if (master.cols.has('status')) {
        recipes.push({
          id: `${sysLc}.tenant.status-breakdown`, system, intent: { entity: 'tenant', measure: 'status' },
          title: { zh: `${system} 租户按状态分布`, en: `${system} tenants by status` },
          sqlTemplate: `SELECT m.\`status\` AS status, COUNT(*) AS tenant_count FROM ${mt} m${whereClause(f.where)} GROUP BY m.\`status\` ORDER BY tenant_count DESC`,
          defaultWindowDays: null, tables: [profile.tenantTable || ''], filtersApplied: f.applied,
          caveats: statusCaveats.length ? statusCaveats : ['Look up the status enum in DATA_ATLAS.md before labeling codes (0/1 meanings differ across systems).'],
          warnings: [], confidence: conf, needsReview: true, source: 'auto',
        });
      }
    }

    const userCands = ents
      .filter((/** @type {any} */ e) => USER_TABLE_RE.test(baseName(e)) && !USER_TABLE_NOISE_RE.test(baseName(e)) && !e.shardingBase && qualifiedTable(e)
        && !['CRON_SNAPSHOT_EXCLUDE', 'ARCHIVE_OR_BACKUP'].includes(e.operationalRole))
      .map((/** @type {any} */ e) => ({ e, cols: columnIndex(e) }))
      .map((/** @type {any} */ x) => ({ ...x, createCol: pickColumn(x.cols, CREATE_COLS) }))
      .filter((/** @type {any} */ x) => x.createCol)
      .filter((/** @type {any} */ x, /** @type {number} */ _i, /** @type {any[]} */ all) => x.e.inSchemaSnapshot || !all.some((y) => y.e.inSchemaSnapshot))
      .sort((/** @type {any} */ a, /** @type {any} */ b) => Number(USER_CANONICAL_RE.test(b.e.table)) - Number(USER_CANONICAL_RE.test(a.e.table)) || Number(b.e.tableRows || 0) - Number(a.e.tableRows || 0) || a.e.id.localeCompare(b.e.id))
      .slice(0, 3);
    for (const u of userCands) {
      const t = qualifiedTable(u.e);
      const tag = lc(u.e.table);
      const isAdmin = /(?:^|_)(?:system|sys|admin)(?:_|$)/i.test(u.e.table);
      const f = baseFilters(u.e, 'u', u.cols, excludedActors);
      const ops = timeOps('u', u.createCol);
      const conf = u.e.inSchemaSnapshot ? 'medium' : 'low';
      const caveats = [
        isAdmin ? 'Back-office/staff accounts table, not end users.' : 'One person may hold rows in several tenants; use COUNT(DISTINCT <user id>) for unique people.',
        ...(ops.epoch ? [`'${u.createCol.name}' is an integer epoch; assumed seconds (verify milliseconds).`] : []),
      ];
      profile.userTables.push(`${u.e.schema}.${u.e.table}`);
      recipes.push({
        id: `${sysLc}.user.total.${tag}`, system, intent: { entity: 'user', measure: 'count' },
        title: { zh: `${system} 累计用户数（${u.e.table}）`, en: `${system} total users (${u.e.table})` },
        sqlTemplate: `SELECT COUNT(*) AS user_count FROM ${t} u${whereClause(f.where)}`,
        defaultWindowDays: null, tables: [`${u.e.schema}.${u.e.table}`], filtersApplied: f.applied, caveats, warnings: [],
        confidence: conf, needsReview: true, source: 'auto',
      });
      recipes.push({
        id: `${sysLc}.user.new.${tag}`, system, intent: { entity: 'user', measure: 'new' },
        title: { zh: `${system} 近 N 天新增用户（${u.e.table}）`, en: `${system} new users in last N days (${u.e.table})` },
        sqlTemplate: `SELECT COUNT(*) AS new_users FROM ${t} u${whereClause([...f.where, ops.sinceDays])}`,
        defaultWindowDays: 7, tables: [`${u.e.schema}.${u.e.table}`], filtersApplied: [...f.applied, `time:${u.createCol.name}`], caveats,
        warnings: perfWarnings(u.e, u.createCol), confidence: conf, needsReview: true, source: 'auto',
      });
      if (u.e.tenantKey && u.cols.has(lc(u.e.tenantKey)) && qi(u.e.tenantKey)) {
        recipes.push({
          id: `${sysLc}.user.new-by-tenant.${tag}`, system, intent: { entity: 'user', measure: 'new-by-tenant' },
          title: { zh: `${system} 各租户近 N 天新增用户（${u.e.table}）`, en: `${system} new users per tenant in last N days (${u.e.table})` },
          sqlTemplate: `SELECT u.${qi(u.e.tenantKey)} AS tenant_id, COUNT(*) AS new_users FROM ${t} u${whereClause([...f.where, ops.sinceDays])} GROUP BY u.${qi(u.e.tenantKey)} ORDER BY new_users DESC LIMIT 100`,
          defaultWindowDays: 7, tables: [`${u.e.schema}.${u.e.table}`], filtersApplied: [...f.applied, `time:${u.createCol.name}`], caveats,
          warnings: perfWarnings(u.e, u.createCol), confidence: conf, needsReview: true, source: 'auto',
        });
      }
    }

    const orderCands = ents
      .filter((/** @type {any} */ e) => ORDER_TABLE_RE.test(baseName(e)) && !ORDER_TABLE_NOISE_RE.test(baseName(e)) && !e.shardingBase && qualifiedTable(e)
        && !['CRON_SNAPSHOT_EXCLUDE', 'ARCHIVE_OR_BACKUP'].includes(e.operationalRole))
      .map((/** @type {any} */ e) => ({ e, cols: columnIndex(e) }))
      .map((/** @type {any} */ x) => ({ ...x, createCol: pickColumn(x.cols, CREATE_COLS), payCol: pickColumn(x.cols, ['pay_time', 'paytime', 'paid_time', 'payment_time']) }))
      .filter((/** @type {any} */ x) => x.createCol)
      .filter((/** @type {any} */ x, /** @type {number} */ _i, /** @type {any[]} */ all) => x.e.inSchemaSnapshot || !all.some((y) => y.e.inSchemaSnapshot))
      .sort((/** @type {any} */ a, /** @type {any} */ b) => Number(b.e.tableRows || 0) - Number(a.e.tableRows || 0) || a.e.id.localeCompare(b.e.id))
      .slice(0, 3);
    for (const o of orderCands) {
      const t = qualifiedTable(o.e);
      const tag = lc(o.e.table);
      const f = baseFilters(o.e, 'o', o.cols, excludedActors);
      const ops = timeOps('o', o.createCol);
      const amountCol = pickAmountColumn(o.cols);
      const success = successStatusFilter(o.e, o.cols, 'o', atlas);
      const successNote = success ? [`Completed-order codes detected (${success.labels}); add ${success.where} when "orders" means valid orders.`] : [];
      const conf = o.e.inSchemaSnapshot ? 'medium' : 'low';
      const cronNote = o.e.cronWrittenBy?.length ? [`Also written by scheduled jobs (${o.e.cronWrittenBy.slice(0, 2).join(', ')}); never use update_time as a business timestamp.`] : [];
      profile.orderTables.push(`${o.e.schema}.${o.e.table}`);
      recipes.push({
        id: `${sysLc}.order.ytd.${tag}`, system, intent: { entity: 'order', measure: 'count' },
        title: { zh: `${system} 今年订单数（${o.e.table}）`, en: `${system} orders this year (${o.e.table})` },
        sqlTemplate: `SELECT COUNT(*) AS order_count FROM ${t} o${whereClause([...f.where, ops.sinceYearStart])}`,
        defaultWindowDays: null, tables: [`${o.e.schema}.${o.e.table}`], filtersApplied: [...f.applied, `time:${o.createCol.name}`],
        caveats: [...(success ? successNote : ['Decide which status codes count as a real order (unpaid/cancelled/refunded) and add them to semantic-rules.json filters.']), ...cronNote],
        warnings: perfWarnings(o.e, o.createCol), confidence: conf, needsReview: true, source: 'auto',
      });
      recipes.push({
        id: `${sysLc}.order.new.${tag}`, system, intent: { entity: 'order', measure: 'new' },
        title: { zh: `${system} 近 N 天新增订单（${o.e.table}）`, en: `${system} new orders in last N days (${o.e.table})` },
        sqlTemplate: `SELECT COUNT(*) AS new_orders FROM ${t} o${whereClause([...f.where, ops.sinceDays])}`,
        defaultWindowDays: 30, tables: [`${o.e.schema}.${o.e.table}`], filtersApplied: [...f.applied, `time:${o.createCol.name}`],
        caveats: cronNote, warnings: perfWarnings(o.e, o.createCol), confidence: conf, needsReview: true, source: 'auto',
      });
      if (amountCol) {
        // A completed-status code beats `pay_time IS NOT NULL`: refunded or transferred-out orders keep their pay_time.
        const paid = success ? [success.where] : o.payCol ? [timeOps('o', o.payCol).present] : [];
        const paidApplied = success ? [success.applied] : o.payCol ? [`paid:${o.payCol.name}`] : [];
        recipes.push({
          id: `${sysLc}.order.amount-ytd.${tag}`, system, intent: { entity: 'order', measure: 'amount' },
          title: { zh: `${system} 今年订单金额（${o.e.table}.${amountCol.name}）`, en: `${system} order amount this year (${o.e.table}.${amountCol.name})` },
          sqlTemplate: `SELECT COUNT(*) AS paid_orders, SUM(o.${qi(amountCol.name)}) AS total_amount FROM ${t} o${whereClause([...f.where, ...paid, ops.sinceYearStart])}`,
          defaultWindowDays: null, tables: [`${o.e.schema}.${o.e.table}`], filtersApplied: [...f.applied, ...paidApplied, `time:${o.createCol.name}`],
          caveats: [
            ...(success ? [`Counts only completed orders (${success.labels}).`] : ['No completed/paid status code found; cancelled, failed, or refunded orders may be included.']),
            `Confirm the unit of '${amountCol.name}' (yuan vs cents) and refund handling before reporting money.`, ...cronNote,
          ],
          warnings: perfWarnings(o.e, o.createCol), confidence: success ? 'medium' : 'low', needsReview: true, source: 'auto',
        });
      }
    }

    if (tenantKey) {
      const sources = selectActivitySources(ents, tenantKey, currentYear);
      const tk = /** @type {string} */ (qi(tenantKey));
      if (sources.length > 0) {
        profile.activityTables = sources.map((s) => `${s.e.schema}.${s.e.table}#${s.timeCol.name}`);
        const tablesUsed = sources.map((s) => `${s.e.schema}.${s.e.table}`);
        const filtersApplied = [...new Set(sources.flatMap((s) => baseFilters(s.e, 't', s.cols, excludedActors).applied))];
        const srcWarnings = [...new Set(sources.flatMap((s) => [...perfWarnings(s.e, s.timeCol), ...(s.shardNote ? [`SHARD: ${s.shardNote}`] : [])]))];
        const cronCaveat = sources.some((s) => s.e.cronWrittenBy?.length)
          ? ['Some sources are also written by scheduled jobs; their event columns (not update_time) are used, but verify placeholder rows (e.g. pre-generated check-ins) are filtered.']
          : [];
        const actorCaveat = excludedActors.length === 0
          ? ['No excludedActors configured: internal ops/implementation accounts that log into many tenants will inflate activity. Declare them in knowledge/semantic-rules.json.']
          : [];
        const mkSub = (/** @type {any} */ s, /** @type {'distinct' | 'max'} */ kind) => {
          const f = baseFilters(s.e, 't', s.cols, excludedActors);
          const ops = timeOps('t', s.timeCol);
          const w = whereClause([...f.where, ops.sinceDays]);
          return kind === 'distinct'
            ? `SELECT DISTINCT t.${tk} AS tenant_id FROM ${qualifiedTable(s.e)} t${w}`
            : `SELECT t.${tk} AS tenant_id, ${ops.maxAsDatetime} AS last_at, '${s.e.table}' AS signal_table FROM ${qualifiedTable(s.e)} t${w} GROUP BY t.${tk}`;
        };
        const unionDistinct = sources.map((s) => mkSub(s, 'distinct')).join('\n  UNION\n  ');
        const unionMax = sources.map((s) => mkSub(s, 'max')).join('\n  UNION ALL\n  ');
        const conf = sources.every((s) => s.e.inSchemaSnapshot) ? 'medium' : 'low';
        const common = { system, tables: tablesUsed, filtersApplied, warnings: srcWarnings, needsReview: true, source: /** @type {'auto'} */ ('auto') };
        recipes.push({
          ...common, id: `${sysLc}.tenant.active`, intent: { entity: 'tenant', measure: 'active' },
          title: { zh: `${system} 近 N 天活跃租户数`, en: `${system} active tenants in last N days` },
          sqlTemplate: `SELECT COUNT(DISTINCT a.tenant_id) AS active_tenants FROM (\n  ${unionDistinct}\n) a`,
          defaultWindowDays: 30, caveats: [...cronCaveat, ...actorCaveat], confidence: conf,
        });
        const lastAt = `SELECT x.tenant_id, MAX(x.last_at) AS last_active_at FROM (\n  ${unionMax}\n) x GROUP BY x.tenant_id`;
        if (master && qualifiedTable(master.e)) {
          const nameCol = pickColumn(master.cols, NAME_COLS);
          const pk = qi(master.e.primaryKey?.[0] || 'id') || '`id`';
          const mf = baseFilters(master.e, 'm', master.cols, excludedActors);
          const nameSel = nameCol ? `, m.${qi(nameCol.name)} AS tenant_name` : '';
          recipes.push({
            ...common, id: `${sysLc}.tenant.last-active`, intent: { entity: 'tenant', measure: 'last-active' },
            title: { zh: `${system} 各租户最后活跃时间（近 N 天窗口）`, en: `${system} last active time per tenant (N-day window)` },
            sqlTemplate: `SELECT m.${pk} AS tenant_id${nameSel}, a.last_active_at FROM ${qualifiedTable(master.e)} m\nLEFT JOIN (\n${lastAt}\n) a ON a.tenant_id = m.${pk}${whereClause(mf.where)}\nORDER BY a.last_active_at IS NULL, a.last_active_at DESC`,
            defaultWindowDays: 400, caveats: [...cronCaveat, ...actorCaveat, 'Tenants with no activity inside the window show last_active_at = NULL; widen the window to see older activity.'], confidence: conf,
          });
          recipes.push({
            ...common, id: `${sysLc}.tenant.activity-tiers`, intent: { entity: 'tenant', measure: 'tiers' },
            title: { zh: `${system} 租户活跃分层（≤7/8-30/31-90/91-180/181-365/>365 天）`, en: `${system} tenant activity tiers` },
            sqlTemplate: `SELECT CASE\n  WHEN a.last_active_at IS NULL THEN 'no-activity-in-window'\n  WHEN a.last_active_at >= NOW() - INTERVAL 7 DAY THEN '0-7d'\n  WHEN a.last_active_at >= NOW() - INTERVAL 30 DAY THEN '8-30d'\n  WHEN a.last_active_at >= NOW() - INTERVAL 90 DAY THEN '31-90d'\n  WHEN a.last_active_at >= NOW() - INTERVAL 180 DAY THEN '91-180d'\n  WHEN a.last_active_at >= NOW() - INTERVAL 365 DAY THEN '181-365d'\n  ELSE '>365d' END AS tier, COUNT(*) AS tenant_count\nFROM ${qualifiedTable(master.e)} m\nLEFT JOIN (\n${lastAt}\n) a ON a.tenant_id = m.${pk}${whereClause(mf.where)}\nGROUP BY tier ORDER BY MIN(a.last_active_at) DESC`,
            defaultWindowDays: 400, caveats: [...cronCaveat, ...actorCaveat], confidence: conf,
          });
        } else {
          recipes.push({
            ...common, id: `${sysLc}.tenant.last-active`, intent: { entity: 'tenant', measure: 'last-active' },
            title: { zh: `${system} 各租户最后活跃时间（近 N 天窗口）`, en: `${system} last active time per tenant (N-day window)` },
            sqlTemplate: `${lastAt}\nORDER BY last_active_at DESC`,
            defaultWindowDays: 400, caveats: [...cronCaveat, ...actorCaveat, 'Tenant master table not detected; join tenant names manually.'], confidence: 'low',
          });
        }
      } else {
        warnings.push(`${system}: no primary activity table with tenant key '${tenantKey}' and a trustworthy event/creation column; tenant activity recipes skipped.`);
      }
    }
    systemProfiles.push(profile);
  }

  for (const r of recipes) {
    if (r.sqlTemplate && !isReadOnlySelectSql(renderRecipeSql(r))) {
      r.warnings.push('Rejected by read-only guard; not runnable.');
      r.sqlTemplate = '';
      r.needsReview = true;
    }
  }

  const fp = crypto.createHash('sha256').update(JSON.stringify(recipes.map((r) => [r.id, r.sqlTemplate, r.caveats, r.warnings]))).digest('hex');
  return {
    schemaVersion: SCHEMA_VERSIONS.metricsCookbook,
    generatedAt: nowIso,
    dialect: 'mysql',
    contentFingerprint: fp,
    safety: 'Read-only SELECT drafts generated from code + schema metadata. Never executed by the workbench. Run them yourself through a read-only account or replica, review caveats, then promote confirmed definitions into knowledge/semantic-rules.json.',
    summary: {
      recipeCount: recipes.length,
      runnableCount: recipes.filter((r) => r.sqlTemplate).length,
      semanticRuleRecipes: recipes.filter((r) => r.source === 'semantic-rules').length,
      bySystem: Object.fromEntries(systems.map((s) => [s, recipes.filter((r) => r.system === s).length])),
    },
    systems: systemProfiles,
    recipes: recipes.map((r) => ({ ...r, sql: renderRecipeSql(r) })),
    warnings,
  };
}
