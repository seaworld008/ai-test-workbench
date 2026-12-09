# Zero-to-One System Exploration Protocol (0 → 1 Atlas Before Testing)

> [简体中文 (默认)](./zero-to-one-exploration.md) · [SKILL.md](../SKILL.md)

Follow this 4-stage workflow whenever onboarding a complex or multi-tenant web/SaaS application:

## Stage 1: Authenticate Safely (`auth-login` or Dedicated QA Credentials)
- Never bypass CAPTCHAs or SMS gates; use `npx ai-test-workbench@6.9.7 auth-login` to persist `playwright/.auth/user.json` and `session.json`.

## Stage 2: Read-Only 0 → 1 Exploration (`npx ai-test-workbench@6.9.7 explore` / `aitest_explore`)

The live crawl records `browserProperties` in CLI/MCP results and in `reports/system-topology.json`. For each property, the findings report shows the violation count and first observed event, with a bounded pathname and the HTTP status when applicable. HTTP checks cover main-frame document responses. JavaScript checks cover uncaught page errors throughout the observed session. The default command reports findings and exits normally. Set `--check-properties` (MCP `checkProperties: true`) for exit 0 on a clean observed sample, 1 on a witnessed violation, or 2 when live evidence is insufficient. Imported snapshots, empty samples and failed navigations cannot yield a clean check. The check follows the existing read-only interactions. Property design draws on [Bombadil](https://github.com/antithesishq/bombadil/blob/447f5c0cd0edaa4ec8a05aaee0fb8206a203c6b9/lib/bombadil/src/specification/browser/defaults/properties.ts).

- Blocks all `DELETE`/`PUT`/`PATCH` and mutating `POST` paths (`create/add/save/update/delete/import/pay/sms/approve/submit`).
- Triggers only read-only UI controls; inspects navbars/drawers/store state for **Tenant / Organization / Workspace switchers** (`Platform` vs `Tenant/Workspace`).
- Redacts tokens/PII query params and generates `reports/system-topology.json`, `specs/system-overview.md`, and Living Code Map `knowledge/SYSTEM_MAP.md`.

## Stage 3: Deep Functional Plan (`specs/*.md`)
- Cover search + 0-row empty boundaries + reset, pagination consistency, multi-tab business views, read-only detail navigation, and cross-tenant isolation.

## Stage 4: Deterministic Generation & 4-Layer Anti-Fake-Green Audit
- Keep loop helpers inside `tests/fixtures/` so specs comply with `no-conditional-in-test`; run `npx ai-test-workbench@6.9.7 run --suite all --audit` and `npx ai-test-workbench@6.9.7 audit --check-specs --require-e2e`.
