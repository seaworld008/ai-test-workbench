// @ts-check
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * MCP Security & Workspace Boundary Enforcement (`M-02`, `M-03`, `M-09`).
 *
 * Security invariants:
 * 1. Client-supplied roots can ONLY narrow (intersect) server-configured workspace roots — NEVER expand them!
 * 2. When no workspace roots are configured at all, fail-closed to `[defaultTarget || process.cwd()]`.
 * 3. Every path argument (`target`, `repo`, `qaDir`, `output`, `results`, `waivers`) is canonicalized
 *    via `realpath` and checked against boundary containment (forbidding absolute or `..` escapes).
 */

/** @param {string | string[] | null | undefined} rawInput @returns {string[]} */
export function parseWorkspaceRoots(rawInput) {
  const roots = [];
  const rawList = Array.isArray(rawInput) ? rawInput : [rawInput];
  const items = rawList
    .flatMap((entry) => String(entry || '').split(','))
    .map((s) => s.trim())
    .filter(Boolean);

  for (const item of items) {
    try {
      if (String(item).startsWith('file://')) {
        roots.push(path.resolve(fileURLToPath(String(item))));
      } else {
        roots.push(path.resolve(String(item)));
      }
    } catch {
      // skip invalid root URI
    }
  }
  return [...new Set(roots)];
}

/** @param {string} p @returns {string} */
export function resolveComparableRealPath(p) {
  const resolved = path.resolve(p);
  const realpathNative =
    typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native : fs.realpathSync;
  try {
    if (fs.existsSync(resolved)) return realpathNative(resolved);
    // Walk up until an existing parent is found to resolve symlinks on not-yet-created output files
    let cur = resolved;
    /** @type {string[]} */
    const tail = [];
    while (!fs.existsSync(cur)) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      tail.unshift(path.basename(cur));
      cur = parent;
    }
    const realBase = fs.existsSync(cur) ? realpathNative(cur) : cur;
    return tail.length > 0 ? path.join(realBase, ...tail) : realBase;
  } catch {
    return resolved;
  }
}

/** @param {string} targetPath @param {string} rootPath @returns {boolean} */
export function isPathWithinRoot(targetPath, rootPath) {
  const normTarget = resolveComparableRealPath(targetPath);
  const normRoot = resolveComparableRealPath(rootPath);
  const targetCmp = process.platform === 'win32' ? normTarget.toLowerCase() : normTarget;
  const rootCmp = process.platform === 'win32' ? normRoot.toLowerCase() : normRoot;
  if (targetCmp === rootCmp) return true;
  const withSep = rootCmp.endsWith(path.sep) ? rootCmp : `${rootCmp}${path.sep}`;
  return targetCmp.startsWith(withSep);
}

/**
 * Enforces MCP workspace root boundary (`M-02`, `M-03`):
 * Fail-closed when `allowedRoots` is empty (defaults to `[process.cwd()]` instead of allowing all!).
 * @param {string | null | undefined} targetPath
 * @param {string[]} allowedRoots
 */
export function isTargetWithinAllowedRoots(targetPath, allowedRoots = []) {
  if (!targetPath) return true;
  const effective = Array.isArray(allowedRoots) && allowedRoots.length > 0 ? allowedRoots : [process.cwd()];
  return effective.some((root) => isPathWithinRoot(targetPath, root));
}

/**
 * Computes effective allowed workspace roots (`M-02`):
 * - Server ceiling = `ctx.workspaceRoots` + `AITEST_MCP_WORKSPACE_ROOTS` (or `[ctx.defaultTarget || process.cwd()]`).
 * - Client roots (`ctx.clientRoots`) can NEVER expand beyond the server ceiling; any client root outside
 *   the server ceiling is discarded, while explicit `--target` / `--workspace-root` / `AITEST_MCP_WORKSPACE_ROOTS`
 *   CLI roots are preserved so a child directory root never locks out the configured parent workspace.
 * @param {Record<string, any>} [ctx]
 */
export function getEffectiveAllowedRoots(ctx = {}) {
  const envRoots = parseWorkspaceRoots(process.env.AITEST_MCP_WORKSPACE_ROOTS || '');
  const ctxServerRoots = ctx.workspaceRoots ? parseWorkspaceRoots(ctx.workspaceRoots) : [];
  const targetRoots = ctx.defaultTarget ? parseWorkspaceRoots(ctx.defaultTarget) : [];
  const serverCeiling = [...new Set([...ctxServerRoots, ...envRoots])];

  const effectiveCeiling =
    serverCeiling.length > 0
      ? serverCeiling
      : targetRoots.length > 0
        ? targetRoots
        : [process.cwd()];

  const clientRoots = Array.isArray(ctx.clientRoots) ? parseWorkspaceRoots(ctx.clientRoots) : [];
  if (clientRoots.length === 0) {
    return effectiveCeiling;
  }

  // Filter client roots to those strictly inside serverCeiling; discard outside roots
  const narrowed = clientRoots.filter((cr) => effectiveCeiling.some((sr) => isPathWithinRoot(cr, sr)));
  if (narrowed.length === 0) {
    return [];
  }
  const explicitCliRoots = [...new Set([...ctxServerRoots, ...envRoots, ...targetRoots])];
  if (explicitCliRoots.length > 0) {
    return [...new Set([...explicitCliRoots, ...narrowed])];
  }
  return narrowed;
}

/** Resolve an actual Atlas input file without falling back to a lexical path.
 * @param {string} value @param {string} baseDir @param {string[]} roots
 */
export function canonicalAtlasInput(value, baseDir, roots) {
  const actual = fs.realpathSync.native(path.resolve(baseDir, value));
  if (!roots.some((root) => {
    const relative = path.relative(root, actual);
    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
  }) || !fs.statSync(actual).isFile()) {
    throw new Error('Atlas input must be a regular file inside an allowed workspace root.');
  }
  return actual;
}

/** @param {string[]} roots */
export function canonicalAtlasRoots(roots) {
  return roots.flatMap((root) => {
    try {
      const real = fs.realpathSync.native(root);
      return fs.statSync(real).isDirectory() ? [real] : [];
    } catch { return []; }
  });
}

/**
 * Validates ALL path arguments (`target`, `repo`, `qaDir`, `output`, `results`, `waivers`) against
 * workspace root boundaries and forbids `..` traversal or absolute overrides in relative parameters (`M-03`).
 * @param {Record<string, any>} args
 * @param {string | null} target
 * @param {string[]} allowedRoots
 */
export function validateToolPathArgs(args, target, allowedRoots) {
  if (allowedRoots.length === 0) {
    return {
      ok: false,
      error:
        '[Workspace Boundary Blocked] Effective allowed workspace roots are empty (client roots did not intersect server roots). Configure --workspace-root or AITEST_MCP_WORKSPACE_ROOTS.',
    };
  }

  if (target && !isTargetWithinAllowedRoots(target, allowedRoots)) {
    return {
      ok: false,
      error: `[Workspace Boundary Blocked] Target "${target}" is outside allowed workspace roots. Add it via --workspace-root or AITEST_MCP_WORKSPACE_ROOTS.`,
      blockedPath: target,
    };
  }

  if (args.repo && !isTargetWithinAllowedRoots(args.repo, allowedRoots)) {
    return {
      ok: false,
      error: `[Workspace Boundary Blocked] Repo "${args.repo}" is outside allowed workspace roots. Add it via --workspace-root or AITEST_MCP_WORKSPACE_ROOTS.`,
      blockedPath: args.repo,
    };
  }
  if (Array.isArray(args.repos)) {
    for (const repoEntry of args.repos) {
      if (repoEntry && !isTargetWithinAllowedRoots(String(repoEntry), allowedRoots)) {
        return {
          ok: false,
          error: `[Workspace Boundary Blocked] Repo "${repoEntry}" in repos[] is outside allowed workspace roots. Add it via --workspace-root or AITEST_MCP_WORKSPACE_ROOTS.`,
          blockedPath: String(repoEntry),
        };
      }
    }
  }

  // Relative sub-path parameters MUST NOT be absolute paths or escape via `..` (`M-03`)
  for (const field of ['qaDir', 'output', 'results', 'waivers', 'corpus']) {
    const val = args[field];
    if (val === undefined || val === null || val === '') continue;
    const raw = String(val);
    if (path.isAbsolute(raw) || raw.includes('\0')) {
      return {
        ok: false,
        error: `[Workspace Boundary Blocked] Parameter "${field}" must be a relative path within the target workspace (got "${raw}").`,
        blockedPath: raw,
      };
    }
    const baseDir = target ? path.resolve(target) : allowedRoots[0];
    const resolved = path.resolve(baseDir, raw);
    const segments = raw.replace(/\\/g, '/').split('/');
    if (segments.includes('..') || !isPathWithinRoot(resolved, baseDir) || !isTargetWithinAllowedRoots(resolved, allowedRoots)) {
      return {
        ok: false,
        error: `[Workspace Boundary Blocked] Parameter "${field}" ("${raw}") escapes target workspace boundary.`,
        blockedPath: raw,
      };
    }
  }

  /** @type {Record<string, string>} */
  const atlasPaths = {};
  for (const field of ['schemaPath', 'semanticRulesPath','comparePath']) {
    const val = args[field];
    if (val === undefined || val === null || val === '') continue;
    const raw = String(val);
    if (raw.includes('\0')) {
      return {
        ok: false,
        error: `[Workspace Boundary Blocked] Parameter "${field}" contains invalid NUL byte.`,
        blockedPath: raw,
      };
    }
    const baseDir = target ? path.resolve(target) : allowedRoots[0];
    try {
      atlasPaths[field] = canonicalAtlasInput(raw.trim(), baseDir, canonicalAtlasRoots(allowedRoots));
    } catch {
      return {
        ok: false,
        error: `[Workspace Boundary Blocked] Parameter "${field}" ("${raw}") is outside allowed workspace roots. Add it via --workspace-root or AITEST_MCP_WORKSPACE_ROOTS.`,
        blockedPath: raw,
      };
    }
  }

  return { ok: true, error: null, atlasPaths };
}

/** @param {string | null | undefined} host @returns {boolean} */
export function isLoopbackHost(host) {
  return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(String(host || '127.0.0.1').toLowerCase());
}

/**
 * Validates HTTP `Host` header against exact `host:port` (or canonical loopback hostnames at listening port)
 * to prevent DNS Rebinding against `GET /sse` and `/mcp` (`WU-03`).
 * @param {string | string[] | undefined | null} hostHeader
 * @param {string} bindHost
 * @param {number | null | undefined} listenPort
 * @param {string[]} [extraHosts]
 * @returns {boolean}
 */
export function isAllowedHttpHost(hostHeader, bindHost, listenPort, extraHosts = []) {
  if (!hostHeader || Array.isArray(hostHeader)) return false;
  const raw = String(hostHeader).trim().toLowerCase();
  if (!raw || /[/\s@\\]/.test(raw)) return false;

  const port = listenPort && Number.isInteger(listenPort) && listenPort > 0 ? listenPort : null;
  const configuredExtra = [
    ...extraHosts,
    ...String(process.env.AITEST_MCP_ALLOWED_HOSTS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  ].map((h) => h.toLowerCase());

  if (configuredExtra.includes(raw)) return true;

  if (isLoopbackHost(bindHost)) {
    const loopbackBases = ['127.0.0.1', 'localhost', '[::1]'];
    if (port) {
      if (loopbackBases.some((b) => raw === `${b}:${port}`)) return true;
      if ((port === 80 || port === 443) && loopbackBases.includes(raw)) return true;
      return false;
    }
    return loopbackBases.some((b) => raw === b || raw.startsWith(`${b}:`));
  }

  const normalizedBind = String(bindHost || '').toLowerCase();
  if (port) {
    return raw === `${normalizedBind}:${port}` || ((port === 80 || port === 443) && raw === normalizedBind);
  }
  return raw === normalizedBind || raw.startsWith(`${normalizedBind}:`);
}

/**
 * Enforces `application/json` media type on POST requests (`WU-03`, `415 Unsupported Media Type`).
 * @param {string | string[] | undefined | null} contentTypeHeader
 * @returns {boolean}
 */
export function hasJsonContentType(contentTypeHeader) {
  if (!contentTypeHeader || Array.isArray(contentTypeHeader)) return false;
  const mime = String(contentTypeHeader).split(';')[0].trim().toLowerCase();
  return mime === 'application/json' || mime.endsWith('+json');
}

/**
 * Strips host filesystem absolute paths before sending HTTP transport errors back to clients.
 * @param {string} msg
 * @returns {string}
 */
export function sanitizeHttpErrorMessage(msg) {
  return String(msg || '')
    .replace(/\b[A-Za-z]:\\[^\s"'`,;)]+/g, '<HOST_PATH>')
    .replace(/\/(?:Users|home|tmp|var|etc|opt|srv|root)\/[^\s"'`,;)]+/g, '<HOST_PATH>');
}

/**
 * Reads an HTTP request body up to `maxBytes` (`M-09`).
 * @param {import('node:http').IncomingMessage} req
 * @param {number} [maxBytes]
 * @returns {Promise<string>}
 */
export function readHttpBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    /** @type {Buffer[]} */
    const chunks = [];
    req.on('data', (/** @type {Buffer} */ chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.pause();
        chunks.length = 0;
        reject(Object.assign(new Error('Request body too large'), { code: 'REQUEST_TOO_LARGE' }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
    req.on('aborted', () => reject(new Error('Request aborted')));
  });
}

/**
 * Writes a JSON HTTP response safely.
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 * @param {Record<string, string>} [extraHeaders]
 */
export function sendHttpJson(res, status, body, extraHeaders = {}) {
  if (res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
    ...extraHeaders,
  });
  res.end(payload);
}

/**
 * Constant-time Bearer token check via SHA-256 digest (`M-09`).
 * @param {string | string[] | null | undefined} authHeader
 * @param {string} expectedToken
 * @returns {boolean}
 */
export function verifyBearerTokenConstantTime(authHeader, expectedToken) {
  const expectedFull = `Bearer ${expectedToken}`;
  const actualHash = crypto.createHash('sha256').update(String(authHeader || ''), 'utf8').digest();
  const expectedHash = crypto.createHash('sha256').update(expectedFull, 'utf8').digest();
  return crypto.timingSafeEqual(actualHash, expectedHash);
}

/**
 * Validates HTTP `Origin` header for DNS-rebinding & cross-port CSRF protection (`VULN-10`, v6.2.1).
 * When running without `AITEST_MCP_TOKEN`, forbids cross-port loopback browser origins (must match `listenPort` or explicit allowlist).
 * @param {string | null | undefined} originHeader
 * @param {string[]} [extraOrigins]
 * @param {{ listenPort?: number | null, hasAuthToken?: boolean }} [options]
 * @returns {boolean}
 */
export function isAllowedHttpOrigin(originHeader, extraOrigins = [], options = {}) {
  if (!originHeader) return true;
  try {
    const parsed = new URL(originHeader);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const configured = [
      ...extraOrigins,
      ...String(process.env.AITEST_MCP_ALLOWED_ORIGINS || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ];
    if (configured.some((allowed) => parsed.origin.toLowerCase() === allowed.toLowerCase())) {
      return true;
    }
    const hostname = parsed.hostname.toLowerCase();
    if (['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostname)) {
      if (options.hasAuthToken) return true;
      const port = options.listenPort && Number.isInteger(options.listenPort) ? String(options.listenPort) : null;
      if (port) {
        const originPort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
        return originPort === port;
      }
      return false;
    }
    return false;
  } catch {
    return false;
  }
}
