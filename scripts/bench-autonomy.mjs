// A real Chromium and Playwright acceptance run. Model calls are optional and explicitly identified.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { runCli, handleMcpJsonRpcMessage } from '../src/app/index.mjs';
import { startDemoServer } from '../examples/demo-webapp/server.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-autonomy-')));
const qa = path.join(temp, 'qa');
const tool = path.join(repo, 'tools/aitest.mjs');
const git = (...args) => execFileSync('git', args, { cwd: temp, stdio: 'pipe' });
const app = await startDemoServer({ port: 0 });
let sandbox;
let removed = 0;
const leases = http.createServer(async (req, res) => {
  const id = req.url.split('/').pop();
  res.setHeader('content-type', 'application/json');
  if (req.method === 'PUT') {
    sandbox = await startDemoServer({ port: 0 });
    res.end(
      JSON.stringify({ id, baseURL: sandbox.baseURL, production: false, externalEffects: false, cleanup: true, isolated: true })
    );
  } else if (req.method === 'DELETE' && sandbox) {
    await sandbox.close();
    sandbox = null;
    removed++;
    res.end('{}');
  } else {
    res.writeHead(404);
    res.end('{}');
  }
});
await new Promise((resolve) => leases.listen(0, '127.0.0.1', resolve));
const environment = {
  ...process.env,
  TEST_BASE_URL: app.baseURL,
  TEST_ALLOW_MUTATION: '1',
  TEST_STRICT_READONLY: '0',
  TEST_ALLOWED_HOSTS: '127.0.0.1,localhost',
  AITEST_SANDBOX_URL: 'http://127.0.0.1:' + leases.address().port,
  E2E_USERNAME: 'student_qa_0',
  E2E_PASSWORD: 'qa-pass-123',
};
const run = (action, ...args) =>
  new Promise((resolve, reject) => {
    import('node:child_process').then(({ execFile }) => {
      execFile(
        process.execPath,
        [tool, 'auto', action, '--target', temp, '--max-pages', '4', '--json', ...args],
        { env: environment, timeout: 240000, maxBuffer: 4_000_000 },
        (err, out, stderr) => {
          try {
            resolve(JSON.parse(out).data);
          } catch {
            reject(Error((err?.message || 'Invalid JSON') + ' ' + stderr.slice(-500)));
          }
        }
      );
    });
  });
try {
  git('init', '-q');
  fs.copyFileSync(path.join(repo, 'examples/demo-webapp/server.mjs'), path.join(temp, 'server.mjs'));
  git('add', 'server.mjs');
  git('-c', 'user.name=Tester', '-c', 'user.email=qa@example.test', 'commit', '-qm', 'fixture');
  assert.equal(
    await runCli(['init', '--target', temp, '--preset', 'demo-campus', '--loop', 'none', '--skip-install', '--skip-browser']),
    0
  );
  fs.symlinkSync(
    path.join(repo, 'templates/playwright-qa/node_modules'),
    path.join(qa, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );
  const first = await run('run', '--full');
  assert.equal(first.verdict, 'pass', JSON.stringify(first));
  assert.equal(first.access, 'disposable');
  assert.ok(first.generated.length > 0 && first.knowledge.verified > 0 && first.trialPassed);
  assert.equal(removed, 1);
  assert.equal(first.trustTier, 'T1');
  if (process.env.AITEST_REQUIRE_MODEL === '1') assert.equal(first.ai.mode, 'model');
  const next = await run('resume', '--plan', '{"strategy":"full","priority":[0]}');
  assert.equal(next.resumedFrom, first.cycleId);
  assert.equal(next.ai.mode, 'host');
  assert.equal(next.generated.length, 0);
  assert.equal(next.verdict, 'pass', JSON.stringify(next));
  assert.equal(removed, 2);
  const summary = await handleMcpJsonRpcMessage(
    {
      jsonrpc: '2.0',
      id: 7,
      method: 'resources/read',
      params: { uri: 'aitest://project/' + encodeURIComponent(temp) + '/graph-summary' },
    },
    { defaultTarget: temp, workspaceRoots: [temp] }
  );
  assert.ok(summary.result?.contents[0].text.includes('freshness'));
  // Negative control: same URL and status, broken business assertion, no AI rewrite.
  const failing = path.join(qa, 'tests/api/planted.spec.ts');
  fs.writeFileSync(
    failing,
    `import { test, expect } from '../fixtures/base';
test('[REQ-NEG-001] detects the wrong health contract', async ({ request }) => {
  const response = await request.get('/api/health');
  expect((await response.json()).status).toBe('incorrect');
});
`
  );
  const before = fs.readFileSync(failing, 'utf8');
  const negative = await run('run', '--plan', '{"strategy":"full","priority":[]}');
  assert.equal(negative.verdict, 'fail', JSON.stringify(negative));
  assert.ok(negative.counts.failed > 0);
  assert.equal(fs.readFileSync(failing, 'utf8'), before);
  assert.equal(removed, 3);
  fs.unlinkSync(failing);
  fs.appendFileSync(path.join(qa, 'playwright.config.ts'), '\n// tamper\n');
  const tamper = await run('run');
  assert.equal(tamper.verdict, 'blocked');
  assert.equal(removed, 3);
  console.log(
    JSON.stringify({
      verdict: 'pass',
      cycles: 4,
      verified: first.knowledge.verified,
      counts: first.counts,
      model: first.ai.mode,
      cleanup: removed,
      negative: negative.verdict,
      tamper: tamper.verdict,
    })
  );
} finally {
  if (sandbox) await sandbox.close();
  leases.close();
  await app.close();
  await delay(20);
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
