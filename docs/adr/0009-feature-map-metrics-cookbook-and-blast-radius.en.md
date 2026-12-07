# ADR-0009: Living Feature Map, Metrics Cookbook, Blast Radius & Map Evolution (Feature Map v1 + Metrics Cookbook v1 + Map Evolution v1)

> [简体中文 (默认)](./0009-feature-map-metrics-cookbook-and-blast-radius.md) · [English README](../../README.en.md) · [Architecture](../../ARCHITECTURE.en.md) · [ADR-0008 Living Data & Semantic Atlas](./0008-living-data-atlas-and-semantic-layer.en.md) · [Upgrade Guide](../upgrade.en.md)

- **Status**: Accepted (shipped in `v6.9.0`; verified by synthetic unit suites plus dual-generation enterprise SaaS mapping and CloudDM read-only live-database validation)
- **Decision Date**: `2026-12-07`

---

## 1. Context & Pain Points (From Understanding Data to Understanding Features, Questions, and Change Risk)

ADR-0008 delivered business-data semantics. On real dual-generation SaaS estates (Java/Spring Cloud + legacy PHP/ThinkPHP + Vue 3), four gaps remained:

1. **No feature-level view**: Routes/APIs/chains are machine-level; regression planning needs business features ("apply orders", "class shifts") with P0–P3 tiers, and hand-curating 8,000+ APIs does not scale;
2. **Business metrics required tribal knowledge**: "active schools in the last 30 days" or "order amount this year" forced every analyst to re-derive tenant keys, soft deletes, time columns, shards, and status-code semantics, and it was easy to count cancelled/refunded orders into revenue or treat `update_time` as a business timestamp;
3. **No one-call change radius**: before editing a table or controller there was no single answer to "which APIs/features/tables does this break, how risky is it, and what must be tested";
4. **Unknown map freshness**: with continuously evolving repos, `graph-summary` could not answer "is this map still fresh, and what changed since it was built".

---

## 2. Core Design (Zero-Dep, Preserving the 450 LOC/File Ceiling and 17 Canonical MCP Tools)

1. **Living Feature Map (`src/codemap/feature-map.mjs`)**:
   - Extracts Java `@Tag`/`@Operation` and PHP controller/method DocBlocks into human feature names and operation lists (`extractControllerDocs`);
   - `deriveFeatureModule` groups features by URL prefix; P0–P3 regression tiers and `suggestedTest` come from `graph-impact-index.json` fan-in and cron writers;
   - Writes `knowledge/feature-map.json` (`SCHEMA_VERSIONS.featureMap = 1`) and human-readable `FEATURE_MAP.md`.
2. **Living Metrics Cookbook (`src/codemap/{metric-sql,metric-cookbook,metric-ask}.mjs`)**:
   - Generates tenant/user/order/activity read-only SELECT draft recipes from the Data Atlas; `timeOps` unifies datetime and integer-epoch (`UNIX_TIMESTAMP(...)`) predicates;
   - `isReadOnlySelectSql` is a single-statement read-only guard (string/comment masking rejects writes, `INTO OUTFILE`, `SLEEP`); semantic-rule `sqlHint`s failing the guard are never published;
   - `perfWarnings` uses leading index columns parsed from snapshot `idx_cols` (`indexLeadColumns`) to warn about time filters on million-row tables;
   - Money metrics get double protection: `pickAmountColumn` ranks actually-paid columns (`actually_amount` > `total_amount` > `amount`), and `successStatusFilter` derives completed-status codes from column comments (`3=报名完成`) or matching code enums so cancelled/refunded orders are excluded;
   - `--ask` (`metric-ask.mjs`) parses Chinese/English natural-language windows (last N days/weeks, year-to-date), matches recipes, renders `{{days}}`, and emits `semantic-rules.suggested.json` for human review.
3. **Blast Radius (`src/codemap/blast-radius.mjs`)**: `--blast <table|file|File#method|/api/path|feature>` returns affected APIs/routes/features/tables, a risk level, a must-test list, and read-only per-table `sanitySql` probes.
4. **Map Evolution & Freshness (`src/codemap/evolution.mjs`)**: Each sync writes `map-snapshot.json`, diffs route/entity/feature deltas into `MAP_CHANGELOG.md`, and `assessMapFreshness` compares Git revisions for `fresh` / `stale` verdicts.
5. **Zero-to-One Onboarding (`src/codemap/onboarding.mjs`)**: Auto-generates `ONBOARDING.md` (system inventory, data foundation, first questions, pre-change blast-radius workflow).
6. **CLI / MCP Co-Evolution**: `map` gains `--ask` / `--blast` (mirrored into `aitest_map_sync`); adds read-only resources `onboarding` / `feature-map(-json)` / `metrics-cookbook(-json)` / `map-changelog`, aggregates `featureMap` / `metricsCookbook` / `freshness` into `graph-summary`, and adds the `assess-change-risk` prompt.

---

## 3. Real-World Validation (`local-workbench` + Read-Only DB Verification)

- Three-repo dual-generation SaaS map: 8,074 APIs, 1,307 chains, 1,139 entities (834 schema-backed), 1,073 features, 42 recipes (JAVA 20 / PHP 22), built in ~9 seconds;
- Every recipe executed successfully through a CloudDM read-only session (millisecond latency each); tenant counts and 30-day active-tenant counts matched manual audit figures, and live evidence drove the money-metric fix (completed-status codes + actually-paid amount column).

## 4. Security & Compliance Invariants

1. **Never connects to databases**: the workbench only drafts read-only SQL; it bundles no database driver and executes nothing — execution stays with humans on controlled read-only channels;
2. **Fail-closed read-only guard**: any statement failing `isReadOnlySelectSql` is demoted to review-only with `recipes[].sql` emptied;
3. **Prompt-injection isolation**: feature names, column comments, and semantic rules are sanitized via `sanitizeUntrustedCodeMetadata` / `redactSecrets`; tests and docs use synthetic fixtures only;
4. **Conservation constraints**: no new top-level MCP tools (17 invariant), ≤ 450 LOC per file, zero runtime dependencies.
