// @ts-check

/**
 * A multi-source reverse BFS records one shortest call path per affected
 * operation. Walking only towards callers keeps sibling callees out of it.
 * @param {any} flow @param {string[]} files @param {string[]} [symbols]
 */
export function traceAffectedEntries(flow, files, symbols = []) {
  const changed = new Set(files), touched = new Set(symbols);
  /** @type {Map<string, any>} */ const nodes = new Map();
  /** @type {Map<string, any[]>} */ const callers = new Map();
  /** @type {Map<string, any>} */ const next = new Map();
  /** @type {string[]} */ const queue = [];
  for (const n of flow?.nodes || []) {
    nodes.set(n.id, n);
    if (touched.size ? touched.has(n.id) : changed.has(n.file)) {
      queue.push(n.id);
      next.set(n.id, null);
    }
  }
  for (const e of flow?.edges || []) {
    if (!callers.has(e.toId)) callers.set(e.toId, []);
    callers.get(e.toId)?.push(e);
  }
  for (const id of queue) {
    for (const e of callers.get(id) || []) {
      if (next.has(e.fromId)) continue;
      next.set(e.fromId, e);
      queue.push(e.fromId);
    }
  }
  /** @type {Map<string, any>} */ const entries = new Map();
  const partial = new Set(flow?.partialFiles || []);
  for (const entry of flow?.endpoints || []) {
    for (const start of entry.methodIds || []) {
      if (!next.has(start)) continue;
      const path = [];
      let id = start;
      let incomplete = entry.methodIds.length > 1;
      for (;;) {
        const n = nodes.get(id);
        if (!n || n.partial || partial.has(n.file) || n.unresolved?.length) incomplete = true;
        const edge = next.get(id);
        if (!edge) break;
        path.push(edge);
        id = edge.toId;
      }
      const signals = nodes.get(id)?.signals || [];
      const write = signals.some((/** @type {any} */ s) =>
        s.direction === 'write' || ['insert', 'update', 'delete', 'write'].includes(s.operation));
      const existing = entries.get(entry.api);
      if (!existing || existing.path.length > path.length) {
        entries.set(entry.api, { path, incomplete, write, line: nodes.get(start)?.startLine });
      }
    }
  }
  return entries;
}

/** Rank only after all branches have been considered. A recommendation does
 * not select tests or certify that a branch ran.
 * @param {string[]} files @param {any[]} paths @param {Map<string, any>} traces */
export function buildRegressionPlan(files, paths, traces) {
  const ranked = paths.map(p => {
    const trace = traces.get(p.api);
    const direct = p.kind === 'direct';
    const priority = direct ? (trace?.write || !p.specs.length ? 0 : 1) : 2;
    const conditional = trace?.path.some((/** @type {any} */ e) => e.condition);
    return {
      priority, api: p.api, handler: p.handler, line: p.line || trace?.line || null,
      reason: trace?.path.length ? 'caller' : p.kind,
      evidence: trace?.path.length ? 'C' : p.evidence,
      path: trace?.path.slice(0, 12) || [], pathTruncated: Boolean(trace?.path.length > 12),
      routes: p.routes, specs: p.specs,
      check: !direct ? 'Confirm the data dependency before adding a regression.'
        : conditional ? 'Exercise both outcomes of the guard and verify side effects.'
        : trace?.write ? 'Verify success, rejected input and persistence after failure.'
        : 'Check the entry response and failure path against business requirements.',
    };
  }).sort((a,b) => a.priority - b.priority || Number(!!a.specs.length) - Number(!!b.specs.length) ||
    a.path.length - b.path.length || a.api.localeCompare(b.api, 'en'));
  const uncovered = ranked.filter(s => !s.specs.length || traces.get(s.api)?.incomplete).map(s => s.api);
  const fallback = ranked.length ? [] : files.map(file => ({
    priority: 0, file, evidence: 'UNKNOWN', reason: 'unresolved-entry',
    check: 'Identify affected entry points and link a business test to each.',
  }));
  const scenarios = ranked.length ? ranked : fallback;
  return {
    advisory: true, scenarios: scenarios.slice(0, 12), total: scenarios.length,
    uncoveredBranches: uncovered.slice(0, 40), uncoveredCount: uncovered.length,
    displayTruncated: scenarios.length > 12 || uncovered.length > 40 || ranked.some(s => s.pathTruncated),
  };
}
