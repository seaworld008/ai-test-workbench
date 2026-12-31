// @ts-check
import {toSnakeCase} from './data-extractor.mjs';
import {redactSecrets} from '../core/redact.mjs';
import {sanitizeUntrustedCodeMetadata} from '../mcp-hub/auditor.mjs';

/**
 * Delimiters are paired once, before looking for declarations. Quoted strings are
 * opaque to the resolver. Only selected identifiers ever leave the scanner.
 * @typedef {{v:string,line:number,end:number,literal?:string,doc?:string,fieldType?:string}} Token
 * @typedef {{file:string, source:string, repo?:string, tablePrefix?:string}} PhpSource
 * @typedef {{namespace:string, uses:Map<string,string>, functions:Map<string,string>}} Scope
 * @typedef {{name:string, type:string, base:string, traits:string[], fields:Map<string,string>, table:string, isInterface:boolean}} Owner
 * @typedef {{kind:string, operation:string, line:number, evidence:string, table?:string, direction?:string, value?:string, scope?:string, path?:string, condition?:string, source?:string, executeLine?:number, mode?:string}} Signal
 * @typedef {{line:number, reason:string, target:string, candidates:string[], evidence:string}} Gap
 * @typedef {{line:number,kind:string,condition:string}} ConditionalExit
 * @typedef {{id:string, name:string, file:string, repo:string, className:string, kind:string, role:string, origin?:'test', startLine:number, endLine:number, interface:boolean, signals:Signal[], title?:string, partial?:boolean, unresolved?:Gap[], earlyExits?:ConditionalExit[], earlyExitsTruncated?:boolean}} PhpNode
 * @typedef {{node:PhpNode, scope:Scope, owner?:Owner, start:number, end:number, params:Map<string,string>, public:boolean, fixed:boolean, first:string}} Decl
 */
const MOD = /^(?:public|private|protected|static|final|abstract)$/i;

/** @param {string} text */
function lex(text){
  /** @type {Token[]} */ const t=[];
  /** @type {number[]} */ const stack=[];
  const re=/\s+|\/\/[^\r\n]*|#(?!\[)[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*(?:"|$)|'(?:\\[\s\S]|[^'\\])*(?:'|$)|\x60(?:\\[\s\S]|[^\x60\\])*(?:\x60|$)|<<<[ \t]*['"]?(\w+)['"]?[^\r\n]*|<\?(?:php|=)?|\?>|\$?\\?[\p{L}_][\p{L}\p{N}_\\]*|\d+|\?->|->|::|===|!==|==|=>|\?\?|!=|<=|>=|\.=|&&|\|\||./guy;
  let line=1, partial=false, title='', fieldType='', code=!text.includes('<?');
  while(re.lastIndex<text.length) {
    if(!code) {
      const next=text.indexOf('<?',re.lastIndex);
      if(next===-1)break;
      line+=text.slice(re.lastIndex,next).split('\n').length-1;
      re.lastIndex=next;
      code=true;
    }
    const match=re.exec(text);
    if(!match){partial=true;break;}
    let raw=match[0];
    const at=line;
    if(match[1]){
      const end=new RegExp('^[ \\t]*'+match[1]+'(?=;?\\s*$)','gm');
      end.lastIndex=re.lastIndex;
      if(!end.exec(text)){partial=true;break;}
      raw=text.slice(match.index,end.lastIndex);
      re.lastIndex=end.lastIndex;
    }
    for(let i=raw.indexOf('\n');i>=0;i=raw.indexOf('\n',i+1))line++;
    if(raw==='?>'){code=false;continue;}
    if(raw.startsWith('<?')||/^\s/.test(raw))continue;
    if(/^\/[/*]|^#(?!\[)/.test(raw)){
      if(raw.startsWith('/*')&&!raw.endsWith('*/'))partial=true;
      fieldType=raw.startsWith('/**')?raw.match(/@var\s+(\\?[\w\\]+)(?=\s|\*\/)/i)?.[1]||'':'';
      title=raw.slice(0,512).replace(/^\/[/*]+|^#|\*\/$/g,'').replace(/^\s*\*?\s*/,'').split(/\r?\n|@/)[0].trim().slice(0,96);
      continue;
    }
    if(t.length>=200_000||stack.length>=512){partial=true;break;}
    /** @type {Token} */ const tok={v:raw,line:at,end:t.length};
    if(match[1]||/^['"\x60]/.test(raw)){
      if(!match[1]&&(raw.length<2||raw[0]!==raw.at(-1)))partial=true;
      tok.v='"';
      if(!match[1])tok.literal=raw.slice(1,-1);
    }else if('([{'.includes(raw))stack.push(t.length);
    else if(')]}'.includes(raw)){
      const open=stack.pop();
      if(open===undefined||'([{'.indexOf(t[open].v)!==')]}'.indexOf(raw))partial=true;
      else { t[open].end=t.length; tok.end=open; }
    }
    if(title&&raw.toLowerCase()==='function'){
      tok.doc=sanitizeUntrustedCodeMetadata(redactSecrets(title))
        .replace(/https?:\/\/\S+|[a-z0-9_+/-]{40,}/gi,'[REDACTED]').replace(/[<>\x60]/g,'').trim();
    }
    if(fieldType&&raw.startsWith('$'))tok.fieldType=fieldType;
    if(!MOD.test(raw)){title='';fieldType='';}
    t.push(tok);
  }
  return {t,partial:partial||stack.length>0};
}

/** @param {string} symbol */
export function shortName(symbol){return symbol.split('\\').pop()||'';}
/** @param {Scope} scope @param {string} symbol @param {boolean} [fn] */
export function fq(scope,symbol,fn=false){
  const s=symbol.toLowerCase();
  if(!s||s.startsWith('\\'))return s.slice(1);
  const first=s.split('\\')[0];
  const alias=(fn&&!s.includes('\\')?scope.functions:scope.uses).get(first);
  if(alias)return alias+s.slice(first.length);
  return scope.namespace+(s.startsWith('namespace\\')?s.slice(10):s);
}
/** @param {string} s @param {string} prefix */
export function prefixed(s,prefix){return s.startsWith(prefix)?s:prefix+s;}

/** @param {Token[]} t @param {number} start @param {Scope} scope @param {Owner|undefined} owner */
function imports(t,start,scope,owner){
  let i=start, prefix='';
  const fn=t[i]?.v.toLowerCase()==='function';
  if(fn)i++;
  for(;i<t.length&&i<start+512&&t[i].v!==';';i++){
    if(t[i].v==='{'&&owner)return t[i].end;
    if([',','}'].includes(t[i].v))continue;
    const name=t[i].v;
    if(owner){owner.traits.push(fq(scope,name));continue;}
    if(t[i+1]?.v==='{'){prefix=name;i++;continue;}
    let alias=shortName(name);
    if(t[i+1]?.v.toLowerCase()==='as'){alias=t[i+2]?.v||alias;i+=2;}
    (fn?scope.functions:scope.uses).set(alias.toLowerCase(),(prefix+name).replace(/^\\/,'').toLowerCase());
  }
  return i;
}

/** A compound hint is a set of possible types, never the class closest to
 * the variable. Keep the ambiguity marker even if one arm is a scalar.
 * @param {Token[]} t @param {number} before @param {number} start @param {Scope} scope */
function parameterType(t,before,start,scope){
  let i=before-1;
  if(t[i]?.v==='&')i--; // pass-by-reference, not an intersection
  const types=[];
  let compound=false;
  while(i>=start){
    const token=t[i--].v;
    if(token==='|'||token==='&'){compound=true;continue;}
    if(token==='('||token===')'||token==='?')continue;
    if(!/^\\?[a-z_][\w\\]*$/i.test(token)||MOD.test(token)||/^readonly$/i.test(token))break;
    if(!/^(?:int|float|string|bool|object|array|callable|null|false|true|mixed|iterable)$/i.test(token))
      types.push(fq(scope,token));
  }
  return compound?'|'+types.reverse().join('|'):types[0]||'';
}

/** @param {PhpSource} input */
export function scanPhp(input){
  const {file,source,tablePrefix=''}=input;
  const {t,partial:broken}=lex(source);
  let partial=broken, classEnd=-1, nsEnd=-1;
  /** @type {Scope} */ let scope={namespace:'',uses:new Map(),functions:new Map()};
  /** @type {Owner|undefined} */ let owner;
  /** @type {Owner[]} */ const owners=[];
  /** @type {Decl[]} */ const decls=[];
  const ids=new Set();
  for(let i=0;i<t.length;i++){
    if(i===classEnd)owner=undefined;
    if(i===nsEnd)scope={namespace:'',uses:new Map(),functions:new Map()};
    const keyword=t[i].v.toLowerCase();
    if(keyword==='namespace'&&!owner){
      const blank=t[i+1]?.v==='{', mark=t[i+(blank?1:2)];
      scope={namespace:blank?'':(t[i+1]?.v||'').toLowerCase()+'\\',uses:new Map(),functions:new Map()};
      nsEnd=mark?.v==='{'?mark.end:-1;
      continue;
    }
    if(keyword==='use'&&t[i+1]?.v!=='('){i=imports(t,i+1,scope,owner);continue;}
    if(/^(?:class|trait|interface)$/.test(keyword)&&t[i-1]?.v!=='::'){
      const name=t[i+1]?.v;
      if(!name||t[i-1]?.v.toLowerCase()==='new'){partial=true;continue;}
      const base=t[i+2]?.v.toLowerCase()==='extends'?fq(scope,t[i+3]?.v||''):'';
      while(i<t.length&&t[i].v!=='{')i++;
      if(!t[i]||t[i].end<=i){partial=true;break;}
      classEnd=t[i].end;
      owner={name,type:fq(scope,name),base,traits:[],fields:new Map(),isInterface:keyword==='interface',
        table:/^(?:model|pivot|basemodel|authenticatable)$/i.test(shortName(base))?prefixed(toSnakeCase(name),tablePrefix):''};
      owners.push(owner);
      continue;
    }
    if(owner&&(keyword==='$table'||keyword==='$name')&&t[i+1]?.v==='='){
      const table=t[i+2]?.literal;
      if(table&&/^[a-z_][\w.]*$/i.test(table)&&(owner.table||/(?:^|\/)models?\//i.test(file))){
        owner.table=keyword==='$table'?table:prefixed(table,tablePrefix);
      }
    }
    if(owner&&keyword.startsWith('$')){
      const declared=t[i].fieldType||((MOD.test(t[i-2]?.v)||t[i-2]?.v==='?')&&!MOD.test(t[i-1]?.v)?t[i-1]?.v:'');
      if(declared&&/^\\?[a-z_][a-z_0-9\\]*$/i.test(declared)&&
        !/^(?:int|float|string|bool|object|array|callable|mixed|null|self|static|parent)$/i.test(declared)){
        owner.fields.set(t[i].v.slice(1),fq(scope,declared));
      }
    }
    if(keyword!=='function')continue;
    const at=i+(t[i+1]?.v==='&'?2:1),name=t[at]?.v;
    if(name==='(')continue; // anonymous closure
    if(!name||t[at+1]?.v!=='('||t[at+1].end<=at+1){partial=true;continue;}
    const params=new Map();
    let isPublic=true,fixed=false,first='';
    for(let j=i-1;j>=0&&MOD.test(t[j].v);j--){
      if(/^(?:protected|private)$/i.test(t[j].v))isPublic=false;
      if(/^(?:private|final)$/i.test(t[j].v))fixed=true;
    }
    for(let j=at+2;j<t[at+1].end;j++){
      if(!t[j].v.startsWith('$'))continue;
      const type=parameterType(t,j,at+2,scope);
      if(!first)first=t[j].v;
      if(type)params.set(t[j].v,type);
    }
    let start=t[at+1].end+1;
    while(start<t.length&&t[start].v!=='{'&&t[start].v!==';')start++;
    if(!t[start]||(t[start].v==='{'&&t[start].end<=start)){partial=true;break;}
    const end=t[start].end;
    let id=file+'#'+name;
    if(ids.has(id))id+='@'+t[i].line;
    if(ids.has(id))id+='_'+ids.size;
    ids.add(id);
    const role=!owner?'function':/\/controller\//i.test(file)?'controller':owner.table?'mapper':/\/(?:services?|logic|library)\//i.test(file)?'service':'class';
    /** @type {PhpNode} */
    const node={file,id,name,repo:input.repo||'',kind:owner?'method':'function',className:owner?.name||'',role,
      startLine:t[i].line,endLine:t[end].line,interface:!!owner?.isInterface,signals:[],...(t[i].doc?{title:t[i].doc}:{})};
    decls.push({node,owner,scope,start,end,params,public:isPublic&&t[start].v==='{',fixed,first});
    // FastAdmin often assigns a model in the initializer, then uses it in actions.
    if(owner&&/^(?:_?initialize|__construct)$/i.test(name)){
      for(let j=start+1;j<end;j++){
        if(t[j].v==='$this'&&t[j+1]?.v==='->'&&t[j+3]?.v==='='){
          const field=t[j+2].v, rhs=t[j+4]?.v;
          if(rhs?.toLowerCase()==='model'&&t[j+5]?.v==='('&&t[j+7]?.v===')'&&t[j+8]?.v===';'){
            const model=t[j+6].literal?.replaceAll('/','\\');
            if(model&&/^\\?[a-z_][\w\\]*$/i.test(model)){
              const type='@'+model.replace(/^\\/,'').toLowerCase();
              owner.fields.set(field,owner.fields.has(field)&&owner.fields.get(field)!==type?'':type);
            }
            continue;
          }
          const type=rhs?.toLowerCase()==='new'&&!t[j+5]?.v.startsWith('$')?fq(scope,t[j+5]?.v||''):
            t[j+5]?.v===';'?params.get(rhs):undefined;
          if(!type)continue;
          owner.fields.set(field,owner.fields.has(field)&&owner.fields.get(field)!==type?'':type);
        }
      }
    }
    i=end;
  }
  return {t,decls,owners,partial};
}
