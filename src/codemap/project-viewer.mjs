// @ts-check
import {flowSelector,localFinding} from './flow-search.mjs';
/** Only project-relative source identifiers are used for navigation.
 * @param {any} flow @param {any} cm @param {any} fm @param {any} atlas @param {string} lang @param {string[][]} roots */
export function projectHtml(flow,cm,fm,atlas,lang,roots){
  const zh=lang==='zh';
  const labels=zh?['项目总览','代码地图','功能地图','数据流','数据实体','风险与验证','对比快照']:
    ['Overview','Code','Features','Data flow','Entities','Review & tests','Compare'];
  const payload={
    labels, roots, scan:cm.meta.scanCoverage,
    summary:flow.summary, coverage:cm.coverage, revision:cm.revision, scanned:cm.meta.scannedFiles, truncated:cm.meta.truncated,
    keys:Object.keys(cm.apis||{}),engine:cm.meta.graphEngine?.degradedReason==='builtin-engine-requested'?(zh?'内置引擎':'built-in engine'):
      cm.meta.graphEngine?.mode==='builtin-fallback'?(zh?'内置引擎（回退）':'built-in fallback'):cm.meta.graphEngine?.mode,
    fallback:cm.meta.graphEngine?.degradedReason!=='builtin-engine-requested'?cm.meta.graphEngine?.degradedReason:null,
    features:fm.features.map((/** @type {any} */ f)=>[f.name,f.module,f.criticality?.tier,f.controllerFile,f.id]),
    statements:flow.statements, components:flow.components, endpoints:flow.endpoints, findings:flow.findings.map((/** @type {any} */ x)=>localFinding(x,lang)),
    entities:atlas.entities.map((/** @type {any} */ e)=>[e.table,e.classNames,e.columns.map((/** @type {any} */ c)=>c.name),e.codeFiles,e.id]),
    tables:atlas.relationships?.map((/** @type {any} */ r)=>[r.fromTable,r.toTable,r.statement,r.file])||[],
    methods:flow.nodes.map((/** @type {any} */ n)=>[n.id,n.startLine,n.signals]),
    edges:flow.edges.map((/** @type {any} */ e)=>[e.fromId,e.toId,e.kind,e.line,e.evidence]),
  };
  const data=JSON.stringify(payload).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026');
  return `<!doctype html><html lang="${zh?'zh-CN':'en'}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${zh?'工作台 · 项目地图':'Workbench · Project map'}</title><style>
*{box-sizing:border-box}body{margin:0;color:#193743;background:#f4f7f7;font:15px/1.65 system-ui,"Microsoft YaHei",sans-serif;overflow-wrap:anywhere}
header{background:#133844;color:#fff;border-top:4px solid #39b69b;padding:18px 0}
main,nav,.wrap{margin:auto;width:min(1160px,94%)}nav,.row{display:flex;gap:9px;align-items:center;flex-wrap:wrap}
nav{border-bottom:1px solid #cfdada;margin-bottom:20px}h1{font-size:25px;margin:3px 0}h2{font-size:18px;margin:18px 0 10px}
button,input,select{max-width:100%;font:inherit;border-radius:6px;border:1px solid #c7d8d8;background:#fff;color:#00645c;padding:7px 12px;cursor:pointer}
button:hover,button[aria-current=true]{background:#d5eee9;color:#104d46}nav button{border:0;padding:12px;border-radius:0;background:transparent;font-weight:600}
button[aria-current=true]{box-shadow:inset 0 -3px #007970}input{flex:1;min-width:min(300px,100%);cursor:text}
section,article,details,.card{background:white;border-radius:9px;border:1px solid #dbe4e5;margin:11px 0;padding:14px 18px}
summary{font-weight:600;cursor:pointer}small{color:#58707a}header small{color:#c5deda}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:14px}
.card{display:flex;flex-direction:column;align-items:start;text-align:left}.card b{font-size:26px;color:#1b404e}
a,.tag{color:#00655e}.tag{background:#e6f4f1;padding:2px 9px;font-size:13px;border:0;margin:3px 2px}
.warn{background:#fff3df;color:#784218;padding:9px 13px;border-left:3px solid #c57d31;margin:12px 0}
.code{font:13px/1.55 Consolas,monospace}main{padding-bottom:50px}hr{border:0;border-top:1px solid #dae3e5}p{margin:6px 0}
@media(max-width:690px){.grid{grid-template-columns:repeat(2,1fr);gap:5px}.card{padding:12px 10px;margin:4px 0}nav{gap:3px}nav button{font-size:13px;padding:8px 5px}}
</style></head><body><header><div class="wrap"><small>AI TEST WORKBENCH　 /　6.11</small><h1>${zh?'项目代码与业务地图':'Project code and business map'}</h1><small id="meta"></small></div></header>
<nav id="nav"></nav><main id="content"></main><script type="application/json" id="data">${data}</script><script>${flowSelector.toString()}
${viewerScript}</script></body></html>`;
}
const viewerScript=String.raw`
const $=id=>document.getElementById(id),d=JSON.parse($('data').textContent),s=d.summary,M=$('content'),N=$('nav')
const zh=document.documentElement.lang.startsWith('zh'),t=(a,b)=>zh?a:b
const e=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;")
const join=(a,f)=>a.map(f).join('')
const btn=(i,name,q='')=>'<button class="tag" data-i="'+i+'" data-q="'+e(q)+'">'+e(name)+'</button>'
const detail=(name,sub,body)=>'<details><summary>'+e(name)+'　<small>'+e(sub)+'</small></summary>'+body+'</details>'
const end=x=>String(x||'').split('/').pop()
const source=(file,line)=>{
 if(!file)return ''
 let parts=file.split('/'),label=e(file)+(line?' L'+e(line):'')
 if(parts.some(x=>!x||x==='.'||x==='..'||/[\\:#?\x00-\x1f]/.test(x)))return label
 let row=d.roots.length===1?d.roots[0]:d.roots.find(r=>r[0]===parts[0])
 if(!row||/^(?:[a-z]+:|[\/\\])/i.test(row[1]))return label
 if(d.roots.length>1)parts.shift()
 const href=row[1].split('/').concat(parts).map(encodeURIComponent).join('/')+(Number(line)>0?'#L'+Number(line):'')
 return '<a target="_blank" rel="noopener" class="code" href="'+e(href)+'">'+label+'</a>'
}
function group(list,key){
 const m=new Map()
 for(const it of list){const k=key(it);if(!m.has(k))m.set(k,[]);m.get(k).push(it)}
 return m
}
const methodContext=new Map()
for(const ep of d.endpoints)for(const id of ep.methodIds){
 if(!methodContext.has(id))methodContext.set(id,[])
 methodContext.get(id).push(ep)
}
const byTable=group((d.statements||[]).flatMap(r=>r.tables.map(name=>[name,r])),r=>r[0])
const to=group(d.edges,x=>x[1]),from=group(d.edges,x=>x[0]),comps=group(d.components,c=>c.api),eps=group(d.endpoints,x=>x.file)
$('meta').textContent=d.roots.map(x=>x[0]).join(' + ')+'　·　'+d.engine+'　·　Rev '+d.revision
function home(){
 const n=[[s.methods,t('Java 方法','Java methods'),3],[d.features.length,t('功能条目','Features'),2],[s.edges,t('方法关系','Method edges'),3],[d.entities.length,t('代码实体','Entities'),4]]
 M.innerHTML='<div class="grid">'+join(n,([num,label,i])=>'<button data-i="'+i+'" class="card"><small>'+label+'</small><b>'+Number(num).toLocaleString()+'</b></button>')+'</div>'+
 (d.fallback?'<div class="warn">'+t('外部引擎未启用　','External engine unavailable · ')+e(d.fallback)+'</div>':'')+
 '<h2>'+t('建图范围','Scope')+'</h2><section>'+e(d.scanned)+t(' 个文件　·　',' files · ')+s.endpoints+t(' 个后端端点　·　',' endpoints · ')+s.components+t(' 个已关联组件　·　',' linked components · ')+s.componentCalls+t(' 条组件调用关系',' component links')+
 '<p>'+t('静态分析有局限。下列数字包含候选关系，点击信号查调用方。','Static evidence includes candidates. Select a signal for callers.')+'</p>'+
 join(Object.entries(s.signals),([k,v])=>btn(3,k+' '+v,k))+'<div class="warn">'+(d.truncated?t('扫描被截断。','Truncated. '):'')+s.partialFiles+t(' 个文件的调用分析有缺口。',' partially resolved files. ')+s.findings+t(' 条待复核线索。',' review candidates. ')+btn(5,t('查看风险','Review'))+'</div>'+
 (d.scan&&!d.scan.complete?detail(t('扫描不完整','Incomplete scan'),t('跳过 / 部分 / 失败 ','Skipped / partial / failed ')+[d.scan.skipped,d.scan.partial,d.scan.failed].join(' / '),join(d.scan.issues,x=>'<p>'+e(x.reason)+' · '+e(x.file)+' '+e(x.sizeBytes)+' / '+e(x.limitBytes)+'</p>')):'')+'</section>'+
 '<h2>'+t('证据与验证','Evidence and verification')+'</h2><section>'+stats()+'<p>'+t('A 运行观测　B 源码直接证据　C 跨文件推导　D 启发式候选　UNKNOWN 未解析','A observed · B direct source · C derived · D heuristic · UNKNOWN unresolved')+'</p></section>'+
 '<section>'+join(['SYSTEM_MAP.md','FEATURE_MAP.md','DATA_FLOW.md','DATA_ATLAS.md','data-flow.json','map-snapshot.json','atlas-viewer.html'],x=>'<a href="'+x+'">'+x+'</a>　')+'</section>'
}
function stats(){return t('关联测试文件的路由 ','Routes with linked tests ')+(d.coverage.coveredRoutes||0)+' / '+(d.coverage.totalRoutes||0)+'　·　'+t('脚手架文件 ','Scaffold specs ')+(s.scaffoldSpecs||0)+'　·　'+t('已核验的业务执行 ','Verified business executions ')+s.businessExecuted+'　'+e(s.runId||'')}
function api(a){return '<p><b class="code">'+e(a.api)+'</b> '+e(a.evidence)+'</p>'+join(a.methodIds,id=>btn(3,end(id),id))+
 join(comps.get(a.api)||[],c=>'<p>'+source(c.view,c.viewLine)+' → '+source(c.apiFile,c.apiLine)+' '+e(c.fn)+(c.helperFnName?' → '+e(c.helperFnName):'')+' ['+e(c.evidence)+']</p>')}
function render(x,i){
 if(i===1)return detail(x.api,x.feature+' · '+x.handler,source(x.file)+api(x))
 if(i===2)return detail(x[0],x[1]+' · '+x[2],source(x[3])+join(eps.get(x[3])||[],a=>'<hr>'+api(a)))
 if(i===3){
 const [id,line,signals]=x
 const edge=(a,k)=>btn(3,(k?'→ ':'← ')+end(a[k])+' ['+a[4]+'] '+a[2]+' L'+a[3],a[k])
 return detail(end(id),signals.map(v=>v.kind+' '+v.operation).join(' · '),source(id.split('#')[0],line)+
 join(methodContext.get(id)||[],a=>btn(1,a.api,a.api))+
 join(signals,v=>'<p>'+e([v.kind,v.operation,v.table||v.value,'L'+v.line,v.evidence].join(' '))+(v.table?btn(4,v.table,v.table):'')+(v.file?source(v.file,v.line):'')+'</p>')+
 '<p>'+join(to.get(id)||[],a=>edge(a,0))+'</p><p>'+join(from.get(id)||[],a=>edge(a,1))+'</p>')}
 if(i===4)return detail(x[0],(x[1]||[]).join(', '),'<p>'+btn(3,t('查读写方法','Methods'),x[0])+'</p><p class="code">'+e(x[2].join(' · '))+'</p>'+join(x[3]||[],p=>source(p)+'<br>')+
 join(byTable.get(x[0])||[],([,r])=>'<p class="code">'+source(r.file,r.startLine)+' '+e([r.id,r.kind,JSON.stringify(r.columns)].join(' '))+'</p>')+
 join(d.tables.filter(r=>r[0]===x[0]||r[1]===x[0]),a=>'<p>'+btn(4,a[0],a[0])+' ↔ '+btn(4,a[1],a[1])+e(a[2])+' '+source(a[3])+'</p>'))
 return detail(x.title?x.title+' · '+x.rule:x.rule,end(x.method)+' · '+x.evidence,source(x.file,x.line)+'<p>'+e(x.reason)+'</p><p>'+e(x.verify)+'</p>'+btn(3,end(x.method),x.method)+
 (x.replay?'<p>'+t('有界模型，未执行应用','Bounded model, no application execution')+'</p>'+join(x.replay.samples,r=>'<div class="code">'+r.rows+' → ['+r.pages.join(', ')+']　'+t('遗漏 ','missed ')+r.missing+'</div>'):''))
}
function compare(){
 M.innerHTML='<section><p>'+t('选择另一版本的 map-snapshot.json，在本地对比接口、功能和数据表。','Open another map-snapshot.json to compare APIs, features and tables locally.')+'</p><input type=file id=file accept=".json"><div id=diff></div></section>'
 $('file').onchange=async ev=>{
 try{const file=ev.target.files[0];if(file.size>32000000)throw Error()
 const other=JSON.parse(await file.text())
 if(!Array.isArray(other.apis)||!Array.isArray(other.tables)||!other.features)throw Error()
 const relation=rows=>[...new Set(rows.map(r=>r[0]+' → '+r[1]+' ('+r[2]+')'))]
 const calls=Array.isArray(other.calls)?[[t('静态调用边','Static calls'),relation(d.edges),relation(other.calls)]]:[]
 $('diff').innerHTML=(calls.length?'':'NO_CALL_BASELINE')+join([...calls,['API',d.keys,other.apis],['Feature',d.features.map(x=>x[4]),Object.keys(other.features)],['Table',d.entities.map(x=>x[4]),other.tables]],([k,a,b])=>{
 const left=new Set(a),right=new Set(b),plus=a.filter(x=>!right.has(x)),minus=b.filter(x=>!left.has(x))
 return detail(k,'+ '+plus.length+' / − '+minus.length,join(plus,x=>'<p>+ '+e(x)+'</p>')+join(minus,x=>'<p>− '+e(x)+'</p>'))})
 }catch{$('diff').textContent=t('无法读取快照','Invalid snapshot')}}
}
const historyStack=[]
let current=0
function remember(){
 const expanded=[...document.querySelectorAll('#list details')].flatMap((el,index)=>el.open?[index]:[])
 historyStack.push({i:current,q:$('q')?.value||'',mod:$('mod')?.value||'',y:window.scrollY,limit:$('list')?.childElementCount||0,expanded})
 if(historyStack.length>32)historyStack.shift()
}
function show(i,q='',restore=null){
 current=i
 N.innerHTML=join(d.labels,(name,j)=>'<button data-i="'+j+'" aria-current="'+(i===j)+'">'+name+'</button>')
 window.scrollTo(0,0)
 const back=historyStack.length?'<button id="back">← '+t('返回上一步','Back')+'</button>':''
 if(!i)return home()
 if(i===6)return compare()
 const arr=[[],d.endpoints,d.features,d.methods,d.entities,d.findings][i]
 const idx=arr.map(x=>{
  const extra=i===1?comps.get(x.api):i===2?eps.get(x[3]):i===3?methodContext.get(x[0]):null
  return JSON.stringify(extra?[x,extra]:x).toLowerCase()
 })
 M.innerHTML=back+(i===5?'<div class="warn">'+stats()+'<br>'+t('以下为待核查项，不代表已确认缺陷。','Candidates only, not confirmed defects.')+'</div>':'')+
 '<div class="row"><input id=q type=search aria-label="Search" placeholder="'+t('输入方法、功能、路径或表名','Search method, feature, path or table')+'"><button data-i="'+i+'">'+t('重置','Reset')+'</button><span id=count></span></div><div id=list></div>'
 const groups=i===2?[...new Set(arr.map(x=>x[1]))].sort():[]
 if(groups.length)$('q').insertAdjacentHTML('afterend','<select id=mod aria-label="Module"><option value="">'+t('全部模块','All modules')+'</option>'+join(groups,g=>'<option>'+e(g)+'</option>')+'</select>')
 $('count').insertAdjacentHTML('afterend','<button id=export>'+t('导出结果','Export JSON')+'</button>')
 if(restore?.mod && $('mod'))$('mod').value=restore.mod
 let limit=restore?.limit>50?Math.ceil((restore.limit-1)/50)*50:50
 const update=()=>{
  const terms=$('q').value.trim().toLowerCase().split(/\s+/)
  const selector=i===3?flowSelector($('q').value):null
  const mod=$('mod')?.value
  const filtered=arr.filter((x,j)=>{
   if(mod&&x[1]!==mod)return false
   if(selector?.method||selector?.signal)return selector.accepts(x[0],x[2])
   return terms.every(t=>idx[j].includes(t))
  })
  $('export').onclick=()=>{
   const a=document.createElement('a'),url=URL.createObjectURL(new Blob([JSON.stringify(filtered,null,2)],{type:'application/json'}))
   a.href=url;a.download='map-'+i+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
  const signals=selector?.signal?filtered.reduce((n,x)=>n+x[2].filter(v=>v.kind===selector.signal).length,0):0
  $('count').textContent=filtered.length+' / '+arr.length+(selector?.signal?' · '+signals+t(' 处信号',' signals'):'')
  $('export').disabled=!filtered.length
  $('list').innerHTML=!filtered.length?'<section>'+t('没有匹配项。请检查关键词或清除筛选。','No matches. Check the spelling or clear the filter.')+'</section>':join(filtered.slice(0,limit),x=>render(x,i))+(filtered.length>limit?'<button id=more>'+t('更多','More')+'</button>':'')
  if(filtered.length===1)$('list').querySelector('details').open=true
  if($('more'))$('more').onclick=()=>{limit+=50;update()}
 }
 if($('mod'))$('mod').onchange=()=>{limit=50;update()}
 $('q').value=q;$('q').oninput=()=>{limit=50;update()};update()
 if(restore){
  document.querySelectorAll('#list details').forEach((el,j)=>{el.open=restore.expanded.includes(j)})
  window.scrollTo(0,restore.y)
 }
}
document.addEventListener('click',ev=>{
 if(ev.target.closest('#back')){
  const prev=historyStack.pop()
  if(prev)show(prev.i,prev.q,prev)
  return
 }
 const b=ev.target.closest('button[data-i]')
 if(!b)return
 if(b.closest('nav'))historyStack.length=0
 else remember()
 show(Number(b.dataset.i),b.dataset.q||'')
})
show(0)
`;
