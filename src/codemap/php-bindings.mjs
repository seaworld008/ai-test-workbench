// @ts-check
import {chooseFactory} from './php-dispatch.mjs';
import {database,gap} from './php-signals.mjs';
import {prefixed,shortName} from './php-scanner.mjs';
import {toSnakeCase} from './data-extractor.mjs';

/**
 * @typedef {import('./php-graph.mjs').PhpUnit} PhpUnit
 * @typedef {PhpUnit['owners'][number]} Owner
 * @typedef {PhpUnit['methods'][number]} Method
 * @typedef {import('./php-scanner.mjs').Signal} Signal
 * @typedef {{fromId:string,toId:string,kind:string,line:number,evidence:string,condition?:string,via?:string,factoryId?:string,caseLine?:number}} Edge
 */

/** @template T @param {Map<string,T[]>} map @param {string} key @param {T} x */
function add(map,key,x){
  const values=map.get(key);
  if(values)values.push(x);else map.set(key,[x]);
}

/** Rebuild the whole symbol relation from immutable file entries. Partial
 * declarations and duplicate parent names cannot be trusted for dispatch.
 * @param {PhpUnit[]} units @param {boolean} test */
export function resolvePhpUnits(units,test){
  /** @type {Map<string,Method[]>} */ const methods=new Map();
  /** @type {Map<string,Method[]>} */ const functions=new Map();
  /** @type {Map<string,Method[]>} */ const byName=new Map();
  /** @type {Map<string,Owner[]>} */ const classes=new Map();
  /** @type {Map<string,string[]>} */ const descendants=new Map();
  /** @type {Map<string,Owner[]>} */ const models=new Map();
  /** @type {Edge[]} */ const edges=[];
  const partial=new Set();
  const all=units.flatMap(u=>u.methods);
  for(const u of units){
    if(u.partial)partial.add(u.file);
    for(const cls of u.owners){
      add(classes,cls.type,cls);
      if(cls.base)add(descendants,cls.base,cls.type);
      for(const trait of cls.traits)add(descendants,trait,cls.type);
      const module=cls.type.match(/^(.+)\\models?\\(.+)$/);
      if(cls.table&&module)add(models,module[1]+'\\'+module[2],cls);
    }
    for(const method of u.methods){
      const name=method.node.name.toLowerCase();
      add(byName,name,method);
      if(method.owner)add(methods,method.owner+'#'+name,method);
      else add(functions,method.namespace+name,method);
    }
  }
  /** @param {string} type */
  function unique(type){
    const list=classes.get(type);
    return list?.length===1?list[0]:undefined;
  }
  /** @param {string} type @param {string} name @returns {Method[]} */
  function resolve(type,name){
    const seen=new Set();
    while(type&&!seen.has(type)&&seen.size<32){
      seen.add(type);
      const own=methods.get(type+'#'+name);
      if(own)return own;
      const cls=unique(type);
      if(!cls)break;
      const traits=cls.traits.flatMap(t=>methods.get(t+'#'+name)||[]);
      if(traits.length)return traits;
      type=cls.base;
    }
    return [];
  }
  // Method bodies are shared across inherited receivers. Without a concrete
  // receiver at this call site, any competing implementation is a gap.
  /** @type {Map<string,string[]|null>} */ const virtualCache=new Map();
  /** @param {string} type @param {string} name @param {Method[]} direct */
  function overrides(type,name,direct){
    if(!descendants.has(type)||direct.length===1&&direct[0].fixed)return null;
    const key=type+'#'+name;
    if(virtualCache.has(key))return virtualCache.get(key);
    const ids=new Set(direct.map(m=>m.node.id)),seen=new Set([type]);
    let uncertain=false;
    for(const receiver of seen){
      if(seen.size>1024){uncertain=true;break;}
      for(const child of descendants.get(receiver)||[]){
        if(seen.has(child))continue;
        seen.add(child);
        if(!unique(child))uncertain=true;
        for(const candidate of resolve(child,name))ids.add(candidate.node.id);
        if(ids.size>=5||seen.size>1024)break;
      }
      if(ids.size>=5)break;
    }
    const result=uncertain||ids.size>direct.length?[...ids]:null;
    virtualCache.set(key,result);
    return result;
  }

  /** @param {string} type @param {string} name */
  function field(type,name){
    for(let i=0;i<32&&type;i++){
      const cls=unique(type);
      if(!cls)break;
      const own=cls.fields.find(([k])=>k===name);
      if(own)return own[1].startsWith('@')?modelType(own[1].slice(1),type):own[1];
      type=cls.base;
    }
    return '';
  }
  /** @param {string} name @param {string} ns */
  function modelType(name,ns){
    const [root,module]=ns.split('\\');
    if(unique(name)?.table)return name;
    const target=name.includes('\\')?[root+'\\'+name]:[root+'\\'+module+'\\'+name,root+'\\common\\'+name];
    for(const key of target){
      const m=models.get(key);
      if(m)return m.length===1?m[0].type:'';
    }
    return '';
  }
  const prefixes=new Map(units.map(u=>[u.file,u.tablePrefix]));
  /** @param {Method} method */
  function link(method){
    const node=structuredClone(method.node);
    if(test)node.origin='test';
    for(const call of method.calls){
      const {name,line,modelOp,global,condition,factory}=call;
      const key=name.toLowerCase();
      let type=call.type||'',via='',factoryId='',caseLine=0;
      if(call.field){
        type=field(method.owner,call.field);
        via='property';
      }
      if(call.model){
        type=modelType(call.model,method.namespace);
        via='model';
        if(call.modelHelper){
          const table=unique(type)?.table;
          if(!table||modelOp){
            node.signals.push(database(line,table||prefixed(toSnakeCase(shortName(call.model)),prefixes.get(node.file)||''),
              modelOp||'reference',table?'model':'model-convention',table?'C':'D',condition));
          }
          continue;
        }
      }
      if(factory){
        const origins=resolve(factory.type,factory.method);
        const source=origins.length===1&&unique(factory.type)?origins[0]:undefined;
        if(!source?.factory||source.factory[0]?.singleton&&source.owner!==factory.type){
          // Known model/DB builders were already handled at the chain root.
          if(!source?.factory&&unique(factory.type)?.table)continue;
          gap(node,line,name,'UNRESOLVED_FACTORY');
          continue;
        }
        const chosen=chooseFactory(source.factory,factory.key);
        if(!chosen){
          const ids=new Set(source.factory.flatMap(x=>resolve(x.type,key).map(m=>m.node.id)));
          gap(node,line,name,'FACTORY_BRANCH',[...ids]);
          continue;
        }
        type=chosen.type;via='factory';factoryId=source.node.id;caseLine=chosen.line;
      }
      if(!type&&!global){
        gap(node,line,name,'DYNAMIC_RECEIVER',(byName.get(key)||[]).slice(0,5).map(m=>m.node.id));
        continue;
      }
      if(type.startsWith('|')){
        const ids=new Set(type.split('|').filter(Boolean).flatMap(t=>resolve(t,key).map(m=>m.node.id)));
        gap(node,line,name,'COMPOUND_RECEIVER',[...ids]);
        continue;
      }
      const target=global?(functions.get(global)||functions.get(call.fallback||'')||[]):resolve(type,key);
      const owner=unique(type);
      if(target.length>1||!owner&&classes.has(type)||target.some(m=>m.owner&&!unique(m.owner))){
        gap(node,line,name,'AMBIGUOUS_TARGET',target.slice(0,5).map(m=>m.node.id));
        continue;
      }
      const alternatives=call.virtual&&overrides(type,key,target);
      if(alternatives){
        gap(node,line,name,'VIRTUAL_DISPATCH',alternatives);
        continue;
      }
      const to=target[0]?.node;
      if(owner?.table&&modelOp&&(!to||to.className.toLowerCase()==='model'&&to.className!==owner.name)){
        node.signals.push(database(line,owner.table,modelOp,'model','C',condition));
      }
      if(!to){
        if(!global&&!(owner?.table&&modelOp)&&(owner||type.startsWith('app\\')||factory))gap(node,line,name,'MISSING_METHOD');
        continue;
      }
      edges.push({fromId:node.id,toId:to.id,kind:'CALL',line,
        evidence:via||node.file!==to.file?'C':'B',...(condition?{condition}:{}),
        ...(via?{via}:{}),...(factoryId?{factoryId,caseLine}:{})});
    }
    node.signals.sort((a,b)=>a.line-b.line);
    return node;
  }
  const nodes=all.map(link);
  const parsePartialFiles=[...partial].sort();
  for(const n of nodes)if(n.partial)partial.add(n.file);

  // Bind only convention actions already considered by the endpoint extractor.
  // Receiver-specific model signals live on the binding, never on the shared trait.
  const inherited=[];
  if(!test)for(const [type,list] of classes){
    const cls=list[0];
    if(list.length!==1||!/(?:^|\/)(?:app|application)\/[^/]+\/controller\//i.test(cls.file)||
      !cls.file.toLowerCase().endsWith('/'+cls.name.toLowerCase()+'.php'))continue;
    for(const handler of ['index','add','edit','del','multi']){
      if(methods.has(type+'#'+handler))continue;
      const candidates=resolve(type,handler);
      const method=candidates[0];
      if(candidates.length!==1||!method.public||!unique(method.owner)||method.node.interface)continue;
      /** @type {Signal[]} */ const signals=[];
      for(const call of method.calls){
        if(!call.field||!call.modelOp)continue;
        const model=unique(field(type,call.field));
        if(model?.table)signals.push(database(call.line,model.table,call.modelOp,'inherited-model','C',call.condition));
      }
      inherited.push({file:cls.file,handler,methodId:method.node.id,sourceFile:method.node.file,
        sourceLine:method.node.startLine,sourceMethod:method.node.name,evidence:'C',signals});
    }
  }
  return {nodes,edges,inherited,parsePartialFiles,partialFiles:[...partial].sort()};
}
