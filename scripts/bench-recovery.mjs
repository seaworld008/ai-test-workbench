// Live recovery checks run separately so the first failing run and its replacement use distinct ledgers.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tool = path.join(repo, 'tools/aitest.mjs');
const target = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-recovery-')));
const qa = path.join(target, 'qa');
const git = (...args) => execFileSync('git', args, { cwd: target, stdio: 'pipe' });
let requests = 0;
let writes = 0;
let interrupt = false;
let stoppedAt = 0;
const cart = path.join(qa, 'tests/e2e/cart.spec.ts');
const server = http.createServer((req, res) => {
  if (req.method !== 'GET') writes++;
  if (interrupt && req.url === '/' && fs.readFileSync(cart, 'utf8').includes("getByTestId('add')")) {
    interrupt = false;
    stoppedAt = Date.now();
    execFileSync(process.execPath, [tool, 'auto', 'stop', '--target', target, '--json'], { stdio: 'pipe' });
    // Keep the navigation pending until the verifier actually cancels Playwright.
    return;
  }
  if (req.url === '/api/private') {
    res.setHeader('content-type', 'application/json');
    if (req.headers.cookie !== 'qa_session=synthetic') res.writeHead(401);
    res.end(JSON.stringify({ items: [{ id: 1 }] }));
    return;
  }
  if (req.url === '/api/check') {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ message: ++requests <= (process.env.CI ? 2 : 1) ? 'session expired' : 'incorrect total' }));
    return;
  }
  res.setHeader('content-type', 'text/html');
  res.end(`<!doctype html><title>Cart</title><main><h1>Cart</h1><button data-testid="add"
    onclick="document.querySelector('h1').innerText='Added'">Add</button></main><script>fetch("/api/private")</script>`);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + server.address().port;
const run = async () => {
  const result = await promisify(execFile)(
    process.execPath,
    [
      tool,
      'auto',
      'run',
      '--target',
      target,
      '--base-url',
      base,
      '--full',
      '--plan',
      '{"strategy":"full","priority":[]}',
      '--json',
    ],
    {
      timeout: 120000,
      env: {
        ...process.env,
        TEST_ENV: 'test',
        TEST_STRICT_READONLY: '0',
        TEST_ALLOW_MUTATION: '1',
        AITEST_SANDBOX_URL: undefined,
        E2E_USERNAME: undefined,
        E2E_SESSION_PING_PATH: undefined,
        AITEST_MYSQL_LOGIN_PATH: undefined,
        AITEST_PG_SERVICE: undefined,
      },
    }
  ).catch((e) => e);
  return JSON.parse(result.stdout).data;
};
try {
  git('init', '-q');
  execFileSync(process.execPath, [tool, 'init', '--target', target, '--loop', 'none', '--skip-install', '--skip-browser'], {
    stdio: 'pipe',
  });
  const file = path.join(qa, 'tests/e2e/cart.spec.ts');
  const src = `import {test,expect} from '../fixtures/base';
test('[REQ-CART-001] add to cart',async ({page})=>{
  await page.goto('/');
  await page.locator('#add').click({ timeout: 1600 });
  await expect(page.getByRole('heading')).toHaveText('Added');
  expect(process.env.TEST_STRICT_READONLY).toBe('1');
});\n`;
  fs.writeFileSync(file, src);
  git('add', 'qa');
  git('-c', 'user.name=Test', '-c', 'user.email=qa@example.test', 'commit', '-qm', 'baseline');
  fs.symlinkSync(
    path.join(repo, 'templates/playwright-qa/node_modules'),
    path.join(qa, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );
  fs.mkdirSync(path.join(qa, 'playwright/.auth'), { recursive: true });
  fs.writeFileSync(
    path.join(qa, 'playwright/.auth/user.json'),
    JSON.stringify({
      origins: [],
      cookies: [
        {
          name: 'qa_session',
          value: 'synthetic',
          domain: '127.0.0.1',
          path: '/',
          expires: -1,
          httpOnly: true,
          secure: false,
          sameSite: 'Lax',
        },
      ],
    })
  );
  const a = await run();
  assert.equal(a.verdict, 'pass', JSON.stringify(a));
  const privateCase = a.generated.find((f) => f.startsWith('tests/api/'));
  assert.ok(privateCase);
  const source = fs.readFileSync(path.join(qa, privateCase), 'utf8');
  assert.match(source, /storageState/);
  assert.doesNotMatch(source, /qa_session|synthetic/);
  assert.equal(a.triage[0].conclusion, 'verified');
  assert.notEqual(a.previousRun, a.runId);
  assert.equal(fs.readFileSync(file, 'utf8'), src.replace("locator('#add')", "getByTestId('add')"));
  fs.writeFileSync(
    path.join(qa, 'tests/api/changing.spec.ts'),
    `import {test,expect} from '../fixtures/base';
test('[REQ-CHECK-001] check total',async ({request})=>{
  const res=await request.get('/api/check');
  expect((await res.json()).message).toBe('correct total');
});\n`
  );
  const b = await run();
  assert.equal(b.verdict, 'fail', JSON.stringify(b));
  assert.equal(b.triage?.[0]?.category, 'B', JSON.stringify(b));
  assert.equal(b.recheckTriage?.[0]?.category, 'C', JSON.stringify(b));
  assert.equal(b.recheckTriage[0].conclusion, 'defect');
  assert.equal(b.recheckTriage[0].recorded, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(qa, '.aitest/runs/latest.json'))).runId, b.runId);
  assert.notEqual(b.previousRun, b.runId);
  fs.unlinkSync(path.join(qa, 'tests/api/changing.spec.ts'));
  fs.writeFileSync(cart, src);
  interrupt = true;
  const stopped = await run();
  assert.ok(stoppedAt && Date.now() - stoppedAt < 20000, JSON.stringify(stopped));
  assert.equal(stopped.blockerKind, 'cancelled');
  assert.equal(fs.readFileSync(cart, 'utf8'), src);
  assert.equal(writes, 0);
  console.log(
    'Verified cookie contract, read-only locator repair, B to C recheck, latest ledger, defect report and interrupted rollback.'
  );
} finally {
  server.close();
  fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
