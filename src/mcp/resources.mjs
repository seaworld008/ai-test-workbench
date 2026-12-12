// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { resolveQaDirectory } from '../agents.mjs';
import { MCP_PILLARS, MCP_PILLAR_LABELS, MCP_PRESETS, MCP_PROFILES } from '../mcp-hub/catalog.mjs';
import { assessMapFreshness, collectRepoRevisions } from '../codemap/evolution.mjs';
import { redactSecrets } from '../core/redact.mjs';
import { REPO_ROOT } from '../core/version.mjs';
import { buildPromptMessages, getMcpPromptDefinitions } from './prompts.mjs';
import { getEffectiveAllowedRoots, isPathWithinRoot, isTargetWithinAllowedRoots } from './security.mjs';

export { buildPromptMessages, getMcpPromptDefinitions };

/** @param {string | null} [defaultTarget] */
export function getMcpResourceDefinitions(defaultTarget = null) {
  const resources = [
    {
      uri: 'aitest://docs/quickstart',
      name: 'AI Agent Quickstart & MCP Config Guide',
      description: 'First-time AI Agent copy-paste prompts and client setup examples (Chinese default).',
      mimeType: 'text/markdown',
    },
    {
      uri: 'aitest://skill/ai-test-workbench',
      name: 'AI Test Workbench Agent Skill',
      description: 'Core workflow rules, 4-layer anti-fake-green iron rules, and prompt-injection boundaries.',
      mimeType: 'text/markdown',
    },
    {
      uri: 'aitest://mcp/presets',
      name: '8-Pillar System MCP Catalog (Pinned & Risk-Graded)',
      description: 'Available version-pinned MCP presets and risk levels across orchestrator, browser, code-intelligence, observability, DB, cache, perf, and OpenAPI.',
      mimeType: 'application/json',
    },
  ];

  if (defaultTarget) {
    resources.push(
      { uri: 'aitest://current/system-map', name: 'Current Living System Knowledge Map', description: `Living Code & System Map Markdown for bound target (${defaultTarget}).`, mimeType: 'text/markdown' },
      { uri: 'aitest://current/code-map', name: 'Current Living Code Map JSON (v4/v5)', description: `Structured code-map.json for bound target (${defaultTarget}).`, mimeType: 'application/json' },
      { uri: 'aitest://current/graph-summary', name: 'Current CodeMap & Graph Impact Summary (JSON)', description: `Compact summary of knowledge/code-map.json, graph-impact-index.json & data-atlas.json for bound target (${defaultTarget}).`, mimeType: 'application/json' },
      { uri: 'aitest://current/data-atlas', name: 'Current Living Data & Semantic Atlas (Markdown)', description: `Living Data Atlas Markdown (tables, roles, enums, caveats, semantic metrics) for bound target (${defaultTarget}).`, mimeType: 'text/markdown' },
      { uri: 'aitest://current/data-atlas-json', name: 'Current Living Data & Semantic Atlas (JSON)', description: `Structured data-atlas.json for bound target (${defaultTarget}).`, mimeType: 'application/json' },
      { uri: 'aitest://current/onboarding', name: 'Current Start-Here Onboarding Brief', description: `One-page ONBOARDING.md (systems, core modules, P0 features, data entities, how to ask/blast) for bound target (${defaultTarget}).`, mimeType: 'text/markdown' },
      { uri: 'aitest://current/feature-map', name: 'Current Business Feature Map (Markdown)', description: `FEATURE_MAP.md (feature modules, P0-P3 criticality, coverage, regression queue) for bound target (${defaultTarget}).`, mimeType: 'text/markdown' },
      { uri: 'aitest://current/feature-map-json', name: 'Current Business Feature Map (JSON)', description: `Structured feature-map.json for bound target (${defaultTarget}).`, mimeType: 'application/json' },
      { uri: 'aitest://current/metrics-cookbook', name: 'Current Operations Metrics Cookbook (Markdown)', description: `METRICS_COOKBOOK.md read-only SQL recipes (tenants, users, orders, revenue, activity) for bound target (${defaultTarget}).`, mimeType: 'text/markdown' },
      { uri: 'aitest://current/metrics-cookbook-json', name: 'Current Operations Metrics Cookbook (JSON)', description: `Structured metrics-cookbook.json for bound target (${defaultTarget}).`, mimeType: 'application/json' },
      { uri: 'aitest://current/map-changelog', name: 'Current Map Evolution Changelog', description: `MAP_CHANGELOG.md (source revisions, API/table/feature deltas between map syncs) for bound target (${defaultTarget}).`, mimeType: 'text/markdown' },
      { uri: 'aitest://current/system-overview', name: 'Current Zero-to-One System Overview', description: `Zero-to-one exploration atlas Markdown for bound target (${defaultTarget}).`, mimeType: 'text/markdown' },
      { uri: 'aitest://current/diagnostics', name: 'Current Failure Diagnostics Summary', description: `Redacted A/B/C/D diagnostics report for bound target (${defaultTarget}).`, mimeType: 'text/markdown' },
      { uri: 'aitest://current/perf-summary', name: 'Current Performance SLO Summary', description: `PerformanceObserver Web Vitals & API SLO summary for bound target (${defaultTarget}).`, mimeType: 'text/markdown' },
      { uri: 'aitest://current/verdict-summary', name: 'Current Change Verdict Summary', description: `Latest aitest_verify_change verdict Markdown for bound target (${defaultTarget}).`, mimeType: 'text/markdown' },
      { uri: 'aitest://current/parity-summary', name: 'Current Differential Parity Summary', description: `Latest aitest_parity differential oracle summary Markdown for bound target (${defaultTarget}).`, mimeType: 'text/markdown' },
      { uri: 'aitest://current/parity-report', name: 'Current Differential Parity Report (JSON)', description: `Latest aitest_parity structured JSON report for bound target (${defaultTarget}).`, mimeType: 'application/json' }
    );
  }

  return resources;
}

export function getMcpResourceTemplates() {
  return [
    {
      uriTemplate: 'aitest://project/{target}/system-map',
      name: 'Project Living System Map (Markdown)',
      description: 'Reads <repo>/qa/knowledge/SYSTEM_MAP.md for URL-encoded {target}.',
      mimeType: 'text/markdown',
    },
    {
      uriTemplate: 'aitest://project/{target}/code-map',
      name: 'Project Living Code Map (JSON)',
      description: 'Reads <repo>/qa/knowledge/code-map.json for URL-encoded {target}.',
      mimeType: 'application/json',
    },
    {
      uriTemplate: 'aitest://project/{target}/graph-summary',
      name: 'Project CodeMap & Graph Impact Summary (JSON)',
      description: 'Summarizes <repo>/qa/knowledge/code-map.json, graph-impact-index.json, and data-atlas.json for URL-encoded {target}.',
      mimeType: 'application/json',
    },
    {
      uriTemplate: 'aitest://project/{target}/data-atlas',
      name: 'Project Living Data & Semantic Atlas (Markdown)',
      description: 'Reads <repo>/qa/knowledge/DATA_ATLAS.md for URL-encoded {target}.',
      mimeType: 'text/markdown',
    },
    {
      uriTemplate: 'aitest://project/{target}/data-atlas-json',
      name: 'Project Living Data & Semantic Atlas (JSON)',
      description: 'Reads <repo>/qa/knowledge/data-atlas.json for URL-encoded {target}.',
      mimeType: 'application/json',
    },
    {
      uriTemplate: 'aitest://project/{target}/onboarding',
      name: 'Project Start-Here Onboarding Brief',
      description: 'Reads <repo>/qa/knowledge/ONBOARDING.md for URL-encoded {target}.',
      mimeType: 'text/markdown',
    },
    {
      uriTemplate: 'aitest://project/{target}/feature-map',
      name: 'Project Business Feature Map (Markdown)',
      description: 'Reads <repo>/qa/knowledge/FEATURE_MAP.md for URL-encoded {target}.',
      mimeType: 'text/markdown',
    },
    {
      uriTemplate: 'aitest://project/{target}/feature-map-json',
      name: 'Project Business Feature Map (JSON)',
      description: 'Reads <repo>/qa/knowledge/feature-map.json for URL-encoded {target}.',
      mimeType: 'application/json',
    },
    {
      uriTemplate: 'aitest://project/{target}/metrics-cookbook',
      name: 'Project Operations Metrics Cookbook (Markdown)',
      description: 'Reads <repo>/qa/knowledge/METRICS_COOKBOOK.md for URL-encoded {target}.',
      mimeType: 'text/markdown',
    },
    {
      uriTemplate: 'aitest://project/{target}/metrics-cookbook-json',
      name: 'Project Operations Metrics Cookbook (JSON)',
      description: 'Reads <repo>/qa/knowledge/metrics-cookbook.json for URL-encoded {target}.',
      mimeType: 'application/json',
    },
    {
      uriTemplate: 'aitest://project/{target}/map-changelog',
      name: 'Project Map Evolution Changelog',
      description: 'Reads <repo>/qa/knowledge/MAP_CHANGELOG.md for URL-encoded {target}.',
      mimeType: 'text/markdown',
    },
    {
      uriTemplate: 'aitest://project/{target}/system-overview',
      name: 'Project Zero-to-One System Overview',
      description: 'Reads <repo>/qa/specs/system-overview.md for URL-encoded {target}.',
      mimeType: 'text/markdown',
    },
    {
      uriTemplate: 'aitest://project/{target}/diagnostics',
      name: 'Project Redacted Diagnostics',
      description: 'Reads <repo>/qa/reports/ai-diagnostics.md for URL-encoded {target}.',
      mimeType: 'text/markdown',
    },
    {
      uriTemplate: 'aitest://project/{target}/perf-summary',
      name: 'Project Performance SLO Summary',
      description: 'Reads <repo>/qa/reports/perf-summary.md for URL-encoded {target}.',
      mimeType: 'text/markdown',
    },
    {
      uriTemplate: 'aitest://project/{target}/verdict-summary',
      name: 'Project Change Verdict Summary',
      description: 'Reads <repo>/qa/reports/verdict-summary.md for URL-encoded {target}.',
      mimeType: 'text/markdown',
    },
    {
      uriTemplate: 'aitest://project/{target}/parity-summary',
      name: 'Project Differential Parity Summary',
      description: 'Reads <repo>/qa/reports/parity-summary.md for URL-encoded {target}.',
      mimeType: 'text/markdown',
    },
    {
      uriTemplate: 'aitest://project/{target}/parity-report',
      name: 'Project Differential Parity Report (JSON)',
      description: 'Reads <repo>/qa/reports/parity-report.json for URL-encoded {target}.',
      mimeType: 'application/json',
    },
  ];
}

/**
 * Safely reads an MCP resource URI with malformed percent-encoding guard (`M-04`)
 * and strict workspace root boundary validation (`M-02`, `M-03`).
 * @param {string} uri
 * @param {Record<string, any>} [ctx]
 */
export function readMcpResource(uri, ctx = {}) {
  const defaultTarget = ctx.defaultTarget || null;

  if (uri === 'aitest://docs/quickstart') {
    const zhPath = path.join(REPO_ROOT, 'docs', 'ai-agent-quickstart.md');
    const enPath = path.join(REPO_ROOT, 'docs', 'ai-agent-quickstart.en.md');
    const targetPath = fs.existsSync(zhPath) ? zhPath : enPath;
    if (!fs.existsSync(targetPath)) return null;
    return { contents: [{ uri, mimeType: 'text/markdown', text: fs.readFileSync(targetPath, 'utf8') }] };
  }

  if (uri === 'aitest://skill/ai-test-workbench') {
    const skillPath = path.join(REPO_ROOT, 'skills', 'ai-test-workbench', 'SKILL.md');
    if (!fs.existsSync(skillPath)) return null;
    return { contents: [{ uri, mimeType: 'text/markdown', text: fs.readFileSync(skillPath, 'utf8') }] };
  }

  if (uri === 'aitest://mcp/presets') {
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify({ pillars: MCP_PILLARS, pillarLabels: MCP_PILLAR_LABELS, profiles: MCP_PROFILES, presets: MCP_PRESETS }, null, 2),
        },
      ],
    };
  }

  /** @type {Record<string, { rel: string, mime: string }>} */
  const artifactMapping = {
    'system-map': { rel: path.join('knowledge', 'SYSTEM_MAP.md'), mime: 'text/markdown' },
    'code-map': { rel: path.join('knowledge', 'code-map.json'), mime: 'application/json' },
    'graph-summary': { rel: path.join('knowledge', 'code-map.json'), mime: 'application/json' },
    'data-atlas': { rel: path.join('knowledge', 'DATA_ATLAS.md'), mime: 'text/markdown' },
    'data-atlas-json': { rel: path.join('knowledge', 'data-atlas.json'), mime: 'application/json' },
    onboarding: { rel: path.join('knowledge', 'ONBOARDING.md'), mime: 'text/markdown' },
    'feature-map': { rel: path.join('knowledge', 'FEATURE_MAP.md'), mime: 'text/markdown' },
    'feature-map-json': { rel: path.join('knowledge', 'feature-map.json'), mime: 'application/json' },
    'metrics-cookbook': { rel: path.join('knowledge', 'METRICS_COOKBOOK.md'), mime: 'text/markdown' },
    'metrics-cookbook-json': { rel: path.join('knowledge', 'metrics-cookbook.json'), mime: 'application/json' },
    'map-changelog': { rel: path.join('knowledge', 'MAP_CHANGELOG.md'), mime: 'text/markdown' },
    'system-overview': { rel: path.join('specs', 'system-overview.md'), mime: 'text/markdown' },
    diagnostics: { rel: path.join('reports', 'ai-diagnostics.md'), mime: 'text/markdown' },
    'perf-summary': { rel: path.join('reports', 'perf-summary.md'), mime: 'text/markdown' },
    'verdict-summary': { rel: path.join('reports', 'verdict-summary.md'), mime: 'text/markdown' },
    'parity-summary': { rel: path.join('reports', 'parity-summary.md'), mime: 'text/markdown' },
    'parity-report': { rel: path.join('reports', 'parity-report.json'), mime: 'application/json' },
  };

  let targetRoot = null;
  let artifactKey = null;

  const currentMatch = /^aitest:\/\/current\/([a-z-]+)$/.exec(uri);
  if (currentMatch) {
    targetRoot = defaultTarget;
    artifactKey = currentMatch[1];
  } else {
    const projectMatch = /^aitest:\/\/project\/([^/]+)\/([a-z-]+)$/.exec(uri);
    if (projectMatch) {
      try {
        targetRoot = decodeURIComponent(projectMatch[1]);
      } catch {
        return { invalidUri: true, error: `Malformed percent-encoding in resource URI: ${uri}` };
      }
      artifactKey = projectMatch[2];
    }
  }

  if (!artifactKey || !artifactMapping[artifactKey] || !targetRoot) {
    return null;
  }

  const allowedRoots = getEffectiveAllowedRoots(ctx);
  if (!isTargetWithinAllowedRoots(targetRoot, allowedRoots)) {
    return { blockedByBoundary: true };
  }

  const qaDir = resolveQaDirectory(path.resolve(targetRoot));
  const spec = artifactMapping[artifactKey];
  if (!qaDir) {
    return {
      contents: [
        {
          uri,
          mimeType: spec.mime,
          text:
            spec.mime === 'application/json'
              ? JSON.stringify({ exists: false, reason: `QA directory not initialized under ${targetRoot}` }, null, 2)
              : `> QA directory not initialized under \`${targetRoot}\`. Run \`aitest_init\` first.\n`,
        },
      ],
    };
  }

  if (!isPathWithinRoot(qaDir, targetRoot)) return { blockedByBoundary: true };

  if (artifactKey === 'graph-summary') {
    const cmPath = path.join(qaDir, 'knowledge', 'code-map.json');
    const idxPath = path.join(qaDir, 'knowledge', 'graph-impact-index.json');
    const daPath = path.join(qaDir, 'knowledge', 'data-atlas.json');
    /** @param {string} p */
    const loadJson = (p) => {
      if (!isPathWithinRoot(p, qaDir)) return { _parseError: true };
      if (!fs.existsSync(p)) return null;
      try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return { _parseError: true }; }
    };
    const objLen = (/** @type {unknown} */ v) => (Array.isArray(v) ? v.length : v && typeof v === 'object' ? Object.keys(v).length : 0);
    const cm = loadJson(cmPath);
    const gi = loadJson(idxPath);
    const da = loadJson(daPath);
    const auto = loadJson(path.join(qaDir,'knowledge','autonomy.json'));
    const fm = loadJson(path.join(qaDir, 'knowledge', 'feature-map.json'));
    const cb = loadJson(path.join(qaDir, 'knowledge', 'metrics-cookbook.json'));
    const evo = loadJson(path.join(qaDir, 'knowledge', 'map-evolution.json'));
    const mappedRevisions = Array.isArray(evo?.latestRevisions) ? evo.latestRevisions.filter(
      (/** @type {any} */ r) => typeof r?.path === 'string' && path.isAbsolute(r.path) && isTargetWithinAllowedRoots(r.path, allowedRoots)
    ) : [];
    const mappedPaths = mappedRevisions.map((/** @type {any} */ r) => r.path);
    const payload = !cm && !gi && !da
      ? { exists: false, expectedPaths: [cmPath, idxPath, daPath] }
      : {
          exists: true,
          codeMap: cm && !cm._parseError
            ? {
                present: true, schemaVersion: cm.schemaVersion ?? null, revision: cm.revision ?? null, updatedAt: cm.updatedAt ?? null,
                sourceReposCount: objLen(cm.meta?.sourceRepos), routesCount: objLen(cm.routes), apisCount: objLen(cm.apis),
                serviceChainsCount: objLen(cm.serviceChains), coverage: cm.coverage ?? null, graphEngine: cm.meta?.graphEngine ?? cm.graphEngine ?? null,
              }
            : { present: Boolean(cm), parseError: Boolean(cm?._parseError) },
          graphImpactIndex: gi && !gi._parseError
            ? {
                present: true, schemaVersion: gi.schemaVersion ?? null, generatedAt: gi.generatedAt ?? null,
                graphEngine: gi.graphEngine ?? gi.meta?.graphEngine ?? null,
                fileCount: gi.summary?.filesCount ?? objLen(gi.fileSymbols || gi.files),
                symbolCallerCount: gi.summary?.callerKeysCount ?? objLen(gi.symbolCallers),
                coverage: gi.coverage ?? gi.meta?.coverage ?? null,
              }
            : { present: Boolean(gi), parseError: Boolean(gi?._parseError) },
          dataAtlas: da && !da._parseError
            ? {
                present: true, schemaVersion: da.schemaVersion ?? null, generatedAt: da.generatedAt ?? null,
                summary: da.summary ?? null, schemaDrift: da.schemaDrift ?? null,
              }
            : { present: Boolean(da), parseError: Boolean(da?._parseError) },
          featureMap: fm && !fm._parseError
            ? {
                present: true, schemaVersion: fm.schemaVersion ?? null, generatedAt: fm.generatedAt ?? null, summary: fm.summary ?? null,
                topRegression: (fm.regressionQueue || []).slice(0, 10).map((/** @type {any} */ q) => ({ rank: q.rank, featureId: q.featureId, name: q.name, tier: q.tier, score: q.score, suggestedTest: q.suggestedTest })),
              }
            : { present: Boolean(fm), parseError: Boolean(fm?._parseError) },
          metricsCookbook: cb && !cb._parseError
            ? { present: true, schemaVersion: cb.schemaVersion ?? null, generatedAt: cb.generatedAt ?? null, summary: cb.summary ?? null, recipeIds: (cb.recipes || []).slice(0, 40).map((/** @type {any} */ r) => r.id) }
            : { present: Boolean(cb), parseError: Boolean(cb?._parseError) },
          autonomy: auto && !auto._parseError ? {runId:auto.runId,flows:Array.isArray(auto.flows)?auto.flows.length:0,
            coverageGaps:Array.isArray(auto.gaps)?auto.gaps.slice(0,15):[],lastChange:Array.isArray(auto.history)?auto.history.at(-1):null} : null,
          freshness: evo && !evo._parseError
            ? assessMapFreshness(
                mappedRevisions,
                mappedPaths.length === evo.latestRevisions?.length ? collectRepoRevisions(mappedPaths, { excludePaths: [qaDir] }) : [],
                { builtAt: cm?.updatedAt ?? evo.updatedAt ?? null }
              )
            : { status: 'unknown', advice: 'No map-evolution.json yet; run aitest_map_sync to start tracking source revisions.' },
        };
    return { contents: [{ uri, mimeType: 'application/json', text: redactSecrets(JSON.stringify(payload, null, 2)) }] };
  }

  const filePath = path.join(qaDir, spec.rel);
  if (!isPathWithinRoot(filePath, qaDir)) return { blockedByBoundary: true };
  if (!fs.existsSync(filePath)) {
    return {
      contents: [
        {
          uri,
          mimeType: spec.mime,
          text:
            spec.mime === 'application/json'
              ? JSON.stringify({ exists: false, expectedPath: filePath }, null, 2)
              : `> Artifact not generated yet at \`${filePath}\`.\n`,
        },
      ],
    };
  }

  return {
    contents: [
      {
        uri,
        mimeType: spec.mime,
        text: redactSecrets(fs.readFileSync(filePath, 'utf8')),
      },
    ],
  };
}
