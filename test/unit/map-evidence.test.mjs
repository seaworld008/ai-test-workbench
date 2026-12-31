import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { syncLivingCodeMap } from '../../src/codemap/sync.mjs';
import { buildDataFlow, lookupFlow } from '../../src/codemap/data-flow.mjs';
import { buildMapSnapshot, diffMapSnapshots } from '../../src/codemap/evolution.mjs';
import {handleMcpJsonRpcMessage} from '../../src/mcp/protocol.mjs';
import {evaluate} from '../../scripts/bench-source-map.mjs';

const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const setup=t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'map 样本 '));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const repo=path.join(root,'api server');
  const qa=path.join(root,'qa');
  fs.mkdirSync(qa); fs.mkdirSync(repo);
  const write=(name,s)=>{
    const file=path.join(repo,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,s);
  };
  const git=(...args)=>execFileSync('git',['-C',repo,...args],{stdio:'pipe',encoding:'utf8'}).trim();
  const sync=opts=>syncLivingCodeMap(qa,{repo,engine:'builtin',noHtml:true,syncImpact:false,...opts});
  return {root,write,git,repo,qa,sync};
};

test('HTML data-source conforms to literal form sites and resolves exact backend aliases, never sibling forms',async t=>{
  const {write,sync}=setup(t);
  write('application/admin/controller/Picker.php',`<?php
class Picker {
 /** 选择会员 */
 public function members(){return $this->filter();}
 public function rooms(){return $this->filter();}
 private function filter(){return Db::name('room')->select();}
 public function other(){return Db::name('other')->find();}
}`);
  write('application/admin/view/sale/create.html',`<!-- <input data-source="picker/rooms"> -->
<input data-source="picker/members?type=1">
<select data-source="picker/{$name}"></select>
<script>var demo='<input data-source="picker/rooms">'</script>
<pre><input data-source="picker/rooms"></pre>
<input data-source="missing/lookup">
<input data-source="//outside.invalid/picker/rooms">`);
  write('application/admin/view/sale/change.html',"<input data-source = '/admin/picker/rooms'>");
  const out=await sync({flow:'Picker::filter',blast:'Picker#filter'});
  const cm=read(out.codeMapPath);
  assert.deepEqual(cm.routes['/admin/sale/create'].linkedApis.filter(x=>!x.includes('/sale/')),['/admin/picker/members']);
  assert.deepEqual(cm.routes['/admin/sale/change'].linkedApis.filter(x=>!x.includes('/sale/')),['/admin/picker/rooms']);
  assert.deepEqual(cm.apis['ANY /admin/picker/members'].linkedDbTables,['room']);
  assert.deepEqual(cm.apis['ANY /admin/picker/other'].linkedDbTables,['other']);
  assert.equal(out.flowQuery.seedCount,1);
  assert.deepEqual(out.blastResult.affected.routes.sort(),['/admin/sale/change','/admin/sale/create']);
  assert.equal(out.flowQuery.components.find(c=>c.api.endsWith('/members')).viewLine,2);
  assert.equal((await sync({flow:'选择会员'})).flowQuery.seedCount,1);
  const ops=read(out.featureMapPath).actions;
  assert.ok(ops.some(x=>x.title==='选择会员'&&x.routes.includes('/admin/sale/create')));
});

test('shortest reverse witnesses include same-site dispatch and exclude external hosts, other repos and siblings',()=>{
 const method=(owner,name,signals=[],repo='one')=>{
   const file=repo+'/'+owner+'.php';
   return {file,repo,name,className:owner,id:file+'#'+name,signals,startLine:1,endLine:10};
 };
 const start=method('Portal','open'), helper=method('Dispatch','send',[
   {kind:'HTTP',scope:'same-site',path:'/api/run',line:4,evidence:'B'},
   {kind:'HTTP',scope:'external',path:'/api/stop',line:5,evidence:'B'}]);
 const save=method('Ledger','run',[{kind:'DB',table:'items',operation:'insert',line:6,evidence:'B'}]);
 const other=method('Ledger','stop'),outside=method('Ledger','run',[],'two');
 const api=(n,p)=>({controllerFile:n.file,controllerMethod:n.name,path:p});
 const cm={apis:{'ANY /api/run':api(save,'/api/run'),'ANY /api/stop':api(other,'/api/stop'),'ANY /open':api(start,'/open')}};
 const phpGraph={nodes:[start,helper,save,other,outside],edges:[{fromId:start.id,toId:helper.id,line:3,evidence:'B',kind:'CALL'}],partialFiles:[]};
 const flow=buildDataFlow({phpGraph},cm,{},{},[]);
 const q=lookupFlow(flow,'items');
 assert.equal(q.seedCount,1);
 assert.deepEqual(q.paths.find(p=>p.api==='ANY /open')?.methodIds,[start.id,helper.id,save.id]);
 assert.equal(q.methods.length,3);
 assert.equal(lookupFlow(flow,'Ledger#run').ambiguous,true);
 assert.deepEqual(lookupFlow(flow,'one/Ledger.php#run').seedIds,[save.id]);
 assert.equal(lookupFlow(flow,'two/Ledger.php#run').edges.length,0);
 const direct=lookupFlow(flow,'/api/run');
 assert.deepEqual(direct.seedIds,[save.id]);
 assert.ok(direct.paths.some(p=>p.api==='ANY /open'&&p.steps.some(s=>s.kind==='HTTP')));
});

test('snapshot diff detects a removed internal edge with no API change, ignores line motion and marks legacy gaps',()=>{
 const edge={fromId:'a.php#one',toId:'c.php#two',kind:'CALL',line:5};
 const snap=edges=>buildMapSnapshot({codeMap:{apis:{'/one':{}}},flow:{edges}});
 const old=snap([edge]);
 const diff=diffMapSnapshots(old,snap([]));
 assert.equal(diff.changed,true);
 assert.equal(diff.calls.removed.length,1);
 assert.equal(diffMapSnapshots(old,snap([{...edge,line:99}])).changed,false);
 assert.equal(diffMapSnapshots({apis:['/one']},old).calls.comparable,false);
});

test('public map brief, pagination and read-only batch refuse stale or different roots without touching the index',async t=>{
 const {root,repo,write,git}=setup(t);
 const cli=(...args)=>spawnSync(process.execPath,['tools/aitest.mjs',...args,'--target',root,'--json'],{encoding:'utf8',maxBuffer:5e6});
 write('application/admin/controller/Members.php',`<?php class Members {
 public function lookup(){return Db::name('widgets')->find();}
 public function search(){return Db::name('widgets')->select();}
 }`);
 git('init','-q');git('add','.');git('-c','user.name=Test','-c','user.email=dev@example.invalid','-c','commit.gpgsign=false','commit','-qm','fixture');
 assert.equal(cli('init','--skip-install','--skip-browser','--name','demo').status,0);
 const build=cli('map','--repo',repo,'--no-html','--engine','builtin','--flow','Members#lookup','--brief');
 assert.equal(build.status,0,build.stdout.slice(0,500));
 assert.ok(Buffer.byteLength(build.stdout)<4096);
 const index=path.join(root,'qa/knowledge/code-map.json');
 const mtime=fs.statSync(index).mtimeMs;
 const args=['map','--read-only','--flow','widgets','--flow','Missing#x','--limit','1','--brief'];
 const first=JSON.parse(cli(...args).stdout);
 assert.equal(first.data.repos[0].commit,git('rev-parse','HEAD'));
 assert.equal(first.data.answers[0].page.total,2);
 assert.equal(first.data.answers[0].page.nextOffset,1);
 assert.ok(first.data.answers[1].reasons.includes('NO_MATCH'));
 const second=JSON.parse(cli(...args,'--offset','1').stdout);
 assert.notEqual(second.data.answers[0].seeds[0].id,first.data.answers[0].seeds[0].id);
 assert.equal(JSON.parse(cli(...args,'--repo',root).stdout).ok,false);
 write('untracked.php','<?php function changed(){}');
 const stale=JSON.parse(cli(...args).stdout);
 assert.equal(stale.ok,false);
 assert.equal(stale.blockerKind,'STALE_INDEX');
 assert.equal(fs.statSync(index).mtimeMs,mtime);
});

test('MCP read-only matches CLI from a pinned index, with bounded text, gated baseline and honest capability hints',async t=>{
 const {root,repo,write,git,sync}=setup(t);
 write('application/api/controller/Basket.php','<?php class Basket { public function show(){return $this->check();} private function check(){return 1;} }');
 write('application/api/controller/Large.php','<?php /*'+'a'.repeat(270000)+'*/ class Large { public function load(){return 1;} }');
 git('init','-q');git('add','.');git('-c','user.name=Test','-c','user.email=dev@example.invalid','-c','commit.gpgsign=false','commit','-qm','fixture');
 execFileSync(process.execPath,['tools/aitest.mjs','init','--target',root,'--skip-install','--skip-browser','--name','demo','--json']);
 const old=await sync({workspaceRoot:root});
 const baseline=path.join(root,'old map-snapshot.json');
 fs.copyFileSync(old.snapshotPath,baseline);
 write('application/api/controller/Basket.php','<?php class Basket { public function show(){return 0;} private function check(){return 1;} }');
 const fresh=await sync({workspaceRoot:root});
 const call=async args=>(await handleMcpJsonRpcMessage({jsonrpc:'2.0',id:1,method:'tools/call',
   params:{name:'aitest_map_sync',arguments:{target:root,readOnly:true,brief:true,syncBudgetMs:15000,...args}}},
   {workspaceRoots:[root]})).result;
 const result=await call({flow:'Basket#show',comparePath:baseline});
 const data=result.structuredContent.data;
 assert.equal(result.structuredContent.ok,true,result.content[0].text);
 assert.equal(data.revision,fresh.revision);
 assert.equal(data.comparison.removed.total,1);
 assert.ok(data.assessment.next.some(x=>x.rescan?.includes('application/api/controller/Large.php')));
 const terminal=JSON.parse(execFileSync(process.execPath,['tools/aitest.mjs','map','--target',root,'--read-only','--brief','--flow','Basket#show','--compare',baseline,'--json']));
 assert.deepEqual(data.answers,terminal.data.answers);
 assert.deepEqual(data.comparison,terminal.data.comparison);
 assert.equal(data.businessExecuted,0);
 const report=evaluate(path.join(root,'qa'),{labels:[]});
 assert.equal(report.checks.find(x=>x.name==='complete scan').pass,false);
 assert.ok(Buffer.byteLength(result.content[0].text)<=4096);
 assert.equal((await call({comparePath:path.resolve('package.json')})).structuredContent.ok,false);
});

test('directed writes have branch witnesses and relate actions across controllers only as suggestions',async t=>{
 const {write,sync}=setup(t);
 write('application/api/controller/Booking.php',[
  '<?php class Booking {','/** 顾客预订 */','public function reserve(){if($this->allowed){return $this->store();}}',
  'private function store(){return Db::name("seats")->insert([]);}','}'].join('\n'));
 write('application/api/controller/ReturnOrder.php','<?php class ReturnOrder { /** 释放 */ public function cancel(){return Db::name("seats")->delete();} }');
 const q=(await sync({flow:'预订'})).flowQuery;
 assert.equal(q.seedCount,1);
 assert.equal(q.writePaths[0].operation,'insert');
 assert.match(q.writePaths[0].steps[0].condition,/allowed/);
 assert.equal(q.relatedActions.find(a=>a.api.endsWith('/cancel')).evidence,'D');
 assert.ok(!q.endpoints.some(e=>e.api.endsWith('/cancel')));
});

test('two source roots with identical API and class names retain disjoint call paths, mark ambiguous binding',async t=>{
 const {root,write,repo,qa}=setup(t);
 const second=path.join(root,'second');
 const file='application/api/controller/Item.php';
 const sample=name=>'<?php class Item { public function run(){return $this->store();} private function store(){return Db::name("'+name+'")->find();} }';
 write(file,sample('first_records'));
 fs.mkdirSync(path.dirname(path.join(second,file)),{recursive:true});
 fs.writeFileSync(path.join(second,file),sample('second_records'));
 const res=await syncLivingCodeMap(qa,{repos:[repo,second],flow:'second_records',blast:'Item#store',engine:'builtin',noHtml:true});
 assert.equal(res.flowQuery.paths.length,1);
 assert.ok(res.flowQuery.paths[0].methodIds.every(id=>id.startsWith('second/')));
 assert.equal(res.flowQuery.endpoints[0].evidence,'UNKNOWN');
 assert.equal(res.blastResult.recommendedMode,'full');
 assert.ok(res.blastResult.analysisReasons.includes('ambiguous-target'));
});

test('snapshot is part of the published generation and cannot silently taint branch comparisons',async t=>{
 const {write,sync}=setup(t);
 write('Lib.php','<?php class Lib {function run(){return 1;}}');
 const a=await sync({flow:'Lib#run'});
 fs.writeFileSync(a.snapshotPath,'{}');
 const b=await sync({flow:'Lib#run'});
 assert.equal(b.unchanged,false);
 assert.equal(read(b.snapshotPath).codeMapRevision,b.revision);
});

test('high fan-out title search ranks direct actions and transaction evidence before controller neighbors',async t=>{
 const {write,sync}=setup(t);
 write('application/api/controller/First.php','<?php class First { /** 发货清单 */ public function listRows(){} }');
 write('application/api/controller/Last.php','<?php class Last { /** 确认发货 */ public function ship(){Db::startTrans(); Db::commit();} }');
 const q=(await sync({flow:'发货',limit:1})).flowQuery;
 assert.equal(q.page.total,2);
 assert.equal(q.actions[0].method,'application/api/controller/Last.php#ship');
 assert.equal(q.page.nextOffset,1);
});

test('FastAdmin mixed-case action URLs collapse to a single backend record after a targeted scan',async t=>{
 const {write,sync}=setup(t);
 const file='application/admin/controller/Picker.php';
 write(file,'<?php /*'+'x'.repeat(270000)+'*/ class Picker {public function searchByLabel(){}}');
 write('public/assets/js/backend/picker.js',"Table.api.init({extend:{search_url:'picker/searchByLabel'}})");
 const a=await sync({});
 assert.equal(a.apisCount,1);
 const b=await sync({rescan:[file]});
 assert.equal(b.apisCount,1);
 assert.equal(read(b.codeMapPath).apis['ANY /admin/picker/searchbylabel'].controllerFile,file);
});
