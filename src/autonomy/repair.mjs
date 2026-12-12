// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { attemptHealRepair, beginHealSession, concludeHealSession } from '../heal.mjs';
import { isPathWithinRoot } from '../mcp/security.mjs';
import { flattenPlaywrightResults } from '../core/playwright-results.mjs';
import { replaceFile, readRecord } from '../codemap/checkpoint.mjs';

/** Preserve both target identity and every assertion. Never guess a different label or business value.
 * @param {string} source @param {number} line */
export function repairLocator(source, line) {
  const lines = source.split('\n');
  const current = lines[line - 1];
  if (!current || !/\.(click|fill|check|selectOption)\(/.test(current) || /expect\(/.test(current)) return null;
  const updated = current.replace(/page\.locator\((['"])#([a-zA-Z][\w-]*)\1\)/, "page.getByTestId('$2')");
  if (updated === current) return null;
  lines[line - 1] = updated;
  return lines.join('\n');
}

/** @param {string} qa @param {any} verdict @param {string} baseUrl @param {boolean} [reportOnly] @param {AbortSignal} [signal] */
export async function handleFailures(qa, verdict, baseUrl, reportOnly = false, signal) {
  /** @type {Array<{testId:string,category:string,conclusion:string,recorded:boolean}>} */ const actions = [];
  const raw = readRecord(path.join(qa, 'reports/results.json'));
  if (!raw || raw.config?.metadata?.runId !== verdict.runId) return { actions: [], repaired: 0, rollback: () => {} };
  const failed = flattenPlaywrightResults(raw);
  /** @type {Array<()=>void>} */ const undo = [];
  const seen = new Set();
  const rollback = () => {
    for (const restore of undo.splice(0).reverse()) restore();
  };
  try {
    for (const f of (verdict.failures || []).slice(0, 20)) {
      signal?.throwIfAborted();
      if (!f.testId || seen.has(f.testId)) continue;
      seen.add(f.testId);
      const begun = beginHealSession(qa, { testId: f.testId });
      const s = begun.session;
      if (!begun.ok || !s) continue;
      const file = path.resolve(qa, s.specFile);
      let conclusion = s.categoryCode === 'C' ? 'defect' : s.categoryCode === 'D' ? 'clarification-needed' : 'blocked';
      try {
        if (
          !reportOnly &&
          s.repairPermitted &&
          s.categoryCode === 'A' &&
          isPathWithinRoot(file, path.join(qa, 'tests')) &&
          fs.lstatSync(file).isFile() &&
          /\.spec\.[jt]s$/.test(file)
        ) {
          const before = fs.readFileSync(file, 'utf8');
          // The test declaration line and failing action can be far apart. Never edit an unrelated statement.
          const test = failed.find((t) => t.testId === s.testId && t.status === 'unexpected');
          const error = test?.results.find((a) => a.status === 'failed' || a.status === 'timedOut')?.error;
          const loc = error?.location;
          if (!loc?.file || !loc.line || !fs.existsSync(loc.file) || fs.realpathSync(loc.file) !== fs.realpathSync(file)) continue;
          const after = repairLocator(before, loc.line);
          if (after && !before.includes('@mutation')) {
            replaceFile(file, after);
            const restore = () => {
              if (fs.readFileSync(file, 'utf8') === after) replaceFile(file, before);
            };
            try {
              const result = await attemptHealRepair(qa, { sessionId: s.sessionId, baseUrl, autonomous: true, signal });
              signal?.throwIfAborted();
              if (result.ok && result.state === 'verified' && result.resultsPath) {
                conclusion = 'verified';
                undo.push(restore);
              }
            } finally {
              if (conclusion !== 'verified') restore();
            }
          }
        }
      } finally {
        const result = concludeHealSession(qa, {
          sessionId: s.sessionId,
          outcome: conclusion,
          summary: 'Autonomous triage, original evidence retained in run ' + verdict.runId,
        });
        actions.push({ testId: f.testId, category: s.categoryCode, conclusion, recorded: result.ok });
      }
    }
    signal?.throwIfAborted();
    return { actions, repaired: undo.length, rollback };
  } catch (e) {
    rollback();
    throw e;
  }
}
