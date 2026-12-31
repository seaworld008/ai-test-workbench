// @ts-check
import {scanPhp,fq,shortName} from './php-scanner.mjs';
import {crud,gap,methodSignals,terminal} from './php-signals.mjs';
import {factoryCall,factoryChoices,modelName,receiverScope} from './php-dispatch.mjs';
import {resolvePhpUnits} from './php-bindings.mjs';

/**
 * @typedef {import('./php-scanner.mjs').Token} Token
 * @typedef {import('./php-scanner.mjs').Decl} Decl
 * @typedef {import('./php-dispatch.mjs').Ref} Ref
 * @typedef {Ref & {name:string,line:number,condition:string,global?:string,fallback?:string,modelOp?:string,modelHelper?:boolean}} Call
 */
const RESERVED=/^(?:if|else|elseif|while|for|foreach|switch|catch|function|array|isset|empty|echo|return|list|unset|include|include_once|require|require_once|die|exit|use|match|new|throw|eval)$/i;

/** @template T @param {Map<string,T[]>} index @param {string} key @param {T} value */
function add(index,key,value){
  const list=index.get(key);
  if(list)list.push(value);
  else index.set(key,[value]);
}

/** A lexical hint, not a path constraint. Never include request values, literal
 * payloads, array keys or numeric credentials. Preserve the location for review.
 * @param {Token[]} t @param {number} end */
function conditions(t,end){
  /** @type {Array<{from:number,to:number,label:string}>} */ const active=[];
  /** @type {Map<number,string>} */ const alternatives=new Map();
  /** @param {number} i */
  return function at(i){
    while(active.length&&active[active.length-1].to<i)active.pop();
    const key=t[i].v.toLowerCase();
    if(/^(?:if|elseif|while|catch|for|foreach|switch|else)$/.test(key)){
      const open=t[i+1], close=key==='else'?i:open?.end;
      if((key==='else'||open?.v==='(')&&close>=i&&close<end){
        const body=close+1;
        const hint=t.slice(i+2,Math.min(close,i+20)).map(x=>x.v==='"'||/^\d/.test(x.v)?'?':x.v).join('').slice(0,80);
        const label=key==='else'?'else of '+(alternatives.get(i)||'L'+t[i].line) : key+'('+hint+(close-i>20?'…':'')+') L'+t[i].line;
        const block=t[body]?.v==='{';
        let last=block?t[body].end:body;
        while(!block&&last<end&&last<body+128&&t[last].v!==';')last++;
        active.push({from:body,to:last,label});
        if(t[last+1]?.v.toLowerCase()==='else')alternatives.set(last+1,label);
      }
    }
    if(!active.length)return '';
    return active.slice(-3).filter(a=>a.from<=i).map(a=>a.label).join(' / ').slice(0,180);
  };
}

/** Collect symbolic calls while the token buffer is live. Resolve only after
 * all declarations have been indexed, independent of traversal order.
 * @param {Token[]} t @param {Decl} decl @param {string} prefix @param {Call[]} calls */
function scanBody(t,decl,prefix,calls){
  const {node,start,end,owner,scope}=decl;
  const locals=receiverScope(t,decl);
  const signals=methodSignals(t,node,prefix);
  const branch=conditions(t,end);
  let closureEnd=start;
  for(let i=start+1;i<end;i++){
    const {v:name,line}=t[i];
    const condition=branch(i);
    const op=t[i-1].v;
    const member=op==='->'||op==='?->'||op==='::';
    if(/^function$/i.test(name)&&t[i+1].v==='('){
      let body=t[i+1].end+1;
      if(t[body]?.v.toLowerCase()==='use')body=t[body+1]?.end+1;
      if(t[body]?.v==='{')closureEnd=Math.max(closureEnd,t[body].end);
    }
    if(i>closureEnd&&condition&&/^(return|throw)$/i.test(name)){
      const exits=node.earlyExits??=[];
      if(exits.length<12)exits.push({line,kind:name.toLowerCase(),condition});
      else node.earlyExitsTruncated=true;
    }
    if(name.startsWith('$')&&(t[i+1].v==='='||t[i+1].v==='.=')){
      locals.assign(i,condition);
      signals.assignment(i);
    }
    if(t[i+1].v!=='('||RESERVED.test(name)||op.toLowerCase()==='new')continue;
    if(name.startsWith('$')||name==='}'&&['->','::','?->'].includes(t[t[i].end-1]?.v)){
      gap(node,line,name==='}'?'computed':name,'DYNAMIC_METHOD');
      continue;
    }
    if(!/^[\\\p{L}_]/u.test(name))continue;
    if(calls.length>=4096){gap(node,line,name,'CALL_LIMIT');break;}
    const receiver=member?t[i-2].v:'';
    /** @type {Ref} */ let ref={};
    if(!member&&modelName(t,i)){
      const model=modelName(t,i),op=crud(terminal(t,i).name);
      const next=t[i+4]?.v==='->'&&t[i+6]?.v==='('?t[i+5]:null;
      if(next&&!op)calls.push({name:next.v,line:next.line,condition,model});
      else calls.push({name,line,condition,model,modelHelper:true,modelOp:op});
      continue;
    }
    if(member){
      if(receiver==='$this'||/^static$/i.test(receiver))ref={type:owner?.type||'',virtual:true};
      else if(/^self$/i.test(receiver))ref.type=owner?.type||'';
      else if(receiver.toLowerCase()==='parent')ref.type=owner?.base||'';
      else if(op==='::'&&!receiver.startsWith('$'))ref.type=fq(scope,receiver);
      else if(receiver===')'){
        const open=t[i-2].end;
        const family=shortName(t[open-3]?.v||'').toLowerCase();
        if(t[open+1]?.v.toLowerCase()==='new')ref.type=fq(scope,t[open+2]?.v||'');
        else if(/^getpdo$/i.test(t[open-1]?.v||''))ref.type='pdo';
        else if(TRANSACTION_RECEIVER.test(t[open-1]?.v||'')&&family==='db')ref.type='db';
        else {
          const factory=factoryCall(t,decl,open-3);
          if(!factory||/^(db|database|cache|redis)$/i.test(shortName(factory.type)))continue;
          ref={factory};
        }
      }else if(t[i-4]?.v==='$this'&&t[i-3]?.v==='->')ref={field:receiver};
      else ref=locals.read(receiver,condition)||{};
    }
    const hint=ref.type||owner?.fields.get(ref.field||'')||'';
    if(!hint.startsWith('|')&&signals.observe(i,receiver,hint,condition))continue;
    const call={name,line,condition,...ref};
    if(!member){
      const global=fq(scope,name,true);
      const fallback=!name.includes('\\')&&!scope.functions.has(name.toLowerCase())?name.toLowerCase():'';
      calls.push({...call,global,fallback});
    }else{
      calls.push({...call,modelOp:crud(terminal(t,i).name)});
    }
  }
}
const TRANSACTION_RECEIVER=/^(?:connect|connection)$/i;

/** Only persist per-file symbolic facts. Never persist tokens, raw expressions,
 * receiver instances or resolved edges, which depend on other files.
 * @param {import('./php-scanner.mjs').PhpSource} file */
export function extractPhpUnit(file){
  const {t,decls,owners,partial}=scanPhp(file);
  const methods=decls.map(decl=>{
    const node=decl.node;
    if(partial)node.partial=true;
    /** @type {Call[]} */ const calls=[];
    scanBody(t,decl,file.tablePrefix||'',calls);
    const factory=factoryChoices(t,decl);
    return {node,calls,public:decl.public,fixed:decl.fixed,owner:decl.owner?.type||'',namespace:decl.scope.namespace,
      ...(factory?{factory}:{})};
  });
  return {file:file.file,repo:file.repo||'',tablePrefix:file.tablePrefix||'',partial,methods,
    owners:owners.map(o=>({...o,fields:[...o.fields],file:file.file}))};
}

/**
 * @typedef {ReturnType<typeof extractPhpUnit>} PhpUnit
 * @typedef {import('./php-scanner.mjs').PhpSource | {file:string,repo?:string,unit:PhpUnit}} Source
 * Separate symbol tables per repository and for test doubles. Rebuild joins
 * even on cache hits so adding or removing declarations cannot leave stale edges.
 * @param {Source[]} files */
export function buildPhpGraph(files){
  /** @type {Map<string,PhpUnit[]>} */ const repos=new Map();
  /** @type {Map<string,PhpUnit[]>} */ const tests=new Map();
  for(const file of files){
    const unit='unit' in file?file.unit:extractPhpUnit(file);
    if(!unit||unit.file!==file.file||unit.repo!==(file.repo||''))throw new Error('PHP unit root mismatch');
    const test=/(?:^|\/)(?:tests?|__tests__|specs?)\/|[._](?:spec|test)\.php$/i.test(file.file);
    add(test?tests:repos,unit.repo,unit);
  }
  const graphs=[...repos.values()].map(group=>resolvePhpUnits(group,false));
  for(const group of tests.values())graphs.push(resolvePhpUnits(group,true));
  return {nodes:graphs.flatMap(g=>g.nodes),edges:graphs.flatMap(g=>g.edges),inherited:graphs.flatMap(g=>g.inherited),
    parsePartialFiles:graphs.flatMap(g=>g.parsePartialFiles),partialFiles:graphs.flatMap(g=>g.partialFiles)};
}
