// @ts-check
import { extractJavaUnit } from './java-scanner.mjs';
export { extractJavaUnit };

/**
 * @typedef {import('./java-scanner.mjs').Method} Method
 * @typedef {ReturnType<typeof extractJavaUnit>} Unit
 * @typedef {{kind:string,operation:string,line:number,evidence:string,value?:string,table?:string,file?:string,serviceFile?:string}} Signal
 * @typedef {{id:string,file:string,name:string,className:string,kind:string,role:string,interface:boolean,startLine:number,endLine:number,signals:Signal[],partial?:boolean}} JavaNode
 * @typedef {{fromId:string,toId:string,kind:string,line:number,evidence:string}} JavaEdge
 * @typedef {{nodes:JavaNode[],edges:JavaEdge[],partialFiles:string[],routes:import('./java-config.mjs').ConfigHint[]}} JavaGraph
 * @typedef {{node:JavaNode,method:Method}} Decl
 * @typedef {{file:string,meta:any,unit:Unit,methods:Map<string,Decl[]>,tables:string[],parents:ClassInfo[]}} ClassInfo
 */
/** @template T @param {Map<string,T[]>} map @param {string} key @param {T} item */
function append(map,key,item) {
  const arr=map.get(key);
  if(arr)arr.push(item); else map.set(key,[item]);
}
/** @param {string} s */
function sqlVerb(s) {
  if (/^(?:insert|add|create)/i.test(s))return 'insert';
  if (/^(?:delete|remove)/i.test(s))return 'delete';
  if (/^(?:update|modify|patch)/i.test(s))return 'update';
  if (/^(?:save|merge|upsert|replace)/i.test(s))return 'write';
  if (/^(?:select|query|find|read|list|count|exists|get|page|fetch)/i.test(s))return 'read';
  return '';
}
// Only infer inherited CRUD for the exact framework superclass and a unique
// mapper/entity binding. Explicit fields, parameters and overrides take precedence.
/** @param {string} name */
function serviceOperation(name){
  if (/^(save|saveBatch)$/.test(name))return 'insert';
  if (/^(saveOrUpdate|saveOrUpdateBatch)$/.test(name))return 'write';
  if (/^(list|listByIds|listByMap|listMaps|listObjs|getById|getOne|getMap|getObj|page|pageMaps|count|exists)$/.test(name))return 'read';
  if (/^(update|updateById|updateBatchById)$/.test(name))return 'update';
  if (/^(remove|removeById|removeByIds|removeBatchByIds|removeByMap)$/.test(name))return 'delete';
  return '';
}
/** @param {Map<string,ClassInfo[]>} byType @param {ClassInfo} info @param {Map<string,string[]>} tables */
function serviceBinding(byType,info,tables) {
  if(!info.unit.serviceMapper)return null;
  const maps=resolveType(byType,info,info.unit.serviceMapper);
  const entities=resolveType(byType,info,info.unit.serviceEntity);
  const mapper=maps[0],table=mapper?.tables[0];
  if(maps.length!==1||!mapper.meta.isMapper||entities.length!==1||!table||
    mapper.tables.length!==1||!tables.get(entities[0].file)?.includes(table))return null;
  return {mapper,table};
}
/** @param {Unit} unit @param {string|undefined} constant */
function qualifyTopic(unit,constant) {
  if (!constant) return;
  const part=constant.split('.')[0];
  const imported=unit.imports.find(imp=>imp.endsWith('.'+part));
  return imported?imported+constant.slice(part.length):constant;
}
/** @param {Signal[]} signals @param {string} kind @param {string} operation @param {number} line @param {string} [value] @param {string} [evidence] */
function emit(signals,kind,operation,line,value,evidence='B') {
  signals.push({kind,operation,line,evidence,...(value?{value}:{})});
}
/** @param {Unit} unit @param {Method} method @param {Signal[]} signals */
function annotationSignals(unit,method,signals) {
  for (const a of method.annotations) {
    if (/^(?:XxlJob|Scheduled)$/.test(a.name))emit(signals,'JOB','trigger',a.line,a.value||a.name);
    if (a.name==='Async')emit(signals,'ASYNC','dispatch',a.line);
    if (/^Cache(?:able|Evict|Put)$/.test(a.name))emit(signals,'CACHE',a.name,a.line);
    if (/^OnMessage$/.test(a.name))emit(signals,'WEBSOCKET','consume',a.line);
    if (/^(?:Transactional|GlobalTransactional)$/.test(a.name))emit(signals,'TRANSACTION','boundary',a.line);
  }
  if (method.name==='onMessage') {
    const listener=unit.annotations.find(a=>a.name==='RocketMQMessageListener');
    if(listener)emit(signals,'ROCKETMQ','consume',listener.line,qualifyTopic(unit,listener.value));
  }
}
/** @param {Unit} unit @param {import('./java-scanner.mjs').Call} call @param {string} type @param {Signal[]} signals */
function callSignals(unit,call,type,signals) {
  const {name,line,receiver,topic}=call;
  const target=type+' '+receiver;
  if (/mqtt/i.test(target)&&/^(?:publish|subscribe|connect|disconnect|setQos|setRetained)$/.test(name)) {
    emit(signals,'MQTT',name==='subscribe'?'consume':name,line,topic);
  } else if (/rocketmq/i.test(target) && /^(?:send|syncSend|asyncSend|convertAndSend)/.test(name)) {
    emit(signals,'ROCKETMQ','publish',line,qualifyTopic(unit,topic));
  } else if (/sse(?:server|emitter)/i.test(target) && /send|connect|complete/i.test(name)) {
    emit(signals,'SSE',name,line);
  } else if (/websocket/i.test(target) && /send|receive|connect/i.test(name)) {
    emit(signals,'WEBSOCKET',name,line);
  } else if (/redis|redisson/i.test(target)) {
    emit(signals,'REDIS',name,line);
  } else if (/(?:executor|pool|CompletableFuture|ThreadUtil)/i.test(target) && /^(?:submit|execute|supplyAsync|runAsync|execAsync)$/.test(name)) {
    emit(signals,'ASYNC',name,line);
  } else if (/http|resttemplate|webclient/i.test(target) && !/servlet/i.test(target) && /^(?:get|post|put|delete|exchange|execute|request)(?:$|For|Object|Json|Entity|Request)/.test(name)) {
    emit(signals,'HTTP',name,line);
  }
}

/**
 * Resolve exact and wildcard imports before simple-name candidates. A missing
 * explicit import must never be silently rebound to another package.
 * @param {Map<string,ClassInfo[]>} byType @param {ClassInfo} info @param {string} type
 */
function resolveType(byType,info,type) {
  if(!type || !byType.has(type))return [];
  const candidates=byType.get(type)||[];
  const imports=info.unit.imports;
  const explicit=imports.find(i=>i.endsWith('.'+type));
  if(explicit)return candidates.filter(c=>c.meta.fqcn===explicit);
  const local=candidates.filter(c=>c.meta.packageName===info.meta.packageName);
  if(local.length)return local;
  const wildcard=candidates.filter(c=>imports.includes(c.meta.packageName+'.*'));
  return wildcard.length ? wildcard : candidates;
}
/** @param {ClassInfo} owner @param {string} name @param {number} arity @param {boolean} [classesOnly] */
function methodsFor(owner,name,arity,classesOnly=false) {
  let level=[owner];
  const visited=new Set();
  for(let i=0;i<8&&level.length;i++) {
    const found=level.flatMap(c=>c.methods.get(name)||[]).filter(d=>arity<0||d.method.arity===arity);
    if(found.length)return found;
    level=level.flatMap(c=>c.parents).filter(c=>(!classesOnly||!c.unit.isInterface)&&!visited.has(c)&&visited.add(c));
  }
  return [];
}
/** @param {any} meta */
function role(meta){
  if (meta.isFeignClient||meta.isApiImpl||meta.isDubboService)return 'rpc';
  if (meta.isController)return 'controller';
  if (meta.isMapper)return 'mapper';
  if (meta.isService)return 'service';
  return 'class';
}

/**
 * Link Java methods independently of UI routing. An interface dispatch points
 * to the implementation, so an edit in the implementation can find the caller
 * by traversing backlinks. Candidate dispatch is explicit and never exact.
 * @param {Record<string,any>} src @returns {JavaGraph}
 */
export function buildJavaGraph(src) {
  /** @type {Map<string,ClassInfo[]>} */ const byType=new Map();
  /** @type {Map<string,ClassInfo>} */ const byFile=new Map();
  /** @type {JavaNode[]} */ const nodes=[];
  /** @type {JavaEdge[]} */ const edges=[];
  /** @type {Set<string>} */ const partial=new Set();
  /** @type {Map<string,JavaNode[]>} */ const consumers=new Map();
  /** @type {Map<string,string[]>} */ const tables=new Map();
  for(const e of src.dbEntities||[])if(e.table&&e.file)append(tables,e.file,e.table);
  for(const file of Object.keys(src.javaFileInfos||{}).sort()) {
    const meta=src.javaFileInfos[file];
    /** @type {Unit} */ const unit=meta.methodUnit;
    if(!unit)continue;
    if(unit.partial)partial.add(file);
    /** @type {ClassInfo} */ const info={file,meta,unit,methods:new Map(),tables:[],parents:[]};
    byFile.set(file,info);append(byType,meta.className,info);
    const counts=new Map();
    for (const m of unit.methods)counts.set(m.name,(counts.get(m.name)||0)+1);
    const seen=new Set();
    for(const method of unit.methods) {
      let id=file+'#'+method.name;
      if(counts.get(method.name)>1)id+='@'+method.startLine;
      if(seen.has(id)){partial.add(file);id+='_'+seen.size;}
      seen.add(id);
      /** @type {JavaNode} */ const node={file,id,name:method.name,kind:'method',className:meta.className,
        startLine:method.startLine,endLine:method.endLine,role:role(meta),interface:unit.isInterface,signals:[]};
      annotationSignals(unit,method,node.signals);
      if(meta.isMapper)for(const a of method.annotations){
        if(!/^(?:Select|Insert|Update|Delete)(?:Provider)?$/.test(a.name))continue;
        if(!a.sql||a.sql.partial){node.partial=true;partial.add(file);}
        for(const table of a.sql?.tables||[])node.signals.push({
          kind:'DB',operation:a.name==='Select'?'read':a.name.toLowerCase(),file,line:a.line,
          table,evidence:a.sql?.partial?'C':'B',
        });
      }
      for(const s of node.signals)if(s.kind==='ROCKETMQ'&&s.operation==='consume'&&s.value)append(consumers,s.value,node);
      nodes.push(node);
      append(info.methods,method.name,{node,method});
    }
  }
  const edge=(/** @type {JavaNode} */ from,/** @type {JavaNode} */ to,/** @type {string} */ kind,/** @type {number} */ line,/** @type {string} */ evidence)=>{
    if(from.id===to.id)return;
    if(edges.length>=200_000){partial.add(from.file);partial.add(to.file);return;}
    edges.push({fromId:from.id,toId:to.id,kind,line,evidence});
  };
  for(const info of byFile.values()){
    const {meta}=info;
    for(const type of meta.genericEntityTypes||[]){
      const files=resolveType(byType,info,type);
      if(files.length===1)info.tables.push(...(tables.get(files[0].file)||[]));
      else if(files.length>1)partial.add(info.file);
    }
    for(const type of meta.superTypes||[]){
      if((meta.genericEntityTypes||[]).includes(type))continue;
      if(type===info.unit.serviceMapper||type===info.unit.serviceEntity)continue;
      const candidates=resolveType(byType,info,type);
      if(candidates.length>1){partial.add(info.file);continue;}
      if(candidates.length)info.parents.push(candidates[0]);
    }
  }
  /** @type {Map<string,Decl[]>} */ const dispatch=new Map();
  /** @type {Map<string,ClassInfo[]>} */ const implementations=new Map();
  /** @type {Map<string,ReturnType<typeof serviceBinding>>} */ const bindings=new Map();
  for(const info of byFile.values()){
    bindings.set(info.file,serviceBinding(byType,info,tables));
    // Search the contract as well as the concrete class. An implementation can
    // inherit every method, leaving its own list of declarations empty.
    if(!info.unit.isInterface){
      const pending=[...info.parents],visited=new Set();
      for(const contract of pending){
        if(visited.has(contract))continue;
        if(visited.size>=64){partial.add(info.file);break;}
        visited.add(contract);
        pending.push(...contract.parents);
        if(!contract.unit.isInterface)continue;
        append(implementations,contract.file,info);
        for(const [name,required] of contract.methods)for(const req of required){
          const candidates=methodsFor(info,name,req.method.arity,true);
          const exact=candidates.filter(d=>d.method.signature===req.method.signature);
          for(const d of exact.length?exact:candidates){
            if(!d.method.hasBody)continue;
            if(contract.meta.isFeignClient)d.node.role='rpc';
            const dispatched=dispatch.get(req.node.id);
            if(!dispatched?.includes(d))append(dispatch,req.node.id,d);
          }
        }
      }
    }
    for(const parent of info.parents) {
      if(parent.unit.isInterface)continue;
      for(const [name,decls] of info.methods){
        for(const d of decls){
          if(parent.meta.isFeignClient)d.node.role='rpc';
          const matches=methodsFor(parent,name,d.method.arity);
          const exact=matches.filter(p=>p.method.signature===d.method.signature);
          for(const candidate of exact.length?exact:matches)append(dispatch,candidate.node.id,d);
        }
      }
    }
  }
  for(const info of byFile.values()){
    const bound=bindings.get(info.file);
    for(const decls of info.methods.values())for(const {node,method} of decls){
      const impls=dispatch.get(node.id)||[];
      if(impls.length>1 || (!method.hasBody && !impls.length && !info.meta.isMapper)){
        partial.add(node.file);
        node.partial=true;
      }
      for(const impl of impls.slice(0,32)){
        edge(node,impl.node,node.role==='rpc'?'RPC':'IMPLEMENTS',node.startLine,impls.length===1?'C':'D');
      }
      if(impls.length>32)for(const d of impls)partial.add(d.node.file);
      const hasMqtt=method.calls.some(c=>c.name==='publish'&&/mqtt/i.test(info.unit.fields.get(c.receiver)||c.receiver));
      for(const c of method.calls) {
        const {receiver,name,line,arity}=c;
        const type=c.localType||info.unit.fields.get(receiver)||receiver;
        const inherited=receiver==='baseMapper' && !c.localType && !info.unit.fields.has(receiver)
          || receiver==='getBaseMapper()' && !info.methods.has('getBaseMapper');
        if(inherited && !bound){partial.add(info.file);node.partial=true;continue;}
        if(info.unit.serviceMapper && (receiver==='super'||((!receiver||receiver==='this')&&!info.methods.has(name)))) {
          const op=serviceOperation(name);
          if(op&&bound)node.signals.push({kind:'DB',line,operation:op,table:bound.table,file:bound.mapper.file,evidence:'C'});
          else if(op){partial.add(info.file);node.partial=true;}
        }
        if (name==='format' && c.topic && info.unit.topics.has(c.topic) && /mqtt/i.test(method.name+' '+c.topic))
          emit(node.signals,'MQTT','topicPattern',line,info.unit.topics.get(c.topic),'C');
        else if (name==='setQos' && hasMqtt && c.topic) emit(node.signals,'MQTT',name,line,c.topic,'C');
        else callSignals(info.unit,c,type,node.signals);
        const targets=inherited&&bound?[bound.mapper]:(!receiver||receiver==='this')?[info]:receiver==='super'?info.parents:resolveType(byType,info,type);
        if(targets.length>1){partial.add(info.file);node.partial=true;continue;}
        const target=targets[0];
        if(!target)continue;
        let candidates=methodsFor(target,name,arity);
        let indirect=inherited;
        // A framework-provided method has no declaration in the project. Follow
        // an unambiguous implementation, but never manufacture a Java symbol.
        const op=serviceOperation(name);
        if(!candidates.length && op && receiver && receiver!=='super' && receiver!=='this' && !inherited && !target.meta.isMapper){
          const choices=target.unit.isInterface ? (implementations.get(target.file)||[]) : [target];
          const service=choices.length===1 ? choices[0] : undefined;
          if(service && service!==target){
            candidates=methodsFor(service,name,arity);
            indirect=true;
          }
          const binding=service && bindings.get(service.file);
          if(!candidates.length && service && binding){
            node.signals.push({kind:'DB',line,operation:op,table:binding.table,file:binding.mapper.file,
              serviceFile:service.file,evidence:'C'});
          } else if(!candidates.length && (target.meta.isService || choices.some(t=>t.unit.serviceMapper))){
            node.partial=true;partial.add(node.file);
          }
        }
        const exact=candidates.filter(d=>c.signature&&c.signature===d.method.signature);
        const methods=exact.length?exact:candidates;
        if(methods.length>1){partial.add(info.file);node.partial=true;}
        if(methods.length>32){for(const d of methods)partial.add(d.node.file);continue;}
        const rpc=target.meta.isFeignClient;
        if(rpc)emit(node.signals,'RPC',name,line,target.meta.className,'C');
        for(const m of methods)edge(node,m.node,rpc?'RPC':'CALL',line,methods.length===1?(rpc||indirect?'C':'B'):'D');
        if(target.meta.isMapper && target.tables.length && (!methods.length || methods.every(d=>d.node.file!==target.file))) {
          const op=sqlVerb(name);
          if(!op&&!methods.length){partial.add(info.file);node.partial=true;}
          if(op)for(const table of target.tables)node.signals.push({kind:'DB',line,operation:op,table,evidence:'C',file:target.file});
        }
      }
      for(const s of node.signals)if(s.kind==='ROCKETMQ'&&s.operation==='publish'&&s.value){
        for(const consumer of consumers.get(s.value)||[])edge(node,consumer,'ROCKETMQ',s.line,'C');
      }
    }
  }
  for(const xml of src.mybatisXmlLinks||[]){
    const mapper=byFile.get(xml.mapperFile);
    if(!mapper)continue;
    for(const statement of xml.statements||[])for(const {node} of mapper.methods.get(statement.id)||[]) {
      if(statement.partial){node.partial=true;partial.add(node.file);}
      for(const table of statement.tables||[])node.signals.push({kind:'DB',line:statement.startLine,
        operation:statement.kind==='select'?'read':statement.kind,table,file:xml.file,
        evidence:statement.includes?.length||statement.partial?'C':'B'});
    }
  }
  for(const node of nodes)if(byFile.get(node.file)?.unit.partial)node.partial=true;
  return {nodes,edges,partialFiles:[...partial].sort(),routes:src.configHints||[]};
}

/**
 * Follow only method-level edges. The result is a bounded evidence summary
 * and must not act as a completeness claim for test selection.
 * @param {JavaGraph | null | undefined} graph
 */
export function createJavaChainResolver(graph) {
  /** @type {Map<string,JavaNode>} */ const nodes=new Map();
  /** @type {Map<string,JavaNode[]>} */ const byMethod=new Map();
  /** @type {Map<string,JavaEdge[]>} */ const calls=new Map();
  for(const n of graph?.nodes||[]){nodes.set(n.id,n);append(byMethod,n.file+'#'+n.name,n);}
  for(const e of graph?.edges||[])append(calls,e.fromId,e);
  const cache=new Map();
  return (/** @type {string} */ file,/** @type {string} */ method)=>{
    const key=file+'#'+method;
    if(cache.has(key))return cache.get(key);
    const first=byMethod.get(key);
    if(!first?.length)return null;
    const todo=first.map(n=>n.id),seen=new Set(todo);
    const services=new Set(),crossServiceTargets=new Set(),mappers=new Set(),tables=new Set(),xmlFiles=new Set();
    let partial=first.length>1,evidence='B';
    for(let i=0;i<todo.length;i++){
      const n=nodes.get(todo[i]);
      if(!n||i>=256){partial=true;break;}
      if(n.partial)partial=true;
      if((n.role==='service'||/\/(?:service|library)\b.*\.php$/i.test(n.file))&&!n.interface)services.add(n.file);
      if(n.role==='rpc'&&!n.interface)crossServiceTargets.add(n.file);
      if(n.role==='mapper'||/\/model\/.*\.php$/i.test(n.file))mappers.add(n.file);
      for(const s of n.signals){
        if(s.kind==='DB'&&s.table&&s.operation!=='reference'&&s.evidence!=='D'){tables.add(s.table);if(s.evidence==='C')evidence='C';}
        if(s.serviceFile)services.add(s.serviceFile);
        if(s.file?.endsWith('.xml'))xmlFiles.add(s.file);
        if(s.file?.endsWith('Mapper.java'))mappers.add(s.file);
      }
      for(const edge of calls.get(n.id)||[]){
        // Async consumers belong in the flow graph. Their SQL does not run
        // in the HTTP producer's transaction and must not become its writes.
        if(edge.kind==='ROCKETMQ'||edge.kind==='HTTP')continue;
        if(edge.evidence==='D'){partial=true;continue;}
        if(edge.evidence==='C')evidence='C';
        if(!seen.has(edge.toId)){seen.add(edge.toId);todo.push(edge.toId);}
      }
    }
    const result={controllerLine:first[0].startLine,services:[...services].sort(),crossServiceTargets:[...crossServiceTargets].sort(),
      mappers:[...mappers].sort(),tables:[...tables].sort(),xmlFiles:[...xmlFiles].sort(),partial,evidence};
    cache.set(key,result);
    return result;
  };
}
