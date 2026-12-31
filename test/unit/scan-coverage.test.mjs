import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  indexRepositorySource, indexRepositoriesSource, registerCodeMapAdapter, unregisterCodeMapAdapter,
} from '../../src/codemap/adapters.mjs';
import { syncLivingCodeMap } from '../../src/codemap/sync.mjs';

const limit = 256 * 1024;
const max = 2 * 1024 * 1024;
const controller = 'application/admin/controller/Archive.php';

test('extended rescan remains explicit and bounded per file and across all roots',t=>{
  const {repo,write}=fixture(t);
  const files=Array.from({length:6},(_,i)=>'file'+i+'.sql');
  for(const [i,f] of files.entries())write(f,'CREATE TABLE item (id int);',2*max+Number(!i));
  const request={rescanProfile:'extended',rescan:files};
  const scan=indexRepositorySource(repo,request).scanCoverage;
  assert.equal(scan.rescanBytes,16*1024*1024);
  assert.equal(scan.parsed,4);
  assert.deepEqual(scan.issues.map(i=>i.reason),['RESCAN_FILE_LIMIT','RESCAN_TOTAL_LIMIT']);
  assert.equal(indexRepositorySource(repo,{rescanProfile:'extended'}).scanCoverage.parsed,0);
  assert.throws(()=>indexRepositorySource(repo,{rescanProfile:'unsafe'}),/rescan/);
  assert.throws(()=>indexRepositorySource(repo,{...request,rescan:Array(33).fill('x')}),/rescan/);
});
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-coverage-'));
  t.after(() => {
    t.mock.restoreAll();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const repo = path.join(root, '样本 项目');
  const qa = path.join(root, 'qa');
  fs.mkdirSync(qa);
  const write = (file, text, bytes = 0) => {
    const full = path.join(repo, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, ' '.repeat(Math.max(0, bytes - Buffer.byteLength(text))) + text);
  };
  return { repo, qa, write };
}

test('coverage distinguishes exact bytes, one byte over, hard ceiling and independently scanned languages', t => {
  const { repo, write } = fixture(t);
  write('Exact.php', '<?php /*边界*/ class Exact {}', limit);
  write(controller, '<?php class Archive { public function search() {} }', limit + 1);
  write('huge.sql', 'CREATE TABLE giant(id int);', max + 1);
  write('client.ts', 'export const sample = true;');
  const first = indexRepositorySource(repo);
  const c = first.scanCoverage;
  assert.ok(c, 'missing scan coverage');
  assert.equal(c.complete, false);
  assert.equal(c.discoveryComplete, true);
  assert.deepEqual([c.discovered, c.parsed, c.skipped, c.partial, c.failed], [4, 2, 2, 0, 0]);
  assert.equal(c.repos[0].languages.php.parsed, 1);
  assert.equal(c.repos[0].languages.php.skipped, 1);
  assert.equal(c.repos[0].languages.typescript.parsed, 1);
  const issue = c.issues.find(i => i.file === controller);
  assert.equal(issue.reason, 'FILE_TOO_LARGE');
  assert.equal(issue.sizeBytes, limit + 1);
  assert.equal(issue.limitBytes, limit);
  assert.ok(issue.impact);
  assert.match(issue.recovery, /--rescan/);
  assert.ok(first.warnings.some(w => /FILE_TOO_LARGE/.test(w)));
  assert.equal(first.backendEndpoints.length, 0);
  const second = indexRepositorySource(repo, { rescan: [controller, 'huge.sql'] });
  assert.equal(second.backendEndpoints.filter(e => e.handler === 'search').length, 1);
  assert.deepEqual(second.scanCoverage.issues.map(i => [i.file, i.reason, i.limitBytes]),
    [['huge.sql', 'RESCAN_FILE_LIMIT', max]]);
});

test('rescan budget is global, exact, bounded and repository-qualified', t => {
  const { repo, write } = fixture(t);
  for (const name of ['one', 'two']) {
    for (const file of ['a.go', 'b.go', 'c.go']) write(name + '/' + file, 'package demo', max);
  }
  const repos = ['one', 'two'].map(name => path.join(repo, name));
  const rescan = ['one/a.go', 'one/b.go', 'one/c.go', 'two/a.go', 'two/b.go'];
  const { scanCoverage: c } = indexRepositoriesSource(repos, { rescan });
  assert.ok(c, 'missing per-repo counts');
  assert.deepEqual(c.repos.map(r => [r.repo, r.parsed, r.skipped]), [['one', 3, 0], ['two', 1, 2]]);
  assert.deepEqual(c.issues.map(i => [i.file, i.reason]),
    [['two/b.go', 'RESCAN_TOTAL_LIMIT'], ['two/c.go', 'FILE_TOO_LARGE']]);
  for (const bad of [['../other.php'], ['**/*.go'], ['C:\\secrets.go'], Array.from({ length: 17 }, (_, i) => i + '.go')]) {
    assert.throws(() => indexRepositoriesSource(repos, { rescan: bad }), /rescan/i);
  }
  const unknown = indexRepositoriesSource(repos, { rescan: ['a.go'] });
  assert.equal(unknown.scanCoverage.parsed, 0);
  assert.ok(unknown.scanCoverage.issues.some(i => i.file === 'a.go' && i.reason === 'RESCAN_NOT_FOUND'));
});

test('I/O and adapter failures are isolated without copying error messages or config from skipped inputs', t => {
  const { repo, write } = fixture(t);
  write('database.php', "<?php return ['prefix'=>'ignored_'];", limit + 1);
  write('blocked.php', '<?php');
  write('denied/a.go', 'package main');
  write('bad.py', 'raise Exception()');
  write('good.go', 'http.HandleFunc("/good", handler)');
  write('Broken.java', 'class Broken { public void run() {');
  const open = fs.openSync, list = fs.readdirSync;
  t.mock.method(fs, 'openSync', (p, ...args) => {
    if (String(p).endsWith('blocked.php')) throw new Error('PRIVATE');
    return open(p, ...args);
  });
  t.mock.method(fs, 'readdirSync', (p, ...args) => {
    if (String(p).endsWith('denied')) throw new Error('PRIVATE');
    return list(p, ...args);
  });
  const id = 'broken-test-adapter';
  registerCodeMapAdapter('backend', { id, extract({ relFile }) {
    if (relFile === 'bad.py') throw new Error('PRIVATE');
  } });
  t.after(() => unregisterCodeMapAdapter('backend', id));
  const idx = indexRepositorySource(repo);
  assert.equal(idx.phpTablePrefix, '');
  assert.ok(idx.backendEndpoints.some(ep => ep.path === '/good'));
  const c = idx.scanCoverage;
  assert.equal(c.complete, false);
  assert.equal(c.discoveryComplete, false);
  assert.equal(c.directoryFailures, 1);
  assert.deepEqual([c.discovered, c.parsed, c.skipped, c.failed, c.partial], [5, 1, 1, 2, 1]);
  assert.deepEqual(c.issues.map(i => i.reason).sort(),
    ['DIRECTORY_READ_FAILED', 'FILE_TOO_LARGE', 'PARSE_FAILED', 'PARTIAL_PARSE', 'READ_FAILED']);
  assert.doesNotMatch(JSON.stringify([idx.warnings, c]), /PRIVATE|ignored_/);
});

test('discovery limits mark a lower bound, but not when all eligible files fit', t => {
  const { repo, write } = fixture(t);
  write('a.go', 'package demo');
  write('z.txt', 'not a source file');
  assert.equal(indexRepositorySource(repo, { maxScanFiles: 1 }).truncated, false);
  write('b.go', 'package demo');
  const idx = indexRepositorySource(repo, { maxScanFiles: 1 });
  assert.equal(idx.truncated, true);
  assert.equal(idx.scanCoverage.discoveryComplete, false);
  assert.equal(idx.scanCoverage.discovered, 1);
  assert.ok(idx.scanCoverage.issues.some(i => i.reason === 'FILE_COUNT_LIMIT'));
});

test('cross-file prefix resolution never reopens an input after the bounded read', t => {
  const { repo, write } = fixture(t);
  write('src/api/call.ts', "import {prefix} from './prefix'; export const getTasks = () => http.get(prefix('tasks'));");
  write('src/api/base.ts', "export const BASE = '/api/demo/';");
  write('src/api/prefix.ts', "import {BASE} from './base'; export const prefix = (url) => BASE + url;");
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (p, ...args) => {
    if (String(p).endsWith('.ts')) throw new Error('unexpected unbounded second read');
    return read(p, ...args);
  });
  const idx = indexRepositorySource(repo);
  assert.equal(idx.scanCoverage.complete, true);
  assert.ok(idx.frontendApiCalls.some(c => c.path === '/api/demo/tasks'));
});

test('cached queries retain the same coverage, selective rescans invalidate once and are idempotent', async t => {
  const { repo, qa, write } = fixture(t);
  write(controller, '<?php class Archive { public function search() {} }', limit + 1);
  write('application/admin/view/archive/search.html', '<form></form>');
  const opts = { repo, query: 'search', engine: 'builtin', noHtml: true };
  const first = await syncLivingCodeMap(qa, opts);
  assert.ok(first.scanCoverage, 'map must return scan coverage');
  assert.equal(first.scanCoverage.skipped, 1);
  const cached = await syncLivingCodeMap(qa, opts);
  assert.equal(cached.unchanged, true);
  assert.deepEqual(cached.scanCoverage, first.scanCoverage);
  const rescan = [path.basename(repo) + '/' + controller];
  const enlarged = await syncLivingCodeMap(qa, { ...opts, rescan });
  assert.ok(enlarged.revision > first.revision);
  assert.equal(enlarged.scanCoverage.complete, true);
  assert.equal(enlarged.scanCoverage.parsed, 2);
  for (const request of [{ ...opts, rescan }, opts]) {
    const repeat = await syncLivingCodeMap(qa, request);
    assert.equal(repeat.unchanged, true);
    assert.equal(repeat.revision, enlarged.revision);
    assert.deepEqual(repeat.scanCoverage, enlarged.scanCoverage);
    const graph = JSON.parse(fs.readFileSync(repeat.codeMapPath, 'utf8'));
    const actions = Object.values(graph.apis).filter(x => x.path.toLowerCase() === '/admin/archive/search');
    assert.equal(actions.length, 1);
    assert.equal(actions[0].controllerFile, controller);
  }
});
