# ADR-0008: Living Business Data & Semantic Atlas (`CodeMap v5.2` + `Data Atlas v1` + PHP Full-Stack & Semantic Layer)

> [简体中文 (默认)](./0008-living-data-atlas-and-semantic-layer.md) · [English README](../../README.en.md) · [Architecture](../../ARCHITECTURE.en.md) · [ADR-0007 Graph Sidecar](./0007-external-code-graph-engine.en.md) · [Upgrade Guide](../upgrade.en.md)

- **Status**: Accepted (shipped in `v6.8.0`, verified by synthetic polyglot unit/integration suites and end-to-end dual-SaaS validation)
- **Decision Date**: `2026-12-07`

---

## 1. Context & Operational Pain Points (Moving from Call Graphs to Data & Business Semantics)

When operating, troubleshooting, or auditing real enterprise multi-generation SaaS estates (legacy PHP ThinkPHP/FastAdmin alongside newer Java/Spring Cloud/MyBatis and OceanBase/MySQL databases), route and call graphs alone still leave five "last-mile" gaps:

1. **Polyglot Framework Blind Spots (ThinkPHP/FastAdmin Convention Routing & Prefixes)**: Legacy PHP systems often map actions by filesystem convention without explicit `Route::*` declarations, resolve physical table names via `database.php` `prefix` (e.g., `app_`) + `$name`/`$table`/class inference or `Db::name(...)`, and store domain dictionaries in `get*List()` methods;
2. **Code Logic Without Operational DB Semantics**: Answering practical analytics questions (such as "last real tenant activity timestamp") directly from raw timestamps leads to silent errors:
   - **Scheduled Aggregation / Snapshot Traps**: Tables updated by nightly batch jobs (`*_stats_record`, `*_data_statistics`, or `@Scheduled`/`@XxlJob` writers) keep advancing `update_time` even for dormant tenants;
   - **Inverted Status Enum Conventions**: Conventions such as `0=disabled, 1=enabled` invert naive `status = 0` queries;
   - **Table Sharding & Multi-Datasource Blind Spots**: Yearly/shard suffixes (`*_2025`, `_sharding_*`) and `@DS` annotations must roll up to logical entities;
3. **Code-to-Database Schema Drift**: Entities declared in code vs live DB schemas diverge over time; we need non-invasive ingestion of exported `information_schema` JSON or `.sql` DDL snapshots;
4. **Durable Business Metrics Without Tribal Knowledge**: Inspired by **Wren-MDL** (explicit models & relationships), **dbt MetricFlow** (single-source metric SQL & filters), and **OpenMetadata** (technical catalog + business governance), we want a zero-dependency declarative semantic layer;
5. **Need for Human-Inspectable Offline Views**: Machine-readable JSON serves AI agents, while concise Markdown and offline HTML viewers help engineers and operators verify findings quickly.

---

## 2. Core Design (Zero-Dep CodeMap v5.2 Extensions & Data Atlas v1)

While preserving **zero runtime third-party dependencies**, the strict **`<= 450 LOC/file`** module ceiling, and the **17 canonical MCP tools** invariant, we add six orthogonal modules under `src/codemap/`:

1. **PHP Full-Stack Extractor (`src/codemap/php-extractor.mjs`)**:
   - Strips comments in O(N) and resolves `database.php` table `prefix`, ThinkPHP/FastAdmin convention controllers, and explicit Laravel `Route::*` endpoints;
   - Extracts `$name` / `$table` / inferred model tables, `$readonly`, `SoftDelete`, `belongsTo` / `hasMany` / `hasOne` / `belongsToMany` ORM relations, `get*List()` dictionaries, and PHP 8.1+ native `enum`s;
   - Raises per-repo scan budget `DEFAULT_PER_REPO_SCAN_FILES = 32000` (preserving `DEFAULT_MAX_SCAN_FILES = 10000` backward compatibility) and `MAX_SERVICE_CHAINS = 2000`.
2. **Polyglot Rich Data & Job Extractor (`src/codemap/data-extractor.mjs`)**:
   - Extracts Java DO `@TableName`, `TenantBaseDO`/`BaseDO`, `@DS`, Javadoc field comments, MyBatis `@TableField`, SQL DDL (including inline column `REFERENCES`), Prisma `@relation`, Python SQLAlchemy/Django fields & enums, and `@Scheduled` / `@XxlJob` table writers;
   - Auto-detects inverted status enums (`0=disabled, 1=enabled`) and emits `INVERTED_STATUS_TRAP` caveats;
   - Provides deterministic 5-role classification `classifyTableActivityRole`: `ACTIVITY_SIGNAL_PRIMARY`, `ACTIVITY_SIGNAL_SECONDARY`, `CRON_SNAPSHOT_EXCLUDE`, `ARCHIVE_OR_BACKUP`, `PLATFORM_OR_SHARED`.
3. **Read-Only Schema Snapshot & Semantic Rules Ingestion (`src/codemap/schema-ingest.mjs`)**:
   - Ingests `--schema <path>` in multi-system `information_schema` JSON (`{ <sys>: { tables, columns, indexes } }`), single-system JSON, `{ schemas }` arrays, or `.sql` DDL dumps;
   - Loads `--semantic-rules <path>` or default `<qaDir>/knowledge/semantic-rules.json` defining `metrics[]`, `tableOverrides`, `excludedActors[]`, and `caveats[]`, sanitized through `sanitizeUntrustedCodeMetadata` + `redactSecrets`.
4. **Living Data & Semantic Atlas Engine (`src/codemap/data-atlas.mjs`)**:
   - Fuses code entities, MyBatis XML multi-table joins, `ORM_RELATION` / `FOREIGN_KEY` / `SHARD_OF` / `CROSS_SYSTEM_BRIDGE` edges, `@Scheduled`/`@XxlJob` writers, DB snapshots, and semantic rules;
   - Computes bidirectional schema drift (`missingInDb`, `undocumentedInCode`, `columnMismatches`) and tracks up to 30 evolution history snapshots;
   - Uses combined code + Data Atlas `contentFingerprint` equality so idempotent `map` re-runs return `unchanged: true`.
5. **Dual Human/Agent Outputs & Zero-CDN Viewer (`src/codemap/atlas-viewer.mjs`)**:
   - Writes **`knowledge/data-atlas.json`** (`SCHEMA_VERSIONS.dataAtlas = 1`), **`knowledge/DATA_ATLAS.md`** (Mermaid ER diagram, Primary/Secondary vs Cron-Exclude tables, enum caveats, semantic metrics, schema drift), and XSS-safe zero-CDN **`knowledge/atlas-viewer.html`** (disable via `--no-html`).
6. **Composite Data Query & MCP Surface Evolution (`src/codemap/query.mjs`, `src/mcp/prompts.mjs`, `src/mcp/resources.mjs`)**:
   - Extends `buildCompositeCodeMapQuery` with an optional 5th `dataAtlas` parameter returning `matchedEntities`, `matchedEnums`, `matchedRelationships`, `matchedMetrics`, `matchedCaveats`, and actionable `queryWarnings` (`EXCLUDE_FROM_ACTIVE_SIGNAL` for cron snapshot tables, `INVERTED_STATUS_TRAP` for inverted enums);
   - Preserves the 17-tool registry invariant while adding `schemaPath` / `semanticRulesPath` / `noHtml` to `aitest_map_sync` (guarded by `validateToolPathArgs`), adding `aitest://project/{target}/data-atlas`, `data-atlas-json`, and the `understand-business-and-data` prompt, and enriching `graph-summary` (keeping targetless resources at `3`).

---

## 3. Security & Compliance Invariants

1. **Zero Production DB Connectivity**: The workbench only reads local repositories, workspace-bounded read-only schema exports, and local semantic JSON files; it never bundles DB drivers or executes live database mutations;
2. **Prompt-Injection & XSS Isolation**: All Javadoc strings, DB table/column comments, and `semantic-rules.json` prose are stripped/redacted before entering JSON/Markdown/HTML (embedded HTML JSON escapes `<`, `>`, and `&`);
3. **Test Isolation & Hygiene**: All repository tests and documentation use generic synthetic domain fixtures with zero customer names, tenant identifiers, or host filesystem paths.
