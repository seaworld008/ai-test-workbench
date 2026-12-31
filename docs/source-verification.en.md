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

### Build once and drill down

In this repository, substitute `node tools/aitest.mjs` for `aitw`. Give each Git checkout its own QA directory. The following example uses a fictional order system.

```sh
aitw init --target ./check --name example --skip-install --skip-browser --json
aitw map --target ./check --repo ./server --engine builtin --no-html --json
aitw map --target ./check --read-only --brief --flow "OrderStore#save" --blast "OrderStore#save" --json
aitw map --target ./check --read-only --flow "OrderStore#save" --flow "orders" --limit 5 --offset 0 --json
aitw map --target ./check --read-only --flow "OrderStore#save" --compare ./old/qa/knowledge/map-snapshot.json --json
aitw impact --target ./check --repo ./server --files application/common/library/OrderStore.php --json
```

Equivalent arguments for `aitest_map_sync` follow. Include the QA root, source and comparison file in the allowed MCP workspace roots. Use `flows` for a batch. Request `async` for a job ID and poll with `aitest_job`.

```json
{"target":"./check","readOnly":true,"brief":true,"flow":"OrderStore#save","blast":"OrderStore#save"}
```

1. Inspect `structuredContent.data.repos` and `revision` together. Read-only mode verifies the generation, Git revisions, inputs and test specifications without rebuilding or invoking an external provider. For `STALE_INDEX`, `INDEX_ROOT_MISMATCH` or `INDEX_UNAVAILABLE`, verify roots and run a normal sync. Old indexes need one rebuild. Use normal sync for sources without a verifiable Git revision.
2. `freshness.status` covers versions. Inspect `scanCoverage.complete`, `repos[].languages` and `issues` separately. Discovery counts supported candidates encountered before discovery stopped. Parser gaps and unresolved calls have different scopes. Inspect `flowSummary.partialFiles` and `methods[].unresolved`. An empty search provides no proof of absence.
3. `--brief` omits legacy duplicated fields and returns `answers`, `assessment` and artifact references. Inspect `entries`, `shortest`, `write` and `reasons`. Up to 32 flow terms can share a revision. Results grow with batch size. Each question pages distinct seed method IDs using `--limit` (1 to 80, default 3 for brief or 80 for full) and `--offset`. Pass `page.nextOffset` to continue. Traversal and display have separate bounds. Use an exact file and method or inspect the graph if `displayTruncated` persists.
4. In `flowQuery` or `flowQueries`, `paths` provides a shortest reverse witness from each reachable entry to a nearby seed. `writePaths` follows the forward direction to database writes. Edge lines belong to callers. Inspect `condition` and `earlyExits` as local guards. A source path does not establish a successful commit. See `methodSites` for reads, writes and references. Treat legacy chains marked `tableScope=file-candidate` as navigation hints. Use `methodTables` and `signals` for method evidence.
5. Query PHP by `Class#method`, `Class::method`, file and method, global function, table or action title. Qualify `AMBIGUOUS_SYMBOL` results. Supply additional client roots via repeated `--repo` if `CLIENT_NOT_OBSERVED` appears. Form calls use `through=data-source`. Inferred title matches and shared-table `relatedActions` are D-level discovery aids. They cannot establish calls or narrow a test suite.
6. The feature map keeps its controller view and adds `actions` with routes, guards, operations, dependencies and linked specs. Unverified roles remain UNKNOWN. Source order can contain mutually exclusive branches. Database transactions do not establish atomicity across caches or HTTP services.
7. `impact.weakMatches` lists scaffolds and filename candidates. Inspect `regressionPlan.scenarios` and `uncoveredBranches`. Weak-only or incomplete evidence retains full regression. Planning executes zero business tests. Check scope and run ID before using existing ledger evidence.

### Incremental analysis for large repositories

Pass `--incremental` or MCP `incremental: true` for initial indexing and subsequent updates.

```sh
aitw map --target ./check --repo ./server --repo ./web --incremental --engine builtin --no-html --json
aitw map --target ./check --read-only --brief --flow "OrderStore#save" --flow "orders" --json
```

Each incremental scan reads bounded inputs and checks file contents, even with identical modification times. Keys incorporate paths, ordered roots, workbench version, PHP table prefixes and the frontend import inventory. PHP, Java and frontend adapters can reuse file-local results. Calls, data relationships and test links are rebuilt from the current inventory, dropping deleted and renamed files. Custom adapters and unsupported file types use ordinary analysis.

Inspect `data.incremental`. The parsed and reused counts cover eligible files. Bypassed files use the ordinary path. The stored, bytes and reason fields describe local cache status. This opt-in cache lives under `AITEST_DATA_DIR/map-cache` or `~/.aitw/map-cache`, capped at 96 MiB per workspace and 2 MiB per item. Private identifiers and paths require a trusted local directory. Deleting cache files preserves published maps. Use `--force` for a cold rebuild. Read-only queries verify all eight published artifacts and deserialize only the records needed for the question.

Inherited and trait bindings are C-level candidates in `flowSummary.endpointsInherited`. Direct bindings are counted in `endpointsResolved`. A uniquely selected literal factory branch records factoryId and caseLine. Dynamic arguments can leave `FACTORY_BRANCH` candidates without proving which branch ran.

### Targeted rescans and revision comparison

For `FILE_TOO_LARGE`, use the exact relative path from `scanCoverage.issues[].file`, including the repository label in multi-root scans.

```sh
aitw map --target ./check --engine builtin --no-html --rescan application/admin/controller/Orders.php --json
aitw map --target ./check --engine builtin --no-html --rescan-profile extended --rescan public/assets/editor.js --json
```

The standard limits are below. Explicit `--rescan-profile extended` or MCP `rescanProfile: "extended"` allows up to 32 exact paths, 4 MiB each and 16 MiB total. Other files retain the default limit. Queries on the same roots reuse the saved profile and selection. A replacement selection defaults to standard.

The default cap is 256 KiB per file. Repeat `--rescan` or pass MCP `rescan` with up to 16 discovered paths. Each file has a 2 MiB cap and oversized files share an 8 MiB allowance. No globs or parent traversal. An explicit list replaces the previous selection and changes invalidate the cache. Later queries on the same roots reuse the selection. Inspect `assessment.selection` for intentional built-in use, enrichment or fallback. Run `aitw mcp engine-status --json` for a version mismatch. No engine installation or lock update occurs.

Use `--compare` or MCP `comparePath` with a previous snapshot up to 64 MiB. Match labels and scan budgets across checkouts. The directed relation key combines caller, callee and kind, independent of duplicate sites or line movement. Filter either end with `--flow`. Added and removed pages have independent totals in `comparison`. Legacy snapshots report `NO_CALL_BASELINE`. Renames and missing files can look like deleted edges. Confirm changes against both commits.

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

Use normalized endpoints. Only B-level component links count. Duplicate labels fail. The thresholds are 95% precision and 90% recall on labeled cases only. The complete-scan gate also requires explicit scan coverage with no skipped, partial or failed files. Report static checks, benchmark results and business E2E separately.

## 4. Agent workflow

Inspect target roots, revisions, local changes and engine readiness. Run `aitw auto run --target . --json` only on isolated nonproduction targets. Inspect data.ai.mode, coverageGaps, counts, acceptanceScope, verdict and trustTier. Preserve failures. Follow the heal workflow for locator issues and report product and environment failures separately. Keep assertion strength, governance locks and negative controls intact.
