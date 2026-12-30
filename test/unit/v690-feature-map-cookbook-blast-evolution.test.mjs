import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  assessMapFreshness,
  buildFeatureMap,
  buildMetricsCookbook,
  computeBlastRadius,
  diffMapSnapshots,
  extractControllerDocs,
  isReadOnlySelectSql,
  matchMetricQuestion,
  syncLivingCodeMap,
} from '../../src/app/index.mjs';
import { deriveFeatureModule } from '../../src/codemap/feature-map.mjs';
import { parseQuestionWindow } from '../../src/codemap/metric-cookbook.mjs';
import { pickAmountColumn, parseEnumComment, successStatusFilter } from '../../src/codemap/metric-sql.mjs';
import { runInit } from '../../src/init.mjs';
import { buildPromptMessages, getMcpPromptDefinitions, getMcpResourceDefinitions, getMcpResourceTemplates, readMcpResource } from '../../src/mcp/resources.mjs';
import { TOOL_BY_NAME } from '../../src/mcp/registry.mjs';

const CTRL_DIR = 'module-teach/src/main/java/com/ex/teach/controller/admin';
const BASE = 'module-teach/src/main/java/com/ex/teach';

function git(cwd, args) {
  return execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();
}

function writeFile(root, rel, text) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, 'utf8');
}

function controllerSource(extra = '') {
  return `package com.ex.teach.controller.admin;
@Api(tags = "管理后台 - 报名订单")
@RestController
@RequestMapping("/teach/apply-order")
public class ApplyOrderController {
  @Resource
  private ApplyOrderService applyOrderService;

  @PostMapping("/create")
  @ApiOperation("创建报名订单")
  public CommonResult<Long> createApplyOrder(@RequestBody ApplyOrderCreateReqVO req) {
    return success(applyOrderService.createApplyOrder(req));
  }

  @GetMapping("/page")
  @ApiOperation("获得报名订单分页")
  public CommonResult<PageResult<ApplyOrderRespVO>> getApplyOrderPage(ApplyOrderPageReqVO req) {
    return success(applyOrderService.getApplyOrderPage(req));
  }
${extra}}
`;
}

/** Builds a small Spring/MyBatis repo (git-tracked) plus an information_schema snapshot. */
function buildFixture(tmp) {
  const repo = path.join(tmp, 'edu-cloud');
  writeFile(repo, 'pom.xml', '<project><artifactId>edu-cloud</artifactId></project>');
  writeFile(repo, `${CTRL_DIR}/ApplyOrderController.java`, controllerSource());
  writeFile(repo, `${BASE}/service/ApplyOrderService.java`, `package com.ex.teach.service;
public interface ApplyOrderService { Long createApplyOrder(ApplyOrderCreateReqVO req); PageResult<ApplyOrderDO> getApplyOrderPage(ApplyOrderPageReqVO req); }
`);
  writeFile(repo, `${BASE}/service/ApplyOrderServiceImpl.java`, `package com.ex.teach.service;
@Service
public class ApplyOrderServiceImpl implements ApplyOrderService {
  @Resource
  private ApplyOrderMapper applyOrderMapper;
  public Long createApplyOrder(ApplyOrderCreateReqVO req) { applyOrderMapper.insert(new ApplyOrderDO()); return 1L; }
  public PageResult<ApplyOrderDO> getApplyOrderPage(ApplyOrderPageReqVO req) { return applyOrderMapper.selectPage(req); }
}
`);
  writeFile(repo, `${BASE}/dal/mysql/ApplyOrderMapper.java`, `package com.ex.teach.dal.mysql;
@Mapper
public interface ApplyOrderMapper extends BaseMapperX<ApplyOrderDO> {}
`);
  writeFile(repo, `${BASE}/dal/dataobject/ApplyOrderDO.java`, `package com.ex.teach.dal.dataobject;
@TableName("teach_apply_order")
public class ApplyOrderDO extends TenantBaseDO {
  private Long id;
  private Integer payPrice;
  private Integer payStatus;
  @TableLogic
  private Boolean deleted;
  private LocalDateTime createTime;
}
`);
  const cols = (schema, table, spec) => spec.map((c) => ({ TABLE_SCHEMA: schema, TABLE_NAME: table, COLUMN_NAME: c.split(':')[0], COLUMN_TYPE: c.split(':')[1] }));
  const schemaPath = path.join(tmp, 'schema.json');
  fs.writeFileSync(schemaPath, JSON.stringify({
    java: {
      tables: [
        { TABLE_SCHEMA: 'edu_system', TABLE_NAME: 'system_tenant', TABLE_COMMENT: '租户表', TABLE_ROWS: 140 },
        { TABLE_SCHEMA: 'edu_system', TABLE_NAME: 'system_users', TABLE_COMMENT: '用户信息表', TABLE_ROWS: 5000 },
        { TABLE_SCHEMA: 'edu_teach', TABLE_NAME: 'teach_apply_order', TABLE_COMMENT: '报名订单', TABLE_ROWS: 2238045 },
        { TABLE_SCHEMA: 'edu_system', TABLE_NAME: 'system_login_log', TABLE_COMMENT: '登录日志', TABLE_ROWS: 4672547 },
      ],
      columns: [
        ...cols('edu_system', 'system_tenant', ['id:bigint', 'name:varchar(64)', 'status:tinyint', 'deleted:bit(1)', 'create_time:datetime']),
        ...cols('edu_system', 'system_users', ['id:bigint', 'tenant_id:bigint', 'username:varchar(64)', 'deleted:bit(1)', 'create_time:datetime']),
        ...cols('edu_teach', 'teach_apply_order', ['id:bigint', 'tenant_id:bigint', 'user_id:bigint', 'pay_price:int', 'pay_status:tinyint', 'deleted:bit(1)', 'create_time:datetime']),
        ...cols('edu_system', 'system_login_log', ['id:bigint', 'tenant_id:bigint', 'user_id:bigint', 'username:varchar(64)', 'create_time:datetime']),
      ],
      // GROUP_CONCAT-style index export: one row per index with an ordered column list.
      indexes: [
        { TABLE_SCHEMA: 'edu_teach', TABLE_NAME: 'teach_apply_order', INDEX_NAME: 'PRIMARY', idx_cols: 'id' },
        { TABLE_SCHEMA: 'edu_teach', TABLE_NAME: 'teach_apply_order', INDEX_NAME: 'idx_tenant_create', idx_cols: 'tenant_id,create_time' },
        { TABLE_SCHEMA: 'edu_system', TABLE_NAME: 'system_login_log', INDEX_NAME: 'idx_createtime_tenant_id', idx_cols: 'create_time,tenant_id' },
      ],
    },
  }), 'utf8');
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 'qa@example.test']);
  git(repo, ['config', 'user.name', 'QA Fixture']);
  git(repo, ['config', 'core.autocrlf', 'false']);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', 'init']);
  return { repo, schemaPath };
}

test('v6.9 pure helpers: read-only SQL guard, question windows, controller docs, feature modules, snapshot diff & freshness', () => {
  assert.equal(isReadOnlySelectSql('SELECT COUNT(*) FROM t WHERE t.update_time >= \'2026-01-01\''), true);
  assert.equal(isReadOnlySelectSql('WITH a AS (SELECT 1) SELECT * FROM a'), true);
  assert.equal(isReadOnlySelectSql("/* draft */ SELECT 'update; ignored', `delete` FROM t;"), true);
  assert.equal(parseQuestionWindow('最近三个月新增多少用户').days, 90);
  assert.equal(parseQuestionWindow('一年级有多少用户').days, null);
  assert.equal(parseQuestionWindow('last 2 weekends').days, null);
  assert.equal(parseQuestionWindow('last 20 years').days, 3650);
  assert.equal(isReadOnlySelectSql('DELETE FROM t'), false);
  assert.equal(isReadOnlySelectSql('SELECT 1; DROP TABLE t'), false);
  assert.equal(isReadOnlySelectSql("SELECT * FROM t INTO OUTFILE '/tmp/x'"), false);
  assert.equal(isReadOnlySelectSql('SELECT SLEEP(10)'), false);

  assert.equal(parseQuestionWindow('近30天有多少活跃学校').days, 30);
  assert.equal(parseQuestionWindow('最近 2 周新增用户').days, 14);
  assert.equal(parseQuestionWindow('今年报名订单总额').yearToDate, true);
  assert.equal(parseQuestionWindow('active tenants in the last 7 days').days, 7);

  // Paid-amount column ranking and completed-status derivation (validated against live dual-SaaS data).
  const orderCols = new Map([
    ['id', { name: 'id', type: 'bigint', comment: '' }],
    ['status', { name: 'status', type: 'tinyint', comment: '状态:-3=管理员取消,-2=用户取消,-1=失败,2=待缴费,3=报名完成,4=申请退课中' }],
    ['amount', { name: 'amount', type: 'decimal', comment: '报名费用' }],
    ['actually_amount', { name: 'actually_amount', type: 'decimal', comment: '实付金额' }],
  ]);
  assert.equal(pickAmountColumn(orderCols)?.name, 'actually_amount');
  assert.equal(pickAmountColumn(new Map([['amount', { name: 'amount', type: 'decimal', comment: '' }]]))?.name, 'amount');
  assert.deepEqual(parseEnumComment('0=关闭, 1=开启'), [{ code: '0', label: '关闭' }, { code: '1', label: '开启' }]);
  const okFilter = successStatusFilter({ table: 'orders', system: 'JAVA' }, orderCols, 'o', null);
  assert.equal(okFilter?.where, 'o.`status` IN (3)');
  assert.equal(successStatusFilter({ table: 'orders', system: 'JAVA' }, new Map([['status', { name: 'status', type: 'tinyint', comment: '0=pending,1=cancelled' }]]), 'o', null), null);

  const javaDocs = extractControllerDocs('a/ApplyOrderController.java', controllerSource());
  assert.equal(javaDocs.title, '报名订单');
  assert.equal(javaDocs.portal, '管理后台');
  assert.equal(javaDocs.operations.createApplyOrder, '创建报名订单');
  const phpDocs = extractControllerDocs('application/admin/controller/Order.php', `<?php
/**
 * 订单管理
 */
class Order extends Backend {
  /**
   * 订单列表
   */
  public function index() {}
  /** 内部 */
  protected function _helper() {}
}`);
  assert.equal(phpDocs.title, '订单管理');
  assert.equal(phpDocs.operations.index, '订单列表');
  assert.equal(phpDocs.operations._helper, undefined);

  assert.equal(deriveFeatureModule('/admin-api/v1/teach/apply-order/page'), 'teach');
  assert.equal(deriveFeatureModule('/api/order/list'), 'order');

  const prev = { apis: ['GET /a'], routes: [], tables: ['t1'], features: { f1: { tier: 'P2', tested: false, name: 'F1' } }, revisions: [{ label: 'r', head: 'aaa' }], coverage: {} };
  const next = { apis: ['GET /a', 'POST /b'], routes: [], tables: ['t1'], features: { f1: { tier: 'P0', tested: false, name: 'F1' } }, revisions: [{ label: 'r', head: 'bbb' }], coverage: {} };
  const diff = diffMapSnapshots(prev, next);
  assert.equal(diff.changed, true);
  assert.deepEqual(diff.apis.added, ['POST /b']);
  assert.equal(diff.features.tierChanged[0].to, 'P0');
  assert.equal(diff.repoChanges[0].to, 'bbb');
  assert.equal(diffMapSnapshots(next, next).changed, false);
  assert.equal(diffMapSnapshots(null, next).baseline, true);

  assert.equal(assessMapFreshness([], []).status, 'unknown');
  const clean = { label: 'r', head: 'aaa', dirtyFiles: 0 };
  const dirty = { ...clean, dirtyFiles: 1 };
  assert.equal(assessMapFreshness([clean], [clean]).status, 'fresh');
  assert.equal(assessMapFreshness([dirty], [dirty]).status, 'unknown');
  assert.equal(assessMapFreshness([dirty], [clean]).status, 'stale');
  assert.equal(assessMapFreshness([clean], []).status, 'unknown');
  assert.equal(assessMapFreshness([clean], [{ ...clean, head: null }]).status, 'unknown');
  const stale = assessMapFreshness([{ label: 'r', head: 'aaa' }], [{ label: 'r', head: 'bbb' }]);
  assert.equal(stale.status, 'stale');
  assert.equal(stale.staleRepos[0].reason, 'head-moved');

  // Empty inputs never throw and produce empty, well-formed artifacts.
  assert.equal(buildFeatureMap({ codeMap: {} }).summary.features, 0);
  assert.equal(buildMetricsCookbook({ entities: [] }).summary.recipeCount, 0);
  assert.equal(matchMetricQuestion('', null).matches.length, 0);
  assert.equal(computeBlastRadius('nothing_here', { codeMap: {} }).risk.level, 'UNKNOWN');
});

test('v6.9 map sync: feature map, metrics cookbook, ask, blast radius, evolution, freshness and MCP resources on a git-tracked repo', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-v690-'));
  try {
    const { repo, schemaPath } = buildFixture(tmp);
    const host = path.join(tmp, 'qa-host');
    fs.mkdirSync(host);
    fs.writeFileSync(path.join(host, 'package.json'), '{"name":"qa-host"}', 'utf8');
    await runInit({ target: host, skipInstall: true, skipBrowser: true, lang: 'en', json: true });
    const qaDir = path.join(host, 'qa');

    const r1 = await syncLivingCodeMap(qaDir, { repos: [repo], schemaPath, ask: '近30天有多少活跃租户', blast: 'teach_apply_order', lang: 'zh' });
    assert.equal(r1.unchanged, false);
    for (const p of [r1.featureMapPath, r1.featureMapMdPath, r1.metricsCookbookPath, r1.metricsCookbookMdPath, r1.suggestedSemanticRulesPath, r1.mapEvolutionPath, r1.mapChangelogMdPath, r1.onboardingMdPath]) {
      assert.ok(fs.existsSync(p), `missing artifact ${p}`);
    }

    // Feature map: controller @Api tag + @ApiOperation titles become a named business feature linked to its table.
    const fm = JSON.parse(fs.readFileSync(r1.featureMapPath, 'utf8'));
    assert.equal(fm.summary.features, 1);
    const feature = fm.features[0];
    assert.equal(feature.name, '报名订单');
    assert.deepEqual(feature.operations.map((o) => o.title).sort(), ['创建报名订单', '获得报名订单分页']);
    assert.ok(feature.operations.some((o) => o.write && o.api === 'POST /teach/apply-order/create'));
    assert.equal(feature.tables[0].table, 'teach_apply_order');
    assert.equal(feature.tables[0].role, 'ACTIVITY_SIGNAL_PRIMARY');
    assert.equal(fm.regressionQueue[0].featureId, feature.id);

    // Metrics cookbook: every recipe is a single read-only SELECT, soft-delete filters only on real columns.
    const cb = JSON.parse(fs.readFileSync(r1.metricsCookbookPath, 'utf8'));
    assert.ok(cb.summary.recipeCount >= 8);
    for (const r of cb.recipes) {
      if (r.sql) assert.ok(isReadOnlySelectSql(r.sql), `recipe ${r.id} is not read-only`);
      if (r.sql) assert.doesNotMatch(r.sql, /\bAS signal\b/i, 'SIGNAL is a reserved word in MySQL');
    }
    const tenantCount = cb.recipes.find((r) => r.id === 'java.tenant.count');
    assert.match(tenantCount.sql, /`edu_system`\.`system_tenant`/);
    assert.match(tenantCount.sql, /`deleted` = 0/);
    const active = cb.recipes.find((r) => r.id === 'java.tenant.active');
    assert.doesNotMatch(active.sql, /system_login_log` t WHERE t\.`deleted`/, 'no soft-delete filter on a table without the column');
    // create_time is only the 2nd column of idx_tenant_create, so a time-range filter on the 2.2M-row order table is a full scan;
    // system_login_log has create_time leading an index and must not be flagged.
    assert.ok(active.warnings.some((w) => /teach_apply_order .*leads no index/.test(w)), JSON.stringify(active.warnings));
    assert.ok(!active.warnings.some((w) => /system_login_log/.test(w)), JSON.stringify(active.warnings));
    const atlas = JSON.parse(fs.readFileSync(r1.dataAtlasPath, 'utf8'));
    assert.deepEqual(atlas.entities.find((e) => e.table === 'system_login_log').indexLeadColumns, ['create_time']);

    // Ask: a Chinese operations question resolves to the active-tenant recipe with the requested window.
    assert.equal(r1.askResult.matches[0].recipeId, 'java.tenant.active');
    assert.equal(r1.askResult.matches[0].windowDays, 30);
    assert.match(r1.askResult.matches[0].sql, /INTERVAL 30 DAY/);

    // Blast radius on a table reaches both APIs and the feature, with a read-only sanity SQL draft.
    assert.deepEqual(r1.blastResult.affected.apis, ['GET /teach/apply-order/page', 'POST /teach/apply-order/create']);
    assert.equal(r1.blastResult.affected.features[0].name, '报名订单');
    assert.ok(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(r1.blastResult.risk.level));
    assert.ok(r1.blastResult.mustTest.some((m) => m.featureId === feature.id && m.action === 'write-api-contract'));
    assert.ok(isReadOnlySelectSql(r1.blastResult.affected.tables[0].sanitySql));
    assert.ok(!r1.blastResult.risk.reasons.some((x) => /spans \d+ systems/.test(x)), 'single-system change must not be counted as cross-system');

    assert.equal(r1.freshness.status, 'fresh');
    assert.equal(r1.evolution.latest.baseline, true);

    // Blast on the controller file (fast path, no re-index) and freshness stays fresh.
    const r2 = await syncLivingCodeMap(qaDir, { blast: 'ApplyOrderController.java' });
    assert.equal(r2.unchanged, true);
    assert.equal(r2.blastResult.counts.apis, 2);
    assert.equal(r2.freshness.status, 'fresh');

    // A new commit makes the cached map stale; fast-path answers must say so.
    writeFile(repo, `${CTRL_DIR}/ApplyOrderController.java`, controllerSource(`
  @PutMapping("/refund")
  @ApiOperation("报名订单退款")
  public CommonResult<Boolean> refundApplyOrder(@RequestBody ApplyOrderRefundReqVO req) {
    return success(applyOrderService.createApplyOrder(null) != null);
  }
`));
    git(repo, ['commit', '-qam', 'add refund']);
    const r3 = await syncLivingCodeMap(qaDir, { ask: '租户总数' });
    assert.equal(r3.freshness.status, 'stale');
    assert.equal(r3.freshness.staleRepos[0].reason, 'head-moved');
    assert.equal(r3.askResult.matches[0].recipeId, 'java.tenant.count');

    // Re-sync without --schema: the previous snapshot is reused and the changelog records the new API.
    const r4 = await syncLivingCodeMap(qaDir, { repos: [repo] });
    assert.equal(r4.unchanged, false);
    assert.equal(r4.freshness.status, 'fresh');
    assert.equal(r4.evolution.changed, true);
    assert.equal(r4.evolution.latest.apisAdded, 1);
    // system_tenant exists only in the schema snapshot, so this recipe proves the snapshot was reused.
    const cb4 = JSON.parse(fs.readFileSync(r4.metricsCookbookPath, 'utf8'));
    assert.ok(cb4.recipes.some((r) => r.id === 'java.tenant.count'));
    const changelog = fs.readFileSync(r4.mapChangelogMdPath, 'utf8');
    assert.match(changelog, /PUT \/teach\/apply-order\/refund/);

    const r5 = await syncLivingCodeMap(qaDir, { repos: [repo], skipWriteIfUnchanged: true });
    assert.equal(r5.unchanged, true);

    // MCP resources and prompts expose the new artifacts; graph-summary carries feature/cookbook/freshness.
    const ctx = { workspaceRoots: [tmp] };
    const enc = encodeURIComponent(host);
    for (const key of ['onboarding', 'feature-map', 'feature-map-json', 'metrics-cookbook', 'metrics-cookbook-json', 'map-changelog']) {
      assert.ok(getMcpResourceTemplates().some((t) => t.uriTemplate === `aitest://project/{target}/${key}`), `template ${key}`);
      assert.ok(getMcpResourceDefinitions(host).some((d) => d.uri === `aitest://current/${key}`), `current ${key}`);
      const res = readMcpResource(`aitest://project/${enc}/${key}`, ctx);
      assert.ok(res?.contents?.[0]?.text && !res.contents[0].text.includes('not generated yet'), `resource ${key}`);
    }
    assert.match(readMcpResource(`aitest://project/${enc}/onboarding`, ctx).contents[0].text, /报名订单/);
    const summary = JSON.parse(readMcpResource(`aitest://project/${enc}/graph-summary`, ctx).contents[0].text);
    assert.equal(summary.featureMap.present, true);
    assert.equal(summary.featureMap.topRegression[0].name, '报名订单');
    assert.ok(summary.metricsCookbook.recipeIds.includes('java.tenant.active'));
    assert.equal(summary.freshness.status, 'fresh');
    assert.equal(getMcpResourceDefinitions(null).length, 3);

    assert.ok(getMcpPromptDefinitions().some((p) => p.name === 'assess-change-risk'));
    const prompt = buildPromptMessages('assess-change-risk', { target: host, change: 'teach_apply_order', lang: 'en' });
    assert.match(prompt.messages[0].content.text, /blast="teach_apply_order"/);
    assert.match(buildPromptMessages('understand-business-and-data', { target: host }).messages[0].content.text, /ask=/);

    const mapTool = TOOL_BY_NAME.get('aitest_map_sync');
    assert.ok(mapTool?.inputSchema?.properties?.ask);
    assert.ok(mapTool?.inputSchema?.properties?.blast);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
