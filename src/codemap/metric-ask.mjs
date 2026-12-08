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

const CN_NUM = /** @type {Record<string, number>} */ ({ 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 });
const NUM_TOKEN = String.raw`(\d{1,4}|[一二两三四五六七八九十])`;

/** @param {string} tok @returns {number | null} */
const toCount = (tok) => (/^\d+$/.test(tok) ? Number(tok) : CN_NUM[tok] ?? null);

/** @param {string} unit @returns {number} days per unit */
const unitDays = (unit) => (/周|星期|week/i.test(unit) ? 7 : /季度|quarter/i.test(unit) ? 90 : /月|month/i.test(unit) ? 30 : /年|year/i.test(unit) ? 365 : 1);

/**
 * Parses a time window from a Chinese/English operations question. A number only starts a window
 * when a real time unit follows it (and a window context such as 近/最近/过去/last/past precedes it,
 * or the unit is unambiguous), so 一年级 ("grade one") never becomes a 365-day window; English
 * units are matched on word boundaries so "yearly"/"weekend" cannot pose as year/week.
 * @param {string} q
 * @returns {{ days: number | null, label: string | null, yearToDate: boolean }}
 */
export function parseQuestionWindow(q) {
  const s = String(q || '').toLowerCase();
  const win = (/** @type {number} */ requestedDays) => {
    const days = Math.min(3650, Math.max(1, requestedDays));
    return { days, label: `${days}d`, yearToDate: false };
  };
  const units = String.raw`天|日|周|星期|月|季度|(?:days?|weeks?|months?|quarters?|years?)\b`;
  const ctxNum = s.match(new RegExp(String.raw`(?:近|最近|过去|上一?个?|\blast|\bpast)\s*${NUM_TOKEN}\s*(?:个)?\s*(${units}|年(?!级|纪|代))`, 'i'));
  if (ctxNum) {
    const n = toCount(ctxNum[1]);
    if (n !== null) return win(n * unitDays(ctxNum[2]));
  }
  if (/今年|本年|\bthis year\b|\byear to date\b|\bytd\b/i.test(s)) return { days: null, label: 'ytd', yearToDate: true };
  if (/半年|\bhalf a year\b/i.test(s)) return win(180);
  if (/半个月|\bhalf a month\b/i.test(s)) return win(15);
  if (/本周|这周|这星期|上一?周|一礼拜|\bthis week\b/i.test(s)) return win(7);
  if (/本月|这个月|\bthis month\b/i.test(s)) return win(30);
  if (/本季度|这个季度|\bthis quarter\b/i.test(s)) return win(90);
  // A bare number counts only when a time unit follows it; 年 is excluded here because it is the
  // most ambiguous unit (一年级/年纪/年代) and gets its own guarded check below.
  const bare = s.match(new RegExp(String.raw`(?<!\d)${NUM_TOKEN}\s*(?:个)?\s*(${units})`, 'i'));
  if (bare) {
    const n = toCount(bare[1]);
    if (n !== null) return win(n * unitDays(bare[2]));
  }
  const bareYear = s.match(new RegExp(String.raw`(?<!\d)${NUM_TOKEN}\s*年(?!级|纪|代)`));
  if (bareYear) {
    const n = toCount(bareYear[1]);
    if (n !== null) return win(n * 365);
  }
  if (/\bweek\b/i.test(s)) return win(7);
  if (/\bmonth\b/i.test(s)) return win(30);
  if (/\bquarter\b/i.test(s)) return win(90);
  if (/\byear\b/i.test(s)) return win(365);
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
