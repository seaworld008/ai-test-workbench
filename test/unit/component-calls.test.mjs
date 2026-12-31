import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { indexRepositoriesSource } from '../../src/codemap/adapters.mjs';
import { mergeLivingCodeMap } from '../../src/codemap/merger.mjs';
import { publishMap, preserveMap, hasCompleteMap } from '../../src/codemap/checkpoint.mjs';

function scan(t, files, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-comp-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    const dest = path.join(root, 'src', name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  }
  const sourceIndex = indexRepositoriesSource([root]);
  sourceIndex.backendEndpoints.push(
    { file: 'NoteController.java', method: 'GET', path: '/notes', handler: 'list' },
    { file: 'NoteController.java', method: 'POST', path: '/notes', handler: 'create' },
    { file: 'TeamController.java', method: 'GET', path: '/teams', handler: 'list' }
  );
  return mergeLivingCodeMap(null, { sourceIndex, ...extra });
}

test('unrouted components retain concrete imports, request sites, namespace calls and no synthetic routes', (t) => {
  const cm = scan(t, {
    'api/a.ts': '/* a\nb */\nexport function z() { return axios.get("/notes") }',
    'api/b.js': 'export const aa = () => axios.get("/notes"); export const add = () => axios.post("/notes");',
    'views/A.vue': `<template><div /></template>
<script setup lang="ts">
import { z as list } from '@/api/a'
import { add } from '@/api/b'
/* ignored
add() */
const s = 'add()'
list()
</script>`,
    'components/B.vue': `<script>
import * as notes from '../api/b'
notes.add()
notes.aa()
</script>`
  });
  assert.equal(cm.coverage.totalRoutes, 0);
  assert.equal(cm.serviceChains.length, 3);
  const direct = cm.serviceChains.find(ch => ch.viewFile === 'src/views/A.vue');
  assert.equal(direct.route, null);
  assert.equal(direct.evidence, 'B');
  assert.equal(direct.apiFnName, 'z');
  assert.equal(direct.frontendApiFile, 'src/api/a.ts');
  assert.equal(direct.viewLine, 8);
  assert.equal(direct.apiLine, 3);
  assert.equal(direct.controllerMethod, 'list');
  assert.equal(cm.serviceChains.find(ch => ch.apiFnName === 'add')?.apiMethod, 'POST');
  assert.equal(cm.serviceChains.find(ch => ch.apiFnName === 'aa')?.frontendApiFile, 'src/api/b.js');
});

test('configured shared lookup only follows selected options, excludes unused named imports and wrong verbs', (t) => {
  const cm = scan(t, {
    'router.js': "export const routes = [{ path: '/inbox', component: () => import('@/views/Inbox.vue') }];",
    'api/notes.js': 'export function read() { return axios.get("/notes") } export function write() {return axios.post("/notes")}',
    'api/teams.js': 'export function team() { return axios.get("/teams") }',
    'components/options.js': `import { team } from '@/api/teams';
import { read } from '@/api/notes';
export const NOTE = 'NOTE', TEAM = 'TEAM';
export const lookups = { [TEAM]: { get: team }, [NOTE]: { get: read } };`,
    'views/Inbox.vue': `<script setup>
import { write } from '@/api/notes';
import { NOTE } from '@/components/options';
const chosen = NOTE;
</script>`
  });
  assert.deepEqual(cm.routes['/inbox'].linkedApis, ['/notes']);
  assert.equal(cm.serviceChains.some(ch => ch.route === '/inbox' && ch.apiMethod === 'POST'), false);
  assert.equal(cm.serviceChains.find(ch => ch.route === '/inbox')?.apiFnName, 'read');
  assert.equal(cm.apis['GET /notes'].linkedRoutes.includes('/inbox'), true);
  assert.equal(cm.apis['POST /notes'].linkedRoutes.length, 0);
});

test('same path, different HTTP verbs remain distinct with no phantom calls from comments, strings or unused exports', (t) => {
  const cm = scan(t, {
    'router.js': "export const routes = [{ path: '/form', component: () => import('@/views/Form.vue') }];",
    'api/ops.js': 'export const getNote = () => axios.get("/notes"); export const add = () => axios.post("/notes");',
    'views/Form.vue': `<script>
import { getNote, add } from '@/api/ops';
const fake = "getNote()";
// getNote()
add()
</script>`
  });
  assert.deepEqual(cm.serviceChains.map(ch => [ch.route, ch.apiMethod, ch.apiFnName, ch.evidence]), [['/form', 'POST', 'add', 'B']]);
  assert.deepEqual(cm.apis['GET /notes'].linkedRoutes, []);
});

test('Vue setup template references preserve lines and a different HTTP verb cannot imply spec coverage', t => {
  const cm = scan(t, {
    'router.js': "export const routes = [{ path: '/compose', component: () => import('@/views/Compose.vue') }];",
    'api/ops.js': 'export const read = () => axios.get("/notes"); export const add = () => axios.post("/notes");',
    'views/Compose.vue': `<template>
<!-- <button @click="read()"> -->
<button @click="save()">read()</button>
</template>
<script setup>import { read, add as save } from '@/api/ops'</script>`
  }, { specIndex: [{ specFile: 'tests/read.spec.ts', apiPaths: ['/notes'], apiMethods: { '/notes': ['GET'] } }] });
  assert.deepEqual(cm.serviceChains.map(ch => [ch.apiFnName, ch.viewLine]), [['add', 3]]);
  assert.deepEqual(cm.routes['/compose'].coveringSpecs, []);
  assert.deepEqual(cm.apis['POST /notes'].coveringSpecs, []);
});

test('the complete generation includes flow data and rejects a partial overwrite even when JSON parses', t => {
  const qa = fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-flow-'));
  t.after(() => fs.rmSync(qa, { recursive: true, force: true }));
  const dir = path.join(qa, 'knowledge');
  fs.mkdirSync(dir);
  for (const name of ['code-map', 'graph-impact-index', 'data-atlas', 'feature-map', 'map-evolution', 'metrics-cookbook', 'data-flow', 'map-snapshot'])
    fs.writeFileSync(path.join(dir, name + '.json'), '{}');
  publishMap(qa, { revision: 1, meta: {} }, [], 'digest');
  assert.ok(hasCompleteMap(qa));
  preserveMap(dir);
  assert.equal(fs.readFileSync(path.join(dir, 'previous', 'data-flow.json'), 'utf8'), '{}');
  fs.writeFileSync(path.join(dir, 'data-flow.json'), '{"invalid":true}');
  assert.equal(hasCompleteMap(qa), false);
  preserveMap(dir);
  assert.equal(fs.readFileSync(path.join(dir, 'previous', 'data-flow.json'), 'utf8'), '{}');
});

test('a named API export can delegate to a private local function without inheriting sibling requests', t=>{
  const cm=scan(t,{
    'router.js':"export const routes = [{path:'/inbox',component:()=>import('@/views/Inbox.vue')}]",
    'api/notes.ts':[
      'function requestNotes(){return axios.get("/notes")}',
      'export function listNotes(){return requestNotes()}',
      'export function write(){return axios.post("/notes")}',
      'export function skip(){return axios.get("/teams")}',
    ].join('\n'),
    'views/Inbox.vue':"<script setup>import {listNotes as list} from '@/api/notes'; list()</script>",
    'components/Popup.vue':"<script setup>import {listNotes} from '@/api/notes'; listNotes()</script>"
  });
  assert.deepEqual(cm.routes['/inbox'].linkedApis,['/notes']);
  assert.deepEqual(cm.apis['GET /notes'].linkedRoutes,['/inbox']);
  assert.deepEqual(cm.apis['POST /notes'].linkedRoutes,[]);
  assert.deepEqual(cm.apis['GET /teams'].linkedRoutes,[]);
  const edges=cm.serviceChains.filter(c=>c.viewFile);
  assert.equal(edges.length,2);
  for (const c of edges) {
    assert.equal(c.evidence,'C');
    assert.equal(c.apiFnName,'listNotes');
    assert.equal(c.helperFnName,'requestNotes');
    assert.equal(c.apiLine,1);
  }
});
test('local aliases, arrow helpers and cycles remain bounded and ignore comments, literals and unrelated calls',t=>{
  const cm=scan(t,{
    'api/messages.ts':[
      'const retrieve = async () => axios.get("/notes");',
      'const post = () => axios.post("/notes");',
      'function cycle() { return load(); }',
      'const load = async () => { const ignored="post()"; /* post() */ cycle(); return retrieve(); };',
      'export {load as fetchAll};',
      'export function showOther(post){return post()}',
      'export function unused(){ return axios.get("/teams") }',
    ].join('\n'),
    'views/Home.vue':"<script setup>import * as requests from '@/api/messages'; requests.fetchAll(); requests.showOther(callback);</script>"
  });
  const calls=cm.serviceChains.filter(x=>x.viewFile);
  assert.deepEqual(calls.map(c=>[c.apiFnName,c.apiMethod,c.apiPath]),[['fetchAll','GET','/notes']]);
});

test('object API members and standalone exports in a shared module keep separate owners', t=>{
  const cm=scan(t,{
    'router.js':"export const routes=[{path:'/panel',component:()=>import('@/views/Panel.vue')}]",
    'views/Panel.vue':"<script setup>import {NotesApi as notes} from '@/api/mixed'; notes.list()</script>",
    'views/Composer.vue':"<script setup>import {NotesApi} from '@/api/mixed'; NotesApi.create({})</script>",
    'views/External.vue':"<script setup>import * as mod from '@/api/mixed'; mod.NotesApi.list()</script>",
    'api/mixed.ts':[
      'export const NotesApi = {',
      ' list: () => axios.get("/notes", {params:{fields:["a","b"]}}),',
      ' async create(row) {return axios.post("/notes",row)}',
      '};',
      'export function teams(){return axios.get("/teams")}',
    ].join('\n')
  });
  assert.deepEqual(cm.routes['/panel'].linkedApis,['/notes']);
  assert.deepEqual(cm.apis['GET /notes'].linkedRoutes,['/panel']);
  assert.deepEqual(cm.apis['POST /notes'].linkedRoutes,[]);
  assert.deepEqual(cm.apis['GET /teams'].linkedRoutes,[]);
  const calls=cm.serviceChains.filter(c=>c.viewFile);
  assert.deepEqual(calls.map(c=>[c.viewFile,c.apiFnName,c.apiMethod,c.evidence].join(' ')).sort(),[
    'src/views/Composer.vue NotesApi.create POST B',
    'src/views/External.vue NotesApi.list GET B',
    'src/views/Panel.vue NotesApi.list GET B',
  ]);
});
test('default object exports can forward to helpers without importing unrelated members', t=>{
  const cm=scan(t,{
    'router.js':"export const routes=[{path:'/desk',component:()=>import('@/views/Desk.vue')}]",
    'views/Desk.vue':"<script setup>import api from '@/api/desk'; api.list()</script>",
    'api/desk.js':[
      'const fetchNotes = () => axios.get("/notes");',
      'export default {list(){return fetchNotes()}, archive(){return axios.post("/notes")}};',
      'export const unrelated = () => axios.get("/teams")',
    ].join('\n')
  });
  assert.deepEqual(cm.routes['/desk'].linkedApis,['/notes']);
  const calls=cm.serviceChains.filter(c=>c.viewFile);
  assert.equal(calls.length,1);
  assert.equal(calls[0].helperFnName,'fetchNotes');
  assert.equal(calls[0].evidence,'C');
  assert.equal(calls[0].apiMethod,'GET');
});

test('unattributed request candidates survive mixed modules without promoting sibling handlers',t=>{
 const cm=scan(t,{
  'router.js':"export const routes=[{path:'/desk',component:()=>import('@/views/Desk.vue')}]",
  'views/Desk.vue':"<script setup>import {list} from '@/api/desk'; list()</script>",
  'api/desk.js':"export const list = wrap(() => axios.get('/notes')); export function other(){return axios.get('/teams')}"
 });
 assert.deepEqual(cm.routes['/desk'].linkedApis,['/notes']);
 const site=cm.serviceChains.find(s=>s.route==='/desk');
 assert.equal(site.evidence,'D');
 assert.equal(site.through,'unattributed-request');
});
