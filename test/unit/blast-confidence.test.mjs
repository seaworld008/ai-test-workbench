import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeBlastRadius, generateBlastRadiusMarkdown } from '../../src/codemap/blast-radius.mjs';
import { evaluateImpactForFiles } from '../../src/impact.mjs';
import { wrapEnvelope, MAX_TEXT_ENVELOPE_BYTES } from '../../src/mcp/envelope.mjs';

const handler = 'app/src/main/java/com/example/StockController.java';
const service = 'app/src/main/java/com/example/StockService.java';
const stockJob = 'app/src/main/java/com/example/StockJob.java';
const route = 'GET /stock';
const api = { method: 'GET', path: '/stock', controllerFile: handler, controllerMethod: 'show', linkedDbTables: ['item'] };
const symbol = (name, n) => ({ id: service + '#' + name, name, startLine: n, endLine: n + 1 });
function context() {
  return {
    codeMap: { apis: { [route]: api, 'POST /stock': { ...api, method: 'POST', controllerMethod: 'save' } } },
    graphIndex: {
      schemaVersion: 1, coverage: { clean: true },
      fileSymbols: { [service]: [symbol('read', 1), symbol('rebuild', 4), symbol('orphan', 7)] },
      symbolCallers: {
        [service + '#read']: ['port.java#read'],
        'port.java#read': [handler + '#show'],
        [service + '#rebuild']: [stockJob + '#handle'],
      },
      javaEntries: { [stockJob + '#handle']: [{ kind: 'JOB', value: 'refresh', line: 17 }] },
    },
  };
}
test('blast: class names, path aliases and methods walk transitive callers without changing verbs', () => {
  for (const t of ['StockService', 'StockService.java', service, 'com.example.StockService', 'com.example.StockService#read', 'StockService.read']) {
    const br = computeBlastRadius(t, context());
    assert.deepEqual(br.affected.apis, [route], t);
    assert.equal(br.matchStatus, 'matched');
    assert.equal(br.analysisIncomplete, false);
  }
  const task = computeBlastRadius('StockService.java#rebuild', context());
  assert.deepEqual(task.affected.apis, []);
  assert.equal(task.entryPoints[0].id, stockJob + '#handle');
  assert.equal(task.entryPoints[0].kind, 'JOB');
  assert.equal(task.entryPoints[0].line, 17);
  assert.notEqual(task.risk.level, 'NONE');
  assert.equal(task.recommendedMode, 'full'); // no tests identified
});
test('blast: missing, orphan, unknown method and unresolvable file cannot imply no risk', () => {
  for (const t of ['Typo', 'StockService#missing', 'StockService#orphan', 'StockController.java#typo', 'not/there.java', '']) {
    const r = computeBlastRadius(t, context());
    assert.equal(r.risk.level, 'UNKNOWN', t);
    assert.equal(r.incomplete, true);
    assert.equal(r.analysisIncomplete, true);
    assert.equal(r.recommendedMode, 'full');
    assert.ok(r.analysisReasons.length > 0);
    assert.deepEqual(r.affected.apis, []);
    assert.match(generateBlastRadiusMarkdown(r, 'en'), /UNKNOWN[\s\S]*full/);
  }
  const orphan = context();
  orphan.graphIndex.symbolCallers = {};
  const resolvedFile = computeBlastRadius('StockService.java', orphan);
  assert.equal(resolvedFile.matchStatus, 'matched');
  assert.equal(resolvedFile.risk.level, 'UNKNOWN');
  assert.equal(resolvedFile.analysisIncomplete, true);
  const mixed = computeBlastRadius('/stock,not_a_real_target', context());
  assert.equal(mixed.matchStatus, 'partial');
  assert.equal(mixed.recommendedMode, 'full');
  assert.equal(mixed.counts.apis, 2);
  assert.equal(mixed.risk.level, computeBlastRadius('/stock', context()).risk.level);
});
test('blast: multiple classes, overloads, partial coverage, duplicate aliases and stale caches force full regression', () => {
  const ctx = context();
  ctx.graphIndex.fileSymbols['mirror/StockService.java'] = [];
  const ambiguous = computeBlastRadius('StockService', ctx);
  assert.deepEqual(ambiguous.ambiguities, ['StockService']);
  assert.equal(ambiguous.recommendedMode, 'full');
  const overload = context();
  overload.graphIndex.fileSymbols[service].push({ ...symbol('read', 11), id: service + '#read@11' });
  assert.equal(computeBlastRadius('StockService#read', overload).analysisIncomplete, true);
  const partial = context();
  partial.graphIndex.coverage.parsePartialFiles = ['app/src/main'];
  assert.equal(computeBlastRadius('StockService#read', partial).analysisIncomplete, true);
  assert.equal(computeBlastRadius(route, { ...ctx, freshness: { status: 'stale' } }).analysisIncomplete, true);
  const targets = Array.from({ length: 21 }, (_, i) => 'GET /stock' + (i || ''));
  assert.ok(computeBlastRadius(targets.join(','), ctx).analysisReasons.includes('target-limit'));
  const high = context();
  high.graphIndex.symbolCallers[service + '#read'].push('*HIGH_FAN_IN*');
  assert.equal(computeBlastRadius('StockService#read', high).analysisIncomplete, true);
});
test('blast: direct evidence and missing tests precede neighbors, output limits do not change selection', () => {
  const entries = Array.from({ length: 55 }, (_, i) => ['GET /a' + i, { linkedDbTables: ['other'], coveringSpecs: i ? ['spec-' + i] : [] }]);
  const codeMap = { apis: Object.fromEntries([...entries, ['GET /near', { linkedDbTables: ['near'] }], [route, api]]) };
  const dataAtlas = { relationships: [{ fromTable: 'item', toTable: 'other', evidence: 'inferred' }, { fromTable: 'item', toTable: 'near', evidence: 'declared' }] };
  const br = computeBlastRadius('item', { codeMap, dataAtlas });
  assert.deepEqual(br.evidencePaths.slice(0, 3).map(p => p.kind), ['direct', 'declared', 'inferred']);
  assert.equal(br.evidencePaths.length, 40);
  assert.equal(br.counts.evidencePaths, 57);
  assert.equal(br.coverageGaps[0], route);
  assert.equal(br.counts.specs, 54);
  assert.equal(br.incomplete, true);
  assert.equal(br.analysisIncomplete, false);
  assert.equal(br.displayTruncated, true);
  assert.ok(br.displayReasons.includes('evidencePaths'));
});
test('blast: unknown status and full regression survive both text envelope sizes and structured MCP', () => {
  const br = computeBlastRadius('missing', context());
  for (const size of [0, 6000]) {
    const payload = { blastResult: br, noise: 'x'.repeat(8192), errors: ['x'.repeat(size)] };
    const old = wrapEnvelope('aitest_map_sync', true, 0, 'map', payload, [], { protocolVersion: '2024-11-05' });
    const json = old.result.content[0].text;
    assert.ok(Buffer.byteLength(json) <= MAX_TEXT_ENVELOPE_BYTES);
    const view = JSON.parse(json).data.blastResult;
    assert.equal(view.risk.level, 'UNKNOWN');
    assert.equal(view.recommendedMode, 'full');
    assert.ok(view.analysisReasons.includes('unmatched-target'));
    const modern = wrapEnvelope('aitest_map_sync', true, 0, 'map', payload, [], { protocolVersion: '2025-11-25' });
    assert.deepEqual(modern.result.structuredContent.data.blastResult, br);
  }
});
test('impact: a partial graph on a changed file cannot narrow through an otherwise matching manual rule', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-confidence-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const qa = path.join(root, 'qa');
  const sp = 'tests/api/item.spec.ts';
  fs.mkdirSync(path.join(qa, 'knowledge'), { recursive: true });
  fs.mkdirSync(path.dirname(path.join(qa, sp)), { recursive: true });
  fs.mkdirSync(path.dirname(path.join(root, service)), { recursive: true });
  fs.writeFileSync(path.join(qa, sp), 'test');
  fs.writeFileSync(path.join(root, service), 'class StockService {}');
  fs.writeFileSync(path.join(qa, 'impact-map.json'), JSON.stringify({ rules: [{ match: service, specs: [sp] }] }));
  const { graphIndex } = context();
  graphIndex.coverage.parsePartialFiles = [service];
  fs.writeFileSync(path.join(qa, 'knowledge/graph-impact-index.json'), JSON.stringify(graphIndex));
  const result = evaluateImpactForFiles([service], qa, root);
  assert.equal(result.mode, 'full');
  assert.match(result.graphEngine.fallbackReason, /coverage-gap-on-touched-file/);
});
