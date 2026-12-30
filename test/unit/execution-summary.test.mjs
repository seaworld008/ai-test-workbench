import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { beginRunLedger, finalizeRunLedger } from '../../src/ledger.mjs';
import { getExecutionSummary } from '../../src/codemap/execution-summary.mjs';
import { indexQaSpecs } from '../../src/codemap/spec-indexer.mjs';
import { discoverCases, recordKnowledge } from '../../src/autonomy/cases.mjs';
import { syncLivingCodeMap } from '../../src/codemap/sync.mjs';

function workspace(t, nested=false) {
  const host = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-scope-')));
  t.after(() => fs.rmSync(host, { recursive: true, force: true }));
  const qa = path.join(host, nested ? 'tools/qa' : 'qa');
  const file = path.join(qa, 'reports/results.json');
  for (const dir of ['knowledge','reports','tests/e2e','tests/smoke']) fs.mkdirSync(path.join(qa, dir), {recursive:true});
  fs.writeFileSync(path.join(qa, 'tests/e2e/home.spec.ts'), "test('ping @scaffold', async () => page.goto('/'))");
  fs.writeFileSync(path.join(qa, 'tests/e2e/stock.spec.ts'), "test('details', async () => page.goto('/stock'))");
  fs.writeFileSync(path.join(qa, 'tests/smoke/workbench.spec.ts'), "test('local @smoke', () => {})");
  const stock = path.join(host, 'stock.ts');
  fs.writeFileSync(stock, 'export const quantity = 10;');
  const map = { coverage:{totalRoutes:59, coveredRoutes:1}, meta: { sourceRepos: [host] } };
  const index = indexQaSpecs(qa);
  const summary = () => getExecutionSummary(qa, map, index);
  function run(acceptanceScope) {
    const {runId,runDir} = beginRunLedger(qa,{suite:'all',command:'test',repoDir:host});
    const spec = (title, status, attempts) => ({title, tests:[{status, results:attempts.map(status=>({status}))}]});
    const raw = { config:{metadata:{runId}}, suites:[
      {file:'e2e/home.spec.ts', specs:[spec('ping @scaffold','expected',['passed'])]},
      {file:'smoke/workbench.spec.ts', specs:[spec('local @smoke','expected',['passed'])]},
      {file:'tests/e2e/stock.spec.ts', specs:[
        spec('details','expected',['passed']), spec('edge','unexpected',['failed']),
        spec('retry','expected',['failed','passed']),spec('later','skipped',['skipped']),
      ]},
    ]};
    fs.writeFileSync(file, JSON.stringify(raw));
    finalizeRunLedger(qa,runId,{exitCode:1,acceptanceScope});
    return {runId, manifest:path.join(runDir,'manifest.json')};
  }
  return {summary,run,qa,file,map,stock};
}
test('static spec associations, scaffolds, workbench checks and business counts remain separate', t => {
  const {summary,run} = workspace(t);
  const initial = summary();
  assert.equal(initial.businessExecuted, 0);
  assert.equal(initial.scaffoldSpecs, 1);
  assert.equal(initial.linkedRoutes, 1);
  assert.equal(initial.binding, 'missing');
  run('local-workbench');
  const local = summary();
  assert.equal(local.verified,true);
  assert.equal(local.businessExecuted,0);
  assert.equal(local.executed,5);
  assert.equal(local.passed,3);
  const {runId} = run('business-e2e');
  const remote = summary();
  assert.equal(remote.runId,runId);
  assert.equal(remote.binding,'current');
  assert.equal(remote.scaffoldExecuted,1);
  assert.equal(remote.executed,5);
  assert.equal(remote.businessExecuted,3);
  assert.equal(remote.businessPassed,1);
  assert.equal(remote.businessFailed,1);
  assert.equal(remote.businessFlaky,1);
});
test('discovery separates policy exclusions from broken or redirected pages and never records unsafe URLs', () => {
  const pages = [
    { route: '/login', actualPath: '/login' },
    { route: '/account', hasPasswordInput: true },
    { route: '/signin', archetype: 'auth-portal' },
    { route: '/logout' },
    { route: '/reset-secret' },
    { route: '/orders', actualPath:'/login', hasPasswordInput:true },
    { route: '/broken' }, { route:'/catalog', actualPath:'/catalog' },
  ];
  const {cases,gaps} = discoverCases({}, {pages,brokenRoutes:[{route:'/broken'}]}, null, null, {});
  assert.deepEqual(cases.map(c => c.route), ['/catalog']);
  assert.deepEqual(gaps.map(g => g.kind), [
    'auth-portal-excluded', 'auth-portal-excluded', 'auth-portal-excluded',
    'unsafe-path-excluded', 'unsafe-path-excluded', 'unconfirmed-arrival', 'unconfirmed-arrival',
  ]);
  assert.doesNotMatch(JSON.stringify(gaps), /reset-secret|logout|login/);
});
test('legacy manifests stay readable but cannot establish signed business scope', t => {
  const {summary,run} = workspace(t);
  run();
  const r = summary();
  assert.equal(r.verified,true);
  assert.equal(r.scope,'unknown');
  assert.equal(r.businessExecuted,0);
});
test('out-of-snapshot results, stale code, altered scope, tampered run and external repos do not create business coverage', t => {
  const {summary,run,stock,file,map} = workspace(t);
  const {manifest} = run('business-e2e');
  assert.equal(summary().businessExecuted,3);
  const content = fs.readFileSync(stock);
  fs.writeFileSync(stock,'export const quantity = 20;');
  assert.equal(summary().businessExecuted,0);
  fs.writeFileSync(stock,content);
  map.meta.sourceRepos = [path.resolve('non-indexed-root')];
  assert.equal(summary().businessExecuted,0);
  map.meta.sourceRepos = [path.dirname(stock)];
  const raw=fs.readFileSync(file,'utf8');
  fs.writeFileSync(file, raw.replace('details','tampered'));
  assert.equal(summary().verified,false);
  fs.writeFileSync(file,raw);
  assert.equal(summary().verified,true);
  const m = JSON.parse(fs.readFileSync(manifest,'utf8'));
  m.acceptanceScope='local-workbench';
  fs.writeFileSync(manifest,JSON.stringify(m));
  assert.equal(summary().verified,false);
});
test('cached queries stop reporting a signed run after evidence changes', async t => {
  const {qa,run,file} = workspace(t);
  const readMap = () => JSON.parse(fs.readFileSync(path.join(qa,'knowledge/code-map.json'),'utf8'));
  // The runner syncs knowledge without modifying tracked impact rules after its run.
  const opts = {engine:'builtin',query:'stock',skipWriteIfUnchanged:true,syncImpact:false};
  run('business-e2e');
  const first = await syncLivingCodeMap(qa,opts);
  assert.equal(first.flowSummary.businessExecuted,3);
  assert.equal(readMap().execution.businessPassed,1);
  const second = await syncLivingCodeMap(qa,opts);
  assert.equal(second.unchanged,true);
  assert.equal(second.flowSummary.businessExecuted,3);
  fs.appendFileSync(file,' ');
  const last = await syncLivingCodeMap(qa,opts);
  assert.equal(last.flowSummary.businessExecuted,0);
  assert.equal(last.unchanged,false);
  assert.equal(readMap().execution.verified,false);
});
test('autonomy records aggregate the generated tests and retain their verified run scope', t => {
  const {qa} = workspace(t);
  const id = 'REQ-AUTO-ABC';
  const observed = {cases:[{id}], flows:[], gaps:[]};
  const staged = {records:{[id]:{file:'tests/e2e/stock.spec.ts'}}};
  const verdict = {ok:true,trustTier:'T1',acceptanceScope:'local-workbench',runId:'run-a'};
  const passed = {specTitle:'[' + id + ']',file:'e2e/stock.spec.ts', status:'expected',results:[{status:'passed'}]};
  const results = [passed,{...passed,status:'unexpected',results:[{status:'failed'}]}];
  const result = recordKnowledge(qa,observed,staged,verdict,results);
  assert.equal(result.verified,0);
  assert.equal(staged.records[id].state,'failed');
  const ok = recordKnowledge(qa,observed,staged,verdict,[passed]);
  assert.equal(ok.verified,1);
  assert.equal(ok.businessVerified,0);
  assert.equal(ok.acceptanceScope,'local-workbench');
  const e2e = recordKnowledge(qa,observed,staged,{...verdict,acceptanceScope:'business-e2e'},[passed]);
  assert.equal(e2e.businessVerified,1);
  const empty = recordKnowledge(qa,observed,staged,verdict,[{...passed,results:[]}]);
  assert.equal(empty.verified,0);
});

test('equivalent source and QA aliases preserve current scope but never cover a sibling or a child', t=>{
  const {run,qa,map,summary} = workspace(t);
  const aliases = fs.mkdtempSync(path.join(os.tmpdir(),'scope-alias-'));
  t.after(()=>fs.rmSync(aliases,{recursive:true,force:true}));
  const alias = path.join(aliases,'project');
  const host = path.dirname(qa);
  fs.symlinkSync(host,alias,process.platform==='win32'?'junction':'dir');
  const child=path.join(host,'child');
  fs.mkdirSync(child);
  run('business-e2e');
  map.meta.sourceRepos=[alias];
  assert.equal(summary().businessExecuted,3);
  const redirected = getExecutionSummary(path.join(alias,'qa'),map,indexQaSpecs(qa));
  assert.equal(redirected.businessExecuted,3);
  for (const other of [aliases,child]) {
    map.meta.sourceRepos=[alias,other];
    assert.equal(summary().verified,false);
    assert.equal(summary().businessExecuted,0);
  }
});

test('a nested QA workspace binds to the runner target for cold and cached map reads', async t=>{
  const {run,qa,stock}=workspace(t,true);
  const host=path.dirname(stock);
  const {runId}=run('business-e2e');
  const opts={engine:'builtin',query:'stock',workspaceRoot:host,skipWriteIfUnchanged:true,syncImpact:false};
  const first=await syncLivingCodeMap(qa,opts);
  assert.equal(first.flowSummary.businessExecuted,3);
  assert.equal(first.flowSummary.runId,runId);
  assert.deepEqual(JSON.parse(fs.readFileSync(first.codeMapPath)).meta.sourceRepos,[host]);
  const second=await syncLivingCodeMap(qa,opts);
  assert.equal(second.unchanged,true);
  assert.equal(second.flowSummary.businessExecuted,3);
  const wrong=await syncLivingCodeMap(qa,{...opts,workspaceRoot:path.dirname(qa)});
  assert.equal(wrong.flowSummary.businessExecuted,0);
});
