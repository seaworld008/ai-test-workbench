import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectMethod, replayPagination } from '../../src/codemap/flow-checks.mjs';
import { buildDataFlow, lookupFlow } from '../../src/codemap/data-flow.mjs';
import { projectHtml } from '../../src/codemap/project-viewer.mjs';

const src = [
  'void run() {',
  ' final int size = 20;',
  ' int page = 1;',
  ' q.setPageNo(page);',
  ' q.setPageSize(size);',
  ' do {',
  '    list = service.getPage(q);',
  '    page += 1;',
  ' } while (list.size() == size);',
  '}'
].join('\n');
const node={file:'service/S.java',name:'run',id:'service/S.java#run',startLine:1,endLine:10,signals:[]};
test('pagination findings carry evidence and a bounded, data-free replay, with negative controls',()=>{
  const hit=inspectMethod(node,src).find(r=>r.rule==='STALE_PAGE');
  assert.ok(hit);
  assert.equal(hit.line,4);
  assert.equal(hit.replay.pageSize,20);
  assert.deepEqual(hit.replay.samples.map(s=>s.rows),[0,1,19,20,21,40,41]);
  assert.deepEqual(hit.replay.samples.find(s=>s.rows===21).pages,[1,1,1]);
  assert.equal(hit.replay.samples.at(-1).missing,21);
  assert.equal(replayPagination(20).samples[2].stopped,false);
  for(const code of [src.replace('page += 1;', 'q.setPageNo(++page);'),src.replace('getPage(q)','getPage(other)'),src.replace('page += 1;','q.setPageNo(page += 1);'),src.replace('q.setPageNo(page);','// q.setPageNo(page);')]){
    assert.equal(inspectMethod(node,code).some(r=>r.rule==='STALE_PAGE'),false);
  }
});
test('an inferred failure remains a review candidate, not a tested product defect',()=>{
  const findings=inspectMethod(node,'void run(){ for (Item x : xs) {\n userMapper.selectById(x);\n Thread.sleep(1);\n} }');
  assert.ok(findings.some(f=>f.rule==='QUERY_IN_LOOP'));
  assert.ok(findings.some(f=>f.rule==='SERIAL_WAIT'));
  assert.ok(findings.every(f=>f.state==='review'));
});
test('flow evidence keeps call direction, provenance, operation and limits detached from tests',()=>{
  const end={...node,id:'p/Store.java#write',file:'p/Store.java',name:'write',signals:[{kind:'DB',operation:'insert',table:'ledger',line:8,evidence:'B'}]};
  const graph={nodes:[node,end],edges:[{fromId:node.id,toId:end.id,line:4,kind:'CALL',evidence:'B'}],partialFiles:[]};
  const cm={meta:{sourceRepos:[]},serviceChains:[],apis:{'GET /sample':{controllerFile:node.file,controllerMethod:node.name}},coverage:{},routes:{}};
  const flow=buildDataFlow({javaGraph:graph,javaFileInfos:{[node.file]:{methodUnit:{source:src}}}},cm,{features:[]},{entities:[]},[]);
  assert.ok(lookupFlow(flow,'ledger').methods.some(n=>n.name==='write'));
  assert.ok(lookupFlow(flow,'/sample').methods.some(n=>n.name==='run'));
  assert.ok(lookupFlow(flow,'ledger').edges.some(e=>e.fromId===node.id&&e.toId===end.id));
  assert.equal(lookupFlow(flow,'nothing_here').status,'unmatched');
  assert.equal(flow.summary.businessExecuted,0);
  assert.ok(flow.findings.some(f=>f.rule==='STALE_PAGE'));
  const html=projectHtml({...flow,findings:[{message:'</script><img onerror=x>'}]},cm,{features:[]},{entities:[]},'zh',[]);
  assert.ok(!html.includes('</script><img'));
  assert.ok(html.includes('ledger'));
});

import {sqlColumns} from '../../src/codemap/sql-columns.mjs';
import {scoreCalls} from '../../scripts/bench-source-map.mjs';
import {syncLivingCodeMap} from '../../src/codemap/sync.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
test('statement hints exclude literal values and map projection, predicates and assignments',()=>{
  assert.deepEqual(sqlColumns("SELECT a.id, a.status as state FROM log a WHERE tenant_id = #{tenantId} AND kind = 'SECRET'",'select'),
    {selected:['id','status'],assigned:[],filters:['tenant_id','kind']});
  assert.deepEqual(sqlColumns('UPDATE thing SET version = #{v}, status = 1 WHERE id = #{id}','update').assigned,['version','status']);
  assert.deepEqual(sqlColumns('INSERT INTO thing (id, name) VALUES(1,2)','insert').assigned,['id','name']);
});
test('frozen labels require both controls, unique judgments, and direct evidence',()=>{
 const a=['view','fetchTable','GET /table',true], b=['view','drop','DELETE /table',false];
 const c={view:'view',fn:'fetchTable',api:'GET /table',evidence:'B'};
 assert.equal(scoreCalls([a,b],[c]).pass,true);
 assert.equal(scoreCalls([a],[c]).pass,false);
 assert.equal(scoreCalls([a,b],[{...c,evidence:'D'}]).pass,false);
 assert.equal(scoreCalls([a,b],[c,{...c,fn:'drop',api:'DELETE /table'}]).fp,1);
 assert.throws(()=>scoreCalls([a,a],[c]),/Duplicate/);
});
test('cold sync, query, cached lookup and offline artifact integrity',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'flow-qa-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const qa=path.join(dir,'qa');
 fs.mkdirSync(qa);
 fs.writeFileSync(path.join(dir,'Printer.java'),'class Printer {\n public void dispatch() { System.out.println(42); }\n}');
 const opts={engine:'builtin',flow:'dispatch',repo:dir};
 const a=await syncLivingCodeMap(qa,opts);
 assert.equal(a.flowQuery.status,'matched');
 assert.equal(a.flowSummary.businessExecuted,0);
 assert.ok(fs.existsSync(a.dataFlowMdPath));
 assert.ok(fs.readFileSync(a.projectViewerPath,'utf8').includes('Printer.java'));
 const cached=await syncLivingCodeMap(qa,opts);
 assert.equal(cached.unchanged,true);
 assert.deepEqual(cached.flowQuery,a.flowQuery);
 // Plain impact lookups validate every artifact, but must not deserialize the full flow.
 const read=fs.readFileSync;
 let reads=0;
 try {
   fs.readFileSync=function(file,...args){
     if(file===a.dataFlowPath&&args[0]==='utf8')reads++;
     return read.call(this,file,...args);
   };
   const blast=await syncLivingCodeMap(qa,{repo:dir,engine:'builtin',blast:'Printer.java'});
   assert.equal(blast.unchanged,true);
   assert.deepEqual(blast.flowSummary,a.flowSummary);
   assert.equal(reads,0);
 } finally {fs.readFileSync=read;}
 fs.writeFileSync(a.dataFlowPath,'{}');
 const refreshed=await syncLivingCodeMap(qa,{...opts,skipWriteIfUnchanged:true});
 assert.equal(refreshed.unchanged,false);
 assert.equal(refreshed.flowQuery.status,'matched');
});
