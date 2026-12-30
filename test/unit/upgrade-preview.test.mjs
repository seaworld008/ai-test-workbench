import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

test('upgrade previews and engine inspections describe intended actions without claiming a write', t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qa-preview-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const run=(...args)=>spawnSync(process.execPath,['tools/aitest.mjs',...args,'--target',root],{encoding:'utf8'});
  assert.equal(run('init','--skip-install','--skip-browser','--loop','none').status,0);
  const report=(...args)=>{
    const processResult=run('upgrade','--json',...args);
    return JSON.parse(processResult.stdout);
  };
  const lock=path.join(root,'qa','.aitest','governance.lock');
  const previous=fs.readFileSync(lock);
  const preview=report('--lang','en','--dry-run');
  assert.match(preview.summary,/preview/i);
  assert.doesNotMatch(preview.summary,/upgraded/i);
  assert.equal(preview.data.appliedCount,0);
  const inspect=report('--scope','engines','--lang','zh');
  assert.match(inspect.summary,/检查/);
  assert.equal(inspect.data.appliedCount,0);
  const file=path.join(root,'qa','scripts','audit-results.mjs');
  fs.appendFileSync(file,'\n// local customization\n');
  const result=report('--lang','zh','--dry-run');
  assert.equal(result.data.conflictCount,1);
  assert.equal(result.ok,false);
  assert.match(result.summary,/预览/);
  const terminal=run('upgrade','--lang','zh','--dry-run');
  assert.equal(terminal.status,1);
  assert.doesNotMatch(terminal.stdout+terminal.stderr,/已写入|已变更/);
  assert.match(terminal.stdout+terminal.stderr,/未写入/);
  assert.ok(!fs.existsSync(file+'.aitest-new'));
  assert.deepEqual(fs.readFileSync(lock),previous);
});
