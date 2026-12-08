import assert from 'node:assert/strict';
import test from 'node:test';
import { createCbmGraphProvider } from '../../src/codemap/providers/cbm-adapter.mjs';
import { normalizeCoverageReport } from '../../src/codemap/providers/cbm-normalizer.mjs';
import { buildGraphImpactIndex, evaluateGraphAssistedImpact } from '../../src/impact/graph-index.mjs';

test('CBM coverage includes index diagnostics and notices missing rows', () => {
  const index = {
    status: 'indexed',
    files_indexed: 20,
    parse_partial_count: 1,
    parse_partial: { files: [{ path: 'src/Partial.java' }] },
    parse_unusable_count: 1,
    parse_unusable: { files: [{ path: 'src/Unusable.java' }] },
    excluded: { dirs: ['src/vendor'], count: 1 },
  };
  const report = normalizeCoverageReport({ scopes: [{ total: 0, entries: [] }] }, index, 'backend');
  assert.deepEqual(report, {
    clean: false,
    complete: true,
    parsePartialFiles: ['backend/src/Partial.java', 'backend/src/Unusable.java'],
    skippedFiles: ['backend/src/vendor'],
    unresolvedRatio: 0.15,
  });
  assert.equal(normalizeCoverageReport({ scopes: [{ total: 2, entries: [], truncated: true }] }, index).complete, false);
  assert.equal(normalizeCoverageReport({ scopes: [{ total: 0, entries: [] }] }, {
    ...index, parse_partial_count: 7,
  }).complete, false);
  assert.equal(normalizeCoverageReport(null, index).complete, false);
});

test('CBM sync follows a cursor and marks an unfinished edge query as incomplete', async () => {
  const provider = createCbmGraphProvider();
  provider.probe = async () => ({
    ok: true, binaryPath: 'mock', installedVersion: '0.12.1', dirs: {},
  });
  const source = 'src/OrderController.java';
  const target = 'src/OrderService.java';
  const symbols = [
    { file: source, name: 'checkout', kind: 'Method', startLine: 1, endLine: 10 },
    { file: target, name: 'save', kind: 'Method', startLine: 1, endLine: 10 },
  ];
  const edge = { fromFile: source, fromName: 'checkout', toFile: target, toName: 'save', kind: 'CALLS' };
  for (const shouldFinish of [true, false]) {
    const edgeCursors = [];
    const snapshot = await provider.syncRepos(['.'], {
      clientFactory: () => ({
        indexRepository: async () => ({ ok: true, data: { project: 'orders', status: 'indexed' } }),
        checkIndexCoverage: async (_project, opts) => {
          assert.equal(opts.scopeLimit, 1000);
          return { ok: true, data: { scopes: [{ entries: [{ path: 'src/vendor', kind: 'not_indexed_dir' }] }] } };
        },
        queryGraph: async (_project, query, opts) => {
          assert.ok(opts.maxRows <= 99_998);
          assert.ok(opts.maxOutputTokens <= 1_000_000);
          if (query.includes('CALLS')) {
            edgeCursors.push(opts.cursor);
            if (opts.cursor) {
              return shouldFinish
                ? { ok: true, data: { rows: [], has_more: false } }
                : { ok: false, error: 'Sidecar timed out' };
            }
            return { ok: true, data: { rows: [edge], has_more: true, truncated: true, next_cursor: 'next' } };
          }
          if (query.includes(':Route')) return { ok: true, data: { rows: [] } };
          return { ok: true, data: { rows: symbols } };
        },
      }),
    });
    assert.deepEqual(edgeCursors, [undefined, 'next']);
    assert.equal(snapshot.callEdges.length, 1);
    assert.equal(snapshot.meta.coverage.complete, shouldFinish);
    const graphIndex = buildGraphImpactIndex({}, snapshot, {});
    assert.equal(graphIndex.coverage.complete, shouldFinish);
    const changedFiles = ['src/vendor/Widget.java'];
    const result = evaluateGraphAssistedImpact({ changedFiles, graphIndex });
    assert.equal(result.eligible, false);
    assert.equal(result.reason, shouldFinish ? `coverage-gap-on-touched-file:${changedFiles[0]}` : 'graph-coverage-incomplete');
  }
});
