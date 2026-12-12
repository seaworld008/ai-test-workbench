// @ts-check
import crypto from 'node:crypto';
import { verifyPayloadT1 } from './trust-hmac.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { resolveValidatedWorkspaceBaselineRef } from './baseline-ref.mjs';
import { compareChangesetAst, compareSpecSourcesAst } from './changeset-compare.mjs';
import {
  collectSnapshotBaselineChanges,
  inspectGitIgnoredQaBaseline,
  isExecutablePlaywrightSpecPath,
  parsePlaywrightProjectScopes,
} from './changeset-helpers.mjs';
import { getFileAtGitRef, isPathGitIgnored, listChangedFilesUnderDir, resolveGitRoot } from './git-utils.mjs';
import { analyzeSourceAst } from './parser.mjs';
import { isCoveredByWaiver, isProtectedDiffPath, loadAitestConfig, validateAssertFunctionNames } from './policy.mjs';
import { runRepoLevelDiffGuards } from './repo-guards.mjs';

export { compareChangesetAst, compareSpecSourcesAst, isExecutablePlaywrightSpecPath };

/**
 * Full-file + Git-diff Layer 3 Semantic Guard (`G-01..G-09`, `G116..G118`).
 * Compares FULL `git show <diffBase>:<file>` against live disk content across the entire changeset.
 * @param {string} qaDir
 * @param {string} diffBase
 * @param {{ acceptInitialScaffold?: boolean, activeWaivers?: Array<Record<string, any>>, tsCompiler?: any, baselineRef?: string | null, explicitBase?: boolean, requireDiff?: boolean, extraRules?: Array<Record<string, any>>, productRuleSpecs?: import('./project-rules.mjs').CompiledProjectRuleSpec[], trustContext?: import('./trust-context.mjs').TrustContext, env?: Record<string, string | undefined> }} [options]
 * @returns {{ ok: boolean, status: 'pass' | 'fail' | 'blocked' | 'skipped', findings: Array<Record<string, any>>, violations: string[] }}
 */
export function runGitDiffGuard(qaDir, diffBase, options = {}) {
  const gitRoot = resolveGitRoot(qaDir);
  if (!gitRoot) {
    return {
      ok: false,
      status: 'blocked',
      findings: [],
      violations: [`[Healer Diff Guard] Directory "${qaDir}" is not inside a Git repository; fail-closed.`],
    };
  }

  const cfg = loadAitestConfig(qaDir);
  const activeWaivers = options.activeWaivers || [];
  if (isPathGitIgnored(qaDir, gitRoot)) {
    const baseInfo = inspectGitIgnoredQaBaseline(qaDir, gitRoot);
    if (!baseInfo.hasTrackedFiles && baseInfo.snapshotFiles.length === 0) {
      return {
        ok: !options.requireDiff,
        status: options.requireDiff ? 'blocked' : 'skipped',
        findings: [],
        violations: options.requireDiff
          ? [
              '[Healer Diff Guard Blocked] QA directory is gitignored by ancestor repository; Layer 3 Semantic Diff requires tracked git history.',
            ]
          : [],
      };
    }
    if (!baseInfo.hasTrackedFiles && baseInfo.snapshotFiles.length > 0) {
      const snapChanges = collectSnapshotBaselineChanges(qaDir, baseInfo.snapshotFiles);
      const cmp = compareChangesetAst(snapChanges, {
        assertFunctionNames: cfg.assertFunctionNames,
        customMatchers: cfg.customMatchers || {},
        activeWaivers,
        qaDir,
        enforceProjectScopes: true,
        rulesConfig: cfg.rules || {},
        protectedGlobs: cfg.governance?.protected,
        replayAllowedUpstreamHosts: cfg.replayAllowedUpstreamHosts || [],
        extraRules: options.extraRules || [],
        ...('tsCompiler' in options ? { tsCompiler: options.tsCompiler } : {}),
      });
      return {
        ok: cmp.ok,
        status: cmp.blocked ? 'blocked' : cmp.ok ? 'pass' : 'fail',
        findings: cmp.findings,
        violations: cmp.violations,
      };
    }
  }

  const changedInfo = listChangedFilesUnderDir(gitRoot, diffBase, qaDir);
  if (!changedInfo.ok) {
    return {
      ok: false,
      status: 'blocked',
      findings: [],
      violations: [`[Healer Diff Guard] git diff "${diffBase}" failed: ${changedInfo.error}`],
    };
  }

  const violations = [...validateAssertFunctionNames(cfg.assertFunctionNames)];
  /** @type {Array<Record<string, any>>} */
  const findings = [];

  const baselineRes = resolveValidatedWorkspaceBaselineRef(qaDir, gitRoot, {
    explicitBase: Boolean(options.explicitBase),
    ...(options.baselineRef !== undefined ? { explicitBaselineRef: options.baselineRef } : {}),
    trustContext: options.trustContext,
    env: options.env || process.env,
  });
  if (baselineRes.blocked) {
    const msg = baselineRes.error || '[Baseline Tamper Blocked] Invalid .aitest/baseline-ref.';
    return {
      ok: false,
      status: 'blocked',
      findings: [{ code: 'AITEST-G101', severity: 'error', file: '.aitest/baseline-ref', message: msg }],
      violations: [msg],
    };
  }
  const validBaselineRef = baselineRes.ref;
  const projectScopes = parsePlaywrightProjectScopes(qaDir);

  const allChangedRelFromGitRoot = [
    ...changedInfo.changed.map((c) => ({ rel: c.path, status: c.status, oldRel: c.oldPath || c.path })),
    ...changedInfo.untracked.map((p) => ({ rel: p, status: 'U', oldRel: null })),
  ];

  const realQaDir = (() => {
    try {
      return typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(qaDir) : fs.realpathSync(qaDir);
    } catch {
      return path.resolve(qaDir);
    }
  })();

  /** @type {Array<{ filePath: string, baseSource: string, headSource: string, isBaselineNewSpec?: boolean, baselineTestTitles?: Set<string> | null }>} */
  const specChanges = [];

  /** @type {Record<string,string>} */
  let initial={};
  if (options.acceptInitialScaffold) {
    try {
      const {data,mac}=JSON.parse(fs.readFileSync(path.join(realQaDir,'.aitest/jobs/scaffold.json'),'utf8'));
      const binding=verifyPayloadT1('init.scaffold',data,mac,{qaDir,repoDir:path.dirname(qaDir),trustContext:options.trustContext});
      if (binding.verified && data.qa===realQaDir) initial=data.files;
    } catch { /* No valid initialization receipt: regular G101 rules apply. */ }
  }
  for (const item of allChangedRelFromGitRoot) {
    const absPath = path.join(gitRoot, item.rel);
    const relInsideQa = path.relative(realQaDir, absPath).replace(/\\/g, '/');
    if (
      /^(reports|playwright-report|test-results|knowledge|\.aitest\/runs|\.aitest\/heals|\.aitest\/jobs|node_modules)\//.test(
        relInsideQa
      )
    ) {
      continue;
    }

    /** @param {string} key */
    const canWaive = (key) => Boolean(isCoveredByWaiver({ file: relInsideQa, title: key }, activeWaivers, 'diff'));

    // G-08: Prevent hiding an executable spec by moving/renaming it outside active Playwright testMatch/testDir (`F44`, `F45`, `F55`)
    if (item.status.startsWith('R') && item.oldRel) {
      const oldRelInsideQa = path.relative(realQaDir, path.join(gitRoot, item.oldRel)).replace(/\\/g, '/');
      if (
        /^tests\/.*\.(?:spec|test)\.[jt]sx?$/i.test(oldRelInsideQa) &&
        !isExecutablePlaywrightSpecPath(qaDir, relInsideQa, projectScopes)
      ) {
        const msg = `${oldRelInsideQa}: spec renamed/moved outside executable tests directory to non-executable path "${relInsideQa}" (testMatch/testDir conservation violation).`;
        findings.push({ code: 'AITEST-G101', severity: 'error', file: relInsideQa, message: msg });
        violations.push(`[Healer Diff Guard][AITEST-G101] ${msg}`);
        continue;
      }
    }

    // Only unchanged, newly created scaffolding can have a factory baseline. No test specs.
    if (item.status==='U' && !item.oldRel && initial[relInsideQa] && (isProtectedDiffPath(relInsideQa) || relInsideQa==='tests/auth.setup.ts') &&
        fs.lstatSync(absPath,{throwIfNoEntry:false})?.isFile() && fs.realpathSync(absPath)===absPath &&
        crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex')===initial[relInsideQa]) continue;

    // 1. Check protected file path regardless of extension or non-ASCII parent path
    if (isProtectedDiffPath(relInsideQa, cfg.governance?.protected) && !canWaive('protected-file')) {
      const msg = `${relInsideQa}: modification to protected governance/config file is forbidden without human approval.`;
      findings.push({ code: 'AITEST-G101', severity: 'error', file: relInsideQa, message: msg });
      violations.push(`[Healer Diff Guard][AITEST-G101] ${msg}`);
      continue;
    }

    // 2. Collect TS/JS/MJS files for commit-level changeset AST comparison
    if (/\.(ts|tsx|js|jsx|mjs)$/i.test(relInsideQa)) {
      const baseSource =
        item.oldRel && item.status !== 'A' && item.status !== 'U'
          ? getFileAtGitRef(gitRoot, diffBase, item.oldRel) || ''
          : '';
      const headSource =
        fs.existsSync(absPath) && fs.statSync(absPath).isFile() ? fs.readFileSync(absPath, 'utf8') : '';

      let isBaselineNewSpec = false;
      /** @type {Set<string> | null} */
      let baselineTestTitles = null;
      if (validBaselineRef && /\.(?:spec|test)\.[jt]s$/i.test(relInsideQa)) {
        const baselineLookupRel = item.oldRel || item.rel;
        const baselineContent = getFileAtGitRef(gitRoot, validBaselineRef, baselineLookupRel);
        if (baselineContent === null) {
          isBaselineNewSpec = true;
        } else {
          const baseAstOpts = {
            assertFunctionNames: cfg.assertFunctionNames,
            customMatchers: cfg.customMatchers || {},
            qaDir,
            wrapInAsyncFn: false,
            ...('tsCompiler' in options ? { tsCompiler: options.tsCompiler } : {}),
          };
          const baselineSum = analyzeSourceAst(relInsideQa, baselineContent, baseAstOpts);
          if (baselineSum.usedAst && !baselineSum.compilerUnavailable) {
            baselineTestTitles = new Set((baselineSum.testBlocks || []).map((tb) => tb.title));
          }
        }
      }

      specChanges.push({
        filePath: relInsideQa,
        baseSource,
        headSource,
        isBaselineNewSpec,
        baselineTestTitles,
      });
    }
  }

  let blocked = false;
  if (specChanges.length > 0) {
    const cmp = compareChangesetAst(specChanges, {
      assertFunctionNames: cfg.assertFunctionNames,
      customMatchers: cfg.customMatchers || {},
      activeWaivers,
      qaDir,
      enforceProjectScopes: true,
      rulesConfig: cfg.rules || {},
      protectedGlobs: cfg.governance?.protected,
      replayAllowedUpstreamHosts: cfg.replayAllowedUpstreamHosts || [],
      extraRules: options.extraRules || [],
      ...('tsCompiler' in options ? { tsCompiler: options.tsCompiler } : {}),
    });
    if (cmp.blocked) blocked = true;
    findings.push(...cmp.findings);
    violations.push(...cmp.violations);
  }

  // Repository-wide Layer 3 guards: AITEST-G117 (Dieselgate), AITEST-G118 (Lockstep), and sealed project rules
  const repoGuards = runRepoLevelDiffGuards({
    gitRoot,
    realQaDir,
    qaDir,
    diffBase,
    cfg,
    activeWaivers,
    productRuleSpecs: options.productRuleSpecs || [],
    ...('tsCompiler' in options ? { tsCompiler: options.tsCompiler } : {}),
  });
  findings.push(...repoGuards.findings);
  violations.push(...repoGuards.violations);

  const unique = [...new Set(violations)];
  return {
    ok: !blocked && unique.length === 0,
    status: blocked ? 'blocked' : unique.length === 0 ? 'pass' : 'fail',
    findings,
    violations: unique,
  };
}
