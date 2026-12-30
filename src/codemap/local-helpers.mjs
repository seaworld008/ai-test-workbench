// @ts-check
/** @typedef {{name:string,start:number,body:number,end:number}} FunctionRange */
/**
 * Project same-module call edges onto a named export. A forwarded request keeps
 * the helper's line number and HTTP verb. Its evidence is indirect, never B.
 * @template {{fnName?:string,method:string,path:string,line:number}} Site
 * @param {string} code Literal- and comment-masked source.
 * @param {FunctionRange[]} ranges
 * @param {Site[]} sites
 * @returns {Array<Site & {helperFnName?:string}>}
 */
export function linkLocalHelpers(code,ranges,sites) {
  if (!sites.length || !ranges.length) return sites;
  /** @type {Map<string,string>} */ const exports=new Map();
  /** @type {Map<string,FunctionRange>} */ const declarations=new Map();
  const ambiguous=new Set();
  let end=-1;
  for(const r of [...ranges].sort((a,b)=>a.start-b.start)){
    if (r.start<end)continue;
    end=r.end;
    if(declarations.has(r.name))ambiguous.add(r.name);
    declarations.set(r.name,r);
    if(code.startsWith('export',r.start))exports.set(r.name,r.name);
  }
  for(const name of ambiguous)declarations.delete(name);
  for(const m of code.matchAll(/\bexport\s*\{([^{}]{1,8192})\}(?!\s*from\b)/g)){
    for(const name of m[1].split(',')){
      const alias=/^\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(name);
      if(alias&&declarations.has(alias[1]))exports.set(alias[2]||alias[1],alias[1]);
    }
  }
  if(!exports.size)return sites;
  /** @type {Map<string,Site[]>} */const byOwner=new Map();
  for(const site of sites){
    if(!site.fnName)continue;
    const group=byOwner.get(site.fnName)||[];
    group.push(site);
    byOwner.set(site.fnName,group);
  }
  /** @type {Map<string,Set<string>>} */const forwards=new Map();
  for(const [name,r] of declarations){
    const body=code.slice(r.body,r.end+1);
    const params=new Set(code.slice(r.start,r.body).match(/[\w$]+/g));
    for(const local of body.matchAll(/\b(?:let|const|var|function|class)\s+([\w$]+)/g))params.add(local[1]);
    const calls=new Set();
    for(const m of body.matchAll(/(?<![\w$.])([a-zA-Z_$][\w$]*)\s*(?:\?\.\s*)?(?:<[^;()]{1,640}>\s*)?\(/g)){
      if(!params.has(m[1])&&declarations.has(m[1]))calls.add(m[1]);
    }
    if(calls.size)forwards.set(name,calls);
  }
  const result=[...sites];
  const seen=new Set(sites.map(s=>JSON.stringify([s.fnName,s.method,s.path,s.line])));
  for(const [exposed,start] of exports){
    const queue=[start], visited=new Set(queue);
    for(const current of queue){
      if(current!==exposed)for(const site of byOwner.get(current)||[]){
        const key=JSON.stringify([exposed,site.method,site.path,site.line]);
        if(seen.has(key))continue;
        seen.add(key);
        result.push({...site,fnName:exposed,helperFnName:current});
        if(result.length>=sites.length+4096)return result;
      }
      for(const next of forwards.get(current)||[]){
        if(visited.size>=128||visited.has(next))continue;
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return result;
}
