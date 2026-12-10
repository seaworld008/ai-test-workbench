# 从 0 到 1 系统探索协议 (`zero-to-one-exploration.md`)

> [English Version](./zero-to-one-exploration.en.md) · [SKILL.md](../SKILL.md)

接入复杂或多租户 Web / SaaS 应用时，按以下 4 阶段标准闭环推进：

## 第一阶段：安全建态 (`auth-login` 或密码环境变量)
- **绝不绕过验证码或短信门禁**；交互式系统运行 `npx ai-test-workbench@6.9.10 auth-login --target <repo> --base-url <url>` 持久化 `user.json` + `session.json`。

## 第二阶段：严格只读 0→1 全站巡检 (`npx ai-test-workbench@6.9.10 explore` / `aitest_explore`)

现场探索会在 CLI、MCP 和 `reports/system-topology.json` 中写入 `browserProperties`。缺陷报告列出每项属性的违反次数、首次反例的事件序号、限长路径及适用的 HTTP 状态。HTTP 检查只统计主框架文档响应，JavaScript 检查覆盖观测期间的未捕获页面异常。默认模式记录发现并正常结束。若需根据属性决定结果，可启用 `--check-properties`（MCP 参数 `checkProperties: true`）。观测样本满足属性时返回 0，发现违反返回 1，现场证据不足返回 2。导入快照、空样本和导航失败均无法得到通过结论。检查沿用现有只读交互，属性设计参考 [Bombadil](https://github.com/antithesishq/bombadil/blob/447f5c0cd0edaa4ec8a05aaee0fb8206a203c6b9/lib/bombadil/src/specification/browser/defaults/properties.ts)。

- 阻断所有 `DELETE`/`PUT`/`PATCH` 与写操作 `POST`（`create/add/save/update/delete/import/pay/sms/approve/submit`）。
- 仅点击只读控件（`搜索`、`查询`、`重置`、`详情`、标签页切换、分页），绝不点击新增/编辑/删除/审核写入。
- **多端 / 多租户切换器检查**：主动探测导航栏、抽屉、Vuex/Redux 中的 `Tenant / Organization / Workspace` 切换器，深入日常业务子工作台而非仅停留在总览端。
- 输出 `reports/system-topology.json`、`specs/system-overview.md` 并同步 `knowledge/SYSTEM_MAP.md`。

### 离线重放与最小化失败轨迹

现场探索完成且发现属性违反时，会在 `qa/reports/explore-traces/` 保存轨迹。可从缺陷报告或 `failureTraceInfo.id` 取得快照 ID。重放会按原顺序重新计算每项属性的违反次数和首次事件，并与采集时的结果核对。轨迹仅含事件序号、本次探索的路由编号、事件类型及 HTTP 状态。原报告中的同一事件序号可用于定位路径。

```sh
aitw explore --target <repo> --replay-trace <snapshotId> --json
aitw explore --target <repo> --replay-trace <snapshotId> --minimize-property noUncaughtPageErrors --json
aitw explore --target <repo> --replay-trace <snapshotId>.noUncaughtPageErrors --json
```

MCP 工具 `aitest_explore` 对应参数是 `replayTrace` 和 `minimizeProperty`。可选择 `noDocumentHttpErrors` 或 `noUncaughtPageErrors`。这两项属性都可由一个事件判定，最小文件保留首次违反该属性的原始事件，另存于完整轨迹旁。加 `--dry-run` 可预览。退出码 0 表示离线复核一致，验证当前页面行为需重新执行带 `--check-properties` 的现场探索。轨迹缺失、损坏或不完整时返回 2。单次最多保留 512 个事件；旧版快照与导入拓扑没有采集轨迹。设计借鉴了 Bombadil 按属性选择失败、再复核缩减结果的做法。 [Bombadil shrink](https://github.com/antithesishq/bombadil/blob/14751cd21ef3a3b545bba17e5db609db05bdda2a/lib/bombadil/src/shrink/mod.rs)

## 第三阶段：全景评审 -> 深度功能计划 (`specs/*.md`)
- 重点覆盖：**空态 0-1 检索 + 重置还原**、**分页状态一致性**、**多 Tab 业务筛选**、**只读详情下钻返回**、**跨租户隔离与未登录重定向守卫**。

## 第四阶段：确定性生成、执行与四层防假绿门禁
- 在 `tests/fixtures/` 封装循环助手以满足 `no-conditional-in-test`；执行 `npx ai-test-workbench@6.9.10 run --suite all --audit` 与 `npx ai-test-workbench@6.9.10 audit --check-specs --require-e2e`。
