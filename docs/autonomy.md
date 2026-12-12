# Agent 自主测试

[English](./autonomy.en.md) · [返回首页](../README.md)

在业务仓库根目录运行一次，或启动持续任务。已有 QA 项目保留人工维护的测试、规则与凭据。空项目会初始化独立的 `qa/`，首次安装需要 npm 和 Chromium。请只在受信任的非生产项目上运行。工作台会执行该项目的启动脚本和测试代码。

```sh
npx --yes ai-test-workbench@6.9.13 auto run --target . --base-url http://127.0.0.1:3000 --json
aitw auto start --target .
aitw auto status --target . --json
aitw auto stop --target .
aitw auto resume --target .
```

## 如何运行

- `run` 执行一轮，`--full` 要求全量。`start` 创建独立进程，合并连续编辑并在新一轮处理。`stop` 请求停止并清理。`resume` 从上次记录启动一轮，重新验证输入和现场，保留既有测试与学习记录。系统重启后使用 `resume` 或重新启动持续任务。
- MCP 调用 `aitest_verify_change(target=".", autonomous=true)`。加 `continuous=true` 可在断开对话后继续。用返回的 `jobId` 和同一 `target` 调用 `aitest_job(action="status"|"result"|"cancel")`。持续任务返回最近一轮状态，取消后可再次查询清理进度。
- 宿主 AI 可传 `plan: {"priority":[0],"strategy":"full"}`。数字对应上轮 `data.actions`，策略可选 `impact`、`full`、`explore`。模型只能调整测试优先级和扩大范围，不能执行任意命令或签发判决。
- 环境变量 `AITEST_AI_BASE_URL` 指向兼容接口的版本根路径，`AITEST_AI_MODEL` 指定模型，`AITEST_AI_API_KEY` 按需提供。支持本机回环或 HTTPS。默认使用 JSON Schema，可用 `AITEST_AI_FORMAT=text` 适配仅支持 JSON 文本的模型。只向模型发送编号、测试类型、风险和历史计数。检查 `data.ai.mode` 判断模型是否参与。模型未配置、超时或返回无效动作时保留确定性验证，记录原因。
- 仓库每天北京时间 02:00 用隔离示例复核。应用项目可使用 [工作流示例](../examples/workflows/autonomous.yml)。PR 不注入模型密钥。项目需提供可用的测试服务或可推断的回环启动命令。

## 证据和地图

`qa/knowledge/autonomy.json` 记录页面、门户、接口、操作、字段变化、用例与覆盖缺口。`map --blast` 会解释方法命中、数据关系、歧义和缺口。地图过期时，自动执行先刷新，仍无法证明可靠时转全量。只读查询不修改地图。`knowledge/previous/` 保存上一代完整地图。

探索从真实页面和同源 GET 响应生成导航和结构回归测试，每轮最多新增 40 个。生成用例需要通过类型、静态检查和独立试跑。预期业务金额、权限结果和副作用还需要已有契约或业务用例。捕获按钮不构成写请求已成功的证据。认证不可用、缺少环境或证据不完整时请检查 `coverageGaps` 和 `blockerKind`。`.aitest/jobs/autonomy/` 保存检查点、运行报告和策略评估。只有独立签名验证通过的 T2 制品达到合入级可信度。

## 数据与隔离

- 使用项目已有的只读数据库账户。`AITEST_PG_SERVICE` 指定 PostgreSQL 服务名，或用 `AITEST_MYSQL_LOGIN_PATH` 和 `AITEST_MYSQL_DATABASE` 指定 MySQL 登录配置。适配器调用已安装的 `psql` 或 `mysql`，只查询结构元数据，单轮最多 50000 条目录记录。没有连接时继续使用源码、迁移和快照。
- 默认只读。只有环境策略允许写入、`TEST_ALLOW_MUTATION=1` 且配置受信任的 `AITEST_SANDBOX_URL` 时，才向隔离服务发送 `PUT leases/{uuid}`。可通过 `AITEST_SANDBOX_TOKEN` 鉴权。响应必须包含相同 `id`、独立且已获准的 `baseURL`、`isolated:true`、`cleanup:true`、`production:false`、`externalEffects:false`。写用例通过现有 `@mutation` 及项目测试夹具执行。完成或中断恢复时执行 `DELETE`，再以 `GET` 返回 404 核实回收。清理未证实时阻断，禁止使用生产环境。
- A 类漂移仅尝试可确定对应关系的定位器修正，复跑失败撤销。B 类重新检查环境，C 类保留失败与缺陷记录，D 类保留未决证据。运行期学习只调整排序，不改变受保护规则、断言或豁免。
