import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {syncLivingCodeMap} from '../../src/codemap/sync.mjs';
import {registerCodeMapAdapter,unregisterCodeMapAdapter} from '../../src/codemap/registry.mjs';
import {TOOL_BY_NAME} from '../../src/mcp/registry.mjs';

function sample(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'index 增量 '));
  const qa=path.join(dir,'qa'),repo=path.join(dir,'source'),home=path.join(dir,'private');
  const prior=process.env.AITEST_DATA_DIR;
  process.env.AITEST_DATA_DIR=home;
  t.after(()=>{
    if(prior===undefined)delete process.env.AITEST_DATA_DIR;else process.env.AITEST_DATA_DIR=prior;
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
  });
  const write=(file,s)=>{
    fs.mkdirSync(path.dirname(path.join(repo,file)),{recursive:true});
    fs.writeFileSync(path.join(repo,file),s);
  };
  fs.mkdirSync(qa);
  const sync=opts=>syncLivingCodeMap(qa,{repo,incremental:true,engine:'builtin',noHtml:true,syncImpact:false,...opts});
  const read=name=>JSON.parse(fs.readFileSync(path.join(qa,'knowledge',name+'.json'),'utf8'));
  const facts=()=>{
    const cm=read('code-map');
    return [read('data-flow').fingerprint,read('data-atlas').entities,cm.apis,cm.serviceChains,cm.meta.scanCoverage,read('feature-map').actions];
  };
  return {qa,dir,repo,home,sync,read,write,facts};
}

test('a one-method edit reparses one file and cannot leave deleted PHP edges or stale Java evidence',async t=>{
  const {write,sync,read,facts,repo,home}=sample(t);
  const controller='application/api/controller/Launch.php';
  const body=name=>'<?php class Launch {public function show(){return Store::'+name+'();}}';
  write(controller,body('load'));
  write('Store.php',"<?php class Store {function load(){return Db::name('jobs')->find();} function stop(){return 0;} }");
  write('Notice.java','class Notice {void dispatch(String label){String key="NEVER_CACHE_THIS_VALUE";}}');
  write('src/views/X.vue','<template>NEVER_CACHE_THIS_VALUE</template>');
  const cold=await sync();
  assert.equal(cold.incremental?.parsed,4);
  const first=facts();
  assert.ok(read('data-flow').edges.some(e=>e.toId==='Store.php#load'));
  const hot=await sync();
  assert.equal(hot.incremental.reused,4);
  const queried=await sync({flow:'Store#load'});
  assert.equal(queried.incremental?.reused,4);
  assert.equal(queried.flowQuery.seedCount,1);
  assert.deepEqual(facts(),first);
  const stamp=fs.statSync(path.join(repo,controller)).mtime;
  write(controller,body('stop'));
  fs.utimesSync(path.join(repo,controller),stamp,stamp);
  const changed=await sync();
  assert.equal(changed.incremental.reused,3);
  assert.equal(changed.incremental.parsed,1);
  const f=read('data-flow');
  assert.ok(f.edges.some(e=>e.toId==='Store.php#stop'));
  assert.ok(!f.edges.some(e=>e.toId==='Store.php#load'));
  const edited=facts();
  const forced=await sync({force:true});
  assert.equal(forced.incremental.reused,0);
  assert.deepEqual(facts(),edited);
  for(const file of fs.readdirSync(home,{recursive:true})){
    const p=path.join(home,file);
    if(fs.statSync(p).isFile())assert.doesNotMatch(fs.readFileSync(p,'utf8'),/NEVER_CACHE_THIS_VALUE|<\?php|class Notice/);
  }
  fs.unlinkSync(path.join(repo,'Store.php'));
  const dropped=await sync();
  assert.ok(dropped.incremental.reused>=2);
  assert.ok(!read('data-flow').nodes.some(n=>n.file==='Store.php'));
  assert.ok(!read('data-flow').edges.some(e=>e.toId.startsWith('Store.php#')));
});

test('PHP prefix, frontend inventory and workspace changes invalidate dependent units',async t=>{
  const {write,sync,repo,dir,read,facts}=sample(t);
  const prefix=p=>write('application/database.php',"<?php return ['prefix'=>'"+p+"'];");
  prefix('a_');
  write('Repo.php',"<?php class Repo {function read(){return Db::name('things')->find();}}");
  write('src/routes.ts',"import { get } from './api'; export const list=()=>get();");
  await sync();
  prefix('b_');
  const delta=await sync();
  assert.equal(delta.incremental.reused,1);
  assert.equal(read('data-flow').nodes.find(n=>n.name==='read').signals[0].table,'b_things');
  write('src/api.ts',"export const get=()=>fetch('/items');");
  const plus=await sync();
  assert.equal(plus.incremental.parsed,2);
  const expected=facts();
  await sync({force:true});
  assert.deepEqual(facts(),expected);
  const second=path.join(dir,'second','source');
  await fs.promises.cp(repo,second,{recursive:true});
  assert.equal((await sync({repo:second})).incremental.reused,0);
});

test('cache corruption and plugin adapters cause recomputation and never suppress scan issues',async t=>{
  const {write,sync,home,read}=sample(t);
  write('Small.php','<?php class Small {public function run(){}}');
  write('Big.php','<?php /*'+'x'.repeat(270000)+'*/ class Big {function run(){}}');
  const first=await sync();
  assert.equal(first.incremental?.parsed,1);
  assert.equal(first.scanCoverage.skipped,1);
  const root=path.join(home,'map-cache');
  const files=fs.readdirSync(root);
  assert.equal(files.length,1);
  fs.writeFileSync(path.join(root,files[0]),'{"garbage":true}');
  const next=await sync();
  assert.equal(next.incremental.reused,0);
  assert.ok(next.incremental.reason);
  const plus=await sync({rescan:['Big.php']});
  assert.equal(plus.incremental.reused,1);
  assert.equal(plus.scanCoverage.skipped,0);
  assert.ok(read('data-flow').nodes.find(n=>n.file==='Big.php'));
  let runs=0;
  const name=registerCodeMapAdapter('backend',{id:'fixture-custom',extract:()=>{runs++;return null;}});
  t.after(()=>unregisterCodeMapAdapter('backend',name));
  assert.equal((await sync()).incremental.reused,0);
  assert.equal(runs,2);
});

test('incremental mode is opt-in and reaches both map entry points',async t=>{
  const {dir,repo,write,home,sync}=sample(t);
  write('A.java','class A { public void walk(){} }');
  const off=await sync({incremental:false});
  assert.equal(off.incremental,undefined);
  assert.equal(fs.existsSync(path.join(home,'map-cache')),false);
  const entry=TOOL_BY_NAME.get('aitest_map_sync');
  assert.equal(entry.inputSchema.properties.incremental?.type,'boolean');
  const target=path.join(dir,'isolated');
  fs.mkdirSync(target);
  const run=(...more)=>spawnSync(process.execPath,['tools/aitest.mjs',...more,'--target',target,'--json'],{encoding:'utf8'});
  assert.equal(run('init','--name','demo','--skip-install','--skip-browser').status,0);
  const args=entry.buildCliArgs({repo,incremental:true,noHtml:true,engine:'builtin'},target,'en');
  assert.ok(args.includes('--incremental'));
  const result=spawnSync(process.execPath,['tools/aitest.mjs',...args],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).data.incremental.parsed,1);
  assert.equal(run('map','--read-only','--incremental').status,64);
});
