# Business data flow and source verification

[简体中文](./source-verification.md) · [Home](../README.en.md)

## 1. Usage

Initialize a trusted workspace once. These examples inspect sibling repositories locally with the built-in engine.

```sh
aitw init --target . --name example --skip-install --skip-browser --json
aitw map --target . --repo ./web --repo ./server --engine builtin --json
aitw map --target . --flow "OrderServiceImpl#submit" --engine builtin --json
aitw map --target . --blast "OrderServiceImpl.java#submit" --engine builtin --json
```

Use flow, blast and repos with aitest_map_sync. Read structuredContent.data.freshness, truncated and flowSummary, then inspect flowQuery methods, edges, endpoints, components, statements, routes, partialFiles and displayTruncated. Narrow broad results by method or table name and inspect unresolved branches manually.

Use `OrderServiceImpl#submit`, `OrderServiceImpl.java#submit` or `OrderServiceImpl.submit()`. Queries for `SSE`, `MQTT` or `ROCKETMQ` filter by signal kind. A method can emit multiple signals. Compare `signalCount` with `seedCount` for directly matched methods. The methods array also includes neighbors. Use Back in the viewer to restore the previous filters and expanded rows.

## 2. Maps and evidence

Open qa/knowledge/project-viewer.html. Filter by module, expand handlers, trace callers and callees, inspect SQL field hints, export selections and compare another map-snapshot.json. The raw outputs are data-flow.json and DATA_FLOW.md. The existing atlas-viewer.html remains available. Pass `--no-html` to skip HTML generation.

- A denotes runtime observations, B direct source evidence, C derived relationships, D heuristics and UNKNOWN insufficient evidence. Static scans do not establish business execution.
- Components can exist without a route. Java controllers, scheduled jobs and message consumers can exist without a UI. A feature typically represents a controller.
- Column hints apply to the statement. Local configuration yields filtered route hints. Reflection, dynamic SQL, remote configuration and real tenant permissions can remain unresolved.
- STALE_PAGE flags an unchanged request while a counter advances in a full-page loop. Its bounded model stops after three requests. Verify cursor advancement, request mutations and membership changes. Other review candidates cover queries and waits in loops, missing exits, logged publish failures, asynchronous writes, tenant handoffs, unbounded queries and failed batches. Findings are hypotheses.
- blastResult.risk.level can be UNKNOWN. Inspect matchStatus, analysisIncomplete and analysisReasons. displayTruncated refers to display limits only. Direct evidence precedes declared and inferred evidence. Use a full run when links are uncertain.
- Legacy coverage describes static links. Current execution requires a matching ledger, workspace and results. Report scope, businessExecuted, businessPassed, scaffoldExecuted and runId separately. T1 is local evidence. Merge-grade business acceptance requires T2 in CI.

## 3. Source regression

From the development repository, run `node scripts/bench-source-map.mjs <qa-directory> <labels.json>`. Keep project data outside the repository. Freeze full commit IDs in snapshot order and independently adjudicated positive and negative labels before tuning. Use a second project for independent checks.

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

Use normalized endpoints. Only B-level component links count. Duplicate labels fail. The thresholds are 95% precision and 90% recall on labeled cases only. Report static checks, benchmark results and business E2E separately.

## 4. Agent workflow

Inspect target roots, revisions, local changes and engine readiness. Run `aitw auto run --target . --json` only on isolated nonproduction targets. Inspect data.ai.mode, coverageGaps, counts, acceptanceScope, verdict and trustTier. Preserve failures. Follow the heal workflow for locator issues and report product and environment failures separately. Keep assertion strength, governance locks and negative controls intact.
