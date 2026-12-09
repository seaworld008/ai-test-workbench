import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  assessMapFreshness,
  collectRepoRevisions,
  syncLivingCodeMap,
} from '../../src/app/index.mjs';
import { runInit } from '../../src/init.mjs';
import { readMcpResource } from '../../src/mcp/resources.mjs';

function git(cwd, args) {
  return execFileSync('git', ['-c', 'core.quotePath=off', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
  });
}

function writeFile(root, rel, text) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, 'utf8');
}

function createSampleRepo(tmp, dirName = 'sample-app') {
  const repo = path.join(tmp, dirName);
  writeFile(repo, 'pom.xml', '<project><artifactId>sample-app</artifactId></project>\n');
  writeFile(
    repo,
    'src/main/java/com/ex/demo/OrderController.java',
    `package com.ex.demo;
@RestController
@RequestMapping("/demo/order")
public class OrderController {
  @GetMapping("/list")
  public String listOrders() {
    return "ok";
  }
}
`
  );
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 'qa@example.test']);
  git(repo, ['config', 'user.name', 'QA Fixture']);
  git(repo, ['config', 'core.autocrlf', 'false']);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', 'init']);
  return repo;
}

test('A1 freshness: default <repo>/qa layout stays fresh for untracked and committed qa/, detects same-count edits, and fails closed on null fingerprint', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-a1-freshness-'));
  try {
    const repo = createSampleRepo(tmp);
    await runInit({ target: repo, skipInstall: true, skipBrowser: true, lang: 'en', json: true });
    const qaDir = path.join(repo, 'qa');

    // 1. Default <repo>/qa layout with qa/ untracked
    const r1 = await syncLivingCodeMap(qaDir, { repos: [repo], lang: 'en' });
    assert.equal(r1.freshness.status, 'fresh', `Expected fresh after initial map, got ${JSON.stringify(r1.freshness)}`);

    const r1Blast = await syncLivingCodeMap(qaDir, { blast: 'OrderController.java' });
    assert.equal(r1Blast.unchanged, true);
    assert.equal(r1Blast.freshness.status, 'fresh', `Expected fresh on fast-path blast with untracked qa/, got ${JSON.stringify(r1Blast.freshness)}`);

    const mcpSummary = JSON.parse(
      readMcpResource(`aitest://project/${encodeURIComponent(repo)}/graph-summary`, { workspaceRoots: [tmp] }).contents[0].text
    );
    assert.equal(mcpSummary.freshness.status, 'fresh', `Expected MCP graph-summary fresh, got ${JSON.stringify(mcpSummary.freshness)}`);

    // 2. Commit qa/, rewrite map artifacts with --force, then blast -> still fresh
    git(repo, ['add', 'qa']);
    git(repo, ['commit', '-qm', 'add qa workspace']);

    const r2Force = await syncLivingCodeMap(qaDir, { repos: [repo], force: true, lang: 'en' });
    assert.equal(r2Force.freshness.status, 'fresh', `Expected fresh after force map with committed qa/, got ${JSON.stringify(r2Force.freshness)}`);

    const r2Blast = await syncLivingCodeMap(qaDir, { blast: 'OrderController.java' });
    assert.equal(r2Blast.freshness.status, 'fresh', `Expected fresh on blast after committed qa/ rewrite, got ${JSON.stringify(r2Blast.freshness)}`);

    // 3. Edit a tracked source file -> stale, checkout -> fresh
    const ctrlRel = 'src/main/java/com/ex/demo/OrderController.java';
    const origCtrl = fs.readFileSync(path.join(repo, ctrlRel), 'utf8');
    writeFile(repo, ctrlRel, origCtrl.replace('return "ok";', 'return "v1";'));

    const r3Stale = await syncLivingCodeMap(qaDir, { blast: 'OrderController.java' });
    assert.equal(r3Stale.freshness.status, 'stale');
    assert.equal(r3Stale.freshness.staleRepos[0]?.reason, 'uncommitted-changes');

    git(repo, ['checkout', '--', ctrlRel]);
    const r3Restored = await syncLivingCodeMap(qaDir, { blast: 'OrderController.java' });
    assert.equal(r3Restored.freshness.status, 'fresh');

    // 4a. Same dirty-file count (tracked file) with different content -> stale
    writeFile(repo, ctrlRel, origCtrl.replace('return "ok";', 'return "v1";'));
    const r4aMap = await syncLivingCodeMap(qaDir, { repos: [repo], lang: 'en' });
    assert.equal(r4aMap.freshness.status, 'fresh');

    writeFile(repo, ctrlRel, origCtrl.replace('return "ok";', 'return "v2";'));
    const r4aBlast = await syncLivingCodeMap(qaDir, { blast: 'OrderController.java' });
    assert.equal(r4aBlast.freshness.status, 'stale', 'Editing the same dirty tracked file must invalidate freshness');
    assert.equal(r4aBlast.freshness.staleRepos[0]?.reason, 'uncommitted-changes');

    // 4b. Same dirty-file count (untracked file) with different content -> stale
    git(repo, ['checkout', '--', ctrlRel]);
    const helperRel = 'src/main/java/com/ex/demo/OrderHelper.java';
    writeFile(repo, helperRel, 'package com.ex.demo;\npublic class OrderHelper { String v = "a"; }\n');
    const r4bMap = await syncLivingCodeMap(qaDir, { repos: [repo], lang: 'en' });
    assert.equal(r4bMap.freshness.status, 'fresh');

    writeFile(repo, helperRel, 'package com.ex.demo;\npublic class OrderHelper { String v = "bb"; }\n');
    const r4bBlast = await syncLivingCodeMap(qaDir, { blast: 'OrderController.java' });
    assert.equal(r4bBlast.freshness.status, 'stale', 'Editing the same dirty untracked file must invalidate freshness');
    assert.equal(r4bBlast.freshness.staleRepos[0]?.reason, 'uncommitted-changes');

    // 5. Legacy evolution without dirtyFingerprint + explicit null fail-closed
    const legacyClean = { label: 'r', head: 'aaa', dirtyFiles: 0 };
    const legacyDirty = { label: 'r', head: 'aaa', dirtyFiles: 1 };
    const fpClean = { label: 'r', head: 'aaa', dirtyFiles: 0, dirtyFingerprint: 'fp-0' };
    const fpDirty = { label: 'r', head: 'aaa', dirtyFiles: 1, dirtyFingerprint: 'fp-1' };
    const fpNull = { label: 'r', head: 'aaa', dirtyFiles: 0, dirtyFingerprint: null };
    assert.equal(assessMapFreshness([legacyClean], [fpClean]).status, 'fresh');
    assert.equal(assessMapFreshness([legacyDirty], [fpDirty]).status, 'unknown');
    assert.equal(assessMapFreshness([fpClean], [fpNull]).status, 'unknown');
    assert.equal(assessMapFreshness([fpNull], [fpClean]).status, 'unknown');

    // Timeout / git failure -> dirtyFingerprint: null -> unknown
    const revsWithZeroTimeout = collectRepoRevisions([repo], { excludePaths: [qaDir], timeoutMs: 1 });
    assert.equal(revsWithZeroTimeout.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('A1 freshness: QA dir outside source repo keeps fresh/stale/fresh cycle', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-a1-extqa-'));
  try {
    const repo = createSampleRepo(tmp, 'ext-app');
    const host = path.join(tmp, 'external-qa-host');
    fs.mkdirSync(host, { recursive: true });
    fs.writeFileSync(path.join(host, 'package.json'), '{"name":"external-qa-host"}\n', 'utf8');
    await runInit({ target: host, skipInstall: true, skipBrowser: true, lang: 'en', json: true });
    const qaDir = path.join(host, 'qa');

    const r1 = await syncLivingCodeMap(qaDir, { repos: [repo], lang: 'en' });
    assert.equal(r1.freshness.status, 'fresh');
    const r1Blast = await syncLivingCodeMap(qaDir, { blast: 'OrderController.java' });
    assert.equal(r1Blast.freshness.status, 'fresh');

    const ctrlRel = 'src/main/java/com/ex/demo/OrderController.java';
    const orig = fs.readFileSync(path.join(repo, ctrlRel), 'utf8');
    writeFile(repo, ctrlRel, orig.replace('return "ok";', 'return "changed";'));
    const r2Stale = await syncLivingCodeMap(qaDir, { blast: 'OrderController.java' });
    assert.equal(r2Stale.freshness.status, 'stale');

    git(repo, ['checkout', '--', ctrlRel]);
    const r3Fresh = await syncLivingCodeMap(qaDir, { blast: 'OrderController.java' });
    assert.equal(r3Fresh.freshness.status, 'fresh');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
