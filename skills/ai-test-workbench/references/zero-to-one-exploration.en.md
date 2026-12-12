# Zero-to-One System Exploration Protocol (0 → 1 Atlas Before Testing)

> [简体中文 (默认)](./zero-to-one-exploration.md) · [SKILL.md](../SKILL.md)

Follow this 4-stage workflow whenever onboarding a complex or multi-tenant web/SaaS application:

## Stage 1: Authenticate Safely (`auth-login` or Dedicated QA Credentials)
- Never bypass CAPTCHAs or SMS gates; use `npx ai-test-workbench@6.9.13 auth-login` to persist `playwright/.auth/user.json` and `session.json`.

## Stage 2: Read-Only 0 → 1 Exploration (`npx ai-test-workbench@6.9.13 explore` / `aitest_explore`)

The live crawl records `browserProperties` in CLI/MCP results and in `reports/system-topology.json`. For each property, the findings report shows the violation count and first observed event, with a bounded pathname and the HTTP status when applicable. HTTP checks cover main-frame document responses. JavaScript checks cover uncaught page errors throughout the observed session. The default command reports findings and exits normally. Set `--check-properties` (MCP `checkProperties: true`) for exit 0 on a clean observed sample, 1 on a witnessed violation, or 2 when live evidence is insufficient. Imported snapshots, empty samples and failed navigations cannot yield a clean check. Each sampled route must also end on the requested path (trailing slash and query ignored, hash route matched). An SPA that rewrites the URL to `/login`, `/404` or `#/login` with HTTP 200 is inconclusive and exits 2; the primary portal root may only redirect to a page that is not a login or error page (for example `/dashboard`). `browserProperties.inconclusiveReasons` lists the cause (`imported-snapshot`, `no-document-response`, `no-sampled-pages`, `navigation-failed`, `target-not-reached`), and `browserProperties.arrival` shows the first expected and actual path that did not match. In CI such as Jenkins, the non-zero exit of `--check-properties` stops a green result recorded on a login or error page. The check follows the existing read-only interactions. Property design draws on [Bombadil](https://github.com/antithesishq/bombadil/blob/447f5c0cd0edaa4ec8a05aaee0fb8206a203c6b9/lib/bombadil/src/specification/browser/defaults/properties.ts).

- Blocks all `DELETE`/`PUT`/`PATCH` and mutating `POST` paths (`create/add/save/update/delete/import/pay/sms/approve/submit`).
- Triggers only read-only UI controls; inspects navbars/drawers/store state for **Tenant / Organization / Workspace switchers** (`Platform` vs `Tenant/Workspace`).
- Redacts tokens/PII query params and generates `reports/system-topology.json`, `specs/system-overview.md`, and Living Code Map `knowledge/SYSTEM_MAP.md`.

### Topology imports and report retention

`--import-topology` treats external JSON as untrusted data. Only http(s) base URLs are accepted, with credentials, query and fragment removed. Routes must be same-origin paths. A `snapshotId` outside `[A-Za-z0-9_-]{1,80}` is replaced. All text is redacted, stripped of control characters and truncated, page and row counts are capped, and files are limited to 32 MB. Reports are written only under `qa/reports/`, `qa/specs/` and `qa/knowledge/`. `importDiagnostics` in `system-topology.json` records skipped pages and whether the snapshot ID was replaced.

The main reports (`system-topology.json`, `system-overview.md` and the findings report) are always written first. The failure trace, API schemas and Living Code Map sync are optional artifacts: a failed write is recorded in `artifactErrors` with a next action, and the property verdict and exit code are unchanged. `failureTraceInfo.saved: false` means offline replay is unavailable.

### Replay and minimize recorded failures

A completed live crawl with a property violation saves a trace in `qa/reports/explore-traces/`. Use the ID from the findings report or `failureTraceInfo.id`. Replay compares the original counts and first failure events against a fresh evaluation of the recorded observations. The trace contains event numbers, per-run route numbers, event kinds and HTTP status codes. Match an event number against the original report for its pathname.

```sh
aitw explore --target <repo> --replay-trace <snapshotId> --json
aitw explore --target <repo> --replay-trace <snapshotId> --minimize-property noUncaughtPageErrors --json
aitw explore --target <repo> --replay-trace <snapshotId>.noUncaughtPageErrors --json
```

MCP `aitest_explore` accepts `replayTrace` and `minimizeProperty`. Choose `noDocumentHttpErrors` or `noUncaughtPageErrors`. Both are single-event properties. The reduced file contains the first matching original event and is saved alongside the full trace. Use `--dry-run` to preview it. Exit 0 confirms a consistent offline replay. A new live run with `--check-properties` supplies a current browser verdict. An absent, corrupt or incomplete trace returns 2. Capture retains up to 512 events. Older snapshots and topology imports have no recorded failure trace. The design follows Bombadil’s selection of a named property and confirmation of reduced candidates. [Bombadil shrink](https://github.com/antithesishq/bombadil/blob/14751cd21ef3a3b545bba17e5db609db05bdda2a/lib/bombadil/src/shrink/mod.rs)

## Stage 3: Deep Functional Plan (`specs/*.md`)
- Cover search + 0-row empty boundaries + reset, pagination consistency, multi-tab business views, read-only detail navigation, and cross-tenant isolation.

## Stage 4: Deterministic Generation & 4-Layer Anti-Fake-Green Audit
- Keep loop helpers inside `tests/fixtures/` so specs comply with `no-conditional-in-test`; run `npx ai-test-workbench@6.9.13 run --suite all --audit` and `npx ai-test-workbench@6.9.13 audit --check-specs --require-e2e`.
