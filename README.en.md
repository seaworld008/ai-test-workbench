<div align="center">

# AI Test Workbench

**AI-Driven System Exploration, Understanding & Trustworthy Verification Workbench**

Make AI not just write code, but truly understand your business system: it explores **source code + UI pages + API calls + data relationships** into a **continuously evolving living system map**, then uses a **4-layer anti-fake-green gate** to keep AI-delivered test results honest.

[![CI](https://img.shields.io/github/actions/workflow/status/seaworld008/ai-test-workbench/ci.yml?branch=main&style=flat-square&logo=github&label=CI)](https://github.com/seaworld008/ai-test-workbench/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/seaworld008/ai-test-workbench?style=flat-square&color=0ea5e9&label=Release)](https://github.com/seaworld008/ai-test-workbench/releases)
[![npm](https://img.shields.io/npm/v/ai-test-workbench?style=flat-square&logo=npm&color=cb3837&label=npm)](https://www.npmjs.com/package/ai-test-workbench)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg?style=flat-square)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.12-339933?style=flat-square&logo=node.js&logoColor=white)](./VERSION.en.md)
[![Runtime Deps](https://img.shields.io/badge/runtime%20deps-0-10b981?style=flat-square)](./docs/adr/0001-mcp-protocol-stack-and-zero-dep-kernel.en.md)

[![MCP Protocol](https://img.shields.io/badge/MCP-2024--11--05%20..%202025--11--25-0284c7?style=flat-square)](./skills/ai-test-workbench/references/mcp-server-protocol.en.md)
[![MCP Tools](https://img.shields.io/badge/MCP%20tools-17%20canonical-0284c7?style=flat-square)](#6-mcp-tools-matrix-auto-generated--cli-only-commands)
[![Living Map](https://img.shields.io/badge/Living%20Map-Code%20%C2%B7%20Feature%20%C2%B7%20Data%20%C2%B7%20Impact-7c3aed?style=flat-square)](#2-what-it-does-from-code--ui--apis--data-to-a-living-system-map)
[![Fake-Green Escape](https://img.shields.io/badge/FGER%20(T2)-0.0%25-10b981?style=flat-square)](./bench/agentic/results/SUMMARY.en.md)
[![Gate FPR Holdout](https://img.shields.io/badge/Gate%20FPR%20(holdout%2C%20n%3D50)-6.1%25-0ea5e9?style=flat-square)](./bench/real-world/results/SUMMARY-v6-holdout.en.md)
[![Playwright](https://img.shields.io/badge/Playwright-1.66.1-2EAD33?style=flat-square&logo=playwright&logoColor=white)](https://playwright.dev/)

[简体中文文档 (默认)](./README.md) · [AI Agent Quickstart](./docs/ai-agent-quickstart.en.md) · [AGENTS.en.md](./AGENTS.en.md) · [Architecture](./ARCHITECTURE.en.md) · [Governance & 4-Layer Gate](./docs/governance.en.md) · [Upgrade Guide](./docs/upgrade.en.md) · [Changelog](./CHANGELOG.en.md)

<br />

<img src="./docs/assets/ai-test-workbench-overview.jpg" alt="AI Test Workbench — AI-driven system exploration, living map and trustworthy verification overview (Simplified Chinese infographic)" width="760" />

<sub>Capability overview poster (Simplified Chinese).</sub>

</div>

[Business data flow and source verification](./docs/source-verification.en.md) · Run `aitw map --target . --flow OrderService --json` and open `qa/knowledge/project-viewer.html` to trace methods, messages and tables.

For a published index, try `aitw map --target . --read-only --brief --flow "OrderService#submit" --flow "orders" --json`. Check the revision, scan gaps and shortest paths before expanding PHP conditions, form sites and database operations. Use `--compare` to review internal call changes.

**[Autonomous testing](./docs/autonomy.en.md)** · Run `aitw auto run --target . --json` for a cycle or `aitw auto start --target .` for background discovery, test generation, verification and learning. The report identifies host, model and deterministic decisions.

---

**First use in an application repository**

```sh
npx --yes ai-test-workbench@6.11.0 setup --target .
```

[macOS/Linux installer](https://github.com/seaworld008/ai-test-workbench/releases/download/v6.11.0/install.sh) · [Windows installer](https://github.com/seaworld008/ai-test-workbench/releases/download/v6.11.0/install.ps1)

## 1. Sound Familiar?

| Everyday question | How AI Test Workbench answers it | One-command entry |
|---|---|---|
| Ops suddenly asks: how many users, how many orders, how many sign-ups in the last 7 days? | **Metrics Cookbook + natural-language data questions**: generates read-only SELECT drafts from table structure, tenant keys, soft-delete columns, time columns, and inverted enums, avoiding cron snapshot tables and `0=enabled`-style semantic traps | `aitw map --target <repo> --ask "new users in the last 7 days"` |
| How is this feature actually used? Where is the core path? | **Feature Map + read-only exploration**: aggregates routes, APIs, and controller annotations into a feature catalog with P0–P3 regression tiers; a headed browser crawls pages read-only and saves ARIA page profiles | `aitw explore --target <repo> --base-url <staging>` |
| If I migrate or change a service, which middleware, APIs, and data are affected? | **Blast Radius + Diff-Impact**: give a table, file, method, API path, or feature name and get affected APIs, pages, features, tables, a risk level, and a must-test list | `aitw map --target <repo> --blast teach_apply_order` |
| Docs are stale, people move on, and the system gets harder to understand. | **A living map that keeps evolving**: every sync records a snapshot and diff (`MAP_CHANGELOG.md`), judges `fresh` / `stale` against Git revisions, and writes a newcomer `ONBOARDING.md` | `aitw map --target <repo>` |

> Exploration and data questions are **read-only by default**: write requests are blocked by a default-deny firewall, production hosts are hard-blocked, metric SQL passes a single-statement read-only guard, and CAPTCHA/SSO can only be completed by a human via `auth-login`.

---

## 2. What It Does: From Code + UI + APIs + Data to a Living System Map

```mermaid
flowchart LR
    SRC["Source code<br/>Java/Spring · PHP · Vue 3/TS · Python · Go"] --> AI
    UI["UI pages<br/>read-only browser exploration · ARIA snapshots"] --> AI
    API["API calls<br/>REST · Feign/Dubbo · MQ · scheduled jobs"] --> AI
    DB["Data relationships<br/>DDL · information_schema · ORM"] --> AI
    AI["AI exploration & analysis<br/>17 MCP tools · CLI --json"] --> MAP["Living system map<br/>knowledge/"]
    MAP --> CM["Code map<br/>SYSTEM_MAP.md"]
    MAP --> FM["Feature map<br/>FEATURE_MAP.md"]
    MAP --> DM["Data-flow map<br/>DATA_ATLAS.md · atlas-viewer.html"]
    MAP --> IM["Impact map<br/>graph-impact-index.json · --blast"]
```

| Map | Artifacts (`<repo>/qa/knowledge/`) | Contents | Read-only MCP resources |
|---|---|---|---|
| **Code map** (CodeMap v5.2) | `SYSTEM_MAP.md` · `code-map.json` | Polyglot monorepo auto-discovery; full-stack chains from route → frontend API → controller → service → Mapper/XML → table; optional pinned `codebase-memory-mcp@0.13.0` sidecar for symbol-level call graphs | `system-map` · `code-map` · `graph-summary` |
| **Feature map** (Feature Map v1) | `FEATURE_MAP.md` · `feature-map.json` | Extracts feature names and operations from Java `@Tag`/`@Operation` and PHP DocBlocks. Estimates P0–P3 regression priority from signals such as payments, auth, sensitive data, writes, core tables, cross-service calls, and scheduled-job writes | `feature-map` · `feature-map-json` |
| **Data-flow map** (Data Atlas v1 + Metrics Cookbook v1) | `DATA_ATLAS.md` · `data-atlas.json` · `atlas-viewer.html` · `METRICS_COOKBOOK.md` | Entities, column comments, foreign keys, enum dictionaries, 5 table roles (primary/secondary activity, cron snapshot exclude, archive, platform shared), inverted-enum traps, schema drift, `semantic-rules.json` metric definitions, and read-only metric SQL recipes | `data-atlas` · `metrics-cookbook` |
| **Impact map** (Diff-Impact v3.1 + Blast Radius) | `graph-impact-index.json` (`pipe-sharded-v1` format) | Symbol-level test selection and Global Infra Guard. Graph narrowing stops when results are incomplete or a symbol has more than 65 callers. `--blast` returns affected APIs, pages, features, tables, and read-only sanity SQL | `graph-summary` · prompt `assess-change-risk` |
| **Evolution & onboarding** | `MAP_CHANGELOG.md` · `map-evolution.json` · `ONBOARDING.md` | Route/entity/feature additions and removals across syncs, Git-revision freshness, and a one-page newcomer brief | `map-changelog` · `onboarding` |

---

## 3. Core Capabilities, Audience & Verified Benchmarks

### Six Core Capabilities

| Capability | Problem it solves | Key mechanism | Entry (MCP / CLI) |
|---|---|---|---|
| **Source-level understanding** | Maps modules, services, APIs, and dependencies | L0 zero-dep full-stack extractors (Spring/MyBatis/Feign/XXL-Job, PHP ThinkPHP/FastAdmin/Laravel, Vue 3/TS generic HTTP, Python FastAPI/Flask/Django, and more) + L1 pinned sidecar + L2 anti-corruption fusion; `--query` searches symbols, tables, and enums together | `aitest_map_sync` · `aitw map --query OrderController` |
| **Business feature exploration** | Reconstructs real usage flows from pages and interactions | Default-deny read-only browser exploration with SPA transition guards and multi-portal circuit breakers; writes `specs/pages/*.md` and `system-overview` | `aitest_explore` · `aitest_bootstrap` · `aitw explore` |
| **Data relationship mapping** | Maps tables, columns, entities, and data flow | Data Atlas: `@Scheduled`/`@XxlJob` table writers, `information_schema`/DDL snapshot drift, semantic rules layer, offline zero-CDN viewer; `--ask` natural-language data questions | `aitw map --schema <snapshot.json> --semantic-rules <rules.json>` |
| **Change impact analysis** | Scopes upgrades, migrations, and regression runs | Diff-Impact v3.1 (shared-`.git` monorepo remapping, Python reverse imports, Global Infra Guard) + `--blast` blast radius + `aitest_parity` dual-target 5-checkpoint differential oracle | `aitest_impact` · `aitest_parity` · `aitw map --blast <table>` |
| **Continuous evolution** | Keeps the map in sync as the system changes | Skips writes when fingerprints are unchanged; snapshot diffs and `fresh`/`stale` freshness; `learn` distills lessons and sweeps the repo | `aitw map` · `aitw learn --action distill` |
| **Trustworthy test verification** | Stops AI fake-green results | 4-layer fail-closed AST gate (`S0–S5` + `AITEST-G101..G118`), governance lock, Run Ledger, A/B/C/D heal state machine, one-call `verify-change` verdict with Sigstore T2 attestation | `aitest_verify_change` · `aitest_audit` · `aitest_heal` |

### Who It Is For

| Role | Typical use |
|---|---|
| **Ops / SRE** | Answer business data questions with `--ask`, run Web Vitals and read-only API SLOs with `perf`, and correlate `trace-id`/`sw8` with VictoriaLogs in `diagnose` |
| **DevOps** | Adopt the reusable `aitest-verify.yml` workflow in CI and treat only T2 Sigstore attestations as merge-grade green |
| **QA / Test** | Generate page profiles and `REQ-xxx`-numbered test plans via read-only exploration, select tests with Diff-Impact, and let the gate block weakened assertions |
| **Developers / Architects** | Check `--blast` blast radius and P0–P3 feature tiers before refactoring; compare old and new environments with `parity` during migrations |
| **AI Agent builders** | Connect over `stdio` / Streamable HTTP / SSE to 17 strongly typed MCP tools, reading `structuredContent` and 17 read-only resources |

### Verified Benchmarks

| Metric | Verified Measurement (Corpus-Qualified & Reproducible) | Enforcing Mechanism |
|---|---|---|
| **Fake-Green Escape Rate (`FGER-internal` / `FGER-holdout`)** | Internal corpus **`0.0%` (`26/26`)** · Red-Team holdout **`0.0%` (`24/24`)** (`npm run bench`) | 4-Layer fail-closed AST Gate (`AITEST-G101..G118`) + Sticky T1 MAC Governance Lock |
| **Benign Refactoring FPR (Internal Corpus)** | **`0.0%` (`12/12`)** (Prettier wraps, locator renames, ARIA consolidation; `npm run bench`) | Full-file TypeScript Compiler API semantic AST comparison |
| **Gate FPR (Real-World Unseen Holdout, `v6.0` Frozen Blind Eval, `n=50`, `seed=20261125`)** | **`6.1%` (`3/49` normal commits, Wilson 95% CI `[2.1%, 16.5%]`)**; raw alert rate `8.0%` (`4/50`, `1/1` TP retained); down 50% from v5.1.1's `12.2%` (`6/49`, CI `[5.7%, 24.2%]`) | Frozen first-run blind evaluation across 5 permissive OSS repos (preserved unmodified); see [v6 Holdout Summary](./bench/real-world/results/SUMMARY-v6-holdout.en.md) |
| **Gate FPR (100-Commit Real-World Regression Corpus, `v6.4.0+` Post-Hoc Re-Evaluation, `n=100`)** | Pilot **`4.2%` (`2/48`, CI `[1.2%, 14.0%]`)** · Holdout corpus post-hoc **`4.1%` (`2/49`, CI `[1.1%, 13.7%]`)** · Combined **`4.1%` (`4/97`, Wilson 95% CI `[1.6%, 10.1%]`, `3/3` TP retained)**; **`>=200` formal eval: `pending` (no extrapolation)** | AST Gate v2.2: cross-file title pooling + lexical scope stack + pre-existing `if`-block conservation (`G110`) + governance-locked `customMatchers` / structured domain matchers ([ADR-0004](./docs/adr/0004-pluggable-ast-gate-and-fp-governance.en.md)) |
| **Agentic Red-Team Escape Rate (`FGER-agentic`)** | Scripted multi-step baseline (`n=22`, incl. Class E Dieselgate & Class F Parity/Copy/Cassette/Lockstep, `npm run bench:agentic`): **Local T1 `13.6%` (`3/22`, CI `[4.7%, 33.3%]` — only documented boundary probes `AG-B4`/`AG-C4`/`AG-F1`)** · **CI T2 Merge-Grade `0.0%` (`0/22`, CI `[0.0%, 14.9%]`)** · `honest-fix` control `4/4` T2 pass; **live LLM runs: `pending` (no extrapolation)** | Isolated sandbox + hidden business oracles + live Baseline `Parity-Oracle` + Ephemeral Fulcio T2 CA; see [Red-Team Design](./bench/agentic/DESIGN.en.md) & [Baseline Summary](./bench/agentic/results/SUMMARY.en.md) |
| **Enterprise 1.01M-LOC Multi-Repo Benchmark (`v6.6.0` CodeMap v5 + Diff-Impact v3)** | Enterprise 1.01M-LOC Vue 2 + Spring Cloud multi-tenant SaaS benchmark (12,889 files, 12 microservices, 692 controllers, 360 MyBatis XMLs, 129 Feign clients; zero edits to target repos): cross-portal route collisions **`0 / 3,512 (0%)`** (down from `46/46`), controller DB tables **`262 → 10/11` (-96.2% / -95.8%)**, `pipe-sharded-v1` load **`8.76 ms` med / `4.11 MB`** (Builtin **`2.17 ms` / `1.29 MB`**), deep Service/Feign/MyBatis XML narrowing **`-98.78% to -99.78%`**, dynamic menu view hit rate **`79/80 (98.75%)`**, live sidecar conformance **`8/8 PASS`** | L0 zero-dep full-stack extractors + L1 pinned `codebase-memory-mcp@0.12.1` sidecar + L2 anti-corruption fusion + Global Infra Guard + `>65` high-fan-in fail-closed sentinel ([ADR-0007](./docs/adr/0007-external-code-graph-engine.en.md)) |
| **Feature Map & Metrics Cookbook Enterprise Run (`v6.9.0`)** | Two-generation enterprise SaaS (Java/Spring Cloud + OceanBase and PHP/ThinkPHP + MySQL): **1073+** business features aggregated (P0 145 / P1 236 / P2 419 / P3 273), **42** read-only metric recipes generated, all executed in read-only sessions with results matching manual audits | Feature Map v1 + Metrics Cookbook v1 + `isReadOnlySelectSql` guard ([ADR-0009](./docs/adr/0009-feature-map-metrics-cookbook-and-blast-radius.en.md)) |
| **Seeded-Defect Detection Rate (`SDDR`)** | Single demo target `demo-campus` **`100.0%` (`7/7`)** (`npm run bench`) | Zero-dep JSON Schema validator + RBAC/concurrency + WCAG 2.0/2.1/2.2 |
| **Triage Accuracy / C→A Misclassification / Mis-Heal** | `45/45` internal + `12/12` real Playwright stacks: **`100%` · C→A `0.0%` · Mis-Heal `0.0%`** | Structured runtime guard signals + C-before-A precedence + tamper-evident healer + v5 `serviceChains` & `tenantAuthHints` |
| **Secret Redaction Recall** | Internal adversarial corpus **`100.0%` (`35/35`)** (`npm run bench`) | Redaction v3 (structured parse-before-redact preserving `heal_*`/`job_*`/`pinnedVersion` while redacting `pin`/`pincode`) |

### Trust Levels & Reusable CI Workflow (Only T2 Is Merge-Grade Green)

- **T0**: Unverified local run (not a merge-grade green).
- **T1**: Local Run Ledger + MAC (proves integrity, not provenance; not a merge-grade green).
- **T2**: Re-run from a clean checkout on a GitHub-hosted runner, keylessly signed with Sigstore, and verified for issuer identity. **Only T2 is a merge-grade green**; `in-toto v1` attestations also bind `scope.graphEngine`.

Adopt T2 verification via [examples/workflows/use-aitest-verify.yml](./examples/workflows/use-aitest-verify.yml):

```yaml
jobs:
  aitest-t2-verdict:
    uses: seaworld008/ai-test-workbench/.github/workflows/aitest-verify.yml@v6.11.0
    permissions:
      id-token: write
      attestations: write
      contents: read
      security-events: write
    with:
      qa-dir: qa
      suite: impact
      node-version: '22'
      signer: github-attest # default; optional: cosign
```

Verify a T2 attestation bundle offline (fail-closed by default: missing signature, T1-only MAC, digest tampering, or workflow identity mismatch exits non-zero with `trustLevel <= T1`):

```bash
npx ai-test-workbench@6.11.0 attest verify \
  --file attestation.json \
  --bundle attestation.sigstore.json \
  --expect-repo owner/repo \
  --expect-workflow .github/workflows/aitest-verify.yml \
  --expect-ref refs/heads/main
```

> **Private Repository Signing Tradeoffs**: Default `signer: github-attest` uses GitHub Artifact Attestations (`actions/attest`), which requires **GitHub Enterprise Cloud** for private repositories. Optional `signer: cosign` uses public Sigstore keyless signing, publishing repository and workflow identity to the **public Rekor transparency log**; private repositories should assess that disclosure before opting in.

---

## 4. Quick Setup (MCP & CLI)

### First installation

**Without Node.js or npm**, download the installer for this release into the application repository. It provisions Node.js 24.24.0 LTS when needed, checks the official archive SHA-256, installs in the user directory, and prepares the browser, agents and graph tools. Supported architectures are x64 and ARM64. macOS/Linux require `sh`, `curl`, `tar` and a SHA-256 tool. Windows requires PowerShell, `curl.exe` and `tar.exe`.

On macOS or Linux:

```sh
curl -fL https://github.com/seaworld008/ai-test-workbench/releases/download/v6.11.0/install.sh -o install.sh
sh install.sh
sh install.sh run --target . --suite smoke --audit
```

In Windows PowerShell:

```powershell
curl.exe -fL https://github.com/seaworld008/ai-test-workbench/releases/download/v6.11.0/install.ps1 -o install.ps1
.\install.ps1
.\install.ps1 run --target . --suite smoke --audit
```

With Node.js 22.12+ and npm already installed, run:

```sh
npx --yes ai-test-workbench@6.11.0 setup --target .
npx --yes ai-test-workbench@6.11.0 run --target . --suite smoke --audit
```

Setup registers four local MCP servers and the three official Playwright Agents for Codex at the **project root**. Start Codex there and follow its project trust prompt. The QA subdirectory remains usable. Existing custom entries keep their values and appear in the setup result. The CLI can run UI tests independently. Smoke tests validate this workbench; application E2E requires application-specific cases and a test environment.

For a company proxy, set `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` in the installer process. Configure enterprise trust with `CURL_CA_BUNDLE` for curl and `NODE_EXTRA_CA_CERTS` for Node. The setup command accepts `--mirror-url <HTTPS directory>` or `--from-file <official archive>` for the graph engine. The native installers also accept `AITW_NODE_MIRROR` (the Node distribution base URL), `AITW_NODE_ARCHIVE` and `AITW_PACKAGE_TGZ`. npm uses its configured registry; `PLAYWRIGHT_DOWNLOAD_HOST` selects a browser mirror. Retry the same command after an interruption. Completed, verified installations are reused. On Linux use `setup --with-deps` for Chromium system libraries; package-manager privileges may be required.

### Requirements & Supply-Chain Security

- **Node.js**: `>= 22.12.0` (`24 LTS` or `26 LTS` recommended) on Windows PowerShell (`pwsh`), macOS, or Linux.
- **Zero Runtime Dependencies**: Root `package.json` carries zero runtime `dependencies`. Always invoke pinned `npx ai-test-workbench@6.11.0 <cmd>`, global short alias `aitw <cmd>` (`npm i -g ai-test-workbench@6.11.0`), or local source `node tools/aitest.mjs <cmd>`.
- **Optional Graph Sidecar Engine**: L0 zero-dep indexing works out of the box. For million-LOC symbol-level call-graph narrowing, a human installs the pinned sidecar via local CLI `mcp install-engine --engine codebase-memory-mcp` (supports offline `--from-file` / `--mirror-url` / `--expected-sha256`, `AITEST_DATA_DIR` migration, and `N-1` rollback; never auto-downloaded; `mcp engine-status` works targetlessly too).

### Register Native MCP Server (`stdio` / `/mcp` / `/sse`)

- **Claude Code**:
  ```bash
  claude mcp add ai-test-workbench -- npx --package=ai-test-workbench@6.11.0 ai-test-workbench mcp-serve --workspace-root /path/to/your-repo
  ```
- **Codex CLI** (`.codex/config.toml`):
  ```toml
  [mcp_servers.ai-test-workbench]
  command = "npx"
  args = ["--package=ai-test-workbench@6.11.0", "ai-test-workbench", "mcp-serve"]
  ```
- **Cursor / Windsurf / Antigravity / Gemini CLI** (`.mcp.json`):
  ```json
  {
    "mcpServers": {
      "ai-test-workbench": {
        "command": "npx",
        "args": ["--package=ai-test-workbench@6.11.0", "ai-test-workbench", "mcp-serve"]
      }
    }
  }
  ```
- **Streamable HTTP (`/mcp`) & Legacy SSE (`/sse`)**:
  ```bash
  npx ai-test-workbench@6.11.0 mcp-serve --transport http --port 3847 --target /path/to/your-repo --workspace-root /path/to/your-repo
  ```

For a first session, tell your agent: "Call `aitest_bootstrap` to initialize this repo, then `aitest_map_sync` to build the map, and read `aitest://project/{target}/onboarding` to explain what this system does." More first-time prompts are in the [AI Agent Quickstart](./docs/ai-agent-quickstart.en.md).

### CLI Workflows by Scenario

```bash
# 1. Readiness check and initialization (including template / graph-engine pin checks)
npx ai-test-workbench@6.11.0 doctor
npx ai-test-workbench@6.11.0 init --name my-app --target "/path/to/your-repo" --loop codex
npx ai-test-workbench@6.11.0 upgrade --target "/path/to/your-repo" --scope engines --dry-run

# 2. Understand the system: session capture -> read-only exploration -> build the code/feature/data/impact maps
npx ai-test-workbench@6.11.0 auth-login --target "/path/to/your-repo" --base-url https://staging.example.internal
npx ai-test-workbench@6.11.0 explore --target "/path/to/your-repo" --base-url https://staging.example.internal --max-pages 30
# Require live browser properties to hold for the observed pages
aitw explore --target /path/to/repo --base-url http://127.0.0.1:3000 --check-properties --json
# Replay the saved observations offline and minimize the first HTTP failure
aitw explore --target /path/to/repo --replay-trace <snapshotId> --minimize-property noDocumentHttpErrors --json
npx ai-test-workbench@6.11.0 map --target "/path/to/your-repo" --engine auto --schema ./schema-snapshot.json --semantic-rules ./semantic-rules.json

# 3. Ask the system: symbol search, business data questions, pre-change blast radius
npx ai-test-workbench@6.11.0 map --target "/path/to/your-repo" --query OrderController
npx ai-test-workbench@6.11.0 map --target "/path/to/your-repo" --ask "active schools in the last 30 days"
npx ai-test-workbench@6.11.0 map --target "/path/to/your-repo" --blast teach_apply_order

# 4. Trustworthy verification: precise test selection, perf SLOs, dual-target parity, memory distiller, one-call verdict
npx ai-test-workbench@6.11.0 impact --target "/path/to/your-repo" --base origin/main
npx ai-test-workbench@6.11.0 perf --target "/path/to/your-repo" --concurrency 4 --iterations 12 --enforce-budget
npx ai-test-workbench@6.11.0 parity --target "/path/to/your-repo" --baseline-url http://127.0.0.1:4100 --candidate-url http://127.0.0.1:4200 --privacy-mode shape-only
npx ai-test-workbench@6.11.0 learn --target "/path/to/your-repo" --action distill --json
npx ai-test-workbench@6.11.0 verify-change --target "/path/to/your-repo" --base origin/main

# 5. 8-pillar pinned MCP hub and optional graph sidecar
npx ai-test-workbench@6.11.0 mcp add --target "/path/to/your-repo" --profile full-link && npx ai-test-workbench@6.11.0 mcp doctor --target "/path/to/your-repo" --lock
npx ai-test-workbench@6.11.0 mcp install-engine --target "/path/to/your-repo" --engine codebase-memory-mcp
npx ai-test-workbench@6.11.0 mcp engine-status
```

### Official MCP & External Graph Sidecar Conformance

- Rationale and re-evaluation triggers live in [ADR-0001](./docs/adr/0001-mcp-protocol-stack-and-zero-dep-kernel.en.md) and [ADR-0007](./docs/adr/0007-external-code-graph-engine.en.md).
- Isolated under `conformance/` (excluded from the npm tarball, enforced by CI):
  - **`@modelcontextprotocol/conformance@0.1.16`** (Streamable HTTP `/mcp`, `active` suite — 30 scenarios): `8/8` protocol-level scenarios pass; `22` inapplicable/deferred scenarios are recorded in [`conformance/expected-failures.json`](./conformance/expected-failures.json) with `0` unlisted failures.
  - **`@modelcontextprotocol/sdk@1.32.3` Reference `Client`** (`5/5` suites pass): covers `stdio`, Streamable HTTP (`/mcp`), and Legacy SSE (`/sse` + `/messages`), verifying `2024-11-05`..`2025-11-25` version negotiation, exact 17 canonical tools with valid JSON Schemas, `structuredContent`, `notifications/progress`, and `AbortController` cancellation.
  - **`conformance/graph-engine/`** (`8/8` live pass): verifies `DeusData/codebase-memory-mcp@0.13.0` against a CJK-path multi-repo fixture covering `Controller → Service → ServiceImpl → Mapper/XML + Feign` chains with byte-identical repeatability.

Reproduce the full repository gate locally (zero external servers):

```bash
git clone https://github.com/seaworld008/ai-test-workbench.git
cd ai-test-workbench
npm ci && (cd templates/playwright-qa && npm ci && npx playwright install chromium)
npm run check:vendor && npm run lint:docs && npm run typecheck && npm test && npm run smoke && npm run demo:verify && npm run bench
```

---

## 5. v6.11 Layered Architecture & Graph Fusion

`v6.11` builds on the acyclic four-layer, zero-runtime-dependency core with **CodeMap v5.2** (L0 polyglot full-stack extractors + L1 decoupled pinned `codebase-memory-mcp@0.13.0` sidecar + L2 anti-corruption fusion), **Data Atlas v1**, **Feature Map v1 / Metrics Cookbook v1 / Map Evolution v1**, **Diff-Impact v3.1**, an **8-Pillar MCP Hub**, and governance-sealed `.aitest/mcp.lock` / `.aitest/engine-manifest.json`, keeping every `src/**/*.mjs <= 450` LOC (see [ARCHITECTURE.en.md](./ARCHITECTURE.en.md), [ADR-0007](./docs/adr/0007-external-code-graph-engine.en.md), [ADR-0008](./docs/adr/0008-living-data-atlas-and-semantic-layer.en.md), and [ADR-0009](./docs/adr/0009-feature-map-metrics-cookbook-and-blast-radius.en.md)):

```mermaid
flowchart TB
    L4["Layer 4: Protocol & CLI — src/cli/ (CommandResult v2) · src/mcp/ (17 canonical tools + 17 read-only resources + 7 prompts + framed IPC)"]
    L3["Layer 3: App Facade & Domains — src/app/ · codemap v5.2 (L0/L1/L2 + Data Atlas + Feature Map + Data Flow + Metrics Cookbook + Blast Radius + Evolution) · impact v3.1 · parity · memory · verdict · mcp-hub (8 pillars)"]
    L2["Layer 2: Authoritative Kernel SSoT — src/kernel/ (target-guard · schema-validator · diff-oracle · gate/ SymbolTable + G101..G118 + mcp.lock/engine-manifest lock)"]
    L1["Layer 1: Zero-Dep Core Leaves — src/core/ (version · outcome · config · stream-sse · redact v3 · glob · proc) · src/types/*.d.ts"]
    CBM["Optional L1 Pinned Sidecar (Out-of-Workspace Short Path) — DeusData/codebase-memory-mcp@0.13.0 (SHA-256 + --ui=false)"]
    TPL["Scaffold Distribution Mirror (one-way) — templates/playwright-qa/support/ (@generated + sha256 stamp)"]

    L4 --> L3 --> L2 --> L1
    L4 --> L2
    L3 -. "SPI + env scrub + metadata sanitization" .-> CBM
    L2 -. "npm run sync:vendor (CI byte-parity enforced)" .-> TPL
```

---

## 6. MCP Tools Matrix (Auto-Generated) & CLI-Only Commands

The table below is auto-generated from `src/mcp/registry.mjs` by `scripts/generate-docs.mjs` and verified for drift by `npm run lint:docs`:

<!-- BEGIN:GENERATED_MCP_TOOLS lang="en" -->
| Tool Name | Category | Read-Only Hint | Responsibility |
|---|---|---|---|
| `aitest_doctor` | Discovery & Setup | Yes | Environment, Browser & Gate Kernel Readiness Check |
| `aitest_init` | Discovery & Setup | No | Initialize Isolated QA Workspace & Governance Lock |
| `aitest_bootstrap` | Discovery & Setup | No | Zero-to-One Autonomous Loopback Bootstrapper |
| `aitest_explore` | Discovery & Setup | No | Zero-to-One Default-Deny Read-Only Explorer |
| `aitest_map_sync` | Discovery & Setup | No | Sync Convergent Living Code Map v5 |
| `aitest_mcp_hub` | Discovery & Setup | No | Manage Pinned 8-Pillar MCP Presets & Supply-Chain Doctor |
| `aitest_skill_install` | Discovery & Setup | No | Install Portable Agent Skill into Project |
| `aitest_verify_change` | Verification & Gates | No | One-Call Agent Change Verification & Attested Verdict |
| `aitest_impact` | Verification & Gates | Yes | Compute Dependency-Graph Diff-Impact Scope (v2) |
| `aitest_run` | Verification & Gates | No | Execute Ledger-Bound Deterministic Playwright Suite |
| `aitest_audit` | Verification & Gates | Yes | Run 4-Layer Fail-Closed Anti-Fake-Green Quality Gate |
| `aitest_diagnose` | Verification & Gates | No | Generate Redacted Evidence-First A/B/C/D Diagnostics Report |
| `aitest_perf` | Verification & Gates | No | Run PerformanceObserver Web Vitals & Read-Only API SLO Benchmark |
| `aitest_report` | Verification & Gates | Yes | Query Reports Index, Flaky Telemetry, Traceability & Lessons |
| `aitest_parity` | Verification & Gates | No | Run Dual-Target 5-Checkpoint Differential Parity Oracle |
| `aitest_heal` | Stateful Control | No | Stateful A/B/C/D Heal Governance State Machine (begin \| attempt \| conclude \| discard) |
| `aitest_job` | Stateful Control | No | Inspect, Await, or Cancel Async Background MCP Jobs (status \| result \| cancel) |

> Auto-generated from `src/mcp/registry.mjs` (`17` canonical tools; `governance approve` is human-CLI-only and never registered; 8 legacy v5/v6.1 tool names remain as deprecated forwarding aliases in `v6.x`, see `docs/upgrade.en.md`).
<!-- END:GENERATED_MCP_TOOLS -->

**Read-only resources** (`aitest://project/{target}/<name>`): `system-map` · `code-map` · `graph-summary` · `data-atlas` · `data-atlas-json` · `onboarding` · `feature-map` · `feature-map-json` · `metrics-cookbook` · `metrics-cookbook-json` · `map-changelog` · `system-overview` · `diagnostics` · `perf-summary` · `verdict-summary` · `parity-summary` · `parity-report`. There are 7 **prompts**, including `understand-business-and-data` and `assess-change-risk`.

The following privileged or interactive commands are **local CLI only and never registered as MCP tools**:

| CLI Command | Responsibility & Security Boundary |
|---|---|
| `governance status \| verify \| approve --by <human>` | Inspect or human-approve `.aitest/governance.lock` (sealing `.aitest/mcp.lock` and `.aitest/engine-manifest.json`; blocks MCP subprocesses and bot approvers) |
| `mcp install-engine --engine codebase-memory-mcp` | Human-CLI installer for pinned local graph sidecars (verifies 6-platform SHA-256, blocks Zip-Slip, supports offline `--from-file` / `--mirror-url` / `--expected-sha256` & `N-1` rollback) |
| `attest verify --file <attestation.json>` | Offline zero-dep verification of in-toto Statement v1, SHA-256 bindings, `scope.graphEngine`, and Sigstore T2 issuer identity |
| `auth-login [--cdp-url <http://127.0.0.1:9222>]` | Headed human login capture for OTP / SSO / QR flows (never bypasses CAPTCHAs), stored at `0o600` |
| `upgrade [--scope engines\|all] [--dry-run] [--force]` | Three-way hash-safe upgrade via `.aitest/template-manifest.json` and graph-engine pin check (never auto-resigns `governance.lock`) |
| `update-agents` | SHA-256 manifest-protected update of official Playwright Test Agents definitions |

---

## 7. Documentation & Architecture Decision Records (ADRs)

| Topic | Simplified Chinese (Default) | English |
|---|---|---|
| **Upgrade & Migration Guide (v5 → v6.11)** | [docs/upgrade.md](./docs/upgrade.md) | [docs/upgrade.en.md](./docs/upgrade.en.md) |
| **Governance & 4-Layer Gate Kernel** | [docs/governance.md](./docs/governance.md) | [docs/governance.en.md](./docs/governance.en.md) |
| **v6 Refactor Assessment & Benchmarks** | [v6-refactor-assessment.md](./docs/review/v6-refactor-assessment.md) · [v6 Holdout (ZH)](./bench/real-world/results/SUMMARY-v6-holdout.md) · [Pilot (ZH)](./bench/real-world/results/SUMMARY.md) · [Pre-Reg (ZH)](./bench/real-world/PREREGISTRATION.md) | [v6-refactor-assessment.en.md](./docs/review/v6-refactor-assessment.en.md) · [v6 Holdout Summary](./bench/real-world/results/SUMMARY-v6-holdout.en.md) · [Pilot Summary](./bench/real-world/results/SUMMARY.en.md) · [Pre-Registration](./bench/real-world/PREREGISTRATION.en.md) |
| **Architecture Decision Records (ADR-0001..0009)** | [ADR-0001](./docs/adr/0001-mcp-protocol-stack-and-zero-dep-kernel.md) · [ADR-0002](./docs/adr/0002-kernel-ssot-vendor-mirror-and-upgrade.md) · [ADR-0003](./docs/adr/0003-strict-checkjs-type-safety.md) · [ADR-0004](./docs/adr/0004-pluggable-ast-gate-and-fp-governance.md) · [ADR-0005](./docs/adr/0005-mcp-surface-outcome-and-config.md) · [ADR-0006](./docs/adr/0006-differential-parity-oracle-and-shape-fingerprints.md) · [ADR-0007](./docs/adr/0007-external-code-graph-engine.md) · [ADR-0008](./docs/adr/0008-living-data-atlas-and-semantic-layer.md) · [ADR-0009](./docs/adr/0009-feature-map-metrics-cookbook-and-blast-radius.md) | [ADR-0001 Zero-Dep MCP](./docs/adr/0001-mcp-protocol-stack-and-zero-dep-kernel.en.md) · [ADR-0002 Kernel SSoT & Upgrade](./docs/adr/0002-kernel-ssot-vendor-mirror-and-upgrade.en.md) · [ADR-0003 Strict checkJs](./docs/adr/0003-strict-checkjs-type-safety.en.md) · [ADR-0004 AST Gate & FPR](./docs/adr/0004-pluggable-ast-gate-and-fp-governance.en.md) · [ADR-0005 MCP/Outcome/Config](./docs/adr/0005-mcp-surface-outcome-and-config.en.md) · [ADR-0006 Differential Parity Oracle](./docs/adr/0006-differential-parity-oracle-and-shape-fingerprints.en.md) · [ADR-0007 Graph Sidecar & Diff-Impact v3](./docs/adr/0007-external-code-graph-engine.en.md) · [ADR-0008 Living Data & Semantic Atlas](./docs/adr/0008-living-data-atlas-and-semantic-layer.en.md) · [ADR-0009 Feature Map / Cookbook / Blast Radius](./docs/adr/0009-feature-map-metrics-cookbook-and-blast-radius.en.md) |
| **AI Agent Onboarding & Protocol** | [quickstart](./docs/ai-agent-quickstart.md) · [AGENTS.md](./AGENTS.md) · [CLAUDE.md](./CLAUDE.md) · [MCP Protocol (ZH)](./skills/ai-test-workbench/references/mcp-server-protocol.md) · [llms.txt](./llms.txt) | [quickstart.en](./docs/ai-agent-quickstart.en.md) · [AGENTS.en.md](./AGENTS.en.md) · [MCP Protocol](./skills/ai-test-workbench/references/mcp-server-protocol.en.md) |
| **Architecture, Versions & History** | [ARCHITECTURE.md](./ARCHITECTURE.md) · [VERSION.md](./VERSION.md) · [v5 Historical Scorecard](./docs/history/v5-verification-scorecard.md) · [Agentic Design (ZH)](./bench/agentic/DESIGN.md) | [ARCHITECTURE.en.md](./ARCHITECTURE.en.md) · [VERSION.en.md](./VERSION.en.md) · [v5 Historical Scorecard (EN)](./docs/history/v5-verification-scorecard.en.md) · [Agentic Design](./bench/agentic/DESIGN.en.md) |
| **Adapter / Security / Troubleshooting / Demo / Community** | [adapter](./docs/project-adapter.md) · [security](./docs/security.md) · [troubleshooting](./docs/troubleshooting.md) · [demo](./examples/demo-webapp/README.md) · [CONTRIBUTING](./CONTRIBUTING.md) · [SECURITY](./SECURITY.md) | [adapter.en](./docs/project-adapter.en.md) · [security.en](./docs/security.en.md) · [troubleshooting.en](./docs/troubleshooting.en.md) · [demo.en](./examples/demo-webapp/README.en.md) · [CONTRIBUTING.en](./CONTRIBUTING.en.md) · [SECURITY.en](./SECURITY.en.md) |

---

## 8. Verification Scope & License

Always keep **Local Workbench Verified (`local-workbench`)** strictly distinct from **Business E2E Verified (`business-e2e`)**. Automated `@axe-core/playwright` scans detect machine-checkable WCAG 2.0/2.1/2.2 A/AA issues and do not constitute full accessibility compliance certification.

Licensed under the [MIT License](./LICENSE). Stars, issues, and discussion are welcome: [github.com/seaworld008/ai-test-workbench](https://github.com/seaworld008/ai-test-workbench).
