// @ts-check
import { buildCommandResult, emitCommandResult } from '../core/outcome.mjs';
import { TRACE_PROPERTIES, minimizeTrace } from './trace-model.mjs';
import { loadTrace, saveTrace, traceId } from './trace-store.mjs';

/** @param {string} qaDir @param {Record<string, any>} options */
export function runTraceReplay(qaDir, options) {
  const asJson = Boolean(options.json);
  try {
    if (!options.replayTrace || options.importTopology !== undefined || options.baseUrl !== undefined || options.checkProperties || options.emitSmokeDraft) {
      throw new Error('Specify --replay-trace alone or with --minimize-property. Live checks and imports need their own run.');
    }
    let trace = loadTrace(qaDir, options.replayTrace);
    let outputPath;
    if (options.minimizeProperty !== undefined) {
      if (!TRACE_PROPERTIES.includes(options.minimizeProperty)) throw new Error('Unknown browser property.');
      trace = minimizeTrace(trace, options.minimizeProperty);
      if (!options.dryRun) outputPath = saveTrace(qaDir, trace);
    }
    const summary = options.lang === 'zh'
      ? `已离线复核 ${trace.events.length} 个记录事件（现场共 ${trace.observedEvents} 个）。`
      : `Offline replay verified ${trace.events.length} recorded event(s) from ${trace.observedEvents} observed.`;
    const data = { ok: true, exitCode: 0, source: 'offline-replay', traceId: traceId(trace),
      snapshotId: trace.snapshotId, property: trace.property, observedEvents: trace.observedEvents,
      events: trace.events, findings: trace.expected, outputPath };
    if (!asJson) {
      console.log(summary);
      for (const e of trace.events) console.log(`#${e.event} route=${e.route ?? '?'} ${e.kind}${e.kind === 'document' ? ' HTTP ' + e.httpStatus : ''}`);
      if (outputPath) console.log(outputPath);
    }
    return emitCommandResult(buildCommandResult({ tool: 'explore', exitCode: 0, summary, data }), { asJson });
  } catch (error) {
    const summary = `Offline replay blocked: ${/** @type {Error} */ (error).message}`;
    if (!asJson) console.error(summary);
    return emitCommandResult(buildCommandResult({ tool: 'explore', exitCode: 2, summary,
      blockerKind: 'TRACE_REPLAY_BLOCKED', data: { ok: false, exitCode: 2, source: 'offline-replay' } }), { asJson });
  }
}
