// @ts-check
import {
  lc,
  renderRecipeSql,
} from './metric-sql.mjs';

/** Natural-language question matching, suggested semantic rules, and Markdown rendering for the Metrics Cookbook. */

const ENTITY_LEXICON = /** @type {const} */ ({
  tenant: ['租户', '学校', '机构', '客户', '商户', '单位', '院校', 'tenant', 'school', 'org', 'organization', 'customer', 'merchant'],
  user: ['用户', '会员', '学员', '学生', '账号', '注册', '人数', 'user', 'member', 'student', 'account', 'signup'],
  order: ['订单', '报名', '交易', '下单', '缴费', '营收', '收入', '金额', '流水', 'order', 'purchase', 'enroll', 'revenue', 'gmv'],
});
const MEASURE_LEXICON = /** @type {const} */ ({
  'last-active': ['最后活跃', '最近活跃时间', '最后一次', '最后使用', 'last active', 'last activity', 'last seen'],
  tiers: ['分层', '分布', '沉睡', '流失', 'tier', 'segment', 'dormant', 'churn'],
  active: ['活跃', '在用', '使用中', '还在用', 'active', 'in use', 'using'],
  new: ['新增', '新注册', '新开', '新建', '增长', 'new', 'growth', 'signups'],
  amount: ['金额', '实付', '收入', '营收', '流水', '钱', 'amount', 'revenue', 'gmv', 'paid'],
  status: ['状态', '开启', '关闭', '启用', '禁用', 'status', 'enabled', 'disabled'],
  count: ['多少', '数量', '总数', '总共', '一共', '累计', '有几', 'how many', 'count', 'total', 'number of'],
});

/**
 * Parses a time window from a Chinese/English operations question.
 * @param {string} q
 * @returns {{ days: number | null, label: string | null, yearToDate: boolean }}
 */
export function parseQuestionWindow(q) {
  const s = String(q || '').toLowerCase();
  const num = s.match(/(?:近|最近|过去|last|past)\s*(\d{1,4})\s*(?:个)?\s*(天|日|周|星期|个月|月|days?|weeks?|months?)/);
  if (num) {
    const n = Number(num[1]);
    const unit = num[2];
    const days = /周|星期|week/.test(unit) ? n * 7 : /月|month/.test(unit) ? n * 30 : n;
    return { days, label: `${days}d`, yearToDate: false };
  }
  if (/今年|本年|this year|year to date|ytd/.test(s)) return { days: null, label: 'ytd', yearToDate: true };
  if (/(?:一|1)\s*(?:周|星期)|本周|这周|一礼拜|week/.test(s)) return { days: 7, label: '7d', yearToDate: false };
  if (/(?:一|1)\s*个?\s*月|本月|这个月|month/.test(s)) return { days: 30, label: '30d', yearToDate: false };
  if (/季度|三个月|quarter/.test(s)) return { days: 90, label: '90d', yearToDate: false };
  if (/半年|half a year/.test(s)) return { days: 180, label: '180d', yearToDate: false };
  if (/(?:一|1)\s*年|year/.test(s)) return { days: 365, label: '365d', yearToDate: false };
  const bare = s.match(/(\d{1,4})\s*(?:天|日|days?)/);
  if (bare) return { days: Number(bare[1]), label: `${bare[1]}d`, yearToDate: false };
  return { days: null, label: null, yearToDate: false };
}

/**
 * Matches a natural-language operations question to cookbook recipes, re-rendering the SQL window.
 * @param {string} question
 * @param {any} cookbook
 * @param {{ limit?: number }} [options]
 */
export function matchMetricQuestion(question, cookbook, options = {}) {
  const q = String(question || '').toLowerCase().trim();
  const limit = Math.max(1, Math.min(20, Number(options.limit || 5)));
  const empty = { question: String(question || ''), window: parseQuestionWindow(q), intents: { entities: [], measures: [] }, matches: [] };
  if (!q || !cookbook || !Array.isArray(cookbook.recipes)) return empty;
  const has = (/** @type {readonly string[]} */ words) => words.some((w) => q.includes(w));
  const entities = Object.entries(ENTITY_LEXICON).filter(([, w]) => has(w)).map(([k]) => k);
  let measures = Object.entries(MEASURE_LEXICON).filter(([, w]) => has(w)).map(([k]) => k);
  if (measures.includes('last-active')) measures = measures.filter((m) => m !== 'active');
  const window = parseQuestionWindow(q);
  if (measures.length === 0 && window.days) measures.push('new');
  if (measures.length === 0) measures.push('count');
  const systemHint = (cookbook.systems || []).map((/** @type {any} */ s) => lc(s.system)).find((/** @type {string} */ s) => s && q.includes(s));

  const scored = cookbook.recipes
    .filter((/** @type {any} */ r) => r.sqlTemplate)
    .map((/** @type {any} */ r) => {
      let score = 0;
      if (r.source === 'semantic-rules') {
        const name = lc(r.title?.zh || r.title?.en);
        if (name && (q.includes(name) || name.includes(q))) score += 8;
        const text = `${name} ${(r.caveats || []).join(' ')}`.toLowerCase();
        for (const [k, w] of Object.entries(ENTITY_LEXICON)) if (entities.includes(k) && w.some((x) => text.includes(x))) score += 3;
        if (score > 0) score += 2;
      } else {
        if (entities.includes(r.intent.entity)) score += 4;
        if (measures.includes(r.intent.measure)) score += 4;
        else if (r.intent.measure === 'new-by-tenant' && measures.includes('new') && entities.includes('tenant')) score += 5;
        if (window.yearToDate && /ytd/.test(r.id)) score += 2;
        if (window.days && r.defaultWindowDays) score += 1;
        if (r.confidence === 'medium') score += 0.5;
        if (r.confidence === 'high') score += 1;
      }
      if (systemHint && lc(r.system) === systemHint) score += 3;
      return { r, score };
    })
    .filter((/** @type {any} */ x) => x.score >= 4)
    .sort((/** @type {any} */ a, /** @type {any} */ b) => b.score - a.score || a.r.id.localeCompare(b.r.id))
    .slice(0, limit);

  return {
    question: String(question || ''),
    window,
    intents: { entities, measures },
    matches: scored.map((/** @type {any} */ x) => ({
      recipeId: x.r.id,
      system: x.r.system,
      score: Math.round(x.score * 10) / 10,
      title: x.r.title,
      sql: renderRecipeSql(x.r, window.days ?? x.r.defaultWindowDays),
      windowDays: x.r.defaultWindowDays ? (window.days ?? x.r.defaultWindowDays) : null,
      tables: x.r.tables,
      filtersApplied: x.r.filtersApplied,
      caveats: x.r.caveats,
      warnings: x.r.warnings,
      confidence: x.r.confidence,
      needsReview: x.r.needsReview,
      source: x.r.source,
    })),
  };
}

/**
 * Draft `semantic-rules.json` proposal seeded from auto recipes and atlas caveats (never auto-applied).
 * @param {any} cookbook @param {any} atlas
 */
export function buildSuggestedSemanticRules(cookbook, atlas) {
  return {
    $comment: 'DRAFT generated by ai-test-workbench. Review every metric against real data, then copy confirmed entries into knowledge/semantic-rules.json. excludedActors entries need a filterField column (e.g. creator, user_id, username) to be applied.',
    metrics: (cookbook?.recipes || [])
      .filter((/** @type {any} */ r) => r.source === 'auto' && r.sqlTemplate && r.confidence !== 'low')
      .slice(0, 40)
      .map((/** @type {any} */ r) => ({
        id: r.id,
        name: r.title.zh,
        description: r.title.en,
        sqlHint: r.sql,
        targetTables: r.tables,
        filters: r.filtersApplied,
        caveats: r.caveats,
      })),
    tableOverrides: {},
    excludedActors: [],
    caveats: (atlas?.semanticLayer?.caveats || [])
      .filter((/** @type {any} */ c) => c.severity === 'HIGH')
      .slice(0, 20)
      .map((/** @type {any} */ c) => ({ id: c.id, severity: c.severity, title: c.title, description: c.description, relatedTables: c.relatedTables || [], relatedEnums: c.relatedEnums || [] })),
  };
}

/**
 * Renders `knowledge/METRICS_COOKBOOK.md`.
 * @param {any} cookbook @param {string} [lang]
 */
export function generateMetricsCookbookMarkdown(cookbook, lang = 'zh') {
  const isZh = lang !== 'en';
  const lines = [
    isZh ? '# 业务运营问数手册 (Living Metrics Cookbook)' : '# Living Metrics Cookbook',
    '',
    `> ${isZh ? '只读 SQL 草稿，由源码 + 库表结构 + 语义规则自动生成，工作台从不执行。请通过只读账号/从库执行并核对口径后，把确认的指标沉淀进 `knowledge/semantic-rules.json`。' : cookbook.safety}`,
    '',
    `- **Generated**: ${cookbook.generatedAt} | **Dialect**: ${cookbook.dialect} | **Recipes**: ${cookbook.summary.recipeCount} (runnable ${cookbook.summary.runnableCount}, curated ${cookbook.summary.semanticRuleRecipes}) | **Fingerprint**: \`${String(cookbook.contentFingerprint).slice(0, 12)}\``,
    '',
    isZh ? '## 1. 各系统识别结果' : '## 1. Detected System Profiles',
    '',
    isZh ? '| 系统 | 租户键 | 租户主表 | 用户表 | 订单表 | 活跃信号源 |' : '| System | Tenant Key | Tenant Table | User Tables | Order Tables | Activity Sources |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const s of cookbook.systems || []) {
    lines.push(`| ${s.system} | \`${s.tenantKey || '-'}\` | \`${s.tenantTable || '-'}\` | ${s.userTables.map((/** @type {string} */ t) => `\`${t}\``).join(', ') || '-'} | ${s.orderTables.map((/** @type {string} */ t) => `\`${t}\``).join(', ') || '-'} | ${s.activityTables.length} |`);
  }
  if ((cookbook.warnings || []).length) {
    lines.push('', isZh ? '### 生成告警' : '### Generation Warnings', '');
    for (const w of cookbook.warnings) lines.push(`- ${w}`);
  }
  lines.push('', isZh ? '## 2. 问数配方' : '## 2. Recipes', '');
  for (const r of cookbook.recipes || []) {
    lines.push(`### ${isZh ? r.title.zh : r.title.en}`, '');
    lines.push(`- id: \`${r.id}\` | confidence: \`${r.confidence}\`${r.needsReview ? ' | **needs review**' : ''}${r.defaultWindowDays ? ` | window: \`${r.defaultWindowDays}d\` (\`{{days}}\`)` : ''} | source: \`${r.source}\``);
    if (r.tables?.length) lines.push(`- tables: ${r.tables.slice(0, 8).map((/** @type {string} */ t) => `\`${t}\``).join(', ')}${r.tables.length > 8 ? ` … (+${r.tables.length - 8})` : ''}`);
    if (r.filtersApplied?.length) lines.push(`- filters: ${r.filtersApplied.map((/** @type {string} */ f) => `\`${f}\``).join(', ')}`);
    for (const c of r.caveats || []) lines.push(`- ⚠️ ${c}`);
    for (const w of r.warnings || []) lines.push(`- 🐢 ${w}`);
    if (r.sql) lines.push('', '```sql', r.sql, '```');
    lines.push('');
  }
  return lines.join('\n');
}
