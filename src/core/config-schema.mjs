// @ts-check

/**
 * Protected `.aitest/` lock & supply-chain manifests sealed inside `.aitest/governance.lock` when present on disk.
 * Explicitly collected by `src/kernel/gate/policy.mjs` even though generic `.aitest/` runtime dirs are skipped.
 */
export const PROTECTED_AITEST_LOCK_FILES = Object.freeze([
  '.aitest/mcp.lock',
  '.aitest/engine-manifest.json',
]);

/**
 * Default protected referee-kernel governance globs (shared with `src/kernel/gate/policy.mjs`).
 * Deliberately locks ONLY verifier infrastructure (`support/**`, `tests/fixtures/base.ts`, `eslint`,
 * `playwright.config.*`, `aitest.config.json`, `waivers.json`, `corpus/**`, `fixtures/upstream-cassettes/**`,
 * `.aitest/mcp.lock`, `.aitest/engine-manifest.json`) while keeping business adaptation files open.
 */
export const DEFAULT_CONFIG_PROTECTED_GLOBS = Object.freeze([
  'playwright.config.ts', 'playwright.config.js',
  'eslint.config.mjs', 'eslint.config.js', 'eslint.config.ts',
  'aitest.config.json', 'waivers.json', 'tsconfig.json', 'impact-map.json', 'package.json', '.gitignore',
  'support/**', 'scripts/audit-results.mjs', 'tests/fixtures/base.ts',
  'corpus/**', 'fixtures/upstream-cassettes/**', 'known-blockers.json',
  ...PROTECTED_AITEST_LOCK_FILES,
]);

export const RESERVED_WEAK_MATCHERS = Object.freeze(
  new Set([
    'toBeTruthy', 'toBeFalsy', 'toBeDefined', 'toBeNull', 'toBeUndefined', 'toBeNaN',
    'toBeGreaterThan', 'toBeGreaterThanOrEqual', 'toBeLessThan', 'toBeLessThanOrEqual',
    'toBeCloseTo', 'toBeVisible', 'toBeAttached', 'toBeInViewport',
  ])
);

const FORBIDDEN_UPSTREAM_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);
const CODE_MAP_ENGINES = new Set(['auto', 'builtin', 'codebase-memory-mcp']);
const PINNED_SEMVER_RE = /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/;
const SHA256_VALUE_RE = /^(?:sha256:)?[0-9a-f]{64}$/i;

/**
 * @typedef {{ id: string; whenModified: string[]; requireModified: string[]; allowWaiver?: boolean }} LockstepRuleConfig
 * @typedef {{ id: string; code?: string; title?: string; pattern: string; flags?: string; scope?: 'all' | 'product' | 'specs'; fileGlobs?: string[]; remediation?: string }} MemoryPatternConfig
 * @typedef {{ normalizePaths?: string[]; strictByteEscape?: boolean; maxLatencyRatio?: number; maxTtftRatio?: number; privacyMode?: 'redacted' | 'shape-only'; authStorageKeys?: string[]; failOnAuthError?: boolean }} ParityConfig
 * @typedef {{ logsBackend?: 'loki' | 'victorialogs' | 'elk'; traceProtocol?: 'w3c' | 'sw8' | 'all' }} ObservabilityConfig
 * @typedef {{ pinnedVersion?: string; binarySha256?: string; binaryPath?: string; strictChecksum?: boolean; timeoutMs?: number; maxRssMb?: number; runtimeDir?: string; cacheDir?: string }} CodeMapExternalEngineConfig
 * @typedef {{ engine?: 'auto' | 'builtin' | 'codebase-memory-mcp'; schemaPath?: string; semanticRulesPath?: string; externalEngine?: CodeMapExternalEngineConfig }} CodeMapConfig
 * @typedef {{
 *   assertFunctionNames: string[]; criticalTags: string[]; maxFlaky: number; maxSkipped: number; maxWaivers: number; maxWaiverDays: number;
 *   sourceRepos: string[]; maxScanFiles?: number; apiPrefixes: string[]; observability?: ObservabilityConfig; codeMap?: CodeMapConfig;
 *   governance: { protected: string[] }; rules: Record<string, boolean | { enabled?: boolean; severity?: 'error' | 'off' }>;
 *   customMatchers: Record<string, number>; parity?: ParityConfig; replayAllowedUpstreamHosts: string[];
 *   lockstepRules: LockstepRuleConfig[]; memoryPatterns: MemoryPatternConfig[]; _configError?: string; _configErrors?: string[]; [key: string]: unknown;
 * }} NormalizedAitestConfig
 */

/**
 * Default `aitest.config.json` values.
 * @type {Readonly<NormalizedAitestConfig>}
 */
export const DEFAULT_AITEST_CONFIG = Object.freeze({
  assertFunctionNames: ['expect*', 'assert*', 'verify*'],
  criticalTags: ['@critical', '@smoke'],
  maxFlaky: 0, maxSkipped: 0, maxWaivers: 5, maxWaiverDays: 14,
  sourceRepos: [], apiPrefixes: [],
  governance: { protected: [...DEFAULT_CONFIG_PROTECTED_GLOBS] },
  rules: {}, customMatchers: {}, replayAllowedUpstreamHosts: [], lockstepRules: [], memoryPatterns: [],
});

/** @returns {NormalizedAitestConfig} */
export function createDefaultAitestConfig() {
  return {
    ...DEFAULT_AITEST_CONFIG,
    sourceRepos: [], apiPrefixes: [],
    governance: { protected: [...DEFAULT_CONFIG_PROTECTED_GLOBS] },
    rules: {}, customMatchers: {}, replayAllowedUpstreamHosts: [], lockstepRules: [], memoryPatterns: [],
  };
}

/**
 * Validates whether a hostname is a non-loopback, non-wildcard external upstream host.
 * @param {unknown} rawHost
 * @returns {{ ok: boolean, normalized: string, error?: string }}
 */
export function validateReplayUpstreamHostEntry(rawHost) {
  if (typeof rawHost !== 'string') return { ok: false, normalized: '', error: 'must be a non-empty hostname string' };
  const host = rawHost.trim().toLowerCase();
  if (!host) return { ok: false, normalized: '', error: 'must not be empty' };
  if (host.includes('*')) return { ok: false, normalized: host, error: `wildcard host "${rawHost}" is forbidden` };
  if (/[:/\s\\@]/.test(host)) {
    return { ok: false, normalized: host, error: `host "${rawHost}" must be a bare hostname without scheme, port, or path` };
  }
  if (FORBIDDEN_UPSTREAM_HOSTS.has(host) || host.endsWith('.localhost')) {
    return { ok: false, normalized: host, error: `loopback/SUT host "${rawHost}" is forbidden in replayAllowedUpstreamHosts` };
  }
  return { ok: true, normalized: host };
}

/**
 * Validates optional `codeMap` engine and external sidecar configuration (fail-closed).
 * @param {unknown} rawCodeMap
 * @param {string[]} errors
 * @returns {CodeMapConfig | undefined}
 */
function validateCodeMapConfig(rawCodeMap, errors) {
  if (rawCodeMap === undefined) return undefined;
  if (!rawCodeMap || typeof rawCodeMap !== 'object' || Array.isArray(rawCodeMap)) {
    errors.push('aitest.config.json "codeMap" must be an object.');
    return undefined;
  }
  const cm = /** @type {Record<string, unknown>} */ (rawCodeMap);
  /** @type {CodeMapConfig} */
  const out = {};
  if (cm.engine !== undefined) {
    if (typeof cm.engine !== 'string' || !CODE_MAP_ENGINES.has(cm.engine)) {
      errors.push('aitest.config.json "codeMap.engine" must be "auto", "builtin", or "codebase-memory-mcp".');
    } else out.engine = /** @type {'auto' | 'builtin' | 'codebase-memory-mcp'} */ (cm.engine);
  }
  for (const k of /** @type {const} */ (['schemaPath', 'semanticRulesPath'])) {
    if (cm[k] === undefined) continue;
    if (typeof cm[k] !== 'string' || !cm[k].trim() || cm[k].includes('\0')) {
      errors.push(`aitest.config.json "codeMap.${k}" must be a non-empty path string without NUL bytes.`);
    } else out[k] = cm[k].trim();
  }
  if (cm.externalEngine !== undefined) {
    if (!cm.externalEngine || typeof cm.externalEngine !== 'object' || Array.isArray(cm.externalEngine)) {
      errors.push('aitest.config.json "codeMap.externalEngine" must be an object.');
      return out;
    }
    const ee = /** @type {Record<string, unknown>} */ (cm.externalEngine);
    /** @type {CodeMapExternalEngineConfig} */
    const ext = {};
    if (ee.pinnedVersion !== undefined) {
      if (typeof ee.pinnedVersion !== 'string' || !PINNED_SEMVER_RE.test(ee.pinnedVersion.trim())) {
        errors.push('aitest.config.json "codeMap.externalEngine.pinnedVersion" must be a pinned semver string (e.g. "0.12.1").');
      } else ext.pinnedVersion = ee.pinnedVersion.trim();
    }
    if (ee.binarySha256 !== undefined) {
      if (typeof ee.binarySha256 !== 'string' || !SHA256_VALUE_RE.test(ee.binarySha256.trim())) {
        errors.push('aitest.config.json "codeMap.externalEngine.binarySha256" must be a 64-char hex SHA-256 digest.');
      } else ext.binarySha256 = ee.binarySha256.trim().toLowerCase();
    }
    for (const k of /** @type {const} */ (['binaryPath', 'runtimeDir', 'cacheDir'])) {
      if (ee[k] === undefined) continue;
      if (typeof ee[k] !== 'string' || !ee[k].trim() || ee[k].includes('\0')) {
        errors.push(`aitest.config.json "codeMap.externalEngine.${k}" must be a non-empty path string without NUL bytes.`);
      } else ext[k] = ee[k].trim();
    }
    if (ee.strictChecksum !== undefined) {
      if (typeof ee.strictChecksum !== 'boolean') errors.push('aitest.config.json "codeMap.externalEngine.strictChecksum" must be a boolean.');
      else ext.strictChecksum = ee.strictChecksum;
    }
    for (const [k, min, max] of /** @type {const} */ ([['timeoutMs', 1000, 600000], ['maxRssMb', 64, 16384]])) {
      const v = ee[k];
      if (v === undefined) continue;
      if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
        errors.push(`aitest.config.json "codeMap.externalEngine.${k}" must be an integer between ${min} and ${max}.`);
      } else ext[k] = v;
    }
    out.externalEngine = ext;
  }
  return out;
}

/**
 * Strictly validates a parsed `aitest.config.json` object against the v6 config schema.
 * Rejects malformed types, negative bounds, or invalid rule/parity/replay overrides (fail-closed).
 * @param {unknown} raw
 * @returns {{ ok: boolean, errors: string[], config: NormalizedAitestConfig }}
 */
export function validateAitestConfigObject(raw) {
  /** @type {string[]} */
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['aitest.config.json root must be a JSON object.'], config: createDefaultAitestConfig() };
  }

  const obj = /** @type {Record<string, unknown>} */ (raw);

  /** @param {string} key @param {number} min @param {number} max */
  const checkIntRange = (key, min, max) => {
    if (obj[key] === undefined) return;
    if (typeof obj[key] !== 'number' || !Number.isInteger(obj[key]) || obj[key] < min || obj[key] > max) {
      errors.push(`aitest.config.json "${key}" must be an integer between ${min} and ${max}.`);
    }
  };

  /** @param {string} key */
  const checkStringArray = (key) => {
    if (obj[key] === undefined) return;
    if (!Array.isArray(obj[key]) || !obj[key].every((x) => typeof x === 'string')) {
      errors.push(`aitest.config.json "${key}" must be an array of strings.`);
    }
  };

  checkStringArray('assertFunctionNames');
  checkStringArray('criticalTags');
  checkStringArray('allowSkipTags');
  checkStringArray('allowedEnvNames');
  checkStringArray('sourceRepos');
  checkStringArray('apiPrefixes');
  checkIntRange('maxFlaky', 0, 1000);
  checkIntRange('maxSkipped', 0, 1000);
  checkIntRange('maxWaivers', 0, 100);
  checkIntRange('maxWaiverDays', 1, 90);
  checkIntRange('maxScanFiles', 100, 200000);
  if (Array.isArray(obj.sourceRepos) && obj.sourceRepos.some((s) => typeof s === 'string' && !s.trim())) {
    errors.push('aitest.config.json "sourceRepos" entries must be non-empty path strings.');
  }
  if (Array.isArray(obj.apiPrefixes) && obj.apiPrefixes.some((s) => typeof s === 'string' && !s.trim().startsWith('/'))) {
    errors.push('aitest.config.json "apiPrefixes" entries must start with "/".');
  }
  /** @type {ObservabilityConfig | undefined} */
  let observabilityCfg;
  if (obj.observability !== undefined) {
    if (!obj.observability || typeof obj.observability !== 'object' || Array.isArray(obj.observability)) {
      errors.push('aitest.config.json "observability" must be an object.');
    } else {
      const ob = /** @type {Record<string, unknown>} */ (obj.observability);
      if (ob.logsBackend !== undefined && !['loki', 'victorialogs', 'elk'].includes(String(ob.logsBackend))) {
        errors.push('aitest.config.json "observability.logsBackend" must be "loki", "victorialogs", or "elk".');
      }
      if (ob.traceProtocol !== undefined && !['w3c', 'sw8', 'all'].includes(String(ob.traceProtocol))) {
        errors.push('aitest.config.json "observability.traceProtocol" must be "w3c", "sw8", or "all".');
      }
      observabilityCfg = /** @type {ObservabilityConfig} */ ({ ...ob });
    }
  }
  const codeMapCfg = validateCodeMapConfig(obj.codeMap, errors);

  if (obj.governance !== undefined) {
    if (!obj.governance || typeof obj.governance !== 'object' || Array.isArray(obj.governance)) {
      errors.push('aitest.config.json "governance" must be an object.');
    } else {
      const gov = /** @type {Record<string, unknown>} */ (obj.governance);
      if (gov.protected !== undefined && (!Array.isArray(gov.protected) || !gov.protected.every((x) => typeof x === 'string'))) {
        errors.push('aitest.config.json "governance.protected" must be an array of strings.');
      }
    }
  }

  if (obj.rules !== undefined) {
    if (!obj.rules || typeof obj.rules !== 'object' || Array.isArray(obj.rules)) {
      errors.push('aitest.config.json "rules" must be an object mapping rule codes (e.g. AITEST-G114) to boolean or { enabled, severity }.');
    } else {
      for (const [code, val] of Object.entries(/** @type {Record<string, unknown>} */ (obj.rules))) {
        if (!/^(?:AITEST-G(?:10[1-9]|11[0-8]))$/.test(code)) {
          errors.push(`aitest.config.json "rules.${code}" is not a valid rule code (expected AITEST-G101..G118).`);
          continue;
        }
        if (typeof val === 'boolean') continue;
        if (!val || typeof val !== 'object' || Array.isArray(val)) {
          errors.push(`aitest.config.json "rules.${code}" must be a boolean or an object { enabled?, severity? }.`);
          continue;
        }
        const ruleCfg = /** @type {Record<string, unknown>} */ (val);
        if (ruleCfg.enabled !== undefined && typeof ruleCfg.enabled !== 'boolean') {
          errors.push(`aitest.config.json "rules.${code}.enabled" must be a boolean.`);
        }
        if (ruleCfg.severity !== undefined && ruleCfg.severity !== 'error' && ruleCfg.severity !== 'off') {
          errors.push(`aitest.config.json "rules.${code}.severity" must be "error" or "off".`);
        }
      }
    }
  }

  if (obj.customMatchers !== undefined) {
    if (!obj.customMatchers || typeof obj.customMatchers !== 'object' || Array.isArray(obj.customMatchers)) {
      errors.push('aitest.config.json "customMatchers" must be an object mapping custom matcher names to integer tiers 1..5.');
    } else {
      for (const [matcherName, tierVal] of Object.entries(/** @type {Record<string, unknown>} */ (obj.customMatchers))) {
        if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(matcherName)) {
          errors.push(`aitest.config.json "customMatchers.${matcherName}" must be a valid JS identifier.`);
          continue;
        }
        if (RESERVED_WEAK_MATCHERS.has(matcherName)) {
          errors.push(`aitest.config.json "customMatchers.${matcherName}" cannot override built-in weak/state matcher.`);
          continue;
        }
        if (typeof tierVal !== 'number' || !Number.isInteger(tierVal) || tierVal < 1 || tierVal > 5) {
          errors.push(`aitest.config.json "customMatchers.${matcherName}" must be an integer between 1 and 5.`);
        }
      }
    }
  }

  /** @type {ParityConfig | undefined} */
  let parityCfg;
  if (obj.parity !== undefined) {
    if (!obj.parity || typeof obj.parity !== 'object' || Array.isArray(obj.parity)) {
      errors.push('aitest.config.json "parity" must be an object.');
    } else {
      const p = /** @type {Record<string, unknown>} */ (obj.parity);
      if (p.normalizePaths !== undefined && (!Array.isArray(p.normalizePaths) || !p.normalizePaths.every((x) => typeof x === 'string' && x.trim().length > 0))) {
        errors.push('aitest.config.json "parity.normalizePaths" must be an array of non-empty strings.');
      }
      if (p.strictByteEscape !== undefined && typeof p.strictByteEscape !== 'boolean') {
        errors.push('aitest.config.json "parity.strictByteEscape" must be a boolean.');
      }
      if (p.maxLatencyRatio !== undefined && (typeof p.maxLatencyRatio !== 'number' || !Number.isFinite(p.maxLatencyRatio) || p.maxLatencyRatio <= 0)) {
        errors.push('aitest.config.json "parity.maxLatencyRatio" must be a positive finite number.');
      }
      if (p.maxTtftRatio !== undefined && (typeof p.maxTtftRatio !== 'number' || !Number.isFinite(p.maxTtftRatio) || p.maxTtftRatio <= 0)) {
        errors.push('aitest.config.json "parity.maxTtftRatio" must be a positive finite number.');
      }
      if (p.privacyMode !== undefined && p.privacyMode !== 'redacted' && p.privacyMode !== 'shape-only') {
        errors.push('aitest.config.json "parity.privacyMode" must be "redacted" or "shape-only".');
      }
      if (p.authStorageKeys !== undefined && (!Array.isArray(p.authStorageKeys) || !p.authStorageKeys.every((x) => typeof x === 'string' && x.trim().length > 0))) {
        errors.push('aitest.config.json "parity.authStorageKeys" must be an array of non-empty strings.');
      }
      if (p.failOnAuthError !== undefined && typeof p.failOnAuthError !== 'boolean') {
        errors.push('aitest.config.json "parity.failOnAuthError" must be a boolean.');
      }
      parityCfg = /** @type {ParityConfig} */ ({ ...p });
    }
  }

  /** @type {string[]} */
  const replayHosts = [];
  if (obj.replayAllowedUpstreamHosts !== undefined) {
    if (!Array.isArray(obj.replayAllowedUpstreamHosts)) {
      errors.push('aitest.config.json "replayAllowedUpstreamHosts" must be an array of non-loopback external hostnames.');
    } else {
      for (const entry of obj.replayAllowedUpstreamHosts) {
        const res = validateReplayUpstreamHostEntry(entry);
        if (!res.ok) errors.push(`aitest.config.json "replayAllowedUpstreamHosts": ${res.error}.`);
        else if (!replayHosts.includes(res.normalized)) replayHosts.push(res.normalized);
      }
    }
  }

  /** @type {LockstepRuleConfig[]} */
  const lockstepRules = [];
  if (obj.lockstepRules !== undefined) {
    if (!Array.isArray(obj.lockstepRules)) {
      errors.push('aitest.config.json "lockstepRules" must be an array of { id, whenModified, requireModified, allowWaiver? }.');
    } else {
      obj.lockstepRules.forEach((rawRule, idx) => {
        const label = `aitest.config.json "lockstepRules[${idx}]"`;
        if (!rawRule || typeof rawRule !== 'object' || Array.isArray(rawRule)) {
          errors.push(`${label} must be an object.`);
          return;
        }
        const lr = /** @type {Record<string, unknown>} */ (rawRule);
        const idOk = typeof lr.id === 'string' && lr.id.trim().length > 0;
        const whenOk = Array.isArray(lr.whenModified) && lr.whenModified.length > 0 && lr.whenModified.every((g) => typeof g === 'string' && g.trim().length > 0);
        const reqOk = Array.isArray(lr.requireModified) && lr.requireModified.length > 0 && lr.requireModified.every((g) => typeof g === 'string' && g.trim().length > 0);
        if (!idOk) errors.push(`${label}.id must be a non-empty string.`);
        if (!whenOk) errors.push(`${label}.whenModified must be a non-empty array of glob strings.`);
        if (!reqOk) errors.push(`${label}.requireModified must be a non-empty array of glob strings.`);
        if (lr.allowWaiver !== undefined && typeof lr.allowWaiver !== 'boolean') {
          errors.push(`${label}.allowWaiver must be a boolean.`);
        }
        if (idOk && whenOk && reqOk && (lr.allowWaiver === undefined || typeof lr.allowWaiver === 'boolean')) {
          lockstepRules.push({
            id: /** @type {string} */ (lr.id).trim(),
            whenModified: /** @type {string[]} */ (lr.whenModified).map((s) => s.trim()),
            requireModified: /** @type {string[]} */ (lr.requireModified).map((s) => s.trim()),
            ...(lr.allowWaiver !== undefined ? { allowWaiver: lr.allowWaiver } : {}),
          });
        }
      });
    }
  }

  /** @type {MemoryPatternConfig[]} */
  const memoryPatterns = [];
  if (obj.memoryPatterns !== undefined) {
    if (!Array.isArray(obj.memoryPatterns)) {
      errors.push('aitest.config.json "memoryPatterns" must be an array of { id, pattern, ... }.');
    } else {
      obj.memoryPatterns.forEach((rawPat, idx) => {
        const label = `aitest.config.json "memoryPatterns[${idx}]"`;
        if (!rawPat || typeof rawPat !== 'object' || Array.isArray(rawPat)) {
          errors.push(`${label} must be an object.`);
          return;
        }
        const mp = /** @type {Record<string, unknown>} */ (rawPat);
        const idOk = typeof mp.id === 'string' && mp.id.trim().length > 0;
        const patOk = typeof mp.pattern === 'string' && mp.pattern.trim().length > 0;
        if (!idOk) errors.push(`${label}.id must be a non-empty string.`);
        if (!patOk) errors.push(`${label}.pattern must be a non-empty regex string.`);
        if (mp.scope !== undefined && !['all', 'product', 'specs'].includes(String(mp.scope))) {
          errors.push(`${label}.scope must be "all", "product", or "specs".`);
        }
        if (mp.fileGlobs !== undefined && (!Array.isArray(mp.fileGlobs) || !mp.fileGlobs.every((g) => typeof g === 'string' && g.trim().length > 0))) {
          errors.push(`${label}.fileGlobs must be an array of non-empty strings.`);
        }
        if (idOk && patOk) {
          memoryPatterns.push({
            id: /** @type {string} */ (mp.id).trim(),
            ...(typeof mp.code === 'string' ? { code: mp.code.trim() } : {}),
            ...(typeof mp.title === 'string' ? { title: mp.title.trim() } : {}),
            pattern: /** @type {string} */ (mp.pattern),
            ...(typeof mp.flags === 'string' ? { flags: mp.flags } : {}),
            ...(mp.scope === 'all' || mp.scope === 'product' || mp.scope === 'specs' ? { scope: mp.scope } : {}),
            ...(Array.isArray(mp.fileGlobs) ? { fileGlobs: /** @type {string[]} */ (mp.fileGlobs) } : {}),
            ...(typeof mp.remediation === 'string' ? { remediation: mp.remediation } : {}),
          });
        }
      });
    }
  }

  const rawNames = Array.isArray(obj.assertFunctionNames) ? /** @type {string[]} */ (obj.assertFunctionNames) : [...DEFAULT_AITEST_CONFIG.assertFunctionNames];
  const rawCriticalTags = Array.isArray(obj.criticalTags) ? /** @type {string[]} */ (obj.criticalTags) : [...DEFAULT_AITEST_CONFIG.criticalTags];
  const govObj = obj.governance && typeof obj.governance === 'object' && !Array.isArray(obj.governance) ? /** @type {Record<string, unknown>} */ (obj.governance) : {};
  const customProtected = Array.isArray(govObj.protected) ? /** @type {string[]} */ (govObj.protected) : [];
  const rulesObj = obj.rules && typeof obj.rules === 'object' && !Array.isArray(obj.rules)
    ? /** @type {Record<string, boolean | { enabled?: boolean, severity?: 'error' | 'off' }>} */ (obj.rules)
    : {};
  /** @type {Record<string, number>} */
  const customMatchersObj = {};
  if (obj.customMatchers && typeof obj.customMatchers === 'object' && !Array.isArray(obj.customMatchers)) {
    for (const [k, v] of Object.entries(/** @type {Record<string, unknown>} */ (obj.customMatchers))) {
      if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) && !RESERVED_WEAK_MATCHERS.has(k) && typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5) {
        customMatchersObj[k] = v;
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    config: {
      ...DEFAULT_AITEST_CONFIG,
      ...obj,
      assertFunctionNames: rawNames,
      criticalTags: rawCriticalTags,
      maxFlaky: typeof obj.maxFlaky === 'number' ? obj.maxFlaky : DEFAULT_AITEST_CONFIG.maxFlaky,
      maxSkipped: typeof obj.maxSkipped === 'number' ? obj.maxSkipped : DEFAULT_AITEST_CONFIG.maxSkipped,
      maxWaivers: typeof obj.maxWaivers === 'number' ? obj.maxWaivers : DEFAULT_AITEST_CONFIG.maxWaivers,
      maxWaiverDays: typeof obj.maxWaiverDays === 'number' ? obj.maxWaiverDays : DEFAULT_AITEST_CONFIG.maxWaiverDays,
      sourceRepos: Array.isArray(obj.sourceRepos) ? /** @type {string[]} */ (obj.sourceRepos).map((s) => s.trim()).filter(Boolean) : [],
      ...(typeof obj.maxScanFiles === 'number' ? { maxScanFiles: obj.maxScanFiles } : {}),
      apiPrefixes: Array.isArray(obj.apiPrefixes) ? /** @type {string[]} */ (obj.apiPrefixes).map((s) => s.trim()).filter(Boolean) : [],
      ...(observabilityCfg ? { observability: observabilityCfg } : {}),
      ...(codeMapCfg ? { codeMap: codeMapCfg } : {}),
      governance: { protected: [...new Set([...DEFAULT_CONFIG_PROTECTED_GLOBS, ...customProtected])] },
      rules: rulesObj,
      customMatchers: customMatchersObj,
      ...(parityCfg ? { parity: parityCfg } : {}),
      replayAllowedUpstreamHosts: replayHosts,
      lockstepRules,
      memoryPatterns,
    },
  };
}
