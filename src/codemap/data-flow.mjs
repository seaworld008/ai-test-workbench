// @ts-check
import {inspectMethod} from './flow-checks.mjs';
import {flowSelector,localFinding} from './flow-search.mjs';
import crypto from 'node:crypto';

/** @param {any} index @param {any} cm @param {any} fm @param {any} atlas @param {any[]} specs */
export function buildDataFlow(index,cm,fm,atlas,specs) {
  const statements=(index.mybatisXmlLinks||[]).flatMap((/** @type {any} */ x)=>x.statements.map((/** @type {any} */ s)=>({file:x.file,mapper:x.mapperFile,...s})));
  const graph=index.javaGraph||{nodes:[],edges:[],partialFiles:[]};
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
  const titles=new Map((fm.features||[]).map((/** @type {any} */ f)=>[f.controllerFile,f.name]));
  for(const [api,a] of /** @type {[string,any][]} */(Object.entries(cm.apis||{}))) {
    if(!a.controllerFile)continue;
    const nodes=methods.get(a.controllerFile+'#'+a.controllerMethod)||[];
    endpoints.push({api,feature:titles.get(a.controllerFile),file:a.controllerFile,handler:a.controllerMethod,
      methodIds:nodes.map(n=>n.id),evidence:nodes.length===1?'B':nodes.length?'C':'UNKNOWN'});
  }
  const components=(cm.serviceChains||[]).filter((/** @type {any} */ c)=>c.viewFile).map((/** @type {any} */ ch)=>({
    api:ch.apiMethod+' '+ch.apiPath,view:ch.viewFile,viewLine:ch.viewLine,fn:ch.apiFnName,apiFile:ch.frontendApiFile,apiLine:ch.apiLine,
    route:ch.route,evidence:ch.evidence||'D',through:ch.through,helperFnName:ch.helperFnName,
  }));
  const summary={
    methods:graph.nodes.length,edges:graph.edges.length,endpoints:endpoints.length,
    endpointsResolved:endpoints.filter(e=>e.evidence==='B').length,
    components:new Set(components.map((/** @type {any} */ c)=>c.view)).size,
    componentCalls:components.length,partialFiles:graph.partialFiles.length,
    signals,findings:findings.length,entities:atlas.entities?.length||0,
    businessExecuted:0,indexedSpecs:specs.length,statements:statements.length,...cm.execution,
  };
  // Whitelist graph fields: scanner buffers are not report artifacts.
  const flow={schemaVersion:1,summary,components,endpoints,nodes:graph.nodes,edges:graph.edges,partialFiles:graph.partialFiles,
    routes:graph.routes||[],statements,findings};
  return {...flow,fingerprint:crypto.createHash('sha256').update(JSON.stringify(flow)).digest('hex')};
}

/** Two independent traversals never follow a caller back down an unrelated branch.
 * @param {any} flow @param {string} query */
export function lookupFlow(flow,query) {
  const raw=query.trim().slice(0,512);
  const term=raw.toLowerCase();
  const selector=flowSelector(raw);
  const targeted=Boolean(selector.method||selector.signal);
  /** @param {any} s */const matches=s=>Boolean(!targeted&&term&&String(s||'').toLowerCase().includes(term));
  const links=flow.components.filter((/** @type {any} */ c)=>[c.fn,c.helperFnName,c.view,c.apiFile,c.route,c.api].some(matches));
  const matchingLinks=new Set(links);
  const targets=new Set(links.map((/** @type {any} */ c)=>c.api));
  const eps=flow.endpoints.filter((/** @type {any} */ e)=>targets.has(e.api)||[e.api,e.feature,e.handler,e.file].some(matches));
  const matchingEps=new Set(eps);
  const entries=new Set(eps.flatMap((/** @type {any} */ e)=>e.methodIds));
  /** @type {Map<string,any>} */const nodes=new Map(flow.nodes.map((/** @type {any} */ n)=>[n.id,n]));
  const seeds=flow.nodes.filter((/** @type {any} */ n)=>targeted?selector.accepts(n.id,n.signals):entries.has(n.id)||[n.id,n.name,n.className].some(matches)||
    n.signals.some((/** @type {any} */ s)=>[s.table,s.kind,s.value].some(matches)));
  const seedIds=seeds.slice(0,80).map((/** @type {any} */ n)=>n.id);
  const signalCount=selector.signal?seeds.reduce((/** @type {number} */ count,/** @type {any} */ n)=>
    count+n.signals.filter((/** @type {any} */ s)=>s.kind===selector.signal).length,0):undefined;
  /** @type {Set<string>} */const selected=new Set(seedIds);
  /** @type {Set<any>} */const edges=new Set();
  let truncated=seeds.length>80;
  for(const [a,b] of [['toId','fromId'],['fromId','toId']]){
    /** @type {Map<string,any[]>} */const byId=new Map();
    for(const e of flow.edges){
      if(!byId.has(e[a]))byId.set(e[a],[]);
      byId.get(e[a])?.push(e);
    }
    const queue=seeds.slice(0,80).map((/** @type {any} */ n)=>({id:n.id,depth:0}));
    const seen=new Set(queue.map((/** @type {any} */ v)=>v.id));
    for(const {id,depth} of queue){
      for(const edge of byId.get(id)||[]){
        const next=edge[b];
        if(depth>=12||edges.size>=320||(!selected.has(next)&&(selected.size>=240||seen.size>=160))){truncated=true;continue;}
        edges.add(edge);
        selected.add(next);
        if(!seen.has(next)){seen.add(next);queue.push({id:next,depth:depth+1});}
      }
    }
  }
  const methods=[...selected].map(id=>nodes.get(id)).filter(Boolean);
  const endpoints=flow.endpoints.filter((/** @type {any} */ e)=>e.methodIds.some((/** @type {string} */ id)=>selected.has(id))||matchingEps.has(e));
  const related=new Set(endpoints.map((/** @type {any} */ e)=>e.api));
  const cs=flow.components.filter((/** @type {any} */ c)=>related.has(c.api)||matchingLinks.has(c));
  const directlyMatched=new Set(seedIds);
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
  const partial=new Set(flow.partialFiles);
  return {query:term,status:seeds.length||endpoints.length||findings.length||routes.length||cs.length||statements.length?'matched':'unmatched',
    seedCount:seeds.length,seedIds,...(selector.signal?{signal:selector.signal,signalCount}:{}),methods,edges:[...edges],endpoints:endpoints.slice(0,80),components:cs.slice(0,80),
    statements:statements.slice(0,40),findings:findings.slice(0,40),routes:routes.slice(0,40),partialFiles:[...new Set(methods.filter(n=>partial.has(n.file)).map(n=>n.file))],
    displayTruncated:truncated||endpoints.length>80||cs.length>80||findings.length>40||routes.length>40||statements.length>40};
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
