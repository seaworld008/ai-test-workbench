import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {syncLivingCodeMap} from '../../src/codemap/sync.mjs';
import {agentAnswer} from '../../src/codemap/map-answer.mjs';
import {publishMap, qaInputs} from '../../src/codemap/checkpoint.mjs';
import * as flowApi from '../../src/codemap/data-flow.mjs';

async function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'query 多仓 '));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const repo=path.join(root,'project'),qa=path.join(root,'qa');
  const dir=path.join(repo,'application/api/controller');
  fs.mkdirSync(dir,{recursive:true});
  fs.mkdirSync(qa);
  fs.writeFileSync(path.join(dir,'Inventory.php'),[
    '<?php class Inventory {',
    '/** 新增库存 */ public function open(){return $this->persist();}',
    'private function persist(){return Db::name("items")->insert([]);}',
    '/** 列表 */ public function listItems(){return Db::name("items")->select();}',
    '}'
  ].join('\n'));
  const git=(...args)=>execFileSync('git',['-C',repo,...args],{stdio:'pipe'});
  git('init','-q');git('add','.');
  git('-c','user.name=Test','-c','user.email=sample@example.invalid','-c','commit.gpgsign=false','commit','-qm','fixture');
  const sync=options=>syncLivingCodeMap(qa,{repo,engine:'builtin',noHtml:true,syncImpact:false,...options});
  const flows=['Inventory#persist','items','unknown'];
  const built=await sync({flows});
  const read=options=>sync({...options,readOnly:true});
  return {qa,built,read,flows};
}

// Count full-file reads separately from streaming integrity checks. A large
// skipped JSON artifact remains part of the atomic generation digest.
async function observe(fn) {
  const json=[],streams=[];
  const read=fs.readFileSync,open=fs.openSync;
  fs.readFileSync=function(file,...args) {
    if(typeof file==='string'&&path.basename(path.dirname(file))==='knowledge')json.push(path.basename(file));
    return read.call(this,file,...args);
  };
  fs.openSync=function(file,...args) {
    if(typeof file==='string'&&path.basename(path.dirname(file))==='knowledge')streams.push(path.basename(file));
    return open.call(this,file,...args);
  };
  try{return {result:await fn(),json,streams};}
  finally{fs.readFileSync=read;fs.openSync=open;}
}

test('brief and full read-only flow preserve witnesses, and load only the necessary JSON',async t=>{
  const {built,flows,read}=await fixture(t);
  const opts={brief:true,flows};
  const brief=await observe(()=>read(opts));
  const detail=await observe(()=>read({flows}));
  assert.deepEqual(detail.result.flowQueries,built.flowQueries);
  assert.deepEqual(agentAnswer(brief.result,opts).answers,agentAnswer(detail.result,opts).answers);
  assert.deepEqual(brief.result.flowSummary,built.flowSummary);
  assert.equal(brief.result.apisCount,built.apisCount);
  assert.equal(brief.result.serviceChainsCount,built.serviceChainsCount);
  assert.equal(brief.result.openDefects,built.openDefects);
  for(const run of [brief,detail]) {
    for(const file of ['code-map','metrics-cookbook','graph-impact-index','data-atlas','map-snapshot']){
      assert.equal(run.json.includes(file+'.json'),false,file);
      assert.equal(run.streams.filter(x=>x===file+'.json').length,1,file);
    }
    assert.equal(run.json.filter(x=>x==='data-flow.json').length,1);
  }
  assert.equal(brief.json.includes('feature-map.json'),false);
  assert.equal(detail.result.flowQueries[1].actions.length,1);
  const full=await read({flow:'新增库存'}), han=await read({brief:true,flow:'新增库存'});
  assert.deepEqual(agentAnswer(han,opts).answers,agentAnswer(full,opts).answers);
});

test('metadata-only, ask, blast and composite select different artifact sets',async t=>{
  const {read}=await fixture(t);
  const reads=async options=>(await observe(()=>read(options))).json
    .filter(s=>!['sync-state.json','map-evolution.json'].includes(s)).sort();
  assert.deepEqual(await reads({}),[]);
  assert.deepEqual(await reads({ask:'volume'}),['metrics-cookbook.json']);
  const composite=['code-map.json','data-atlas.json','feature-map.json','graph-impact-index.json'];
  assert.deepEqual(await reads({blast:'Inventory#persist'}),composite);
  assert.deepEqual(await reads({query:'items'}),composite);
});

test('read-only verifies omitted artifact bytes, QA input changes and older generations',async t=>{
  const {qa,built,read}=await fixture(t);
  const before=fs.readFileSync(built.dataAtlasPath);
  fs.appendFileSync(built.dataAtlasPath,' ');
  await assert.rejects(read({brief:true,flow:'items'}),/INDEX_UNAVAILABLE/);
  fs.writeFileSync(built.dataAtlasPath,before);
  const evo=JSON.parse(fs.readFileSync(built.mapEvolutionPath,'utf8'));
  delete evo.queryView;
  fs.writeFileSync(built.mapEvolutionPath,JSON.stringify(evo));
  publishMap(qa,JSON.parse(fs.readFileSync(built.codeMapPath,'utf8')),[],qaInputs(qa));
  assert.deepEqual((await read({flow:'items'})).flowQuery,built.flowQueries[1]);
  fs.mkdirSync(path.join(qa,'tests'));
  fs.writeFileSync(path.join(qa,'tests/change.spec.ts'),'// a new test');
  await assert.rejects(read({brief:true,flow:'items'}),/STALE_INDEX/);
});

test('read-only checks MCP source boundaries before inspecting a cached external source tree',async t=>{
  const {qa}=await fixture(t);
  const repo=path.join(path.dirname(qa),'project');
  const original=fs.readdirSync;
  let listed=false;
  fs.readdirSync=function(dir,...args){
    if(dir===repo)listed=true;
    return original.call(this,dir,...args);
  };
  try{
    await assert.rejects(syncLivingCodeMap(qa,{readOnly:true,brief:true,atlasRoots:[qa],flow:'items'}),/outside workspace/);
    assert.equal(listed,false);
  }finally{fs.readdirSync=original;}
});

test('brief mode rejects generation switches during a query without rewriting artifacts',async t=>{
  const {qa,read,built}=await fixture(t);
  const marker=path.join(qa,'knowledge','sync-state.json');
  const original=fs.readFileSync;
  const snapshot=fs.readFileSync(marker,'utf8');
  fs.readFileSync=function(file,...args){
    if(file===built.dataFlowPath){
      const update={...JSON.parse(snapshot),revision:built.revision+1};
      fs.writeFileSync(marker,JSON.stringify(update));
    }
    return original.call(this,file,...args);
  };
  try{
    await assert.rejects(read({brief:true,flow:'items'}),/STALE_INDEX/);
  }finally{fs.readFileSync=original;}
});

test('batch traversal builds one bidirectional index, matching single calls without mutating the graph',async t=>{
  const {built}=await fixture(t);
  const graph=JSON.parse(fs.readFileSync(built.dataFlowPath,'utf8'));
  const terms=['Inventory#persist','items','Inventory.php#open','/api/inventory/open','DB','新增库存','absent'];
  const expected=terms.map(term=>flowApi.lookupFlow(graph,term,{limit:1}));
  let traversals=0;
  const edges=graph.edges;
  const copy={...graph,edges:new Proxy(edges,{get(target,key){
    if(key===Symbol.iterator)traversals++;
    return Reflect.get(target,key);
  }})};
  const answers=flowApi.lookupFlows(copy,terms,{limit:1});
  assert.deepEqual(answers,expected);
  assert.equal(traversals,1);
  assert.deepEqual(graph,JSON.parse(fs.readFileSync(built.dataFlowPath,'utf8')));
});
