# Parity performance gate

> [中文版](./parity-performance.md)

## Fixed acceptance criteria

Each trial uses 100 mixed samples (80 JSON and 20 SSE), sample concurrency 8, and requires `runParityCore().elapsedMs < 1000`. Each sample requests both baseline and candidate, so each local server receives 100 requests: 200 HTTP requests in total, with up to 16 in flight. The gate also requires 100% matching and verifies the actual JSON/SSE request counts at both servers.

`elapsedMs` retains the original `executeParitySuite` measurement scope: authentication context, HTTP/SSE requests and consumption, checkpoint comparison, and result aggregation. Outer initialization, corpus construction, and final report writes are excluded. Neither the test's TAP `duration_ms` nor the diagnostic `callWallMs` is this budget metric.

## Default test orchestration

`npm test` first runs every `*.test.mjs` in one Node test process group, retaining the existing aggregate source coverage gate (at least 80% line coverage by default). After that process succeeds, the runner requires a separate performance phase: five fresh Node processes, launched serially, each executing only `test/performance/parity-throughput.perf.mjs`.

All five trials must pass, including the first. There is no HTTP warmup, retry selection, automatic skip under load, or configurable budget. Functional failures, coverage failures, performance failures, a missing entry point, an empty test, or a skipped test cannot produce a complete gate pass. The performance runner checks the exit status, test totals, and a completion marker emitted after every assertion. The `.perf.mjs` suffix keeps this workload outside the concurrent coverage batch; the default `npm test` invokes it explicitly.

The integration case retains every 100-sample behavior, safety, and privacy check, sharing its HTTP stub and corpus with the performance case. Only the hard time assertion moves to the isolated phase, preventing CPU contention from aborting later safety assertions inside the same composite test. The performance phase does not enable coverage itself; inherited `NODE_V8_COVERAGE` or coverage-related Node options are reported accurately.

## Commands

```bash
# Complete functional coverage and five mandatory performance trials
npm test

# Limit functional file concurrency; Parity sample concurrency remains 8
npm test -- --test-concurrency=4

# Run the identical five-trial performance gate by itself
npm run test:parity-perf

# Disabling functional coverage does not disable the performance gate
npm test -- --no-coverage

# Diagnostic only: instrument one performance workload, without requiring it
# to cover the entire repository
node --test --test-concurrency=1 --experimental-test-coverage \
  '--test-coverage-include=src/**/*.mjs' test/performance/parity-throughput.perf.mjs
```

`run-unit-tests.mjs` accepts only `--no-coverage` and `--test-concurrency=N` (also supported as two arguments); unknown arguments fail. The old runner silently ignored `--test-concurrency`, so experiments on older revisions must use `node --test --test-concurrency=N ...` directly. Filtering tests, running only the integration file, or running a single diagnostic trial does not replace the complete default gate.

## Distinguishing contention from regression

Before assertions, `[Parity Performance]` records Node, CPU model, available parallelism, coverage status, suite duration, outer call duration, process CPU time, event-loop delay, involuntary context switches, and real request counts. CPU and event-loop diagnostics cover the whole `runParityCore` call, not the narrower suite timer.

For revision comparisons, fix the exact Node version, hardware/CPU quota, coverage settings, corpus, and cold-start conditions, then alternate base and head runs. Compare the same source in isolation and under concurrent load before comparing revision distributions under identical resources. Low CPU usage with high elapsed time can also reflect network waits; it does not independently establish contention.

The separate phase excludes sibling tests launched by this runner; it cannot guarantee an idle shared host. A budget breach still fails, and diagnostics only assist attribution. A temporary `--import` module that adds 100ms before each real `fetch` can verify that the same 100/8 workload still fails when slow. Do not commit fault injection or budget changes to product code.
