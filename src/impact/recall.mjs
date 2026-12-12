// @ts-check
/**
 * Evaluates Nightly Impact Recall (`coveredFailures / totalFailures`, `I-03`).
 * @param {{ mode: string, specs: string[] }} impactResult @param {string[]} failedSpecFiles
 */
export function evaluateImpactRecall(impactResult, failedSpecFiles = []) {
  const uniqueFailed = [...new Set(failedSpecFiles.map((f) => f.replace(/\\/g, '/')))];
  if (uniqueFailed.length === 0) return { totalFailures: 0, coveredFailures: 0, missedSpecs: [], recall: 1 };
  if (impactResult.mode === 'full') return { totalFailures: uniqueFailed.length, coveredFailures: uniqueFailed.length, missedSpecs: [], recall: 1 };
  const selected = new Set([...impactResult.specs.map((s) => s.replace(/\\/g, '/')), ...uniqueFailed.filter((f) => f.startsWith('tests/smoke/'))]);
  const missedSpecs = uniqueFailed.filter((f) => !selected.has(f));
  const covered = uniqueFailed.length - missedSpecs.length;
  return { totalFailures: uniqueFailed.length, coveredFailures: covered, missedSpecs, recall: Number((covered / uniqueFailed.length).toFixed(4)) };
}
