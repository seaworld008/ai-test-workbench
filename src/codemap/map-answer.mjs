// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { canonicalAtlasInput } from '../mcp/security.mjs';
import { diffCalls } from './evolution.mjs';
import { redactSecrets } from '../core/redact.mjs';

/** @param {string} input */
export function readComparison(input) {
  const roots=process.env.AITEST_INTERNAL_ATLAS_ROOTS;
  const file=roots?canonicalAtlasInput(input,process.cwd(),JSON.parse(roots)):path.resolve(input);
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.size>64*1024*1024)throw new Error('INVALID_SNAPSHOT');
  const snapshot=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!Array.isArray(snapshot.revisions)||!Array.isArray(snapshot.apis)||!snapshot.schemaVersion||
    (snapshot.calls!==undefined&&(!Array.isArray(snapshot.calls)||!snapshot.calls.every((/** @type {any} */ r)=>
      Array.isArray(r)&&r.length===5&&r.slice(0,3).every((/** @type {any} */ s)=>typeof s==='string'&&s.length<2048)&&
      Number.isSafeInteger(r[3])&&typeof r[4]==='string'))))throw new Error('INVALID_SNAPSHOT');
  return snapshot;
}

/** @param {any} before @param {any} out @param {string[]} terms @param {number} [limit] @param {number} [offset] */
export function comparison(before,out,terms,limit=40,offset=0){
  const after=readComparison(out.snapshotPath);
  if(after.codeMapRevision!==out.revision)throw new Error('STALE_INDEX');
  const diff=diffCalls(before,after);
  // Match either end, including the old side of a removed link.
  const needles=terms.map(t=>t.toLowerCase().replace('::','#').replace(/\.(?:php|java)#/g,'#'));
  /** @param {any[]} rows */
  function page(rows){
    const hits=needles.length?rows.filter(r=>{
      const haystack=(r.fromId+' '+r.toId).toLowerCase().replace(/\.(?:php|java)#/g,'#');
      return needles.some(t=>haystack.includes(t));
    }):rows;
    return {total:hits.length,items:hits.slice(offset,offset+limit),nextOffset:offset+limit<hits.length?offset+limit:null};
  }
  return {comparable:diff.comparable,partial:diff.partial,reason:diff.comparable?null:'NO_CALL_BASELINE',
    from:before.revisions.map((/** @type {any} */ r)=>({repo:String(r.label),commit:String(r.head),branch:String(r.branch)})),
    to:out.repos,added:page(diff.added),removed:page(diff.removed)};
}

/** @param {any} out @param {any} opts */
export function agentAnswer(out,opts){
  const scan=out.scanCoverage,engine=out.graphEngine;
  const selection=engine?.degradedReason==='builtin-engine-requested'?'builtin-requested':
    engine?.mode==='enriched'?'enriched':'fallback';
  const issues=new Set();
  if(!scan?.complete)issues.add('INCOMPLETE_SCAN');
  if(out.truncated)issues.add('INDEX_TRUNCATED');
  if(out.freshness?.status!=='fresh')issues.add('UNVERIFIED_REVISION');
  if(out.flowSummary.independentClient==='NOT_OBSERVED')issues.add('CLIENT_NOT_OBSERVED');
  if(selection==='fallback')issues.add(/version|mismatch/i.test(engine?.degradedReason||'')?'ENGINE_VERSION_MISMATCH':'ENGINE_FALLBACK');
  const flows=out.flowQueries||[out.flowQuery].filter(Boolean);
  const answers=flows.map((/** @type {any} */ q)=>{
    const reasons=[];
    if(q.status==='unmatched')reasons.push('NO_MATCH');
    if(q.ambiguous)reasons.push('AMBIGUOUS_SYMBOL');
    if(q.partialFiles.length)reasons.push('PARTIAL_FLOW');
    if(q.matchEvidence==='D')reasons.push('INFERRED_TITLE');
    if(q.displayTruncated)reasons.push('DISPLAY_TRUNCATED');
    const seeds=q.methods.slice(0,q.seedIds.length).map((/** @type {any} */ n)=>{
      const exact=n.signals.filter((/** @type {any} */ s)=>s.table?.toLowerCase()===q.query);
      const signals=(exact.length?exact:n.signals).filter((/** @type {any} */ s)=>s.operation!=='reference')
        .slice(0,q.seedIds.length>3?1:3).map((/** @type {any} */ s)=>({
          kind:s.kind,operation:s.operation,table:s.table,line:s.line,evidence:s.evidence
        }));
      return {id:n.id,line:n.startLine,title:n.title,signals};
    });
    const path=q.paths[0];
    const write=q.writePaths[0];
    const entries=q.paths.slice(0,10).map((/** @type {any} */ p)=>p.api);
    const pages=q.components.filter((/** @type {any} */ c)=>entries.includes(c.api)).slice(0,4)
      .map((/** @type {any} */ c)=>[c.route,c.api,c.viewLine,c.evidence]);
    const displayTruncated=q.displayTruncated||q.pathCount>10||q.components.length>pages.length||
      q.methods.slice(0,q.seedIds.length).some((/** @type {any} */ m,/** @type {number} */ i)=>m.signals.length>seeds[i].signals.length);
    if(displayTruncated&&!reasons.includes('DISPLAY_TRUNCATED'))reasons.push('DISPLAY_TRUNCATED');
    return {query:safeTerm(q.query),status:q.status,page:q.page,evidence:q.matchEvidence,reasons,seeds,
      entries,pages,shortest:path&&{ids:path.methodIds,lines:path.steps.map((/** @type {any} */ e)=>e.line),evidence:path.evidence},
      ...(q.relatedActions.length?{related:q.relatedActions.slice(0,4).map((/** @type {any} */ a)=>[a.api,a.title,a.via,a.evidence])}:{}),
      write:write&&{seed:write.seed,via:write.steps.map((/** @type {any} */ e)=>[e.toId,e.line]),
        operation:write.operation,table:write.table,line:write.line,evidence:write.evidence},
      displayTruncated};
  });
  const eligible=scan?.issues?.filter((/** @type {any} */ x)=>x.reason==='FILE_TOO_LARGE'&&scan.rescan.length<scan.limits.rescanFiles&&
    x.sizeBytes<=scan.limits.rescanFileBytes&&scan.rescanBytes+x.sizeBytes<=scan.limits.rescanTotalBytes)||[];
  const large=eligible.find((/** @type {any} */ x)=>/\/(?:controller|service|model|views?)\//i.test(x.file))||eligible[0];
  const next=[];
  if(large)next.push({tool:'aitest_map_sync',target:opts.target,engine:selection==='builtin-requested'?'builtin':opts.engine,
    rescanProfile:scan.rescanProfile,rescan:[...scan.rescan,large.file]});
  if(answers.length){
    const first=answers[0];
    next.push({tool:'aitest_map_sync',target:opts.target,readOnly:true,
      ...(first.status==='unmatched'?{query:first.query}:{flow:first.reasons.includes('AMBIGUOUS_SYMBOL')?first.seeds[0]?.id:first.query}),
      ...(first.page.nextOffset!=null?{offset:first.page.nextOffset,limit:first.page.limit}:{})});
  }
  if(selection==='fallback')next.push({tool:'aitest_mcp_hub',action:'engine-status',target:opts.target});
  const gaps=[...issues];
  const assessment={selection,gaps,used:['static-index',...(out.flowSummary.methods?['method-graph']:[])],
    missing:['runtime-proof',...(issues.has('CLIENT_NOT_OBSERVED')?['independent-client']:[])],next};
  if(!opts.brief)return {...out,assessment,answerSummary:answers.map((/** @type {any} */ a)=>({
    query:a.query,status:a.status,reasons:a.reasons,shortest:a.shortest
  }))};
  const data={revision:out.revision,unchanged:out.unchanged,repos:out.repos,
    incremental:out.incremental,
    freshness:{status:out.freshness.status},engine:selection,assessment,
    scanCoverage:{complete:scan.complete,discovered:scan.discovered,parsed:scan.parsed,partial:scan.partial,failed:scan.failed,skipped:scan.skipped},
    businessExecuted:out.flowSummary.businessExecuted,recommendedMode:out.blastResult?.recommendedMode||'full',
    answers,comparison:out.comparison,blast:out.blastResult&&{risk:out.blastResult.risk.level,
      matchStatus:out.blastResult.matchStatus,analysisReasons:out.blastResult.analysisReasons,
      firstChecks:out.blastResult.evidencePaths.filter((/** @type {any} */ p)=>p.kind==='direct').slice(0,3)
        .map((/** @type {any} */ p)=>({api:p.api,linkedSpecs:p.specs.length}))},
    recipes:out.askResult?.matches?.map((/** @type {any} */ m)=>({id:m.recipeId,confidence:m.confidence})),
    counts:{methods:out.flowSummary.methods,edges:out.flowSummary.edges,endpoints:out.flowSummary.endpoints,resolved:out.flowSummary.endpointsResolved},
    references:{dir:path.dirname(out.dataFlowPath),flow:'data-flow.json',scan:'code-map.json',actions:'feature-map.json',snapshot:'map-snapshot.json'}};
  return data;
}

/** @param {string} input */
export const safeTerm=input=>redactSecrets(input.replace(/[\x00-\x1f<>]/g,' ')).slice(0,160);
