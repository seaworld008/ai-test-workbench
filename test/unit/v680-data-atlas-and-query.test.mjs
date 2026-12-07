import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildCompositeCodeMapQuery,
  buildLivingDataAtlas,
  generateDataAtlasHtml,
  generateDataAtlasMarkdown,
  loadSchemaSnapshot,
  loadSemanticRules,
  syncLivingCodeMap,
} from '../../src/app/index.mjs';
import { indexRepositoriesSource } from '../../src/codemap/adapters.mjs';
import { runInit } from '../../src/init.mjs';
import { validateToolPathArgs } from '../../src/mcp/security.mjs';
import { getMcpPromptDefinitions, getMcpResourceDefinitions, readMcpResource } from '../../src/mcp/resources.mjs';
import { TOOL_BY_NAME } from '../../src/mcp/registry.mjs';

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('loadSchemaSnapshot + loadSemanticRules + buildLivingDataAtlas fuse multi-repo PHP/Java + snapshot + drift', () => {
  const tmp = makeTmpDir('aitw-v680-atlas-');
  try {
    const javaRepo = path.join(tmp, 'cloud-svc');
    const phpRepo = path.join(tmp, 'legacy-php');
    fs.mkdirSync(path.join(javaRepo, 'src/main/java/com/ex/dal/dataobject'), { recursive: true });
    fs.mkdirSync(path.join(javaRepo, 'src/main/java/com/ex/enums'), { recursive: true });
    fs.mkdirSync(path.join(javaRepo, 'src/main/java/com/ex/job'), { recursive: true });
    fs.mkdirSync(path.join(javaRepo, 'src/main/resources/mapper'), { recursive: true });
    fs.mkdirSync(path.join(phpRepo, 'application/admin/controller/order'), { recursive: true });
    fs.mkdirSync(path.join(phpRepo, 'application/common/model'), { recursive: true });

    fs.writeFileSync(
      path.join(javaRepo, 'src/main/java/com/ex/dal/dataobject/ApplyOrderDO.java'),
      `package com.ex.dal.dataobject;
@TableName("teach_apply_order")
public class ApplyOrderDO extends TenantBaseDO {
  /** Order status code */
  private Integer status;
  @TableLogic
  private Boolean deleted;
  private LocalDateTime createTime;
}`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(javaRepo, 'src/main/java/com/ex/enums/ToggleStatusEnum.java'),
      `package com.ex.enums;
public enum ToggleStatusEnum {
  OFF(0, "关闭"),
  ON(1, "开启");
}`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(javaRepo, 'src/main/java/com/ex/job/StatsRefreshJob.java'),
      `package com.ex.job;
public class StatsRefreshJob {
  @Resource
  private ApplyOrderMapper applyOrderMapper;
  @Scheduled(cron = "0 5 * * * ?")
  public void run() {}
}`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(javaRepo, 'src/main/resources/mapper/ApplyOrderMapper.xml'),
      `<?xml version="1.0" encoding="UTF-8"?>
<mapper namespace="com.ex.dal.mysql.ApplyOrderMapper">
  <select id="selectJoined">SELECT a.id FROM teach_apply_order a JOIN user_student s ON a.student_id = s.id</select>
</mapper>`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(phpRepo, 'application/database.php'),
      `<?php return ['prefix' => 'legacy_'];`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(phpRepo, 'application/common/model/ApplyOrder.php'),
      `<?php
namespace app\\common\\model;
class ApplyOrder extends Model {
  protected $name = 'apply_order';
  protected $readonly = ['school_id'];
  public function school() { return $this->belongsTo('School', 'school_id', 'id'); }
}`,
      'utf8'
    );

    const schemaPath = path.join(tmp, 'schema_snapshot.json');
    fs.writeFileSync(
      schemaPath,
      JSON.stringify({
        java: {
          tables: [
            { TABLE_SCHEMA: 'app_core', TABLE_NAME: 'teach_apply_order', TABLE_COMMENT: 'Course enrollment order' },
            { TABLE_SCHEMA: 'app_job', TABLE_NAME: 'teach_data_stats_record', TABLE_COMMENT: 'Nightly stats' },
            { TABLE_SCHEMA: 'app_core', TABLE_NAME: 'teach_class_student_2025', TABLE_COMMENT: 'Shard 2025' },
          ],
          columns: [
            { TABLE_SCHEMA: 'app_core', TABLE_NAME: 'teach_apply_order', COLUMN_NAME: 'tenant_id', COLUMN_TYPE: 'bigint', COLUMN_COMMENT: 'Tenant' },
            { TABLE_SCHEMA: 'app_core', TABLE_NAME: 'teach_apply_order', COLUMN_NAME: 'create_time', COLUMN_TYPE: 'datetime', COLUMN_COMMENT: 'Created' },
            { TABLE_SCHEMA: 'app_job', TABLE_NAME: 'teach_data_stats_record', COLUMN_NAME: 'tenant_id', COLUMN_TYPE: 'bigint', COLUMN_COMMENT: 'Tenant' },
            { TABLE_SCHEMA: 'app_job', TABLE_NAME: 'teach_data_stats_record', COLUMN_NAME: 'update_time', COLUMN_TYPE: 'datetime', COLUMN_COMMENT: 'Updated' },
          ],
          indexes: [{ TABLE_SCHEMA: 'app_core', TABLE_NAME: 'teach_apply_order', INDEX_NAME: 'PRIMARY', COLUMN_NAME: 'id' }],
        },
        php: {
          tables: [{ TABLE_SCHEMA: 'legacy_db', TABLE_NAME: 'legacy_apply_order', TABLE_COMMENT: 'Legacy enrollment' }],
          columns: [{ TABLE_SCHEMA: 'legacy_db', TABLE_NAME: 'legacy_apply_order', COLUMN_NAME: 'school_id', COLUMN_TYPE: 'int' }],
          indexes: [],
        },
      }),
      'utf8'
    );

    const rulesPath = path.join(tmp, 'semantic-rules.json');
    fs.writeFileSync(
      rulesPath,
      JSON.stringify({
        metrics: [
          {
            id: 'tenant_last_active_time',
            name: 'Tenant Last Active Time',
            description: 'Latest real user business activity excluding cron snapshots',
            targetTables: ['teach_apply_order', 'legacy_apply_order'],
            excludeTables: ['teach_data_stats_record'],
            sqlHint: 'MAX(create_time) WHERE deleted = 0',
          },
        ],
        excludedActors: [{ name: 'qa_bot_admin', reason: 'Internal ops demo account' }],
        caveats: [{ id: 'custom-tz', severity: 'INFO', title: 'UTC+8 timestamps', description: 'Compare timestamps in UTC+8.' }],
      }),
      'utf8'
    );

    const srcIdx = indexRepositoriesSource([javaRepo, phpRepo], { prefixSingleRepo: true });
    const snap = loadSchemaSnapshot(schemaPath);
    const rules = loadSemanticRules(rulesPath, null);
    assert.ok(snap && snap.tables.length === 4);
    assert.equal(rules.exists, true);

    const atlas = buildLivingDataAtlas({ sourceIndex: srcIdx, schemaSnapshot: snap, semanticRules: rules, nowIso: '2026-12-07T00:00:00.000Z' });
    const applyEnt = atlas.entities.find((e) => e.table === 'teach_apply_order');
    const statsEnt = atlas.entities.find((e) => e.table === 'teach_data_stats_record');
    assert.equal(applyEnt?.operationalRole, 'ACTIVITY_SIGNAL_PRIMARY');
    assert.equal(statsEnt?.operationalRole, 'CRON_SNAPSHOT_EXCLUDE');
    assert.ok(applyEnt?.cronWrittenBy.some((j) => j.includes('StatsRefreshJob')));
    assert.ok(atlas.relationships.some((r) => r.type === 'SHARD_OF' && r.toTable === 'teach_class_student'));
    assert.ok(atlas.relationships.some((r) => r.type === 'CROSS_SYSTEM_BRIDGE'));
    assert.ok(atlas.semanticLayer.caveats.some((c) => c.id.includes('ToggleStatusEnum')));

    const md = generateDataAtlasMarkdown(atlas, 'en');
    assert.match(md, /Living Data & Semantic Atlas/);
    assert.match(md, /teach_data_stats_record/);

    const html = generateDataAtlasHtml(atlas);
    assert.match(html, /Living Data/);
    assert.doesNotMatch(html, /https:\/\/cdn/i);

    const qStats = buildCompositeCodeMapQuery('teach_data_stats_record', {}, {}, null, atlas);
    assert.equal(qStats.matchedEntities.length, 1);
    assert.ok(qStats.queryWarnings.some((w) => w.includes('EXCLUDE_FROM_ACTIVE_SIGNAL')));

    const qEnum = buildCompositeCodeMapQuery('ToggleStatusEnum', {}, {}, null, atlas);
    assert.equal(qEnum.matchedEnums.length, 1);
    assert.ok(qEnum.queryWarnings.some((w) => w.includes('INVERTED_STATUS_TRAP')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('syncLivingCodeMap end-to-end writes Data Atlas artifacts, skips unchanged, and respects MCP security/resources', async () => {
  const tmp = makeTmpDir('aitw-v680-e2e-');
  const outside = makeTmpDir('aitw-v680-out-');
  try {
    const repoDir = path.join(tmp, 'sample-saas');
    fs.mkdirSync(path.join(repoDir, 'app/Http/Controllers'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({ name: 'sample-saas' }), 'utf8');
    fs.writeFileSync(path.join(repoDir, 'routes.php'), `<?php\nRoute::get('/api/health', 'HealthController@index');\n`, 'utf8');
    fs.writeFileSync(
      path.join(tmp, 'ddl.sql'),
      `CREATE TABLE saas_ping (id INT PRIMARY KEY, school_id INT, create_time DATETIME);`,
      'utf8'
    );
    await runInit({ target: repoDir, skipInstall: true, skipBrowser: true, lang: 'en', json: true });
    const qaDir = path.join(repoDir, 'qa');

    const res1 = await syncLivingCodeMap(qaDir, {
      repos: [repoDir],
      schemaPath: path.join(tmp, 'ddl.sql'),
      query: 'saas_ping',
      skipWriteIfUnchanged: true,
    });
    assert.equal(res1.unchanged, false);
    assert.ok(fs.existsSync(res1.dataAtlasPath));
    assert.ok(fs.existsSync(res1.dataAtlasMdPath));
    assert.ok(fs.existsSync(res1.atlasViewerPath));
    assert.equal(res1.queryResult?.matchedEntities?.[0]?.table, 'saas_ping');

    const res2 = await syncLivingCodeMap(qaDir, {
      repos: [repoDir],
      schemaPath: path.join(tmp, 'ddl.sql'),
      skipWriteIfUnchanged: true,
    });
    assert.equal(res2.unchanged, true);

    assert.equal(getMcpResourceDefinitions(null).length, 3);
    assert.ok(getMcpPromptDefinitions().some((p) => p.name === 'understand-business-and-data'));
    const dataAtlasRes = readMcpResource(`aitest://project/${encodeURIComponent(repoDir)}/data-atlas`, { workspaceRoots: [tmp] });
    assert.ok(dataAtlasRes && dataAtlasRes.contents?.[0]?.text.includes('saas_ping'));
    const summaryRes = readMcpResource(`aitest://project/${encodeURIComponent(repoDir)}/graph-summary`, { workspaceRoots: [tmp] });
    const summaryJson = JSON.parse(summaryRes.contents[0].text);
    assert.equal(summaryJson.dataAtlas?.present, true);

    const mapTool = TOOL_BY_NAME.get('aitest_map_sync');
    assert.ok(mapTool?.inputSchema?.properties?.schemaPath);
    const blocked = validateToolPathArgs(
      { target: repoDir, schemaPath: path.join(outside, 'secret.json') },
      repoDir,
      [repoDir]
    );
    assert.equal(blocked.ok, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
