import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildGraphImpactIndex, computeImpact, evaluateGraphAssistedImpact, evaluateImpactForFiles, runImpactCommand } from '../../src/impact.mjs';
import { indexQaSpecs } from '../../src/codemap/spec-indexer.mjs';
import { publishMap, qaInputs } from '../../src/codemap/checkpoint.mjs';
import { collectRepoRevisions } from '../../src/codemap/evolution.mjs';
import { syncLivingCodeMap } from '../../src/codemap/sync.mjs';

const health = 'tests/api/health.spec.ts';
const receipt = 'tests/e2e/receipt.spec.ts';
const source = 'application/common/controller/Api.php';
const template = file => fs.readFileSync(new URL('../../templates/playwright-qa/' + file, import.meta.url), 'utf8');
const business = "test('refund', async ({request})=>{const r=await request.post('/refund'); expect(r.status()).toBe(200)})";

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'impact 证据-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const qa = path.join(root, 'qa');
  const write = (file, value) => {
    const dest = path.join(qa, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, typeof value === 'string' ? value : JSON.stringify(value));
  };
  write('playwright.config.ts', 'export default {}');
  write(health, template(health));
  const impact = (...files) => computeImpact(root, { files });
  return { root, qa, write, impact };
}

test('an Api directory hit on the bundled health check is advisory, with a gap and no execution', async t => {
  const { impact } = fixture(t);
  const result = await impact(source);
  assert.equal(result.mode, 'full');
  assert.deepEqual(result.specs, []);
  assert.ok(result.weakMatches.some(m => m.spec === health && m.reason === 'scaffold' && /stem-match/.test(m.via)));
  assert.ok(result.coverageGaps.includes(source));
  assert.equal(result.businessExecuted, 0);
  assert.equal(result.regressionPlan.scenarios[0].file, source);
});

test('the CLI first screen separates recommendations and gaps from zero execution and strips terminal controls', async t => {
  const { root } = fixture(t);
  const lines = [];
  t.mock.method(console, 'log', (...args) => lines.push(args.join(' ')));
  const code = await runImpactCommand({ target: root, files: [source, 'untrusted\u202e\u001b[31m.php'], lang: 'zh' });
  const text = lines.join('\n');
  assert.equal(code, 0);
  assert.match(text, /业务测试执行 0/);
  assert.match(text, /优先验证/);
  assert.match(text, /待补证据/);
  assert.match(text, /scaffold/);
  assert.doesNotMatch(text, /[\u001b\u202e]/);
});

test('a weak basename match cannot close a different branch or join a previously selected test', async t => {
  const { impact, write } = fixture(t);
  write(receipt, business);
  write('impact-map.json', { rules: [{ match: 'store.php', specs: [receipt] }] });
  const result = await impact('store.php', 'unrelated/Receipt.php');
  assert.equal(result.mode, 'full');
  assert.ok(result.weakMatches.some(m => m.spec === receipt && m.reason === 'stem-only'));
  assert.ok(result.coverageGaps.includes('unrelated/Receipt.php'));
});

test('template content stays advisory through manual, derived, code-map, and symbol paths', async t => {
  const { root, qa, write, impact } = fixture(t);
  const home = 'tests/e2e/home.spec.ts';
  const smoke = 'tests/smoke/workbench.spec.ts';
  for (const file of [home, smoke]) write(file, template(file));
  write(receipt, business);
  write('impact-map.json', { rules: [{ match: 'backend/**', specs: [health] }] });
  write('knowledge/impact-map.auto.json', { rules: [{ match: 'examples.ts', specs: [home] }] });
  const cm = { routes: { '/offline': { route: '/offline', frontendFile: 'Demo.vue', coveringSpecs: [smoke] } } };
  write('knowledge/code-map.json', cm);
  for (const file of ['backend/api.ts', 'examples.ts', 'Demo.vue']) assert.equal((await impact(file)).mode, 'full', file);
  const graph = buildGraphImpactIndex({ globalComponents: [{ file: 'Menu.vue', name: 'Menu', complete: true, consumers: ['Demo.vue'] }] },
    { meta: { coverage: { clean: true } } }, cm);
  write('knowledge/graph-impact-index.json', graph);
  assert.equal(evaluateImpactForFiles(['Menu.vue'], qa, root).mode, 'full');
  assert.deepEqual((await impact('qa/' + smoke)).specs, [smoke], 'an explicit spec edit is still testable');
  write(health, business);
  assert.deepEqual((await impact('backend/api.ts')).specs, [health], 'same name, explicit business rule and different content');
});

test('commented-out spec routes cannot establish business coverage', t => {
  const { qa, write } = fixture(t);
  write(receipt, "// page.goto('/demo')\n/* request.delete('/old') */\n" + business);
  const indexed = indexQaSpecs(qa);
  const spec = indexed.find(s => s.specFile === receipt);
  assert.deepEqual(spec.uiRoutes, []);
  assert.deepEqual(spec.apiPaths, ['/refund']);
  assert.equal(indexed.find(s => s.specFile === health).scaffold, true);
});

test('an incomplete reverse scan cannot narrow a source change or a QA helper change', t => {
  const { root, qa, write } = fixture(t);
  write(receipt, business);
  write('impact-map.json', { rules: [{ match: 'leaf.ts', specs: [receipt] }] });
  const large = '/*' + 'x'.repeat(512 * 1024) + '*/';
  fs.writeFileSync(path.join(root, 'leaf.ts'), 'export const id = 0;');
  fs.writeFileSync(path.join(root, 'Chunk.ts'), large + "import { id } from './leaf';");
  const changed = evaluateImpactForFiles(['leaf.ts'], qa, root);
  assert.equal(changed.mode, 'full');
  assert.equal(changed.fallbackReason, 'incomplete-import-graph');
  assert.ok(changed.coverageGaps.includes('Chunk.ts'));
  write('tests/helpers/util.ts', 'export const id = 0;');
  write(receipt, "import { id } from '../helpers/util';\n" + business);
  write('tests/helpers/Chunk.ts', large + "import { id } from './util';");
  const helper = evaluateImpactForFiles(['qa/tests/helpers/util.ts'], qa, root);
  assert.equal(helper.mode, 'full');
  assert.equal(helper.fallbackReason, 'incomplete-import-graph');
});

test('stale generated rules cannot narrow an unmapped change from a later branch', async t => {
  const { impact, write } = fixture(t);
  write(receipt, business);
  write('knowledge/code-map.json', { routes: {}, apis: {} });
  const old = { autoGenerated: true, match: ['src/Drawer.ts'], specs: [receipt] };
  write('knowledge/impact-map.auto.json', { rules: [old] });
  write('impact-map.json', { rules: [old] });
  assert.equal((await impact('src/Drawer.ts')).mode, 'full');
});

test('a real mapped controller and helper select the business test until another caller lacks coverage', async t => {
  const { root, qa, write, impact } = fixture(t);
  const controller = 'application/api/controller/Wallet.php';
  const helper = 'application/common/library/Store.php';
  const handler = methods => {
    fs.mkdirSync(path.dirname(path.join(root, controller)), { recursive: true });
    fs.writeFileSync(path.join(root, controller), '<?php namespace app\\api\\controller; use app\\common\\library\\Store; class Wallet { ' + methods + ' }');
  };
  fs.mkdirSync(path.dirname(path.join(root, helper)), { recursive: true });
  fs.writeFileSync(path.join(root, helper), '<?php namespace app\\common\\library; class Store { public static function save(){return Db::name("cash")->insert();} }');
  const submit = 'public function spend(){return Store::save();}';
  handler(submit);
  write(receipt, business.replace('/refund', '/api/wallet/spend'));
  const sync = () => syncLivingCodeMap(qa, { engine: 'builtin', noHtml: true, force: true });
  await sync();
  for (const file of [controller, helper]) {
    const result = await impact(file);
    assert.equal(result.mode, 'targeted');
    assert.deepEqual(result.specs, [receipt]);
    assert.equal(result.graphEngine.selection, 'builtin-requested');
    assert.equal(result.businessExecuted, 0);
  }
  handler(submit + ' public function revoke(){return Store::save();}');
  await sync();
  const changed = await impact(helper);
  assert.equal(changed.mode, 'full');
  assert.equal(changed.regressionPlan.scenarios[0].api, 'ANY /api/wallet/revoke');
  assert.deepEqual(changed.regressionPlan.uncoveredBranches, ['ANY /api/wallet/revoke']);
});

test('the PHP graph propagates changed helper hunks to exact controllers and refuses a missing branch', () => {
  const helper = 'util/Repository.php', controller = 'api/Handler.php';
  const node = (file, name) => ({ file, name, id: file + '#' + name, startLine: 3, endLine: 8, signals: [] });
  const store = node(helper, 'save'), submit = node(controller, 'submit'), cancel = node(controller, 'cancel');
  const src = {
    phpGraph: { nodes: [store, submit, cancel], edges: [{ fromId: submit.id, toId: store.id }], partialFiles: [] },
    backendEndpoints: [submit, cancel].map(n => ({ file: controller, handler: n.name, method: 'POST', path: '/' + n.name })),
  };
  const evaluate = () => evaluateGraphAssistedImpact({
    graphIndex: buildGraphImpactIndex(src, { meta: { coverage: { clean: true } } },
      { apis: { 'POST /submit': { path: '/submit', method: 'POST', coveringSpecs: [receipt] } } }),
    changedFiles: [helper], diffHunks: { [helper]: [{ startLine: 5, endLine: 6 }] }, allSpecs: [receipt],
  });
  assert.equal(evaluate().eligible, true);
  assert.deepEqual(evaluate().matchedSpecs, [receipt]);
  src.phpGraph.edges.push({ fromId: cancel.id, toId: store.id });
  assert.equal(evaluate().eligible, false);
  src.phpGraph.partialFiles.push(helper);
  assert.match(evaluate().reason, /coverage-gap/);
});

test('symbol matching never reuses a GET-only spec for POST at the same path', () => {
  const sourceIndex = {
    javaGraph: { nodes: [{ id: 'Api.java#submit', file: 'Api.java', name: 'submit', startLine: 4, endLine: 6, signals: [] }] },
    backendEndpoints: [{ file: 'Api.java', handler: 'submit', method: 'POST', path: '/receipt' }],
  };
  const cm = { apis: { 'GET /receipt': { method: 'GET', path: '/receipt', coveringSpecs: [receipt] },
    'POST /receipt': { method: 'POST', path: '/receipt', coveringSpecs: [] } } };
  const graphIndex = buildGraphImpactIndex(sourceIndex, { meta: { coverage: { clean: true } } }, cm);
  const result = evaluateGraphAssistedImpact({ graphIndex, changedFiles: ['Api.java'], diffHunks: { 'Api.java': [{ startLine: 4, endLine: 4 }] } });
  assert.equal(result.eligible, false);
});

test('bounded suggestions retain a shortest upstream condition without promoting a shared-table peer', async t => {
  const { root, qa, write, impact } = fixture(t);
  const file = 'util/Payment.php';
  write(receipt, business);
  write('impact-map.json', { rules: [{ match: file, specs: [receipt] }] });
  const api = 'POST /refund';
  const handler = 'api/Refund.php#submit';
  const cm = { revision: 1, meta: { scanCoverage: { complete: false } }, apis: {
    [api]: { controllerFile: 'api/Refund.php', controllerMethod: 'submit', linkedDbTables: ['payments','accounts'], coveringSpecs: [health] },
    'GET /accounts': { controllerFile: 'api/Accounts.php', controllerMethod: 'list', linkedDbTables: ['accounts'] },
    'GET /stock': { controllerFile: 'api/Stock.php', controllerMethod: 'query', linkedDbTables: ['payments'] },
  } };
  write('knowledge/code-map.json', cm);
  write('knowledge/graph-impact-index.json', buildGraphImpactIndex());
  write('knowledge/data-atlas.json', { entities: [{ table: 'payments', codeFiles: [file] }] });
  write('knowledge/map-evolution.json', { latestRevisions: collectRepoRevisions([root], { excludePaths: [qa] }) });
  for (const n of ['feature-map', 'metrics-cookbook', 'map-snapshot']) write('knowledge/' + n + '.json', {});
  write('knowledge/data-flow.json', {
    nodes: [{ id: file + '#save', file, startLine: 5, signals: [] }, { id: handler, file: 'api/Refund.php', startLine: 3, signals: [] }],
    edges: [{ fromId: handler, toId: file + '#save', line: 8, condition: 'approved', evidence: 'C' }],
    endpoints: [{ api, file: 'api/Refund.php', handler: 'submit', methodIds: [handler] }],
  });
  publishMap(qa, cm, [], qaInputs(qa));
  const result = await impact(file);
  assert.equal(result.mode, 'full');
  assert.ok(result.coverageGaps.includes('scan-incomplete'));
  // The caller reads accounts independently. That table does not belong to Payment.
  assert.deepEqual(result.regressionPlan.scenarios.map(s=>s.api),[api,'GET /stock']);
  const [first, peer] = result.regressionPlan.scenarios;
  assert.equal(first.api, api);
  assert.equal(first.path[0].condition, 'approved');
  assert.equal(first.path[0].line, 8);
  assert.deepEqual(first.specs, [], 'a file rule does not prove coverage of an individual branch');
  assert.equal(peer.evidence, 'D');
  assert.equal(peer.reason, 'shared-table');
  assert.ok(result.regressionPlan.uncoveredBranches.includes(api));
  assert.equal(result.businessExecuted, 0);
  write(receipt, business + '\n');
  const stale = await impact(file);
  assert.equal(stale.mode, 'full');
  assert.ok(stale.coverageGaps.includes('qa-inputs-changed'));
  assert.ok(stale.regressionPlan.scenarios.every(s => !s.api));
});
