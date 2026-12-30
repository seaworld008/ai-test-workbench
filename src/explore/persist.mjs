// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { syncLivingCodeMap } from '../codemap.mjs';
import { redactSecrets } from '../core/redact.mjs';
import { reconcileExploreWithCodeMap } from './reconcile.mjs';
import { generatePageAriaSpecMarkdown, generateSystemOverviewMarkdown } from './reporter.mjs';
import { routeToSafeSlug } from './safety.mjs';
import { writeInferredApiSchemas } from './schema-inferrer.mjs';
import { generateExploreSmokeDraft } from './smoke-draft.mjs';
import { saveTrace } from './trace-store.mjs';
import { generateExploreDefectsMarkdown } from './triage.mjs';

/**
 * Joins a generated file name under `dir` and refuses any result that escapes it.
 * @param {string} dir @param {string} name
 */
export function containedPath(dir, name) {
  const resolved = path.resolve(dir, name);
  if (path.dirname(resolved) !== path.resolve(dir)) throw new Error(`Refusing to write outside ${dir}: ${name}`);
  return resolved;
}

/** @param {string} filePath */
function loadJsonIfValid(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Writes the explore reports first and treats the failure trace and API schemas as optional
 * artifacts, so a failing secondary write is reported instead of suppressing the reports.
 * @param {string} qaDir @param {Record<string, any>} topology
 * @param {{ workspaceRoot?: string, lang: string, emitSmokeDraft?: boolean, noSyncImpact?: boolean }} options
 */
export async function persistExploreRun(qaDir, topology, { workspaceRoot, lang, emitSmokeDraft, noSyncImpact }) {
  const reportsDir = path.join(qaDir, 'reports');
  const defectsDir = path.join(reportsDir, 'defects');
  const specsDir = path.join(qaDir, 'specs');
  const pagesSpecDir = path.join(specsDir, 'pages');
  fs.mkdirSync(defectsDir, { recursive: true });
  fs.mkdirSync(pagesSpecDir, { recursive: true });

  const topologyPath = path.join(reportsDir, 'system-topology.json');
  const overviewPath = path.join(specsDir, 'system-overview.md');
  const defectsReportPath = containedPath(defectsDir, `explore-findings-${routeToSafeSlug(topology.snapshotId)}.md`);
  /** @type {Array<{ artifact: string, error: string }>} */
  const artifactErrors = [];
  /** @template T @param {string} artifact @param {() => T} write @returns {T | undefined} */
  const optionalArtifact = (artifact, write) => {
    try {
      return write();
    } catch (err) {
      artifactErrors.push({ artifact, error: redactSecrets(String(/** @type {Error} */ (err)?.message || err)).slice(0, 240) });
      return undefined;
    }
  };
  const { jsonCaptures: _omitCaptures, failureTrace, ...restTopology } = topology;
  const failureTracePath = failureTrace ? optionalArtifact('failure-trace', () => saveTrace(qaDir, failureTrace)) : undefined;
  /** @type {Record<string, any>} */
  const persistedTopology = restTopology;
  if (failureTrace) persistedTopology.failureTraceInfo = {
    id: topology.snapshotId, storedEvents: failureTrace.events.length, observedEvents: failureTrace.observedEvents,
    complete: failureTrace.events.length === failureTrace.observedEvents, saved: Boolean(failureTracePath),
  };
  const writeReports = () => {
    if (artifactErrors.length > 0) persistedTopology.artifactErrors = artifactErrors;
    fs.writeFileSync(topologyPath, JSON.stringify(persistedTopology, null, 2) + '\n', 'utf8');
    fs.writeFileSync(overviewPath, generateSystemOverviewMarkdown(persistedTopology, lang), 'utf8');
    fs.writeFileSync(defectsReportPath, generateExploreDefectsMarkdown(persistedTopology, lang), 'utf8');
  };
  writeReports();
  for (const p of topology.pages) {
    fs.writeFileSync(containedPath(pagesSpecDir, `${routeToSafeSlug(p.route)}.md`), generatePageAriaSpecMarkdown(p, lang), 'utf8');
  }
  let smokeDraftPath = null;
  if (emitSmokeDraft) {
    smokeDraftPath = path.join(specsDir, 'generated-explore-smoke.spec.ts.draft');
    fs.writeFileSync(smokeDraftPath, generateExploreSmokeDraft(persistedTopology, { lang }), 'utf8');
  }
  const errorsBeforeLateArtifacts = artifactErrors.length;
  const schemaOut = optionalArtifact('api-schemas', () => writeInferredApiSchemas(qaDir, topology.jsonCaptures || [], topology))
    ?? { outPath: undefined, count: 0 };

  /** @type {Awaited<ReturnType<typeof syncLivingCodeMap>> | null} */
  let codeMapSync = null;
  try {
    codeMapSync = await syncLivingCodeMap(qaDir, { workspaceRoot, lang, syncImpact: !noSyncImpact });
  } catch (err) {
    artifactErrors.push({ artifact: 'code-map', error: redactSecrets(String(/** @type {Error} */ (err)?.message || err)).slice(0, 240) });
  }
  persistedTopology.reconciliation = codeMapSync
    ? reconcileExploreWithCodeMap(persistedTopology, loadJsonIfValid(codeMapSync.codeMapPath))
    : null;
  if (persistedTopology.reconciliation || artifactErrors.length > errorsBeforeLateArtifacts) writeReports();
  return {
    persistedTopology, topologyPath, overviewPath, pagesSpecDir, defectsReportPath, smokeDraftPath,
    failureTracePath, schemaOut, codeMapSync, artifactErrors,
  };
}
