# ADR-0008：活体业务数据与语义图谱 (`CodeMap v5.2` + `Data Atlas v1` + PHP 全栈与 Semantic Layer)

> [English Version](./0008-living-data-atlas-and-semantic-layer.en.md) · [简体中文主文档](../../README.md) · [系统架构](../../ARCHITECTURE.md) · [ADR-0007 外部图谱侧车](./0007-external-code-graph-engine.md) · [升级指南](../upgrade.md)

- **状态**：已采纳（Accepted，`v6.8.0` 全量落地，并通过合成多语言单测与多仓企业 SaaS 端到端实测验证）
- **决策日期**：`2026-12-07`

---

## 1. 背景与实际痛点（从“看懂代码调用”走向“看懂业务数据与统计口径”）

在真实企业级双代架构 SaaS 系统（遗留 PHP ThinkPHP/FastAdmin + 新一代 Java/Spring Cloud/MyBatis + OceanBase/MySQL 多库多表）的运维排障、数据摸查与回归治理实践中，仅靠代码路由和调用链仍面临五类高频“最后一公里”难题：

1. **多语言框架盲区（ThinkPHP/FastAdmin 约定路由与表前缀）**：旧系统往往不存在显式 `Route::*` 注册，而是通过目录约定映射控制器动作，表名依赖 `database.php` 的 `prefix`（如 `app_`）+ 模型 `$name`/`$table`/类推及 `Db::name(...)` 解析，字典通过 `get*List()` 定义；
2. **源码有逻辑、库表缺语义**：当业务/运维需要核查“租户最近真实活跃时间”或核心指标时，单纯依赖源码注释或直接查询数据库极易踩坑：
   - **定时聚合/快照表误判**：例如夜间跑批写入的 `*_stats_record`、`*_data_statistics` 或 `@Scheduled`/`@XxlJob` 定时写表会不断刷新 `update_time`，若误作活跃信号会导致休眠租户被判定为“今日活跃”；
   - **布尔/状态枚举反转陷阱**：如 `0=关闭/禁用`、`1=开启/启用`，直觉写死 `status = 0` 会得到完全相反的统计结果；
   - **分表与跨库路由盲区**：按年份/分片命名的物理表（如 `*_2025`、`_sharding_*`）及 `@DS` 多数据源需要自动归并至逻辑主实体；
3. **源码与线上库表结构漂移（Schema Drift）**：实体类中声明了字段但未同步或仅存在线上表；需要零入侵接纳只读导出的 `information_schema` JSON / `.sql` DDL 快照并与源码持续比对；
4. **统计口径无法跨会话沉淀**：每次运维或领导询问业务口径都要重新翻源码，参考业界领先的 **Wren-MDL**（语义模型与关系声明）、**dbt MetricFlow**（指标与过滤口径单一真源）与 **OpenMetadata**（技术资产+业务概念分层）实践，我们需要零依赖的轻量声明式语义层；
5. **交互式离线审计视角缺失**：JSON 适于 Agent 消费，Markdown 与纯离线 HTML 视图便于研发/运维/测试快速人工核验。

---

## 2. 核心设计（零依赖扩展 CodeMap v5.2 与 Data Atlas v1）

在不增加任何根包运行时依赖、严格守恒 **`<= 450 LOC/文件`** 与 **17 个权威 MCP 工具**的前提下，我们在 `src/codemap/` 新增六项正交能力：

1. **PHP 全栈提取器（`src/codemap/php-extractor.mjs`）**：
   - O(N) 注释剥离后解析 `database.php` `prefix`、ThinkPHP/FastAdmin 约定控制器动作与 Laravel `Route::*` 显式路由；
   - 提取 `$name` / `$table` / 模型类名推理表名、`$readonly`、SoftDelete、`belongsTo` / `hasMany` / `hasOne` / `belongsToMany` ORM 关联、`get*List()` 字典与 PHP 8.1+ 原生 `enum`；
   - 默认提高单仓扫描预算 `DEFAULT_PER_REPO_SCAN_FILES = 32000`（保留 `DEFAULT_MAX_SCAN_FILES = 10000` 向后兼容边界）与 `MAX_SERVICE_CHAINS = 2000`。
2. **多语言富数据与作业提取器（`src/codemap/data-extractor.mjs`）**：
   - 提取 Java DO `@TableName`、`TenantBaseDO`/`BaseDO`、`@DS`、Javadoc 字段注释、MyBatis `@TableField`、SQL DDL（含列级内联 `REFERENCES` 外键）、Prisma `@relation`、Python SQLAlchemy/Django ORM 字段与枚举，以及 `@Scheduled` / `@XxlJob` 写表线索；
   - 自动检测 `0=关闭/禁用, 1=开启/启用` 类反转枚举陷阱并生成 `INVERTED_STATUS_TRAP` 警告；
   - 提供五分类表角色识别 `classifyTableActivityRole`：`ACTIVITY_SIGNAL_PRIMARY`、`ACTIVITY_SIGNAL_SECONDARY`、`CRON_SNAPSHOT_EXCLUDE`、`ARCHIVE_OR_BACKUP`、`PLATFORM_OR_SHARED`。
3. **只读库表快照与语义规则接入（`src/codemap/schema-ingest.mjs`）**：
   - 支持 `--schema <path>` 接入多系统 `information_schema` JSON（`{ <sys>: { tables, columns, indexes } }`）、单库 JSON、`{ schemas }` 与 `.sql` DDL；
   - 支持 `--semantic-rules <path>` 或默认 `<qaDir>/knowledge/semantic-rules.json` 定义指标 `metrics[]`、表角色覆写 `tableOverrides`、需排除的测试/批处理主体 `excludedActors[]` 与 `caveats[]`，全部经过 `sanitizeUntrustedCodeMetadata` + `redactSecrets` 清洗。
4. **活体数据与语义图谱引擎（`src/codemap/data-atlas.mjs`）**：
   - 融合代码实体、MyBatis XML 多表 Join、ORM/FK/分片 `SHARD_OF`/跨系统同名域桥接 `CROSS_SYSTEM_BRIDGE`、`@Scheduled`/`@XxlJob` 写表记录、库表快照与语义层规则；
   - 计算代码 ↔ 数据库双向 Schema 漂移（`missingInDb`、`undocumentedInCode`、`columnMismatches`）及跨运行演进历史（30 条指纹日志）；
   - 通过组合 `contentFingerprint` 实现源码、快照与语义规则三方零漂移时的幂等跳过写入（`unchanged: true`）。
5. **人机双读产物与零 CDN 离线视图（`src/codemap/atlas-viewer.mjs`）**：
   - 生成 **`knowledge/data-atlas.json`**（`SCHEMA_VERSIONS.dataAtlas = 1`）、**`knowledge/DATA_ATLAS.md`**（含 Mermaid 关系图、主/次活跃表与定时排除表对照、枚举陷阱与漂移摘要）及 XSS 安全的离线零 CDN **`knowledge/atlas-viewer.html`**（支持 `--no-html` 关闭）。
6. **组合数据查询与 MCP 只读表面演进（`src/codemap/query.mjs`、`src/mcp/prompts.mjs`、`src/mcp/resources.mjs`）**：
   - `buildCompositeCodeMapQuery` 扩展第 5 可选参数 `dataAtlas`，在保留原有 `matchedRoutes`/`matchedApis`/`matchedServiceChains`/`symbols` 的同时返回 `matchedEntities`、`matchedEnums`、`matchedRelationships`、`matchedMetrics`、`matchedCaveats` 与自动 `queryWarnings`（查询定时快照表自动弹出 `EXCLUDE_FROM_ACTIVE_SIGNAL`，查询反转枚举自动弹出 `INVERTED_STATUS_TRAP`）；
   - 不新增顶级 MCP 工具（守恒 17 工具），向 `aitest_map_sync` 增加 `schemaPath` / `semanticRulesPath` / `noHtml`（受 `validateToolPathArgs` 工作区边界守卫），新增 `aitest://project/{target}/data-atlas`、`data-atlas-json`、`understand-business-and-data` Prompt，并在 `graph-summary` 聚合 `dataAtlas` 状态摘要（无 target 基础资源保持 `3` 个）。

---

## 3. 安全与合规不变量

1. **零生产连库风险**：工作台仅消费本地代码、受边界守卫的只读导出的库表快照与本地语义 JSON，绝不内置数据库连接驱动或执行线上写入；
2. **反提示词投毒**：全部 Javadoc、数据库表/列注释、`semantic-rules.json` 描述在进入 JSON/Markdown/HTML 前均强制脱敏与转义（HTML 内嵌 JSON 严格转义 `<`/`>`/`&`）；
3. **测试隔离与去敏**：本仓单测与文档仅使用通用合成数据模型，严禁混入任何真实企业主机路径、租户名称或内部库表隐私。
