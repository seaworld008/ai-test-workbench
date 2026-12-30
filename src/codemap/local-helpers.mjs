// @ts-check
import {findBalancedClose} from './vue-extractor.mjs';
/** @typedef {{name:string,start:number,body:number,end:number,objectExport?:boolean,delegate?:string}} FunctionRange */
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
    if(r.objectExport||code.startsWith('export',r.start))exports.set(r.name,r.name);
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
    if(r.delegate&&declarations.has(r.delegate))calls.add(r.delegate);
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

/**
 * Collect the owning member of a static API object. We only walk top-level
 * commas and skip balanced calls, arrays and blocks, so config keys and nested
 * callbacks cannot accidentally become sibling exports.
 * @param {string} code A comment and literal masked module
 * @returns {FunctionRange[]}
 */
export function objectMemberRanges(code) {
  /** @type {Map<string,string>} */const aliases=new Map();
  for(const m of code.matchAll(/\bexport\s+default\s+([A-Za-z_$][\w$]*)\s*(?:;|$)/gm))aliases.set(m[1],'default');
  for(const m of code.matchAll(/\bexport\s*\{([^{}]{1,8192})\}(?!\s*from\b)/g)){
    for(const item of m[1].split(',')){
      const alias=/^\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(item);
      if(alias)aliases.set(alias[1],alias[2]||alias[1]);
    }
  }
  const ranges=[];
  const pattern=/\b(?:(export\s+)?(?:const|let|var)\s+([\w$]+)\s*(?::\s*[^=;\n{}]{1,128})?\s*=|export\s+default|module\.exports\s*=)\s*\{/g;
  for(const m of code.matchAll(pattern)){
    const owner=m[1]?m[2]:m[2]?aliases.get(m[2]):'default';
    if(!owner)continue;
    const open=m.index+m[0].length-1;
    const end=findBalancedClose(code,open,'{','}');
    if(end<0)continue;
    let start=open+1;
    for(let i=start;i<=end;i++){
      const ch=code[i];
      if(ch==='('||ch==='['||ch==='{'){
        const close=findBalancedClose(code,i,ch,ch==='('?')':ch==='['?']':'}');
        if(close<=i||close>end)break;
        i=close;
        continue;
      }
      if(ch!==','&&i!==end)continue;
      const part=code.slice(start,i);
      const key=part.match(/^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*(?=[:(<]|$)/);
      if(key){
        const name=owner+'.'+key[1];
        const shorthand=part.match(/^\s*[\w$]+\s*(?::\s*([\w$]+)\s*)?$/);
        const colon=part.search(/[:(]/);
        ranges.push({name,start,end:i-1,body:start+Math.max(colon,0),objectExport:true,
          ...(shorthand?{delegate:shorthand[1]||key[1]}:{})});
      }
      start=i+1;
    }
  }
  return ranges;
}
