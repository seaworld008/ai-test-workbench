// @ts-check
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {WORKBENCH_VERSION} from '../core/version.mjs';
import {readSizedSource} from '../core/source-read.mjs';
import {replaceFile} from './checkpoint.mjs';
import {builtinsOnly} from './registry.mjs';

// Private, opt-in, disposable parse units. No source text, token streams,
// resolved edges, test selections or Git state are stored in this file.
const FORMAT=1;
const MAX_BYTES=96*1024*1024;
const MAX_UNIT=2*1024*1024;
/** @param {string} text */
export const digestText=text=>crypto.createHash('sha256').update(text).digest('hex');

/** Java maps need explicit projection. The original source is a non-enumerable
 * property and is always restored from the current bounded read.
 * @param {any} item */
function encode(item) {
  if(!item.java)return JSON.stringify(item);
  const j=item.java;
  return JSON.stringify({...item,java:{...j,fields:[...j.fields],topics:[...j.topics],
    methods:j.methods.map((/** @type {any} */ m)=>({...m,params:[...m.params]}))}});
}

/** @param {string} json @param {string} text */
function decode(json,text){
  const item=JSON.parse(json);
  if(item.java){
    const j=item.java;
    j.fields=new Map(j.fields);
    j.topics=new Map(j.topics);
    for(const method of j.methods)method.params=new Map(method.params);
    Object.defineProperty(j,'source',{value:text,enumerable:false});
  }
  return item;
}

/** Always verify current file bytes. Imports and HTTP, PHP and Java joins
 * are rebuilt from this generation, including deletions and ambiguous owners.
 * @param {string} qa @param {string[]} roots @param {boolean} [force] */
export function openSourceCache(qa,roots,force=false){
  const home=path.resolve(process.env.AITEST_DATA_DIR||path.join(os.homedir(),'.aitw'));
  const dir=path.join(home,'map-cache');
  const scope=digestText(JSON.stringify([FORMAT,WORKBENCH_VERSION,roots.map(r=>path.resolve(r))]));
  const file=path.join(dir,digestText(fs.realpathSync(qa))+'.units');
  const stats={parsed:0,reused:0,bypassed:0,stored:0,bytes:0,reason:''};
  /** @type {Map<string,string>} */const old=new Map();
  /** @type {string[]} */const rows=[];
  let bytes=65;
  let enabled=builtinsOnly();
  try{
    if(!enabled)stats.reason='CUSTOM_ADAPTER';
    else if(fs.lstatSync(dir,{throwIfNoEntry:false})?.isSymbolicLink()){
      enabled=false;stats.reason='CACHE_UNAVAILABLE';
    }else if(force)stats.reason='FORCED';
    else{
      const stat=fs.lstatSync(file,{throwIfNoEntry:false});
      if(stat){
        if(!stat.isFile()||stat.size>MAX_BYTES)throw Error('Invalid cache');
        const data=readSizedSource(file,stat.size);
        if(data[64]!=='\n'||digestText(data.slice(65))!==data.slice(0,64))throw Error('Cache changed');
        for(const row of data.slice(65).split('\n')){
          if(row.length>65&&row[64]===' ')old.set(row.slice(0,64),row.slice(65));
        }
      }
    }
  }catch{old.clear();stats.reason='CACHE_INVALID';}

  /** @template T @param {string} file @param {string} text @param {string} context
   * @param {()=>T} extract @param {boolean} eligible @returns {T} */
  function unit(file,text,context,extract,eligible){
    if(!enabled||!eligible){stats.bypassed++;return extract();}
    const key=digestText(JSON.stringify([scope,file,context,digestText(text)]));
    const cached=old.get(key);
    if(cached){
      try{
        const value=decode(cached,text);
        save(key,cached);
        stats.reused++;
        return value;
      }catch{stats.reason='CACHE_INVALID';}
    }
    stats.parsed++;
    const value=extract();
    // Freeze before cross-file passes annotate or mutate any results.
    try{save(key,encode(value));}catch{stats.reason='UNCACHEABLE_UNIT';}
    return value;
  }

  /** @param {string} key @param {string} payload */
  function save(key,payload){
    const size=66+Buffer.byteLength(payload);
    if(size>MAX_UNIT||bytes+size>MAX_BYTES){stats.reason='CACHE_BUDGET';return;}
    bytes+=size;
    rows.push(key+' '+payload+'\n');
  }

  function publish(){
    if(!enabled)return;
    try{
      fs.mkdirSync(dir,{recursive:true,mode:0o700});
      if(fs.lstatSync(dir).isSymbolicLink())throw Error('Invalid cache root');
      const body=rows.join('');
      if(stats.reused!==rows.length||old.size!==rows.length||stats.reason)
        replaceFile(file,digestText(body)+'\n'+body);
      stats.stored=rows.length;stats.bytes=bytes;
    }catch{stats.reason='CACHE_UNAVAILABLE';}
  }
  return {stats,unit,publish};
}
