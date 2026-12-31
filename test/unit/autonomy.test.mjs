import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { discoverCases, renderCase, stageCases } from '../../src/autonomy/cases.mjs';
import { decide, learn } from '../../src/autonomy/planner.mjs';
import { repairLocator } from '../../src/autonomy/repair.mjs';
import { metadataSnapshot } from '../../src/autonomy/metadata.mjs';
import { sandboxLease, ensureServer, startupArgv } from '../../src/autonomy/runtime.mjs';
import { mapReadiness, qaInputs } from '../../src/codemap/checkpoint.mjs';
import { relatedOperations, resolveRelations } from '../../src/codemap/lineage.mjs';
import { computeBlastRadius, syncLivingCodeMap } from '../../src/codemap.mjs';
import { buildRequirementTraceMatrix } from '../../src/traceability.mjs';
import { computeImpact } from '../../src/impact.mjs';
import { writeInferredApiSchemas } from '../../src/explore/schema-inferrer.mjs';
import { reconcileExploreWithCodeMap } from '../../src/explore/reconcile.mjs';

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-auto-')));
  // Windows may still hold the loopback child process's working directory
  // briefly after taskkill. Retry only fixture cleanup, never a test assertion.
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }));
  const qa = path.join(root, 'qa');
  for (const p of ['tests/api', 'tests/e2e', 'knowledge']) fs.mkdirSync(path.join(qa, p), { recursive: true });
  fs.writeFileSync(path.join(qa, 'playwright.config.ts'), 'export default {};');
  return { root, qa };
}
const apis = {
  'GET /orders': {
    method: 'GET',
    path: '/orders',
    controllerFile: 'Order.java',
    controllerMethod: 'list',
    linkedDbTables: ['orders'],
    coveringSpecs: ['tests/api/list.spec.ts'],
  },
  'POST /orders': {
    method: 'POST',
    path: '/orders',
    controllerFile: 'Order.java',
    controllerMethod: 'create',
    linkedDbTables: ['orders'],
    coveringSpecs: [],
  },
  'GET /accounts': {
    method: 'GET',
    path: '/accounts',
    controllerFile: 'Account.java',
    linkedDbTables: ['accounts'],
    coveringSpecs: ['tests/api/account.spec.ts'],
  },
};
test('method and HTTP verb retain distinct blast and live coverage', () => {
  for (const query of ['Order.java#list', 'GET /orders']) {
    const blast = computeBlastRadius(query, { codeMap: { apis } });
    assert.deepEqual(blast.affected.apis, ['GET /orders']);
    assert.equal(blast.evidencePaths[0].handler, 'Order.java#list');
  }
  assert.equal(reconcileExploreWithCodeMap({ endpoints: [{ endpoint: '/orders', method: 'POST' }] }, { apis }).matchedApisCount, 1);
});
test('one-hop declared relationships add specs, ambiguous schemas cannot be confirmed', () => {
  const entities = ['orders', 'accounts'].map((table) => ({ table, id: 'app.' + table }));
  const link = { type: 'FOREIGN_KEY', fromTable: 'orders', toTable: 'accounts' };
  const relationships = resolveRelations(entities, [link]);
  assert.equal(relationships[0].evidence, 'declared');
  const op = relatedOperations({ apis }, { relationships }, new Set(['GET /orders']), new Set(['orders']));
  assert.ok(op.candidates.some((c) => c.spec === 'tests/api/account.spec.ts'));
  entities.push({ table: 'accounts', id: 'auth.accounts' });
  assert.equal(resolveRelations(entities, [link])[0].evidence, 'ambiguous');
  assert.equal(resolveRelations(entities, [{ ...link, toSchema: 'app' }])[0].toId, 'app.accounts');
  const br = computeBlastRadius('accounts', { codeMap: { apis }, dataAtlas: { entities } });
  assert.ok(br.incomplete);
});
test('a QA edit invalidates same-HEAD caches, disk corruption cannot narrow', async (t) => {
  const { root, qa } = fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git('init', '-q');
  fs.writeFileSync(path.join(root, 'orders.js'), "app.get('/orders', handler);");
  git('add', 'orders.js');
  git('-c', 'user.name=Tester', '-c', 'user.email=qa@example.test', 'commit', '-qm', 'initial');
  const opts = { engine: 'builtin', refreshStale: true, skipWriteIfUnchanged: true, blast: 'GET /orders' };
  await syncLivingCodeMap(qa, opts);
  assert.equal(mapReadiness(qa, [root]).status, 'fresh');
  fs.writeFileSync(path.join(qa, 'tests/api/list.spec.ts'), "request.get('/orders')");
  assert.equal(mapReadiness(qa, [root]).reason, 'qa-inputs-changed');
  assert.equal((await computeImpact(root, { files: ['orders.js'] })).mode, 'full');
  const refreshed = await syncLivingCodeMap(qa, opts);
  assert.equal(refreshed.unchanged, false);
  assert.equal((await syncLivingCodeMap(qa, opts)).unchanged, true);
  fs.writeFileSync(path.join(qa, 'knowledge/graph-impact-index.json'), '{}');
  assert.equal((await computeImpact(root, { files: ['orders.js'] })).mode, 'full');
  assert.ok(fs.existsSync(path.join(qa, 'knowledge/previous/code-map.json')));
});
test('empty requirements, guessed POST and dangerous paths cannot become verified', (t) => {
  const { qa } = fixture(t);
  const matrix = buildRequirementTraceMatrix(qa);
  assert.equal(matrix.executionCoveragePct, null);
  assert.equal(matrix.coveragePct, 0);
  const schemas = writeInferredApiSchemas(qa, [], { pages: [{ mutationButtons: ['Create'], apisObserved: ['/orders'] }] });
  assert.equal(schemas.endpoints[0].sampleStatus, null);
  const observed = discoverCases(
    { apis },
    { pages: [{ route: '/logout' }, { route: '//other.example.com' }, { route: '/orders' }] },
    schemas,
    null,
    {}
  );
  assert.equal(observed.cases.length, 1);
  const stage = stageCases(qa, observed.cases, {}, 10);
  assert.equal(stage.added.length, 1);
  const f = path.join(qa, stage.added[0]);
  fs.appendFileSync(f, '// custom edit');
  assert.deepEqual(stageCases(qa, observed.cases, {}, 10).preserved, stage.added);
  assert.ok(fs.readFileSync(f, 'utf8').endsWith('// custom edit'));
  assert.throws(() => renderCase({ ...observed.cases[0], route: 'https://example.com/' }));
});
test('host and model choose only known actions without disclosing content or suppressing cases', async (t) => {
  const candidates = [
    { id: 'one', kind: 'ui', route: '/secret-identifier' },
    { id: 'two', kind: 'api' },
  ];
  const host = await decide(candidates, {}, { hostPlan: { priority: [1], strategy: 'full' } });
  assert.deepEqual(
    host.ordered.map((c) => c.id),
    ['two', 'one']
  );
  let body = '';
  const server = http.createServer(async (req, res) => {
    for await (const part of req) body += part;
    res.end(JSON.stringify({ choices: [{ message: { content: '{"priority":[999],"strategy":"skip"}' } }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const output = await decide(
    candidates,
    {},
    { env: { AITEST_AI_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1', AITEST_AI_MODEL: 'fixture' } }
  );
  assert.equal(output.evidence.failure, 'invalid-decision');
  assert.deepEqual(output.ordered, candidates);
  assert.doesNotMatch(body, /secret-identifier/);
});
test('history replay promotes useful priorities and reverses harmful ones', () => {
  const cases = [{ id: 'first' }, { id: 'second' }];
  const run = (memory, name, runId) =>
    learn(
      memory,
      cases,
      cases.map((c) => ({ title: c.id, status: c.id === name ? 'unexpected' : 'expected' })),
      runId
    );
  const m1 = run({}, 'second', '1');
  const m2 = run(m1, 'second', '2');
  assert.equal(m2.review.adopted, true);
  assert.equal(run(m2, 'first', '3').review.rollback, true);
  assert.equal(run(m2, 'first', '2'), m2);
});
test('repair keeps the same identifier and leaves business assertions alone', () => {
  const text = "await page.locator('#add').click();\nexpect(remaining).toBe(0);";
  assert.equal(repairLocator(text, 1), "await page.getByTestId('add').click();\nexpect(remaining).toBe(0);");
  assert.equal(repairLocator(text, 2), null);
});
test('metadata adapter imports keys only and disallows truncated or empty snapshots', () => {
  const raw = {
    schema: 'app',
    table: 'orders',
    column: 'customer_id',
    type: 'int',
    index: 'idx',
    position: 1,
    target: 'customers',
    rowData: 'private',
  };
  const result = metadataSnapshot(JSON.stringify(raw), 'MySQL');
  assert.equal(result.relations[0].toTable, 'customers');
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.throws(() => metadataSnapshot('', 'PostgreSQL'));
});
test('without explicit sandbox isolation no write access is granted', async (t) => {
  const { qa } = fixture(t);
  assert.equal(await sandboxLease(qa, 'not-a-lease', { TEST_ENV: 'production' }).allocate(), null);
});

test('autonomous loopback startup preserves validated app settings and rejects unsafe overrides', async (t) => {
  const { root } = fixture(t);
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const url = 'http://127.0.0.1:' + port;
  const ws = {
    command: 'node "server file.mjs"',
    url,
    timeoutMs: 10000,
    env: { PORT: port, APP_PORT: port, VITE_PROJECT: 'orders' },
  };
  fs.writeFileSync(
    path.join(root, 'server file.mjs'),
    `import http from 'node:http';
if (process.env.PORT !== process.env.APP_PORT || process.env.VITE_PROJECT !== 'orders' || process.env.AITEST_AI_API_KEY) process.exit(2);
http.createServer((req,res)=>res.end('ready')).listen(Number(process.env.PORT),'127.0.0.1');`
  );
  const signal = AbortSignal.timeout(15000);
  await assert.rejects(ensureServer(root, url, { webServer: { ...ws, env: { NODE_OPTIONS: 'bad' } } }, signal), /forbidden/);
  const close = await ensureServer(root, url, { webServer: ws }, signal);
  try {
    assert.equal(await (await fetch(url)).text(), 'ready');
  } finally {
    close();
  }
});

test('startup handles literal arguments without expansion', () => {
  assert.deepEqual(startupArgv('node \'main file.mjs\' --host="local app" ""'), ['node', 'main file.mjs', '--host=local app', '']);
  assert.deepEqual(startupArgv('node "C:\\app\\entry file.js"'), ['node', 'C:\\app\\entry file.js']);
  assert.throws(() => startupArgv('node "broken.js'), /quoting/);
});
test('new observation ids do not invalidate identical topology, operation changes do', (t) => {
  const { qa } = fixture(t);
  fs.mkdirSync(path.join(qa, 'reports'));
  const observe = (snapshotId, method) => {
    fs.writeFileSync(
      path.join(qa, 'reports/system-topology.json'),
      JSON.stringify({
        snapshotId,
        exploredAt: snapshotId,
        waitNotes: [snapshotId],
        pages: [{ route: '/orders', observedOperations: [method + ' /orders'] }],
      })
    );
    return qaInputs(qa);
  };
  assert.equal(observe('a', 'GET'), observe('b', 'GET'));
  assert.notEqual(observe('b', 'GET'), observe('c', 'POST'));
});

test('cancel propagates through both bootstrap installers', async (t) => {
  const { bootstrapWorkspaceCore } = await import('../../src/bootstrap.mjs');
  for (const stage of ['npm', 'chromium']) {
    const { root, qa } = fixture(t);
    const marker = path.join(qa, 'installing');
    const wait = "require('node:fs').writeFileSync('installing','1');setTimeout(()=>{},12000);";
    fs.writeFileSync(
      path.join(qa, 'package.json'),
      JSON.stringify({ name: 'local-install-fixture', version: '1.0.0', scripts: { install: 'node delay.cjs' } })
    );
    fs.writeFileSync(path.join(qa, 'delay.cjs'), wait);
    if (stage === 'chromium') {
      const pkg = path.join(qa, 'node_modules/playwright');
      fs.mkdirSync(pkg, { recursive: true });
      fs.writeFileSync(path.join(pkg, 'cli.js'), wait);
    }
    const ac = new AbortController();
    let startedAt = 0;
    const timer = setInterval(() => {
      if (!startedAt && fs.existsSync(marker)) {
        startedAt = Date.now();
        ac.abort();
      }
    }, 30);
    try {
      await assert.rejects(bootstrapWorkspaceCore({ target: root, signal: ac.signal, loop: 'none' }), { name: 'AbortError' });
      assert.ok(startedAt > 0 && Date.now() - startedAt < 8000, stage + ' did not cancel');
    } finally {
      clearInterval(timer);
    }
  }
});
