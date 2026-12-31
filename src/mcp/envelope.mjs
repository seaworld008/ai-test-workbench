// @ts-check
import { exitCodeToOutcome, stripVTControlCharacters } from '../core/outcome.mjs';
import { SCHEMA_VERSIONS } from '../core/version.mjs';
import { summarizeToolResult } from './summarize.mjs';

export const MAX_TEXT_ENVELOPE_BYTES = 4096;
export const STRUCTURED_CAPABLE_MCP_VERSIONS = new Set(['2025-11-25', '2025-06-18']);

/** @param {string | number | null} id @param {number} code @param {string} message @param {unknown} [data] */
export function rpcError(id, code, message, data) {
  /** @type {Record<string, any>} */
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: '2.0', id: id ?? null, error: err };
}

/** @param {string | number | null} id @param {unknown} result */
export function rpcResult(id, result) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

/**
 * Builds a bounded JSON text block (<= 4KB) that preserves actionable `data` fields for text-only
 * MCP clients while remaining token-efficient (`M-10`, `M-11`).
 * @param {{ ok: boolean, exitCode: number, tool: string, summary: string, data: Record<string, any>, nextRecommendedActions: string[] }} structuredContent
 */
export function buildBoundedTextPayload(structuredContent) {
  const fullJson = JSON.stringify(structuredContent);
  if (Buffer.byteLength(fullJson) <= MAX_TEXT_ENVELOPE_BYTES) {
    return fullJson;
  }

  const rawData = structuredContent.data || {};
  /** @type {Record<string, any>} */
  const compactData = {};
  for (const key of [
    'verdict',
    'trustTier',
    'outcome',
    'runId',
    'jobId',
    'status',
    'sessionId',
    'session',
    'acceptanceScope',
    'counts',
    'gates',
    'failureCount',
    'error',
    'budgetPassed',
    'mode',
    'async',
    '_deprecation',
  ]) {
    if (rawData[key] !== undefined) compactData[key] = rawData[key];
  }
  if (Array.isArray(rawData.errors) && rawData.errors.length > 0) {
    compactData.errors = rawData.errors.slice(0, 5);
  }
  if (Array.isArray(rawData.gateErrors) && rawData.gateErrors.length > 0) {
    compactData.gateErrors = rawData.gateErrors.slice(0, 5);
  }
  if (rawData.freshness) compactData.freshness = { status:rawData.freshness.status, advice:rawData.freshness.advice };
  if(rawData.assessment){
    compactData.revision=rawData.revision;
    compactData.repos=rawData.repos?.slice(0,3);
    compactData.gaps=rawData.assessment.gaps;
    compactData.next=rawData.assessment.next?.slice(0,1);
    compactData.businessExecuted=rawData.businessExecuted??rawData.flowSummary?.businessExecuted;
    compactData.answers=(rawData.answers||rawData.answerSummary)?.slice(0,2).map((/** @type {any} */ a)=>({
      query:a.query,status:a.status,reasons:a.reasons,shortest:a.shortest,page:a.page
    }));
    compactData.references=rawData.references||{flow:rawData.dataFlowPath};
  }
  if (rawData.flowQuery) {
    const q=rawData.flowQuery;
    compactData.flowQuery={status:q.status,signal:q.signal,signalCount:q.signalCount,seedCount:q.seedCount,methods:q.methods?.length,edges:q.edges?.length,
      displayTruncated:q.displayTruncated,partialFiles:q.partialFiles?.length,findings:q.findings?.length};
  }
  const br = rawData.blastResult;
  const blastSummary = br && {
    risk: { level: br.risk?.level }, matchStatus: br.matchStatus, recommendedMode: br.recommendedMode,
    incomplete: br.incomplete, analysisIncomplete: br.analysisIncomplete, displayTruncated: br.displayTruncated,
    analysisReasons: br.analysisReasons?.slice(0, 8),
  };
  if (br) compactData.blastResult = { ...blastSummary, risk: br.risk, counts: br.counts,
    displayReasons: br.displayReasons, mustTest: br.mustTest?.slice(0, 3) };
  for (const key of ['fallbackReason','phase','cycleId','blockerKind','autonomyStatus']) if (rawData[key]) compactData[key] = rawData[key];
  compactData._truncated = true;

  const trimmed = JSON.stringify({
    ok: structuredContent.ok,
    exitCode: structuredContent.exitCode,
    tool: structuredContent.tool,
    summary: structuredContent.summary,
    data: compactData,
    nextRecommendedActions: structuredContent.nextRecommendedActions,
  });
  if (Buffer.byteLength(trimmed) <= MAX_TEXT_ENVELOPE_BYTES) return trimmed;
  const minimal = JSON.stringify({
    ok: structuredContent.ok,
    exitCode: structuredContent.exitCode,
    tool: structuredContent.tool,
    summary: structuredContent.summary.slice(0,250),
    data: { _truncated: true, jobId:rawData.jobId, cycleId:rawData.cycleId, phase:rawData.phase, verdict:rawData.verdict,
      freshness:rawData.freshness?.status, risk:br?.risk?.level, blastResult:blastSummary, blockerKind:rawData.blockerKind },
    nextRecommendedActions:structuredContent.nextRecommendedActions.slice(0,1).map(a=>a.slice(0,240)),
  });
  if (Buffer.byteLength(minimal) <= MAX_TEXT_ENVELOPE_BYTES) return minimal;
  // Arbitrary user strings can exceed the byte budget even after slicing by character.
  return JSON.stringify({
    ok: structuredContent.ok, exitCode: structuredContent.exitCode, tool: structuredContent.tool.slice(0, 80),
    summary: structuredContent.summary.slice(0, 80), nextRecommendedActions: [],
    data: { _truncated: true, blastResult: br && {
      risk: { level: String(br.risk?.level || 'UNKNOWN').slice(0, 16) },
      recommendedMode: 'full', incomplete: true, analysisReasons: ['response-limit'],
    } },
  });
}

/**
 * @param {string} toolName @param {boolean} ok @param {number} exitCode @param {string} summary
 * @param {Record<string, any>} data @param {string[]} nextActions
 * @param {{
 *   target?: string | null,
 *   resourceSuffix?: string | null,
 *   protocolVersion?: string,
 *   outcome?: string,
 *   recoverable?: boolean,
 *   blockerKind?: string | null,
 *   recoverySteps?: string[],
 *   deprecation?: { deprecatedTool: string, replacement: string, deprecatedSince: string, removeIn: string } | null
 * }} [options]
 * @returns {{ unknownTool: false, result: Record<string, any> }}
 */
export function wrapEnvelope(toolName, ok, exitCode, summary, data, nextActions, options = {}) {
  const { target = null, resourceSuffix = null, protocolVersion = '2025-11-25', deprecation = null } = options;
  const finalData = data && typeof data === 'object' ? { ...data } : {};
  let finalSummary = stripVTControlCharacters(summary || '').trim() || summarizeToolResult(toolName, finalData, ok, exitCode);
  const finalNextActions = Array.isArray(nextActions) ? [...nextActions] : [];

  if (deprecation) {
    finalData._deprecation = deprecation;
    finalSummary = `[DEPRECATED ${deprecation.deprecatedTool} -> ${deprecation.replacement}] ${finalSummary}`;
    finalNextActions.push(
      `Migrate from deprecated "${deprecation.deprecatedTool}" to "${deprecation.replacement}" before v${deprecation.removeIn}.`
    );
  }

  const outcome = options.outcome || exitCodeToOutcome(/** @type {any} */ (exitCode));
  const structuredContent = {
    schemaVersion: SCHEMA_VERSIONS.resultEnvelope,
    ok,
    exitCode,
    outcome,
    tool: toolName,
    summary: finalSummary.slice(0, 300),
    recoverable: options.recoverable ?? (!ok && outcome !== 'pass'),
    blockerKind: options.blockerKind ?? (exitCode === 2 ? 'PREREQUISITE_OR_GATE_BLOCK' : null),
    recoverySteps: Array.isArray(options.recoverySteps) ? options.recoverySteps : [],
    data: finalData,
    nextRecommendedActions: finalNextActions,
  };

  /** @type {Array<Record<string, any>>} */
  const contentItems = [
    {
      type: 'text',
      text: buildBoundedTextPayload(structuredContent),
    },
  ];

  const supportsStructured = STRUCTURED_CAPABLE_MCP_VERSIONS.has(protocolVersion);
  if (supportsStructured && target && resourceSuffix) {
    const encoded = encodeURIComponent(String(target));
    contentItems.push({
      type: 'resource_link',
      uri: `aitest://project/${encoded}/${resourceSuffix}`,
      name: `${toolName} detailed artifact`,
      mimeType: 'text/markdown',
    });
  }

  /** @type {Record<string, any>} */
  const result = {
    content: contentItems,
    isError: !ok,
  };
  if (supportsStructured || protocolVersion === '2025-03-26') {
    result.structuredContent = structuredContent;
  }

  return {
    unknownTool: false,
    result,
  };
}
