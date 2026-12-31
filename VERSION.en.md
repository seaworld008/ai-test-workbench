# Version & Compatibility Matrix (v6.11.0)

> [简体中文 (默认)](./VERSION.md) · [English README](./README.en.md) · **Workbench & Gate Kernel Version**: `6.11.0` (single source: `src/core/version.mjs`) · **Verified Date**: `2026-12-31`

## 1. Runtime & Engine Requirements

| Component | Minimum Supported | Recommended | Verified Locally |
|---|---|---|---|
| **Node.js** | `>= 22.12.0` (Node 20 is EOL) | `24 Maintenance LTS` / `26 Active LTS` | `v26.11.0` |
| **npm** | `>= 10.0.0` | `>= 11.0.0` | `11.20.0` |
| **Git** | `>= 2.35` | `>= 2.45` | `2.51.1.windows.1` |
| **MCP Protocol** | `2024-11-05` | `2025-11-25` (Streamable HTTP / stdio / Legacy SSE) | `2024-11-05`..`2025-11-25` verified |
| **Graph Sidecar (`codebase-memory-mcp`)** *(optional)* | `0.13.0` (exact pin + SHA-256) | `0.13.0` (`--ui=false` + short-path isolation) | Separate live check with the pinned binary required |
| **Codex CLI** *(optional)* | `>= 0.150.0` | Latest | `0.175.0` |
| **Claude Code** *(optional)* | `>= 2.0.0` | Latest | `2.1.322` |

## 2. Schema Version Contracts (`src/core/version.mjs`)

| Artifact | Schema Version | Module |
|---|---|---|
| **Gate Kernel** | `6.11.0` | Authoritative `src/kernel/gate-kernel.mjs` (18 pluggable rules `AITEST-G101..G118` + governance-locked declarative `qa/support/project-rules.json`, sealing `.aitest/mcp.lock` and `.aitest/engine-manifest.json`, one-way vendor mirror `templates/playwright-qa/support/gate-kernel.mjs`, drift-checked by `doctor` & `check:vendor`) |
| **Data Flow** | v1 | [Business data flow and source verification](./docs/source-verification.en.md) · `data-flow.json` · `DATA_FLOW.md` · `project-viewer.html` |
| **Living Code Map** | `v5.2` (`schemaVersion: 5`) | `src/codemap/{sync,v5-fusion,php-extractor,python-extractor,query}.mjs`, `src/codemap/providers/` (PHP ThinkPHP/FastAdmin/Laravel full-stack extraction + Vue 3/TS generic HTTP + Python polyglot + Spring/MyBatis L0 extractors + per-repo `32000` scan budget + `MAX_SERVICE_CHAINS=20000` + L1 pinned sidecar + L2 anti-corruption fusion) |
| **Living Data & Semantic Atlas** | `v1` (`schemaVersion: 1`) | `src/codemap/{data-extractor,schema-ingest,data-atlas,atlas-viewer,query}.mjs` (Java/PHP/SQL/Prisma/Python entities, column Javadoc, FK & enum dictionaries, `@Scheduled`/`@XxlJob` writers, `INVERTED_STATUS_TRAP` checks, 5-role table classification, `information_schema`/DDL drift detection, `semantic-rules.json` metrics, and zero-CDN `atlas-viewer.html`) |
| **Feature Map / Metrics Cookbook / Map Evolution** | `v1` (`schemaVersion: 1`) | `src/codemap/{feature-map,metric-sql,metric-cookbook,metric-ask,blast-radius,evolution,onboarding}.mjs` (Java `@Tag`/`@Operation` + PHP DocBlock feature extraction with P0–P3 regression tiers, 42 read-only SELECT metric recipes with `--ask` natural-language questions + `isReadOnlySelectSql` guard + leading-index PERF warnings + paid-amount/completed-status derivation, `--blast` blast radius with read-only `sanitySql`, snapshot diff & `fresh`/`stale` freshness, `ONBOARDING.md`) |
| **Graph Impact Index** | `v1` (`pipe-sharded-v1` / Diff-Impact v3.1) | `src/impact/graph-index.mjs`, `src/impact/graph-index-codec.mjs`, `src/impact/global-infra-guard.mjs`, `src/impact/scanner.mjs`, `src/impact/graph.mjs` (Shared-`.git` monorepo diff remapping + Python `.py` reverse-import graph + `knowledge/graph-impact-index.json` 16-shard `<20ms` lazy hydration + `>65` high-fan-in fail-closed sentinel + Global Infra Guard) |
| **8-Pillar MCP Hub** | `v1` (`.aitest/mcp.lock`) | `src/mcp-hub/catalog.mjs`, `src/mcp-hub/auditor.mjs` (8 pillars adding `code-intelligence`; `mcp doctor` verifies native sidecar `--ui=false` & binary SHA-256) |
| **Differential Parity Oracle** | `v1` | `src/kernel/diff-oracle.mjs` / `src/parity/` (5-checkpoint `CP1..CP5`, `shape-only` zero-plaintext fingerprints `fp_<12hex>`, and zero-dep SSE reassembly `src/core/stream-sse.mjs`) |
| **Memory Loop & Seam Card** | `v1` | `src/memory/` / `src/learn.mjs` / `src/verdict/seam-card.mjs` (sealed `qa/known-blockers.json`, staging-only `learn-proposals.{json,md}`, and Human Seam Gatekeeper Card) |
| **CommandResult & Verdict** | `v2` | `src/core/outcome.mjs` / `src/verdict.mjs` (Unified `CommandResult<T>` envelope, `AITEST_RESULT_FILE` framed IPC, and `scope.graphEngine` attestation binding) |
| **Governance Lock** | `v1` | `src/governance.mjs` (`.aitest/governance.lock`) |
| **Template Manifest** | `v1` | `src/upgrade.mjs` / `src/init.mjs` (`.aitest/template-manifest.json`) |
| **Run Ledger & Attestation** | `v1` | `src/ledger.mjs` / `src/verdict.mjs` (`.aitest/runs/<runId>/manifest.json` & `attestation.json`) |
| **Heal Session & Quarantine** | `v1` | `src/heal.mjs` / `src/flaky.mjs` |

## 3. Root Dev Dependencies & Locked Template QA Dependencies

Root `package.json` keeps **0 runtime third-party dependencies** (`dependencies` absent) and exact-pins only `typescript@6.0.3` and `@types/node@26.6.12` in `devDependencies` for strict `npm run typecheck`. All `<repo>/qa` template dependencies are exact-pinned (no `^` ranges):

| Package | Exact Version | Purpose |
|---|---|---|
| `@playwright/test` | `1.66.1` | Test runner, browsers, `init-agents`, and built-in `run-test-mcp-server` |
| `@axe-core/playwright` | `4.14.1` | Automated machine-detectable WCAG 2.0/2.1/2.2 A & AA scans |
| `eslint` | `10.17.0` | Static anti-fake-green linting & raw `request.newContext()` / `test.fail()` bans |
| `eslint-plugin-playwright` | `2.12.3` | Enforces `expect-expect`, `no-skipped-test`, `no-wait-for-timeout`, `no-force-option` |
| `typescript-eslint` | `8.79.0` | TypeScript parser for ESLint flat config |
| `typescript` | `6.0.3` | Root strict `checkJs` (`strict: true`) & QA `tsc --noEmit` verification |
| `@types/node` | `26.6.12` | Node.js type definitions |

## 4. Official Docker Image Alignment

| `@playwright/test` Version | Official Docker Image | Chromium Build |
|---|---|---|
| `1.66.1` | `mcr.microsoft.com/playwright:v1.66.1-noble` | `chromium-1260` (`Chrome for Testing 161.0.8219.4`) |
