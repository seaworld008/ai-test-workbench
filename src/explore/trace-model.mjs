// @ts-check

export const TRACE_EVENT_LIMIT = 512;
export const TRACE_PROPERTIES = /** @type {const} */ (['noDocumentHttpErrors', 'noUncaughtPageErrors']);
/** @typedef {typeof TRACE_PROPERTIES[number]} PropertyId */
/** @typedef {{event: number, route: number | null} & ({ kind: 'document', httpStatus: number } | { kind: 'page-error' })} Observation */
/** @typedef {{count: number, firstEvent: number | null}} Finding */
/** @typedef {Record<PropertyId, Finding>} Findings */
/** @typedef {{schemaVersion: 1, snapshotId: string, property: PropertyId | null, observedEvents: number, events: Observation[], expected: Findings}} FailureTrace */

/** @param {Observation['kind']} kind @param {number} [status] @returns {PropertyId | null} */
export function violatedProperty(kind, status) {
  if (kind === 'page-error') return 'noUncaughtPageErrors';
  return status !== undefined && status >= 400 ? 'noDocumentHttpErrors' : null;
}

/** @param {Observation[]} events @returns {Findings} */
export function replayEvents(events) {
  /** @type {Findings} */
  const findings = {
    noDocumentHttpErrors: { count: 0, firstEvent: null },
    noUncaughtPageErrors: { count: 0, firstEvent: null },
  };
  for (const event of events) {
    const id = violatedProperty(event.kind, event.kind === 'document' ? event.httpStatus : undefined);
    if (id) {
      findings[id].count++;
      findings[id].firstEvent ??= event.event;
    }
  }
  return findings;
}

/** @param {FailureTrace} trace @param {PropertyId} property @returns {FailureTrace} */
export function minimizeTrace(trace, property) {
  const first = trace.expected[property].firstEvent;
  const witness = trace.events.find((e) => e.event === first);
  if (!witness) throw new Error('The selected property has no recorded counterexample.');
  // Each v1 invariant is event-local. A singleton and the empty sequence
  // establish both sufficiency and minimality for this exact occurrence.
  const events = [witness];
  const expected = replayEvents(events);
  if (expected[property].firstEvent !== first || replayEvents([])[property].count !== 0) {
    throw new Error('The reduced evidence did not confirm the original counterexample.');
  }
  return { ...trace, property, events, expected };
}
