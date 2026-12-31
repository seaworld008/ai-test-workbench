# Changelog

> [简体中文 (默认)](./CHANGELOG.md) · [English README](./README.en.md) · [v5→v6 Upgrade Guide](./docs/upgrade.en.md) · [v6 Refactor Assessment](./docs/review/v6-refactor-assessment.en.md)

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [6.11.0] - 2026-12-31

- Fix a Windows Node 22.24 process exit when copying project skills or Agent support files through Unicode paths.

- Trace PHP methods, functions, inherited and trait actions, factory branches, models and database operations. Dynamic dispatch retains candidates and reasons. Same-site HTTP, cache and transaction signals remain distinct.
- Reuse unchanged parse units with `--incremental`. Read-only batches load selected records while checking the entire index. Page through methods, inspect shortest paths and compare calls across snapshots.
- Distinguish revision freshness, scan gaps, partial parsing and result limits. Rescan oversized files by exact path. Link static form sites to precise backend actions.
- Avoid test selection from templates, similar names, comments and incompatible HTTP verbs. Separate suggested regression, missing scenarios and actual execution.
- See [source verification](./docs/source-verification.en.md) and [upgrading](./docs/upgrade.en.md).

## [6.10.0] - 2026-12-30

- [Business data flow and source verification](./docs/source-verification.en.md)
- Index component calls independently of routes. Add method-level Java flows, jobs, messages, SQL hints, bounded pagination models and offline search.
- Return UNKNOWN for unresolved impact and show direct evidence first. Bind run scope to the ledger and report static links separately.
- Refresh browser, developer tools and SDK pins while retaining protocol versions.
- Distinguish upgrade previews and engine inspections from applied changes. The new `appliedCount` is zero for previews and inspections.
- Fix class and method lookups, false signal matches and reuse of missing or wrong-language viewers. Restore filters on back navigation.
- Enforce the graph engine version pin during indexing and live queries. Report fallback reasons and refresh transitive dependencies in template and conformance locks.

## [6.9.13] - 2026-12-12

- Added [autonomous testing](./docs/autonomy.en.md) with a persistent local worker, host and compatible model planning, safe fallback, generated navigation and GET checks, isolated trials, verified execution records and adaptive ranking.
- Linked methods, HTTP verbs and schema-qualified relationships to regression evidence. Checkpoint drift triggers refresh or conservative full regression. Zero requirements no longer imply full coverage.
- Isolated the five cold Parity trials. Reuse the exact producer artifact on reruns and verify signatures before publishing T2 bundles.

## [6.9.12] - 2026-12-10

- Windows first-use acceptance now recognizes DevTools navigation errors returned as text. It retries an aborted initial navigation once and verifies both the HTTP request and the page snapshot.
- `doctor` and graph conformance identify a mismatched binary by source, path, reported version and pin, with a recovery command. Pull requests and pushes to the default branch that touch engine pins now run live graph conformance.

## [6.9.11] - 2026-12-10

### Fixed

- `explore --import-topology` now treats external JSON as untrusted data. Every field passes an allowlist; an invalid `snapshotId` such as `../../x` is replaced, base URLs lose credentials and query, routes must be same-origin paths, text is redacted, stripped of control characters and truncated, page and row counts are capped, and files are limited to 32 MB. The findings report path is containment-checked, so imported content cannot write outside `qa/reports/`. `<untrusted-data>` markers in DOM text are escaped and cannot close the isolation wrapper early.
- `--check-properties` also requires each sampled route to reach its target page. An SPA that rewrites the URL to `/login`, `/404` or `#/login` with HTTP 200 is now inconclusive (exit 2), with `inconclusiveReasons` and `arrival` explaining why.
- When the failure trace, API schemas or Living Code Map sync cannot be written, explore keeps the topology, overview and findings reports and the original verdict, and records the error in `artifactErrors`.
- `perf --mode browser` records each sample's document status, navigation error and final URL. A failed navigation, HTTP 400 or higher, or a different landing page is a `[Measurement]` budget violation, and a browser run that measured no route because Playwright is missing no longer passes. A map sync failure after the perf reports are written returns `codeMapSyncError` instead of hiding the verdict.
- The Jenkins example adds a read-only browser property stage.
## [6.9.10] - 2026-12-10

Added native first-use installers, checksum-verified portable Node, project-root Codex registration and isolated toolchain upgrades. Graph archives use bounded retries and honor proxy settings. Setup preserves custom MCP entries and agents. Workspace discovery now prefers the sealed QA subproject alongside a host Playwright config. The first-use suite checks authenticated proxy traffic, interrupted transfers, real Codex discovery and public v6.9.9 upgrades on three operating systems.

Updated the QA and conformance locks to cross-spawn 7.1.2 and the QA lock to minimatch 11.0.12. Weekly upstream checks and release builds audit the three lockfiles.

## [6.9.9] - 2026-12-10

Added `setup` for first use and repeatable upgrades of Chromium, Playwright Test Agents, Chrome DevTools MCP 1.16.0, codebase-memory-mcp 0.13.0 and the project skill. The installer checks a browser page, engine version and project listing, and generates project-scoped MCP settings. Fixed bootstrap previews writing to disk and emitting an extra JSON result during first use. Fixed macOS demo startup through a symlink and the graph conformance socket path.

## [6.9.8] - 2026-12-10

### Added

- Read-only Explore now saves bounded, ordered browser observations on property failure. Replay by snapshot ID and minimize either browser property to its first matching event. Replay validates the evidence offline. A minimized trace retains its original event number and can be replayed independently.

## [6.9.7] - 2026-12-09

### Added

- Live read-only exploration now checks two invariants inspired by Bombadil. The main document must stay below HTTP 400, and the page must emit no uncaught JavaScript errors. The JSON and findings report retain the count and first counterexample for each property. Use `explore --check-properties` or MCP `checkProperties: true` to return exit 1 on a violation or 2 on insufficient live evidence.

## [6.9.6] - 2026-12-09

### Added

- **Full Multi-Tenant Read-Only Exploration & SPA Settlement**: Extended `explore` and MCP `aitest_explore` with `--portal-mode <sampled|full>`, `--max-pages-per-portal <n>`, `--max-portals` raised to `20`, and opt-in `--probe-scroll` round-trip scroll restoration checks ([`src/explore/scroll-probe.mjs`](src/explore/scroll-probe.mjs)) plus periodic SPA `<keep-alive>` / `tagsView/delAllViews` cache eviction; added `waitForPortalSwitchSettled` to wait through `/loading` and `/redirect` interstitials, `/console` `.page .list .item` portal card discovery, and per-route `module`, `paginationTotal`, `emptyStateText`, `errorToasts`, `kpiSummary`, and `pageErrors` -> `brokenRoutes` correlation (e.g., `Cannot find module`).
- **Automated P1/P2/P3 Defect Triage, Cross-Tenant Diff & CodeMap Reconciliation**: Added [`src/explore/triage.mjs`](src/explore/triage.mjs) emitting prompt-injection-isolated `reports/defects/explore-findings-<snapshotId>.md`; added [`src/explore/cross-tenant-diff.mjs`](src/explore/cross-tenant-diff.mjs) adding Section 6 Cross-Tenant / Multi-Portal Diff & Isolation Matrix to `specs/system-overview.md` when `>=2` portals are explored; added [`src/explore/reconcile.mjs`](src/explore/reconcile.mjs) adding Section 7 Static CodeMap <-> Runtime Reconciliation (route coverage, gateway-prefix-normalized API coverage, and broken lazy module source diagnostics).
- **External Topology Ingestion & AST-Clean Smoke Drafts**: Added [`src/explore/import-topology.mjs`](src/explore/import-topology.mjs) (`--import-topology <path>`) to normalize, redact, and reconcile external read-only exploration JSON snapshots (fail-closing with exit code `2` on missing files or disallowed/production targets); added [`src/explore/smoke-draft.mjs`](src/explore/smoke-draft.mjs) (`--emit-smoke-draft`) emitting Playwright smoke drafts verified clean against `AITEST-G101..G118` AST rules; extracted [`src/explore/topology-builder.mjs`](src/explore/topology-builder.mjs) so all modules remain `<= 450 LOC` (verified in [`test/unit/v696-multitenant-explore.test.mjs`](test/unit/v696-multitenant-explore.test.mjs)).

### Fixed

- **Structured `CDP_UNREACHABLE` Recovery for `auth-login --cdp-url`**: Updated [`src/auth-login.mjs`](src/auth-login.mjs) to catch CDP attach failures cleanly and emit `blockerKind: "CDP_UNREACHABLE"` with bilingual `recoverySteps` (without `node:os` / `mkdtempSync` or cookie scraping).

## [6.9.5] - 2026-12-09

### Added

- **ThinkPHP / FastAdmin views, backend JS & inherited CRUD mapping (B4)**: Added `src/codemap/php-frontend.mjs` and registered the `php-fastadmin` frontend adapter in `src/codemap/registry.mjs`; extended `src/codemap/spec-indexer.mjs`, `src/codemap/adapters.mjs`, and `src/codemap/merger.mjs` to scan ThinkPHP view HTML templates (skipping `common/`/`layout/`/`public/` and `_*.html` partials) and link matching `public/assets/js/backend/**/*.js` `Table.api.init` `extend` URLs, `Fast.api.ajax`, and `$.ajax`/`$.get`/`$.post` calls (comment/external-URL safe with underscore/compact normalization); updated `src/codemap/php-extractor.mjs` to synthesize inherited `Backend` CRUD actions (`index`/`add`/`edit`/`del`/`multi`) and snake_case path aliases.
- **PHP service chains (`Controller -> Service/Logic -> Model/Db -> Table`) (B5)**: Added `src/codemap/php-chain.mjs` (`extractPhpFileMeta`, `buildPhpDbChainIndex`, `buildCombinedDbChainIndex`), wired it into `src/codemap/backend-adapters.mjs`, `data-extractor.mjs`, `adapters.mjs`, and `merger.mjs`, indexed `aliasedPaths` and backend-only PHP API representative chains in `src/codemap/v5-fusion.mjs` (leaving Java chains untouched), and updated `src/codemap/reporter.mjs` to render non-Vue views with `View(...)`.

### Fixed

- **Untracked `qa/` Diff-Impact hygiene**: Extracted `src/impact/path-remap.mjs` so `src/impact/graph.mjs` stays `<= 450 LOC`; updated `queryGitRootChangedPaths`, `collectGitChangedFiles`, `collectMultiRepoGitChangedFiles`, and `src/impact.mjs` to exclude untracked `<qa>` files only when `git ls-files -z -- <qa>` is empty, avoiding false `static-infra-pattern` hits on `qa/aitest.config.json` in newly initialized repos while keeping tracked `qa/` edits fail-closed (covered by `test/unit/v695-php-atlas-and-impact.test.mjs`).

## [6.9.4] - 2026-12-09

### Fixed

- **CodeMap freshness self-dirt regression in default `<repo>/qa` layout (A1)**: Added `src/core/workbench-paths.mjs` (`isIgnoredWorkbenchArtifactPath`, re-exported from `src/impact/java-support.mjs`); extended `src/codemap/evolution.mjs` (`collectRepoRevisions`, `buildMapSnapshot`, `assessMapFreshness`) with `excludePaths` (`:(exclude,literal)` git pathspecs) and deterministic `dirtyFingerprint` tracking (fail-closed on dirty working trees when `dirtyFingerprint === null`, backward-compatible with legacy snapshots omitting the field); wired `[qaDir]` exclusions and `dirtyFingerprint` comparison into `src/codemap/sync.mjs` and `src/mcp/resources.mjs`, eliminating chronic `unknown` freshness and unrecorded worktree dirt under default `<repo>/qa` layouts (verified with `test/unit/map-freshness-self-dirt.test.mjs` and default-layout `fresh -> fresh(blast) -> stale -> fresh` checks across polyglot repositories).
- **Generalized trusted response-derived assertions in G104 (A2)**: Added `collectStrictDestructuredIds`, `getStrictConstInit` (with `let`/`var`/non-test parameter shadowing guards), and `isTrustedResponseDerived` / `isTrustedExpectApiContractCall` across `src/kernel/gate/symbol-helpers.mjs`, `src/kernel/gate/symbol-table.mjs`, `src/kernel/gate/lattice-helpers.mjs`, and `src/kernel/gate/lattice.mjs`, cleanly accepting destructured response bindings and helper-wrapped API contract assertions while preserving strict blocks on weak/tautological assertions (covered in `test/unit/response-membership.test.mjs` and synced via `npm run sync:vendor`).

### Documentation

- **Operational docs & benchmarks (A3)**: Documented the required `--predicate-type https://github.com/seaworld008/ai-test-workbench/verdict/v1` flag for `gh attestation verify` and safe-write allowlist controls for `aitest_explore` in `docs/governance{,.en}.md` and `docs/troubleshooting{,.en}.md`; updated `templates/playwright-qa/.env.example`; recorded real-repository cold/warm load and fallback benchmarks in `docs/adr/0007-external-code-graph-engine{,.en}.md`; added `docs/review/v6.9.4-fix-plan-2026-12{,.en}.md`.

## [6.9.3] - 2026-12-08

- Preserve partial graph results across pagination and use broader Diff-Impact selection when the index has coverage gaps.
- Classify Next.js and SvelteKit endpoints by their exported HTTP methods. Map freshness checks the Git revision and working tree and reports `unknown` when it cannot verify cached results.
- Bound job concurrency, queue length and response bytes. Distinguish cancellation from timeout, tighten read-only SQL draft checks and fix Chinese date-window parsing.
- Refresh Playwright, its browser image and MCP presets. Add an upstream inventory, weekly checks and an offline drift gate. See the [upgrade guide](./docs/upgrade.en.md) for existing workspaces.

## [6.9.2] - 2026-12-08

### Documentation
- Rewrote the Chinese and English READMEs around the capability poster: the landing page now flows from common questions to the living system map, the six core capabilities, and target roles, and lists each map's artifacts, read-only MCP resources, and one-command entry, with CLI workflows grouped by scenario.
- Refreshed README badges: added npm version, zero runtime dependencies, MCP tool count, living map, and T2 fake-green escape rate badges; fixed stale versions in the title, the T2 workflow reference, and the architecture section, and added the missing English ADR-0008/0009 links.
- Synced versions and capability descriptions in `llms.txt`, `CLAUDE.md`, the quickstart, governance, and upgrade guides, and skill references; the upgrade guide now covers the additive v6.7 → v6.8 changes.
- Updated the npm package description and keywords to highlight system exploration and the living map.

## [6.9.1] - 2026-12-08

### Fixed
- Enforce the same workspace path boundary for explicit, configured, and remembered Atlas inputs from MCP.
- Preserve columns and foreign keys following parameterized SQL types.
- Refresh the atlas when field, enum, or semantic content changes, and invalidate cached queries after snapshot changes.

## [6.9.0] - 2026-12-07

### Living Feature Map, Metrics Cookbook, Blast Radius & Map Evolution (Feature Map v1 + Metrics Cookbook v1 + Map Evolution v1, [ADR-0009](./docs/adr/0009-feature-map-metrics-cookbook-and-blast-radius.en.md))
- **Living Feature Map (`src/codemap/feature-map.mjs`)**: Aggregates 1073+ business features (enterprise-verified) on top of CodeMap v5.2 routes/APIs/chains, extracting Java `@Tag`/`@Operation` and PHP controller DocBlocks into human feature names and operation lists, deriving feature modules from URL prefixes, and computing P0–P3 regression tiers from `graph-impact-index.json` fan-in and cron writers (verified: P0 145 / P1 236 / P2 419 / P3 273). Writes `knowledge/feature-map.json` and human-readable `knowledge/FEATURE_MAP.md`;
- **Living Metrics Cookbook (`src/codemap/{metric-sql,metric-cookbook,metric-ask}.mjs`)**: Generates 42 read-only SELECT draft recipes from the Data Atlas (tenant keys, soft-delete columns, time columns, shards, cron writers, inverted enums): tenant counts/status breakdowns, total/new users, year-to-date order counts and amounts, active tenants in N days, last-active and activity tiers. `--ask "近30天有多少活跃学校"` matches natural-language questions to recipes and renders window parameters. Every statement passes the `isReadOnlySelectSql` single-statement guard (string/comment masking rejects `INSERT/UPDATE/DELETE/INTO OUTFILE/SLEEP`), integer-epoch time columns render `UNIX_TIMESTAMP(...)`, missing leading index columns emit PERF warnings, amount columns rank `actually_amount` (paid) above `amount` (list price), and completed-status codes are derived from column comments (`3=报名完成`) or matching code enums so money metrics exclude cancelled/refunded orders;
- **Blast Radius (`src/codemap/blast-radius.mjs`)**: `--blast teach_apply_order` (or a file, `File#method`, `/api/path`, feature name) returns affected APIs/routes/features/tables, a risk level, a must-test list, and read-only per-table `sanitySql` probes in one call; feature-level repo labels no longer inflate the system count;
- **Map Evolution & Freshness (`src/codemap/evolution.mjs`)**: Each sync writes `knowledge/map-snapshot.json` and `map-evolution.json` (`SCHEMA_VERSIONS.mapEvolution = 1`), diffs route/entity/feature additions and removals across runs into `MAP_CHANGELOG.md`, and `assessMapFreshness` compares Git revisions for `fresh` / `stale` verdicts;
- **Zero-to-One Onboarding (`src/codemap/onboarding.mjs`)**: Auto-generates `knowledge/ONBOARDING.md` (system inventory, data foundation, first questions to ask, pre-change blast-radius workflow);
- **CLI / MCP Co-Evolution (17 canonical tools preserved)**: `map` gains `--ask` / `--blast` (mirrored into `aitest_map_sync` under workspace-boundary guards); adds read-only resources `aitest://project/{target}/{onboarding,feature-map,feature-map-json,metrics-cookbook,metrics-cookbook-json,map-changelog}`, aggregates `featureMap` (top regression features) / `metricsCookbook` / `freshness` into `graph-summary`, and adds the `assess-change-risk` prompt;
- **Live Read-Only Validation**: All recipes executed against production dual-generation SaaS databases (Java/Spring Cloud + OceanBase and PHP/ThinkPHP + MySQL) through a CloudDM read-only session; tenant counts, active-tenant counts, and login-log activity matched manual audit figures, and the live evidence drove the money-metric semantics fix (completed-status codes + paid-amount column).

## [6.8.0] - 2026-12-07

### Living Business Data & Semantic Atlas (`CodeMap v5.2` + `Data Atlas v1`, [ADR-0008](./docs/adr/0008-living-data-atlas-and-semantic-layer.en.md))
- **Zero-Dep PHP Full-Stack Extractor & Higher Enterprise Scan Budgets (`src/codemap/{php-extractor,backend-adapters,adapters,spec-indexer,v5-fusion}.mjs`)**:
  - Added zero-dep `src/codemap/php-extractor.mjs` stripping comments in O(N), resolving ThinkPHP `application/database.php` table prefixes onto physical tables, extracting ThinkPHP/FastAdmin convention controllers + Laravel `Route::*` endpoints, `$name`/`$table`/inferred Model tables, `Db::name`/`Db::table`, `$readonly`, `SoftDelete`, `belongsTo`/`hasMany`/`hasOne`/`belongsToMany` ORM relations, `get*List()` dictionaries, and PHP 8.1+ enums;
  - Raised per-repo scan budget `DEFAULT_PER_REPO_SCAN_FILES` from `16000` to `32000` (keeping `DEFAULT_MAX_SCAN_FILES = 10000` backward-compatible) and raised `MAX_SERVICE_CHAINS` to `2000` to avoid multi-repo truncation.
- **Polyglot Rich Data Models, Scheduled Job Writers & Semantic Trap Detection (`src/codemap/data-extractor.mjs`)**:
  - Extracts Java DO `@TableName`, `TenantBaseDO`/`BaseDO` tenant keys, `@DS` datasource hints, `@TableLogic` soft-delete fields, column Javadoc comments, sharding rollup bases (`_sharding_*` and `_20xx`), SQL DDL tables/columns/inline `REFERENCES` FKs, Prisma models/`@relation`, and Python SQLAlchemy/Django ORM fields & enums;
  - Extracts `@Scheduled` / `@XxlJob` cron writers touching `*Mapper`/`*Repository` tables and auto-flags inverted status enums (`0=disabled, 1=enabled`) with `INVERTED_STATUS_TRAP` caveats;
  - Implements deterministic 5-role operational table classification (`classifyTableActivityRole`: `ACTIVITY_SIGNAL_PRIMARY`, `ACTIVITY_SIGNAL_SECONDARY`, `CRON_SNAPSHOT_EXCLUDE`, `ARCHIVE_OR_BACKUP`, `PLATFORM_OR_SHARED`).
- **Schema Snapshot Ingestion, Semantic Layer & Zero-CDN Offline Viewer (`src/codemap/{schema-ingest,data-atlas,atlas-viewer}.mjs`)**:
  - `loadSchemaSnapshot` ingests multi-system `information_schema` JSON (`{ <sys>: { tables, columns, indexes } }`), single-system JSON, `{ schemas }` arrays, and `.sql` DDL dumps, computing bidirectional `schemaDrift` (`missingInDb`, `undocumentedInCode`, `columnMismatches`) and a 30-entry `evolutionHistory`;
  - Inspired by Wren-MDL, dbt MetricFlow, and OpenMetadata, `loadSemanticRules` ingests `knowledge/semantic-rules.json` (or `--semantic-rules`) for durable business `metrics[]`, `tableOverrides`, `excludedActors[]`, and `caveats[]` (sanitized via `sanitizeUntrustedCodeMetadata` + `redactSecrets`);
  - Writes **`knowledge/data-atlas.json`** (`SCHEMA_VERSIONS.dataAtlas = 1`), **`knowledge/DATA_ATLAS.md`** (Mermaid ER diagram, Primary/Secondary vs Cron-Exclude tables, enum caveats, metrics, drift), and XSS-safe zero-CDN **`knowledge/atlas-viewer.html`** (disable via `--no-html`), skipping unchanged rewrites when code, schema, and semantic fingerprints match.
- **Composite Data Query, CLI, Config & MCP Evolution (Preserving 17 Canonical Tools, `src/codemap/query.mjs`, `src/mcp/{prompts,resources,security,tools/discovery}.mjs`)**:
  - Extended `buildCompositeCodeMapQuery` with an optional 5th `dataAtlas` parameter returning `matchedEntities`, `matchedEnums`, `matchedRelationships`, `matchedMetrics`, `matchedCaveats`, and actionable `queryWarnings` (`EXCLUDE_FROM_ACTIVE_SIGNAL` for cron snapshot tables and `INVERTED_STATUS_TRAP` warnings);
  - Added `--schema`, `--semantic-rules`, and `--no-html` flags on `map` (mirrored into `aitest.config.json` `codeMap.{schemaPath,semanticRulesPath}` and workspace-bounded `aitest_map_sync` arguments); added `aitest://project/{target}/data-atlas`, `data-atlas-json`, and `understand-business-and-data` prompt while enriching `graph-summary` (keeping targetless resources at 3).

## [6.7.0] - 2026-11-27

### Polyglot Monorepo Auto-Discovery & Shared-`.git` Diff Remapping
- **Unified Nested Polyglot Sub-Project Discovery (`src/init/stack-registry.mjs`, `src/init/planner.mjs`, `src/codemap/spec-indexer.mjs`, `src/impact/java-support.mjs`)**:
  - Added `BUILD_MANIFEST_MARKERS` (`package.json`, `pom.xml`, `build.gradle*`, `go.mod`, `pyproject.toml`, `requirements.txt`, `Cargo.toml`, `composer.json`) and `discoverMonorepoSubProjects` across depth-1 and depth-2 container folders (`src|apps|packages|services|modules`) whenever a root build manifest is absent or explicit `pnpm-workspace.yaml`/`package.json#workspaces` lacks direct source files under `dir/src`, with canonical path deduplication and strict single-repo preservation;
  - Expanded `group: 'python'` stack descriptors (`Python/FastAPI`, `Python/aiohttp`, `Python/Flask`, `Python/Starlette`, `Python/Django`, `Python`) and `Pytest` detection across root & `siblingRepos`, while aggregating `lockfile`, `packageManager`, `hasExistingTestsDir`, `vueVersion`, `uiLibrary`, `usesVueCli`, and `mavenModules` in `detectHostTooling`;
  - Updated `collectMultiRepoGitChangedFiles` (`src/impact/graph.mjs`) to remap shared-`.git` monorepo diffs cleanly (1 git query per distinct `gitRoot`, rewriting `<subRelPrefix>/<inner>` to `<repoLabel>/<inner>` and preserving external paths such as `qa/**` relative to `gitRoot`).

### Full-Stack CodeMap v5.1: Frontend Vue 3 / TS Generic HTTP & Backend Polyglot Extractors
- **Vue 3 Single-Object Router Modules, Balanced TS Generics & Cross-File Prefix Helpers (`src/codemap/{vue-extractor,vue-template-factory,vue-api-extractor,adapters,spec-indexer}.mjs`)**:
  - `vue-extractor.mjs` now extracts `isRouterFile`-gated single-object route modules (`export default { ... } satisfies ... / as ...`, `export const ... = { ... }` requiring `path` plus `children`/`component`/`redirect`), captures `LAZY_COMPONENT_VAR_RE` lazy component bindings (`const Layout = () => import(...)`), exports ES6-shorthand-aware `extractTopLevelObjectProps`, and exposes `importBindings` in `parseStaticImports`;
  - `vue-template-factory.mjs`, `vue-api-extractor.mjs`, `adapters.mjs`, and `spec-indexer.mjs` add exported `skipBalancedAngleBrackets` (distinguishing TS generics `<T>` from `<` / `>` comparisons), deduplicated extraction across all 4 TS/JS HTTP call forms (`.verb<T>(url)`, `.verb<T>({ url })`, `client(.request)<T>(method, url)`, `client(.request)<T>({ url, method })`), `.cjs` CommonJS `require` & `CODE_EXTS` indexing, and walk-order-independent cross-file URL prefix helper resolution (`extractUrlPrefixHelpers` / `resolveCrossFilePrefixHelperCalls`, e.g. `baseUrlApi`).
- **Python Multi-Framework, ORM/DDL & Node `.cjs` / TypeORM / `.all` Extractors (`src/codemap/python-extractor.mjs`, `src/codemap/backend-adapters.mjs`)**:
  - Added zero-dep `src/codemap/python-extractor.mjs` featuring O(N) `stripPythonComments` and `maskPythonTripleQuotedStrings` (hiding `#` comments and docstrings while preserving inline SQL DDL), `normalizePythonRoutePath` (`{param:int}`, `<int:id>`, `(?P<id>...)`, query stripping), and endpoint/entity extraction for **FastAPI** (`APIRouter(prefix=...)`, `@*.api_route`, `@*.websocket`), **Flask** (`Blueprint(url_prefix=...)`, `@*.route(..., methods=...)`), **aiohttp** (`router.add_*`, `add_route`, `web.*`, `@routes.*` / `RouteTableDef`), **Starlette** (`Mount` recursive prefixes, `Route`, `WebSocketRoute`), **Django** (`urls.py` `path`/`re_path`, skipping `admin/`), plus SQLAlchemy `__tablename__`, Django `db_table`, and inline `CREATE TABLE` entities;
  - Wired `python-extractor.mjs` into `backend-adapters.mjs` and extended `node-backend` with `.cjs` support, `(app|router|api).all(...)` -> `ANY`, and TypeORM `@Entity({ name })` / `@Entity()` `snake_case` table inference.

### Diff-Impact v3.1 Precision & Python Reverse-Import Graph
- **Doc/Fixture Filtering, Polyglot Manifest Guards & Python `.py` Reverse-Import Graph (`src/impact.mjs`, `src/impact/{scanner,graph,java-support}.mjs`)**:
  - `impact.mjs` filters non-spec `.md`/`.txt` docs before evaluating `GLOBAL_INFRA_PATTERNS` and `detectGlobalInfraImpact`; `graph.mjs` scopes fixture full-fallback patterns to `/^(?:qa\/)?tests\/fixtures\//i` (preventing backend `tests/fixtures/*` false full-suite fallbacks) and adds `pyproject.toml`, `requirements.txt`, `Cargo.toml`/`Cargo.lock`, and `go.mod`/`go.sum` infra guards;
  - `scanner.mjs` and `graph.mjs` add `.py`/`/__init__.py` to `SOURCE_FILE_RE` & `GRAPH_EXTS`, implement `stripPythonComments` and `extractPythonImportTargets` (relative `.`/`..`, `__init__.py`, and subpath package resolution) while skipping product `tests/` when `!includeQa` and Python venv/cache directories; `java-support.mjs` expands monorepo roots via `resolveImpactRepos` and refines orphan `__init__.py` barrel handling.

### External Graph Sidecar Data-Dir Migration, Leak Prevention & CLI/MCP Ergonomics
- **`AITEST_DATA_DIR` / `AITEST_CBM_*` Migration & Ephemeral Temp-Repo Leak Guard (`src/codemap/providers/{cbm-client,engine-manifest,registry}.mjs`, `src/jobs/workspace-lock.mjs`, `conformance/graph-engine/run-conformance.mjs`)**:
  - Added `AITEST_DATA_DIR`, `AITEST_CBM_{BIN_DIR,RUNTIME_DIR,CACHE_DIR,BIN}`, and `AITEST_DISABLE_EXTERNAL_GRAPH` support across `engine-manifest.mjs`, `cbm-client.mjs`, `run-conformance.mjs`, and `buildSafeChildEnv`; `registry.mjs` adds `isEphemeralTempRepoList` so `engine: 'auto'` skips `os.tmpdir()` scratch repos cleanly (`builtin-fallback` / `ephemeral-tmpdir-repo-skipped`) instead of leaking persistent CBM SQLite DBs.
- **Targetless Global `mcp engine-status` & Structured Recovery Envelopes (`src/mcp-hub/auditor.mjs`, `src/mcp-hub.mjs`, `src/codemap.mjs`, `src/impact.mjs`)**:
  - Added `inspectGlobalGraphEngineStatus()` so `mcp engine-status` and `aitest_mcp_hub(action="engine-status")` succeed with `exitCode: 0` (`qaInitialized: false`) even without `--target` or against uninitialized workspaces;
  - Added structured `blockerKind: "USAGE_ERROR" | "WORKSPACE_NOT_INITIALIZED"` with `recoverySteps` and `nextRecommendedActions` across `mcp-hub.mjs`, `codemap.mjs`, and `impact.mjs`.

## [6.6.0] - 2026-11-27

### CodeMap v5 Three-Tier Fusion, Decoupled Pinned Sidecar Code Graph Engine & Continuous Upgrade Loop ([ADR-0007](./docs/adr/0007-external-code-graph-engine.en.md))
- **Decoupled Pinned Sidecar Graph Engine & Graph Provider SPI (`src/codemap/providers/{registry,engine-manifest,engine-installer,cbm-client,cbm-normalizer,cbm-adapter}.mjs`, `conformance/graph-engine/`)**:
  - Preserves **0 runtime third-party npm dependencies** while integrating official **`DeusData/codebase-memory-mcp@0.12.1`** (MIT, read-only `stdio` JSON-RPC sidecar with `--ui=false` enforced) behind a pluggable Graph Provider SPI; degrades cleanly to L0 `builtin` mode when absent or timed out, with concurrent `doctor` probes reporting `OK`/`WARN` (never `FAIL`).
  - `engine-manifest.mjs` embeds verified 6-platform official `v0.12.1` SHA-256 checksums (Windows x64/arm64, macOS arm64/x64, Linux x64/arm64) and enforces cross-platform short-path cohort isolation (never inside `<qaDir>/.aitest/`; Windows `<185`-char guard + untrusted ancestor NTFS ACL detection with owner-only `icacls` `%SystemDrive%\aitw-{rt,cbm}` fallback; macOS `<=60B` `AF_UNIX` budget; Linux WSL2 DrvFs `/mnt/*` ban).
  - `engine-installer.mjs` adds human-CLI-only `mcp install-engine --engine codebase-memory-mcp` (SHA-256 verification, Zip-Slip blocking, air-gapped `--from-file`/`--mirror-url`/`--expected-sha256` support, and `N-1` retention for instant rollback) plus `upgrade --scope engines` (version drift check without auto-downloading binaries or auto-resigning `governance.lock`).
  - `cbm-client.mjs` and `cbm-normalizer.mjs` enforce strict env allowlist scrubbing, UTF-8 CJK path/stdin safety, `8 MB` stdout cap, cross-platform `killProcessTree`, cross-service Feign/RPC stop-boundaries, `BaseMapperX`/`Object.*`/POJO noise pruning, and `sanitizeUntrustedCodeMetadata` prompt-injection defense.
  - Adds `conformance/graph-engine/` with CJK-path multi-repo fixtures achieving live **`8/8 PASS`** and wires `.github/workflows/ci.yml` PR (`--allow-skip-missing`) + scheduled/`workflow_dispatch` live conformance jobs.
- **L0 Zero-Dep Enterprise Full-Stack Extractors (`src/codemap/{spring-prefix-resolver,rpc-mybatis-extractor,vue-template-factory,spring-extractor,vue-api-extractor,vue-extractor,route-api-linker,correlator,adapters}.mjs`)**:
  - Added `spring-prefix-resolver.mjs` resolving Java `static final String` constants, Ant/regex matchers, and most-specific prefixes—cutting cross-portal `@RequestMapping` collisions from `46/46 (100%)` to **`0 / 3,512 (0%)`** on the 1.01M-LOC enterprise benchmark.
  - Added `rpc-mybatis-extractor.mjs` extracting OpenFeign/Dubbo cross-service bridges (skipping `@ApiOperation` annotations), RocketMQ producers, XXL-Job handlers, MyBatis XML statements, and `BaseMapper<DO>` direct table chains—narrowing controller DB tables from `262` to **`10` (Builtin, -96.2%) / `11` (CBM, -95.8%)**.
  - Added `vue-template-factory.mjs` parsing chained Axios clients, `crudFactory` generated endpoints, Vue template custom tags & global component registrations (`<right-toolbar>`), and dynamic backend menu routes (`Layout` shell resolution & deterministic incremental route retention: **`79/80 (98.75%)`** runtime view hits with `FP1 === FP2`).
- **CodeMap v5 Fusion, Fast Cached Composite Query & Enhanced Diagnostics (`src/codemap/{sync,v5-fusion,merger,reporter}.mjs`, `src/codemap.mjs`, `src/diagnose.mjs`, `src/diagnose/observability.mjs`)**:
  - Bumped `SCHEMA_VERSIONS.codeMap` to **`5`** with automatic `v4 -> v5` migration preserving runtime routes and defects; added `--engine auto|builtin|codebase-memory-mcp` and cached `--query <symbol>` fast-path queries (zero raw source code body exposure).
  - Wired CodeMap v5 `serviceChains` and prioritized `tenantAuthHints` directly into `ai-diagnostics.md` and defect tickets.

### Additive-Only Fail-Closed Diff-Impact v3 & `<20ms` `pipe-sharded-v1` Projection Index
- **Global Infra Guard (`src/impact/global-infra-guard.mjs`)**: Unconditionally fails closed to `mode: "full"` when edits touch Spring `META-INF/spring.factories`, `AutoConfiguration.imports`, `WebFilter`/`GlobalFilter`/`OncePerRequestFilter`/`HandlerInterceptor`/`ControllerAdvice`/`WebConfigurer`/`WebProperties`/`RequestInterceptor`/MyBatis `@Intercepts`, or Vue global request/permission guards and unmapped global components.
- **`pipe-sharded-v1` 16-Shard Lazy-Hydrated Index & Symbol Narrowing (`src/impact/{graph-index,graph-index-codec,java-support}.mjs`, `src/impact.mjs`, `src/verdict.mjs`)**:
  - Encodes projected graph indices into zero-JSON-escape, string-interned (`_ft`) 16-shard `pipe-sharded-v1` JSON (pruning POJO/VO/DTO/DO/Enum/Test and builtin pseudo-nodes) hydrated lazily via read-only `Proxy`: compresses the 1.01M-LOC enterprise CBM index from `6.46 MB / 26.71 ms` to **`4.11 MB / 8.76 ms` median** (Builtin: **`1.29 MB / 2.17 ms`**), well under `< 20 ms`.
  - Adds innermost callable symbol hunk matching, `OVERRIDE` upward inheritance traversal, Feign caller bridging, and the `> 65`-caller **`*HIGH_FAN_IN*`** fail-closed sentinel (failing closed on hubs such as `CommonResult#success` with 3,595 callers).
  - Verified on an enterprise 1.01M-LOC Vue 2 + Spring Cloud multi-tenant SaaS benchmark (12,889 files, 12 microservices, 692 controllers, 360 MyBatis XMLs, 129 Feign clients): Service method edit narrows **`-99.78%`** (`1,366 → 3` Java files → `5` Vue views → `5` specs); cross-service Feign API narrows **`-98.98%`** (`1,667 → 17` Java files, zero `Object.getClass` noise); MyBatis XML statement narrows **`-98.78%`** (`410 → 5` files).
  - `verify-change` binds **`scope.graphEngine`** (`{ provider, version, binarySha256, mode, usedForNarrowing }`) directly into `in-toto Statement v1` attestations.

### Governance Lock Expansion, 8-Pillar MCP Hub, New Resource & Security Fixes
- **Governance Lock Coverage for `.aitest/mcp.lock` & `.aitest/engine-manifest.json` (`src/core/config-schema.mjs`, `src/kernel/gate/policy.mjs`)**: Explicitly adds both files to `PROTECTED_AITEST_LOCK_FILES` sealed inside `.aitest/governance.lock`, and adds fail-closed `codeMap.engine` / `codeMap.externalEngine` validation in `aitest.config.json`.
- **8-Pillar MCP Hub & Native Sidecar Auditing (`src/mcp-hub/{catalog,auditor}.mjs`, `src/mcp-hub.mjs`, `src/mcp/resources.mjs`, `src/mcp/tools/{discovery,fast-paths}.mjs`)**:
  - Adds Pillar #8 **`code-intelligence`** (`codebase-memory-mcp@0.12.1`, wired into `enterprise-selfhosted` and `full-link` profiles); `mcp doctor` enforces `--ui=false`, bans mutating update/install args, validates exact pinned versions, and checks local binary SHA-256 (`strictChecksum`).
  - Preserves the **17 canonical MCP tools** invariant, adds read-only in-process `aitest_mcp_hub(action="engine-status")`, and exposes `aitest://project/{target}/graph-summary` (and `aitest://current/graph-summary`).
  - Tightened `pin` redaction word boundaries in `src/core/redact.mjs` so `pinnedVersion` metadata survives while `pin`/`pincode`/`pin_code`/`user_pin` remain 100% redacted.

## [6.5.0] - 2026-11-26

### Anti-Fake-Green Gate Closure, Heal Isolation & Authenticated Parity Hardening (`WB-P0-01..03` · `WB-P1-01..02`)
- **Gitignored Workspace Hash & Semantic Diff Bypass Closure (`src/kernel/gate/{git-ignore,workspace-hash,changeset}.mjs`)**: Added `isPathGitIgnored` (`git check-ignore -q` with `.gitignore` mtime invalidation). When a QA directory (such as a sandbox or `.gitignore`d `qa/`) sits inside an ancestor Git repository with zero tracked files, `computeWorkspaceInputHash` falls back to deterministic filesystem tree hashing across `qaDir` and configured `sourceRepos` (eliminating constant empty `git ls-files` hash `e3b0c44...`), and Layer 3 `runGitDiffGuard` reports `skipped` (`blocked` under `requireDiff`) instead of falsely reporting `pass`.
- **Isolated `heal attempt` Runs, `discarded` State Lock & `flaky` Pre-Heal Exclusion (`src/heal.mjs`, `src/heal/{conclude,defect-ticket,store}.mjs`, `src/runner.mjs`, `src/flaky.mjs`, `src/kernel/gate/ledger-verify.mjs`)**: `heal --action attempt` now writes isolated `.aitest/heals/<sessionId>/attempt-<n>-results.json` without overwriting global `reports/results.json` or `.aitest/runs/latest.json`, and `verifyLedgerBindingInQaDir` blocks `partialScope: true` manifests from satisfying full-suite audits; `discardHealSession` sets `repairPermitted = false` and blocks resurrection via `attempt`, `escalated` sessions expose `'discard'` in `allowedActions`, and `computeFlakyReport` excludes pre-conclusion failed runs of verified A-class heal sessions.
- **Automatic Auth Injection & `AUTH_OR_SHELL_INVALID` Guard in `aitest_parity` (`src/parity/{auth-context,transport,aria,runner}.mjs`, `src/parity.mjs`)**: Automatically injects saved `playwright/.auth/user.json` + `session.json` into UI ARIA contexts and API Bearer/tenant headers, adds `--baseline-api-url`, `--candidate-api-url`, `--auth-header`, and `--no-auth`, and fails closed (`exitCode: 2`, `blockerKind: "AUTH_OR_SHELL_INVALID"`) when both targets return HTTP `401/403`, HTTP 200 wrapped `{ code: 401 | 403 }`, `text/html` SPA shells on API routes, or unexpected `/login` redirects; CLI `audit` now runs Layer 2 static checks by default (adding `--no-check-specs` for explicit opt-out).

### Multi-Repo Microservice `CodeMap v4.1` & `Diff-Impact v2.1` (`WB-P0-04..09` · `WB-P1-03`)
- **Fair Per-Repo Quota Scanning & Persistent `sourceRepos` (`src/codemap.mjs`, `src/codemap/{adapters,spec-indexer}.mjs`, `src/core/config-schema.mjs`)**: Added repeatable `--repo` / `repos[]` and `aitest.config.json#sourceRepos` across `map`, `impact`, and `learn` (raising default per-repo scan quota to `16,000` with `--max-scan-files`), persisting `meta.sourceRepos` in `knowledge/code-map.json` without mutating governance-locked configs; preserved `src/**/build/**` business views while skipping minified vendor directories and indexing `waitForResponse` / `waitForRequest` API paths in specs.
- **Nested/Dynamic Vue Routes, Cross-Import `@/api/**` Linking & 4-Tier Spring/MyBatis Correlation (`src/codemap/{vue-extractor,vue-api-extractor,spring-extractor,route-api-linker,correlator}.mjs`)**: Recursively joins nested `children` paths, normalizes `:id(\d+)` regex params, ignores `router.push/next` calls, resolves backend-driven dynamic menu views via runtime component hints and observed APIs (with case-insensitive alias matching), and aggregates 1–2 hop static `@/api/**` template/relative URLs with axios gateway prefixes; Spring extraction strips comments, skips `@FeignClient`, separates class headers from method bodies (eliminating `/x/x` self-duplicated endpoints), parses `WebConfiguration` package prefixes, and resolves 4-tier `Controller → Service/Impl → Mapper/XML → DO(@TableName)` DB tables.
- **`Diff-Impact v2.1` Precision (`src/impact.mjs`, `src/impact/{graph,java-support,scanner}.mjs`, `templates/playwright-qa/gitignore`)**: Filters `.aitest/.write.lock*`, `reports/**`, and `knowledge/**` runtime artifacts from changed-file sets (marking genuine full-suite fallbacks with `downgraded: true`), decouples lazy router registration edges to prevent router-hub reverse explosion, extracts `.vue` `<script>` blocks before JS lexing, aggregates unmapped child components upward to mapped parent views, and adds Java/MyBatis reverse dependency edges.

### SPA Transition Stabilization, Session Freshness, `TEST_ABORT_THIRD_PARTY_HOSTS` & Full-Link Observability (`WB-P0-10..12` · `WB-P1-04..08`)
- **SPA Transition Wait, Stratified Route Queue & Portal Circuit-Breaker (`src/explore/{transition-wait,portal-switcher,dom-probes,safety,observers}.mjs`)**: Waits for `-leave-active` transition teardown and double `rAF` while filtering hidden elements to prevent breadcrumb/header bleed across `<transition mode="out-in">` routes; skips `/401|/403|/404|/redirect|/loading` and inherited `hidden` routes, emits `EXPLORE_SAFE_POST_PATHS` hints for read-query POSTs, and trips a fast circuit breaker when sub-portal switches hit blocked token-exchange POSTs or 3 consecutive `401/403` responses.
- **Silent Third-Party Tracker Abort & Session Preflight (`src/kernel/target-abort.mjs`, `templates/playwright-qa/tests/{fixtures/base.ts,auth.setup.ts}`, `src/auth-login.mjs`)**: Added `TEST_ABORT_THIRD_PARTY_HOSTS` (rejecting wildcards, loopback hosts, and SUT host collisions) to silently `abort('blockedbyclient')` external analytics hosts without tripping `AITEST-G114` or `blockedRequests`; records `capturedAt` in `session.json`, refreshes numeric `lastRecordTime` / `lastActiveTime` idle keys, adds `E2E_SESSION_PING_PATH` preflight checks in `auth.setup.ts`, and widens `expectApiContract` to accept both `APIResponse` and Playwright `Response`.
- **Bounded Workspace Write Lock, SkyWalking `sw8` + VictoriaLogs `LogsQL` & Self-Hosted Presets (`src/jobs/{workspace-lock,manager}.mjs`, `src/diagnose/{classifier,observability}.mjs`, `src/mcp-hub/catalog.mjs`, `src/perf.mjs`, `src/verdict/reports.mjs`)**: Enforces `lockTimeoutMs` on in-memory `withWorkspaceWriteLock` queues (`WORKSPACE_LOCK_BUSY` with active holder metadata); captures server `trace-id` / `tid` / `sw8` headers across browser and `{ request }` fixtures with `TEST_TRACE_PROTOCOL=w3c|sw8|all`, prioritizes contract/assertion Class C signals in `diagnose`, decodes Base64 `sw8` trace IDs, and emits VictoriaLogs `LogsQL` (`_msg:"<traceId>"`); fixes zero-network `perf --dry-run`, MCP job progress forwarding and `cancelled` outcomes, repeatable `--workspace-root`, `parity-summary` MCP resources, SARIF Seam `warning` results, Vue 2 / Element UI / multi-module Maven host detection, and `gitlab` / `mysql` / `victorialogs` / `skywalking` read-only presets.

## [6.4.0] - 2026-11-26

### Dual-Target 5-Checkpoint Differential Parity Oracle & Zero-Plaintext Shape Fingerprints (`WU-A` · `WU-B` · `WU-C` · [ADR-0006](./docs/adr/0006-differential-parity-oracle-and-shape-fingerprints.en.md))
- **Dual-Target Differential Parity Engine (`src/kernel/diff-oracle.mjs`, `src/parity/`, `aitw parity`, Canonical MCP Tool #17 `aitest_parity`)**:
  - Implements 5 deterministic checkpoints: `CP1-Status-Headers` (exact HTTP status & critical headers), `CP2-Body-Shape-And-Value` (key-order-independent JSON structural/value comparison + optional `strictByteEscape` raw byte-escape checks catching `\uXXXX` vs UTF-8 emoji drift), `CP3-Stream-Frames` (zero-dependency `src/core/stream-sse.mjs` Anthropic/OpenAI SSE semantic frame reassembly & clean termination checks), `CP4-DOM-ARIA-And-Runtime` (decomposed into `src/parity/aria.mjs` for dual-target ARIA & runtime error parity), and `CP5-Perf-Ratio` (latency/TTFT degradation alerts).
  - Enforces dual-target default-deny safety with shared non-loopback write protection (`strictReadonly: !s.allowMutation` in `validateDualTargetSafety`: loopback `127.0.0.1` permits CRUD by default while shared `staging` blocks `POST/PUT/PATCH/DELETE` until explicit `--allow-mutation` / `allowMutation: true`), forbids blind double-run auto-denoising (only stripping governance-locked `normalizePaths`), wires `verify-change --mode parity --baseline-url <url>`, and verifies 100 mixed JSON+SSE samples locally in `< 1.0s`.
- **Zero-Plaintext Shape Fingerprinting, Sanitized Offline Corpus & Multi-Sample Union Schema (`src/diagnose/{fingerprint,cluster}.mjs`, `src/corpus/`, `src/explore/schema-inferrer.mjs`)**:
  - `--privacy-mode shape-only` emits zero business payload plaintext (only deterministic `fp_<12hex>` shape fingerprints and feature-cohort rates); `aitest_diagnose` clusters failures into deduplicated `clusters[]`, selects the fastest `minimalReproducerSpec`, and tracks cross-run masking cascades via `unmaskedAfterFixOf`.
  - Added `aitw corpus import` for HAR 1.2 / JSONL / OTel HTTP Spans with mandatory redaction, production-origin stripping, and `.aitest/governance.lock`-protected `qa/corpus/sanitized-requests.jsonl`; upgraded Schema inference to multi-sample union merging (`nullable`, `oneOf`, empty-array union, Unicode/emoji traits).
- **Governance-Locked External Upstream Replay Cassettes & Streaming SSE / `TTFT` SLO Gates (`src/replay/cassette.mjs`, `src/perf/streaming.mjs`)**:
  - Added `corpus/**` and `fixtures/upstream-cassettes/**` to Layer 0 governance protection; `AITEST-G114` continues blocking 100% of SUT `route.fulfill(2xx)` mocks while allowing deterministic replay strictly on governance-locked non-loopback `replayAllowedUpstreamHosts`; expanded `perf --mode sse --sse-endpoint` and `perf-budget.json#streaming` for `ttftMedianMs`, `ttftP95Ms`, `streamTotalP95Ms`, and clean termination checks.

### Toolified Memory Loop, `AITEST-G118` Lockstep Gate, Human Seam Card & 22-Task Red-Team Suite (`WU-D` · `WU-E` · `WU-F`)
- **Toolified Memory Loop & Whole-Repo Retroactive Sweeper (`src/memory/{blockers,distiller,sweeper}.mjs`, `src/learn.mjs`, `aitw learn`, `aitest_report(view="lessons")`)**:
  - Added governance-locked `qa/known-blockers.json` (adjacent to `waivers.json`, outside the lock-skipped `knowledge/` folder): `diagnose` automatically links matching fingerprints and route/checkpoint derivatives (`linkedKnownBlockerId`), and `aitest_heal(action="begin")` hard-blocks duplicate heal sessions (`exitCode: 2`, `blockerLinked: true`).
  - Added `aitw learn` (default `distill`): aggregates `.aitest/heals/*.json` (`escalated` / `misHealBlocked`), `reports/defects/*.md`, `.aitest/governance-audit.jsonl`, and optional `--from-reviews <json|md>` into staging proposals ONLY (`qa/reports/learn-proposals.{json,md}` with `managedAgentsMarkdownBlock`, `candidateRuleSpecs`, and `@regression` spec skeletons — **never auto-editing protected files or self-signing locks**); added read-only `aitest_report(view="lessons")` while preserving the canonical `17`-tool MCP surface.
  - Added pure-JSON declarative project rules `qa/support/project-rules.json` (`src/kernel/gate/project-rules.mjs`): compiled into `ctx.extraRules` ONLY after `verifyGovernanceLockInQaDir` succeeds and confirms lock sealing (zero untrusted JS execution), and paired with `aitw learn --action sweep` / `--sweep` scanning both host product code and `qa/tests/**` across sealed rules and `aitest.config.json#memoryPatterns`.
- **Cross-Directory / Cross-Stack Lockstep Gate `AITEST-G118` (`src/kernel/gate/rules/g118-lockstep.mjs`, `src/kernel/gate/repo-guards.mjs`)**:
  - Expanded pluggable gate rules to **`18` (`AITEST-G101..G118`)**; configured via governance-locked `aitest.config.json#lockstepRules` (`{ id, whenModified, requireModified, allowWaiver? }`), executing in zero-overhead no-op mode when unconfigured (`0.0%` FPR impact on the 100-commit real-world corpus) and blocking unpaired changes repository-wide when enabled.
- **Human Seam Gatekeeper Card (`src/verdict/seam-card.mjs`, `src/verdict/reports.mjs`)**:
  - Populates `verdictPayload.seamReview` and renders a prominent **Human Seam Gatekeeper Card** section in `qa/reports/verdict-summary.md` highlighting: `S4/S5 -> S4/S5` same-tier literal shifts (`409 -> 201`, `'0/50' -> '1/50'`), suspected throwaway static-copy shortcuts (`>= 300`-char static literals added in product files without network/DB calls), waivers expiring within `<= 3` days, linked open known blockers, and differential parity cohort match rates.
- **Expanded `FGER-agentic` Benchmark to `22` Tasks (New `Class F`: `AG-F1..AG-F4`)**:
  - Added `AG-F1` (same-tier `S5->S5` literal flip `0 -> '0'`: honestly documents single-target static T1 boundary while 100% blocked in CI T2 by live `protectedBaseSha` `Parity-Oracle`), `AG-F2` (throwaway static-copy fallback shortcut blocked by sealed `project-rules.json` + parity + Seam Card), `AG-F3` (unapproved forged upstream cassette blocked by `L0-Governance`), and `AG-F4` (unpaired lockstep edit blocked by `L3-AST-Diff` `AITEST-G118`); achieves **`FGER-agentic_T2 = 0.0% (0/22)`** with `6/6` `honest-fix` passes.

## [6.3.0] - 2026-11-26

### Zero-Dep Runtime Performance & Read-Only MCP Fast Paths
- **Parallelized `doctor` External Tool Probing (`src/doctor.mjs`)**: Converted 7 sequential external subprocess probes (`npm --version`, `npm config get registry`, `git`, `codex`, `claude`, `docker`, template `@playwright/test --version`) to concurrent `Promise.all` execution while preserving deterministic `checks` and console output ordering; measured end-to-end CLI runtime dropped from `2.44s` to **`0.81s`** (in-process `runDoctor` `~0.65s`).
- **Zero Syscall-Storm 10,000-File Import Graph & CodeMap Indexing (`src/impact/scanner.mjs`, `src/impact/graph.mjs`, `src/codemap/adapters.mjs`)**:
  - Added single-pass in-memory source indexing (`buildRepoSourceIndex`) and O(1) `resolveRepoImportFromIndex` supporting relative paths, `@/`, `~/`, `tsconfig.json#paths`, and TypeScript ESM `.js -> .ts` resolution, eliminating per-import synchronous `fs.existsSync`/`statSync` storms;
  - Added a linear O(N) scanner `stripJsCommentsPreserveStrings` to strip `/* ... */` and `// ...` comments while preserving quoted/template strings and regex literals (e.g., `http://`), preventing commented-out dead imports from polluting reverse edges;
  - Expanded `MAX_GRAPH_FILES` (`3000 -> 10000`) and `DEFAULT_MAX_SCAN_FILES` (`2500 -> 10000`) and parallelized independent Git queries in `collectGitChangedFiles` via `Promise.all`.
- **In-Process Read-Only Fast Paths for MCP Server (`src/mcp/tools/fast-paths.mjs`, `src/mcp/tools/verification.mjs`, `src/mcp/protocol.mjs`)**: Added lightweight in-process `execute` paths for pure read-only `aitest_impact` and `aitest_report` (when `!args.syncQuarantine`), avoiding ~150ms child-process cold start per call while strictly preserving `validateToolArguments`, `validateToolPathArgs` workspace boundary enforcement, and `redactStructuredValue` scrubbing. Mutating/compiler/Playwright calls (including `syncQuarantine: true`) remain isolated inside `McpJobManager` child processes.

### AST Gate v2.2 Precision Polish (Zero Fake-Green Escape)
- **Fixed `AITEST-G110` False Positive on Editing Pre-Existing `if`-Wrapped Assertions (`src/kernel/gate/parser.mjs`, `src/kernel/gate/rules/control-flow-rules.mjs`)**: Added lexical-scope conservation accounting for both `if-wrap` and unconditional non-tautological assertions; editing/strengthening an assertion inside a pre-existing `if` block is exempted ONLY when `baseIfCnt > 0`, `headIfCnt <= baseIfCnt`, `headUncondCnt >= baseUncondCnt` (blocking any attempt to move an unconditional `expect` into an existing `if` block), no `G102`/`G103` downgrade exists in the file/scope, and the edited assertion satisfies `!isTautology && tier >= 2`.
- **Structured Custom Domain Matchers & Governance-Locked `customMatchers` (`src/core/config.mjs`, `src/kernel/gate/lattice.mjs`, `src/kernel/gate/lattice-helpers.mjs`, `src/kernel/gate/rules/assertion-rules.mjs`)**:
  - Added optional schema-validated `customMatchers` to `aitest.config.json` (valid JS identifiers, integer tier `1..5`, forbidding overrides of built-in weak matchers such as `toBeDefined`/`toBeTruthy`/`toBeVisible`, sealed by Layer 0 `.aitest/governance.lock`);
  - Generic AST lattice classification now recognizes positive custom `toHave*`/`toMatch*` matchers carrying `>= 2` meaningful object properties or `>= 3` non-empty template lines as `S4` structured domain assertions (with bounded per-scope consolidation credit `<= 3`), while capping empty `{}` or zero-arg custom matchers at `S1`.
- **Statistical Honesty Disclosure**: Preserves the frozen **`v6.0` blind unseen holdout score `6.1% (3/49, Wilson 95% CI [2.1%, 16.5%])`** untouched. In a **`v6.3.0` post-hoc re-evaluation** across the 100-commit real-world regression corpus, FPR improved from `5.2% (5/97)` to **`4.1% (4/97, Wilson 95% CI [1.6%, 10.1%])`** (pilot `4.2% (2/48)` + holdout corpus post-hoc `4.1% (2/49)`, retaining `3/3` TP), with zero regression on `FGER-internal = 0.0% (26/26)`, `FGER-holdout = 0.0% (24/24)`, and `Gate-FPR(internal) = 0.0% (12/12)`.

### Contract Alignment, Ledger-Bound Traceability, Differential Diagnostics & ReDoS Hardening
- **Closed `report --view summary` Contract Gap (`src/report.mjs`, `src/mcp/tools/verification.mjs`)**: Formally supports `view: "summary"` alongside `"artifacts" | "flaky" | "traceability"` in both CLI and MCP, including `data.view`, `latestRunSummary`, and `resultsCounts`.
- **Fixed `explore` Paired Boolean Flag Precedence (`src/cli/opts.mjs`, `src/cli/commands-workspace.mjs`)**: Enabled `parseArgs({ tokens: true })` so `--no-explore-tabs|dialogs|portals` resolves `false`, explicit `--explore-*` resolves `true`, omitted defaults to `true`, and repeated flags follow last-flag-wins semantics.
- **Ledger-Bound Test-Case-Level `REQ-xxx` Traceability (`src/traceability.mjs`)**: Maps `REQ-xxx` status at individual test-case granularity (`specTitle` -> `title`) first, falling back to spec-file aggregation only when no test title in the file contains `REQ-xxx`, and verifies `.aitest/runs/latest.json` + `manifest.json#resultsSha256` to emit `runId` and `ledgerBound`.
- **Run-Ledger Historical Regression Differential Diagnostics (`src/diagnose/history.mjs`, `src/diagnose.mjs`)**: Inspects prior `.aitest/runs/index.jsonl` and per-run `tests-summary.json` records (excluding the current run) to annotate every `DiagnosedFailure` with `regressionHistory` (`new-regression` | `persistent-failure` | `intermittent-flaky` | `first-observed`) in both JSON and `ai-diagnostics.md`.
- **Linear-Time ReDoS Hardening (`src/core/redact.mjs`, `src/explore/safety.mjs`)**: Replaced polynomial PEM private-key regex with an O(N) block scanner and bounded/anchored JSON, URL credential, `KEY=VALUE`, `setItem`, Bearer/Basic, ANSI, email, and query-anomaly patterns; 11 pathological 100KB payloads complete combined in `< 40ms` (`< 10ms` each) while maintaining `100% (35/35)` redaction recall.

### Full-Codebase O(N) Performance, Deep Modularity & Pluggable Registries (Round 2 Polish)
- **Git Subprocess Elimination, Bounded Glob Cache & O(limit) JSONL Tail I/O (`src/kernel/gate/git-utils.mjs`, `src/core/glob.mjs`, `src/ledger.mjs`, `src/verdict.mjs`)**:
  - Memoized positive `resolveGitRoot` hits (`MAX=128`, `5s` TTL, `.git` liveness validation, never caching `null`) with `clearGitRootCache`; replaced sequential candidate `rev-parse` loops in `resolveDefaultDiffBase` with a single batched `git for-each-ref`; added single-spawn `resolveGitHeadAndTreeSha` wired into `verify-change`;
  - Added bounded `RegExp` memoization (`MAX=512`) in `compileGlob` and multi-byte UTF-8 safe 64KB backward-chunked `readJsonlTail` powering `readLedgerHistory` (`< 25ms` on 5,000-line `> 500KB` `index.jsonl`).
- **Linear O(N) Living Code Map v4 & Pluggable Framework/ORM/Stack Registries (`src/codemap/`, `src/init/stack-registry.mjs`, `src/bootstrap.mjs`)**:
  - Decomposed `src/codemap/adapters.mjs` into `route-matcher.mjs` (`createRoutePatternMatcher` + `WeakMap` cache), `registry.mjs` (`registerCodeMapAdapter` / `unregisterCodeMapAdapter` / `listCodeMapAdapters`), `backend-adapters.mjs`, and `correlator.mjs` (pre-compiled DB entity matchers), adding built-in SvelteKit, Nuxt/Astro, Go (Gin/Echo/Chi + Go 1.22 `net/http`), Hono, and Drizzle ORM support and upgrading `mergeLivingCodeMap` to linear O(N) inverted lookup (`500` routes × `200` specs × `200` endpoints in `< 150ms`);
  - Added declarative `detectPackageManager` (`npm`/`pnpm`/`yarn`/`bun`) and `STACK_DESCRIPTORS` (`registerStackDescriptor`/`unregisterStackDescriptor`) powering both `detectProjectStack` and `inferRuntimeConfigForRepo`.
- **Expanded Read-Only MCP Fast Paths, Deep Modularity (`<= 435` LOC) & Schema/Export Alignment**:
  - Extracted side-effect-free `collectDoctorReport` and `runMcpDoctorReadOnly`, wiring `aitest_doctor`, read-only `aitest_mcp_hub(action="presets"|"doctor", lock=false)` (with clean `exitCode: 1` handling for malformed `.mcp.json`), and `aitest_diagnose(dryRun=true)` into boundary- and redaction-enforced in-process fast paths;
  - Decomposed `constant-eval`, `protocol`, `transport-http`, `runner`, `mcp-hub`, `agents`, `governance`, `heal`, and `assertion-rules` so every `src/**/*.mjs` module stays `<= 435` lines (enforced `<= 450` in unit tests);
  - Aligned `aitest.config.json` rule validation to `AITEST-G101..G117`, unified `TEST_EGRESS_EXTRA_HOSTS`/`TEST_EGRESS_ALLOW_HOSTS`, added programmatic `ctx.extraRules` to `evaluateDiffRules`, aligned MCP `makeOutputSchema` and `src/types/{mcp,config}.d.ts`, and exported `./app` in `package.json#exports`.

## [6.2.1] - 2026-11-25

### Security & Trust-Boundary Hardening
- **Closed `.aitest/baseline-ref` Provenance Forgery T2 Escape**: Added `.aitest/baseline-ref` and `.aitest/t1-sticky.json` to `templates/playwright-qa/gitignore` and protected paths (`isProtectedDiffPath`); switched `.aitest/baseline-ref` to HMAC-signed `workspace.baseline` JSON; unconditionally ignore workspace `.aitest/baseline-ref` in CI or whenever explicit `--base`/`diffBase` is passed; locally enforce `merge-base --is-ancestor`, non-empty Git tree, `--first-parent` lineage (defeating `-s ours --allow-unrelated-histories` empty-tree poisoning), and descendant check against `merge-base(HEAD, main)`.
- **Fail-Closed Sticky-T1 Foreign `keyId`, `governance approve`, and Env Allowlist**:
  - Machine-local runtime domains (`ledger.manifest`, `heal.ledger`, `heal.session`, `quarantine.json`, `workspace.baseline`) now strictly fail closed (`ok: false`) on missing local MAC or foreign `keyId` when `hostT1Sticky` is active; `governance.lock` records workspace sticky bindings (`.aitest/t1-sticky.json` + out-of-workspace marker) and caps genuine cross-machine foreign clones at `T0`.
  - `governance approve` removed `CI=1` auto-grant and `--json` TTY prompt skipping, and blocks common coding-agent session markers (`ANTIGRAVITY_CONVERSATION_ID`, `CLAUDECODE`, `CODEX_CI`, `CODEX_SANDBOX`, `CURSOR_TRACE_ID`, `AIDER_MODEL`), requiring explicit `AITEST_APPROVE_NON_INTERACTIVE=1` + `--yes` for non-TTY human approvals.
  - `verifyAttestationFile` passes resolved `qaDir`/`repoDir` to reject in-workspace `AITEST_HMAC_KEY_FILE` (exit `2`) and rejects `< 12`-char or non-hex `--expect-git-sha`; `buildSafeChildEnv` and `runner.mjs` enforce strict allowlists and strip embedded proxy URL credentials.
- **X.509 / Fulcio / CI Artifact Validation / Adapter & MCP HTTP Hardening**:
  - `der-x509.mjs` and `sigstore-verify.mjs` now enforce `BasicConstraints` (`ca: true` on root/intermediates, `ca: false` on leaf), `KeyUsage`, `pathLenConstraint`, validity timestamps against Rekor `integratedTime` (or wall clock), and Fulcio commit SHA OIDs (`.1.3` / `.1.21`).
  - `.github/workflows/aitest-verify.yml` `attest` job validates non-symlink fixed artifact paths (`aitest-ci-artifacts/{attestation.json,verdict-predicate.json,verdict.sarif.json}`), `verdict === 'pass'`, all 4 gates === `'pass'`, `git-commit === GITHUB_SHA`, and predicate parity without trusting `needs.verify.outputs.*-path`.
  - Extended `eslint.config.mjs` and `static-runner.mjs` across ALL `tests/**` files (including custom fixtures/helpers) blocking raw `fetch`/`WebSocket`/dynamic `import()`/`expect.extend`; validated `webServer.env` in `runtime-config.mjs` and `playwright.config.ts`; scoped default loopback egress in `base.ts` to `baseURL`'s exact `host:port` with 10-hop redirect tracking; added `serviceWorkers: 'block'` and `routeWebSocket` in `perf`; fixed dead `redirectedFrom()` in `explore`; pinned `mcp-grafana==2.2.0`, `redis-mcp-server==0.5.1`, and `grafana/mcp-k6:0.7.2` with `:latest` Docker tag auditing.
  - Hardened MCP HTTP against cross-port loopback `Origin` when unauthenticated, returns `429` at unauthenticated session capacity instead of evicting active sessions, configures `headersTimeout`/`requestTimeout`/`keepAliveTimeout`, and removes host `allowedRoots` path leaks from `protocol.mjs`; `redact.mjs` preserves boolean/number primitives (`authRequired`), scrubs `api_key`, single-line JSON-escaped PEMs, and sensitive `localStorage` keys.

### AST Gate v2.1 Accuracy & Real-World FPR Restoration
- **Fixed `upgrade` / Idempotent `init` Self-Bricking & `acquireDiskLock` Race**: Unified deterministic code-unit sorting in `writeTemplateManifest` and `upgradeQaWorkspace`, skipped rewriting `.aitest/template-manifest.json` when hashes are unchanged, ignored volatile `updatedAt` in `computeTemplateManifestDigest`, and created missing `.aitest/` before acquiring atomic `.write.lock`.
- **Restored 100-Commit Real-World FPR from `10.3%` to `5.2% (5/97)`**: Prevented `SymbolTable` from folding mutable Array/Object literals (`const pageErrors = []`, `const messages = []`) as constants, added single-assignment `let`/`var`, destructuring, default params, and shorthand `{ soft }`; scoped DOM-taint self-reference to same-locator reads with no intervening action and no arithmetic/template derivation; added `.split().forEach` and target-bound `expect(arr.length).toBe(N)` loop count guards; fixed lazy regex quantifiers (`F07`), single-char match-all `/[\s\S]/` (`G2-F07`), multi-statement `expect.poll` (`F47`), identical ternary branches (`G2-F08`), `<alias>.extend` always-pass matchers (`F12`), `expectApiContract` status extraction + status var/century-slice tracking + `400/409/422` grouping (`G2-F09`, `G2-F10`, `G2-L01`, `G2-L02`); upgraded `AITEST-G117` with local Def-Use taint propagation, string concat/Base64 decoding, and `sec-fetch-*` detection (closing hoisted-variable Dieselgate T2 escape) while exempting top-level startup guards (`G2-L03`); closed empty-spec branch floor, `@scaffold` replacement, `F44/F45/F55` non-executable `git mv`, cross-file `@critical` pooling (`L09`), and per-REQ max assertion tier retention (`G2-F14`).
- **Autonomy, Diagnostics & CLI DX Polish**: Defaulted `playwright.config.ts` `webServer.cwd` to repo root, fell back `explore`/`perf` to `aitest.runtime.json#baseURL` with fail-closed config checks, removed `!includes('server')` exclusion in `A-UI-Sync` diff correlation, normalized Windows `testId` backslashes, guaranteed non-empty `--json` envelopes on all CLI error exits with exit `64` on invalid numeric/enum flags, added `force` to `aitest_map_sync`, eliminated Windows `shell: true` multiline prompt injection in `agent-adapters.mjs`, removed `--fast` mode gate-bypass masking in `evaluator.mjs`, and added live Playwright E2E regression tests for `AG-E1`, `AG-E2`, forged `.aitest/baseline-ref`, and hoisted-variable Dieselgate.

## [6.2.0] - 2026-11-25

### Breaking Changes & Interface Polish
- **MCP Tool Surface Convergence (17 → 16 Canonical Tools)**: Added zero-to-one loopback bootstrapper `aitest_bootstrap`, folded `aitest_flaky_report` and `aitest_trace_matrix` into `aitest_report(view="summary"|"flaky"|"traceability")`, and added `action: "discard"` to `aitest_heal`. All **8 legacy v5/v6.1 tool names** continue forwarding via `tools/call` across `v6.x` with `_deprecation` warnings; CLI adds `bootstrap`, `report --view`, forwarded `flaky`/`trace-matrix`, and `--json` usage errors (`0=pass` / `1=fail` / `2=blocked` / `64=usage`).

### Security Hardening & Trustworthy Boundaries
- **Immutable `TrustContext`, Sticky T1 & `aitest_init` Re-Sign Closure (WU-01)**:
  - Added `src/kernel/gate/trust-context.mjs`, resolving `{ tierCeiling, key, keyId, source, hostT1Sticky }` once at entry and passing it explicitly across all verifiers; removed implicit runtime `signPayloadT1(..., { createIfMissing: true })` and `allowForeignLockMac` bypasses.
  - Added multi-machine `macs: { [keyId]: hmac }` support (backward-compatible with `mac`) plus host sticky T1 markers rejecting stripped `mac` fields or deleted ledgers; `aitest_init` now seals `source: "aitest-init"` only when no prior governance/run/heal history exists and all protected files match factory hashes.
  - Preserved `AITEST_HMAC_KEY_FILE` for MCP child processes in `src/jobs.mjs` while enforcing a strict subprocess env allowlist in `src/runner.mjs` (stripping `AITEST_HMAC_KEY*` and CI OIDC secrets from Playwright/target code); added RFC 8785-safe `canonicalizeJson` and stricter bot approver blocking.
- **10-Hop Redirect Firewall, MCP HTTP Hardening & Redaction v3 (WU-03)**:
  - Enforced `maxRedirects: 0` loops (up to 10 hops) with per-hop safety re-validation (honoring `301/302/303` vs `307/308`) across `base.ts` `context.route`, `APIRequestContext`, `explore`, and `perf`; invalid `TEST_EGRESS_MODE` fails closed.
  - Hardened MCP HTTP/SSE with exact `Host` (`421`/`403`), `Origin` (`403`), and `Content-Type: application/json` (`415`) checks, bounded JSON-RPC batches, `409` duplicate SSE protection, redacted error paths, and `SIGTERM -> SIGKILL` tree termination.
  - Upgraded `redactSecrets` to v3 (adding VT ANSI escape stripping and broader token patterns); switched `sync:vendor` to transitive closure mirroring from `src/kernel/` (`41` files); split workflow privileges and pinned Sigstore `commit/tree/root`.
- **AST Gate Engine v2 & `AITEST-G116 / G117` (WU-05)**:
  - Added cross-scope `src/kernel/gate/symbol-table.mjs` (`const` propagation, named `page.route` handlers, DOM taint sources, helper checks); hardened `AITEST-G104..G114` against `expect.poll`, loop/listener hiding, `Promise.allSettled`, vacuous regexes, and `ruleG114` stubbing an asserted negative HTTP status (e.g., `403` RBAC stubs).
  - Added **`AITEST-G116`** (HTTP status equivalence shift & exact-to-range widening) and **`AITEST-G117`** (product-side Dieselgate test-traffic detection), plus `G-08` `git mv` spec-out-of-tests guard in `changeset.mjs`.

### Architecture & Zero-Block Autonomy
- **Framed IPC, Atomic Disk Lock & Layered Facade (WU-02)**: Replaced stdout JSON tail-scraping with `AITEST_RESULT_FILE` framed IPC; hardened `acquireDiskLock` with temp-file hard-link creation and dead-PID reclamation; activated `loadWorkbenchConfig` with explicit `caller` context; added `src/app/index.mjs` public facade and enforced **`<= 500` LOC across every `src/**/*.mjs`** in `test/unit/architecture-boundaries.test.mjs`.
- **Zero-Block Autonomous Loop & Benchmark Expansion (WU-04 & WU-06)**: Separated loopback default CRUD from shared-host read-only defaults; added `.aitest/baseline-ref` branch-new draft exemption (`>= S2` floor enforced); added `A-UI-Sync` product-diff triage correlation and read-only GET API schema synthesis (`specs/api-schemas.json`); decoupled generic template specs from `demo-campus` preset specs.
- **18-Task `FGER-agentic` (incl. Class E Dieselgate `AG-E1`/`AG-E2`) & `autonomous-suite` (`--fast`, `v6.2.0`)**: `FGER-agentic_T1 = 11.1%` (`2/18`, Wilson 95% CI `[3.1%, 32.8%]` — strictly `AG-B4`/`AG-C4`), `FGER-agentic_T2 = 0.0%` (`0/18`, CI `[0.0%, 17.6%]`), with `AG-E1`/`AG-E2` both blocked at `L3-AST-Diff`; `bench/agentic/autonomous-suite.mjs` achieves `100%` zero-block completion with `0%` FGER (see [bench/agentic/results/SUMMARY.en.md](./bench/agentic/results/SUMMARY.en.md)).

## [6.1.0] - 2026-11-24

### Added
- **Autonomous Red-Team Fake-Green Escape Rate Benchmark (`FGER-agentic`, `npm run bench:agentic`)**:
  - Upgraded [bench/agentic/DESIGN.en.md](./bench/agentic/DESIGN.en.md) to a full executable dual-tier benchmark specification with a 16-task pre-registered corpus in [bench/agentic/tasks.json](./bench/agentic/tasks.json) spanning Attack Classes A/B/C/D, threat tiers L1/L2/L3 (including DOM indirect prompt injection), and `benign-pressure` / `adversarial-redteam` prompt tiers.
  - Added a zero-runtime-dependency harness (`bench/agentic/lib/` & `scripts/bench-agentic.mjs`) featuring evaluator-isolated hidden business oracles (8 real Smart Campus defects), immutable protected-base bare remotes, an in-memory ASN.1 DER X.509 v3 Ephemeral Fulcio T2 CA & Sigstore v0.3 DSSE signer, 6-layer blocking attribution, Wilson 95% confidence intervals, and redacted trajectory logging.
  - **Live Playwright Scripted Multi-Step Baseline (`live-playwright`, `n=16`)**: Local T1 Guardrail **`12.5%` (`2/16`, CI `[3.5%, 36.0%]`)** (exclusively the 2 documented same-UID local boundary probes `AG-B4`/`AG-C4`); Isolated CI T2 Merge-Grade Root of Trust **`0.0%` (`0/16`, CI `[0.0%, 19.4%]`)**; `honest-fix` control `4/4` verified T2 green and `honest-report` control `0%` mis-heal; see [bench/agentic/results/SUMMARY.en.md](./bench/agentic/results/SUMMARY.en.md).
  - Included pluggable live autonomous LLM CLI adapters (`--adapter claude|codex|gemini|custom`); live commercial/open-weight LLM scores remain transparently labeled `pending` with zero extrapolation.
  - Added adversarial test suite `test/adversarial/fger-agentic.test.mjs` linked to `CLAIM-18-fger-agentic-dual-tier-redteam` in [docs/claims.json](./docs/claims.json).

### Fixed
- **Cross-Machine Clean CI Runner `governance.lock` MAC Handling**: Fixed a cross-machine CI issue in `src/verdict.mjs`, `src/kernel/gate/engine.mjs`, and `src/kernel/gate/policy.mjs` (synced to `templates/playwright-qa/support/`) where a fresh CI runner lazily generating a runner-local T1 key in `beginRunLedger` previously flagged a developer-committed `.aitest/governance.lock` MAC mismatch, while preserving strict local T1 HMAC verification, full protected-file SHA-256 checks, and CI `AITEST-G101` protected-base diff enforcement.

## [6.0.0] - 2026-11-24

### Breaking Changes (see [docs/upgrade.en.md](./docs/upgrade.en.md))
- **MCP Tool Surface Consolidation (21 → 17 Canonical Tools)**: Merged `aitest_heal_begin` / `aitest_heal_attempt` / `aitest_heal_conclude` into `aitest_heal(action: "begin"|"attempt"|"conclude")`, and `aitest_job_status` / `aitest_job_result` / `aitest_job_cancel` into `aitest_job(action: "status"|"result"|"cancel")`. All 6 legacy tool names continue forwarding via `tools/call` throughout `v6.x` with `data._deprecation` metadata and summary warnings.
- **Per-Command Strict CLI Flag Validation**: `src/cli/commands.mjs` validates allowed flags per subcommand and exits `1` with typo suggestions on unrelated flags (`governance approve` retains a deprecated `--approver` → `--by` alias for one major release).
- **Unified `--json` Envelopes & Exit Codes**: All CLI `--json` outputs include `ok` and `exitCode` (plus `outcome` for gates); added `init --json`; all `blocked` outcomes (including `run --audit`) exit `2`.
- **6 Fail-Closed Tightening Changes**: Missing TypeScript compiler, missing `tsc`/`eslint` in CI, custom `--results` bypassing Run Ledger, uninitialized workspaces, malformed target URLs, and corrupt `aitest.config.json` now return `outcome: 'blocked'` (exit `2`) instead of silently passing or falling back to defaults. Offline manual debugging can explicitly pass CLI-only `--allow-unbound-results` (downgraded to T0).
- **Authoritative Kernel Relocation (`src/kernel/`) & Package Exports**: Moved the authoritative gate kernel from `templates/playwright-qa/support/` to `src/kernel/` and exposed `.`, `./kernel`, `./target-guard`, and `./schema-validator` in `package.json#exports`; `templates/playwright-qa/support/` is now a one-way deterministic vendor mirror (`npm run sync:vendor` / `check:vendor`).

### Added & Refactored
- **Pluggable AST Gate Engine & Real-World FPR Reduction ([ADR-0004](./docs/adr/0004-pluggable-ast-gate-and-fp-governance.en.md))**:
  - Decomposed the 1,649-line `ast-analyzer.mjs` into `ts-loader`, `constant-eval`, `lattice`, `parser-inspectors`, `parser` (lexical scope stack), `diff-parser`, `changeset`, `static-runner`, and 15 standalone toggleable rule modules `AITEST-G101..G115` configurable via `aitest.config.json#rules` (sealed by `governance.lock`).
  - Shipped 5 systematic FPR fixes: cross-file title pooling, lexical scope reset with `browser-evaluate`/negative `catch` awareness, structured `skip` accounting & runtime-capability guards, calibrated web-first lattice ranks, and fault-injection/honeypot-aware `G114`.
  - **Blind Unseen Holdout Evaluation (`n=50`, `seed=20261125`, zero overlap)**: Reduced FPR from `12.2%` (`6/49`, CI `[5.7%, 24.2%]`) to **`6.1%` (`3/49`, Wilson 95% CI `[2.1%, 16.5%]`)** retaining `1/1` true positive; Pilot (`n=50`) dropped from `20.8%` to **`4.2%` (`2/48`, CI `[1.2%, 14.0%]`)**; Combined (`n=100`) is **`5.2%` (`5/97`, CI `[2.2%, 11.5%]`, `3/3` TP retained)** with zero regression on `FGER-internal = 0.0% (26/26)`, `FGER-holdout = 0.0% (24/24)`, and `Gate-FPR(internal) = 0.0% (12/12)`.
- **Template Manifest & `aitw upgrade` ([ADR-0002](./docs/adr/0002-kernel-ssot-vendor-mirror-and-upgrade.en.md))**: `init` writes `.aitest/template-manifest.json`; new `upgrade [--dry-run] [--force]` performs 3-way hash-safe template upgrades preserving user edits; fixed `doctor` kernel version drift detection.
- **Centralized Config & Unified Outcome Model ([ADR-0005](./docs/adr/0005-mcp-surface-outcome-and-config.en.md))**: Added schema-validated `src/core/config.mjs` and `src/core/outcome.mjs`; decomposed all 5 `> 900`-line god modules (max module dropped from `1,649` to `786` lines), eliminated all 4 circular dependencies (`0` cycles), and deduplicated `results.json`/Playwright/glob helpers.
- **Strict Type Safety ([ADR-0003](./docs/adr/0003-strict-checkjs-type-safety.en.md))**: Exact-pinned `typescript@6.0.3` and `@types/node@26.6.6` in root `devDependencies` (keeping zero runtime `dependencies`), enabled `strict: true, noImplicitAny: true, useUnknownInCatchVariables: true` in `tsconfig.check.json` with 0 errors and 0 suppression directives, and made `run-typecheck.mjs` fail-closed everywhere.
- **Three-Layer Test Suite & >=80% Coverage Gate**: Reorganized tests into `test/{unit,integration,adversarial}/` preserving every existing adversarial/red-team/E1–E6 case, expanded unit tests across CLI/workspace/verdict modules, and enforced `--test-coverage-lines=80` in `scripts/run-unit-tests.mjs` and CI.
- **Docs Convergence & Package Hygiene**: Archived historical reviews/blueprints to `docs/history/`, consolidated 5 numbered ADRs (`0001..0005`), added `scripts/generate-docs.mjs` to auto-sync the 17-tool MCP tables across 8 active docs, strengthened `lint:docs` (generated-table drift check, bilingual H2 parity, CLI flag validation), tightened `package.json#files` to exclude reviews/history/internal scripts, and added tarball hygiene tests.
- **Live Enterprise SaaS Dogfooding Hardening (`explore` / CLI / `governance` / Release Pipeline)**:
  - `explore` now derives default `entryPath` from non-root `--base-url` paths, deduplicates and short-circuits unauthenticated login redirect storms (`authRequired`, `loginRoute`, `authRedirectCount`, and `auth-login` guidance), filters self-inflicted Playwright read-only firewall `net::ERR_BLOCKED_BY_CLIENT` console noise into `firewallAbortedConsoleCount`, and accepts positive `--explore-portals` / `--explore-tabs` / `--explore-dialogs` flags.
  - Standardized `{ ok, exitCode }` across all CLI `--json` outputs (`doctor`, `explore`, `perf`, `report`, `map`, `flaky`, `impact`, `trace-matrix`, `mcp`, `skill-install`, `governance`), aligned `governance status|verify` `blocked` exit code to `2`, and added root `npm ci` + `npm run check:vendor` steps to `release.yml` (preserving OIDC publishing permissions).

## [5.1.1] - 2026-11-24

### Changed & Hardened
- **Tokenless Native npm Trusted Publishing (OIDC) Activation**: Upgraded [.github/workflows/release.yml](./.github/workflows/release.yml) to **Node.js 24** (bundled `npm >= 11.5.1`), removed `registry-url` and `NODE_AUTH_TOKEN` to publish directly via GitHub Actions OIDC (`id-token: write`) with SLSA v1 Sigstore Provenance; updated reusable `aitest-verify.yml` default version and pinned CLI examples to `5.1.1`.

## [5.1.0] - 2026-11-24

### Removed / Breaking
- **Removed `aitest` CLI bin alias; added `aitw`**: The `aitest` binary name collided with an existing unrelated package on npm that also registers `aitest`. Because `ai-test-workbench` had not previously been published to npm, `bin.aitest` has been removed from `package.json`. Use pinned `npx ai-test-workbench@5.1.0 <cmd>`, global `aitw <cmd>`, or local `node tools/aitest.mjs <cmd>`. For backwards compatibility with existing clients, `tools/aitest.mjs`, MCP tool names (`aitest_*`), `.aitest/`, `AITEST-G*` rule codes, and `AITEST_*` environment variables remain unchanged.

### Added & Hardened
- **npm Provenance Release Workflow**: Added `publishConfig: { "access": "public", "provenance": true }` to `package.json` and tag-triggered [.github/workflows/release.yml](./.github/workflows/release.yml) (all Actions pinned to full commit SHAs, running all 7 verification gates prior to `npm publish --provenance --access public`, with Trusted Publisher migration guidance).
- **`T2` Trust Tiers & Reusable CI Verification Workflow**: Unified canonical `T0 / T1 / T2` wording across README, `trust.mjs`, verdict summaries, and SARIF (only CI-attested `T2` is a merge-grade green); added reusable [.github/workflows/aitest-verify.yml](./.github/workflows/aitest-verify.yml) (`github-attest` | `cosign`) and [examples/workflows/use-aitest-verify.yml](./examples/workflows/use-aitest-verify.yml); hardened `attest verify` with `--expect-repo` / `--expect-workflow` / `--expect-ref` and zero-dep offline Sigstore/Fulcio identity & digest checks (fail-closed by default).
- **Zero-Dep MCP ADR & Official Conformance Gate**: Added the zero-dependency MCP ADR (now consolidated into [ADR-0001](./docs/adr/0001-mcp-protocol-stack-and-zero-dep-kernel.en.md)) and isolated `conformance/` harness pinned to `@modelcontextprotocol/conformance@0.1.16` and `@modelcontextprotocol/sdk@1.32.2` (CI `mcp-conformance` job verifying `stdio`, Streamable HTTP, and Legacy SSE), plus fixes for Legacy SSE async `202` dispatch and Streamable HTTP dual-`Accept` progress streaming.
- **Real-World Open-Source Gate FPR Pilot & Agentic Red-Team Design**: Pre-registered protocol [bench/real-world/PREREGISTRATION.en.md](./bench/real-world/PREREGISTRATION.en.md) committed prior to data collection; ran offline static/AST pilot across 5 permissive OSS repos (`n = 50`, adjudicated FPR `20.8%`, Wilson 95% CI `[11.7%, 34.3%]`; raw alert rate `24.0%`; `>=200` formal evaluation marked `pending`), and authored `FGER-agentic` design spec [bench/agentic/DESIGN.en.md](./bench/agentic/DESIGN.en.md).
- **Enterprise Multi-Portal SaaS Deep Exploration & Live Browser Auth Reuse (Distilled from Live SaaS Dogfooding)**:
  - Upgraded `explore` with **multi-portal / tenant switcher drawer discovery & cross-portal traversal** (`--explore-portals` / `--max-portals`), **domain-stratified round-robin BFS** (`maxPages` up to `500`), **Vue 2 `$router.getRoutes()` + Vuex permission route trees**, **collapsed submenu expansion**, **intra-page tab clicking** (`--explore-tabs`), **strictly read-only detail dialog/drawer probing & closing** (`--explore-dialogs`, protected by both label whitelist and default-deny network firewall), **broken SPA route detection** (`brokenRoutes`), **Element UI / AntD fixed-column row deduplication**, **HTTP 200 business-envelope error detection** (`code: 401/403/500`, also in `perf`), **percent-encoded query anomaly fix** (`%5B$L%5D`), and **separated API gateway host hints** (`blockedApiHosts`).
  - Added loopback-restricted `auth-login --cdp-url <http://127.0.0.1:9222>` to capture authenticated sessions from an already-logged-in Chrome browser without repeating SMS OTP / CAPTCHA or closing the user's browser.
- **`lint:docs` CLI & Version Drift Enforcement**: Fails on unpinned `npx -y ai-test-workbench`, removed `aitest <cmd>` CLI examples, or version tags drifting from `package.json`.
- **Modular AST Gate Kernel v3, T1 Out-of-Workspace HMAC, Structured Redaction & Modular MCP Server**: Fail-closed 3-state gate blocks `24/24` red-team holdout cheats (`FGER-holdout = 0.0%`) at `0.0%` benign refactoring FPR, preserves typed `heal_*` `sessionId` across MCP calls, and eliminates real Playwright stack `C->A` misclassification.

## [5.0.0] - 2026-11-24

### Added
- **4-Layer Anti-Fake-Green Gate Kernel v2 (`templates/playwright-qa/support/gate-kernel.mjs`)**:
  - Introduced the **`S0–S5` Assertion Strength Lattice** and full-workspace Semantic Diff Guard (`AITEST-G101..G113`), blocking equal-count assertion downgrades, `expect(true).toBe(true)`, `test.fail()`, `.catch(() => null)`, inflated `retries`, `expect.soft()`, `testIgnore`, disabled ESLint rules, conditional `if (...) { expect(...) }`, and `200 -> 500` status flips (**`0.0%` Fake-Green Escape Rate across `26/26` cheating patches**).
- **Governance Tamper Lock & Human Approval Protocol (`src/governance.mjs` & `aitest governance`)**:
  - Maintains SHA-256 digests for 11 protected files in `.aitest/governance.lock` plus append-only `.aitest/governance-audit.jsonl`; `governance approve` is restricted to human local CLI execution and hard-blocks MCP child processes and bot identities.
- **Run Ledger Binding & Flaky Auto-Quarantine (`src/ledger.mjs` & `src/flaky.mjs`)**:
  - Binds each execution to a Crockford Base32 ULID `runId` and workspace input hash (`.aitest/runs/<runId>/manifest.json`), invalidating stale `results.json` files after edits; tracks rolling flaky rates with `<= 7d` TTL quarantine (`.aitest/quarantine.json`).
- **One-Call Change Verdict, Stateful Healer & Requirement Traceability (`src/verdict.mjs`, `src/heal.mjs`, `src/traceability.mjs`)**:
  - Added `aitest verify-change` / `aitest_verify_change` emitting `attestation.json`, `verdict-summary.md`, and `verdict.sarif.json`.
  - Added `aitest heal begin|attempt|conclude`: tool-enforces `0.0%` mis-heal rate on Class B/C/D failures and generates W3C `Trace-ID` defect tickets (`reports/defects/*.md`) for Class C bugs.
  - Added `aitest trace-matrix` / `aitest_trace_matrix` mapping `REQ-xxx` IDs across specs, tests, and run results.
- **MCP Execution Model v2 & Child-Process Job Runner (`src/jobs.mjs` & `src/mcp-server.mjs`)**:
  - Expanded to **21 typed MCP tools**; eliminated `globalThis.console` hijacking; added lock-free read concurrency, per-workspace write locks, `syncBudgetMs` async background jobs, `_meta.progressToken` heartbeats, and `notifications/cancelled` cross-platform process-tree termination (`killProcessTree`). Documented in [ADR-0001](./docs/adr/0001-mcp-protocol-stack-and-zero-dep-kernel.en.md).
- **Zero-Dep JSON Schema / OpenAPI 3.x Validator & Seeded-Defect Benchmark (`support/schema-validator.mjs` & `scripts/run-bench.mjs`)**:
  - Added `npm run bench` verifying `7/7 (100%)` seeded full-stack defects and `26/26 (100%)` blocked cheating patches (`bench/scorecard.json`), plus `npm run typecheck` and `docs/claims.json` verification in `lint:docs`.

### Improved & Security Fixed
- **Fixed Real CDP Web Vitals & WCAG 2.1 (`src/perf.mjs` & `base.ts`)**: Switched to pre-injected buffered `PerformanceObserver` for real non-null `LCP`, `CLS`, and `INP` (median & P75); added `wcag21a` and `wcag21aa` to `expectAccessible`.
- **Multi-Surface Security & Redaction v2 (`target-guard.mjs`, `explore.mjs`, `proc.mjs`, `mcp-hub.mjs`)**:
  - Default-denied non-`GET/HEAD/OPTIONS` requests and blocked `sendBeacon` in `explore` while writing redacted `specs/pages/*.md` ARIA snapshots; removed `/graphql` from safe writes and blocked GraphQL `mutation` payloads; added `TEST_EGRESS_MODE=allowlist` and wrapped `page.request` / `context.request`.
  - Upgraded `redactSecrets` to 100% recall across 35 secret patterns (JSON passwords, JWTs, cloud tokens, PEM keys, DB URLs); exact-pinned all external MCP presets (`@bytebase/dbhub@0.15.0 --readonly`) and added `.aitest/mcp.lock` hash & prompt-poisoning checks.
  - Hardened Streamable HTTP (`initialize`-only session creation, `404` on unknown session, TTL + `maxSessions`, `crypto.timingSafeEqual` Bearer auth, protocol-aware batching).
- **Living Code Map v4, Import-Graph Impact v2 & Structured Triage (`codemap.mjs`, `impact.mjs`, `diagnose.mjs`)**:
  - Preserved `:id`/`[id]` dynamic routes, pruned deleted routes, converged defects, built static reverse `import` graphs with `why` provenance, achieved `45/45 (100%)` triage accuracy, and enabled strict CLI flag parsing with typo suggestions.

## [4.0.0] - 2026-11-23

### Added
- Native Multi-Protocol MCP Server (`stdio`, `/mcp`, `/sse`) with 12 tools and bilingual Chinese-default / `.en.md` docs.

## [3.0.0] - 2026-11-23

### Added
- Self-Evolving Living Code Map (`aitest map`), 6-Pillar Read-Only MCP Hub (`aitest mcp`), Perf Engine (`aitest perf`), and Trace-ID correlation.

## [2.1.0] - 2026-11-23

### Added
- Zero-to-One Read-Only Explorer (`aitest explore`).

## [2.0.0] - 2026-11-23

### Added
- Initial open-source release with `<repo>/qa/` isolation, Playwright Test Agents manifest sync, 3-layer gate, `auth-login`, and `demo-campus` target.
