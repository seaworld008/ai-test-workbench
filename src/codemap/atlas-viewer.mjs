// @ts-check

/**
 * Collapses sharded/partitioned physical tables (`x_sharding_2015..2034`, `x_2025`) sharing the same
 * system/schema/role into one display row so Markdown summaries stay readable on enterprise schemas.
 * @param {any[]} entities
 * @returns {Array<any & { displayName: string, shardCount: number }>}
 */
export function groupShardedEntities(entities) {
  /** @type {Map<string, any>} */
  const groups = new Map();
  for (const e of entities || []) {
    const base = e.shardingBase || null;
    const key = base ? `${e.system}|${e.schema}|${e.operationalRole}|${String(base).toLowerCase()}` : `${e.id}`;
    const cur = groups.get(key);
    if (!cur) {
      groups.set(key, { ...e, displayName: `${e.schema}.${e.table}`, shardCount: base ? 1 : 0, shardTables: base ? [e.table] : [] });
      continue;
    }
    cur.shardCount += 1;
    cur.shardTables.push(e.table);
    if (!cur.comment && e.comment) cur.comment = e.comment;
  }
  return [...groups.values()].map((g) => {
    if (g.shardCount > 1) {
      const sorted = [...g.shardTables].sort();
      g.displayName = `${g.schema}.${g.shardingBase}_* (${g.shardCount} shards: ${sorted[0]} … ${sorted[sorted.length - 1]})`;
    }
    return g;
  });
}

/**
 * Generates concise, actionable Markdown (`knowledge/DATA_ATLAS.md`) from the Living Data Atlas.
 * @param {any} atlas
 * @param {string} [lang]
 */
export function generateDataAtlasMarkdown(atlas, lang = 'zh') {
  const s = atlas.summary;
  const isZh = lang !== 'en';
  const lines = [
    isZh ? '# 活体业务数据与语义图谱 (Living Data & Semantic Atlas)' : '# Living Data & Semantic Atlas',
    '',
    `- **Generated**: ${atlas.generatedAt} | **Systems**: ${s.systems.join(', ') || 'N/A'} | **Fingerprint**: \`${atlas.contentFingerprint.slice(0, 12)}\``,
    `- **Entities**: ${s.totalEntities} (Schema-backed: ${s.schemaBackedEntities}, Code-backed: ${s.codeBackedEntities}) | **Enums**: ${s.totalEnums} | **Relationships**: ${s.totalRelationships}`,
    `- **Operational Roles**: Primary=\`${s.roleCounts.ACTIVITY_SIGNAL_PRIMARY || 0}\`, Secondary=\`${s.roleCounts.ACTIVITY_SIGNAL_SECONDARY || 0}\`, Cron-Exclude=\`${s.roleCounts.CRON_SNAPSHOT_EXCLUDE || 0}\`, Archive=\`${s.roleCounts.ARCHIVE_OR_BACKUP || 0}\`, Shared=\`${s.roleCounts.PLATFORM_OR_SHARED || 0}\``,
    '',
    isZh ? '## 1. 高危数据陷阱与枚举约定 (Critical Caveats & Enum Traps)' : '## 1. Critical Caveats & Enum Traps',
    '',
  ];
  if (atlas.semanticLayer.caveats.length === 0) {
    lines.push(isZh ? '- 暂未检测到自动异常或语义陷阱。' : '- No automated caveats detected.');
  } else {
    for (const c of atlas.semanticLayer.caveats.slice(0, 25)) {
      lines.push(`- **[${c.severity}] ${c.title}**: ${c.description}${c.occurrences > 1 ? ` (x${c.occurrences})` : ''}`);
    }
  }

  const byRole = (/** @type {string} */ role) => groupShardedEntities(atlas.entities.filter((/** @type {any} */ e) => e.operationalRole === role));
  const primary = byRole('ACTIVITY_SIGNAL_PRIMARY').slice(0, 40);
  const secondary = byRole('ACTIVITY_SIGNAL_SECONDARY').slice(0, 20);
  const cronExcl = byRole('CRON_SNAPSHOT_EXCLUDE').slice(0, 30);
  lines.push('', isZh ? '## 2. 核心真实活跃信号表 (Primary Activity Tables)' : '## 2. Primary Activity Tables', '');
  lines.push('| System | Schema.Table | Tenant Key | Time Columns | Comment / Filter Hint |', '| --- | --- | --- | --- | --- |');
  for (const e of primary) {
    lines.push(`| ${e.system} | \`${e.displayName}\` | \`${e.tenantKey || '-'}\` | \`${e.timeColumns.slice(0, 3).join(', ') || '-'}\` | ${e.comment || e.filterHint || '-'} |`);
  }
  if (secondary.length > 0) {
    lines.push('', isZh ? '### 租户业务辅助表 (Secondary Activity Tables)' : '### Secondary Activity Tables', '');
    for (const e of secondary) lines.push(`- \`${e.displayName}\` (${e.system}, key=\`${e.tenantKey || '-'}\`, time=\`${e.timeColumns.slice(0, 2).join(',') || '-'}\`)${e.comment ? ` — ${e.comment}` : ''}`);
  }
  if (cronExcl.length > 0) {
    lines.push('', isZh ? '## 3. 定时任务聚合/快照表（严禁作为真实活跃时间信号）' : '## 3. Scheduled Snapshot Tables (Exclude from Last Active Time)', '');
    for (const e of cronExcl) lines.push(`- \`${e.displayName}\` (${e.system}) — ${e.roleReason}`);
  }

  const topRels = atlas.relationships.filter((/** @type {any} */ r) => r.type !== 'SHARD_OF').slice(0, 20);
  if (topRels.length > 0) {
    lines.push('', isZh ? '## 4. 实体关联图谱 (Entity Relationship Diagram)' : '## 4. Entity Relationship Diagram', '', '```mermaid', 'flowchart LR');
    for (const r of topRels) {
      const a = r.fromTable.replace(/[^a-zA-Z0-9_]/g, '_');
      const b = r.toTable.replace(/[^a-zA-Z0-9_]/g, '_');
      lines.push(`  ${a} -->|${r.type}${r.foreignKey ? `:${r.foreignKey}` : ''}| ${b}`);
    }
    lines.push('```');
  }

  lines.push('', isZh ? '## 5. 状态枚举字典摘要 (Domain Enums)' : '## 5. Domain Enum Dictionary', '');
  for (const en of atlas.enums.slice(0, 30)) {
    const vals = en.entries.slice(0, 8).map((/** @type {any} */ x) => `\`${x.code}=${x.label}\``).join(', ');
    lines.push(`- **${en.name}** (${en.system}, \`${en.dictType}\`): ${vals}${en.caveats?.length ? ` ⚠️ ${en.caveats[0]}` : ''}`);
  }

  if (atlas.semanticLayer.metrics.length > 0) {
    lines.push('', isZh ? '## 6. 业务语义指标定义 (Semantic Metrics)' : '## 6. Semantic Layer Metrics', '');
    for (const m of atlas.semanticLayer.metrics) {
      lines.push(`- **${m.name}** (\`${m.id}\`): ${m.description}${m.sqlHint ? ` | SQL: \`${m.sqlHint}\`` : ''}`);
    }
  }

  lines.push('', isZh ? '## 7. Schema 漂移与持续进化 (Schema Drift & Evolution)' : '## 7. Schema Drift & Evolution', '');
  lines.push(`- Code entities missing in DB snapshot: **${atlas.schemaDrift.missingInDbCount}** | Undocumented DB tables: **${atlas.schemaDrift.undocumentedInCodeCount}** | Column mismatches: **${atlas.schemaDrift.columnMismatches.length}**`);
  if (atlas.evolutionHistory.length > 0) {
    lines.push(`- Evolution snapshots tracked: **${atlas.evolutionHistory.length}** (latest: \`${atlas.evolutionHistory[atlas.evolutionHistory.length - 1].fingerprint}\`)`);
  }
  lines.push('');
  return lines.join('\n');
}

/** @param {unknown} value @returns {string} */
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** @param {unknown} payload @returns {string} */
function safeJsonEmbed(payload) {
  return JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

/**
 * Generates a self-contained, zero-CDN interactive HTML viewer (`knowledge/atlas-viewer.html`)
 * for exploring the Living Code + Data + Semantic Atlas offline.
 * @param {any} atlas
 * @param {any} [codeMap]
 * @returns {string}
 */
export function generateDataAtlasHtml(atlas, codeMap = null) {
  const s = atlas?.summary || {};
  const viewData = {
    generatedAt: atlas?.generatedAt || '',
    summary: s,
    entities: (atlas?.entities || []).map((/** @type {any} */ e) => ({
      id: e.id,
      system: e.system,
      schema: e.schema,
      table: e.table,
      role: e.operationalRole,
      reason: e.roleReason,
      filterHint: e.filterHint || '',
      comment: e.comment || '',
      tenantKey: e.tenantKey || '',
      timeColumns: e.timeColumns || [],
      cronWrittenBy: e.cronWrittenBy || [],
      apiCount: e.referencedByApiCount || 0,
      columnsCount: e.columnsCount || 0,
      shardingBase: e.shardingBase || '',
    })),
    enums: (atlas?.enums || []).map((/** @type {any} */ en) => ({
      name: en.name,
      dictType: en.dictType,
      system: en.system,
      entries: en.entries || [],
      caveats: en.caveats || [],
    })),
    relationships: (atlas?.relationships || []).slice(0, 600),
    semanticLayer: atlas?.semanticLayer || { metrics: [], excludedActors: [], caveats: [] },
    schemaDrift: atlas?.schemaDrift || {},
    codeSummary: codeMap?.summary || null,
  };

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>AI Test Workbench — Living Data & Semantic Atlas</title>
<style>
  :root { --bg:#0b1220; --panel:#111a2e; --border:#22304f; --text:#e6edf7; --muted:#93a4c3; --accent:#38bdf8; --ok:#22c55e; --warn:#f59e0b; --danger:#ef4444; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--text); line-height:1.45; }
  header { padding:18px 24px; border-bottom:1px solid var(--border); background:#0d1629; display:flex; flex-wrap:wrap; justify-content:space-between; gap:12px; align-items:center; }
  h1 { margin:0; font-size:18px; font-weight:650; }
  .meta { font-size:12px; color:var(--muted); }
  main { max-width:1320px; margin:0 auto; padding:20px 24px 48px; }
  .kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:12px; margin-bottom:18px; }
  .kpi { background:var(--panel); border:1px solid var(--border); border-radius:10px; padding:12px 14px; }
  .kpi .val { font-size:22px; font-weight:700; color:var(--accent); }
  .kpi .lbl { font-size:12px; color:var(--muted); margin-top:2px; }
  .toolbar { display:flex; flex-wrap:wrap; gap:10px; margin-bottom:16px; align-items:center; }
  .tabs { display:flex; gap:6px; flex-wrap:wrap; }
  .tab { background:var(--panel); color:var(--muted); border:1px solid var(--border); border-radius:8px; padding:7px 12px; cursor:pointer; font-size:13px; }
  .tab.active { background:#182746; color:var(--text); border-color:var(--accent); }
  input, select { background:var(--panel); color:var(--text); border:1px solid var(--border); border-radius:8px; padding:7px 11px; font-size:13px; }
  input { min-width:260px; flex:1; }
  table { width:100%; border-collapse:collapse; background:var(--panel); border:1px solid var(--border); border-radius:10px; overflow:hidden; font-size:13px; }
  th, td { text-align:left; padding:9px 11px; border-bottom:1px solid var(--border); vertical-align:top; }
  th { background:#0f1930; color:var(--muted); font-weight:600; font-size:12px; }
  code { font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:12px; background:#09101d; padding:1px 5px; border-radius:4px; }
  .pill { display:inline-block; padding:2px 7px; border-radius:999px; font-size:11px; font-weight:600; }
  .ACTIVITY_SIGNAL_PRIMARY { background:rgba(34,197,94,.16); color:#4ade80; }
  .ACTIVITY_SIGNAL_SECONDARY { background:rgba(56,189,248,.16); color:#7dd3fc; }
  .CRON_SNAPSHOT_EXCLUDE { background:rgba(245,158,11,.18); color:#fbbf24; }
  .ARCHIVE_OR_BACKUP { background:rgba(239,68,68,.18); color:#f87171; }
  .PLATFORM_OR_SHARED { background:rgba(148,163,184,.16); color:#cbd5e1; }
  .card { background:var(--panel); border:1px solid var(--border); border-radius:10px; padding:14px; margin-bottom:10px; }
  .caveat-HIGH { border-left:4px solid var(--danger); }
  .caveat-WARN { border-left:4px solid var(--warn); }
  .caveat-INFO { border-left:4px solid var(--accent); }
</style>
</head>
<body>
<header>
  <div>
    <h1>Living Data &amp; Semantic Atlas</h1>
    <div class="meta">Systems: ${escapeHtml((s.systems || []).join(', ') || 'N/A')} · Generated: ${escapeHtml(atlas?.generatedAt || '')}</div>
  </div>
  <div class="meta">Offline Zero-CDN Report · ai-test-workbench</div>
</header>
<main>
  <section class="kpis">
    <div class="kpi"><div class="val">${escapeHtml(s.totalEntities ?? 0)}</div><div class="lbl">Data Entities / Tables</div></div>
    <div class="kpi"><div class="val">${escapeHtml(s.roleCounts?.ACTIVITY_SIGNAL_PRIMARY ?? 0)}</div><div class="lbl">Primary Activity Tables</div></div>
    <div class="kpi"><div class="val">${escapeHtml(s.roleCounts?.CRON_SNAPSHOT_EXCLUDE ?? 0)}</div><div class="lbl">Cron / Snapshot Exclude</div></div>
    <div class="kpi"><div class="val">${escapeHtml(s.totalEnums ?? 0)}</div><div class="lbl">Domain Enums</div></div>
    <div class="kpi"><div class="val">${escapeHtml(s.totalRelationships ?? 0)}</div><div class="lbl">Entity Relationships</div></div>
    <div class="kpi"><div class="val">${escapeHtml(s.caveatCount ?? 0)}</div><div class="lbl">Semantic Caveats</div></div>
  </section>
  <div class="toolbar">
    <div class="tabs">
      <button class="tab active" data-tab="entities">Tables &amp; Roles</button>
      <button class="tab" data-tab="enums">Enums &amp; Traps</button>
      <button class="tab" data-tab="relations">Relationships</button>
      <button class="tab" data-tab="semantic">Semantic &amp; Caveats</button>
      <button class="tab" data-tab="drift">Schema Drift</button>
    </div>
    <input id="q" type="search" placeholder="Filter table, enum, comment, or role..." />
    <select id="sysFilter"><option value="">All Systems</option></select>
  </div>
  <div id="content"></div>
</main>
<script id="atlas-data" type="application/json">${safeJsonEmbed(viewData)}</script>
<script>
const DATA = JSON.parse(document.getElementById('atlas-data').textContent || '{}');
const esc = (v) => String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
let activeTab = 'entities';
const sysSelect = document.getElementById('sysFilter');
for (const sys of DATA.summary?.systems || []) {
  const opt = document.createElement('option'); opt.value = sys; opt.textContent = sys; sysSelect.appendChild(opt);
}
function render() {
  const q = document.getElementById('q').value.trim().toLowerCase();
  const sys = sysSelect.value;
  const el = document.getElementById('content');
  if (activeTab === 'entities') {
    const rows = (DATA.entities || []).filter((e) => (!sys || e.system === sys) && (!q || JSON.stringify(e).toLowerCase().includes(q)));
    el.innerHTML = '<table><thead><tr><th>System</th><th>Schema.Table</th><th>Role</th><th>Tenant / Time</th><th>Comment &amp; Hints</th></tr></thead><tbody>' +
      rows.slice(0, 300).map((e) => '<tr><td><code>' + esc(e.system) + '</code></td><td><code>' + esc(e.schema + '.' + e.table) + '</code>' +
        (e.shardingBase ? '<div class="meta">shard of ' + esc(e.shardingBase) + '</div>' : '') + '</td><td><span class="pill ' + esc(e.role) + '">' + esc(e.role) + '</span></td>' +
        '<td><code>' + esc(e.tenantKey || '-') + '</code><div class="meta">' + esc((e.timeColumns || []).slice(0,3).join(', ')) + '</div></td>' +
        '<td>' + esc(e.comment || e.reason) + (e.filterHint ? '<div class="meta">' + esc(e.filterHint) + '</div>' : '') + '</td></tr>').join('') + '</tbody></table>';
  } else if (activeTab === 'enums') {
    const rows = (DATA.enums || []).filter((e) => (!sys || e.system === sys) && (!q || JSON.stringify(e).toLowerCase().includes(q)));
    el.innerHTML = rows.slice(0, 200).map((e) => '<div class="card"><strong>' + esc(e.name) + '</strong> <code>' + esc(e.system) + '</code> <code>' + esc(e.dictType) + '</code>' +
      (e.caveats?.length ? '<div style="color:#f87171;margin-top:4px">' + esc(e.caveats.join('; ')) + '</div>' : '') +
      '<div style="margin-top:6px">' + (e.entries || []).map((x) => '<code>' + esc(x.code) + '=' + esc(x.label) + '</code>').join(' ') + '</div></div>').join('') || '<div class="card">No matching enums.</div>';
  } else if (activeTab === 'relations') {
    const rows = (DATA.relationships || []).filter((r) => !q || JSON.stringify(r).toLowerCase().includes(q));
    el.innerHTML = '<table><thead><tr><th>From</th><th>Type</th><th>To</th><th>Key</th></tr></thead><tbody>' +
      rows.slice(0, 300).map((r) => '<tr><td><code>' + esc(r.fromTable) + '</code></td><td>' + esc(r.type) + '</td><td><code>' + esc(r.toTable) + '</code></td><td><code>' + esc(r.foreignKey || '-') + '</code></td></tr>').join('') + '</tbody></table>';
  } else if (activeTab === 'semantic') {
    const caveats = (DATA.semanticLayer?.caveats || []).map((c) => '<div class="card caveat-' + esc(c.severity) + '"><strong>[' + esc(c.severity) + '] ' + esc(c.title) + '</strong><div>' + esc(c.description) + '</div></div>').join('');
    const metrics = (DATA.semanticLayer?.metrics || []).map((m) => '<div class="card"><strong>' + esc(m.name) + '</strong> <code>' + esc(m.id) + '</code><div>' + esc(m.description) + '</div>' + (m.sqlHint ? '<div style="margin-top:6px"><code>' + esc(m.sqlHint) + '</code></div>' : '') + '</div>').join('');
    el.innerHTML = caveats + metrics || '<div class="card">No semantic rules configured. Create knowledge/semantic-rules.json to add business metrics.</div>';
  } else {
    const d = DATA.schemaDrift || {};
    el.innerHTML = '<div class="card"><strong>Missing in DB Snapshot:</strong> ' + esc(d.missingInDbCount ?? 0) + '<div><code>' + esc((d.missingInDbSample || []).join(', ') || 'None') + '</code></div></div>' +
      '<div class="card"><strong>Undocumented in Code:</strong> ' + esc(d.undocumentedInCodeCount ?? 0) + '<div><code>' + esc((d.undocumentedInCodeSample || []).join(', ') || 'None') + '</code></div></div>' +
      '<div class="card"><strong>Column Mismatches:</strong> ' + esc((d.columnMismatches || []).length) + '</div>';
  }
}
document.querySelectorAll('.tab').forEach((btn) => btn.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active'); activeTab = btn.dataset.tab; render();
}));
document.getElementById('q').addEventListener('input', render);
sysSelect.addEventListener('change', render);
render();
</script>
</body>
</html>`;
}
