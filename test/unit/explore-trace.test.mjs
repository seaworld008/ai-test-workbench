import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createBrowserPropertyMonitor } from '../../src/explore/browser-properties.mjs';
import { minimizeTrace, TRACE_EVENT_LIMIT } from '../../src/explore/trace-model.mjs';
import { loadTrace, saveTrace, traceId } from '../../src/explore/trace-store.mjs';
import { TOOL_REGISTRY } from '../../src/mcp/registry.mjs';

const id = 'exp_0123456789ab';
function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-trace-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('replay selects the original occurrence across repeated faults and unrelated document observations', (t) => {
  const qa = workspace(t);
  const monitor = createBrowserPropertyMonitor('live');
  assert.equal(monitor.failureTrace(id), null);
  monitor.documentResponse('http://localhost/home', 200);
  monitor.documentResponse('http://localhost/first?key=private', 503);
  monitor.documentResponse('http://localhost/other', 404);
  monitor.pageError('http://localhost/first?key=private');
  const trace = monitor.failureTrace(id);
  const original = saveTrace(qa, trace);
  assert.deepEqual(loadTrace(qa, id), trace);
  assert.deepEqual(trace.events.map((e) => e.route), [1, 2, 3, 2]);
  const mini = minimizeTrace(trace, 'noDocumentHttpErrors');
  assert.deepEqual(mini.events, [trace.events[1]]);
  const file = saveTrace(qa, mini);
  assert.equal(saveTrace(qa, mini), file);
  assert.notEqual(file, original);
  assert.deepEqual(loadTrace(qa, traceId(mini)), mini);
  assert.throws(() => minimizeTrace(mini, 'noUncaughtPageErrors'), /no recorded/);
  assert.throws(() => saveTrace(qa, { ...mini, observedEvents: 500 }), /different trace/);
});

test('bounded capture keeps the live finding and blocks incomplete offline replay', (t) => {
  const qa = workspace(t);
  const monitor = createBrowserPropertyMonitor('live');
  for (let i = 0; i < TRACE_EVENT_LIMIT; i++) monitor.documentResponse('https://example.test/', 200);
  monitor.pageError('https://example.test/last');
  const trace = monitor.failureTrace(id);
  assert.equal(trace.events.length, TRACE_EVENT_LIMIT);
  assert.equal(trace.observedEvents, TRACE_EVENT_LIMIT + 1);
  assert.equal(monitor.finish(1).status, 'violated');
  saveTrace(qa, trace);
  assert.throws(() => loadTrace(qa, id), /Incomplete/);
});

test('trace input rejects wrong IDs, modified bytes, divergent findings and oversized files', (t) => {
  const qa = workspace(t);
  const monitor = createBrowserPropertyMonitor('live');
  monitor.pageError('about:blank');
  const original = monitor.failureTrace(id);
  const file = saveTrace(qa, original);
  assert.throws(() => loadTrace(qa, '../other'), /ID/);
  assert.throws(() => loadTrace(qa, id + '.unknown'), /ID/);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"observedEvents":1', '"observedEvents":2'));
  assert.throws(() => loadTrace(qa, id), /checksum/);
  function write(trace) {
    const sha256 = createHash('sha256').update(JSON.stringify(trace)).digest('hex');
    fs.writeFileSync(file, JSON.stringify({ sha256, trace }));
  }
  write({ ...original, events: [{ event: 1, route: 1, kind: 'document', httpStatus: 200 }] });
  assert.throws(() => loadTrace(qa, id), /diverged/);
  write({ ...original, events: [{ ...original.events[0], raw: 'untrusted' }] });
  assert.throws(() => loadTrace(qa, id), /observation/);
  fs.writeFileSync(file, Buffer.alloc(150 * 1024));
  assert.throws(() => loadTrace(qa, id), /size/);
});

test('MCP exposes bounded replay IDs, selectable properties and matching write classification', () => {
  const tool = TOOL_REGISTRY.find((t) => t.name === 'aitest_explore');
  const schema = tool.inputSchema.properties;
  assert.ok(new RegExp(schema.replayTrace.pattern).test(id));
  assert.deepEqual(schema.minimizeProperty.enum, ['noDocumentHttpErrors', 'noUncaughtPageErrors']);
  const args = { replayTrace: id, minimizeProperty: 'noUncaughtPageErrors' };
  const cli = tool.buildCliArgs(args, '.', 'en');
  assert.ok(cli.includes('--replay-trace=' + id));
  assert.ok(cli.includes('--minimize-property=noUncaughtPageErrors'));
  assert.equal(tool.isReadOnly({ replayTrace: id }), true);
  assert.equal(tool.isReadOnly(args), false);
  assert.equal(tool.isReadOnly({ ...args, dryRun: true }), true);
});
