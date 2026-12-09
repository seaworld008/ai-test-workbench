// @ts-check

const WORKBENCH_ARTIFACT_PREFIX_RE = /^(?:\.aitest|reports|knowledge|test-results|playwright-report)(?:\/|$)/i;

/**
 * Returns true if `relPath` is workbench state or report output (`.aitest/**`, `reports/**`,
 * `knowledge/**`, `test-results/**`, `playwright-report/**` at repo root or under `<qaRel>/`).
 * @param {string} relPath
 * @param {string} [qaRelPrefix]
 * @returns {boolean}
 */
export function isIgnoredWorkbenchArtifactPath(relPath, qaRelPrefix = '') {
  const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean) return false;
  if (/(?:^|\/)\.aitest(?:\/|$)/i.test(clean)) return true;
  if (WORKBENCH_ARTIFACT_PREFIX_RE.test(clean)) return true;
  if (qaRelPrefix && clean.startsWith(`${qaRelPrefix}/`)) {
    if (WORKBENCH_ARTIFACT_PREFIX_RE.test(clean.slice(qaRelPrefix.length + 1))) return true;
  }
  if (clean.startsWith('qa/') && WORKBENCH_ARTIFACT_PREFIX_RE.test(clean.slice(3))) return true;
  return false;
}
