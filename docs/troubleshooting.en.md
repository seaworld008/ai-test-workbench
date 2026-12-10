# Troubleshooting Guide

> [简体中文 (默认)](./troubleshooting.md) · [English README](../README.en.md)

| Symptom | First Check | Resolution Principle |
|---|---|---|
| `doctor` reports `ENGINE_VERSION_MISMATCH` | Compare the selected binary path and its reported version with the pin | If `AITEST_CBM_BIN` selected the binary, unset or update it. Run `aitw mcp install-engine --engine codebase-memory-mcp` locally and rerun conformance. |
| Browser missing or fails to launch | `cd qa && npx playwright --version`, `npx playwright install chromium` | Keep `@playwright/test` and Chromium cache matched |
| Windows `.cmd` `spawn EINVAL` | `node -v`, `npx ai-test-workbench@6.9.12 doctor` | CLI invokes JS entrypoints via `process.execPath` with `shell: false` |
| Windows Defender / EDR blocks `codebase-memory-mcp.exe` or NTFS ancestor ACL fails | `npx ai-test-workbench@6.9.12 mcp engine-status`, `npx ai-test-workbench@6.9.12 doctor` | Binary resides under `%LOCALAPPDATA%\aitw\bin\cbm\<ver>\` (never `.aitest/`); allowlist per policy; untrusted ancestor ACEs auto-fallback to owner-only `icacls`-hardened `%SystemDrive%\aitw-{rt,cbm}` (or migrate via `AITEST_DATA_DIR` / `AITEST_CBM_BIN_DIR` / `AITEST_CBM_RUNTIME_DIR` / `AITEST_CBM_CACHE_DIR`) |
| WSL vs Windows browser mismatch | `which node` vs `where.exe node` | Maintain separate caches per OS environment |
| `init` conflict exit `2` | Existing non-Playwright files in `<repo>/qa` | Pass `--qa-dir e2e-qa` |
| `update-agents` exit `2` (`CONFLICT`) | `*.aitest-new` & `agents-manifest.json` | Review/merge manually or pass `--force` |
| Online `e2e`/`api` Config Error | `qa/.env` `TEST_BASE_URL` & `TEST_ALLOWED_HOSTS` | Configure allowlisted staging URL or run `--suite smoke` |
| MCP HTTP `403` / `401` | `Origin` header / Bearer token | Set `AITEST_MCP_ALLOWED_ORIGINS` or pass `--auth-token` |
| Custom helper ESLint `expect-expect` | `qa/aitest.config.json` `assertFunctionNames` | Prefix `expect*`/`assert*`/`verify*` or register in config |
| Jenkins Docker mismatch | `Jenkinsfile` image tag vs `package-lock.json` | Match `mcr.microsoft.com/playwright:v<exact>-noble` |
| `gh attestation verify` fails with 404 / no attestation found | Whether `--predicate-type` was passed | T2 verdicts use a custom predicate type; pass `--predicate-type https://github.com/seaworld008/ai-test-workbench/verdict/v1` (omitting it queries the default SLSA type and returns 404) |
| `TEST_STRICT_READONLY=1` blocks idempotent write requests | `TEST_SAFE_WRITE_PATHS` in `qa/.env` | Under strict read-only mode, idempotent POST endpoints with no business side effects (such as locale switching) must be explicitly added to the comma-separated `TEST_SAFE_WRITE_PATHS` allowlist |
| `auth-login --cdp-url` returns `CDP_UNREACHABLE` | Whether Chrome was launched with `--remote-debugging-port=9222` and a separate `--user-data-dir` | To attach to an active browser session over CDP, launch Chrome with an explicit debug port and isolated profile dir; otherwise use interactive `auth-login` |
| Running `npx ai-test-workbench@6.9.12` inside the workbench source repo directory | Whether CWD is the `ai-test-workbench` repository itself | Inside the workbench source repository run `node tools/aitest.mjs <cmd>`; use `npx ai-test-workbench@6.9.12 <cmd>` in external project repositories |
