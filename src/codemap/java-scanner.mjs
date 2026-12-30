// @ts-check
import { extractSqlTablesFromSnippet } from './sql-columns.mjs';
/**
 * Lightweight Java declaration/call scanner. Match delimiters once, and discard
 * literal payloads and comments before looking for calls. It does not type-check
 * Java. Unbalanced input, overload ambiguity or work limits mark an index gap.
 * @typedef {{v:string,line:number,end:number,literal?:string,fragment?:string}} Token
 * @typedef {{name:string, receiver:string, arity:number, line:number, topic?:string,signature?:string,localType?:string}} Call
 * @typedef {{name:string,line:number,value?:string,sql?:{tables:string[],partial:boolean}}} Annotation
 * @typedef {{name:string,startLine:number,endLine:number,hasBody:boolean,arity:number,signature:string,params:Map<string,string>,calls:Call[],annotations:Annotation[]}} Method
 */
const ID = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;
const MOD = new Set('private public static final protected native synchronized abstract default strictfp transient volatile'.split(' '));
const RESERVED = new Set('if for while do try catch switch synchronized throw return new assert else case this super'.split(' '));
/** @param {string} text */
function tokens(text) {
  /** @type {Token[]} */ const list = [];
  /** @type {number[]} */ const stack = [];
  const lex = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"""(?:\\[\s\S]|(?!""")[^\\])*(?:"""|$)|"(?:\\[\s\S]|[^"\\\n])*(?:"|(?=\n)|$)|'(?:\\[\s\S]|[^'\\\n])*(?:'|(?=\n)|$)|[\p{L}_$][\p{L}\p{N}_$]*|\d+|\s+|::|->|./gu;
  let line = 1, partial = false;
  for (const match of text.matchAll(lex)) {
    const raw = match[0], at = line;
    for (let i = raw.indexOf('\n'); i >= 0; i = raw.indexOf('\n', i+1)) line++;
    if (raw.startsWith('/*') && !raw.endsWith('*/')) partial = true;
    if (/^\s|^\/[/*]/.test(raw)) continue;
    if (list.length >= 150_000 || stack.length > 512) { partial = true; break; }
    const token = { v: raw, line: at, end: list.length };
    if (raw[0] === '"' || raw[0] === "'") {
      if (raw.length === 1 || raw.at(-1) !== raw[0]) partial = true;
      token.v = '"';
      // Temporary scanner tokens stay local. SQL projection never exports raw fragments.
      if (raw.startsWith('"'))Object.assign(token,{fragment:raw.startsWith('"""')?raw.slice(3,-3):raw.slice(1,-1)});
      // Only keep symbolic topic/job identifiers. Never expose argument payloads.
      if (/^"[a-zA-Z_][\w./#%+-]{0,79}"$/.test(raw)) Object.assign(token, { literal: raw.slice(1,-1) });
    } else if ('([{'.includes(raw)) stack.push(list.length);
    else if (')]}'.includes(raw)) {
      const open = stack.pop();
      if (open === undefined || '([{'.indexOf(list[open].v) !== ')]}'.indexOf(raw)) partial = true;
      else list[open].end = list.length;
    }
    list.push(token);
  }
  return { list, partial: partial || stack.length > 0 };
}
/** @param {Token[]} t @param {number} i @param {number} end */
function symbolic(t, i, end) {
  if (i>=end) return;
  const first=t[i];
  let value=first.literal;
  if (ID.test(first.v)) {
    value=first.v;
    while (i+2<end && t[i+1].v==='.' && ID.test(t[i+2].v)) {value+='.'+t[i+2].v;i+=2;}
    if (!/(?:^|\.)[A-Z][A-Z0-9_$]*$/.test(value)) value=undefined;
  }
  if (value && value.length<=120 && (i+1===end || t[i+1].v===',') && !/password|token|secret|credential|[a-zA-Z0-9]{32}/i.test(value)) return value;
}
/** Project ONLY table identifiers from literal annotation arguments. Any computed
 * SQL, provider, or unresolved fragment leaves the method incomplete.
 * @param {Token[]} t @param {number} start @param {number} end
 */
function annotationTables(t,start,end) {
  const parts=[];
  let partial=false;
  for(let i=start;i<end;i++){
    const token=t[i];
    if(token.fragment!==undefined)parts.push(token.fragment);
    else if(!['{','}',',','+','=','value'].includes(token.v))partial=true;
  }
  const raw=parts.join(' ');
  if(!raw || raw.length>65536 || /\$\{|<(?:if|choose|include|foreach|when)\b/i.test(raw))partial=true;
  const sql=raw.slice(0,65536)
    .replace(/'(?:''|[^'])*'|\/\*[\s\S]*?\*\/|--[^\r\n]*/g,' ')
    .replace(/\$\{[^}]*\}/g,'?');
  const tables=extractSqlTablesFromSnippet(sql);
  return {tables,partial:partial||tables.length===0};
}
/** @param {Token[]} t @param {number} i @param {Annotation[]} annotations */
function annotation(t,i,annotations) {
  const line=t[i].line;
  i++;
  while(t[i+1]?.v==='.' && t[i+2])i+=2;
  const name=t[i++]?.v;
  if (!name) return i;
  let value,sql;
  if(t[i]?.v==='(') {
    const end=t[i].end;
    if (/^(Select|Insert|Update|Delete)$/.test(name))sql=annotationTables(t,i+1,end);
    value=symbolic(t,i+1,end);
    for(let n=i+1;n<end;n=t[n].end+1) {
      if ((t[n].v==='topic'||t[n].v==='value') && t[n+1]?.v==='=') value=symbolic(t,n+2,end);
    }
    i=end+1;
  }
  annotations.push({name,line,...(sql?{sql}:value?{value}:{})});
  return i;
}
/** @param {Token[]} t @param {number} from @param {number} to @param {boolean} decl */
function args(t,from,to,decl) {
  /** @type {Map<string,string>} */ const vars=new Map();
  const signature=[];
  let arity=0, generics=0, type='', name='';
  for(let i=from;i<=to;i++) {
    if(i===to || (t[i].v===',' && !generics)) {
      if(i>from) {
        arity++;
        if(decl){ signature.push(type||'?'); if(type && name)vars.set(name,type); type='';name=''; }
      }
      continue;
    }
    const tok=t[i];
    if(decl && tok.v==='@'){i=annotation(t,i,[])-1;continue;}
    if(decl && tok.v==='<'){generics++;continue;}
    if(decl && tok.v==='>'){generics=Math.max(0,generics-1);continue;}
    if(decl && !generics && ID.test(tok.v) && !MOD.has(tok.v)) {type=name; name=tok.v;}
    i=tok.end;
  }
  return {params:vars,arity,signature:signature.join(',')};
}
/** @param {Token[]} t @param {number} from @param {number} to @param {Method} method */
function collectCalls(t,from,to,method) {
  // Resolve only explicit local declaration types. Retire each binding when
  // leaving its block and never guess types for 'var' or factory expressions.
  const locals=new Map(method.params);
  /** @type {Array<{name:string,old?:string,end:number}>} */ const restore=[];
  const scopes=[to];
  for(let i=from;i<to;i++) {
    const {v:name,line}=t[i];
    if (name==='{') { scopes.push(t[i].end); continue; }
    if (name==='}') {
      scopes.pop();
      while ((restore.at(-1)?.end??Infinity)<=i) {
        const entry=restore.pop();
        if(entry?.old) locals.set(entry.name,entry.old);
        else if(entry) locals.delete(entry.name);
      }
      continue;
    }
    if(!ID.test(name)||RESERVED.has(name)||t[i-1]?.v==='new'||t[i-1]?.v==='@')continue;
    if (t[i+1]?.v==='='||t[i+1]?.v===';') {
      let j=i-1;
      if(t[j]?.v==='>') {
        let depth=1;
        for(j--;j>=from&&depth>0&&i-j<=64;j--) {
          if(t[j].v==='>')depth++;
          if(t[j].v==='<')depth--;
        }
        if(depth!==0)continue;
      }
      const type=t[j]?.v;
      if(type && /^(?:[A-Z][\w$]*|long|int|boolean|float|double|short|byte|char)$/.test(type)) {
        restore.push({name,old:locals.get(name),end:scopes.at(-1)??to});
        locals.set(name,type);
      }
      continue;
    }
    const ref=t[i-1]?.v==='::';
    if(t[i+1]?.v!=='('&&!ref)continue;
    const getter=t[i-1]?.v==='.' && t[i-2]?.v===')' && t[i-3]?.v==='(' && t[i-4]?.v==='getBaseMapper'
      && (t[i-5]?.v!=='.' || t[i-6]?.v==='this' || t[i-6]?.v==='super');
    const receiver=getter?'getBaseMapper()':ref||t[i-1]?.v==='.' ? t[i-2]?.v : '';
    if(!getter && receiver && !ID.test(receiver))continue;
    const end=ref?i:t[i+1].end;
    const arity=ref||end-i>512 ? -1:args(t,i+2,end,false).arity;
    let topic=/^(?:send|publish|subscribe|syncSend|asyncSend|convertAndSend|format)/.test(name)?symbolic(t,i+2,end):undefined;
    if (name==='setQos' && end===i+3 && /^[012]$/.test(t[i+2].v)) topic=t[i+2].v;
    const signature=arity===1&&i+3===end ? locals.get(t[i+2].v) : undefined;
    const localType=t[i-3]?.v==='.' ? undefined : locals.get(receiver);
    method.calls.push({name,line,receiver,arity,...(localType?{localType}:{}),...(topic?{topic}:{}),...(signature?{signature}:{})});
    if(method.calls.length>=1024)return false;
  }
  return true;
}
/** @param {string} file @param {string} text */
export function extractJavaUnit(file,text) {
  const {list:t,partial}=tokens(text);
  const unit={file,source:'',partial,
    fields:/** @type {Map<string,string>} */(new Map()),
    topics:/** @type {Map<string,string>} */(new Map()),
    serviceMapper:'',serviceEntity:'',
    imports:/** @type {string[]} */([]),
    annotations:/** @type {Annotation[]} */([]),
    methods:/** @type {Method[]} */([]),isInterface:false};
  Object.defineProperty(unit,'source',{value:text,enumerable:false});
  let first=-1;
  for(let i=0;i<t.length;i++) {
    if(t[i].v==='import') {
      i++;
      if(t[i]?.v==='static')i++;
      let spec='';
      for(;i<t.length&&t[i].v!==';';i++)spec+=t[i].v;
      if(spec.length<=512)unit.imports.push(spec);
    } else if(t[i].v==='@') i=annotation(t,i,unit.annotations)-1;
    else if(['class','interface','record'].includes(t[i].v) && t[i-1]?.v!=='.') {
      unit.isInterface=t[i].v==='interface';
      for(;i<t.length;i=t[i].end+1) {
        if(t[i].v==='{'){first=i;break;}
        if(t[i].v==='extends') {
          const prefix='com.baomidou.mybatisplus.extension.service.impl.';
          let j=i+1;
          while(t[j+1]?.v==='.' && t[j+2] && j-i<32)j+=2;
          const type=t.slice(i+1,j+1).map(token=>token.v).join('');
          const explicit=unit.imports.find(s=>s.endsWith('.ServiceImpl'));
          const isPlus=type===prefix+'ServiceImpl' || (type==='ServiceImpl' &&
            (explicit ? explicit===prefix+type : unit.imports.includes(prefix+'*')));
          if(isPlus && t[j+1]?.v==='<' && t[j+3]?.v===',' && t[j+5]?.v==='>'){
            unit.serviceMapper=t[j+2].v;
            unit.serviceEntity=t[j+4].v;
          }
        }
      }
      break;
    }
  }
  if(first<0)return unit;
  const stop=t[first].end;
  /** @type {Annotation[]} */ let annotations=[];
  let declStart=0, equals=false, generics=0;
  let prev='',last='', reset=true;
  for(let i=first+1;i<stop;i++) {
    const tok=t[i],v=tok.v;
    if(reset){annotations=[];equals=false;declStart=0;prev='';last='';reset=false;generics=0;}
    if(v==='@'){i=annotation(t,i,annotations)-1;continue;}
    if(v===';'||v==='=') {
      if(v==='=' && !equals && /TOPIC/.test(last) && t[i+2]?.v===';') {
        const value=symbolic(t,i+1,i+2);
        if(value?.includes('/') && !value.includes('..'))unit.topics.set(last,value);
      }
      if(!equals&&prev&&last)unit.fields.set(last,prev);
      equals=true;
      if(v===';') reset=true;
      continue;
    }
    if(v==='{') { i=tok.end; reset=true; continue; }
    if(equals){ i=tok.end;continue; }
    if(!declStart)declStart=tok.line;
    if(v==='<'){generics++;continue;}
    if(v==='>'){generics=Math.max(0,generics-1);continue;}
    if(generics>0 || MOD.has(v))continue;
    if(ID.test(v)){prev=last;last=v;continue;}
    if(v!=='(' || !last || RESERVED.has(last))continue;
    let after=tok.end+1;
    if(t[after]?.v==='throws')while(after<stop&&t[after].v!=='{'&&t[after].v!==';')after++;
    if(after>=stop||!['{',';'].includes(t[after].v)){unit.partial=true;i=tok.end;continue;}
    const end=t[after].end;
    const method={name:last,startLine:declStart,endLine:t[end].line,hasBody:t[after].v==='{',...args(t,i+1,tok.end,true),annotations,calls:/** @type {Call[]} */([])};
    if(!collectCalls(t,after+1,end,method))unit.partial=true;
    unit.methods.push(method);
    i=end;reset=true;
  }
  return unit;
}
