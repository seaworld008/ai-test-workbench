// @ts-check
import {decodeGraphImpactIndex, GRAPH_IMPACT_INDEX_SCHEMA_VERSION} from '../impact/graph-index-loader.mjs';
import {readPublishedMap} from './checkpoint.mjs';
import {nearbyActions} from './action-evidence.mjs';
import {lookupFlows} from './data-flow.mjs';

/** The current publication already seals map-evolution.json. Keep a bounded
 * header there, without copying API, route, method or test-result records.
 * @param {any} cm @param {any} features @param {any} cookbook @param {any} graph */
export function queryView(cm,features,cookbook,graph) {
  const {schemaVersion,revision,meta,updatedAt,execution,coverage,flowSummary,dataAtlasSummary,crossServiceBridges}=cm;
  const header={
    version:1,
    codeMap:{schemaVersion,revision,meta,updatedAt,execution,coverage,flowSummary,dataAtlasSummary,crossServiceBridges,
      sourceSummary:{warnings:cm.sourceSummary?.warnings}},
    graphSchema:graph.schemaVersion,
    featureMap:{schemaVersion:features.schemaVersion,summary:features.summary},
    cookbook:{schemaVersion:cookbook.schemaVersion,summary:cookbook.summary},
    truncatedActions:(features.actions||[]).filter((/** @type {any} */ a)=>a.displayTruncated)
      .map((/** @type {any} */ a)=>({method:a.method,api:a.api,evidence:a.evidence})),
    counts:{
      apisCount:Object.keys(cm.apis||{}).length,serviceChainsCount:cm.serviceChains?.length||0,
      openDefects:(cm.defects||[]).filter((/** @type {any} */ d)=>d.status==='open').length,
    },
  };
  // A heavily incomplete scan may itself have megabytes of diagnostic paths.
  return Buffer.byteLength(JSON.stringify(header))<=1024*1024?header:undefined;
}

/** Read-only callers never rebuild a generation or query a live provider.
 * A pre-header generation still goes through all original schema checks.
 * @param {string} qa @param {string[]} terms
 * @param {{query?:string,blast?:string,ask?:string,brief?:boolean}} options */
export function readQueryView(qa,terms,options){
  const composite=Boolean(options.query?.trim()||options.blast?.trim());
  const needsActions=terms.length>0&&(!options.brief||terms.some(t=>/\p{Script=Han}/u.test(t)));
  const published=readPublishedMap(qa,evolution=>{
    const legacy=evolution.queryView?.version!==1;
    const names=new Set(legacy||composite?['code-map.json','graph-impact-index.json','data-atlas.json']:[]);
    if(legacy||composite||needsActions)names.add('feature-map.json');
    if(legacy||options.ask?.trim())names.add('metrics-cookbook.json');
    if(terms.length)names.add('data-flow.json');
    return names;
  });
  const {records,evolution}=published;
  const header=evolution.queryView?.version===1?evolution.queryView:null;
  const codeMap=records.get('code-map.json')||header?.codeMap;
  const graphIndex=records.has('graph-impact-index.json')?
    decodeGraphImpactIndex(records.get('graph-impact-index.json')):null;
  if(!codeMap || (records.has('graph-impact-index.json')?!graphIndex:header?.graphSchema!==GRAPH_IMPACT_INDEX_SCHEMA_VERSION))
    throw new Error('INDEX_UNAVAILABLE');
  return {
    ...published,codeMap,graphIndex,
    atlas:records.get('data-atlas.json'),
    featureMap:records.get('feature-map.json')||{...header?.featureMap,truncatedActions:header?.truncatedActions},
    cookbook:records.get('metrics-cookbook.json')||header?.cookbook,
    flow:records.get('data-flow.json'),counts:header?.counts,
  };
}

/** @param {any} graph @param {any} featureMap @param {string[]} terms
 * @param {{limit?:number,offset?:number}} options */
export function answerFlows(graph,featureMap,terms,options){
  if(!terms.length)return {flowQuery:undefined};
  /** @type {Map<string,any[]>} */
  const byMethod=new Map();
  for(const action of featureMap.actions||[]){
    const group=byMethod.get(action.method);
    if(group)group.push(action);else byMethod.set(action.method,[action]);
  }
  const items=lookupFlows(graph,terms,options).map(q=>{
    // One implementation may serve several inherited APIs. Keep only the
    // controller binding selected by the flow query, including in brief mode.
    const endpoints=new Set(q.endpoints.map((/** @type {any} */ e)=>e.api));
    const applicable=(/** @type {any} */ a)=>a.evidence!=='C'||endpoints.has(a.api);
    const actions=q.seedIds.flatMap(id=>byMethod.get(id)||[]).filter(applicable);
    const nearby=/\p{Script=Han}/u.test(q.query)?nearbyActions(featureMap.actions||[],actions):[];
    const clipped=actions.some(a=>a.displayTruncated)||
      (featureMap.truncatedActions||[]).some((/** @type {any} */ a)=>q.seedIds.includes(a.method)&&applicable(a));
    return {...q,actions,relatedActions:nearby.slice(0,40),relatedActionCount:nearby.length,
      displayTruncated:q.displayTruncated||nearby.length>40||clipped};
  });
  return {flowQuery:items[0],...(items.length>1?{flowQueries:items}:{})};
}
