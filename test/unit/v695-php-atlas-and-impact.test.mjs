// @ts-check
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { syncLivingCodeMap } from '../../src/codemap/sync.mjs';
import { extractPhpFileMeta, buildCombinedDbChainIndex } from '../../src/codemap/php-chain.mjs';
import { computeImpact } from '../../src/impact.mjs';
import { runInit } from '../../src/init.mjs';

/** @param {string} filePath @param {string} content */
function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

/** @param {string} cwd @param {string[]} args */
function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' });
}

test('Milestone B4+B5: ThinkPHP/FastAdmin views, Table.api.init JS, inherited controllers & PHP service chains', async () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-b4b5-php-'));
  try {
    writeFile(
      path.join(repoDir, 'application', 'database.php'),
      `<?php
return [
  'type' => 'mysql',
  'prefix' => Env::get('database.prefix', 'app_'),
];
`
    );

    // Partial HTML templates that must NOT become active routes
    writeFile(path.join(repoDir, 'application', 'admin', 'view', 'common', 'meta.html'), '<meta charset="utf-8">\n');
    writeFile(path.join(repoDir, 'application', 'admin', 'view', 'layout', 'default.html'), '<html>{__CONTENT__}</html>\n');
    writeFile(path.join(repoDir, 'application', 'admin', 'view', 'order', 'invoice', '_nav.html'), '<nav></nav>\n');

    // View + matching FastAdmin backend JS + snake/compact CamelCase controller
    writeFile(path.join(repoDir, 'application', 'admin', 'view', 'order', 'invoice', 'index.html'), '<div id="table"></div>\n');
    writeFile(path.join(repoDir, 'application', 'admin', 'view', 'order', 'invoice', 'add.html'), '<form id="add-form"></form>\n');
    writeFile(path.join(repoDir, 'application', 'admin', 'view', 'user_apply_item', 'index.html'), '<div id="table"></div>\n');

    writeFile(
      path.join(repoDir, 'public', 'assets', 'js', 'backend', 'order', 'invoice.js'),
      `define(['jquery', 'table'], function ($, Table) {
  return {
    index: function () {
      Table.api.init({
        extend: {
          index_url: 'order/invoice/index' + location.search,
          add_url: 'order/invoice/add',
          /* edit_url: 'order/invoice/commented_block', */
          // del_url: 'order/invoice/commented_line',
          multi_url: 'order/invoice/multi',
          empty_url: '',
          remote_url: Config.fastadmin.api_url + '/store/index',
        }
      });
      Fast.api.ajax({ url: 'order/invoice/export', type: 'post' }, function () {});
      $.get('order/invoice/stats?period=7d');
    }
  };
});
`
    );
    writeFile(
      path.join(repoDir, 'public', 'assets', 'js', 'backend', 'addon.js'),
      `define(['table'], function (Table) {
  return {
    index: function () {
      Table.api.init({
        extend: {
          index_url: Config.fastadmin.api_url + '/addon/index',
          add_url: '',
        }
      });
    }
  };
});
`
    );
    writeFile(
      path.join(repoDir, 'public', 'assets', 'js', 'backend', 'userapplyitem.js'),
      `define(['table'], function (Table) {
  return {
    index: function () {
      Table.api.init({
        extend: {
          index_url: 'user_apply_item/index',
          add_url: 'user_apply_item/add',
        }
      });
    }
  };
});
`
    );

    // Models, Services, Admin Controllers, and REST API Controller
    writeFile(
      path.join(repoDir, 'application', 'common', 'model', 'Invoice.php'),
      `<?php
namespace app\\common\\model;
use think\\Model;
class Invoice extends Model {
  protected $name = 'invoice';
}
`
    );
    writeFile(
      path.join(repoDir, 'application', 'admin', 'model', 'order', 'Item.php'),
      `<?php
namespace app\\admin\\model\\order;
use think\\Model;
class Item extends Model {
  protected $table = 'custom_order_items';
}
`
    );
    writeFile(
      path.join(repoDir, 'application', 'common', 'model', 'AuditLog.php'),
      `<?php
namespace app\\common\\model;
use think\\Model;
class AuditLog extends Model {}
`
    );
    writeFile(
      path.join(repoDir, 'application', 'admin', 'service', 'OrderService.php'),
      `<?php
namespace app\\admin\\service;
use app\\common\\model\\AuditLog as Audit;
class OrderService {
  public function recordAudit() {
    $a = new Audit();
    return $a->select();
  }
}
`
    );
    writeFile(
      path.join(repoDir, 'application', 'admin', 'controller', 'order', 'Invoice.php'),
      `<?php
namespace app\\admin\\controller\\order;
use app\\common\\controller\\Backend;
use app\\admin\\service\\OrderService;
class Invoice extends Backend {
  public function _initialize() {
    $this->model = model('Invoice');
  }
  public function index() {
    $item = new \\app\\admin\\model\\order\\Item();
    $svc = new OrderService();
    return $this->view->fetch();
  }
  public function export() {
    return Db::name('payment_log')->select();
  }
  public function stats() {
    return Db::table('raw_stats_snapshot')->select();
  }
}
`
    );
    writeFile(
      path.join(repoDir, 'application', 'admin', 'controller', 'UserApplyItem.php'),
      `<?php
namespace app\\admin\\controller;
use app\\common\\controller\\Backend;
class UserApplyItem extends Backend {
  public function _initialize() {
    $this->model = model('DynamicUnmodeled');
  }
}
`
    );
    writeFile(
      path.join(repoDir, 'application', 'api', 'controller', 'PublicReport.php'),
      `<?php
namespace app\\api\\controller;
use app\\admin\\service\\OrderService;
class PublicReport {
  public function summary() {
    OrderService::recordAudit();
    return Db::table('raw_report_ledger')->select();
  }
}
`
    );

    const qaDir = path.join(repoDir, 'qa');
    await runInit({ target: repoDir, skipInstall: true, lang: 'en', json: true });
    const out = await syncLivingCodeMap(qaDir, { repoDir, engine: 'builtin', lang: 'en', syncImpact: false, force: true });
    const cm = JSON.parse(fs.readFileSync(out.codeMapPath, 'utf8'));

    // Partials are skipped; view routes & fallback JS routes are extracted
    assert.equal(Boolean(cm.routes['/admin/common/meta']), false);
    assert.equal(Boolean(cm.routes['/admin/layout/default']), false);
    assert.equal(Boolean(cm.routes['/admin/order/invoice/_nav']), false);

    const invRoute = cm.routes['/admin/order/invoice'];
    assert.ok(invRoute, 'Expected /admin/order/invoice route');
    assert.equal(invRoute.frontendFile, 'application/admin/view/order/invoice/index.html');
    assert.ok(invRoute.linkedApis.includes('/admin/order/invoice/index'));
    assert.ok(invRoute.linkedApis.includes('/admin/order/invoice/multi'));
    assert.ok(invRoute.linkedApis.includes('/admin/order/invoice/export'));
    assert.ok(invRoute.linkedApis.includes('/admin/order/invoice/stats'));
    assert.equal(invRoute.linkedApis.some((a) => /commented|store\/index/i.test(a)), false);
    assert.ok(invRoute.linkedBackendFiles.includes('application/admin/controller/order/Invoice.php'));

    // View add.html stays scoped (no full backend JS API dump)
    const addRoute = cm.routes['/admin/order/invoice/add'];
    assert.ok(addRoute);
    assert.equal(addRoute.frontendFile, 'application/admin/view/order/invoice/add.html');
    assert.deepEqual(addRoute.linkedApis, ['/admin/order/invoice/add']);
    assert.ok(addRoute.linkedBackendFiles.includes('application/admin/controller/order/Invoice.php'));

    // JS without owning index.html gets fallback route
    assert.equal(cm.routes['/admin/addon']?.frontendFile, 'public/assets/js/backend/addon.js');

    // CamelCase controller + snake view + compact JS + inherited Backend actions
    const applyRoute = cm.routes['/admin/user_apply_item'];
    assert.ok(applyRoute);
    assert.equal(applyRoute.frontendFile, 'application/admin/view/user_apply_item/index.html');
    assert.ok(applyRoute.linkedBackendFiles.includes('application/admin/controller/UserApplyItem.php'));

    // Service chains populated cleanly for both routed admin controllers and backend-only API controllers
    assert.ok(cm.serviceChains.length >= 2);
    const invChain = cm.serviceChains.find((c) => c.controllerFile === 'application/admin/controller/order/Invoice.php' && c.apiPath === '/admin/order/invoice/index');
    assert.ok(invChain, 'Expected serviceChain for InvoiceController');
    assert.equal(invChain.viewFile, 'application/admin/view/order/invoice/index.html');
    assert.equal(invChain.frontendApiFile, 'public/assets/js/backend/order/invoice.js');
    assert.ok(invChain.serviceFiles.includes('application/admin/service/OrderService.php'));
    assert.ok(invChain.mapperFiles.includes('application/common/model/Invoice.php'));
    assert.ok(invChain.mapperFiles.includes('application/admin/model/order/Item.php'));
    assert.ok(invChain.mapperFiles.includes('application/common/model/AuditLog.php'));
    assert.ok(invChain.dbTables.includes('app_invoice'));
    assert.ok(invChain.dbTables.includes('custom_order_items'));
    assert.ok(invChain.dbTables.includes('app_audit_log'));
    assert.ok(invChain.dbTables.includes('app_payment_log'));
    assert.ok(invChain.dbTables.includes('raw_stats_snapshot'));

    const applyChain = cm.serviceChains.find((c) => c.controllerFile === 'application/admin/controller/UserApplyItem.php');
    assert.ok(applyChain?.dbTables.includes('app_dynamic_unmodeled'));

    const apiOnlyChain = cm.serviceChains.find((c) => c.controllerFile === 'application/api/controller/PublicReport.php');
    assert.ok(apiOnlyChain, 'Expected representative chain for backend-only PHP API controller');
    assert.equal(apiOnlyChain.viewFile, null);
    assert.ok(apiOnlyChain.serviceFiles.includes('application/admin/service/OrderService.php'));
    assert.ok(apiOnlyChain.dbTables.includes('app_audit_log'));
    assert.ok(apiOnlyChain.dbTables.includes('raw_report_ledger'));

    const mdText = fs.readFileSync(out.systemMapMdPath, 'utf8');
    assert.ok(mdText.includes('View(`application/admin/view/order/invoice/index.html`)'));

    // Non-PHP chains delegate cleanly to Java chain resolver without alteration
    const sentinel = { controllerFile: 'OrderController.java', services: ['OrderServiceImpl.java'], mappers: [], tables: ['t_order'], crossServiceTargets: [] };
    const combined = buildCombinedDbChainIndex(
      { resolveChainForBackendFile: () => sentinel, resolveTablesForBackendFile: () => sentinel.tables },
      { 'a.php': extractPhpFileMeta('a.php', '<?php class A {}') },
      [],
      'app_'
    );
    assert.deepEqual(combined.resolveChainForBackendFile('OrderController.java'), sentinel);
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test('Untracked qa/ hygiene avoids false infra-guard while tracked qa/ edits remain fail-closed', async () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-untracked-qa-'));
  try {
    writeFile(
      path.join(repoDir, 'application', 'api', 'controller', 'Order.php'),
      `<?php
namespace app\\api\\controller;
class Order {
  public function list() { return []; }
}
`
    );
    writeFile(path.join(repoDir, 'application', 'api', 'controller', 'Catalog.php'), '<?php class Catalog {}');

    git(repoDir, ['init', '-b', 'main']);
    git(repoDir, ['config', 'user.email', 'dev@example.com']);
    git(repoDir, ['config', 'user.name', 'Dev']);
    git(repoDir, ['add', '-A']);
    git(repoDir, ['commit', '-m', 'chore: initial']);

    writeFile(
      path.join(repoDir, 'application', 'api', 'controller', 'Order.php'),
      `<?php
namespace app\\api\\controller;
class Order {
  public function list() { return ['v' => 2]; }
}
`
    );
    git(repoDir, ['add', '-A']);
    git(repoDir, ['commit', '-m', 'feat: update order']);

    const qaDir = path.join(repoDir, 'qa');
    await runInit({ target: repoDir, skipInstall: true, lang: 'en', json: true });
    writeFile(
      path.join(qaDir, 'tests', 'e2e', 'order.spec.ts'),
      `import { test, expect } from '../fixtures/base';
test('order list', async ({ page }) => { await expect(page).toHaveTitle(/.+/); });
`
    );
    writeFile(
      path.join(qaDir, 'tests', 'e2e', 'catalog.spec.ts'),
      `import { test, expect } from '../fixtures/base';
test('catalog list', async ({ page }) => { await expect(page).toHaveTitle(/.+/); });
`
    );
    writeFile(
      path.join(qaDir, 'impact-map.json'),
      JSON.stringify({
        rules: [
          { match: ['application/api/controller/Order.php'], specs: ['tests/e2e/order.spec.ts'] },
          { match: ['application/api/controller/Catalog.php'], specs: ['tests/e2e/catalog.spec.ts'] },
        ],
      }, null, 2)
    );

    // 1. Freshly initialized UNTRACKED qa/ -> must NOT trip static-infra-pattern on qa/aitest.config.json
    const untrackedImpact = await computeImpact(repoDir, { base: 'HEAD~1' });
    assert.equal(untrackedImpact.mode, 'targeted', `Expected targeted impact, got ${untrackedImpact.reason}`);
    assert.deepEqual(untrackedImpact.specs, ['tests/e2e/order.spec.ts']);

    // 2. Once qa/ IS tracked in Git, editing qa/aitest.config.json MUST still trigger fail-closed full suite
    git(repoDir, ['add', 'qa']);
    git(repoDir, ['commit', '-m', 'chore: track qa']);
    const cfgPath = path.join(qaDir, 'aitest.config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    cfg.maxFlaky = 0;
    writeFile(cfgPath, JSON.stringify(cfg, null, 2));

    const trackedCfgImpact = await computeImpact(repoDir, { base: 'HEAD' });
    assert.equal(trackedCfgImpact.mode, 'full');
    assert.equal(trackedCfgImpact.graphEngine?.fallbackReason, 'static-infra-pattern');
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});
