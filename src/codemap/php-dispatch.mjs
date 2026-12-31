// @ts-check
import {createHash} from 'node:crypto';
import {fq} from './php-scanner.mjs';

/**
 * @typedef {import('./php-scanner.mjs').Token} Token
 * @typedef {import('./php-scanner.mjs').Decl} Decl
 * @typedef {{type:string,method:string,key?:string}} FactoryCall
 * @typedef {{type?:string,field?:string,factory?:FactoryCall,model?:string,virtual?:boolean}} Ref
 * @typedef {{type:string,key:string,line:number,singleton?:boolean}} Choice
 */
const identifier=/^\\?[a-z_][a-z_0-9\\]*$/i;

/** Keys are for matching, never render argument data. Accept only simple
 * non-numeric identifiers and small decimal integers, without coercions.
 * @param {Token} token */
function discriminator(token) {
  if(!token)return '';
  const numeric=/^(0|[1-9]\d{0,8})$/.test(token.v);
  if(!numeric&&(!token.literal||!/^[A-Za-z_][\w-]{0,63}$/.test(token.literal)))return '';
  return (numeric?'n':'s')+createHash('sha256').update(token.literal??token.v).digest('hex').slice(0,24);
}

/** @param {Decl} d @param {string} name */
function classType(d,name){
  if(!identifier.test(name))return '';
  if(/^self$/i.test(name))return d.owner?.type||'';
  if(/^parent$/i.test(name))return d.owner?.base||'';
  if(/^static$/i.test(name))return ''; // late-bound subclasses
  return fq(d.scope,name);
}

/** Only a complete return expression qualifies. Never use the first "new"
 * encountered as proof of an object's runtime type.
 * @param {Token[]} t @param {Decl} d @param {number} i */
function created(t,d,i){
  if(t[i]?.v.toLowerCase()!=='new')return null;
  const type=classType(d,t[i+1]?.v||'');
  const end=t[i+2]?.v==='('?t[i+2].end+1:i+2;
  return type&&t[end]?.v===';'?{type,end:end+1,line:t[i].line}:null;
}

/** Conservative switch grammar. Recognizes grouped cases, either returning
 * directly or assigning one local and breaking to a final return. Unsupported
 * fallthrough, missing defaults or competing statements stay unresolved.
 * @param {Token[]} t @param {Decl} d @returns {Choice[]|undefined} */
export function factoryChoices(t,d){
  let i=d.start+1;
  const {end}=d;
  // A singleton factory must initialize and return the same static field.
  // Arbitrary methods sharing its name or an unknown parent stay unbound.
  if(d.owner&&t[i]?.v.toLowerCase()==='if'&&t[i+1]?.v==='('){
    const block=t[i+1].end+1,field=t[block+3]?.v;
    const guard=block-i<14?t.slice(i+2,block-1).map(x=>x.v).join(''):'';
    if((guard==='!self::'+field||guard==='is_null(self::'+field+')')&&
      t[block]?.v==='{'&&t[block+1]?.v.toLowerCase()==='self'&&t[block+2]?.v==='::'&&field?.startsWith('$')&&
      t[block+4]?.v==='='&&t[block+5]?.v.toLowerCase()==='new'&&/^(?:self|static)$/i.test(t[block+6]?.v)&&
      t[block+7]?.v==='('&&t[block+7].end+2===t[block].end&&t[block].end+6===end&&
      t[end-5]?.v.toLowerCase()==='return'&&t[end-4]?.v.toLowerCase()==='self'&&t[end-3]?.v==='::'&&t[end-2]?.v===field)
      return [{type:d.owner.type,line:t[block+5].line,key:'*',singleton:true}];
  }
  if(t[i]?.v.toLowerCase()==='return'){
    const x=created(t,d,i+1);
    if(x&&x.end===end)return [{type:x.type,key:'*',line:x.line}];
  }
  if(!d.first||t[i]?.v.toLowerCase()!=='switch'||t[i+1]?.v!=='('||t[i+2]?.v!==d.first||
    t[i+3]?.v!==')'||t[i+4]?.v!=='{')return;
  const close=t[i+4].end;
  i+=5;
  const items=[],keys=new Set();
  let variable='',mode='',category='';
  while(i<close&&keys.size<64){
    const fresh=[];
    while(i<close){
      const kw=t[i].v.toLowerCase();
      if(kw!=='case'&&kw!=='default')break;
      const key=kw==='case'?discriminator(t[i+1]):'*';
      if(!key||keys.has(key)||key!=='*'&&category&&category!==key[0])return;
      if(key!=='*')category=key[0];
      keys.add(key);
      fresh.push(key);
      if(keys.size>64)return;
      i+=kw==='case'?2:1;
      if(t[i++]?.v!==':')return;
    }
    if(!fresh.length)return;
    if(t[i]?.v.toLowerCase()==='return'&&mode!=='variable'){
      mode='return';
      i++;
    }else if(t[i]?.v.startsWith('$')&&t[i+1]?.v==='='&&mode!=='return'){
      if(variable&&variable!==t[i].v)return;
      mode='variable';variable=t[i].v;i+=2;
    }else return;
    const object=created(t,d,i);
    if(!object)return;
    for(const key of fresh)items.push({key,type:object.type,line:object.line});
    i=object.end;
    if(mode==='variable'&&i!==close){
      if(t[i]?.v.toLowerCase()!=='break'||t[i+1]?.v!==';')return;
      i+=2;
    }
  }
  if(i!==close||!keys.has('*'))return;
  if(mode==='return'&&close+1===end)return items;
  if(mode==='variable'&&t[close+1]?.v.toLowerCase()==='return'&&t[close+2]?.v===variable&&
    t[close+3]?.v===';'&&close+4===end)return items;
}

/** @param {Choice[]} choices @param {string} [key] */
export function chooseFactory(choices,key){
  const first=choices.find(c=>c.key!=='*');
  if(!first)return choices[0];
  if(!key||key[0]!==first.key[0])return;
  return choices.find(c=>c.key===key)||choices.find(c=>c.key==='*');
}

/** @param {Token[]} t @param {Decl} d @param {number} start */
export function factoryCall(t,d,start){
  if(t[start+1]?.v!=='::'||t[start+3]?.v!=='(')return;
  const type=classType(d,t[start]?.v||''),method=t[start+2]?.v;
  if(!type||!identifier.test(method))return;
  const key=[',',')'].includes(t[start+5]?.v)?discriminator(t[start+4]):'';
  return {type,method:method.toLowerCase(),...(key?{key}:{})};
}

/** @param {Token[]} t @param {number} i */
export function modelName(t,i){
  if(t[i]?.v.toLowerCase()!=='model'||t[i+1]?.v!=='('||t[i+3]?.v!==')')return '';
  const name=t[i+2]?.literal?.replaceAll('/','\\')||'';
  return identifier.test(name)?name.replace(/^\\/,'').toLowerCase():'';
}

/** @param {Token[]} t @param {Decl} d */
export function receiverScope(t,d){
  /** @type {Map<string,{ref:Ref,guard:string}>} */ const locals=new Map();
  for(const [name,type] of d.params)locals.set(name,{ref:{type},guard:''});

  /** @param {string} name @param {string} condition */
  function read(name,condition){
    const value=locals.get(name);
    return value&&(!value.guard||value.guard===condition)?value.ref:undefined;
  }
  /** @param {number} i @param {string} condition */
  function assign(i,condition){
    const name=t[i].v, j=i+2;
    const alias=read(t[j]?.v,condition);
    locals.delete(name);
    if(t[i+1].v!=='=')return;
    const object=created(t,d,j);
    const factory=factoryCall(t,d,j);
    const model=modelName(t,j);
    /** @type {Ref|undefined} */ let ref;
    if(object)ref={type:object.type};
    else if(factory&&t[t[j+3].end+1]?.v===';')ref={factory};
    else if(model&&t[j+4]?.v===';')ref={model};
    else if(t[j]?.v==='$this'&&t[j+1]?.v==='->'&&t[j+3]?.v===';')ref={field:t[j+2].v};
    else if(alias&&t[j+1]?.v===';')ref=alias;
    if(ref)locals.set(name,{ref,guard:condition});
  }
  return {read,assign};
}
