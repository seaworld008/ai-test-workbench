import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runAuthLoginCommand } from '../../src/auth-login.mjs';
import { runCli } from '../../src/cli.mjs';
import {
  buildCrossTenantDiff,
  buildExploreDefectSummary,
  classifyConsoleError,
  generateExploreDefectsMarkdown,
  generateExploreSmokeDraft,
  loadImportedTopology,
  reconcileExploreWithCodeMap,
  runExploreCommand,
} from '../../src/explore.mjs';
import { executeExploreCrawl } from '../../src/explore/crawler.mjs';
import { renderCrossTenantDiffMarkdown } from '../../src/explore/cross-tenant-diff.mjs';
import { renderReconciliationMarkdown } from '../../src/explore/reconcile.mjs';
import {
  collectBlockedAuthExchangeEndpoints,
  detectBlockedPortalAuthExchange,
  discoverPortalSwitcherOptions,
  waitForPortalSwitchSettled,
} from '../../src/explore/portal-switcher.mjs';
import { analyzeSourceAst } from '../../src/kernel/gate/ast-analyzer.mjs';
import { TOOL_REGISTRY } from '../../src/mcp/registry.mjs';
import { hasPlaywrightChromium } from '../fixtures/playwright-env.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKBENCH_ROOT = path.resolve(__dirname, '..', '..');
const TEMPLATE_MODULES = path.join(WORKBENCH_ROOT, 'templates', 'playwright-qa', 'node_modules');

async function captureConsoleJson(fn) {
  const logs = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...args) => logs.push(args.map(String).join(' '));
  console.error = () => {};
  try {
    const code = await fn();
    const jsonLine = [...logs].reverse().find((line) => line.trim().startsWith('{'));
    return { code, parsed: jsonLine ? JSON.parse(jsonLine) : null, logs };
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
}

test('explore triage classifies runtime errors into P1/P2/P3 and deduplicates across portals', () => {
  assert.deepEqual(
    { kind: classifyConsoleError("Error: Cannot find module './views/missing.vue'").kind, severity: classifyConsoleError("Error: Cannot find module './views/missing.vue'").severity },
    { kind: 'missing-module', severity: 'P1' }
  );
  assert.equal(classifyConsoleError('Uncaught (in promise) TypeError: Cannot read properties of null').severity, 'P1');
  assert.equal(classifyConsoleError('Property or method "activeTab" is not defined').severity, 'P2');
  assert.equal(classifyConsoleError('[vuex] unknown action type: app/sync').severity, 'P2');
  assert.equal(classifyConsoleError('[ElementForm] unpected width in beforeDestroy hook').severity, 'P2');

  const summary = buildExploreDefectSummary({
    brokenRoutes: [{ portal: 'Alpha Portal', route: '/broken', actualPath: '/home', reason: 'Mismatch' }],
    serverErrors: ['GET /api/fail -> 500'],
    envelopeErrors: [{ portal: 'Alpha Portal', route: '/orders', method: 'GET', endpoint: '/api/orders', httpStatus: 200, code: 403, message: 'Forbidden' }],
    pages: [
      { portal: 'Alpha Portal', route: '/broken', pageErrors: ["Error: Cannot find module './broken.vue'"], errorToasts: [] },
      { portal: 'Beta Portal', route: '/orders', pageErrors: [], errorToasts: ['Request failed'] },
    ],
    consoleErrors: [
      { portal: 'Alpha Portal', route: '/broken', message: "Error: Cannot find module './broken.vue'" },
      { portal: 'Beta Portal', route: '/a', message: '[vuex] unknown action type: tenant/load' },
      { portal: 'Beta Portal', route: '/b', message: '[vuex] unknown action type: tenant/load' },
    ],
    scrollProbeResults: [{ portal: 'Alpha Portal', route: '/orders', comparedWith: '/broken', restored: false, containers: [] }],
  });

  assert.equal(summary.counts.p1 >= 3, true);
  assert.equal(summary.counts.p2 >= 3, true);
  assert.equal(summary.counts.p3, 1);

  const vuexGroup = summary.p2.find((i) => i.kind === 'vuex-unknown-action');
  assert.equal(vuexGroup?.count, 2);

  const mdZh = generateExploreDefectsMarkdown({ snapshotId: 'exp_test', baseURL: 'http://127.0.0.1', exploredAt: '2026-12-09T00:00:00Z', brokenRoutes: [{ portal: 'Alpha', route: '/broken', actualPath: '/home', reason: 'Mismatch' }], scrollProbeResults: [{ portal: 'Alpha', route: '/a', comparedWith: '/b', restored: false }] }, 'zh');
  const mdEn = generateExploreDefectsMarkdown({ snapshotId: 'exp_test', baseURL: 'http://127.0.0.1', exploredAt: '2026-12-09T00:00:00Z', brokenRoutes: [] }, 'en');
  assert.match(mdZh, /Explore 自动缺陷分级清单/);
  assert.match(mdEn, /Zero P1 findings/);
});

test('cross-tenant-diff builds null for 1 portal and rich comparison matrix for >=2 portals', () => {
  assert.equal(buildCrossTenantDiff({ pages: [{ portal: 'only-one', route: '/a' }] }), null);

  const diff = buildCrossTenantDiff({
    pages: [
      { portal: 'Alpha Academy', module: 'Students', route: '/students', hasTable: true, tableRowCount: 10, paginationTotal: '共 42 条' },
      { portal: 'Alpha Academy', module: 'Finance', route: '/finance/vip', hasTable: true, tableRowCount: 0 },
      { portal: 'Beta Academy', module: 'Students', route: '/students', hasTable: true, tableRowCount: 5, paginationTotal: '共 18 条', pageErrors: ['Error: boom'] },
      { portal: 'Beta Academy', module: 'Campus', route: '/campus/notice', hasTable: false, tableRowCount: 0 },
    ],
  });

  assert.ok(diff);
  assert.equal(diff.portalCount, 2);
  assert.equal(diff.exclusiveRoutes['Alpha Academy'].length, 1);
  assert.equal(diff.exclusiveRoutes['Beta Academy'].length, 1);
  assert.equal(diff.sharedRouteDiffs.length, 1);
  assert.equal(diff.asymmetricFailures.length, 1);
  assert.equal(diff.asymmetricFailures[0].route, '/students');

  const mdZh = renderCrossTenantDiffMarkdown(diff, 'zh');
  const mdEn = renderCrossTenantDiffMarkdown(diff, 'en');
  assert.match(mdZh, /跨租户 \/ 多端对比与数据隔离矩阵/);
  assert.match(mdZh, /Alpha Academy/);
  assert.match(mdEn, /Cross-Tenant \/ Multi-Portal Diff & Isolation Matrix/);
});

test('reconcileExploreWithCodeMap matches routes, gateway-prefixed APIs, and missing lazy modules', () => {
  const rec = reconcileExploreWithCodeMap(
    {
      pages: [
        { route: '/students/123', pageErrors: ["Cannot find module './audit-log.vue'"] },
        { route: '/dynamic/banner', pageErrors: [] },
      ],
      endpoints: [
        { endpoint: '/admin-api/school/students/list' },
        { endpoint: '/platform-api/extra/ping' },
      ],
    },
    {
      routes: {
        '/students/:id': { source: 'static', frontendFile: 'src/views/students/detail.vue' },
        '/unused/archive': { source: 'static', frontendFile: 'src/views/archive/audit-log.vue' },
      },
      apis: {
        'GET /school/students/list': { source: 'static' },
        'POST /school/students/save': { source: 'static' },
      },
    }
  );

  assert.ok(rec);
  assert.equal(rec.matchedRoutesCount, 1);
  assert.equal(rec.routeCoveragePct, 50);
  assert.deepEqual(rec.runtimeOnlyRoutes, ['/dynamic/banner']);
  assert.deepEqual(rec.staticUncoveredRoutes, ['/unused/archive']);
  assert.equal(rec.matchedApisCount, 1);
  assert.equal(rec.apiCoveragePct, 50);
  assert.deepEqual(rec.runtimeOnlyApis, ['/platform-api/extra/ping']);
  assert.equal(rec.brokenModuleDiagnostics.length, 1);
  assert.equal(rec.brokenModuleDiagnostics[0].status, 'matched-file-present');

  const md = renderReconciliationMarkdown(rec, 'en');
  assert.match(md, /Frontend Route Coverage/);
  assert.match(md, /Missing Lazy Module Diagnostics/);
});

test('generateExploreSmokeDraft emits AST-gate-clean smoke specs excluding auth and broken routes', () => {
  const draft = generateExploreSmokeDraft(
    {
      brokenRoutes: [{ route: '/broken' }],
      pages: [
        { route: '/login', hasPasswordInput: true, archetype: 'auth-portal', tableHeaders: [], apisObserved: [] },
        { route: '/broken', title: 'Broken', tableHeaders: [], apisObserved: [] },
        { route: '/courses', title: 'Courses', tableHeaders: ['Course Name'], apisObserved: ['/api/courses?page=1'] },
      ],
    },
    { lang: 'en' }
  );

  assert.doesNotMatch(draft, /\/login/);
  assert.doesNotMatch(draft, /\/broken/);
  assert.match(draft, /\/courses/);

  const ast = analyzeSourceAst('tests/e2e/generated-explore-smoke.spec.ts', draft);
  assert.equal(ast.usedAst, true);
  assert.deepEqual(ast.violations, []);
});

test('import-topology & runExploreCommand ingest custom topology, generate overview/defects/draft, and enforce fail-closed guards', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-v696-import-'));
  try {
    await runCli(['init', '--name', 'v696-import-app', '--target', tmpDir, '--skip-install', '--loop', 'none']);
    fs.writeFileSync(
      path.join(tmpDir, 'qa', '.env'),
      'TEST_ENV=local\nTEST_BASE_URL=http://127.0.0.1:4100\nTEST_ALLOWED_HOSTS=127.0.0.1,localhost\n',
      'utf8'
    );

    const customJsonPath = path.join(tmpDir, 'custom-topology.json');
    fs.writeFileSync(
      customJsonPath,
      JSON.stringify({
        targetBaseUrl: 'http://127.0.0.1:4100',
        routesData: {
          'Alpha Portal': [
            { route: '/overview', title: 'Overview', hasChart: true, rowCount: 0, paginationTotal: null },
            { route: '/orders', title: 'Orders', hasTable: true, tableHeaders: ['Order No'], rowCount: 10, paginationTotal: 'Total 99' },
          ],
          'Beta Portal': [
            { route: '/orders', title: 'Orders', hasTable: true, tableHeaders: ['Order No'], rowCount: 0, emptyText: 'No Data', pageErrors: ["Cannot find module './x.vue'"] },
          ],
        },
        consoleErrorGroups: [{ message: 'token=secret123 Cannot find module "./x.vue"', count: 2 }],
        endpoints: [{ method: 'GET', endpoint: '/api/orders?token=secret123&page=1', status: 200 }],
      }),
      'utf8'
    );

    const { code, parsed } = await captureConsoleJson(() =>
      runExploreCommand({
        target: tmpDir,
        importTopology: customJsonPath,
        emitSmokeDraft: true,
        noSyncImpact: true,
        json: true,
        lang: 'zh',
      })
    );
    assert.equal(code, 0);
    assert.equal(parsed?.ok, true);
    assert.equal(parsed?.data?.pagesCount, 3);
    assert.equal(parsed?.data?.crossTenantSummary?.portalCount, 2);
    assert.equal(parsed?.data?.crossTenantSummary?.asymmetricFailuresCount, 1);

    const topoText = fs.readFileSync(path.join(tmpDir, 'qa', 'reports', 'system-topology.json'), 'utf8');
    assert.doesNotMatch(topoText, /secret123/);

    const overviewText = fs.readFileSync(path.join(tmpDir, 'qa', 'specs', 'system-overview.md'), 'utf8');
    assert.match(overviewText, /## 6\./);
    assert.match(overviewText, /## 7\./);
    assert.match(overviewText, /Total 99/);

    const defectsFiles = fs.readdirSync(path.join(tmpDir, 'qa', 'reports', 'defects'));
    assert.ok(defectsFiles.some((f) => f.startsWith('explore-findings-') && f.endsWith('.md')));

    const draftPath = path.join(tmpDir, 'qa', 'specs', 'generated-explore-smoke.spec.ts.draft');
    assert.equal(fs.existsSync(draftPath), true);
    const ast = analyzeSourceAst('tests/e2e/smoke.spec.ts', fs.readFileSync(draftPath, 'utf8'));
    assert.equal(ast.usedAst, true);
    assert.deepEqual(ast.violations, []);

    const nativeFile = path.join(tmpDir, 'native.json');
    fs.writeFileSync(
      nativeFile,
      JSON.stringify({ baseURL: 'http://127.0.0.1:4100', pages: [{ route: '/a', emptyStateText: 'Nothing here' }] }),
      'utf8'
    );
    const loadedNative = loadImportedTopology(nativeFile);
    assert.equal(loadedNative.pages[0].emptyStateText, 'Nothing here');

    // Missing import file returns structured exit code 2
    const missingCode = await captureConsoleJson(() =>
      runExploreCommand({ target: tmpDir, importTopology: path.join(tmpDir, 'missing.json'), json: true, lang: 'en' })
    );
    assert.equal(missingCode.code, 2);
    assert.equal(missingCode.parsed?.blockerKind, 'TARGET_OR_CONFIG_BLOCKED');

    // Production target inside imported topology is rejected fail-closed (exit code 2)
    const prodFile = path.join(tmpDir, 'prod.json');
    fs.writeFileSync(prodFile, JSON.stringify({ baseURL: 'https://prod.example.com', pages: [{ route: '/', title: 'Prod' }] }), 'utf8');
    const prodCode = await captureConsoleJson(() =>
      runExploreCommand({ target: tmpDir, importTopology: prodFile, json: true, lang: 'en' })
    );
    assert.equal(prodCode.code, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('portal-switcher helpers discover /console portal cards, wait out /loading, and flag blocked auth exchanges', async () => {
  assert.deepEqual(
    collectBlockedAuthExchangeEndpoints([
      { method: 'POST', endpoint: '/auth/switch-tenant?token=1' },
      { method: 'POST', endpoint: '/api/course/save' },
      { method: 'POST', endpoint: '/oauth/refresh_token?x=2' },
    ]),
    ['/auth/switch-tenant', '/oauth/refresh_token']
  );

  const blocked = detectBlockedPortalAuthExchange([{ method: 'POST', endpoint: '/auth/exchange-token' }], 0);
  assert.equal(blocked.tripped, true);

  let tick = 0;
  const mockPage = {
    evaluate: async (fn) => {
      const src = String(fn);
      if (src.includes('__vue__')) {
        tick += 1;
        if (tick === 1) return { title: 'Platform Console', pathname: '/loading', href: 'http://127.0.0.1/loading', routersCount: 0, navCount: 0 };
        return { title: 'Beta Academy', pathname: '/overview/school', href: 'http://127.0.0.1/overview/school', routersCount: 4, navCount: 4 };
      }
      if (src.includes('.page .list .item .name')) return ['Alpha Academy', 'Beta Academy'];
      if (src.includes('document.querySelector(sel)')) return { clicked: false, selector: null };
      return 'Platform Console';
    },
    waitForTimeout: async () => {},
  };

  const discovered = await discoverPortalSwitcherOptions(mockPage);
  assert.equal(discovered.selector, '.page .list .item');
  assert.deepEqual(discovered.options, ['Alpha Academy', 'Beta Academy']);

  const settled = await waitForPortalSwitchSettled(mockPage, {
    beforeUrl: 'http://127.0.0.1/overview/platform',
    beforePortalTitle: 'Platform Console',
    timeoutMs: 2_000,
  });
  assert.equal(settled.settled, true);
  assert.equal(settled.currentTitle, 'Beta Academy');
  assert.equal(settled.currentPath, '/overview/school');
});

test('executeExploreCrawl traverses multi-portal SPA in full mode, captures pagination/toasts/missing-modules, evicts views, and probes scroll', async (t) => {
  if (!hasPlaywrightChromium(TEMPLATE_MODULES)) {
    t.skip('Playwright Chromium binary not installed in this environment');
    return;
  }

  const spaHtml = `<!doctype html><html><head><meta charset="utf-8"><title>MultiPortal SPA</title><style>body{margin:0;font-family:sans-serif}.drawer{display:none}.drawer.open{display:block}.app-main{height:220px;overflow:auto}.tall-box{height:900px}</style></head>
<body>
<div class="sidebar-logo-container"><span class="sidebar-title">Platform Console</span></div>
<div id="portalDrawer" class="el-drawer drawer" role="dialog"><div class="el-card">Alpha Academy</div><div class="el-card">Beta Academy</div></div>
<nav id="nav"></nav>
<main class="app-main" id="main"></main>
<script>
const storeDispatches = [];
let currentPortal = 'Platform Console';
const portals = {
  'Platform Console': ['/overview/platform'],
  'Alpha Academy': ['/school/students', '/school/broken', '/school/empty'],
  'Beta Academy': ['/school/students']
};
document.querySelector('.sidebar-logo-container').addEventListener('click', () => {
  document.getElementById('portalDrawer').classList.add('open');
});
for (const card of document.querySelectorAll('#portalDrawer .el-card')) {
  card.addEventListener('click', () => {
    const next = card.textContent.trim();
    document.getElementById('portalDrawer').classList.remove('open');
    history.pushState({}, '', '/loading');
    render();
    setTimeout(() => {
      currentPortal = next;
      const dest = portals[next][0];
      history.pushState({}, '', dest);
      render();
    }, 80);
  });
}
function render() {
  const path = location.pathname;
  document.querySelector('.sidebar-title').textContent = currentPortal;
  const routes = portals[currentPortal] || ['/overview/platform'];
  document.getElementById('nav').innerHTML = routes.map(r => '<a class="el-menu-item" href="' + r + '">' + r + '</a>').join(' ');
  const main = document.getElementById('main');
  if (path === '/overview/platform') {
    main.innerHTML = '<h1>Platform Overview</h1><div class="stat-card">Schools: 2</div>';
  } else if (path === '/school/students') {
    main.innerHTML = '<h1>Students</h1><table class="el-table"><thead><tr><th>Name</th><th>Status</th></tr></thead><tbody><tr><td>Alice</td><td>Active</td></tr></tbody></table><div class="el-pagination__total">Total 42</div><button type="button">Search</button><button type="button">Create</button><div class="tall-box"></div>';
  } else if (path === '/school/empty') {
    main.innerHTML = '<h1>Empty Course</h1><table class="el-table"><thead><tr><th>Course</th></tr></thead><tbody></tbody></table><div class="el-table__empty-text">No Records</div><div class="el-message--error">Load quota exceeded</div>';
  } else if (path === '/school/broken') {
    main.innerHTML = '<h1>Loading...</h1>';
    Promise.reject(new Error("Cannot find module './views/broken-tab.vue'"));
  } else {
    main.innerHTML = '<div>Loading portal...</div>';
  }
  for (const a of document.querySelectorAll('#nav a')) {
    a.onclick = (e) => { e.preventDefault(); history.pushState({}, '', a.getAttribute('href')); render(); };
  }
}
document.body.__dummy = true;
const appEl = document.createElement('div');
appEl.id = 'app';
document.body.prepend(appEl);
appEl.__vue__ = {
  $router: {
    getRoutes: () => [{ path: '/school/students', meta: { title: 'Students', module: 'Academic' } }],
    push: async (dest) => { history.pushState({}, '', dest); render(); }
  },
  $store: {
    getters: { sidebarRouters: [{ path: '/school' }] },
    dispatch: (act) => { storeDispatches.push(act); return Promise.resolve(); }
  }
};
window.__storeDispatches = storeDispatches;
render();
</script></body></html>`;

  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(spaHtml);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
  const baseURL = `http://127.0.0.1:${addr.port}/overview/platform`;
  const { chromium } = await import(pathToFileURL(path.join(TEMPLATE_MODULES, 'playwright', 'index.mjs')).href);
  const browser = await chromium.launch({ headless: true });

  try {
    const topology = await executeExploreCrawl({
      browser,
      safety: {
        baseURL,
        allowedHosts: ['127.0.0.1', 'localhost'],
        allowedOrigins: [`http://127.0.0.1:${addr.port}`],
        deniedOrigins: [],
        extraEgressHosts: [],
        egressMode: 'allowlist',
      },
      guardConfig: {
        baseURL,
        allowedHosts: ['127.0.0.1', 'localhost'],
        allowedOrigins: [`http://127.0.0.1:${addr.port}`],
        deniedOrigins: [],
        extraEgressHosts: [],
        egressMode: 'allowlist',
        blockedRules: [],
        safePostPaths: [],
        allowGraphqlQuery: true,
        deniedSubstrings: [],
        abortThirdPartyHosts: [],
      },
      sessionData: null,
      userAuthPath: '',
      maxPages: 10,
      portalMode: 'full',
      maxPagesPerPortal: 5,
      maxPortals: 3,
      exploreTabs: false,
      exploreDialogs: false,
      explorePortals: true,
      maxTabsPerPage: 0,
      maxDialogsPerPage: 0,
      entryPath: '/overview/platform',
      probeScroll: true,
      evictCacheEvery: 1,
    });

    assert.equal(topology.exploreOptions.portalMode, 'full');
    assert.ok(topology.portals.some((p) => p.name === 'Alpha Academy' && p.mode === 'portal-explored'));
    assert.ok(topology.pages.some((p) => p.portal === 'Alpha Academy' && p.route === '/school/students'));
    assert.ok(topology.pages.some((p) => p.portal === 'Beta Academy' && p.route === '/school/students'));

    const studentsPage = topology.pages.find((p) => p.portal === 'Alpha Academy' && p.route === '/school/students');
    assert.equal(studentsPage?.paginationTotal, 'Total 42');
    assert.ok(studentsPage?.kpiSummary?.length >= 0);

    const emptyPage = topology.pages.find((p) => p.portal === 'Alpha Academy' && p.route === '/school/empty');
    assert.equal(emptyPage?.emptyStateText, 'No Records');
    assert.ok(emptyPage?.errorToasts?.some((t) => /Load quota exceeded/.test(t)));

    assert.ok(topology.brokenRoutes.some((b) => b.route === '/school/broken' && /Cannot find module/.test(b.reason)));
    assert.ok(topology.scrollProbeResults.length >= 1);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('auth-login --cdp-url fails with structured CDP_UNREACHABLE blockerKind and recoverySteps', async (t) => {
  if (!fs.existsSync(path.join(TEMPLATE_MODULES, 'playwright'))) {
    t.skip('Playwright package not available in templates/playwright-qa/node_modules');
    return;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-cdp-fail-'));
  try {
    await runCli(['init', '--name', 'cdp-check', '--target', tmpDir, '--skip-install', '--loop', 'none']);
    fs.symlinkSync(TEMPLATE_MODULES, path.join(tmpDir, 'qa', 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    fs.writeFileSync(
      path.join(tmpDir, 'qa', '.env'),
      'TEST_ENV=local\nTEST_BASE_URL=http://127.0.0.1:4100\nTEST_ALLOWED_HOSTS=127.0.0.1,localhost\n',
      'utf8'
    );
    const { code, parsed } = await captureConsoleJson(() =>
      runAuthLoginCommand({
        target: tmpDir,
        baseUrl: 'http://127.0.0.1:4100',
        cdpUrl: 'http://127.0.0.1:1',
        json: true,
        lang: 'zh',
      })
    );
    assert.equal(code, 1);
    assert.equal(parsed?.blockerKind, 'CDP_UNREACHABLE');
    assert.equal(parsed?.recoverable, true);
    assert.ok(Array.isArray(parsed?.recoverySteps) && parsed.recoverySteps.length >= 2);
    assert.match(parsed.recoverySteps[0], /--remote-debugging-port=9222/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI rejects invalid --portal-mode with exit 64 and MCP aitest_explore exposes v6.9.6 schema & CLI args', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-cli-portal-'));
  try {
    const code = await runCli(['explore', '--target', tmpDir, '--portal-mode', 'bogus', '--json']);
    assert.equal(code, 64);

    const exploreTool = TOOL_REGISTRY.find((t) => t.name === 'aitest_explore');
    assert.ok(exploreTool);
    assert.equal(exploreTool.inputSchema.properties.maxPortals.maximum, 20);
    assert.deepEqual(exploreTool.inputSchema.properties.portalMode.enum, ['sampled', 'full']);
    assert.ok(exploreTool.inputSchema.properties.maxPagesPerPortal);
    assert.ok(exploreTool.inputSchema.properties.probeScroll);
    assert.ok(exploreTool.inputSchema.properties.importTopology);
    assert.ok(exploreTool.inputSchema.properties.emitSmokeDraft);

    const args = exploreTool.buildCliArgs(
      {
        portalMode: 'full',
        maxPagesPerPortal: 120,
        maxPortals: 10,
        probeScroll: true,
        importTopology: '/tmp/top.json',
        emitSmokeDraft: true,
      },
      tmpDir,
      'en'
    );
    assert.ok(args.includes('--portal-mode=full'));
    assert.ok(args.includes('--max-pages-per-portal=120'));
    assert.ok(args.includes('--max-portals=10'));
    assert.ok(args.includes('--probe-scroll'));
    assert.ok(args.includes('--import-topology=/tmp/top.json'));
    assert.ok(args.includes('--emit-smoke-draft'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
