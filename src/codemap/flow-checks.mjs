// @ts-check
// Source-only review hypotheses. No application code, credentials or network calls are executed.
/** @param {number} pageSize */
export function replayPagination(pageSize) {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 1_000_000) throw Error('Invalid page size');
  const samples = [...new Set([0,1,pageSize-1,pageSize,pageSize+1,2*pageSize,2*pageSize+1])].sort((a,b)=>a-b).map(rows=>{
    // Fixed snapshot, one-based immutable request page. Three queries bound this counterexample.
    const pages = [];
    let calls=0;
    do {
      const returned=Math.min(pageSize,rows);
      pages.push(1);
      calls+=returned;
      if (returned<pageSize) break;
    } while(pages.length<3);
    const distinct=Math.min(pageSize,rows);
    return {rows,pages,calls,distinct,missing:rows-distinct,stopped:pages.length===3};
  });
  return {model:'fixed-first-page',pageSize,queryLimit:3,samples};
}

/** @param {string} s */
function mask(s) {
  return s.replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,s=>s.replace(/[^\n]/g,' '));
}
/** @param {string} text @param {number} start */
function closing(text,start) {
  let depth=0;
  for(let i=start;i<text.length;i++){
    if(text[i]==='{')depth++;
    if(text[i]==='}'&&--depth===0)return i;
  }
  return -1;
}

/** @param {any} node @param {string} methodSource @returns {any[]} */
export function inspectMethod(node,methodSource){
  if (!methodSource || methodSource.length>160_000) return [];
  const source=mask(methodSource);
  /** @type {any[]} */ const result=[];
  /** @param {string} rule @param {number} index @param {string} reason @param {string} verify @param {any} [replay] */
  function flag(rule,index,reason,verify,replay) {
    const line=node.startLine+source.slice(0,index).split('\n').length-1;
    if(result.some(f=>f.rule===rule && f.line===line))return;
    result.push({rule,method:node.id,file:node.file,line,state:'review',evidence:replay?'B':'D',reason,verify,...(replay?{replay}:{})});
  }
  // Avoid treating a different query, an advanced cursor, or a re-bound request as a stale page.
  for(const m of source.matchAll(/\b(\w+)\.setPageNo\s*\(\s*(\w+)\s*\)\s*;/g)){
    const [,req,page]=m;
    const tail=source.slice(m.index+m[0].length);
    const start=/\bdo\s*\{/.exec(tail);
    if(!start||!new RegExp('\\b'+page+'\\s*=\\s*1\\s*;').test(source.slice(0,m.index)))continue;
    const end=closing(tail,start.index);
    if(end<0)continue;
    const body=tail.slice(start.index,end);
    const last=/^\}\s*while\s*\(([^;]{1,240})\)\s*;/.exec(tail.slice(end));
    const size=new RegExp('\\b'+req+'\\.setPageSize\\s*\\(\\s*(\\w+)\\s*\\)').exec(source.slice(0,m.index+m[0].length+start.index))?.[1];
    if(!last||!size||!new RegExp('==\\s*'+size+'\\b').test(last[1]))continue;
    const n=Number(/^\d+$/.test(size)?size:new RegExp('\\b'+size+'\\s*=\\s*(\\d+)\\s*;').exec(source)?.[1]);
    if(!Number.isSafeInteger(n)||n<1||n>1_000_000)continue;
    if(!new RegExp('\\b\\w*[Pp]age\\w*\\s*\\(\\s*'+req+'\\s*[,)]').test(body)||
       !new RegExp('(?:\\b'+page+'\\s*(?:\\+\\+|\\+=\\s*1)|\\+\\+\\s*'+page+'\\b)').test(body))continue;
    if(new RegExp('\\b'+req+'\\s*(?:=|\\.set(?:Current|PageNo|Offset|Cursor|StartId)\\s*\\()').test(tail.slice(0,end)))continue;
    flag('STALE_PAGE',m.index,'The counter advances but the request page is bound before the loop. A full first page can repeat.',
      'Check whether the callee advances the request or changes membership. Assert termination and exact-once visits at page boundaries.',replayPagination(n));
  }
  if (!/\b(?:for|while|do)\b/.test(source) && !/\b(?:catch|Transactional|submit|Async|selectList|publish)\b/.test(source))return result;
  for(const m of source.matchAll(/\b(?:(?:for|while)\s*\([^{}]{1,500}\)|do)\s*\{/g)){
    if(result.length>=12)break;
    const end=closing(source,m.index);
    if(end<0)continue;
    const body=source.slice(m.index,end);
    const q=/\w+(?:Mapper|Repository|Dao|DAO)\.(?:select|find|get|query|count)\w*\s*\(/.exec(body);
    if(q)flag('QUERY_IN_LOOP',m.index+q.index,'A query is inside a loop.','Measure calls with one and many rows. Compare with batch loading and cache behavior.');
    const wait=/\b(?:Thread|ThreadUtil|TimeUnit\.\w+)\.(?:safeSleep|sleep)\s*\(/.exec(body);
    if(wait)flag('SERIAL_WAIT',m.index+wait.index,'Each iteration may wait synchronously.','Measure maximum batch time including retries and downstream timeouts.');
    if(/^while\s*\(\s*true\s*\)/.test(body)&&!/\b(?:break|return|throw|isInterrupted)\b/.test(body))
      flag('UNBOUNDED_LOOP',m.index,'Loop lacks a visible exit.','Check cancellation, iteration limits and job overlap.');
  }
  const msg=/\.(?:publish|syncSend|asyncSend|sendOneWay)\s*\(/.exec(source);
  if(msg&&/\bcatch\s*\([^)]*\)\s*\{\s*(?:\w+\.(?:warn|error|info|debug)\s*\([^;]+;\s*)+\}/.test(source.slice(msg.index)))
    flag('PUBLISH_LOG_ONLY',msg.index,'A catch following a publish only logs the exception.','Disconnect the simulated broker. Verify retry, failure propagation and reconciliation.');
  const asyncCall=/\.(?:submit|execute|runAsync|supplyAsync)\s*\([^;]{0,120}?(?:->|::)/.exec(source);
  if(asyncCall){
    const inner=source.slice(asyncCall.index);
    if(/\b(?:insert\w*|update\w*|delete\w*|save\w*)\s*\(/.test(inner)&&!/\.(?:join|get|whenComplete|exceptionally)\s*\(/.test(inner))
      flag('ASYNC_WRITE',asyncCall.index,'A submitted task may perform a write after the caller returns.','Fail the worker and check durable state, rollback and idempotent retry.');
    if(/\b(?:TenantContext\w*|TenantId)\b/.test(source.slice(0,asyncCall.index))&&!/Tenant|Context/.test(inner))
      flag('TENANT_HANDOFF',asyncCall.index,'Tenant scope is used before an asynchronous boundary.','Verify context propagation and cleanup on a reused worker with two tenants.');
  }
  const all=/\w+(?:Mapper|Repository)\.(?:selectList\s*\(\s*null|findAll\s*\(\s*)\)/.exec(source);
  if(all)flag('UNBOUNDED_READ',all.index,'A repository call has no explicit row bound.','Check query interceptors, actual maximum cardinality and pagination.');
  if(/\b(?:failures?|failed\w*)\b/i.test(source)&&/\b(?:sync|batch)/i.test(node.name)&&!/retry|requeue|resend/i.test(source))
    flag('BATCH_FAILURE_POLICY',0,'A batch handles failures without a visible retry in this method.','Check whether the next delta query reselects failed items, including unchanged versions.');
  return result;
}

