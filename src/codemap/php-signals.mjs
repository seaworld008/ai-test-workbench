// @ts-check
import {prefixed,shortName} from './php-scanner.mjs';
import {extractSqlTablesFromSnippet} from './sql-columns.mjs';
import {toSnakeCase} from './data-extractor.mjs';
import {redactSecrets} from '../core/redact.mjs';

/**
 * @typedef {import('./php-scanner.mjs').Token} Token
 * @typedef {import('./php-scanner.mjs').Signal} Signal
 * @typedef {import('./php-scanner.mjs').PhpNode} PhpNode
 * @typedef {{path?:string,scope:string,value?:string}} Destination
 */
const TABLE=/^[a-z_][\w.]{0,127}$/i;
const TRANSACTIONS=new Map([['starttrans','begin'],['begintransaction','begin'],['commit','commit'],['rollback','rollback'],['transaction','transaction']]);
const CACHE_READ=/^(?:[hmz]?get|[hm]?getall|[hs]?exists|has|[lpz]?len|ttl|pttl|scard|smembers|sismember|keys|lrange|zrange|zscore)$/i;
const CACHE_WRITE=/^(?:[hmz]?set|setex|psetex|setnx|[lr](?:push|pop|rem)|sadd|srem|[hz]?del|delete|remove|expire|expireat|zadd|zrem|incr(?:by)?|decr(?:by)?|clear)$/i;

/** @param {PhpNode} node @param {number} line @param {string} target @param {string} reason @param {string[]} [candidates] */
export function gap(node,line,target,reason,candidates=[]){
  node.partial=true;
  const list=node.unresolved??=[];
  if(list.length<16)list.push({line,target:target.slice(0,96),reason,candidates:candidates.slice(0,5),evidence:'UNKNOWN'});
  else if(list.length===16)list.push({line,target:'',reason:'DIAGNOSTIC_LIMIT',candidates:[],evidence:'UNKNOWN'});
}

/** @param {string} verb */
export function crud(verb){
  if(/^(find|findOrFail|select|selectOrFail|value|column|count|sum|max|min|avg|paginate|get|all|first|exists|chunk)$/i.test(verb))return 'read';
  if(/^(insert|insertGetId|insertAll|create|createMany)$/i.test(verb))return 'insert';
  if(/^(update|setField|setInc|setDec|increment|decrement)$/i.test(verb))return 'update';
  if(/^(delete|destroy|forceDelete)$/i.test(verb))return 'delete';
  if(/^(save|saveAll|replace|upsert|saveMany)$/i.test(verb))return 'write';
  return '';
}

/** @param {number} line @param {string} table @param {string} operation @param {string} source @param {string} evidence @param {string} [condition] */
export function database(line,table,operation,source,evidence,condition){
  const direction=operation==='read'||operation==='reference'?operation:'write';
  return {kind:'DB',line,table,operation,direction,source,evidence,...(condition?{condition}:{})};
}

/** @param {Token[]} t @param {number} i */
export function terminal(t,i){
  let current=i;
  for(let count=0;count<48&&t[current+1]?.v==='(';count++){
    const close=t[current+1].end;
    if(close<=current+1||t[close+1]?.v!=='->'||t[close+3]?.v!=='(')break;
    current=close+2;
  }
  return {name:t[current].v,line:t[current].line};
}

/** Only static paths and plain host names, never user info, queries or fragments.
 * @param {Token[]} t @param {number} start */
function destination(t,start){
  const literal=t[start]?.literal||'';
  let scope='unknown',host='', route='', last=start;
  if(/^https?:\/\/$/i.test(literal)&&t[start+1]?.v==='.'&&t[start+2]?.v==='$_SERVER'&&
    /^(?:HTTP_HOST|SERVER_NAME)$/.test(t[start+4]?.literal||'')&&t[start+6]?.v==='.'){
    route=t[start+7]?.literal||'';
    last=start+7;
    scope='same-site';
  }else if(/^\/(?!\/)/.test(literal)){
    route=literal;
    scope='same-site';
  }else if(/^(https?:)?\/\//i.test(literal)){
    const url=/^(?:https?:)?\/\/(?:[^/?#@]+@)?([\w.-]+)(?::\d+)?(\/[^?#]*)?/i.exec(literal);
    if(url){scope='external';host=url[1];route=url[2]||'/';}
  }
  const path=route.split(/[?#]/,1)[0];
  if(t[last+1]?.v==='.'&&!/[?#]/.test(literal)&&!/[?#]/.test(route)&&!t[last+2]?.literal?.startsWith('?')){
    return {scope:'unknown'};
  }
  if(!/^\/(?!\/)[\w./~-]{0,200}$/.test(path)||redactSecrets(path)!==path||/[\da-z_-]{32}/i.test(path)){
    return {scope:'unknown'};
  }
  return {scope,path,value:host+path};
}

/**
 * Recognize SQL only at execution/preparation sites. The binding is local to
 * one method. UPDATE in SELECT ... FOR UPDATE must never become a write.
 * @param {string} raw @param {Map<string,string>} tables
 */
function sqlAccess(raw,tables){
  const sql=raw.slice(0,65536).replace(/'(?:''|[^'])*'|\/\*[\s\S]*?\*\/|--[^\r\n]*/g,' ')
    .replace(/\{?(\$[a-z_]\w*)\}?/gi,(_,key)=>tables.get(key)||'?');
  const verb=sql.match(/^\s*(SELECT|INSERT|UPDATE|DELETE|REPLACE)\b/i)?.[1]||'';
  const operation=crud(verb);
  const names=extractSqlTablesFromSnippet(sql);
  return {operation,names};
}

/** @param {Token[]} t @param {PhpNode} node @param {string} prefix */
export function methodSignals(t,node,prefix){
  /** @type {Map<string,string>} */ const tables=new Map();
  /** @type {Map<string,string>} */ const builders=new Map();
  /** @type {Map<string,Destination>} */ const urls=new Map();
  /** @type {Map<string,string>} */ const sqlVars=new Map();
  /** @type {Map<string,Signal[]>} */ const prepared=new Map();
  /** @param {number} i */
  function assignment(i){
    const key=t[i].v;
    if(t[i+1]?.v==='.='&&t[i+2]?.literal?.startsWith('?'))return;
    tables.delete(key);builders.delete(key);urls.delete(key);sqlVars.delete(key);prepared.delete(key);
    const literal=t[i+2]?.literal;
    if(!literal)return;
    if(/^(?:https?:)?\//i.test(literal))urls.set(key,destination(t,i+2));
    if(/^\s*(?:INSERT|UPDATE|SELECT|DELETE|REPLACE)\b/i.test(literal))sqlVars.set(key,literal);
  }
  /**
   * @param {number} i @param {string} receiver @param {string} type @param {string} condition
   */
  function observe(i,receiver,type,condition){
    const {v:name,line}=t[i], fn=shortName(name).toLowerCase();
    const site={line,...(condition?{condition}:{})};
    const family=shortName(type||receiver).replace(/^\$/,'').toLowerCase();
    const arg=t[i+2], keyword=arg?.literal||'', direct=!receiver;
    const db=family==='db'||family==='database';
    if(fn==='getpdo'&&(db||family==='connection'))return true;
    const statement=prepared.get(receiver);
    if(statement&&/^(execute|fetch|fetchall|fetchcolumn|rowcount)$/.test(fn)){
      if(fn==='execute')for(const s of statement)s.executeLine??=line;
      return true;
    }
    const tx=TRANSACTIONS.get(fn);
    if(tx&&(db||/^(?:pdo|connection)$/.test(family))){
      node.signals.push({...site,kind:'TRANSACTION',operation:tx,evidence:'B'});
      return true;
    }
    if((db&&/^(?:name|table)$/.test(fn))||(direct&&/^(?:db|model)$/.test(fn))){
      const model=fn==='model';
      let table=keyword;
      if(model)table=toSnakeCase(shortName(keyword.replaceAll('/','\\')));
      if(!TABLE.test(table)||![',',')'].includes(t[i+3]?.v)){
        gap(node,line,name,'DYNAMIC_TABLE');
        return true;
      }
      table=fn==='table'?table:prefixed(table,prefix);
      const last=terminal(t,i);
      const op=crud(last.name);
      const variable=t[i-(direct?1:3)]?.v==='='?t[i-(direct?2:4)]?.v:'';
      if(variable?.startsWith('$')){
        if(last.name.toLowerCase()==='gettable')tables.set(variable,table);
        else if(!op)builders.set(variable,table);
      }
      node.signals.push(database(line,table,op||'reference',model?'model-convention':'query-builder',model?'D':'B',condition));
      return true;
    }
    const builder=builders.get(receiver);
    if(builder){
      const op=crud(terminal(t,i).name);
      if(op)node.signals.push(database(line,builder,op,'query-variable','C',condition));
      return true;
    }
    const sql=keyword||sqlVars.get(arg?.v);
    const sqlReceiver=/^(db|pdo|connection)$/.test(family);
    if((fn==='prepare'&&receiver&&(sqlReceiver||/^\s*(?:insert|update|select|delete|replace)\b/i.test(sql||'')))||
        (/^(?:execute|query|exec|statement)$/.test(fn)&&sqlReceiver)){
      const access=sql&&sqlAccess(sql,tables);
      const offset=receiver===')'?t[i-2].end-1:i;
      const variable=t[offset-3]?.v==='='?t[offset-4]?.v:'';
      /** @type {Signal[]} */ const statements=[];
      if(fn==='prepare'&&variable?.startsWith('$'))prepared.set(variable,statements);
      if(!access||!access.names.length||!access.operation)gap(node,line,name,'DYNAMIC_SQL');
      else for(const [index,table] of access.names.entries()){
        const indirect=!keyword||sql.includes('$')||index>0;
        const signal=database(line,table,index===0?access.operation:'read',fn==='prepare'?'prepared-sql':'sql',indirect?'C':'B',condition);
        statements.push(signal);
        node.signals.push(signal);
      }
      return true;
    }
    if(/^(?:redis|predis|cache)$/.test(family)||direct&&fn==='cache'){
      const kind=family.includes('redis')?'REDIS':'CACHE';
      const operation=direct?(t[i+1].end===i+3?'get':'set'):name;
      const direction=CACHE_READ.test(operation)?'read':CACHE_WRITE.test(operation)?'write':'unknown';
      const nx=kind==='REDIS'&&(fn==='setnx'||fn==='set'&&t.slice(i+4,Math.min(i+36,t[i+1].end))
        .some((tok,k)=>tok.literal?.toLowerCase()==='nx'&&['[','('].includes(t[i+3+k]?.v)));
      node.signals.push({...site,kind,operation,direction,evidence:type||direct?'B':'C',...(nx?{mode:'if-absent'}:{})});
      return true;
    }
    const helper=direct&&/^(?:send_?curl|curl_init|http_?(?:post|get|request)|file_get_contents)$/.test(fn);
    if(helper||(/^(?:http|httpclient|curl|guzzle)$/.test(family)&&/^(?:get|post|put|delete|patch|request|sendrequest)$/.test(fn))){
      const target=urls.get(arg?.v)||destination(t,i+2);
      if(fn==='file_get_contents'&&target.scope!=='external')return false;
      if(target.scope==='unknown')gap(node,line,name,'DYNAMIC_HTTP');
      node.signals.push({...site,kind:'HTTP',operation:name,...target,
        evidence:target.scope==='unknown'?'UNKNOWN':helper||target.scope==='same-site'?'C':'B'});
      return !helper;
    }
    return db;
  }
  return {assignment,observe};
}
