// @ts-check
import fs from 'node:fs';
import { stripVTControlCharacters as nodeStripVt } from 'node:util';
import { SCHEMA_VERSIONS } from './version.mjs';

/**
 * @import { CommandOutcome, CommandResult, ExitCode, GateOutcome } from '../types/outcome.d.ts'
 */

export const EXIT_CODES = Object.freeze({
  PASS: /** @type {ExitCode} */ (0),
  FAIL: /** @type {ExitCode} */ (1),
  BLOCKED: /** @type {ExitCode} */ (2),
  USAGE: /** @type {ExitCode} */ (64),
});

/**
 * Strips ANSI/VT terminal control escape sequences so summaries/reports stay clean plain text.
 * @param {string | null | undefined} input
 * @returns {string}
 */
export function stripVTControlCharacters(input) {
  return nodeStripVt(String(input ?? ''));
}

/**
 * Maps a unified verification/CLI outcome to its canonical process exit code:
 * - `pass`    -> `0`
 * - `fail`    -> `1`
 * - `blocked` -> `2` (fail-closed security / missing prerequisite / untrusted state)
 * - `usage`   -> `64` (`EX_USAGE`: invalid flags, unknown subcommand, missing mandatory CLI option)
 * @param {CommandOutcome | 'skipped' | string | null | undefined} outcome
 * @returns {ExitCode}
 */
export function outcomeToExitCode(outcome) {
  if (outcome === 'usage') return 64;
  if (outcome === 'blocked') return 2;
  if (outcome === 'pass') return 0;
  return 1;
}

/**
 * @param {ExitCode} exitCode
 * @returns {CommandOutcome}
 */
export function exitCodeToOutcome(exitCode) {
  if (exitCode === 0) return 'pass';
  if (exitCode === 2) return 'blocked';
  if (exitCode === 64) return 'usage';
  return 'fail';
}

/**
 * Combines multiple gate statuses using the fail-closed outcome lattice:
 * any `'blocked'` dominates -> `'blocked'`; else any `'fail'` -> `'fail'`; else `'pass'`.
 * @param {ReadonlyArray<GateOutcome | 'skipped' | null | undefined>} statuses
 * @param {boolean} [hasErrors]
 * @returns {GateOutcome}
 */
export function mergeOutcomes(statuses, hasErrors = false) {
  if (statuses.some((s) => s === 'blocked')) return 'blocked';
  if (hasErrors || statuses.some((s) => s === 'fail')) return 'fail';
  return 'pass';
}

/**
 * Returns whether the given environment dictionary indicates a CI execution environment.
 * @param {Record<string, string | undefined>} [env]
 * @returns {boolean}
 */
export function isCiEnvironment(env = process.env) {
  return (
    env.CI === 'true' ||
    env.CI === '1' ||
    env.GITHUB_ACTIONS === 'true' ||
    env.GITLAB_CI === 'true' ||
    env.BUILDKITE === 'true'
  );
}

/**
 * Constructs a standardized CLI/MCP v2 `CommandResult<T>` envelope.
 * @template {Record<string, any>} T
 * @param {{
 *   tool: string;
 *   outcome?: CommandOutcome;
 *   ok?: boolean;
 *   exitCode?: ExitCode | number;
 *   summary: string;
 *   recoverable?: boolean;
 *   blockerKind?: string | null;
 *   recoverySteps?: string[];
 *   data: T;
 *   nextRecommendedActions?: string[];
 * }} input
 * @returns {CommandResult<T>}
 */
export function buildCommandResult(input) {
  const rawCode =
    input.exitCode !== undefined
      ? input.exitCode
      : input.outcome !== undefined
        ? outcomeToExitCode(input.outcome)
        : input.ok
          ? 0
          : 1;
  /** @type {ExitCode} */
  const exitCode = rawCode === 0 || rawCode === 2 || rawCode === 64 ? rawCode : 1;
  const outcome = input.outcome || exitCodeToOutcome(exitCode);
  const ok = input.ok !== undefined ? input.ok : exitCode === 0;
  const recoverySteps = Array.isArray(input.recoverySteps) ? input.recoverySteps.map((s) => stripVTControlCharacters(s)) : [];
  const nextRecommendedActions = Array.isArray(input.nextRecommendedActions)
    ? input.nextRecommendedActions.map((s) => stripVTControlCharacters(s))
    : [...recoverySteps];

  return {
    schemaVersion: SCHEMA_VERSIONS.resultEnvelope,
    ok,
    exitCode,
    outcome,
    tool: input.tool,
    summary: stripVTControlCharacters(input.summary).trim() || `${input.tool} ${outcome}`,
    recoverable: input.recoverable ?? (exitCode !== 0 && outcome !== 'pass'),
    blockerKind: input.blockerKind ?? (exitCode === 64 ? 'USAGE_ERROR' : exitCode === 2 ? 'PREREQUISITE_OR_GATE_BLOCK' : null),
    recoverySteps,
    data: input.data,
    nextRecommendedActions,
  };
}

/**
 * Writes the framed v2 `CommandResult<T>` JSON envelope to `AITEST_RESULT_FILE` when launched under MCP Job Manager.
 * @param {CommandResult<any>} result
 * @param {NodeJS.ProcessEnv} [env]
 */
export function writeResultIpcFile(result, env = process.env) {
  const resultFile = env?.AITEST_RESULT_FILE;
  if (!resultFile || typeof resultFile !== 'string') return;
  try {
    fs.writeFileSync(resultFile, JSON.stringify(result) + '\n', 'utf8');
  } catch {
    // non-fatal if caller removed temp dir early
  }
}

/**
 * Emits a `CommandResult<T>` across framed IPC (`AITEST_RESULT_FILE`) and `--json` stdout.
 * Preserves top-level `data` keys on CLI `--json` output for backward compatibility while guaranteeing all v2 envelope fields win.
 * @param {CommandResult<any>} result
 * @param {{ asJson?: boolean, compatSpreadData?: boolean, compact?: boolean }} [options]
 * @returns {ExitCode}
 */
export function emitCommandResult(result, options = {}) {
  writeResultIpcFile(result);
  if (options.asJson) {
    const compat =
      options.compatSpreadData !== false && result.data && typeof result.data === 'object' && !Array.isArray(result.data)
        ? result.data
        : {};
    const out = { ...compat, ...result };
    console.log(JSON.stringify(out, null, options.compact?0:2));
  }
  return result.exitCode;
}
