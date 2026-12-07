# ADR-0009：活体功能地图、指标菜谱、爆炸半径与图谱演进（Feature Map v1 + Metrics Cookbook v1 + Map Evolution v1）

> [English Version](./0009-feature-map-metrics-cookbook-and-blast-radius.en.md) · [简体中文主文档](../../README.md) · [系统架构](../../ARCHITECTURE.md) · [ADR-0008 活体数据与语义图谱](./0008-living-data-atlas-and-semantic-layer.md) · [升级指南](../upgrade.md)

- **状态**：已采纳（Accepted，`v6.9.0` 全量落地，通过合成单测与双代企业 SaaS 多仓建图 + CloudDM 只读真实库表验证）
- **决策日期**：`2026-12-07`

---

## 1. 背景与实际痛点（从“看懂数据”走向“看懂功能、问数与变更风险”）

ADR-0008 解决了“看懂业务数据与统计口径”，但在真实企业双代 SaaS（Java/Spring Cloud 新一代 + PHP/ThinkPHP 遗留 + Vue 3 前端）上，AI Agent 与研发/测试仍面临四类高频难题：

1. **功能视角缺失**：路由/API/链路是机器视角，业务沟通与回归排期需要“报名订单、换班管理”级别的功能清单与 P0–P3 分层，人工梳理 8000+ API 不可持续；
2. **业务问数全靠老手**：运营/领导随口一问“近 30 天活跃学校数”“今年订单金额”，需要从零推断租户键、软删除、时间列、分片与状态码口径，且容易把取消/退款单计入金额、把 `update_time` 当作业务时间；
3. **变更前没有一键风险半径**：改一张表或一个控制器前，无法一次回答“波及哪些 API/功能/库表、风险等级、必测什么”；
4. **图谱是否过期不可知**：多仓持续演进，`graph-summary` 无法回答“这张图还新鲜吗、上次建图以来改了什么”。

---

## 2. 核心设计（零依赖扩展，守恒 450 LOC/文件 与 17 权威 MCP 工具）

1. **活体功能地图（`src/codemap/feature-map.mjs`）**：
   - 提取 Java `@Tag`/`@Operation` 与 PHP 控制器/方法 DocBlock 生成人类可读功能名与操作清单（`extractControllerDocs`）；
   - `deriveFeatureModule` 按 URL 前缀归并功能模块；结合 `graph-impact-index.json` 扇入与定时任务写表计算 P0–P3 回归分层与 `suggestedTest`；
   - 输出 `knowledge/feature-map.json`（`SCHEMA_VERSIONS.featureMap = 1`）与人读 `FEATURE_MAP.md`。
2. **活体指标菜谱（`src/codemap/{metric-sql,metric-cookbook,metric-ask}.mjs`）**：
   - 从 Data Atlas 自动生成租户/用户/订单/活跃四类只读 SELECT 草稿菜谱；`timeOps` 统一 datetime 与整数 epoch（`UNIX_TIMESTAMP(...)`）时间谓词；
   - `isReadOnlySelectSql` 单语句只读守卫（字符串/注释掩码后拒绝写操作、`INTO OUTFILE`、`SLEEP` 等），未过守卫的语义层 `sqlHint` 不予发布；
   - `perfWarnings` 基于 schema 快照 `idx_cols` 解析出的索引首列（`indexLeadColumns`），对百万行级大表的时间过滤给出 PERF 预警；
   - 金额口径双重防错：`pickAmountColumn` 实付金额列优先（`actually_amount` > `total_amount` > `amount`），`successStatusFilter` 从列注释（`3=报名完成`）或同名代码枚举推导完成态状态码，自动排除取消/退款单；
   - `--ask`（`metric-ask.mjs`）解析中文/英文自然语言时间窗（近 N 天/周、今年），匹配菜谱并渲染 `{{days}}` 参数，同时产出 `semantic-rules.suggested.json` 供人工评审固化。
3. **爆炸半径（`src/codemap/blast-radius.mjs`）**：`--blast <table|file|File#method|/api/path|feature>` 聚合受影响 API/路由/功能/库表、风险等级与必测清单，并为受影响表生成只读 `sanitySql`。
4. **图谱演进与新鲜度（`src/codemap/evolution.mjs`）**：每次建图写 `map-snapshot.json`，跨运行 diff 路由/实体/功能增删生成 `MAP_CHANGELOG.md`；`assessMapFreshness` 对比 Git 修订输出 `fresh` / `stale`。
5. **零基础上手（`src/codemap/onboarding.mjs`）**：自动生成 `ONBOARDING.md`（系统清单、数据底座、首选问数与改造前爆炸半径工作流）。
6. **CLI / MCP 协同**：`map` 新增 `--ask` / `--blast`（镜像进 `aitest_map_sync`）；新增只读资源 `onboarding` / `feature-map(-json)` / `metrics-cookbook(-json)` / `map-changelog`，`graph-summary` 聚合 `featureMap` / `metricsCookbook` / `freshness`，新增 `assess-change-risk` Prompt。

---

## 3. 真实环境验证（`local-workbench` + 只读库表核验）

- 双代 SaaS 三仓建图：8074 API、1307 链路、1139 实体（834 schema 背书）、1073 功能、42 条菜谱（JAVA 20 / PHP 22），建图约 9 秒；
- 菜谱 SQL 经 CloudDM 只读会话逐条执行成功（单条毫秒级），租户数、近 30 天活跃租户数与人工审计一致；金额口径经真实数据反证后修正为“完成态状态码 + 实付金额列”。

## 4. 安全与合规不变量

1. **绝不连库**：工作台只生成只读 SQL 草稿，不内置数据库驱动、不执行任何 SQL；执行与否由人类在受控只读通道决定；
2. **只读守卫 fail-closed**：任何未通过 `isReadOnlySelectSql` 的语句一律降级为“仅供审阅”，`recipes[].sql` 置空；
3. **反提示词投毒**：功能名、列注释、语义规则一律经 `sanitizeUntrustedCodeMetadata` / `redactSecrets` 清洗；单测与文档仅用合成数据；
4. **守恒约束**：不新增顶级 MCP 工具（17 个不变）、每文件 ≤ 450 LOC、零运行时依赖。
