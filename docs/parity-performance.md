# Parity 性能门禁

> [English Version](./parity-performance.en.md)

## 固定验收条件

每轮使用 100 条混合语料（80 JSON、20 SSE），样本并发度固定为 8，要求 `runParityCore().elapsedMs < 1000`。每个样本分别请求 baseline 和 candidate，因此两个本地服务各收到 100 次请求，总计 200 次 HTTP 请求，最多有 16 个请求在途。性能门禁同时断言匹配率 100% 和两个服务实际收到的 JSON/SSE 数量。

`elapsedMs` 延续原测试的 `executeParitySuite` 计时范围：包含认证上下文、HTTP/SSE 请求与消费、检查点比较和结果聚合；不包含外层初始化、语料创建与最终报告写盘。整条测试的 TAP `duration_ms` 和诊断中的 `callWallMs` 都不是这项预算指标。

## 默认测试编排

`npm test` 先在一个 Node 测试进程组中运行全部 `*.test.mjs`，保留原有源码聚合覆盖率门禁（默认行覆盖率至少 80%）。该进程成功退出后，运行器强制调用独立性能阶段，串行启动五个新 Node 进程，每个进程只运行 `test/performance/parity-throughput.perf.mjs`。

五轮均要求通过，首轮也计入预算。没有 HTTP 预热、重试择优、负载过高自动跳过或可调预算。功能失败、覆盖率失败、性能失败、性能入口缺失、空测试或跳过测试都不能得到完整门禁绿灯。性能运行器检查退出码、测试统计及全部断言执行后的完成标记。文件使用 `.perf.mjs` 后缀，避免落入普通并行覆盖率批次；它由默认 `npm test` 显式执行。

普通集成用例保留 100 样本的全部行为、安全和隐私检查，并与性能用例共享 HTTP stub 和语料。只有硬耗时断言迁移到独立阶段，避免并行测试抢占 CPU 时阻断同一个复合用例后面的安全断言。独立性能阶段不主动开启覆盖率；若环境继承了 `NODE_V8_COVERAGE` 或覆盖率 Node 选项，诊断会如实标记。

## 运行命令

```bash
# 完整功能覆盖率 + 五轮强制性能门禁
npm test

# 明确限制功能测试的文件并发数；不改变 Parity 样本并发度 8
npm test -- --test-concurrency=4

# 单独重复相同的五轮性能门禁
npm run test:parity-perf

# 关闭功能覆盖率仍然执行强制性能门禁
npm test -- --no-coverage

# 诊断用：单轮性能工作负载开启覆盖率，不要求它覆盖整个仓库
node --test --test-concurrency=1 --experimental-test-coverage \
  '--test-coverage-include=src/**/*.mjs' test/performance/parity-throughput.perf.mjs
```

`run-unit-tests.mjs` 只接受 `--no-coverage` 和 `--test-concurrency=N`（也支持两个参数的形式），未知参数会报错。修补前的脚本会静默忽略 `--test-concurrency`；旧版本实验应直接使用 `node --test --test-concurrency=N ...`。过滤测试、单独调用集成文件或单轮诊断不能替代默认完整门禁。

## 资源竞争与真实回退的判读

`[Parity Performance]` 在断言前记录 Node、CPU 型号、可用并行度、覆盖率状态、suite 耗时、外层调用耗时、进程 CPU 时间、事件循环延迟、非自愿上下文切换和实际请求数。CPU/事件循环诊断范围是整个 `runParityCore` 调用，不能与内部 suite 计时混为一谈。

比较版本时固定 Node 精确版本、硬件/CPU 配额、覆盖率开关、语料和冷启动状态，在 base/head 间交替运行。先比较同一源码独跑与并发负载，再看相同资源条件下新旧版本分布。低 CPU、高墙钟时间也可能来自网络等待，不能据此单独判定资源竞争。

隔离阶段排除了本 runner 的其他测试文件，无法保证共享宿主机完全空闲；超预算依然失败，诊断只辅助归因。用临时 `--import` 模块在每次真实 `fetch` 前加入 100ms 延迟，可验证相同 100/8 工作量仍触发失败；不要将这种故障注入或阈值调整提交到产品源码。
