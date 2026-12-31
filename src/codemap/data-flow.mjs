// @ts-check
import {inspectMethod} from './flow-checks.mjs';
import {flowSelector,localFinding} from './flow-search.mjs';
import crypto from 'node:crypto';
import {linkPhpHttp,methodGraph} from './php-links.mjs';
import {relatedTitle} from './action-evidence.mjs';

/** @param {any} index @param {any} cm @param {any} fm @param {any} atlas @param {any[]} specs */
export function buildDataFlow(index,cm,fm,atlas,specs) {
  const statements=(index.mybatisXmlLinks||[]).flatMap((/** @type {any} */ x)=>x.statements.map((/** @type {any} */ s)=>({file:x.file,mapper:x.mapperFile,...s})));
  const graph=methodGraph(linkPhpHttp(index.phpGraph,index.backendEndpoints||Object.values(cm.apis||{})),index.javaGraph);
  /** @type {Map<string,any[]>} */const methods=new Map();
  /** @type {Map<string,string[]>} */const lines=new Map();
  /** @type {any[]} */const findings=[];
  /** @type {Record<string,number>} */const signals={};
  for(const node of graph.nodes){
    const key=node.file+'#'+node.name;
    if(!methods.has(key))methods.set(key,[]);
    methods.get(key)?.push(node);
    for(const s of node.signals)signals[s.kind]=(signals[s.kind]||0)+1;
    const source=index.javaFileInfos?.[node.file]?.methodUnit?.source;
    if(!source||node.interface)continue;
    if(!lines.has(node.file))lines.set(node.file,source.split(/\r?\n/));
    const code=lines.get(node.file)?.slice(node.startLine-1,node.endLine).join('\n')||'';
    findings.push(...inspectMethod(node,code));
  }
  const endpoints=[];
  const methodsById=new Map(graph.nodes.map(n=>[n.id,n]));
  const titles=new Map((fm.features||[]).map((/** @type {any} */ f)=>[f.controllerFile,f.name]));
  for(const [api,a] of /** @type {[string,any][]} */(Object.entries(cm.apis||{}))) {
    if(a.handlerCandidates){
      for(const c of a.handlerCandidates)endpoints.push({api,file:c.file,handler:c.handler,
        methodIds:(methods.get(c.file+'#'+c.handler)||[]).map(n=>n.id),evidence:'UNKNOWN',ambiguous:true,specs:[]});
      continue;
    }
    if(!a.controllerFile)continue;
    const impl=methodsById.get(a.implementation?.methodId);
    const nodes=impl?[impl]:methods.get(a.controllerFile+'#'+a.controllerMethod)||[];
    endpoints.push({api,feature:titles.get(a.controllerFile),file:a.controllerFile,handler:a.controllerMethod,
      methodIds:nodes.map(n=>n.id),evidence:impl?'C':nodes.length===1?'B':nodes.length?'C':'UNKNOWN',
      ...(impl?{implementation:a.implementation}:{}),
      ...(nodes[0]?.title?{title:nodes[0].title}:{}),specs:a.coveringSpecs||[]});
  }
  const components=(cm.serviceChains||[]).filter((/** @type {any} */ c)=>c.viewFile).map((/** @type {any} */ ch)=>({
    api:ch.apiMethod+' '+ch.apiPath,view:ch.viewFile,viewLine:ch.viewLine,fn:ch.apiFnName,apiFile:ch.frontendApiFile,apiLine:ch.apiLine,
    route:ch.route,evidence:ch.evidence||'D',through:ch.through,helperFnName:ch.helperFnName,
  }));
  const summary={
    methods:graph.nodes.length,edges:graph.edges.length,endpoints:endpoints.length,
    endpointsResolved:endpoints.filter(e=>e.evidence==='B').length,
    endpointsInherited:endpoints.filter(e=>'implementation' in e).length,
    components:new Set(components.map((/** @type {any} */ c)=>c.view)).size,
    componentCalls:components.length,partialFiles:graph.partialFiles.length,
    signals,findings:findings.length,entities:atlas.entities?.length||0,
    unresolved:graph.nodes.reduce((count,n)=>count+(n.unresolved?.length||0),0),
    independentClient:graph.nodes.some(n=>n.file.endsWith('.php')) &&
      !(index.viewFiles||[]).some((/** @type {string} */ f)=>/\.(vue|[jt]sx|svelte|astro)$/i.test(f))?'NOT_OBSERVED':'UNKNOWN',
    businessExecuted:0,indexedSpecs:specs.length,statements:statements.length,...cm.execution,
  };
  // Whitelist graph fields: scanner buffers are not report artifacts.
  const flow={schemaVersion:1,summary,components,endpoints,nodes:graph.nodes,edges:graph.edges,partialFiles:graph.partialFiles,
    routes:graph.routes||[],statements,findings};
  return {...flow,fingerprint:crypto.createHash('sha256').update(JSON.stringify(flow)).digest('hex')};
}

/** @param {any} flow @param {string} query @param {{limit?:number,offset?:number}} [options] */
export function lookupFlow(flow,query,options={}) {
  return lookupFlows(flow,[query],options)[0];
}

/** Index once per request. Nothing is retained across workspaces or revisions.
 * @param {any} flow @param {string[]} queries @param {{limit?:number,offset?:number}} [options] */
export function lookupFlows(flow,queries,options={}) {
  if(!queries.length)return [];
  const index=flowIndex(flow);
  return queries.map(query=>searchFlow(flow,query,options,index));
}

/** @param {any} flow */
function flowIndex(flow) {
  const nodes=new Map(),names=new Map(),tables=new Map(),incoming=new Map(),outgoing=new Map();
  /** @param {Map<string,any[]>} map @param {string} id @param {any} row */
  const append=(map,id,row)=>{
    const list=map.get(id);
    if(list)list.push(row);else map.set(id,[row]);
  };
  for(const n of flow.nodes){
    nodes.set(n.id,n);
    append(names,n.name.toLowerCase(),n);
    for(const s of n.signals)if(s.table){
      const table=s.table.toLowerCase();
      if(tables.get(table)?.at(-1)!==n)append(tables,table,n);
    }
  }
  for(const e of flow.edges){
    append(incoming,e.toId,e);
    append(outgoing,e.fromId,e);
  }
  const handlers=new Set(flow.endpoints.flatMap((/** @type {any} */ ep)=>ep.methodIds));
  const inherited=flow.endpoints.filter((/** @type {any} */ e)=>e.implementation);
  return {nodes,names,tables,incoming,outgoing,handlers,inherited,partial:new Set(flow.partialFiles)};
}

/** Two independent traversals never follow a caller back down an unrelated branch.
 * @param {any} flow @param {string} query @param {{limit?:number,offset?:number}} options
 * @param {ReturnType<typeof flowIndex>} index */
function searchFlow(flow,query,options,index) {
  const {nodes,names,tables,incoming,outgoing,handlers,partial}=index;
  const raw=query.trim().slice(0,512);
  const term=raw.toLowerCase();
  const selector=flowSelector(raw);
  const targeted=Boolean(selector.method||selector.signal);
  /** @param {any} s */const matches=s=>Boolean(!targeted&&term&&String(s||'').toLowerCase().includes(term));
  const links=flow.components.filter((/** @type {any} */ c)=>[c.fn,c.helperFnName,c.view,c.apiFile,c.route,c.api].some(matches));
  const matchingLinks=new Set(links);
  const targets=new Set(links.map((/** @type {any} */ c)=>c.api));
  const directApis=flow.endpoints.filter((/** @type {any} */ e)=>term.startsWith('/')?
    e.api.slice(e.api.indexOf(' ')+1).toLowerCase()===term:e.api.toLowerCase()===term);
  const eps=directApis.length?directApis:flow.endpoints.filter((/** @type {any} */ e)=>targets.has(e.api)||[e.api,e.feature,e.handler,e.file].some(matches));
  const matchingEps=new Set(eps);
  const entries=new Set(eps.flatMap((/** @type {any} */ e)=>e.methodIds));
  // Inherited methods share one declaration. Scope a child or its model
  // by endpoint, retaining the real declaration as the stable method ID.
  const boundTables=!targeted&&index.inherited.some((/** @type {any} */ e)=>
    e.implementation.signals?.some((/** @type {any} */ s)=>s.table?.toLowerCase()===term));
  const exactTable=!targeted&&(tables.has(term)||boundTables);
  const exactMethod=!targeted&&!exactTable&&names.has(term);
  /** @type {any[]} */
  let seeds;
  if(targeted)seeds=flow.nodes.filter((/** @type {any} */ n)=>selector.accepts(n.id,n.signals,n.className));
  else if(directApis.length)seeds=flow.nodes.filter((/** @type {any} */ n)=>entries.has(n.id));
  else if(exactTable)seeds=(tables.get(term)||[]).slice();
  else if(exactMethod)seeds=names.get(term).slice();
  else seeds=flow.nodes.filter((/** @type {any} */ n)=>entries.has(n.id)||[n.id,n.name,n.className,n.title].some(matches)||
    n.signals.some((/** @type {any} */ s)=>[s.table,s.kind,s.value,s.path].some(matches)));
  const bindings=new Map();
  const seedSet=new Set(seeds.map(n=>n.id));
  for(const ep of index.inherited){
    const id=ep.implementation.methodId;
    const relevant=selector.method?selector.accepts(ep.file+'#'+ep.handler,[]):exactTable?
      ep.implementation.signals?.some((/** @type {any} */ s)=>s.table?.toLowerCase()===term):
      !exactMethod&&matchingEps.has(ep);
    if(!relevant||!nodes.has(id))continue;
    if(!bindings.has(id))bindings.set(id,new Set());
    bindings.get(id).add(ep);
    if(!seedSet.has(id)){seeds.push(nodes.get(id));seedSet.add(id);}
  }
  const inferred=seeds.length===0 && !targeted && !eps.length;
  if(inferred){
    seeds=flow.nodes.filter((/** @type {any} */ n)=>relatedTitle(term,n.title));
    seeds.sort((a,b)=>Number(incoming.has(b.id))-Number(incoming.has(a.id))||a.title.length-b.title.length);
  }
  if(!targeted && /\p{Script=Han}/u.test(term)){
    // Broad controller titles can swamp the first page. Prefer named
    // entry points and visible side effects before incidental text matches.
    const score=(/** @type {any} */ n)=>Number(handlers.has(n.id))*8+Number(matches(n.title))*4+
      Number(n.signals.some((/** @type {any} */ s)=>s.kind==='TRANSACTION'))*2+
      Number(n.signals.some((/** @type {any} */ s)=>s.direction==='write'));
    seeds.sort((a,b)=>score(b)-score(a));
  }
  const ambiguous=!!((selector.method||exactMethod)&&(seeds.length>1||[...bindings.values()].some(s=>s.size>1)));
  const offset=options.offset||0,limit=options.limit||80;
  const seedIds=seeds.slice(offset,offset+limit).map(n=>n.id);
  const page={total:seeds.length,returned:seedIds.length,offset,limit,unit:'method-id',
    nextOffset:offset+limit<seeds.length?offset+limit:null};
  const signalCount=selector.signal?seeds.reduce((/** @type {number} */ count,/** @type {any} */ n)=>
    count+n.signals.filter((/** @type {any} */ s)=>s.kind===selector.signal).length,0):undefined;
  /** @type {Set<string>} */const selected=new Set(seedIds);
  /** @type {Set<any>} */const edges=new Set();
  const nextHop=new Map();
  const previousHop=new Map();
  let truncated=page.nextOffset!==null||offset>0;
  for(const byId of [incoming,outgoing]){
    const b=byId===incoming?'fromId':'toId';
    const queue=seedIds.map(id=>({id,depth:0}));
    const seen=new Set(queue.map((/** @type {any} */ v)=>v.id));
    for(const {id,depth} of queue){
      for(const edge of byId.get(id)||[]){
        const next=edge[b];
        if(depth>=12||edges.size>=320||(!selected.has(next)&&(selected.size>=240||seen.size>=160))){truncated=true;continue;}
        edges.add(edge);
        selected.add(next);
        if(!seen.has(next)){
          if(byId===incoming)nextHop.set(next,edge);
          else previousHop.set(next,edge);
          seen.add(next);queue.push({id:next,depth:depth+1});
        }
      }
    }
  }
  const methods=[...selected].map(id=>nodes.get(id)).filter(Boolean);
  const endpoints=flow.endpoints.filter((/** @type {any} */ e)=>e.methodIds.some((/** @type {string} */ id)=>
    selected.has(id)&&(!bindings.has(id)||bindings.get(id).has(e)))||
    (!exactTable&&!exactMethod&&matchingEps.has(e)&&(!seeds.length||!e.methodIds.length)));
  const related=new Set(endpoints.map((/** @type {any} */ e)=>e.api));
  const cs=flow.components.filter((/** @type {any} */ c)=>related.has(c.api)||(!directApis.length&&matchingLinks.has(c)));
  const directlyMatched=new Set(seedIds);
  const paths=[];
  for(const ep of endpoints)for(const start of ep.methodIds){
    if(!nextHop.has(start)&&!directlyMatched.has(start))continue;
    const methodIds=[start],steps=[];
    let id=start;
    while(nextHop.has(id)){
      const edge=nextHop.get(id);
      steps.push(edge);id=edge.toId;methodIds.push(id);
    }
    paths.push({api:ep.api,methodIds,steps,evidence:ep.ambiguous?'UNKNOWN':inferred?'D':steps.some(e=>e.evidence==='D')?'D':
      steps.some(e=>e.evidence==='C')?'C':ep.evidence,specs:ep.specs||[]});
  }
  paths.sort((a,b)=>a.steps.length-b.steps.length||a.api.localeCompare(b.api,'en'));
  const writePaths=[];
  for(const ep of endpoints)for(const s of ep.implementation?.signals||[]){
    if(s.direction!=='write'||(exactTable&&s.table?.toLowerCase()!==term)||!directlyMatched.has(ep.implementation.methodId))continue;
    const method=ep.implementation.methodId;
    writePaths.push({seed:method,method,api:ep.api,steps:[],...s,evidence:'C'});
  }
  for(const n of methods){
    if(!directlyMatched.has(n.id)&&!previousHop.has(n.id))continue;
    for(const s of n.signals){
      if(s.kind!=='DB'||!['insert','update','write','delete'].includes(s.operation)||
        (exactTable&&s.table?.toLowerCase()!==term))continue;
      let id=n.id;
      const steps=[];
      while(previousHop.has(id)){
        const edge=previousHop.get(id);
        steps.unshift(edge);
        id=edge.fromId;
      }
      writePaths.push({seed:id,method:n.id,steps,...s,evidence:inferred?'D':steps.length&&s.evidence==='B'?'C':s.evidence});
    }
  }
  writePaths.sort((a,b)=>a.steps.length-b.steps.length||a.line-b.line);
  if(writePaths.length>40)truncated=true;
  const findings=flow.findings.filter((/** @type {any} */ f)=>selected.has(f.method)||matches(f.rule))
    .sort((/** @type {any} */ a,/** @type {any} */ b)=>Number(directlyMatched.has(b.method))-Number(directlyMatched.has(a.method)));
  const sqlSites=new Set();
  for(const n of methods)for(const signal of n.signals){
    if(signal.kind==='DB'&&signal.file?.endsWith('.xml'))sqlSites.add(signal.file+'#'+signal.line);
  }
  const statements=(flow.statements||[]).filter((/** @type {any} */ st)=>
    sqlSites.has(st.file+'#'+st.startLine)||[st.file,st.id,st.mapper,...(st.tables||[])].some(matches)||
    Object.values(st.columns||{}).flat().some(matches));
  const routes=(flow.routes||[]).filter((/** @type {any} */ r)=>[r.kind,r.id,r.service,r.file,...(r.paths||[])].some(matches));
  return {query:term,status:seeds.length||endpoints.length||findings.length||routes.length||cs.length||statements.length?'matched':'unmatched',
    seedCount:seeds.length,seedIds,page,ambiguous,matchEvidence:!seeds.length?'UNKNOWN':inferred?'D':bindings.size?'C':'B',
    paths:paths.slice(0,80),pathCount:paths.length,
    writePaths:writePaths.slice(0,40),writePathCount:writePaths.length,
    ...(selector.signal?{signal:selector.signal,signalCount}:{}),methods,edges:[...edges],endpoints:endpoints.slice(0,80),components:cs.slice(0,80),
    statements:statements.slice(0,40),findings:findings.slice(0,40),routes:routes.slice(0,40),partialFiles:[...new Set(methods.filter(n=>partial.has(n.file)).map(n=>n.file))],
    displayTruncated:truncated||paths.length>80||endpoints.length>80||cs.length>80||findings.length>40||routes.length>40||statements.length>40};
}

/** @param {any} f @param {string} lang */
export function flowMarkdown(f,lang){
  const zh=lang==='zh';
  const s=f.summary;
  const lines=[zh?'# 业务数据流与待核查项':'# Business data flow and review candidates','',
    zh?'静态证据只说明源码中存在这种路径。隔离模型仅模拟分页行为，未运行目标应用。':'Static paths are candidates. A bounded pagination model does not run application code.',
    '',zh?'B 为直接源码证据，C 为跨文件推导，D 为启发式候选。UNKNOWN 表示缺少证据。':'B = direct source, C = derived, D = heuristic, UNKNOWN = insufficient evidence.',
    '',(zh?'已定位方法 / 调用边 / 有待核查的发现 / 实际业务执行数':'Methods / edges / review items / business executions')+
    '  '+[s.methods,s.edges,s.findings,s.businessExecuted].join(' / '),'',
    '[JSON](data-flow.json)  ·  '+Object.entries(s.signals).map(([k,v])=>k+' '+v).join(' · '),'',
    zh?'## 需要复查的代码':'## Review queue',''];
  for(const item of f.findings) {
    const x=localFinding(item,lang);
    lines.push('- **'+x.rule+'** ['+x.evidence+'] '+x.file.replace(/[<>\x60\[\]]/g,'')+' L'+x.line+' — '+x.reason+' '+x.verify);
    if(x.replay)lines.push('  - '+x.replay.samples.map((/** @type {any} */ r)=>r.rows+' → ['+r.pages.join(',')+']').join(' · '));
  }
  lines.push('',zh?'## 入口与读写线索':'## Entry points and data signals','');
  for(const n of f.nodes){
    if(!n.signals.length)continue;
    const steps=n.signals.map((/** @type {any} */ x)=>[x.kind,x.operation,x.table||x.value,'L'+x.line,'['+x.evidence+']'].filter(Boolean).join(' '));
    lines.push('- '+(n.id+' → '+steps.join(' · ')).replace(/[<>\x60\r\n]/g,''));
  }
  lines.push('',zh?'## SQL 字段线索（按语句，未验证数据库）':'## Statement-level column hints, no database verification','');
  for(const st of f.statements||[])lines.push('- '+[st.file,'L'+st.startLine,st.id,st.kind,...st.tables,JSON.stringify(st.columns)].join(' ').replace(/[<>\x60\r\n]/g,''));
  return lines.join('\n')+'\n';
}
