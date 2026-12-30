// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { readRecord } from './checkpoint.mjs';
import { summarizePlaywrightResults } from '../core/playwright-results.mjs';
import { loadAndValidateAitestConfigFile } from '../core/config.mjs';
import { verifyLedgerBindingInQaDir } from '../kernel/gate/ledger-verify.mjs';
import { computeWorkspaceInputHash, sha256Hex } from '../kernel/gate/workspace-hash.mjs';
import { canonicalFsPath, resolveGitHeadSha } from '../kernel/gate/git-utils.mjs';

/** Read only the most recent run. An isolated trial, an unsigned report and a stale
 * result may inform diagnostics but must never become evidence of execution here.
 * @param {string} qaDir @param {string} host @param {string} [expectedRunId] */
export function currentExecution(qaDir, host, expectedRunId) {
  const results = path.join(qaDir, 'reports', 'results.json');
  const runs = path.join(qaDir, '.aitest', 'runs');
  const latest = readRecord(path.join(runs, 'latest.json'));
  const runId = latest?.runId;
  if (typeof runId !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(runId) || runId.endsWith('.') ||
      (expectedRunId !== undefined && runId !== expectedRunId)) return null;
  try {
    const manifestPath = path.join(runs, runId, 'manifest.json');
    const text = fs.readFileSync(manifestPath,'utf8');
    const manifest = JSON.parse(text);
    if (manifest.runId !== runId || !manifest.finishedAt || typeof manifest.repoDir !== 'string' ||
        canonicalFsPath(manifest.repoDir) !== canonicalFsPath(host)) return null;
    const raw = fs.readFileSync(results, 'utf8');
    const data = JSON.parse(raw);
    if (data.config?.metadata?.runId !== runId || manifest.gitSha !== resolveGitHeadSha(host)) return null;
    const bound = verifyLedgerBindingInQaDir(qaDir, results, data, {
      expectedRunId: runId, requireLedger: true, requireT1Mac: true, currentWorktreeHash: computeWorkspaceInputHash(qaDir,host),
    });
    if (!bound.ok || bound.trustTier !== 'T1' || bound.runId !== runId || bound.resultsDigest !== 'sha256:' + sha256Hex(raw) ||
        fs.readFileSync(manifestPath, 'utf8') !== text || readRecord(path.join(runs, 'latest.json'))?.runId !== runId) return null;
    const {counts,tests} = summarizePlaywrightResults(data);
    if (!manifest.counts || manifest.counts.executed !== counts.executed) return null;
    // Pre-6.10 ledgers did not sign scope. Never derive it from the current URL or a report.
    const scope = ['local-workbench','business-e2e'].includes(manifest.acceptanceScope) ? manifest.acceptanceScope : 'unknown';
    return {tests, counts, scope, runId, data};
  } catch { return null; }
}

/** Only attribute executions to source roots included by computeWorkspaceInputHash.
 * @param {string} qa @param {string} host @param {string[]} repos */
function coversSources(qa, host, repos) {
  if (!repos.length) return true;
  const names = loadAndValidateAitestConfigFile(qa).config?.sourceRepos || [];
  const roots = new Set([canonicalFsPath(host)]);
  for (const name of names) {
    const repo = path.resolve(host, name);
    const candidate = fs.existsSync(repo) ? repo : path.resolve(qa, name);
    if (fs.existsSync(candidate)) roots.add(canonicalFsPath(candidate));
  }
  // Resolve both sides exactly as the workspace digest does (including Windows 8.3 names).
  return repos.every(repo => roots.has(canonicalFsPath(repo)));
}

/** Count current, signed run evidence separately from static spec links.
 * @param {string} qaDir @param {any} cm @param {any[]} specIndex
 * @param {(raw:any)=>void} [onVerifiedReport] Consume the verified bytes without reopening the report.
 * @param {string} [host] Runner target, including when QA is more than one directory below it. */
export function getExecutionSummary(qaDir, cm, specIndex, onVerifiedReport, host=path.dirname(qaDir)) {
  const scaffold = new Set(specIndex.filter(s => s.scaffold).map(s => s.specFile));
  const indexed = new Set(specIndex.map(s => s.specFile));
  const base = { businessExecuted: 0, businessPassed: 0, businessFailed: 0, businessFlaky: 0,
    scaffoldSpecs: scaffold.size, linkedRoutes: cm?.coverage?.coveredRoutes || 0,
    executed: 0, passed: 0, scaffoldExecuted: 0, scope: 'unknown', runId: /** @type {string|null} */(null),
    binding: 'missing', specFiles: indexed.size, verified: false };
  if (!fs.existsSync(path.join(qaDir, 'reports/results.json'))) return base;
  const run = currentExecution(qaDir, host);
  if (!run) return {...base, binding:'unverified'};
  if (!coversSources(qaDir, host, cm?.meta?.sourceRepos || [])) return {...base, binding:'different-sources'};
  const summary = {...base, scope:run.scope, runId:run.runId, verified:true, binding:'current'};
  for (const t of run.tests) {
    if (!['expected','unexpected','flaky'].includes(t.status) ||
        !t.results?.some(r => r.status && r.status !== 'skipped')) continue;
    const file = 'tests/' + t.file.replace(/^\.\//, '').replace(/^tests\//, '');
    const passed = t.status === 'expected' && t.results.at(-1)?.status === 'passed';
    summary.executed++;
    if (passed) summary.passed++;
    if (t.tags.includes('@scaffold') || scaffold.has(file)) { summary.scaffoldExecuted++; continue; }
    if (run.scope !== 'business-e2e' || !indexed.has(file) || /^tests\/(?:smoke\/|seed\.|api\/health\.spec\.)/.test(file) ||
        ['seed','setup','smoke'].includes(t.projectName)) continue;
    summary.businessExecuted++;
    if (passed) summary.businessPassed++;
    else if (t.status === 'flaky') summary.businessFlaky++;
    else summary.businessFailed++;
  }
  onVerifiedReport?.(run.data);
  return summary;
}
