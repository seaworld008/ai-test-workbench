import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {indexRepositorySource} from '../../src/codemap/adapters.mjs';
import {buildDataFlow,lookupFlow} from '../../src/codemap/data-flow.mjs';

test('a method query on PHP crosses the exact caller edge without leaking a sibling table',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'php-flow-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.writeFileSync(path.join(root,'Client.php'),String.raw`<?php namespace Sample;
    class Client {
      function fetch(){return Db::name('requests')->find();}
      function unrelated(){return Db::name('staff')->find();}
    }`);
  fs.writeFileSync(path.join(root,'Lookup.php'),String.raw`<?php namespace Api;
    use Sample\Client;
    class Lookup {public function load(){ $c=new Client; return $c->fetch(); }}`);
  const flow=buildDataFlow(indexRepositorySource(root),{apis:{}},{},{},[]);
  assert.equal(flow.summary.methods,3);
  const result=lookupFlow(flow,'Client#fetch');
  assert.equal(result.seedCount,1);
  assert.equal(result.edges.length,1);
  assert.ok(result.edges[0].fromId.endsWith('Lookup.php#load'));
  assert.deepEqual(result.methods.flatMap(m=>m.signals.map(s=>s.table)),['requests']);
  assert.equal(flow.summary.businessExecuted,0);
});
