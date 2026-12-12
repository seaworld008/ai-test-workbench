# Autonomous testing with an agent

[简体中文](./autonomy.md) · [Home](../README.en.md)

Run from a trusted application checkout. An empty workspace needs npm and Chromium. Existing QA tests and policies stay in place. Only run on non-production applications you trust, as application startup and test code run locally.

```sh
npx --yes ai-test-workbench@6.9.13 auto run --target . --base-url http://127.0.0.1:3000 --json
aitw auto start --target .
aitw auto status --target . --json
aitw auto stop --target .
aitw auto resume --target .
```

## Operating the controller

- `run` performs a single cycle. `--full` requests the full suite. `start` launches an independent process and debounces edits. `stop` requests cancellation and cleanup. `resume` starts another cycle from the recorded state, revalidating inputs and live observations and preserving tests and learning. Restart the worker after an OS reboot.
- Call `aitest_verify_change(target=".", autonomous=true)` over MCP. Set `continuous=true` to outlive the session. Use the same `target` and returned `jobId` with `aitest_job(action="status"|"result"|"cancel")` to manage persistent work and check cleanup.
- The host can pass `plan: {"priority":[0],"strategy":"full"}` using IDs from `data.actions`. Strategies are `impact`, `full` and `explore`. The planner can prioritize tests and expand scope. The verifier owns the verdict.
- Configure `AITEST_AI_BASE_URL` with the versioned base of a compatible endpoint, `AITEST_AI_MODEL` and optionally `AITEST_AI_API_KEY`. Use loopback or HTTPS. JSON Schema is the default. Set `AITEST_AI_FORMAT=text` for JSON text only. The planner sends numbered actions, risk, test types and counts. Inspect `data.ai.mode` to distinguish model, host and deterministic runs. Invalid outputs and unavailable models preserve deterministic verification.
- The nightly fixture runs at 18:00 UTC. The [caller workflow](../examples/workflows/autonomous.yml) keeps model secrets out of pull requests. Provide a live service or a supported loopback startup command.

## Evidence and maps

`qa/knowledge/autonomy.json` connects pages, portals, observed operations, field changes, tests and gaps. `map --blast` explains method matches, related data and ambiguity. Stale selection refreshes once before falling back to full regression. Read-only queries preserve files. `knowledge/previous/` holds the previous complete generation.

Discovery creates up to 40 navigation and same-origin GET shape checks per cycle. Generated tests go through type checking, lint and a separate trial. Domain amounts, permissions and side effects still need contracts or application-specific tests. Button labels never prove a successful write. Inspect `coverageGaps` and `blockerKind` for missing authentication or other prerequisites. Checkpoints, reports and ranking evaluations live in `.aitest/jobs/autonomy/`. Merge-grade evidence requires independently verified T2 signatures.

## Data and isolation

- Use an existing read-only database role. Set `AITEST_PG_SERVICE` for PostgreSQL or `AITEST_MYSQL_LOGIN_PATH` and `AITEST_MYSQL_DATABASE` for MySQL. Installed `psql` or `mysql` clients collect metadata only, capped at 50000 catalog records. Source, migrations and snapshots work offline.
- Writes require an enabled project policy, `TEST_ALLOW_MUTATION=1` and a trusted `AITEST_SANDBOX_URL`. The manager receives `PUT leases/{uuid}` with optional `AITEST_SANDBOX_TOKEN` authentication. Return the same `id`, a distinct allowed `baseURL`, `isolated:true`, `cleanup:true`, `production:false` and `externalEffects:false`. Project fixtures and `@mutation` tests own application data. Cleanup performs `DELETE` followed by `GET` expecting 404, including recovery after interruption. Unconfirmed cleanup blocks the cycle.
- Class A permits narrow locator repairs followed by verification and rollback. B retries environmental checks, C preserves failures and defect records, D retains unresolved evidence. Learning changes ranking only. Assertions, waivers and protected policies remain independent.
