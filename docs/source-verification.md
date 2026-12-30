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

commits 按 map-snapshot.json 内的仓库顺序指定完整提交。labels 使用规范化的控制器端点，只统计 B 级调用。至少包含一个正例和一个反例，拒绝重复标签。阈值为精确率 95%、召回率 90%。小样本指标只反映标注集合。调用图比较、基准评测和业务 E2E 需分别报告。

## 4. Agent 工作方式

先检查目标仓库、版本、工作区状态和引擎。需要自动测试时只使用隔离的非生产目标，运行 `aitw auto run --target . --json`，检查 data.ai.mode、coverageGaps、counts、acceptanceScope、verdict 和 trustTier。保留失败原件。定位器问题按自愈治理处理，业务缺陷和环境问题分别记录。不得通过改弱断言、更改治理锁或删除反例来得到绿灯。
