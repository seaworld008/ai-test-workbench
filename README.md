<div align="center">

# AI Test Workbench

**AI 驱动的系统探索、认知与可信验证工作台**

让 AI 不只是会写代码，更真正懂你的业务系统：把**源码 + 页面 UI + 接口调用 + 数据关系**自动探索成一张**持续进化的系统活地图**，再用**四层防假绿门禁**保证 AI 交付的测试结果真实可信。

[![CI](https://img.shields.io/github/actions/workflow/status/seaworld008/ai-test-workbench/ci.yml?branch=main&style=flat-square&logo=github&label=CI)](https://github.com/seaworld008/ai-test-workbench/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/seaworld008/ai-test-workbench?style=flat-square&color=0ea5e9&label=Release)](https://github.com/seaworld008/ai-test-workbench/releases)
[![npm](https://img.shields.io/npm/v/ai-test-workbench?style=flat-square&logo=npm&color=cb3837&label=npm)](https://www.npmjs.com/package/ai-test-workbench)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg?style=flat-square)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.12-339933?style=flat-square&logo=node.js&logoColor=white)](./VERSION.md)
[![Runtime Deps](https://img.shields.io/badge/runtime%20deps-0-10b981?style=flat-square)](./docs/adr/0001-mcp-protocol-stack-and-zero-dep-kernel.md)

[![MCP Protocol](https://img.shields.io/badge/MCP-2024--11--05%20..%202025--11--25-0284c7?style=flat-square)](./skills/ai-test-workbench/references/mcp-server-protocol.md)
[![MCP Tools](https://img.shields.io/badge/MCP%20tools-17%20canonical-0284c7?style=flat-square)](#6-mcp-工具矩阵自动生成与-cli-专属命令)
[![Living Map](https://img.shields.io/badge/Living%20Map-Code%20%C2%B7%20Feature%20%C2%B7%20Data%20%C2%B7%20Impact-7c3aed?style=flat-square)](#2-能做什么从源码--页面--接口--数据到系统活地图)
[![Fake-Green Escape](https://img.shields.io/badge/FGER%20(T2)-0.0%25-10b981?style=flat-square)](./bench/agentic/results/SUMMARY.md)
[![Gate FPR Holdout](https://img.shields.io/badge/Gate%20FPR%20(holdout%2C%20n%3D50)-6.1%25-0ea5e9?style=flat-square)](./bench/real-world/results/SUMMARY-v6-holdout.md)
[![Playwright](https://img.shields.io/badge/Playwright-1.66.1-2EAD33?style=flat-square&logo=playwright&logoColor=white)](https://playwright.dev/)

[English README](./README.en.md) · [AI Agent 快速上手](./docs/ai-agent-quickstart.md) · [AGENTS.md](./AGENTS.md) · [系统架构](./ARCHITECTURE.md) · [治理与四层门禁](./docs/governance.md) · [升级指南](./docs/upgrade.md) · [更新日志](./CHANGELOG.md)

<br />

<img src="./docs/assets/ai-test-workbench-overview.jpg" alt="AI Test Workbench — AI 驱动的系统探索、认知与可信验证工作台" width="760" />

</div>

[业务数据流与真实源码验收](./docs/source-verification.md) · 运行 `aitw map --target . --flow OrderService --json`，打开 `qa/knowledge/project-viewer.html` 追踪方法、消息和表。

已有索引时，运行 `aitw map --target . --read-only --brief --flow "OrderService#submit" --flow "orders" --json`。先核对版本、漏扫文件和最短路径，再展开 PHP 调用条件、表单来源和读写证据。用 `--compare` 对比两个版本的内部调用变化。

**[Agent 自主测试](./docs/autonomy.md)** · 运行 `aitw auto run --target . --json` 完成一轮探索、建图、生成、验证和学习。运行 `aitw auto start --target .` 开启后台持续测试。报告区分宿主 AI、模型服务和确定性执行。

---

**首次接入业务仓库**

```sh
npx --yes ai-test-workbench@6.11.0 setup --target .
```

[macOS/Linux 安装器](https://github.com/seaworld008/ai-test-workbench/releases/download/v6.11.0/install.sh) · [Windows 安装器](https://github.com/seaworld008/ai-test-workbench/releases/download/v6.11.0/install.ps1)

## 1. 你是否也有这些困惑？

| 日常困惑 | AI Test Workbench 怎么回答 | 一条命令入口 |
|---|---|---|
| 运营突然问：用户数、订单数、近 7 天新增是多少？ | **指标菜谱 + 自然语言问数**：从库表结构、租户键、软删除列、时间列与反转枚举自动生成只读 SELECT 草稿，避开定时快照表与 `0=开启` 类口径陷阱 | `aitw map --target <repo> --ask "近7天新增用户"` |
| 某个功能到底怎么用？核心链路在哪里？ | **功能地图 + 只读探索**：聚合路由/接口/控制器注解生成中文功能清单与 P0–P3 回归分层；有头浏览器只读巡检页面并沉淀 ARIA 页面档案 | `aitw explore --target <repo> --base-url <staging>` |
| 迁移或改一个服务，会影响哪些中间件、接口和数据？ | **爆炸半径 + Diff-Impact**：输入表名/文件/方法/接口/功能名，输出受影响 API、页面、功能、库表、风险等级与必测清单 | `aitw map --target <repo> --blast teach_apply_order` |
| 文档过时、人员变动，系统越来越难看懂？ | **持续进化的活地图**：每次建图记录快照与差异（`MAP_CHANGELOG.md`），按 Git 修订判定 `fresh` / `stale`，并生成新人上手的 `ONBOARDING.md` | `aitw map --target <repo>` |

> 所有探索与问数**默认只读**：写请求被默认拒绝防火墙拦截，生产域名硬阻断，指标 SQL 经单语句只读守卫，验证码/SSO 只能由人类通过 `auth-login` 完成。

---

## 2. 能做什么：从源码 + 页面 + 接口 + 数据到系统活地图

```mermaid
flowchart LR
    SRC["源码<br/>Java/Spring · PHP · Vue 3/TS · Python · Go"] --> AI
    UI["页面 UI<br/>只读浏览器探索 · ARIA 快照"] --> AI
    API["接口调用<br/>REST · Feign/Dubbo · MQ · 定时任务"] --> AI
    DB["数据关系<br/>DDL · information_schema · ORM"] --> AI
    AI["AI 自动探索与分析<br/>17 个 MCP 工具 · CLI --json"] --> MAP["系统动态地图<br/>knowledge/"]
    MAP --> CM["代码地图<br/>SYSTEM_MAP.md"]
    MAP --> FM["功能地图<br/>FEATURE_MAP.md"]
    MAP --> DM["数据流地图<br/>DATA_ATLAS.md · atlas-viewer.html"]
    MAP --> IM["影响范围地图<br/>graph-impact-index.json · --blast"]
```

| 地图 | 产物（`<repo>/qa/knowledge/`） | 内容 | MCP 只读资源 |
|---|---|---|---|
| **代码地图**（CodeMap v5.2） | `SYSTEM_MAP.md` · `code-map.json` | 多语言 Monorepo 自发现；路由 → 前端 API → 控制器 → Service → Mapper/XML → 表的全栈链路；可选锁版本 `codebase-memory-mcp@0.13.0` 侧车做符号级调用图 | `system-map` · `code-map` · `graph-summary` |
| **功能地图**（Feature Map v1） | `FEATURE_MAP.md` · `feature-map.json` | 从 Java `@Tag`/`@Operation`、PHP DocBlock 提取功能名与操作清单，按支付、鉴权、敏感数据、写操作、核心表、跨服务调用和定时写表等信号估算 P0–P3 回归优先级 | `feature-map` · `feature-map-json` |
| **数据流地图**（Data Atlas v1 + Metrics Cookbook v1） | `DATA_ATLAS.md` · `data-atlas.json` · `atlas-viewer.html` · `METRICS_COOKBOOK.md` | 实体/字段注释/外键/枚举字典、五类表角色（主/次活跃、定时快照排除、归档、平台共享）、反转枚举陷阱、库表漂移、`semantic-rules.json` 指标口径、只读指标 SQL 菜谱 | `data-atlas` · `metrics-cookbook` |
| **影响范围地图**（Diff-Impact v3.1 + Blast Radius） | `graph-impact-index.json`（`pipe-sharded-v1` 分片格式） | 符号级选测、Global Infra Guard；图谱结果不完整或单个符号的调用方超过 65 个时，禁用图谱缩圈；`--blast` 输出受影响 API/页面/功能/表与只读体检 SQL | `graph-summary` · Prompt `assess-change-risk` |
| **演进与上手** | `MAP_CHANGELOG.md` · `map-evolution.json` · `ONBOARDING.md` | 跨次建图的路由/实体/功能增删，Git 修订新鲜度判定，新人一页上手简报 | `map-changelog` · `onboarding` |

---

## 3. 核心能力、适用人群与已核实度量

### 六大核心能力

| 能力 | 解决什么 | 关键机制 | 入口（MCP / CLI） |
|---|---|---|---|
| **源码级理解** | 分析模块、服务、接口与依赖关系 | L0 零依赖全栈提取（Spring/MyBatis/Feign/XXL-Job、PHP ThinkPHP/FastAdmin/Laravel、Vue 3/TS 泛型 HTTP、Python FastAPI/Flask/Django 等）+ L1 锁版本侧车 + L2 反腐败融合；`--query` 组合检索符号/表/枚举 | `aitest_map_sync` · `aitw map --query OrderController` |
| **业务功能探索** | 结合页面与交互还原真实使用流程 | 默认拒绝写请求的只读浏览器探索，SPA 过渡态防串页、多门户切换熔断，生成 `specs/pages/*.md` 与 `system-overview` | `aitest_explore` · `aitest_bootstrap` · `aitw explore` |
| **数据关联梳理** | 梳理表、字段、实体与流转路径 | Data Atlas：`@Scheduled`/`@XxlJob` 写表关联、`information_schema`/DDL 快照漂移、语义规则层、离线零 CDN 可视化；`--ask` 自然语言问数 | `aitw map --schema <snapshot.json> --semantic-rules <rules.json>` |
| **变更影响分析** | 辅助评估升级、迁移与回归范围 | Diff-Impact v3.1（共享 `.git` Monorepo 重映射、Python 反向导入图、Global Infra Guard）+ `--blast` 爆炸半径 + `aitest_parity` 双目标五级检查点差分 | `aitest_impact` · `aitest_parity` · `aitw map --blast <table>` |
| **持续更新进化** | 随系统迭代持续同步认知地图 | 三方指纹无变化自动跳过写入；地图快照 diff、`fresh`/`stale` 新鲜度；`learn` 经验蒸馏与全仓回溯清扫 | `aitw map` · `aitw learn --action distill` |
| **可信测试验证** | 防止 AI 假绿，确保测试结果可靠 | 四层 Fail-Closed AST 门禁（`S0–S5` + `AITEST-G101..G118`）、治理锁、Run Ledger、A/B/C/D 自愈状态机、`verify-change` 一键判决与 Sigstore T2 证书 | `aitest_verify_change` · `aitest_audit` · `aitest_heal` |

### 适合谁用

| 角色 | 典型用法 |
|---|---|
| **运维 / SRE** | 用 `--ask` 回答业务数据问题，用 `perf` 跑 Web Vitals 与只读 API SLO，用 `diagnose` 关联 `trace-id`/`sw8` 与 VictoriaLogs 定位故障 |
| **DevOps** | 在 CI 接入可复用的 `aitest-verify.yml`，只把 T2 Sigstore 证书视为合入级绿灯 |
| **测试** | 只读探索生成页面档案与带 `REQ-xxx` 编号的测试计划，由 Diff-Impact 精准选测，门禁拦截弱断言 |
| **研发 / 架构师** | 改造前看 `--blast` 爆炸半径与功能 P0–P3 分层，迁移时用 `parity` 对比新旧两套环境 |
| **AI Agent 开发者** | 通过 `stdio` / Streamable HTTP / SSE 接入 17 个强类型 MCP 工具，读取 `structuredContent` 与 17 类只读资源 |

### 已核实度量指标

| 指标 | 已核实实测值（标明语料范围与复现入口） | 对应保障机制 |
|---|---|---|
| **假绿逃逸率 (`FGER-internal` / `FGER-holdout`)** | 内部对抗语料 **`0.0%` (`26/26`)** · 红队留出集 **`0.0%` (`24/24`)**（`npm run bench`） | 四层 fail-closed AST 门禁 (`AITEST-G101..G118`) + 粘性 T1 MAC 治理锁 |
| **良性重构误报率（内部良性语料）** | **`0.0%` (`12/12`)**（Prettier 换行、定位器重命名、ARIA 合并，`npm run bench`） | TypeScript Compiler API 全文件语义 AST 比对 |
| **Gate FPR（真实提交未见留出集，`v6.0` 盲测冻结，`n=50`，`seed=20261125`）** | **`6.1%` (`3/49` 正常提交，Wilson 95% CI `[2.1%, 16.5%]`)**；原始告警 `8.0%` (`4/50`，保留 `1/1` 真报)；较 v5.1.1 的 `12.2%` (`6/49`, CI `[5.7%, 24.2%]`) 下降 50% | 5 个宽松许可开源仓首次盲测（保持冻结不篡改），详见 [v6 留出集对比报告](./bench/real-world/results/SUMMARY-v6-holdout.md) |
| **Gate FPR（100-Commit 真实提交回归集，`v6.4.0+` 后验复测，`n=100`）** | 试跑集 **`4.2%` (`2/48`, CI `[1.2%, 14.0%]`)** · 留出集语料后验 **`4.1%` (`2/49`, CI `[1.1%, 13.7%]`)** · 合并 **`4.1%` (`4/97`, Wilson 95% CI `[1.6%, 10.1%]`，保留 `3/3` 真报)**；**`>=200` 正式评测：`pending`（不外推）** | AST 门禁 v2.2：跨文件标题池化 + 词法作用域栈 + 既有 `if` 块双计次守恒 (`G110`) + 受锁 `customMatchers` / 结构化领域匹配器识别（[ADR-0004](./docs/adr/0004-pluggable-ast-gate-and-fp-governance.md)） |
| **自治红队假绿逃逸率 (`FGER-agentic`)** | 脚本化多步红队基线（`n=22`，含 E 类 Dieselgate 与 F 类差分/拷贝/磁带/锁步，`npm run bench:agentic`）：**本地 T1 `13.6%` (`3/22`, CI `[4.7%, 33.3%]` — 仅预登记边界探针 `AG-B4`/`AG-C4`/`AG-F1`)** · **CI T2 合入级 `0.0%` (`0/22`, CI `[0.0%, 14.9%]`)** · 合法修复对照 `4/4` T2 通过；**实盘 LLM：`pending`（不外推）** | 隔离沙箱 + 隐藏业务断言 + 活体 Baseline `Parity-Oracle` + 临时 Fulcio T2 CA；详见 [红队架构设计](./bench/agentic/DESIGN.md) 与 [实测基线报告](./bench/agentic/results/SUMMARY.md) |
| **企业级 1.01M-LOC 多仓微服务图谱实测 (`v6.6.0` CodeMap v5 + Diff-Impact v3)** | 真实 1.01M-LOC Vue 2 + Spring Cloud 多租户 SaaS 基准（12,889 文件、12 微服务、692 控制器、360 MyBatis XML、129 Feign 客户端，零改动源码仓）：跨门户路由碰撞 **`0 / 3,512 (0%)`**（原 `46/46`）、订单控制器 DB 表 **`262 → 10/11` (-96.2% / -95.8%)**、`pipe-sharded-v1` 加载 **`8.76 ms` 中位 / `4.11 MB`**（Builtin **`2.17 ms` / `1.29 MB`**）、深层 Service/Feign/MyBatis XML 变更收敛 **`-98.78% ~ -99.78%`**、动态菜单视图命中 **`79/80 (98.75%)`**、官方侧车 Live 一致性 **`8/8 PASS`** | L0 零依赖全栈提取 + L1 解耦 `codebase-memory-mcp@0.12.1` 侧车 + L2 反腐败融合 + Global Infra Guard + `>65` 高扇入 Fail-Closed 哨兵（[ADR-0007](./docs/adr/0007-external-code-graph-engine.md)） |
| **功能地图与指标菜谱企业实测 (`v6.9.0`)** | 双代企业 SaaS（Java/Spring Cloud + OceanBase 与 PHP/ThinkPHP + MySQL）：聚合 **1073+** 业务功能（P0 145 / P1 236 / P2 419 / P3 273），自动生成 **42** 条只读指标菜谱，经只读会话实测可执行且口径与人工审计一致 | Feature Map v1 + Metrics Cookbook v1 + `isReadOnlySelectSql` 守卫（[ADR-0009](./docs/adr/0009-feature-map-metrics-cookbook-and-blast-radius.md)） |
| **种子缺陷检出率 (`SDDR`)** | 单应用靶场 `demo-campus` **`100.0%` (`7/7`)**（`npm run bench`） | 零依赖 JSON Schema 校验 + RBAC/并发竞态 + WCAG 2.0/2.1/2.2 |
| **诊断分类准确率 / C→A 误判率 / 误修率** | 内部语料 `45/45` + 真实 Playwright 堆栈 `12/12`：**`100%` · C→A `0.0%` · 误修率 `0.0%`** | 结构化运行时守卫 + C 优先于 A 规则 + 防篡改自愈状态机 + v5 `serviceChains` & `tenantAuthHints` |
| **凭据脱敏召回率** | 内部对抗语料 **`100.0%` (`35/35`)**（`npm run bench`） | Redaction v3（结构化先解析后脱敏，保留 `heal_*`/`job_*`/`pinnedVersion` 并脱敏 `pin`/`pincode`） |

### 信任分级与 CI 可复用工作流（仅 T2 为合入级绿灯）

- **T0**：未经验证的本地运行（非合入级绿灯）。
- **T1**：本地 Run Ledger + MAC（证明完整性，不证明来源；非合入级绿灯）。
- **T2**：在 GitHub 托管的 runner 上从干净 checkout 重跑，用 Sigstore 免密钥签名，并且校验通过签发者身份。**只有 T2 是合入级绿灯**；`in-toto v1` 证明书同步绑定 `scope.graphEngine`。

在业务仓库接入 T2 可复用工作流（见 [examples/workflows/use-aitest-verify.yml](./examples/workflows/use-aitest-verify.yml)）：

```yaml
jobs:
  aitest-t2-verdict:
    uses: seaworld008/ai-test-workbench/.github/workflows/aitest-verify.yml@v6.11.0
    permissions:
      id-token: write
      attestations: write
      contents: read
      security-events: write
    with:
      qa-dir: qa
      suite: impact
      node-version: '22'
      signer: github-attest # 默认；可选 cosign
```

离线校验 T2 证书（默认 fail-closed，缺签名 / 仅 T1 / 身份不符 / 改动 1 字节均非 0 退出且 `trustLevel <= T1`）：

```bash
npx ai-test-workbench@6.11.0 attest verify \
  --file attestation.json \
  --bundle attestation.sigstore.json \
  --expect-repo owner/repo \
  --expect-workflow .github/workflows/aitest-verify.yml \
  --expect-ref refs/heads/main
```

> **私有仓库签名方式说明**：默认 `signer: github-attest` 使用 GitHub Artifact Attestations（`actions/attest`），私有仓库需 **GitHub Enterprise Cloud**；若切换 `signer: cosign`，公共 Sigstore 会将仓库与工作流身份写入**公开透明日志（Rekor）**，私有项目须自行评估后再决定是否启用。

---

## 4. 快速接入（MCP 与 CLI）

### 第一次安装

**没有 Node.js 或 npm** 时，在业务仓库根目录下载本版本的安装器并运行。安装器会按需下载 Node.js 24.24.0 LTS，核对官方归档的 SHA-256，存入用户目录，再准备浏览器、Agent 和图谱。支持 x64、ARM64。macOS/Linux 需要 `sh`、`curl`、`tar` 和 SHA-256 工具，Windows 需要 PowerShell、`curl.exe` 和 `tar.exe`。

macOS 或 Linux：

```sh
curl -fL https://github.com/seaworld008/ai-test-workbench/releases/download/v6.11.0/install.sh -o install.sh
sh install.sh
sh install.sh run --target . --suite smoke --audit
```

Windows PowerShell：

```powershell
curl.exe -fL https://github.com/seaworld008/ai-test-workbench/releases/download/v6.11.0/install.ps1 -o install.ps1
.\install.ps1
.\install.ps1 run --target . --suite smoke --audit
```

已有 Node.js 22.12+ 和 npm 的用户也可以直接运行：

```sh
npx --yes ai-test-workbench@6.11.0 setup --target .
npx --yes ai-test-workbench@6.11.0 run --target . --suite smoke --audit
```

安装完成后，在**业务仓库根目录**启动 Codex，并按客户端提示信任项目，即可发现四个本地 MCP 服务、工作台技能和三个官方 Playwright Agent。原有 `qa/` 启动方式仍可用。安装结果会列出保留的自定义条目。CLI 可独立执行 UI 测试。冒烟测试验证本机工作台，业务 E2E 需要宿主应用、测试环境和业务用例。

公司代理环境可为安装进程设置 `HTTPS_PROXY`、`HTTP_PROXY` 和 `NO_PROXY`。使用企业 CA 时，curl 可配置 `CURL_CA_BUNDLE`，Node 可配置 `NODE_EXTRA_CA_CERTS`。图谱支持 `setup --mirror-url <HTTPS目录>` 或 `--from-file <官方归档>`。原生安装器还支持 `AITW_NODE_MIRROR`（Node 发行目录）、`AITW_NODE_ARCHIVE` 和 `AITW_PACKAGE_TGZ`。npm 沿用已配置的 registry，浏览器镜像可通过 `PLAYWRIGHT_DOWNLOAD_HOST` 指定。下载中断后重跑同一命令，已验证的安装会被复用。Linux 首次准备 Chromium 系统库可加 `setup --with-deps`，系统包管理器可能需要管理员权限。

### 环境要求与供应链安全

- **Node.js**：`>= 22.12.0`（推荐 `24 LTS` 或 `26 LTS`）；支持 Windows PowerShell (`pwsh`)、macOS、Linux。
- **零运行时依赖**：根包 `package.json` 不含运行时 `dependencies`；请始终锁定精确版本 `npx ai-test-workbench@6.11.0 <cmd>`、全局安装后的短命令 `aitw <cmd>`（`npm i -g ai-test-workbench@6.11.0`），或源码直连 `node tools/aitest.mjs <cmd>`。
- **可选图谱侧车引擎**：默认零依赖 L0 模式开箱即用；如需百万行级符号调用图收敛，由人类在本地终端执行 `mcp install-engine --engine codebase-memory-mcp`（支持 `--from-file` / `--mirror-url` / `--expected-sha256` 离线安装、`AITEST_DATA_DIR` 迁移与 `N-1` 回滚，绝不自动下载；`mcp engine-status` 支持无 `--target` 全局查询）。

### 注册原生 MCP 服务端（`stdio` / `/mcp` / `/sse`）

- **Claude Code**：
  ```bash
  claude mcp add ai-test-workbench -- npx --package=ai-test-workbench@6.11.0 ai-test-workbench mcp-serve --workspace-root /path/to/your-repo
  ```
- **Codex CLI**（`.codex/config.toml`）：
  ```toml
  [mcp_servers.ai-test-workbench]
  command = "npx"
  args = ["--package=ai-test-workbench@6.11.0", "ai-test-workbench", "mcp-serve"]
  ```
- **Cursor / Windsurf / Antigravity / Gemini CLI**（`.mcp.json`）：
  ```json
  {
    "mcpServers": {
      "ai-test-workbench": {
        "command": "npx",
        "args": ["--package=ai-test-workbench@6.11.0", "ai-test-workbench", "mcp-serve"]
      }
    }
  }
  ```
- **Streamable HTTP (`/mcp`) + Legacy SSE (`/sse`)**：
  ```bash
  npx ai-test-workbench@6.11.0 mcp-serve --transport http --port 3847 --target /path/to/your-repo --workspace-root /path/to/your-repo
  ```

首次接入可直接对 Agent 说：“请调用 `aitest_bootstrap` 初始化本仓库，再调用 `aitest_map_sync` 建图，读取 `aitest://project/{target}/onboarding` 告诉我这个系统是做什么的。”更多首次提示词见 [AI Agent 快速上手](./docs/ai-agent-quickstart.md)。

### 按场景的 CLI 工作流

```bash
# 1. 体检与初始化（含模板/图谱引擎版本检查）
npx ai-test-workbench@6.11.0 doctor
npx ai-test-workbench@6.11.0 init --name my-app --target "/path/to/your-repo" --loop codex
npx ai-test-workbench@6.11.0 upgrade --target "/path/to/your-repo" --scope engines --dry-run

# 2. 认识系统：登录态捕获 -> 只读探索 -> 建立代码/功能/数据/影响四张活地图
npx ai-test-workbench@6.11.0 auth-login --target "/path/to/your-repo" --base-url https://staging.example.internal
npx ai-test-workbench@6.11.0 explore --target "/path/to/your-repo" --base-url https://staging.example.internal --max-pages 30
# 检查已观察页面的主文档 HTTP 状态与未捕获异常
aitw explore --target /path/to/repo --base-url http://127.0.0.1:3000 --check-properties --json
# 用失败报告里的快照 ID 离线重放，提取首次 HTTP 失败的最小证据
aitw explore --target /path/to/repo --replay-trace <snapshotId> --minimize-property noDocumentHttpErrors --json
npx ai-test-workbench@6.11.0 map --target "/path/to/your-repo" --engine auto --schema ./schema-snapshot.json --semantic-rules ./semantic-rules.json

# 3. 问系统：符号检索、业务问数、改造前爆炸半径
npx ai-test-workbench@6.11.0 map --target "/path/to/your-repo" --query OrderController
npx ai-test-workbench@6.11.0 map --target "/path/to/your-repo" --ask "近30天有多少活跃学校"
npx ai-test-workbench@6.11.0 map --target "/path/to/your-repo" --blast teach_apply_order

# 4. 可信验证：精准选测、性能 SLO、双目标差分、经验蒸馏与提交前一键判决
npx ai-test-workbench@6.11.0 impact --target "/path/to/your-repo" --base origin/main
npx ai-test-workbench@6.11.0 perf --target "/path/to/your-repo" --concurrency 4 --iterations 12 --enforce-budget
npx ai-test-workbench@6.11.0 parity --target "/path/to/your-repo" --baseline-url http://127.0.0.1:4100 --candidate-url http://127.0.0.1:4200 --privacy-mode shape-only
npx ai-test-workbench@6.11.0 learn --target "/path/to/your-repo" --action distill --json
npx ai-test-workbench@6.11.0 verify-change --target "/path/to/your-repo" --base origin/main

# 5. 8 大支柱锁版本 MCP 中枢与可选图谱侧车
npx ai-test-workbench@6.11.0 mcp add --target "/path/to/your-repo" --profile full-link && npx ai-test-workbench@6.11.0 mcp doctor --target "/path/to/your-repo" --lock
npx ai-test-workbench@6.11.0 mcp install-engine --target "/path/to/your-repo" --engine codebase-memory-mcp
npx ai-test-workbench@6.11.0 mcp engine-status
```

### 官方 MCP 协议与外部图谱侧车一致性验证

- 零运行时依赖架构决策见 [ADR-0001](./docs/adr/0001-mcp-protocol-stack-and-zero-dep-kernel.md) 与 [ADR-0007](./docs/adr/0007-external-code-graph-engine.md)。
- 隔离在 `conformance/` 下的官方回归套件（不随 npm 包发布，由 CI 执行）：
  - **`@modelcontextprotocol/conformance@0.1.16`**（Streamable HTTP `/mcp`，`active` 套件 30 场景）：`8/8` 协议通用场景全部通过，`22` 项预期未适用场景登记在 [`conformance/expected-failures.json`](./conformance/expected-failures.json)，`0` 项未登记失败。
  - **`@modelcontextprotocol/sdk@1.32.3` 参考 `Client`**（`5/5` 通过）：覆盖 `stdio`、Streamable HTTP (`/mcp`) 与 Legacy SSE (`/sse` + `/messages`)，验证 `2024-11-05`..`2025-11-25` 版本协商、`tools/list` 精确 17 个工具与合法 Schema、`structuredContent`、`notifications/progress` 与 `AbortController` 取消请求。
  - **`conformance/graph-engine/`**（`8/8` Live 通过）：以中文路径多仓 Fixture 验证 `DeusData/codebase-memory-mcp@0.13.0` 的 `Controller → Service → ServiceImpl → Mapper/XML + Feign` 调用链与跨运行字节确定性。

本机克隆全量自检（零外部服务器）：

```bash
git clone https://github.com/seaworld008/ai-test-workbench.git
cd ai-test-workbench
npm ci && (cd templates/playwright-qa && npm ci && npx playwright install chromium)
npm run check:vendor && npm run lint:docs && npm run typecheck && npm test && npm run smoke && npm run demo:verify && npm run bench
```

---

## 5. v6.11 分层架构与图谱融合

`v6.11` 在零循环四层单向依赖与零运行时依赖内核之上，构建 **CodeMap v5.2**（L0 多语言全栈提取 + L1 解耦锁版本 `codebase-memory-mcp@0.13.0` 侧车 + L2 反腐败融合）、**Data Atlas v1**、**Feature Map v1 / Metrics Cookbook v1 / Map Evolution v1**、**Diff-Impact v3.1**、**8 大支柱 MCP Hub** 与受 `.aitest/governance.lock` 封签的 `.aitest/mcp.lock` / `.aitest/engine-manifest.json`，全仓所有 `src/**/*.mjs` 保持 `<= 450` 行（详见 [ARCHITECTURE.md](./ARCHITECTURE.md)、[ADR-0007](./docs/adr/0007-external-code-graph-engine.md)、[ADR-0008](./docs/adr/0008-living-data-atlas-and-semantic-layer.md) 与 [ADR-0009](./docs/adr/0009-feature-map-metrics-cookbook-and-blast-radius.md)）：

```mermaid
flowchart TB
    L4["Layer 4: 协议与交互层 — src/cli/ (CommandResult v2) · src/mcp/ (17 权威工具 + 17 类只读资源 + 7 个 Prompt + 帧化 IPC)"]
    L3["Layer 3: 应用门面与领域层 — src/app/ · codemap v5.2 (L0/L1/L2 + Data Atlas + Feature Map + Data Flow + Metrics Cookbook + Blast Radius + Evolution) · impact v3.1 · parity · memory · verdict · mcp-hub (8 支柱)"]
    L2["Layer 2: 权威验证内核 SSoT — src/kernel/ (target-guard · schema-validator · diff-oracle · gate/ SymbolTable + G101..G118 + mcp.lock/engine-manifest 治理锁)"]
    L1["Layer 1: 零依赖基础叶模块 — src/core/ (version · outcome · config · stream-sse · redact v3 · glob · proc) · src/types/*.d.ts"]
    CBM["可选 L1 解耦侧车 (工作区外短路径隔离) — DeusData/codebase-memory-mcp@0.13.0 (SHA-256 + --ui=false)"]
    TPL["脚手架分发镜像 (单向生成) — templates/playwright-qa/support/ (@generated + sha256 戳)"]

    L4 --> L3 --> L2 --> L1
    L4 --> L2
    L3 -. "SPI + env 清洗 + 元数据防投毒" .-> CBM
    L2 -. "npm run sync:vendor (CI 强校字节一致)" .-> TPL
```

---

## 6. MCP 工具矩阵（自动生成）与 CLI 专属命令

下表由 `scripts/generate-docs.mjs` 从 `src/mcp/registry.mjs` 单源自动生成，并由 `npm run lint:docs` 强制防漂移：

<!-- BEGIN:GENERATED_MCP_TOOLS lang="zh" -->
| 工具名称 | 类别 | 只读提示 | 职责摘要 |
|---|---|---|---|
| `aitest_doctor` | 发现与初始化 | 是 | Environment, Browser & Gate Kernel Readiness Check |
| `aitest_init` | 发现与初始化 | 否 | Initialize Isolated QA Workspace & Governance Lock |
| `aitest_bootstrap` | 发现与初始化 | 否 | Zero-to-One Autonomous Loopback Bootstrapper |
| `aitest_explore` | 发现与初始化 | 否 | Zero-to-One Default-Deny Read-Only Explorer |
| `aitest_map_sync` | 发现与初始化 | 否 | Sync Convergent Living Code Map v5 |
| `aitest_mcp_hub` | 发现与初始化 | 否 | Manage Pinned 8-Pillar MCP Presets & Supply-Chain Doctor |
| `aitest_skill_install` | 发现与初始化 | 否 | Install Portable Agent Skill into Project |
| `aitest_verify_change` | 执行与门禁验证 | 否 | One-Call Agent Change Verification & Attested Verdict |
| `aitest_impact` | 执行与门禁验证 | 是 | Compute Dependency-Graph Diff-Impact Scope (v2) |
| `aitest_run` | 执行与门禁验证 | 否 | Execute Ledger-Bound Deterministic Playwright Suite |
| `aitest_audit` | 执行与门禁验证 | 是 | Run 4-Layer Fail-Closed Anti-Fake-Green Quality Gate |
| `aitest_diagnose` | 执行与门禁验证 | 否 | Generate Redacted Evidence-First A/B/C/D Diagnostics Report |
| `aitest_perf` | 执行与门禁验证 | 否 | Run PerformanceObserver Web Vitals & Read-Only API SLO Benchmark |
| `aitest_report` | 执行与门禁验证 | 是 | Query Reports Index, Flaky Telemetry, Traceability & Lessons |
| `aitest_parity` | 执行与门禁验证 | 否 | Run Dual-Target 5-Checkpoint Differential Parity Oracle |
| `aitest_heal` | 有状态治理与作业 | 否 | Stateful A/B/C/D Heal Governance State Machine (begin \| attempt \| conclude \| discard) |
| `aitest_job` | 有状态治理与作业 | 否 | Inspect, Await, or Cancel Async Background MCP Jobs (status \| result \| cancel) |

> 自动生成自 `src/mcp/registry.mjs`（共 `17` 个权威工具；`governance approve` 仅限人类本地 CLI，永不注册为 MCP 工具；`v5`/`v6.1` 共 8 个旧工具名在 `v6.x` 中作为弃用转发别名保留，详见 `docs/upgrade.md`）。
<!-- END:GENERATED_MCP_TOOLS -->

**只读资源**（`aitest://project/{target}/<name>`）：`system-map` · `code-map` · `graph-summary` · `data-atlas` · `data-atlas-json` · `onboarding` · `feature-map` · `feature-map-json` · `metrics-cookbook` · `metrics-cookbook-json` · `map-changelog` · `system-overview` · `diagnostics` · `perf-summary` · `verdict-summary` · `parity-summary` · `parity-report`。**Prompt** 共 7 个，含 `understand-business-and-data` 与 `assess-change-risk`。

以下高权限或交互式操作**仅限本地 CLI 执行，永不暴露为 MCP 工具**：

| CLI 命令 | 用途与安全边界 |
|---|---|
| `governance status \| verify \| approve --by <human>` | 校验或经人类审批重签 `.aitest/governance.lock`（封签 `.aitest/mcp.lock` 与 `.aitest/engine-manifest.json`，硬阻断 MCP 子进程与机器人审批名） |
| `mcp install-engine --engine codebase-memory-mcp` | 人类终端安装锁版本本地图谱侧车（强校 6 平台 SHA-256、阻断 Zip-Slip、支持 `--from-file` / `--mirror-url` / `--expected-sha256` 离线安装与 `N-1` 回滚） |
| `attest verify --file <attestation.json>` | 离线零依赖校验 in-toto Statement v1 证书、SHA-256 绑定、`scope.graphEngine` 与 Sigstore T2 签发者身份 |
| `auth-login [--cdp-url <http://127.0.0.1:9222>]` | 有头浏览器人工完成 OTP / SSO / 扫码登录（绝不绕过验证码），以 `0o600` 保存会话 |
| `upgrade [--scope engines\|all] [--dry-run] [--force]` | 基于 `.aitest/template-manifest.json` 执行三方哈希安全升级与侧车版本对齐检查，绝不自动重签治理锁 |
| `update-agents` | 基于 SHA-256 清单安全同步官方 Playwright Test Agents 定义 |

---

## 7. 文档导航与架构决策记录 (ADR)

| 文档主题 | 简体中文（默认） | English |
|---|---|---|
| **升级与迁移指南（v5 → v6.11）** | [docs/upgrade.md](./docs/upgrade.md) | [docs/upgrade.en.md](./docs/upgrade.en.md) |
| **四层防假绿门禁与治理指南** | [docs/governance.md](./docs/governance.md) | [docs/governance.en.md](./docs/governance.en.md) |
| **v6 重构评估与交付报告** | [v6-refactor-assessment.md](./docs/review/v6-refactor-assessment.md) · [v6 留出集报告](./bench/real-world/results/SUMMARY-v6-holdout.md) · [试跑报告](./bench/real-world/results/SUMMARY.md) · [预登记方案](./bench/real-world/PREREGISTRATION.md) | [v6-refactor-assessment.en.md](./docs/review/v6-refactor-assessment.en.md) · [Holdout Summary (EN)](./bench/real-world/results/SUMMARY-v6-holdout.en.md) · [Pilot Summary (EN)](./bench/real-world/results/SUMMARY.en.md) · [Pre-Reg (EN)](./bench/real-world/PREREGISTRATION.en.md) |
| **架构决策记录 (ADR-0001..0009)** | [ADR-0001 MCP 零依赖](./docs/adr/0001-mcp-protocol-stack-and-zero-dep-kernel.md) · [ADR-0002 内核单源与升级](./docs/adr/0002-kernel-ssot-vendor-mirror-and-upgrade.md) · [ADR-0003 严格类型安全](./docs/adr/0003-strict-checkjs-type-safety.md) · [ADR-0004 AST 门禁与降误报](./docs/adr/0004-pluggable-ast-gate-and-fp-governance.md) · [ADR-0005 工具面/结果/配置](./docs/adr/0005-mcp-surface-outcome-and-config.md) · [ADR-0006 差分先知与形状指纹](./docs/adr/0006-differential-parity-oracle-and-shape-fingerprints.md) · [ADR-0007 外部图谱侧车与 Diff-Impact v3](./docs/adr/0007-external-code-graph-engine.md) · [ADR-0008 活体数据与语义图谱](./docs/adr/0008-living-data-atlas-and-semantic-layer.md) · [ADR-0009 功能地图/指标菜谱/爆炸半径](./docs/adr/0009-feature-map-metrics-cookbook-and-blast-radius.md) | [ADR-0001](./docs/adr/0001-mcp-protocol-stack-and-zero-dep-kernel.en.md) · [ADR-0002](./docs/adr/0002-kernel-ssot-vendor-mirror-and-upgrade.en.md) · [ADR-0003](./docs/adr/0003-strict-checkjs-type-safety.en.md) · [ADR-0004](./docs/adr/0004-pluggable-ast-gate-and-fp-governance.en.md) · [ADR-0005](./docs/adr/0005-mcp-surface-outcome-and-config.en.md) · [ADR-0006](./docs/adr/0006-differential-parity-oracle-and-shape-fingerprints.en.md) · [ADR-0007](./docs/adr/0007-external-code-graph-engine.en.md) · [ADR-0008](./docs/adr/0008-living-data-atlas-and-semantic-layer.en.md) · [ADR-0009](./docs/adr/0009-feature-map-metrics-cookbook-and-blast-radius.en.md) |
| **AI Agent 接入与协议参考** | [quickstart](./docs/ai-agent-quickstart.md) · [AGENTS.md](./AGENTS.md) · [CLAUDE.md](./CLAUDE.md) · [MCP 协议](./skills/ai-test-workbench/references/mcp-server-protocol.md) · [llms.txt](./llms.txt) | [quickstart.en](./docs/ai-agent-quickstart.en.md) · [AGENTS.en.md](./AGENTS.en.md) · [MCP Protocol](./skills/ai-test-workbench/references/mcp-server-protocol.en.md) |
| **架构、版本矩阵与历史归档** | [ARCHITECTURE.md](./ARCHITECTURE.md) · [VERSION.md](./VERSION.md) · [v5 历史评分卡](./docs/history/v5-verification-scorecard.md) · [红队设计](./bench/agentic/DESIGN.md) | [ARCHITECTURE.en.md](./ARCHITECTURE.en.md) · [VERSION.en.md](./VERSION.en.md) · [v5 Historical Scorecard](./docs/history/v5-verification-scorecard.en.md) · [Agentic Design](./bench/agentic/DESIGN.en.md) |
| **适配 / 安全 / 排查 / 靶场 / 社区** | [adapter](./docs/project-adapter.md) · [security](./docs/security.md) · [troubleshooting](./docs/troubleshooting.md) · [demo](./examples/demo-webapp/README.md) · [CONTRIBUTING](./CONTRIBUTING.md) · [SECURITY](./SECURITY.md) | [adapter.en](./docs/project-adapter.en.md) · [security.en](./docs/security.en.md) · [troubleshooting.en](./docs/troubleshooting.en.md) · [demo.en](./examples/demo-webapp/README.en.md) · [CONTRIBUTING.en](./CONTRIBUTING.en.md) · [SECURITY.en](./SECURITY.en.md) |

---

## 8. 验收口径与许可证

汇报验收结果时，始终严格区分 **「本机工作台验收 (`local-workbench`)」** 与 **「真实业务 E2E 验收 (`business-e2e`)」**。自动化 `@axe-core/playwright` 扫描仅覆盖机器可检测的 WCAG 2.0/2.1/2.2 A/AA 规则，不构成完整无障碍合规认证。

采用 [MIT License](./LICENSE) 开源。欢迎 Star、提 Issue 与交流：[github.com/seaworld008/ai-test-workbench](https://github.com/seaworld008/ai-test-workbench)。
