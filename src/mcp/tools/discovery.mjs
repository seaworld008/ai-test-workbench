// @ts-check
import { TRACE_ID_PATTERN } from '../../explore/trace-store.mjs';
import { TRACE_PROPERTIES } from '../../explore/trace-model.mjs';
import { MAX_EXPLORE_PAGES, MAX_EXPLORE_PORTALS } from '../../explore/safety.mjs';
import { executeDoctorReadOnlyFastPath, executeMcpHubReadOnlyFastPath } from './fast-paths.mjs';
import { ASYNC_JOB_PROPS, pushBool, pushOpt } from './shared.mjs';

/** @type {import('./shared.mjs').ToolRegistryEntry[]} */
export const DISCOVERY_TOOLS = [
  {
    name: 'aitest_doctor',
    category: 'discovery',
    title: 'Environment, Browser & Gate Kernel Readiness Check',
    description:
      'Use when verifying local toolchain readiness. Inspects Node.js (>=22.12), npm, Git, Codex/Claude CLIs, Docker, proxy hygiene, Chromium cache, and host Gate Kernel version drift (strictly read-only).',
    annotations: {
      title: 'Check Test Workbench Environment',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Optional target repository or QA directory to verify' },
        lang: { type: 'string', enum: ['zh', 'en'], description: 'Output language code (zh or en)' },
      },
      additionalProperties: false,
    },
    dataProps: {
      ok: { type: 'boolean' },
      failCount: { type: 'integer' },
      warnCount: { type: 'integer' },
      checks: { type: 'array' },
    },
    isReadOnly: () => true,
    execute: executeDoctorReadOnlyFastPath,
    buildCliArgs: (_args, target, lang) => {
      const a = ['doctor', '--json', `--lang=${lang}`];
      pushOpt(a, '--target', target);
      return a;
    },
    nextActions: () => ['Call aitest_bootstrap(target) or aitest_init(target, dryRun=true) to prepare isolated QA scaffolding.'],
  },
  {
    name: 'aitest_init',
    category: 'discovery',
    title: 'Initialize Isolated QA Workspace & Governance Lock',
    description:
      'Use when scaffolding an isolated <repo>/qa Playwright workbench for the first time without probing runtime dev servers. Generates 5 projects, guarded fixtures, and T1-signed .aitest/governance.lock.',
    annotations: {
      title: 'Initialize <repo>/qa Subproject',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Target repository root path' },
        name: { type: 'string', description: 'Project slug for QA package.json' },
        qaDir: { type: 'string', description: 'QA subdirectory name (default: qa)' },
        preset: { type: 'string', enum: ['generic', 'demo-campus'], description: 'Template preset name (generic or demo-campus)' },
        loop: { type: 'string', description: 'Agent loops CSV: codex,claude,vscode,opencode,copilot,none' },
        dryRun: { type: 'boolean', description: 'Preview planned writes without mutating disk' },
        skipInstall: { type: 'boolean', description: 'Skip npm install during init' },
        skipBrowser: { type: 'boolean', description: 'Skip Playwright Chromium install check' },
        bridgeRoot: { type: 'boolean', description: 'Write root .mcp.json bridge to <repo>/qa' },
        lang: { type: 'string', enum: ['zh', 'en'], description: 'Output language code (zh or en)' },
        ...ASYNC_JOB_PROPS,
      },
      required: ['target'],
      additionalProperties: false,
    },
    dataProps: {
      qaDir: { type: 'string' },
      dryRun: { type: 'boolean' },
      created: { type: 'array' },
      updated: { type: 'array' },
      skipped: { type: 'array' },
    },
    isReadOnly: (args) => Boolean(args.dryRun),
    buildCliArgs: (args, target, lang) => {
      const a = ['init', '--json', `--lang=${lang}`];
      pushOpt(a, '--target', target);
      pushOpt(a, '--name', args.name);
      pushOpt(a, '--qa-dir', args.qaDir);
      pushOpt(a, '--preset', args.preset);
      pushOpt(a, '--loop', args.loop);
      pushBool(a, '--dry-run', args.dryRun);
      pushBool(a, '--skip-install', args.skipInstall);
      pushBool(a, '--skip-browser', args.skipBrowser);
      pushBool(a, '--bridge-root', args.bridgeRoot);
      return a;
    },
    nextActions: (_ok, args) =>
      args.dryRun
        ? ['Call aitest_init with dryRun=false to apply files and generate .aitest/governance.lock.']
        : ['Call aitest_verify_change(mode="impact") to verify the 4-layer anti-fake-green baseline.'],
  },
  {
    name: 'aitest_bootstrap',
    category: 'discovery',
    title: 'Zero-to-One Autonomous Loopback Bootstrapper',
    description:
      'Use when onboarding a new or cold repository end-to-end before running tests. Idempotently initializes <repo>/qa, infers loopback aitest.runtime.json, installs dependencies, probes health endpoints, and records baseline-ref.',
    annotations: {
      title: 'Bootstrap Autonomous Local QA Runtime',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Target repository root path' },
        qaDir: { type: 'string', description: 'Optional QA subdirectory name or path (default: qa)' },
        baseUrl: { type: 'string', description: 'Optional loopback HTTP base URL override (e.g. http://127.0.0.1:5173)' },
        healthPath: { type: 'string', description: 'Health check route path to probe (default: /)' },
        port: { type: 'integer', minimum: 1, maximum: 65535, description: 'Optional local dev server port override' },
        preset: { type: 'string', enum: ['generic', 'demo-campus'], description: 'Template preset name (generic or demo-campus)' },
        loop: { type: 'string', description: 'Agent loops CSV: codex,claude,vscode,opencode,copilot,none' },
        skipInstall: { type: 'boolean', description: 'Skip npm install during bootstrap' },
        skipBrowser: { type: 'boolean', description: 'Skip Playwright Chromium install check' },
        dryRun: { type: 'boolean', description: 'Preview inferred runtime configuration without mutating disk' },
        force: { type: 'boolean', description: 'Overwrite existing aitest.runtime.json when regenerating config' },
        lang: { type: 'string', enum: ['zh', 'en'], description: 'Output language code (zh or en)' },
        ...ASYNC_JOB_PROPS,
      },
      required: ['target'],
      additionalProperties: false,
    },
    dataProps: {
      qaDir: { type: 'string' },
      runtimeConfigPath: { type: 'string' },
      baseURL: { type: ['string', 'null'] },
      serverReachable: { type: 'boolean' },
    },
    isReadOnly: (args) => Boolean(args.dryRun),
    buildCliArgs: (args, target, lang) => {
      const a = ['bootstrap', '--json', `--lang=${lang}`];
      pushOpt(a, '--target', target);
      pushOpt(a, '--qa-dir', args.qaDir);
      pushOpt(a, '--base-url', args.baseUrl);
      pushOpt(a, '--health-path', args.healthPath);
      pushOpt(a, '--port', args.port);
      pushOpt(a, '--preset', args.preset);
      pushOpt(a, '--loop', args.loop);
      pushBool(a, '--skip-install', args.skipInstall);
      pushBool(a, '--skip-browser', args.skipBrowser);
      pushBool(a, '--dry-run', args.dryRun);
      pushBool(a, '--force', args.force);
      return a;
    },
    nextActions: () => [
      'Call aitest_explore(target) to map live ARIA trees and infer API schemas in knowledge/api-schemas.json.',
      'Call aitest_verify_change(target, mode="impact") to run verification.',
    ],
  },
  {
    name: 'aitest_explore',
    category: 'discovery',
    title: 'Zero-to-One Default-Deny Read-Only Explorer',
    description:
      'Use when exploring a running web application from zero knowledge to discover pages, ARIA locators, and API JSON schemas. Default-denies non-GET/HEAD requests and writes redacted specs/pages/*.md & knowledge/api-schemas.json unless dryRun=true.',
    annotations: {
      title: 'Explore Target App (Remote Read-Only, Writes Local Specs)',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Target repository or QA directory' },
        qaDir: { type: 'string', description: 'Optional QA subdirectory name or path' },
        baseUrl: { type: 'string', description: 'Allowlisted staging or local base URL' },
        entryPath: { type: 'string', description: 'Starting route path (default: /)' },
        maxPages: { type: 'integer', minimum: 1, maximum: MAX_EXPLORE_PAGES, description: `Maximum routes to crawl across portals (1..${MAX_EXPLORE_PAGES})` },
        explorePortals: { type: 'boolean', description: 'Discover & traverse multi-portal / tenant switcher drawers (default: true)' },
        exploreTabs: { type: 'boolean', description: 'Click read-only intra-page tabs to inspect sub-views (default: true)' },
        exploreDialogs: { type: 'boolean', description: 'Open & close strictly read-only detail/preview dialogs & drawers (default: true)' },
        maxPortals: { type: 'integer', minimum: 1, maximum: MAX_EXPLORE_PORTALS, description: `Maximum portal/tenant contexts to explore (1..${MAX_EXPLORE_PORTALS}, default: 3)` },
        portalMode: { type: 'string', enum: ['sampled', 'full'], description: 'Multi-tenant traversal strategy: sampled (fast cap) or full (per-portal exhaustive budget)' },
        maxPagesPerPortal: { type: 'integer', minimum: 1, maximum: MAX_EXPLORE_PAGES, description: `Maximum routes crawled per portal when portalMode=full (1..${MAX_EXPLORE_PAGES})` },
        replayTrace: { type: 'string', pattern: TRACE_ID_PATTERN, description: 'Replay a recorded failure trace in the QA workspace offline by ID' },
        minimizeProperty: { type: 'string', enum: [...TRACE_PROPERTIES], description: 'Keep and verify the first occurrence of this property in the selected trace' },
        checkProperties: { type: 'boolean', description: 'Require live browser properties to hold (exit 1 on violation, 2 on insufficient observations)' },
        probeScroll: { type: 'boolean', description: 'Run read-only scroll position restoration probe across routes (default: false)' },
        importTopology: { type: 'string', description: 'Optional external read-only exploration topology JSON path to ingest and reconcile' },
        emitSmokeDraft: { type: 'boolean', description: 'Emit read-only Playwright ARIA smoke draft file under specs/ (default: false)' },
        noSyncImpact: { type: 'boolean', description: 'Skip synchronizing inferred route impact mappings' },
        dryRun: { type: 'boolean', description: 'Explore in memory without writing local files' },
        lang: { type: 'string', enum: ['zh', 'en'], description: 'Output language code (zh or en)' },
        ...ASYNC_JOB_PROPS,
      },
      required: ['target'],
      additionalProperties: false,
    },
    dataProps: {
      snapshotId: { type: 'string' },
      pagesCount: { type: 'integer' },
      endpointsCount: { type: 'integer' },
      blockedWritesCount: { type: 'integer' },
      browserProperties: {
        type: 'object',
        properties: {
          source: { type: 'string', enum: ['live', 'import'] },
          status: { type: 'string', enum: ['satisfied', 'violated', 'inconclusive'] },
          inconclusiveReasons: { type: 'array', items: { type: 'string' } },
          arrival: { type: 'object' },
          checks: { type: 'array', items: { type: 'object' } },
        },
      },
    },
    resourceSuffix: 'system-overview',
    isReadOnly: (args) => Boolean(args.dryRun || (args.replayTrace && !args.minimizeProperty)),
    buildCliArgs: (args, target, lang) => {
      const a = ['explore', '--json', `--lang=${lang}`];
      pushOpt(a, '--target', target);
      pushOpt(a, '--qa-dir', args.qaDir);
      pushOpt(a, '--base-url', args.baseUrl);
      pushOpt(a, '--entry-path', args.entryPath);
      pushOpt(a, '--max-pages', args.maxPages);
      pushOpt(a, '--max-portals', args.maxPortals);
      pushOpt(a, '--portal-mode', args.portalMode);
      pushOpt(a, '--max-pages-per-portal', args.maxPagesPerPortal);
      if (args.explorePortals === false) a.push('--no-explore-portals');
      if (args.exploreTabs === false) a.push('--no-explore-tabs');
      if (args.exploreDialogs === false) a.push('--no-explore-dialogs');
      pushOpt(a, '--replay-trace', args.replayTrace);
      pushOpt(a, '--minimize-property', args.minimizeProperty);
      pushBool(a, '--check-properties', args.checkProperties);
      pushBool(a, '--probe-scroll', args.probeScroll);
      pushOpt(a, '--import-topology', args.importTopology);
      pushBool(a, '--emit-smoke-draft', args.emitSmokeDraft);
      pushBool(a, '--no-sync-impact', args.noSyncImpact);
      pushBool(a, '--dry-run', args.dryRun);
      return a;
    },
    nextActions: () => [
      'Read aitest://project/{target}/system-overview, specs/pages/*.md, and knowledge/api-schemas.json.',
      'Author REQ-xxx specs and Playwright tests extending fixtures/base.ts.',
    ],
  },
  {
    name: 'aitest_map_sync',
    category: 'discovery',
    title: 'Sync Convergent Living Code Map v5',
    description:
      'Use when synchronizing the codebase topology, graph-impact index, and auto-generated impact map after routes, controllers, or specs change, when asking a business/operations data question (ask), or before a change to see what it can break (blast). Writes knowledge/code-map.json (v5), SYSTEM_MAP.md, graph-impact-index.json, impact-map.auto.json, FEATURE_MAP.md, METRICS_COOKBOOK.md, MAP_CHANGELOG.md, and ONBOARDING.md.',
    annotations: {
      title: 'Synchronize Living Code Map v5',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Target repository or QA directory' },
        repo: { type: 'string', description: 'Optional host source directory path' },
        repos: { type: 'array', items: { type: 'string' }, description: 'Optional list of frontend/backend source repository paths' },
        maxScanFiles: { type: 'integer', minimum: 100, maximum: 200000, description: 'Per-repository source scan file budget (default: 32000)' },
        engine: {
          type: 'string',
          enum: ['auto', 'builtin', 'codebase-memory-mcp'],
          description: 'Optional CodeMap graph engine mode (auto | builtin | codebase-memory-mcp)',
        },
        flow: { type: 'string', description: 'Find component calls, methods, message and database signals by name, path, topic or table' },
        flows: {type:'array',items:{type:'string'},maxItems:32,description:'Batch flow questions on a single revision'},
        rescan: {type:'array',items:{type:'string'},maxItems:32,description:'Exact scanCoverage issue paths, standard: 16 paths, 2 MiB per file, 8 MiB total'},
        rescanProfile:{type:'string',enum:['standard','extended'],description:'Extended permits 32 exact paths, 4 MiB per file and 16 MiB total'},
        brief:{type:'boolean',description:'Compact evidence paths, scan gaps, source revisions and artifact references'},
        incremental:{type:'boolean',description:'Reuse local content-verified parse units. Rebuild joins every scan. Incompatible with readOnly.'},
        readOnly:{type:'boolean',description:'Require a fresh published index. Never rebuild or invoke external engines.'},
        ...ASYNC_JOB_PROPS,
        limit:{type:'integer',minimum:1,maximum:80,description:'Number of seed methods on each flow page'},
        offset:{type:'integer',minimum:0,description:'Offset in matching method IDs'},
        comparePath:{type:'string',description:'Previous map-snapshot.json to compare directed call relationships'},
        query: {
          type: 'string',
          description: 'Optional composite graph + data atlas query (routes, APIs, chains, tables, enums, metrics, warnings)',
        },
        schemaPath: {
          type: 'string',
          description: 'Optional DB schema snapshot JSON (information_schema export) or .sql DDL path to fuse into Data Atlas',
        },
        semanticRulesPath: {
          type: 'string',
          description: 'Optional semantic-rules.json path overriding table roles, business metrics, excluded actors, and caveats',
        },
        noHtml: { type: 'boolean', description: 'Skip writing offline knowledge/atlas-viewer.html interactive viewer' },
        ask: {
          type: 'string',
          description: 'Optional natural-language operations question (zh/en, e.g. "近30天有多少活跃租户") matched to read-only SQL recipes from the Metrics Cookbook; SQL is returned as a draft and never executed',
        },
        blast: {
          type: 'string',
          description: 'Optional comma-separated change targets (file path, File#method, /api/path, table name, or feature name) to compute blast radius: affected APIs, routes, features, tables, risk level, and must-test list',
        },
        qaDir: { type: 'string', description: 'Optional QA subdirectory name or path' },
        force: { type: 'boolean', description: 'Force rewrite of code-map.json, SYSTEM_MAP.md, and Data Atlas even if unchanged' },
        noSyncImpact: { type: 'boolean', description: 'Skip auto-updating impact-map.auto.json suggestions' },
        lang: { type: 'string', enum: ['zh', 'en'], description: 'Output language code (zh or en)' },
      },
      required: ['target'],
      additionalProperties: false,
    },
    dataProps: {
      revision: { type: 'integer' },
      openDefects: { type: 'integer' },
      coverage: { type: 'object' },
    },
    resourceSuffix: 'system-map',
    isReadOnly: args => args.readOnly===true,
    buildCliArgs: (args, target, lang) => {
      const a = ['map', '--json', `--lang=${lang}`];
      pushOpt(a, '--target', target);
      pushOpt(a, '--repo', args.repo);
      for (const r of args.repos||[]) pushOpt(a, '--repo', r);
      pushOpt(a, '--max-scan-files', args.maxScanFiles);
      for(const name of ['engine','query','flow','limit','offset','ask','blast'])pushOpt(a,'--'+name,args[name]);
      for(const q of args.flows||[])pushOpt(a,'--flow',q);
      for(const file of args.rescan||[])pushOpt(a,'--rescan',file);
      pushOpt(a,'--rescan-profile',args.rescanProfile);
      pushBool(a,'--brief',args.brief);
      pushBool(a,'--incremental',args.incremental);
      pushBool(a,'--read-only',args.readOnly);
      pushOpt(a,'--compare',args.comparePath);
      pushOpt(a, '--schema', args.schemaPath);
      pushOpt(a, '--semantic-rules', args.semanticRulesPath);
      pushOpt(a, '--qa-dir', args.qaDir);
      pushBool(a, '--no-html', args.noHtml);
      pushBool(a, '--force', args.force);
      pushBool(a, '--no-sync-impact', args.noSyncImpact);
      return a;
    },
    nextActions: () => [
      'Read aitest://project/{target}/system-map for routes/services and aitest://project/{target}/data-atlas for entity roles, enums, metrics, and caveats.',
      'Read aitest://project/{target}/onboarding, feature-map, and metrics-cookbook; use ask for data questions and blast before editing code.',
    ],
  },
  {
    name: 'aitest_mcp_hub',
    category: 'discovery',
    title: 'Manage Pinned 8-Pillar MCP Presets & Supply-Chain Doctor',
    description:
      'Use when configuring or auditing external pinned MCP integrations. Lists 8-pillar presets, inspects read-only graph engine status (engine-status; native binary install stays human-CLI-only), writes .mcp.json/.codex/config.toml, or verifies descriptor hashes against .aitest/mcp.lock.',
    annotations: {
      title: 'Configure & Audit System MCP Hub',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['presets', 'add', 'doctor', 'engine-status'],
          description: 'MCP Hub sub-action (presets | add | doctor | engine-status; native binary installation stays human-CLI-only)',
        },
        target: { type: 'string', description: 'Target repository path (required for add, doctor, and engine-status)' },
        profile: {
          type: 'string',
          enum: ['minimal', 'observability', 'data-verify', 'perf', 'enterprise-selfhosted', 'full-link'],
          description: 'Preset MCP bundle profile to configure',
        },
        servers: { type: 'string', description: 'Comma-separated preset server names' },
        lock: { type: 'boolean', description: 'Write .aitest/mcp.lock descriptor hashes during doctor' },
        dryRun: { type: 'boolean', description: 'Preview MCP config changes without writing files' },
        qaDir: { type: 'string', description: 'Optional QA subdirectory name or path' },
        lang: { type: 'string', enum: ['zh', 'en'], description: 'Output language code (zh or en)' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    dataProps: {},
    skipWorkspaceBoundary: (args) => args.action === 'presets',
    execute: executeMcpHubReadOnlyFastPath,
    isReadOnly: (args) => args.action === 'presets' || args.action === 'engine-status' || (args.action === 'doctor' && !args.lock),
    buildCliArgs: (args, target, lang) => {
      const a = ['mcp', args.action || 'presets', '--json', `--lang=${lang}`];
      pushOpt(a, '--target', target);
      pushOpt(a, '--qa-dir', args.qaDir);
      pushOpt(a, '--profile', args.profile);
      pushOpt(a, '--servers', args.servers);
      pushBool(a, '--lock', args.lock);
      pushBool(a, '--dry-run', args.dryRun);
      return a;
    },
    nextActions: (_ok, args) =>
      args.action === 'engine-status'
        ? ['Use human local CLI "mcp install-engine --target <repo>" to install/verify a pinned sidecar binary, then "governance approve" to seal .aitest/engine-manifest.json.']
        : ['Call aitest_mcp_hub(action="doctor", lock=true) to lock MCP descriptor hashes into .aitest/mcp.lock, then have a human run "governance approve".'],
  },
  {
    name: 'aitest_skill_install',
    category: 'discovery',
    title: 'Install Portable Agent Skill into Project',
    description:
      'Use when installing portable ai-test-workbench Agent Skill documentation into qa/skills/, .codex/skills/, .claude/skills/, .agents/skills/, .gemini/skills/, or .github/skills/.',
    annotations: {
      title: 'Install AI Test Workbench Skill',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Target repository path' },
        client: {
          type: 'string',
          enum: ['qa', 'codex', 'claude', 'agents', 'gemini', 'copilot'],
          description: 'Target agent client skill directory (default: qa)',
        },
        force: { type: 'boolean', description: 'Overwrite existing installed SKILL files cleanly' },
        dryRun: { type: 'boolean', description: 'Preview skill copy plan without modifying disk' },
        qaDir: { type: 'string', description: 'Optional QA subdirectory name or path' },
        lang: { type: 'string', enum: ['zh', 'en'], description: 'Output language code (zh or en)' },
      },
      required: ['target'],
      additionalProperties: false,
    },
    dataProps: {},
    isReadOnly: (args) => Boolean(args.dryRun),
    buildCliArgs: (args, target, lang) => {
      const a = ['skill-install', '--json', `--lang=${lang}`];
      pushOpt(a, '--target', target);
      pushOpt(a, '--qa-dir', args.qaDir);
      pushOpt(a, '--client', args.client || 'qa');
      pushBool(a, '--force', args.force);
      pushBool(a, '--dry-run', args.dryRun);
      return a;
    },
    nextActions: () => ['Ensure target agent client reloads SKILL.md from the installed directory.'],
  },
];
