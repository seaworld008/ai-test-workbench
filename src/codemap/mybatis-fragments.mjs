// @ts-check
import {extractSqlTablesFromSnippet,sqlColumns} from './sql-columns.mjs';

/**
 * The scanner prefixes filenames after parsing each repo. Key the private SQL
 * buffers by the original statements array, which survives that relabeling.
 * Nothing from a literal or an include property is serialized into the map.
 * @typedef {{id:string,namespace:string,file:string,startLine:number,endLine:number}} Source
 * @typedef {{site:Source,body:string}} Fragment
 * @typedef {{sources:Fragment[], bodies:Map<object,string>}} Parsed
 * @typedef {{namespace:string,file:string,tables:string[],statements?:any[]}} Mapper
 */
/** @type {WeakMap<any[],Parsed>} */
const parsed=new WeakMap();
const valid=/^[\w$.-]{1,256}$/;

/** @param {string} raw */
export function stripMapperComments(raw) {
  return raw.replace(/<!--[\s\S]*?-->/g,m=>m.replace(/[^\n]/g,' '));
}

/** @param {string} s */
function cleanSql(s) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,' $1 ')
    .replace(/'(?:''|[^'])*'|\/\*[\s\S]*?\*\/|--[^\r\n]*/g,' ');
}

/** @param {Mapper} mapper @param {string} text @param {Map<object,string>} bodies */
export function registerMapper(mapper,text,bodies) {
  if(!mapper.statements)return;
  const sources=[];
  let line=1,at=0;
  for(const m of text.matchAll(/<sql\b([^>]*)>([\s\S]*?)<\/sql\s*>/gi)){
    const id=m[1].match(/\bid\s*=\s*["']([^"']+)["']/i)?.[1]?.trim();
    if(!id||!valid.test(id))continue;
    line+=text.slice(at,m.index).split('\n').length-1;
    at=m.index;
    const site={id,namespace:mapper.namespace,file:mapper.file,startLine:line,endLine:line+m[0].split('\n').length-1};
    sources.push({site,body:m[2]});
  }
  if(sources.length||bodies.size)parsed.set(mapper.statements,{sources,bodies});
  // Local users of extractMybatisXmlDetails see the same behavior as the multi-repo pass.
  if(bodies.size)resolveMapperIncludes([mapper]);
}

/** @param {Mapper[]} mappers */
export function resolveMapperIncludes(mappers) {
  /** @type {Map<string, Fragment|null>} */ const fragments=new Map();
  for(const m of mappers){
    if(!m.statements)continue;
    for(const f of parsed.get(m.statements)?.sources||[]){
      const key=m.namespace+'.'+f.site.id;
      fragments.set(key,fragments.has(key)?null:{site:{...f.site,file:m.file},body:f.body});
    }
  }
  for(const m of mappers){
    const bodies=m.statements && parsed.get(m.statements)?.bodies;
    if(!m.statements||!bodies?.size)continue;
    const all=new Set(m.tables);
    for(const s of m.statements){
      const sql=bodies.get(s);
      if(!sql)continue;
      const seen=new Set();
      /** @type {Map<string,Source>} */const included=new Map();
      let partial=false,remaining=131072,requests=128;
      /** @param {string} body @param {string} ns @returns {string} */
      function expand(body,ns) {
        if(body.length>remaining||seen.size>=16){partial=true;return ' ';}
        remaining-=body.length;
        return body.replace(/<include\b([^>]*?)(?:\/\s*>|>([\s\S]*?)<\/include\s*>)/gi,(_,attrs,child)=>{
          const ref=String(attrs).match(/\brefid\s*=\s*["']([^"']+)["']/i)?.[1]?.trim();
          if(!ref||!valid.test(ref)||--requests<0){partial=true;return ' ';}
          const key=ref.includes('.')?ref:ns+'.'+ref;
          const f=fragments.get(key);
          if(!f||seen.has(key)){partial=true;return ' ';}
          if(child?.trim())partial=true;
          seen.add(key);
          included.set(key,f.site);
          const result=expand(f.body,f.site.namespace);
          seen.delete(key);
          return ' '+result+' ';
        });
      }
      const expanded=expand(sql,m.namespace);
      if(/<include\b|\$\{/.test(expanded))partial=true;
      const safe=cleanSql(expanded).replace(/\$\{[^}]*\}/g,'?');
      s.tables=extractSqlTablesFromSnippet(safe);
      s.columns=sqlColumns(safe,s.kind);
      s.includes=[...included.values()];
      if(partial)s.partial=true;else delete s.partial;
      for(const table of s.tables)all.add(table);
    }
    m.tables=[...all];
  }
}
