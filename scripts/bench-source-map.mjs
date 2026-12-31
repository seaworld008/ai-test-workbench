#!/usr/bin/env node
// Frozen source labels stay outside the repository. This scorer never runs the target.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {computeBlastRadius,loadGraphImpactIndex,hasCompleteMap} from '../src/app/index.mjs';

const read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
export function scoreCalls(labels,components) {
  const key=(view,fn,api)=>JSON.stringify([view,fn,api]);
  const hits=new Set(components.filter(c=>c.evidence==='B').map(c=>key(c.view,c.fn,c.api)));
  const seen=new Set();
  const counts={tp:0,tn:0,fp:0,fn:0};
  const differences=[];
  for(const item of labels){
    if (!Array.isArray(item)||item.length!==4||item.slice(0,3).some(v=>typeof v!=='string'||!v.trim())||typeof item[3]!=='boolean')throw Error('Invalid labeled call');
    const [view,name,api,positive]=item;
    const id=key(view,name,api);
    if(seen.has(id))throw Error('Duplicate or conflicting label');
    seen.add(id);
    const found=hits.has(id);
    counts[positive?(found?'tp':'fn'):(found?'fp':'tn')]++;
    if(found!==positive)differences.push(item);
  }
  const {tp,tn,fp,fn}=counts;
  const precision=tp+fp?tp/(tp+fp):null;
  const recall=tp+fn?tp/(tp+fn):null;
  return {...counts,precision,recall,differences,pass:precision>=0.95&&recall>=0.90&&tn+fp>0};
}
export function evaluate(qa,labels){
  if(!hasCompleteMap(qa))throw Error('Missing or inconsistent map generation');
  const load=n=>read(path.join(qa,'knowledge',n+'.json'));
  const flow=load('data-flow'),cm=load('code-map'),fm=load('feature-map'),da=load('data-atlas');
  const branches=load('map-snapshot').revisions;
  const checks=[];
  const check=(name,pass,actual)=>checks.push({name,pass:Boolean(pass),actual});
  check('pinned revisions',labels.commits?.length>0&&JSON.stringify(branches.map(r=>r.head))===JSON.stringify(labels.commits)&&branches.every(b=>b.dirtyFiles===0),branches.map(r=>r.head));
  const scan=cm.meta.scanCoverage;
  check('complete scan',!cm.meta.truncated&&scan?.complete===true,{
    scanned:cm.meta.scannedFiles,skipped:scan?.skipped,partial:scan?.partial,failed:scan?.failed,
    reasons:scan?[...new Set(scan.issues.map(i=>i.reason))]:['LEGACY_SCAN_UNKNOWN']});
  const calls=scoreCalls(labels.labels,flow.components);
  check('labeled calls',calls.pass,calls);
  const index=loadGraphImpactIndex(qa);
  if(!index.ok)throw Error('Missing graph index');
  for(const [target,expected] of Object.entries(labels.blast||{})){
    const result=computeBlastRadius(target,{codeMap:cm,graphIndex:index.index,featureMap:fm,dataAtlas:da});
    check('blast '+target,(expected.unknown?result.risk.level==='UNKNOWN':result.risk.level!=='NONE')&&
      (result.counts.apis>=(expected.minApis||0))&&(!expected.entry||result.entryPoints?.some(e=>JSON.stringify(e).includes(expected.entry)))&&
      (!expected.firstDirect||result.evidencePaths[0]?.kind==='direct'),
      {match:result.matchStatus,risk:result.risk.level,apis:result.counts.apis,mode:result.recommendedMode});
  }
  for(const [file,count] of Object.entries(labels.methodCounts||{})){
    const num=flow.nodes.filter(n=>n.file.endsWith('/'+file)||n.file===file).length;
    check('methods '+file,num===count,num);
  }
  for(const [rule,suffix] of labels.findings||[]){
    const hit=flow.findings.find(x=>x.method.endsWith(suffix)&&x.rule===rule);
    check('finding '+rule,!!hit,hit?.line??null);
  }
  for(const [key,threshold] of Object.entries(labels.minimum||{})){
    const actual={apis:cm.sourceSummary.backendEndpointsCount,features:fm.summary.features,entities:da.summary.totalEntities}[key];
    check(key,actual>=threshold,actual);
  }
  return {schemaVersion:1,scope:'static-source',pass:checks.every(c=>c.pass),checks};
}
if(path.resolve(process.argv[1]||'.')===fileURLToPath(import.meta.url)){
  if(process.argv.length!==4)throw Error('Usage: node scripts/bench-source-map.mjs <qa-directory> <frozen-labels.json>');
  const result=evaluate(process.argv[2],read(process.argv[3]));
  console.log(JSON.stringify(result,null,2));
  if(!result.pass)process.exitCode=1;
}
