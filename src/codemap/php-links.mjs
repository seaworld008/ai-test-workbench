// @ts-check

/** Resolve a same-site HTTP *candidate* only within one repository. The URL is
 * not proof that dispatch actually ran. Never join external hosts by path.
 * @param {any} graph @param {any[]} endpoints */
export function linkPhpHttp(graph,endpoints) {
  if(!graph?.nodes?.length)return graph;
  const byHandler=new Map();
  for(const n of graph.nodes){
    const key=n.file+'#'+n.name;
    byHandler.set(key,byHandler.has(key)?null:n);
  }
  for(const binding of graph.inherited||[]){
    const from=binding.file+'#'+binding.handler;
    const impl=byHandler.get(binding.sourceFile+'#'+binding.sourceMethod);
    if(impl&&!byHandler.has(from))byHandler.set(from,impl);
  }
  const byPath=new Map();
  for(const ep of endpoints){
    const node=byHandler.get((ep.file||ep.controllerFile)+'#'+(ep.handler||ep.controllerMethod));
    if(!node)continue;
    for(const path of [ep.path,...(ep.aliasedPaths||[])]){
      if(!path)continue;
      const key=(node.repo||'')+'|'+path.toLowerCase();
      if(!byPath.has(key))byPath.set(key,new Set());
      byPath.get(key).add(node.id);
    }
  }
  const edges=graph.edges.filter((/** @type {any} */ e)=>e.kind!=='HTTP');
  for(const n of graph.nodes)for(const s of n.signals){
    if(n.origin==='test'||s.kind!=='HTTP'||s.scope!=='same-site'||!s.path)continue;
    const ids=byPath.get((n.repo||'')+'|'+s.path.toLowerCase());
    if(ids?.size===1)edges.push({fromId:n.id,toId:[...ids][0],line:s.line,kind:'HTTP',
      evidence:'C',path:s.path,...(s.condition?{condition:s.condition}:{})});
    else {
      s.reason=ids?.size?'AMBIGUOUS_HTTP_TARGET':'UNRESOLVED_HTTP_TARGET';
      n.partial=true;
    }
  }
  const partial=new Set(graph.partialFiles);
  for(const node of graph.nodes)if(node.partial)partial.add(node.file);
  return {...graph,edges,partialFiles:[...partial].sort()};
}

/** @param {any} php @param {any} java */
export function methodGraph(php,java) {
  return {nodes:[...(java?.nodes||[]),...(php?.nodes||[])],edges:[...(java?.edges||[]),...(php?.edges||[])],
    partialFiles:[...(java?.partialFiles||[]),...(php?.partialFiles||[])],routes:java?.routes||[]};
}

/** @param {any} graph @param {(entity:any, rich:boolean)=>void} merge */
export function indexPhpTables(graph,merge) {
  const methodSites=new Map();
  for(const node of graph?.nodes||[])for(const signal of node.signals){
    if(node.origin==='test'||signal.kind!=='DB'||!signal.table)continue;
    merge({table:signal.table,file:node.file,source:'php-method'},false);
    const key=signal.table.toLowerCase();
    if(!methodSites.has(key))methodSites.set(key,[]);
    methodSites.get(key).push({method:node.id,line:signal.line,operation:signal.operation,evidence:signal.evidence});
  }
  return (/** @type {string} */ table)=>{
    const sites=methodSites.get(table);
    return sites?{methodSites:sites.slice(0,80),methodSiteCount:sites.length,methodSitesTruncated:sites.length>80}:{};
  };
}
