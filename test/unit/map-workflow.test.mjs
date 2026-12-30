import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { flowMarkdown, lookupFlow } from '../../src/codemap/data-flow.mjs';
import { projectHtml } from '../../src/codemap/project-viewer.mjs';
import { syncLivingCodeMap } from '../../src/codemap/sync.mjs';
import { hasPlaywrightChromium } from '../fixtures/playwright-env.mjs';

const file = 'backend/src/main/java/org/demo/NoticeService.java';
const id = file + '#refresh';
const query = 'NoticeService#refresh';
const method = {id,file,name:'refresh',className:'NoticeService',startLine:20,endLine:25,
  signals:[{kind:'SSE',operation:'send',line:22,evidence:'B'},{kind:'SSE',operation:'send',line:23,evidence:'B'}]};
const other = {...method, file:'backend/Assets.java', name:'run', id:'backend/Assets.java#run',className:'Assets',signals:[]};
const flow = {
  nodes:[other,method],
  edges:[{fromId:other.id,toId:id,kind:'CALL',line:10,evidence:'B'}], partialFiles:[],
  components:[], endpoints:[{api:'GET /notice/refresh',feature:'内容投放',file,handler:'refresh',methodIds:[id],evidence:'B'}],
  findings:[{rule:'STALE_PAGE',method:id,file,line:21,evidence:'B',reason:'A full first page can repeat.',verify:'Verify paging.'}],
  statements:[],routes:[],
  summary:{methods:2,edges:1,endpoints:1,components:0,componentCalls:0,signals:{SSE:2},partialFiles:0,findings:1,businessExecuted:0}
};
test('Java method aliases match exact owners, dotted packages and overloads, not suffix typos',()=>{
  for (const term of [query,'NoticeService.java#refresh',id,'org.demo.NoticeService#refresh','org.demo.NoticeService.refresh()','NoticeService.refresh']) {
    const q=lookupFlow(flow,term);
    assert.equal(q.status,'matched',term);
    assert.equal(q.seedCount,1);
    assert.equal(q.methods[0].id,id);
    assert.equal(q.endpoints[0].api,'GET /notice/refresh');
  }
  for(const miss of ['Bad.NoticeService#refresh','Service#refresh','NoticeService#ref','NoticeService#refreshExtra','UnknownService#doWork']){
    assert.equal(lookupFlow(flow,miss).status,'unmatched',miss);
  }
  const overloads={...flow,nodes:[20,40].map(n=>({...method,id:id+'@'+n,startLine:n}))};
  assert.equal(lookupFlow(overloads,query).seedCount,2);
  assert.equal(lookupFlow(overloads,id+'@40').seedCount,1);
});
test('signal categories select signal carriers, not substrings of class names or fields',()=>{
  const q=lookupFlow(flow,'SSE');
  assert.equal(q.seedCount,1);
  assert.equal(q.methods[0].id,id);
  assert.equal(q.methods[1].id,other.id,'upstream caller is still visible');
  assert.equal(q.signalCount,2);
  assert.deepEqual(q.seedIds,[id]);
  assert.equal(lookupFlow({...flow,nodes:[other]},'sse').status,'unmatched');
  assert.equal(lookupFlow(flow,'内容投放').seedCount,1);
});
test('flow markdown localizes review advice and keeps a stable rule identifier',()=>{
  assert.match(flowMarkdown(flow,'zh'),/STALE_PAGE.*页码/);
  assert.match(flowMarkdown(flow,'en'),/A full first page/);
});
test('no-html and changed locale cannot return missing or stale interactive reports',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'workbench-view-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const qa=path.join(dir,'qa');
  fs.mkdirSync(qa);
  fs.writeFileSync(path.join(dir,'Service.java'),'class Service { public void run(){} }');
  const opts={repo:dir,lang:'en',engine:'builtin',skipWriteIfUnchanged:true,flow:'Service#run'};
  await syncLivingCodeMap(qa,{...opts,noHtml:true});
  const cached=await syncLivingCodeMap(qa,{...opts,noHtml:true});
  assert.equal(cached.atlasViewerPath,undefined);
  assert.equal(cached.projectViewerPath,undefined);
  const first=await syncLivingCodeMap(qa,opts);
  assert.match(fs.readFileSync(first.projectViewerPath,'utf8'),/Project map/i);
  const zh=await syncLivingCodeMap(qa,{...opts,lang:'zh'});
  assert.match(fs.readFileSync(zh.projectViewerPath,'utf8'),/项目地图/);
  fs.rmSync(zh.projectViewerPath);
  const restored=await syncLivingCodeMap(qa,{...opts,lang:'zh'});
  assert.ok(fs.existsSync(restored.projectViewerPath));
});
test('offline map has correct method links, localized review, useful empty states and restorable search',async t=>{
  const modules=path.resolve('templates/playwright-qa/node_modules');
  if(!hasPlaywrightChromium(modules)) return t.skip('Chromium not installed');
  const {chromium}=createRequire(path.join(modules,'../package.json'))('playwright');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-viewer-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const doc=projectHtml(flow,{coverage:{},revision:1,meta:{scannedFiles:2},apis:{}},
    {features:[{name:'内容投放',module:'notice',id:'Notice',controllerFile:file}]},{entities:[]},'zh',[['backend','../backend']]);
  const target=path.join(dir,'index.html');
  fs.writeFileSync(target,doc);
  const browser=await chromium.launch({headless:true});
  t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:390,height:850}});
  p.setDefaultTimeout(4000);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('request',r=>{if(!r.url().startsWith('file:')) errors.push('unexpected request');});
  await p.goto(pathToFileURL(target).href);
  await p.locator('button.card').first().click();
  assert.equal(await p.locator('#nav [aria-current=true]').innerText(),'数据流');
  for(const s of [query,'SSE','内容投放','/notice/refresh']){
    await p.locator('#q').fill(s);
    assert.equal(await p.locator('#list details').count(),1,s);
    assert.match(await p.locator('#list').innerText(),/NoticeService/);
  }
  await p.locator('#q').fill('unrelated-search');
  assert.match(await p.locator('#list').innerText(),/没有匹配/);
  await p.locator('#nav button').nth(2).click();
  await p.locator('#q').fill('/notice/refresh');
  await p.locator('#mod').selectOption('notice');
  await p.locator('#list button').first().click();
  await p.getByRole('button',{name:'返回上一步'}).click();
  assert.equal(await p.locator('#q').inputValue(),'/notice/refresh');
  assert.equal(await p.locator('#mod').inputValue(),'notice');
  await p.locator('#nav button').nth(5).click();
  assert.match(await p.locator('#list').innerText(),/页码/);
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  assert.deepEqual(errors,[]);
});

test('lookup follows only bound XML statements and prioritizes exact review notes over neighbors',()=>{
  const calls={...flow,
    nodes:[other,{...method,signals:[{kind:'DB',operation:'read',table:'posts',file:'NoticeMapper.xml',line:7}]}],
    statements:[
      {file:'NoticeMapper.xml',id:'refresh',startLine:7,tables:['posts'],columns:{selected:['name']}},
      {file:'Other.xml',id:'refresh',startLine:7,tables:['unrelated']},
    ],
    findings:[{rule:'PUBLISH_LOG_ONLY',method:other.id},...flow.findings],
  };
  assert.deepEqual(lookupFlow(calls,query).statements.map(s=>s.file),['NoticeMapper.xml']);
  assert.equal(lookupFlow(calls,query).findings[0].method,id);
  assert.equal(lookupFlow(calls,'columns').status,'unmatched');
});

import {createCbmGraphProvider} from '../../src/codemap/providers/cbm-adapter.mjs';
import {compatibleGraphCache,resolveGraphSnapshot} from '../../src/codemap/providers/registry.mjs';
import {PINNED_CBM_VERSION} from '../../src/codemap/providers/engine-manifest.mjs';
test('graph sync and live queries reject mismatched versions before calling the sidecar',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-version-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const bin=path.join(dir,'mock.exe');
 fs.writeFileSync(bin,'mock');
 let instantiated=0;
 const ctx={binaryPath:bin,runtimeDir:path.join(dir,'rt'),cacheDir:path.join(dir,'cache'),
   runProcessImpl:async()=>({code:0,stdout:'codebase-memory-mcp v0.0.1',stderr:''}),
   clientFactory:()=>{instantiated++;throw Error('unexpected binary use');}};
 assert.equal(compatibleGraphCache({mode:'enriched',provider:'codebase-memory-mcp',version:'0.0.1'},'auto',{}),false);
 assert.equal(compatibleGraphCache({mode:'enriched',provider:'codebase-memory-mcp',version:PINNED_CBM_VERSION},'auto',{env:{}}),true);
 const provider=createCbmGraphProvider();
 const state=await provider.probe(ctx);
 assert.equal(state.blockerKind,'ENGINE_VERSION_MISMATCH');
 assert.ok(state.reason.includes(PINNED_CBM_VERSION));
 const fallback=await resolveGraphSnapshot([dir],{engine:'auto',ctx});
 assert.equal(fallback.meta.mode,'builtin-fallback');
 assert.match(fallback.meta.degradedReason,/pinned/);
 const query=await provider.queryComposite('Example',[dir],ctx);
 assert.equal(query.ok,false);
 assert.match(query.degradedReason,/pinned/);
 await assert.rejects(resolveGraphSnapshot([dir],{engine:'codebase-memory-mcp',strict:true,ctx}),/pinned/);
 assert.equal(instantiated,0);
});

test('SQL inferred from mapper annotations participates in endpoint and cached blast results',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'notice-mapper-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const qa=path.join(root,'qa');
 fs.mkdirSync(qa);
 const units={
   'ItemDO':'@TableName("items") public class ItemDO {}',
   'ItemMapper':'@Mapper public interface ItemMapper extends BaseMapper<ItemDO> { @Select("SELECT id FROM items") Long fetch(); }',
   'ItemController':'@RestController @RequestMapping("/items") public class ItemController { @Resource ItemMapper db; @GetMapping("/one") public Long read(){ return db.fetch(); } }',
 };
 for(const [name,body] of Object.entries(units))fs.writeFileSync(path.join(root,name+'.java'),'package demo;\n'+body);
 const opts={engine:'builtin',workspaceRoot:root,blast:'items',skipWriteIfUnchanged:true};
 const result=await syncLivingCodeMap(qa,opts);
 const cm=JSON.parse(fs.readFileSync(result.codeMapPath,'utf8'));
 const key='GET /items/one';
 assert.deepEqual(cm.apis[key].linkedDbTables,['items']);
 assert.ok(result.blastResult.affected.apis.includes(key));
 const cached=await syncLivingCodeMap(qa,opts);
 assert.equal(cached.unchanged,true);
 assert.ok(cached.blastResult.affected.apis.includes(key));
});

test('table blast traces a controller calling an inherited service operation with explicit imports',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'catalog-service-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const qa=path.join(root,'qa');
 fs.mkdirSync(qa);
 const units={
   'ItemDO':'package example.entity; @TableName("items") public class ItemDO {}',
   'ItemMapper':'package example.repository; import example.entity.ItemDO; @Mapper public interface ItemMapper extends BaseMapper<ItemDO> {}',
   'ItemService':[
     'package example.service;',
     'import com.baomidou.mybatisplus.extension.service.impl.ServiceImpl;',
     'import example.repository.ItemMapper;',
     'import example.entity.ItemDO;',
     '@Service public class ItemService extends ServiceImpl<ItemMapper, ItemDO> {}',
   ].join('\n'),
   'ItemController':'package example.web; import example.service.ItemService; @RestController class ItemController { @Resource private ItemService items; @GetMapping("/items") public Object read(){ return items.list(); } }',
 };
 for(const [name,body] of Object.entries(units))fs.writeFileSync(path.join(root,name+'.java'),body);
 const opts={engine:'builtin',workspaceRoot:root,blast:'items',skipWriteIfUnchanged:true};
 const result=await syncLivingCodeMap(qa,opts);
 const cm=JSON.parse(fs.readFileSync(result.codeMapPath,'utf8'));
 assert.deepEqual(cm.apis['GET /items'].linkedDbTables,['items']);
 assert.equal(cm.apis['GET /items'].backendEvidence,'C');
 assert.ok(result.blastResult.affected.apis.includes('GET /items'));
 assert.ok((await syncLivingCodeMap(qa,{...opts,blast:'ItemService.java'})).blastResult.affected.apis.includes('GET /items'));
});
