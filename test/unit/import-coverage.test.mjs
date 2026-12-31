import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { buildReverseImportGraph } from '../../src/impact/graph.mjs';
import { collectSpringAutoConfigRegistry, detectGlobalInfraImpact } from '../../src/impact/global-infra-guard.mjs';
import { indexRepositorySource } from '../../src/codemap/adapters.mjs';

const limit = 512 * 1024;
function fixture(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-import-coverage-'));
  t.after(() => {
    // Node 22's recursive cleanup can use the same readdirSync we fault-inject.
    t.mock.restoreAll();
    fs.rmSync(repo, { recursive: true, force: true });
  });
  const write = (file, text, bytes = 0) => {
    const full = path.join(repo, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text.padEnd(bytes));
  };
  return { repo, write };
}

test('reverse import scan distinguishes an exact limit, oversized files, unreadable files and missing directories', t => {
  const { repo, write } = fixture(t);
  write('web/store.ts', 'export const store = 1;');
  write('web/cart.ts', "import { store } from './store';", limit);
  write('web/extra.ts', 'export {}', limit + 1);
  write('service/Cart.java', 'class Cart {}', limit + 1);
  write('service/Cart.xml', '<mapper/>', limit + 1);
  write('service/bad.py', 'import x');
  write('service/hidden/file.js', 'import "x"');
  const open = fs.openSync, list = fs.readdirSync;
  t.mock.method(fs, 'openSync', (p, ...args) => {
    if (String(p).endsWith('bad.py')) throw new Error('private details');
    return open(p, ...args);
  });
  t.mock.method(fs, 'readdirSync', (p, ...args) => {
    if (String(p).endsWith('hidden')) throw new Error('private details');
    return list(p, ...args);
  });
  const graph = buildReverseImportGraph(repo, { repos: ['web', 'service'].map(d => path.join(repo, d)) });
  assert.equal(graph.incomplete, true);
  assert.equal(graph.truncated, false);
  assert.ok(graph.get('web/store.ts')?.has('web/cart.ts'));
  assert.equal(graph.issues.length, 5);
  assert.deepEqual(graph.issues.filter(i => i.reason === 'FILE_TOO_LARGE').map(i => i.file).sort(),
    ['service/Cart.java', 'service/Cart.xml', 'web/extra.ts']);
  assert.ok(graph.issues.some(i => i.file === 'service/bad.py' && i.reason === 'READ_FAILED'));
  assert.ok(graph.issues.some(i => i.file === 'service/hidden/' && i.reason === 'DIRECTORY_READ_FAILED'));
  assert.doesNotMatch(JSON.stringify(graph.issues), /private details/);
});

test('reverse budget counts source candidates only and also reports omitted QA helper imports', t => {
  const { repo, write } = fixture(t);
  write('tests/one.ts', 'export const a = true');
  write('tests/z.txt', 'not an import candidate');
  const opts = { includeQa: true, maxFiles: 1 };
  const first = buildReverseImportGraph(repo, opts);
  assert.equal(first.truncated, false);
  assert.equal(first.incomplete, false);
  write('tests/two.ts', 'export const b = true');
  const next = buildReverseImportGraph(repo, opts);
  assert.equal(next.incomplete, true);
  assert.equal(next.truncated, true);
  assert.equal(next.issues[0].reason, 'FILE_COUNT_LIMIT');
});

const descriptor = 'src/main/resources/META-INF/spring.factories';
const auto = 'src/main/java/example/Config.java';
test('map-time Spring scan consumes the exact Java source snapshot and never reopens it', t => {
  const { repo, write } = fixture(t);
  write(descriptor, 'EnableAutoConfiguration=example.Config');
  write(auto, 'package example;\nimport example.Initial;\npublic class Config {}');
  const index = indexRepositorySource(repo);
  write(auto, 'package example;\nimport example.Replaced;\npublic class Config {}');
  const reg = collectSpringAutoConfigRegistry([{ root: repo, label: '' }], index.javaFileInfos);
  assert.ok(reg.referencedFqcns.has('example.Initial'));
  assert.equal(reg.referencedFqcns.has('example.Replaced'), false);
});

test('unreadable global registration evidence fails closed for otherwise ordinary Java and Vue files', t => {
  const { repo, write } = fixture(t);
  write(descriptor, 'EnableAutoConfiguration=example.Config', limit + 1);
  write(auto, 'package example;\npublic class Config {}');
  write('src/components/index.ts', 'export {}', limit + 1);
  write('src/Ordinary.vue', '<template/>');
  const check = detectGlobalInfraImpact([auto, 'src/Ordinary.vue'], [repo]);
  assert.equal(check.isGlobal, true);
  assert.equal(check.matchedFiles.length, 2);
  assert.ok(check.reasons.some(r => r.includes(descriptor) && r.includes('FILE_TOO_LARGE')));
  assert.ok(check.reasons.some(r => r.includes('src/components/index.ts') && r.includes('FILE_TOO_LARGE')));
});
