// @ts-check
/**
 * Project only fixed gateway identifiers / Path predicates and Nacos presence
 * from the repository scanner's already-accepted buffers. Never resolve a
 * placeholder, import another file, or include configuration payloads.
 * @typedef {{kind:'gateway'|'nacos',file:string,line:number,id?:string,paths?:string[],service?:string}} ConfigHint
 */
const SPRING = /(?:^|\/)(?:application|bootstrap)(?:-[a-z0-9_.-]+)?\.(?:ya?ml|properties)$/i;
const ROUTE = /^spring\.cloud\.gateway(?:\.server\.(?:webflux|webmvc))?\.routes\[(\d+)\]\.(id|uri|predicates\[\d+\])$/;
const SENSITIVE = /(?:password|credential|token|api[_-]?key|secret|[a-z0-9]{32}|(?:\d+\.){3}\d+)/i;
/** @param {Array<{relFile:string,text:string}>} files @returns {ConfigHint[]} */
export function extractConfigHints(files) {
  /** @type {ConfigHint[]} */ const result = [];
  for (const {relFile:file,text} of files) {
    if (!SPRING.test(file)) continue;
    /** @type {Map<string,ConfigHint>} */ const routes = new Map();
    /** @type {{indent:number,key:string}[]} */ const stack = [];
    const counters = new Map();
    let hasNacos = false, doc = 0, block = -1;
    for (const [i,raw] of text.split(/\r?\n/).entries()) {
      if (!raw.trim() || raw.length>4096) continue;
      const indent = raw.length-raw.trimStart().length;
      if (indent>block && block!==-1) continue;
      block=-1;
      let row=raw.trim().replace(/\s+#.*$/, '');
      if (row.startsWith('#')) continue;
      if (row==='---') { stack.length=0; counters.clear(); doc++; continue; }
      const sequence=row.startsWith('- ');
      while (stack.length && (stack.at(-1)?.indent ?? 0)>=indent) stack.pop();
      let key=stack.at(-1)?.key || '';
      if (sequence) {
        const n=counters.get(key)||0;
        counters.set(key,n+1);
        key+='['+n+']';
        stack.push({indent,key});
        row=row.slice(2).trim();
      }
      const match=row.match(/^([a-zA-Z0-9_.[\]-]+)\s*[:=]\s*(.*)$/);
      if (!sequence || !row.startsWith('Path=')) {
        if (!match) continue;
        key+=(key?'.':'')+match[1];
        row=match[2];
      }
      if (/^[|>]/.test(row)) {block=indent;continue;}
      if (!hasNacos && /^spring\.cloud\.nacos(?:\.|$)/.test(key)) {
        result.push({kind:'nacos',file,line:i+1});
        hasNacos=true;
      }
      if (!row) {
        if (stack.length<32) stack.push({indent:indent+(sequence?2:0),key});
        continue;
      }
      const prop=ROUTE.exec(key);
      if (!prop || SENSITIVE.test(row)) continue;
      const routeKey=doc+'-'+prop[1];
      if (!routes.has(routeKey)) routes.set(routeKey,{kind:'gateway',file,line:i+1,paths:[]});
      const route=routes.get(routeKey);
      if (!route) continue;
      const value=row.replace(/^(['"])(.*)\1$/,'$2');
      if (prop[2]==='id'&&/^[\w-]{1,80}$/.test(value)) route.id=value;
      else if (prop[2]==='uri'&&/^lb:\/\/[A-Za-z][\w-]{0,79}$/i.test(value)) route.service=value.slice(5);
      else if (prop[2].startsWith('predicates') && value.startsWith('Path=')) {
        for (const part of value.slice(5).split(',')) {
          const p=part.trim();
          if (route.paths && route.paths.length<40 && /^\/[\w*/{}.-]{0,180}$/.test(p) && !p.includes('..') && !p.includes('//')) route.paths.push(p);
        }
      }
    }
    for(const route of routes.values())if(route.service&&route.paths?.length)result.push(route);
  }
  return result;
}
