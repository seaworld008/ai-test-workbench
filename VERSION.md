# 版本与兼容性矩阵 (v6.10.0)

> [English Version](./VERSION.en.md) · [简体中文主文档](./README.md) · **工作台与门禁内核版本**：`6.10.0`（单一真源：`src/core/version.mjs`） · **核验日期**：`2026-12-30`

## 1. 运行时与工具链要求

| 组件 | 最低支持版本 | 推荐版本 | 本机实测版本 |
|---|---|---|---|
| **Node.js** | `>= 22.12.0`（Node 20 已 EOL） | `24 Maintenance LTS` / `26 Active LTS` | `v26.11.0` |
| **npm** | `>= 10.0.0` | `>= 11.0.0` | `11.20.0` |
| **Git** | `>= 2.35` | `>= 2.45` | `2.51.1.windows.1` |
| **MCP 协议** | `2024-11-05` | `2025-11-25`（Streamable HTTP / stdio / Legacy SSE） | `2024-11-05`..`2025-11-25` 全通过 |
| **Graph Sidecar (`codebase-memory-mcp`)** *(可选)* | `0.13.0`（精确锁版 + SHA-256） | `0.13.0`（`--ui=false` + 短路径隔离） | 需用匹配版本单独验收 |
| **Codex CLI** *(可选)* | `>= 0.150.0` | 最新稳定版 | `0.175.0` |
| **Claude Code** *(可选)* | `>= 2.0.0` | 最新稳定版 | `2.1.322` |

## 2. Schema 版本契约 (`src/core/version.mjs`)

| 工件类型 | 当前 Schema 版本 | 对应模块 |
|---|---|---|
| **Gate Kernel** | `6.10.0` | 权威源码 `src/kernel/gate-kernel.mjs`（18 条可插拔规则 `AITEST-G101..G118` + 经治理锁校验的声明式 `qa/support/project-rules.json`，治理锁同步封签 `.aitest/mcp.lock` 与 `.aitest/engine-manifest.json`，单向同步镜像 `templates/playwright-qa/support/gate-kernel.mjs`，`doctor` 与 `check:vendor` 双重校验漂移） |
| **Data Flow** | v1 | [业务数据流与真实源码验收](./docs/source-verification.md) · `data-flow.json` · `DATA_FLOW.md` · `project-viewer.html` |
| **Living Code Map** | `v5.2` (`schemaVersion: 5`) | `src/codemap/{sync,v5-fusion,php-extractor,python-extractor,query}.mjs`、`src/codemap/providers/`（PHP ThinkPHP/FastAdmin/Laravel 全栈提取 + Vue 3/TS 泛型 HTTP + Python 多框架 + Spring/MyBatis L0 提取 + 大仓扫描预算 `32000`/仓 + `MAX_SERVICE_CHAINS=20000` + L1 解耦 `codebase-memory-mcp@0.13.0` 侧车 + L2 反腐败融合） |
| **Living Data & Semantic Atlas** | `v1` (`schemaVersion: 1`) | `src/codemap/{data-extractor,schema-ingest,data-atlas,atlas-viewer,query}.mjs`（Java/PHP/SQL/Prisma/Python 实体/字段注释/外键/枚举字典、`@Scheduled`/`@XxlJob` 写表关联、反转状态陷阱检测 `INVERTED_STATUS_TRAP`、五类表角色分类、`information_schema`/DDL 快照漂移检测、`semantic-rules.json` 指标口径与离线零 CDN `atlas-viewer.html`） |
| **Feature Map / Metrics Cookbook / Map Evolution** | `v1` (`schemaVersion: 1`) | `src/codemap/{feature-map,metric-sql,metric-cookbook,metric-ask,blast-radius,evolution,onboarding}.mjs`（Java `@Tag`/`@Operation` 与 PHP DocBlock 功能提取 + P0–P3 回归分层、42 条只读 SELECT 指标菜谱与 `--ask` 自然语言问数 + `isReadOnlySelectSql` 守卫 + 索引首列 PERF 预警 + 实付金额/完成态口径推导、`--blast` 爆炸半径与只读 `sanitySql`、图谱快照 diff 与 `fresh`/`stale` 新鲜度、`ONBOARDING.md`） |
| **Graph Impact Index** | `v1` (`pipe-sharded-v1` / Diff-Impact v3.1) | `src/impact/graph-index.mjs`、`src/impact/graph-index-codec.mjs`、`src/impact/global-infra-guard.mjs`、`src/impact/scanner.mjs`、`src/impact/graph.mjs`（共享 `.git` Monorepo 差异重映射 + Python `.py` 反向导入图 + `knowledge/graph-impact-index.json` 16 分片 `<20ms` 延迟水合 + `>65` 高扇入 Fail-Closed 哨兵 + Global Infra Guard） |
| **8-Pillar MCP Hub** | `v1` (`.aitest/mcp.lock`) | `src/mcp-hub/catalog.mjs`、`src/mcp-hub/auditor.mjs`（8 大支柱新增 `code-intelligence`，`mcp doctor` 强检原生侧车 `--ui=false` 与二进制 SHA-256） |
| **Differential Parity Oracle** | `v1` | `src/kernel/diff-oracle.mjs` / `src/parity/`（五级检查点 `CP1..CP5`、`shape-only` 零明文形状指纹 `fp_<12hex>` 与零依赖 SSE 重组 `src/core/stream-sse.mjs`） |
| **Memory Loop & Seam Card** | `v1` | `src/memory/` / `src/learn.mjs` / `src/verdict/seam-card.mjs`（受锁 `qa/known-blockers.json`、待审提案 `learn-proposals.{json,md}` 与人类守门员焦点卡） |
| **CommandResult & Verdict** | `v2` | `src/core/outcome.mjs` / `src/verdict.mjs`（统一 `CommandResult<T>` 信封、`AITEST_RESULT_FILE` 帧化 IPC 与 `scope.graphEngine` 证明书绑定） |
| **Governance Lock** | `v1` | `src/governance.mjs`（`.aitest/governance.lock`） |
| **Template Manifest** | `v1` | `src/upgrade.mjs` / `src/init.mjs`（`.aitest/template-manifest.json`） |
| **Run Ledger & Attestation** | `v1` | `src/ledger.mjs` / `src/verdict.mjs`（`.aitest/runs/<runId>/manifest.json` & `attestation.json`） |
| **Heal Session & Quarantine** | `v1` | `src/heal.mjs` / `src/flaky.mjs` |

## 3. 根包开发依赖与模板精确锁死依赖清单

根包 `package.json` 保持 **0 个运行时第三方依赖**（`dependencies` 缺省），仅在 `devDependencies` 中精确锁定 `typescript@6.0.3` 与 `@types/node@26.6.12` 用于严格类型检查（`npm run typecheck`）。所有 `<repo>/qa` 模板依赖均采用精确版本锁定（不带 `^`）：

| npm 包名 | 精确锁死版本 | 核心用途 |
|---|---|---|
| `@playwright/test` | `1.66.1` | 测试运行器、Chromium、`init-agents` 与内置 `run-test-mcp-server` |
| `@axe-core/playwright` | `4.14.1` | 自动化机器可检 WCAG 2.0/2.1/2.2 A 与 AA 无障碍扫描 |
| `eslint` | `10.17.0` | 静态防假绿语法与裸 `request.newContext()` / `test.fail()` 阻断 |
| `eslint-plugin-playwright` | `2.12.3` | 强制执行 `expect-expect`、`no-skipped-test`、`no-wait-for-timeout` 等 |
| `typescript-eslint` | `8.79.0` | TypeScript ESLint Flat Config 解析 |
| `typescript` | `6.0.3` | 根工程严格 `checkJs`（`strict: true`）与 QA 工程 `tsc --noEmit` 校验 |
| `@types/node` | `26.6.12` | Node.js 类型定义 |

## 4. 官方 CI Docker 镜像对齐表

| `@playwright/test` 版本 | 官方 Docker 镜像 | Chromium 修订版 |
|---|---|---|
| `1.66.1` | `mcr.microsoft.com/playwright:v1.66.1-noble` | `chromium-1260` (`Chrome for Testing 161.0.8219.4`) |
