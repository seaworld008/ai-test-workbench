// @ts-check
/** Source order within a method. Indirect signals carry both the caller line
 * and their actual source line. Adjacent rows may be alternative branches.
 * @param {any} graph */
export function actionIndex(graph) {
  const methods=new Map();
  const byId=new Map();
  const calls=new Map();
  for(const node of graph?.nodes||[]){
    const key=node.file+'#'+node.name;
    methods.set(key,methods.has(key)?null:node);
    byId.set(node.id,node);
  }
  for(const edge of graph?.edges||[]){
    if(!calls.has(edge.fromId))calls.set(edge.fromId,[]);
    calls.get(edge.fromId).push(edge);
  }
  /** @param {string} key @param {any} api @param {string} title */
  return (key,api,title)=>{
    const method=api.implementation?byId.get(api.implementation.methodId):methods.get(api.controllerFile+'#'+api.controllerMethod);
    if(!method)return null;
    const steps=[...method.signals,...(api.implementation?.signals||[])].map(s=>({...s}));
    for(const edge of calls.get(method.id)||[]){
      if(edge.kind==='HTTP')continue;
      const to=byId.get(edge.toId);
      if(!to)continue;
      const indirect=to.signals.filter((/** @type {any} */ s)=>s.kind==='REDIS'||s.kind==='CACHE');
      steps.push({kind:'CALL',line:edge.line,target:edge.toId,evidence:edge.evidence,
        ...(edge.factoryId?{factoryId:edge.factoryId,caseLine:edge.caseLine}:{}),
        ...(edge.condition?{condition:edge.condition}:{}),
        ...(indirect.length?{effects:indirect.slice(0,6)}:{})});
    }
    steps.sort((/** @type {any} */ a,/** @type {any} */ b)=>a.line-b.line);
    const conditions=[...new Set(steps.map((/** @type {any} */ x)=>x.condition).filter(Boolean))];
    return {api:key,method:method.id,line:method.startLine,title:method.title||title||method.name,role:'UNKNOWN',
      earlyExits:method.earlyExits||[],
      routes:api.linkedRoutes||[],specs:api.coveringSpecs||[],tables:api.linkedDbTables||[],
      conditions:conditions.slice(0,20),steps:steps.slice(0,160),displayTruncated:steps.length>160||conditions.length>20,
      partial:!!api.partial,order:'source',evidence:api.implementation?'C':'B'};
  };
}

/** Discover adjacent actions across controllers. A shared table is a
 * candidate, not a call edge. Never feed this list back into blast or impact.
 * @param {any[]} all @param {any[]} actions */
export function nearbyActions(all,actions) {
  const tables=new Set(actions.flatMap(a=>a.tables));
  if(!tables.size)return [];
  const ids=new Set(actions.map(a=>a.method));
  const hits=[];
  for(const a of all){
    if(ids.has(a.method))continue;
    const shared=a.tables.filter((/** @type {string} */ t)=>tables.has(t));
    if(shared.length)hits.push({api:a.api,method:a.method,title:a.title,evidence:'D',via:'shared-table',
      shared:shared.slice(0,4),count:shared.length});
  }
  return hits.sort((a,b)=>b.count-a.count||a.api.localeCompare(b.api,'en'));
}

/** A tentative discovery aid only. Two ordered terms from one title are not
 * proof of a business relationship. Never use it to select tests.
 * @param {string} query @param {string} title */
export function relatedTitle(query,title) {
  if(!title||!/^[\p{Script=Han}]{4,16}$/u.test(query))return false;
  for(let i=2;i<=query.length-2;i++){
    const first=title.indexOf(query.slice(0,i));
    if(first!==-1 && title.includes(query.slice(i),first+i))return true;
    // Allow a two-character abbreviation around a noun phrase, in either
    // order. Keep this a fallback after literal search, labelled D.
    const tail=query.slice(i);
    if(first!==-1 && tail.length===2){
      const rest=title.replace(query.slice(0,i),'');
      const pos=rest.indexOf(tail[0]);
      if(pos!==-1&&rest.slice(pos+1,pos+10).includes(tail[1]))return true;
    }
  }
  return false;
}
