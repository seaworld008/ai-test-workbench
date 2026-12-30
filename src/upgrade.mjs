// @ts-check
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveQaDirectory } from './agents.mjs';
import { readEngineManifestRecord } from './codemap/providers/engine-installer.mjs';
import { ENGINE_MANIFESTS } from './codemap/providers/engine-manifest.mjs';
import { buildCommandResult, emitCommandResult } from './core/outcome.mjs';
import { REPO_ROOT, SCHEMA_VERSIONS, WORKBENCH_VERSION } from './core/version.mjs';
import { GATE_KERNEL_VERSION, isProtectedDiffPath } from './kernel/gate-kernel.mjs';

const TEMPLATE_DIR = path.join(REPO_ROOT, 'templates', 'playwright-qa');

/**
 * Default scope (`kernel`): upgrades vendored verification kernel & audit runner only.
 * Optional scope (`all`): also upgrades scaffolded configs & fixture template (`tests/fixtures/base.ts`)
 * while NEVER touching user `tests/**` specs, `specs/**`, `.env`, `waivers.json`, or `.aitest/governance.lock`.
 */
const KERNEL_SCOPE_RELS = (/** @type {string} */ rel) =>
  rel.startsWith('support/') || rel === 'scripts/audit-results.mjs';

const ALL_UPGRADEABLE_RELS = (/** @type {string} */ rel) =>
  KERNEL_SCOPE_RELS(rel) ||
  rel === 'eslint.config.mjs' ||
  rel === 'playwright.config.ts' ||
  rel === 'tsconfig.json' ||
  rel === 'tests/fixtures/base.ts';

/**
 * @param {string} content
 * @returns {string}
 */
function sha256Normalized(content) {
  return `sha256:${crypto.createHash('sha256').update(content.replace(/\r\n/g, '\n'), 'utf8').digest('hex')}`;
}

/**
 * Deterministic Unicode code-unit comparator (locale-independent across OSes).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareCodeUnit(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Order-independent deep equality check on `{ [relPath]: sha256 }` manifest maps.
 * @param {Record<string, string> | null | undefined} a
 * @param {Record<string, string> | null | undefined} b
 * @returns {boolean}
 */
export function areManifestFileMapsEqual(a, b) {
  const left = a && typeof a === 'object' ? a : {};
  const right = b && typeof b === 'object' ? b : {};
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.prototype.hasOwnProperty.call(right, key) || left[key] !== right[key]) {
      return false;
    }
  }
  return true;
}

/**
 * @param {string} dir
 * @param {string} [base]
 * @param {string[]} [acc]
 * @returns {string[]}
 */
function walkTemplateFiles(dir, base = dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'playwright-report', 'test-results', 'reports', '.aitest', '.env'].includes(entry.name)) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTemplateFiles(full, base, acc);
    } else if (entry.isFile()) {
      const rel = path.relative(base, full).replace(/\\/g, '/');
      acc.push(rel === 'gitignore' ? '.gitignore' : rel);
    }
  }
  return acc.sort(compareCodeUnit);
}

/**
 * Writes `.aitest/template-manifest.json` recording per-file SHA-256 hashes of scaffolded template files.
 * Preserves the existing manifest untouched (including `updatedAt`) when file hashes have not changed.
 * @param {string} qaDir
 * @param {string[]} [managedRels]
 * @returns {{ manifestPath: string, manifest: { schemaVersion: number, workbenchVersion: string, gateKernelVersion: string, updatedAt: string, files: Record<string, string> }, unchanged?: boolean }}
 */
export function writeTemplateManifest(qaDir, managedRels) {
  const rels =
    Array.isArray(managedRels) && managedRels.length > 0
      ? [...managedRels].sort(compareCodeUnit)
      : walkTemplateFiles(TEMPLATE_DIR).filter((rel) => KERNEL_SCOPE_RELS(rel) || ALL_UPGRADEABLE_RELS(rel));

  /** @type {Record<string, string>} */
  const files = {};
  for (const rel of rels) {
    const full = path.join(qaDir, ...rel.split('/'));
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      files[rel] = sha256Normalized(fs.readFileSync(full, 'utf8'));
    }
  }

  const manifestPath = path.join(qaDir, '.aitest', 'template-manifest.json');
  const existing = readTemplateManifest(qaDir);
  if (existing && areManifestFileMapsEqual(existing.files, files)) {
    return {
      manifestPath,
      manifest: /** @type {{ schemaVersion: number, workbenchVersion: string, gateKernelVersion: string, updatedAt: string, files: Record<string, string> }} */ (
        existing
      ),
      unchanged: true,
    };
  }

  const manifest = {
    schemaVersion: SCHEMA_VERSIONS.templateManifest,
    workbenchVersion: WORKBENCH_VERSION,
    gateKernelVersion: GATE_KERNEL_VERSION,
    updatedAt: new Date().toISOString(),
    files,
  };

  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return { manifestPath, manifest, unchanged: false };
}

/**
 * Reads an existing `.aitest/template-manifest.json` if present and valid.
 * @param {string} qaDir
 * @returns {{ schemaVersion?: number, workbenchVersion?: string, gateKernelVersion?: string, files?: Record<string, string> } | null}
 */
export function readTemplateManifest(qaDir) {
  const manifestPath = path.join(qaDir, '.aitest', 'template-manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const parsed = /** @type {Record<string, unknown>} */ (JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
    if (!parsed || typeof parsed !== 'object') return null;
    return /** @type {{ schemaVersion?: number, workbenchVersion?: string, gateKernelVersion?: string, files?: Record<string, string> }} */ (
      parsed
    );
  } catch {
    return null;
  }
}

/**
 * Inspects `.aitest/engine-manifest.json` against pinned `ENGINE_MANIFESTS` without mutating
 * disk or auto-resigning `.aitest/governance.lock`.
 * @param {string} qaDir
 */
export function inspectEngineUpgrades(qaDir) {
  const manifestRecord = readEngineManifestRecord(qaDir);
  const manifestPath = path.join(qaDir, '.aitest', 'engine-manifest.json');
  const manifestPresent = fs.existsSync(manifestPath);
  const engines = Object.values(ENGINE_MANIFESTS).map((spec) => {
    const rec = manifestRecord && manifestRecord.engine === spec.id ? manifestRecord : null;
    const installedVersion = rec?.installedVersion ? String(rec.installedVersion) : null;
    const status = !rec
      ? 'NOT_INSTALLED'
      : installedVersion === spec.pinnedVersion
        ? 'UP_TO_DATE'
        : 'OUTDATED';
    return {
      engine: spec.id,
      pinnedVersion: spec.pinnedVersion,
      installedVersion,
      status,
      binaryPath: rec?.binaryPath || null,
      binarySha256: rec?.binarySha256 || null,
      manifestPresent,
      upgradeCommand: `npx ai-test-workbench@${WORKBENCH_VERSION} mcp install-engine --engine ${spec.id} --target "${path.dirname(qaDir)}"`,
    };
  });
  return { manifestPath, manifestPresent, engines };
}

/**
 * Performs a 3-way hash-safe upgrade of vendored kernel/template files inside `<repo>/qa`,
 * or inspects pinned sidecar graph engine versions (`scope: 'engines'` / `'all'`).
 * - Unmodified files matching the recorded manifest hash are updated in place.
 * - Customized files differing from both manifest and incoming template are NEVER overwritten unless `force: true`;
 *   instead incoming contents are written to `<file>.aitest-new`.
 * - Never auto-approves `.aitest/governance.lock`: surfaces `requiresGovernanceApprove: true` when protected files change.
 * @param {string} qaDir
 * @param {{ dryRun?: boolean, force?: boolean, scope?: 'kernel' | 'all' | 'engines' }} [options]
 */
export function upgradeQaWorkspace(qaDir, options = {}) {
  const dryRun = Boolean(options.dryRun);
  const force = Boolean(options.force);
  const scope = options.scope === 'all' ? 'all' : options.scope === 'engines' ? 'engines' : 'kernel';

  if (scope === 'engines') {
    const engInfo = inspectEngineUpgrades(qaDir);
    /** @type {Array<{ action: 'CREATE' | 'UPDATE' | 'UP_TO_DATE' | 'CONFLICT' | 'REMOVE_STALE' | 'KEEP_STALE_CUSTOM', file: string, sidecar?: string }>} */
    const engineActions = engInfo.engines.map((e) => ({
      action: e.status === 'UP_TO_DATE' ? 'UP_TO_DATE' : 'UPDATE',
      file: `.aitest/engine-manifest.json (${e.engine}: ${e.installedVersion || 'not-installed'} -> ${e.pinnedVersion})`,
    }));
    return {
      ok: true,
      dryRun,
      scope: /** @type {'engines'} */ ('engines'),
      qaDir,
      fromVersion: engInfo.engines[0]?.installedVersion || 'not-installed',
      toVersion: engInfo.engines[0]?.pinnedVersion || WORKBENCH_VERSION,
      changedCount: 0,
      conflictCount: 0,
      requiresGovernanceApprove: false,
      manifestPath: engInfo.manifestPath,
      actions: engineActions,
      engines: engInfo.engines,
    };
  }

  const scopeFilter = scope === 'all' ? ALL_UPGRADEABLE_RELS : KERNEL_SCOPE_RELS;

  const prevManifest = readTemplateManifest(qaDir);
  const prevFiles = prevManifest?.files || {};
  const templateRels = walkTemplateFiles(TEMPLATE_DIR).filter(scopeFilter);
  const templateRelSet = new Set(templateRels);

  /** @type {Array<{ action: 'CREATE' | 'UPDATE' | 'UP_TO_DATE' | 'CONFLICT' | 'REMOVE_STALE' | 'KEEP_STALE_CUSTOM', file: string, sidecar?: string }>} */
  const actions = [];
  /** @type {Record<string, string>} */
  const nextManifestFiles = { ...prevFiles };
  let protectedChanged = false;

  for (const rel of templateRels) {
    const srcPath = path.join(TEMPLATE_DIR, ...(rel === '.gitignore' ? ['gitignore'] : rel.split('/')));
    const dstPath = path.join(qaDir, ...rel.split('/'));
    const incomingContent = fs.readFileSync(srcPath, 'utf8');
    const incomingHash = sha256Normalized(incomingContent);

    if (!fs.existsSync(dstPath)) {
      actions.push({ action: 'CREATE', file: rel });
      if (isProtectedDiffPath(rel)) protectedChanged = true;
      if (!dryRun) {
        fs.mkdirSync(path.dirname(dstPath), { recursive: true });
        fs.writeFileSync(dstPath, incomingContent, 'utf8');
      }
      nextManifestFiles[rel] = incomingHash;
      continue;
    }

    const currentContent = fs.readFileSync(dstPath, 'utf8');
    const currentHash = sha256Normalized(currentContent);

    if (currentHash === incomingHash) {
      actions.push({ action: 'UP_TO_DATE', file: rel });
      nextManifestFiles[rel] = incomingHash;
      continue;
    }

    const prevHash = prevFiles[rel];
    const isAutoGeneratedVendor =
      rel.startsWith('support/') && currentContent.includes('@generated by scripts/sync-template-vendor.mjs');
    const unmodifiedSinceInstall = Boolean(prevHash && prevHash === currentHash);

    if (force || unmodifiedSinceInstall || (!prevManifest && isAutoGeneratedVendor)) {
      actions.push({ action: 'UPDATE', file: rel });
      if (isProtectedDiffPath(rel)) protectedChanged = true;
      if (!dryRun) {
        fs.mkdirSync(path.dirname(dstPath), { recursive: true });
        fs.writeFileSync(dstPath, incomingContent, 'utf8');
      }
      nextManifestFiles[rel] = incomingHash;
    } else {
      const sidecarRel = `${rel}.aitest-new`;
      actions.push({ action: 'CONFLICT', file: rel, sidecar: sidecarRel });
      if (!dryRun) {
        const sidecarPath = path.join(qaDir, ...sidecarRel.split('/'));
        fs.mkdirSync(path.dirname(sidecarPath), { recursive: true });
        fs.writeFileSync(sidecarPath, incomingContent, 'utf8');
      }
    }
  }

  // Clean up stale vendored support/* files that existed in previous manifest and were removed upstream
  for (const [oldRel, oldHash] of Object.entries(prevFiles)) {
    if (!oldRel.startsWith('support/') || templateRelSet.has(oldRel)) continue;
    const oldPath = path.join(qaDir, ...oldRel.split('/'));
    if (!fs.existsSync(oldPath)) {
      delete nextManifestFiles[oldRel];
      continue;
    }
    const curHash = sha256Normalized(fs.readFileSync(oldPath, 'utf8'));
    if (force || curHash === oldHash) {
      actions.push({ action: 'REMOVE_STALE', file: oldRel });
      if (isProtectedDiffPath(oldRel)) protectedChanged = true;
      if (!dryRun) {
        fs.rmSync(oldPath, { force: true });
      }
      delete nextManifestFiles[oldRel];
    } else {
      actions.push({ action: 'KEEP_STALE_CUSTOM', file: oldRel });
    }
  }

  const manifestPath = path.join(qaDir, '.aitest', 'template-manifest.json');
  const sortedNextFiles = Object.fromEntries(
    Object.entries(nextManifestFiles).sort(([a], [b]) => compareCodeUnit(a, b))
  );
  const nextManifest = {
    schemaVersion: SCHEMA_VERSIONS.templateManifest,
    workbenchVersion: WORKBENCH_VERSION,
    gateKernelVersion: GATE_KERNEL_VERSION,
    updatedAt: new Date().toISOString(),
    files: sortedNextFiles,
  };

  const conflicts = actions.filter((a) => a.action === 'CONFLICT');
  const changedCount = actions.filter((a) => ['CREATE', 'UPDATE', 'REMOVE_STALE'].includes(a.action)).length;

  const manifestUnchanged =
    Boolean(prevManifest) &&
    changedCount === 0 &&
    conflicts.length === 0 &&
    areManifestFileMapsEqual(prevFiles, sortedNextFiles);

  if (!dryRun && !manifestUnchanged) {
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify(nextManifest, null, 2) + '\n', 'utf8');
  }

  const enginesSummary = scope === 'all' ? inspectEngineUpgrades(qaDir).engines : undefined;

  return {
    ok: conflicts.length === 0,
    dryRun,
    scope,
    qaDir,
    fromVersion: prevManifest?.gateKernelVersion || prevManifest?.workbenchVersion || 'legacy',
    toVersion: WORKBENCH_VERSION,
    changedCount,
    conflictCount: conflicts.length,
    requiresGovernanceApprove: protectedChanged,
    manifestPath,
    actions,
    ...(enginesSummary ? { engines: enginesSummary } : {}),
  };
}

/**
 * CLI handler for `aitw upgrade`.
 * @param {{ lang?: 'zh' | 'en', target?: string, qaDir?: string, dryRun?: boolean, force?: boolean, scope?: string, json?: boolean }} [options]
 * @returns {Promise<number>}
 */
export async function runUpgradeCommand(options = {}) {
  const lang = options.lang === 'zh' ? 'zh' : 'en';
  const asJson = Boolean(options.json);
  /** @param {number} exitCode @param {string} msg */
  const failUpgrade = (exitCode, msg) => {
    if (!asJson) console.error(msg);
    return emitCommandResult(
      buildCommandResult({
        tool: 'upgrade',
        outcome: exitCode === 64 ? 'usage' : exitCode === 2 ? 'blocked' : 'fail',
        ok: false,
        exitCode,
        summary: msg,
        data: { error: msg },
      }),
      { asJson }
    );
  };
  const target = options.target ? path.resolve(options.target) : null;
  if (!target) {
    return failUpgrade(
      1,
      lang === 'zh' ? '缺少必填参数 --target <业务仓库或QA目录路径>' : 'Missing required --target <repo-or-qa-path>'
    );
  }

  const qaDir = resolveQaDirectory(target, options.qaDir);
  if (!qaDir) {
    return failUpgrade(1, lang === 'zh' ? `未在 ${target} 找到 QA 目录` : `QA directory not found at ${target}`);
  }

  const scope = options.scope === 'all' ? 'all' : options.scope === 'engines' ? 'engines' : 'kernel';
  const res = upgradeQaWorkspace(qaDir, {
    dryRun: Boolean(options.dryRun),
    force: Boolean(options.force),
    scope,
  });

  const exitCode = res.ok ? 0 : 1;
  const zh = lang === 'zh';
  const inspect = res.scope === 'engines';
  const appliedCount = res.dryRun || inspect ? 0 : res.changedCount;
  const version = `(${res.scope} ${res.fromVersion} -> ${res.toVersion})`;
  const summary = inspect
    ? (zh ? '引擎版本检查，未安装或更改引擎' : 'Engine inspection only, no engine installed or changed')
    : res.dryRun
      ? (zh ? `升级预览，计划变更 ${res.changedCount} 项，冲突 ${res.conflictCount} 项，未写入文件`
        : `Upgrade preview, ${res.changedCount} planned changes, ${res.conflictCount} conflicts, no files written`)
      : !res.ok
        ? (zh ? `已应用 ${appliedCount} 项，冲突 ${res.conflictCount} 项。请检查 *.aitest-new`
          : `Applied ${appliedCount} changes with ${res.conflictCount} conflicts. Inspect *.aitest-new`)
        : appliedCount ? (zh ? '已升级 QA 工作区' : 'Upgraded QA workspace')
          : (zh ? '没有需要升级的模板文件' : 'No template files need updating');
  if (!asJson) {
    console.log(`\n${summary} ${version}${res.dryRun ? ' [DRY-RUN]' : ''}`);
    console.log(`QA Dir: ${res.qaDir}`);
    for (const act of res.actions) {
      console.log(`  [${act.action}] ${act.file}${act.sidecar ? ` -> ${act.sidecar}` : ''}`);
    }
    if (res.requiresGovernanceApprove && res.dryRun) {
      console.log(zh ? '实际应用后需由维护者审批治理锁。' : 'Governance approval will be required after applying the changes.');
    } else if (res.requiresGovernanceApprove) {
      console.log(
        zh
          ? `\n[NEXT] 受保护的内核文件已变更，请由维护者在终端审批治理锁。\n  npx ai-test-workbench@${WORKBENCH_VERSION} governance approve --target "${target}" --by <你的姓名> --reason "upgrade kernel to v${WORKBENCH_VERSION}"`
          : `\n[NEXT] Protected kernel files changed. A maintainer must approve the governance lock in a terminal.\n  npx ai-test-workbench@${WORKBENCH_VERSION} governance approve --target "${target}" --by <your-name> --reason "upgrade kernel to v${WORKBENCH_VERSION}"`
      );
    }
    console.log('');
  }
  return emitCommandResult(
    buildCommandResult({
      tool: 'upgrade',
      outcome: res.ok ? 'pass' : 'fail',
      ok: res.ok,
      exitCode,
      summary: `${summary} ${version}`,
      data: { ...res, appliedCount },
    }),
    { asJson: Boolean(options.json) }
  );
}
