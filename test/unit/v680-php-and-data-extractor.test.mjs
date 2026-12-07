import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyTableActivityRole,
  extractJavaEntityDetails,
  extractJavaEnumDetails,
  extractPythonDataDetails,
  extractScheduledAnnotations,
  extractShardingBase,
  extractSqlDdlDetails,
  extractTsAndPrismaDetails,
} from '../../src/codemap/data-extractor.mjs';
import {
  extractPhpDatabasePrefix,
  extractPhpEndpointsAndEntities,
  stripPhpComments,
} from '../../src/codemap/php-extractor.mjs';

test('stripPhpComments and extractPhpDatabasePrefix parse ThinkPHP config safely', () => {
  const src = `<?php
// 'prefix' => 'wrong_'
$url = "https://example.local/api#hash"; # inline comment
return [
  /* 'prefix' => 'commented_' */
  'prefix' => 'app_',
];
`;
  const clean = stripPhpComments(src);
  assert.doesNotMatch(clean, /wrong_/);
  assert.doesNotMatch(clean, /commented_/);
  assert.match(clean, /https:\/\/example\.local\/api#hash/);
  assert.equal(extractPhpDatabasePrefix(src), 'app_');
});

test('extractPhpEndpointsAndEntities extracts ThinkPHP controllers, models, prefix, ORM relations, and dicts', () => {
  const ctrl = `<?php
namespace app\\admin\\controller\\order;
class Apply extends Backend {
  public function _initialize() {}
  public function index() {
    $rows = Db::name('apply_order')->where('tenant_id', 1)->select();
    return $this->json($rows);
  }
  public function approve() {}
}
`;
  const ctrlRes = extractPhpEndpointsAndEntities({
    relFile: 'application/admin/controller/order/Apply.php',
    text: ctrl,
    tablePrefix: 'app_',
  });
  const paths = ctrlRes.endpoints.map((e) => e.path);
  assert.ok(paths.includes('/admin/order/apply/index'));
  assert.ok(paths.includes('/admin/order/apply/approve'));
  assert.equal(paths.some((p) => p.includes('_initialize')), false);
  assert.ok(ctrlRes.entities.some((e) => e.table === 'app_apply_order'));

  const model = `<?php
namespace app\\common\\model;
use traits\\model\\SoftDelete;
/** Billing invoice record */
class Invoice extends Model {
  use SoftDelete;
  protected $deleteTime = 'deletetime';
  protected $readonly = ['school_id', 'createtime'];
  public function getStatusList() {
    return ['0' => __('Status 0'), '1' => __('Status 1'), '2' => __('Refunded')];
  }
  public function school() {
    return $this->belongsTo('School', 'school_id', 'id');
  }
}
`;
  const modelRes = extractPhpEndpointsAndEntities({
    relFile: 'application/common/model/Invoice.php',
    text: model,
    tablePrefix: 'app_',
  });
  assert.equal(modelRes.dataEntities[0]?.table, 'app_invoice');
  assert.equal(modelRes.dataEntities[0]?.softDeleteColumn, 'deletetime');
  assert.equal(modelRes.dataEntities[0]?.tenantKey, 'school_id');
  assert.equal(modelRes.relations.length, 1);
  assert.equal(modelRes.relations[0].toTable, 'app_school');
  assert.equal(modelRes.enums.length, 1);
  assert.equal(modelRes.enums[0].entries.length, 3);
});

test('Java entity/enum/scheduled extractors capture metadata, inverted status traps, and cron writers', () => {
  const javaEntity = `package com.example.saas.dal.dataobject;
@TableName(value = "ord_apply_order", autoResultMap = true)
@DS("slave")
public class ApplyOrderDO extends TenantBaseDO {
  @TableId
  private Long id;
  /** Payment channel status */
  private Integer payStatus;
  @TableLogic
  private Boolean deleted;
  private LocalDateTime createTime;
}
`;
  const ents = extractJavaEntityDetails('src/main/java/com/example/saas/dal/dataobject/ApplyOrderDO.java', javaEntity);
  assert.equal(ents.length, 1);
  assert.equal(ents[0].table, 'ord_apply_order');
  assert.equal(ents[0].dataSource, 'slave');
  assert.equal(ents[0].tenantKey, 'tenant_id');
  assert.equal(ents[0].softDeleteColumn, 'deleted');
  assert.ok(ents[0].timeColumns?.includes('create_time'));
  assert.ok(ents[0].columns?.some((c) => c.name === 'pay_status' && c.comment.includes('Payment channel status')));

  const invertedEnum = `package com.example.saas.enums;
@AllArgsConstructor
public enum CommonStatusEnum {
  DISABLE(0, "关闭"),
  ENABLE(1, "开启");
}
`;
  const enums = extractJavaEnumDetails('src/main/java/com/example/saas/enums/CommonStatusEnum.java', invertedEnum);
  assert.equal(enums.length, 1);
  assert.equal(enums[0].caveats.length, 1);
  assert.match(enums[0].caveats[0], /INVERTED_STATUS_TRAP/);

  const cronJob = `package com.example.saas.job;
public class DailyStatsJob {
  @Resource
  private ApplyOrderMapper applyOrderMapper;
  @XxlJob("dailyStatsSync")
  @Scheduled(cron = "0 0 1 * * ?")
  public void execute() {}
}
`;
  const jobs = extractScheduledAnnotations('src/main/java/com/example/saas/job/DailyStatsJob.java', cronJob);
  assert.equal(jobs.length, 1);
  assert.deepEqual(jobs[0].mapperTypes, ['ApplyOrderMapper']);
  assert.ok(jobs[0].jobNames.includes('dailyStatsSync'));
  assert.equal(extractShardingBase('ord_class_student_2025'), 'ord_class_student');
});

test('SQL DDL, Prisma/TS, Python ORM, and table operational classifier work uniformly', () => {
  const sql = `CREATE TABLE IF NOT EXISTS \`tenant_audit_log\` (
    id BIGINT NOT NULL COMMENT 'Primary key',
    tenant_id BIGINT NOT NULL,
    org_id BIGINT REFERENCES org_profile(id),
    create_time DATETIME
  );`;
  const sqlOut = extractSqlDdlDetails('db/init.sql', sql);
  assert.equal(sqlOut.dataEntities.length, 1);
  assert.equal(sqlOut.dataEntities[0].tenantKey, 'tenant_id');
  assert.equal(sqlOut.relations[0].toTable, 'org_profile');

  const prismaOut = extractTsAndPrismaDetails(
    'prisma/schema.prisma',
    '.prisma',
    `model InvoiceItem {\n  id Int @id\n  orderId Int\n  order Order @relation(fields: [orderId], references: [id])\n  @@map("billing_invoice_item")\n}`
  );
  assert.equal(prismaOut.dataEntities[0].table, 'billing_invoice_item');
  assert.equal(prismaOut.relations[0].toTable, 'Order');

  const pyOut = extractPythonDataDetails(
    'models.py',
    `class OrderMode(StrEnum):\n    PAID = "paid"\nclass InvoiceModel(Base):\n    __tablename__ = "py_invoice"\n    school_id = Column(Integer)\n    user_id = Column(Integer, ForeignKey("py_user.id"))\n    created_at = Column(DateTime)\n`
  );
  assert.equal(pyOut.domainEnums[0].name, 'OrderMode');
  assert.equal(pyOut.dataEntities[0].tenantKey, 'school_id');
  assert.equal(pyOut.relations[0].toTable, 'py_user');

  const cronCls = classifyTableActivityRole({ table: 'ord_data_stats_record', schema: 'saas_job', columns: ['tenant_id', 'update_time'] });
  assert.equal(cronCls.role, 'CRON_SNAPSHOT_EXCLUDE');
  const actCls = classifyTableActivityRole({ table: 'ord_apply_order', schema: 'saas_core', columns: ['tenant_id', 'create_time'], cronWrittenBy: ['DailyStatsJob'] });
  assert.equal(actCls.role, 'ACTIVITY_SIGNAL_PRIMARY');
  assert.match(actCls.filterHint, /cron/i);
});
