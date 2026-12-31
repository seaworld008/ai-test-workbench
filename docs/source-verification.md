# 业务数据流与真实源码验收

[English](./source-verification.en.md) · [首页](../README.md)

## 1. 用法

在受信任的业务工作区初始化一次。下面的示例适用于同级前后端仓库，命令只分析本地源码。内置引擎独立可用。

```sh
aitw init --target . --name example --skip-install --skip-browser --json
aitw map --target . --repo ./web --repo ./server --engine builtin --lang zh --json
aitw map --target . --flow "OrderServiceImpl#submit" --engine builtin --json
aitw map --target . --blast "OrderServiceImpl.java#submit" --engine builtin --json
```

MCP 使用 `aitest_map_sync` 的 `flow`、`blast` 和 `repos` 参数。读取 structuredContent.data，先看 freshness、truncated 和 flowSummary，再查看 flowQuery 的 methods、edges、endpoints、components、statements、routes、partialFiles 及 displayTruncated。未解析的分支需要回到源码核查。大结果按更精确的方法或表名查询。

可以按 `OrderServiceImpl#submit`、`OrderServiceImpl.java#submit` 或 `OrderServiceImpl.submit()` 查询。输入 `SSE`、`MQTT` 或 `ROCKETMQ` 时按信号类别精确筛选。一个方法可能包含多处信号，`signalCount` 是信号数，`seedCount` 是直接命中方法数，`methods` 还包含上下游。离线页面可在查看被调用方法后点击“返回上一步”恢复筛选和展开状态。

### 一次建图，按问题展开

下面用虚构的订单系统演示。工作台开发仓库可把 `aitw` 换成 `node tools/aitest.mjs`。给每个分支或工作树单独的 QA 目录，保留原 Git 仓库不动。已有工作区可跳过初始化。选择 `builtin` 只读取本地源码。

```sh
aitw init --target ./check --name example --skip-install --skip-browser --json
aitw map --target ./check --repo ./server --engine builtin --no-html --json
aitw map --target ./check --read-only --brief --flow "OrderStore#save" --blast "OrderStore#save" --json
aitw map --target ./check --read-only --flow "OrderStore#save" --flow "orders" --limit 5 --offset 0 --json
aitw map --target ./check --read-only --flow "OrderStore#save" --compare ./old/qa/knowledge/map-snapshot.json --json
aitw impact --target ./check --repo ./server --files application/common/library/OrderStore.php --json
```

对同一个问题，调用 `aitest_map_sync` 并读取 `structuredContent.data`。把 QA、源码和旧快照所在目录都纳入 MCP 工作区根。批量用 `flows` 数组。长任务可设 `async`，用 `aitest_job` 取回结果。

```json
{"target":"./check","readOnly":true,"brief":true,"flow":"OrderStore#save","blast":"OrderStore#save"}
```

1. 看 `repos` 的 repo、commit、branch、dirtyFiles 和 `revision`。同一修订号在两个工作区不代表同一份索引。只读查询校验 Git、配置、规格和已发布文件，不调用增强引擎，不写索引。遇到 `STALE_INDEX`、`INDEX_ROOT_MISMATCH` 或 `INDEX_UNAVAILABLE`，核实仓库后去掉只读参数重建。无可验证 Git 提交的目录可用普通 `map`。旧索引首次使用需要重建。
2. `freshness.status` 仅表示输入版本。查 `scanCoverage.complete`、`repos[].languages`、`issues` 确定扫描范围。发现数只统计扫描器已枚举的受支持文件，目录被忽略或提前停止时不能推断全仓总数。`partial` 统计解析器识别出的语法缺口，调用不确定性另查 `flowSummary.partialFiles`、`methods[].unresolved`。未命中不能证明没有依赖。
3. `--brief` 输出 `answers`、`assessment` 和 `references`，省略旧版顶层重复字段。查看 `entries`、`shortest`、`write`、`reasons`。单问题优先用摘要，批量输出随问题数增长。按方法 ID 去重，最多 32 个问题。每个问题独立分页，普通模式默认 80 个种子，摘要默认 3 个，`--limit` 取 1 到 80。将 `page.nextOffset` 传给 `--offset`。上下游还有遍历和显示上限，分页结束仍可能有 `displayTruncated`，可改用完整的相对文件路径加 `#方法名` 或读取原始图。
4. 去掉 `--brief` 看 `flowQuery`，批量看 `flowQueries`。`paths` 给出入口到最近命中的一条最短静态路径，`writePaths` 给出从种子到数据库写入的路径。边的行号位于调用方。`condition` 与 `earlyExits` 只描述局部条件和提前退出，不能推导某次请求一定经过该分支。表的 `methodSites` 区分读、写和引用。旧 `serviceChains` 中的 `tableScope=file-candidate` 仅作导航，方法用表看 `methodTables` 与 `signals`。
5. PHP 支持 `Class#method`、`Class::method`、相对文件加方法、全局函数、表名和操作标题。命名空间、别名、局部对象、继承、trait 和同站 HTTP 都可能留下断点。同名目标先看 `AMBIGUOUS_SYMBOL`。独立客户端未识别时显示 `CLIENT_NOT_OBSERVED`，可补充其他 `--repo`。静态表单字段以 `through=data-source` 记录页面行号。中文标题拆分命中和 `relatedActions` 共享表候选为 D 级，不能用来证明调用或缩小选测。
6. `feature-map.json` 保留控制器视图，`actions` 按入口单列页面、条件、局部操作顺序、依赖和静态规格。角色缺失时用 UNKNOWN。事务、缓存和外部请求是独立信号。异常补偿与正常提交可以出现在同一段源码中，源码行序不代表跨服务时序或原子性。
7. `impact` 的 `weakMatches` 列出脚手架或词根候选。`regressionPlan.scenarios` 按优先级给出建议，`uncoveredBranches` 是缺口。仅弱关联或扫描不完整时保持 `full`。本次选测的 `businessExecuted` 为 0，建图若引用既有账本需核对 runId 和 scope。

### 大仓库增量分析

首次和后续建图均可传 `--incremental` 或 MCP `incremental: true`。例如在两个仓库上执行下列命令。

```sh
aitw map --target ./check --repo ./server --repo ./web --incremental --engine builtin --no-html --json
aitw map --target ./check --read-only --brief --flow "OrderStore#save" --flow "orders" --json
```

每次增量建图仍按预算读取文件，逐个校验内容。候选路径和内容、仓库顺序、工作台版本、PHP 表前缀及前端导入目标列表参与缓存判断。文件的修改时间相同也会校验。PHP、Java 及前端适配器可复用单文件结果，跨文件调用、数据依赖及选测关联始终重新计算。删除或改名后，原文件不会进入新一轮关联。第三方适配器和不支持的文件类型走普通扫描。

查看 `data.incremental`。parsed 表示重新计算的可缓存文件，reused 表示命中，bypassed 表示按普通方式分析。stored、bytes 和 reason 描述本地缓存状态。缓存仅在显式启用时使用，位置为 `AITEST_DATA_DIR/map-cache` 或 `~/.aitw/map-cache`，单工作区上限 96 MiB，单项 2 MiB。里面包含项目符号和路径等私有元数据，应使用受信任的本机目录。删除缓存不会删除已发布的地图。强制重建用 `--force`。只读查询不使用解析缓存，仍校验 8 份地图产物，按需解析问题所需的文件。

PHP 继承或 trait 派发记为 C 级，查看 `flowSummary.endpointsInherited`，显式绑定另计入 `endpointsResolved`。字面量可以唯一确定工厂分支时，调用边保留 factoryId 与 caseLine。动态参数保留候选及 `FACTORY_BRANCH`，不能由候选推断实际运行的分支。

### 定向补扫和跨版本比较

对 `FILE_TOO_LARGE`，从 `scanCoverage.issues[].file` 原样复制相对路径。多仓时包含仓库标签。例子如下。

```sh
aitw map --target ./check --engine builtin --no-html --rescan application/admin/controller/Orders.php --json
aitw map --target ./check --engine builtin --no-html --rescan-profile extended --rescan public/assets/editor.js --json
```

标准补扫预算见下文。显式 `--rescan-profile extended` 或 MCP `rescanProfile: "extended"` 允许最多 32 个精确路径，每个 4 MiB，合计 16 MiB。其他文件的默认阈值不变。未指定新列表的同源查询沿用上次档位及路径。更换路径时默认回到标准档位。

单文件默认 256 KiB。重复 `--rescan` 或传 MCP `rescan` 数组，最多 16 个路径，每个 2 MiB，超出默认阈值的文件合计 8 MiB。只补已发现的文件，路径不接受通配符和父目录。选择变化会重建，后续同源查询沿用上次列表，显式列表会替换它。超预算、读取失败和缺失路径均保留原因。查看 `assessment.selection` 区分主动内置、增强和回退。遇到版本不匹配可先运行 `aitw mcp engine-status --json`，不自动安装或更改锁。

指定 `--compare` 或 MCP `comparePath` 读取另一份不超过 64 MiB 的快照。用相同仓库标签和扫描预算对比，单仓使用相对路径，多仓使用带标签的路径。按调用方、被调方、边类型去重，行号移动或重复调用不算关系变化。可用 `--flow` 筛选任一端的符号，`comparison.added/removed` 分别分页。旧快照无边时返回 `NO_CALL_BASELINE`。路径改名可能显示为删除和新增。漏扫或方法解析缺口可能造成表观差异，须回到两个提交核对。

## 2. 地图和证据

打开 qa/knowledge/project-viewer.html。按模块筛选、展开控制器、跳转调用方和被调用方，按表查看 SQL 字段线索。可以导出筛选结果，或选择另一份 map-snapshot.json 对比两个分支。使用 `--no-html` 可跳过 HTML 生成。原始产物为 data-flow.json 和 DATA_FLOW.md。既有 atlas-viewer.html 保留。

- A 表示有运行观测证据，B 表示直接源码关系，C 表示跨文件推导，D 表示启发式候选，UNKNOWN 表示证据不足。离线建图不会生成 A 级业务执行证明。
- 组件可独立于路由存在。Java 控制器、定时任务、消息消费者也可独立于页面存在。一个 Controller 通常对应一个功能条目。
- MyBatis 字段提示按语句提取，不把每个字段归到每张关联表。静态配置仅保留经筛选的本地路由提示。反射、动态 SQL、外部服务和实际租户权限均可能缺失。
- STALE_PAGE 检查请求页码固定、循环内推进局部变量且满页继续的模式。replay 最多模拟三次查询，包含页大小前后边界。必须核对查询是否推进游标、修改请求或改变集合。其他检查包括循环查库、串行等待、未见退出的循环、发布异常仅记日志、异步写入、租户上下文、无界读取和失败批次策略。所有发现均为 review，不计作真实产品缺陷。
- `blastResult.risk.level` 支持 UNKNOWN。检查 matchStatus、analysisIncomplete 和 analysisReasons。displayTruncated 只说明展示截断。direct 优先于 declared 和 inferred。缺少依赖证据时使用全量验证，不能凭未命中来缩小选测。
- 旧覆盖字段反映静态关联。只有运行账本、工作区和结果匹配时才记录当前执行。分开读取 scope、businessExecuted、businessPassed、scaffoldExecuted 和 runId。T1 仅代表本地证据。真实业务合入仍需 CI 的 T2 签发。

## 3. 源码回归

工作台开发仓库可用下列命令评分。标签和私有输出保留在仓库外。先独立核对正确调用和应排除的反例，冻结提交及题库，再测试不同项目。不要从被测输出反推预期。

```sh
node scripts/bench-source-map.mjs <qa-directory> <labels.json>
```

```json
{
  "commits": ["<web commit>", "<server commit>"],
  "labels": [
    ["web/src/views/Orders.vue", "submit", "POST /orders", true],
    ["web/src/views/Orders.vue", "remove", "DELETE /orders", false]
  ],
  "minimum": {"apis": 1, "features": 1},
  "blast": {"MissingService": {"unknown": true}},
  "methodCounts": {"OrderServiceImpl.java": 4},
  "findings": [["STALE_PAGE", "SyncJob.java#run"]]
}
```

commits 按 map-snapshot.json 内的仓库顺序指定完整提交。labels 使用规范化的控制器端点，只统计 B 级调用。至少包含一个正例和一个反例，拒绝重复标签。阈值为精确率 95%、召回率 90%。小样本指标只反映标注集合。即使标签全部命中，只要仍有跳过文件、解析失败、部分扫描或旧版完整度未知，完整扫描检查就不会通过。调用图比较、基准评测和业务 E2E 需分别报告。

## 4. Agent 工作方式

先检查目标仓库、版本、工作区状态和引擎。需要自动测试时只使用隔离的非生产目标，运行 `aitw auto run --target . --json`，检查 data.ai.mode、coverageGaps、counts、acceptanceScope、verdict 和 trustTier。保留失败原件。定位器问题按自愈治理处理，业务缺陷和环境问题分别记录。不得通过改弱断言、更改治理锁或删除反例来得到绿灯。
