// @ts-check
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { findExecutable, runProcess } from './proc.mjs';

const LIMIT_MS = 180000;

/** @param {string} url @param {string} dest @param {typeof fetch} request */
async function directDownload(url, dest, request) {
  const signal = AbortSignal.timeout(LIMIT_MS);
  let next = url;
  for (let hop = 0; hop <= 8; hop++) {
    const res = await request(next, { redirect: 'manual', signal });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      await res.body?.cancel();
      const location = res.headers.get('location');
      if (!location) throw new Error('Missing archive redirect location.');
      const redirect = new URL(location, next);
      if (redirect.protocol !== 'https:') throw new Error('Archive redirects require HTTPS.');
      next = redirect.href;
      continue;
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      throw new Error('Archive download returned HTTP ' + res.status);
    }
    await pipeline(Readable.fromWeb(/** @type {import('node:stream/web').ReadableStream} */ (res.body)), fs.createWriteStream(dest, { mode: 0o600 }), { signal });
    return;
  }
  throw new Error('Too many archive redirects.');
}

/** @param {string} url @param {string} dest @param {NodeJS.ProcessEnv} env @param {typeof fetch} [fetchImpl] */
export async function downloadArchive(url, dest, env, fetchImpl) {
  const source = new URL(url);
  const loopbackHttp = source.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(source.hostname);
  if ((!loopbackHttp && source.protocol !== 'https:') || source.username || source.password) {
    throw new Error('Archive URL must use HTTPS or loopback HTTP and contain no embedded credentials.');
  }
  const curl = !fetchImpl && await findExecutable(process.platform === 'win32' ? 'curl.exe' : 'curl');
  const proxy = env.https_proxy || env.HTTPS_PROXY || env.npm_config_https_proxy || env.npm_config_proxy;
  if (!curl && !fetchImpl && (proxy || env.http_proxy || env.HTTP_PROXY || env.all_proxy || env.ALL_PROXY)) {
    throw new Error('Install curl for proxy downloads or supply the official archive with --from-file.');
  }
  for (let attempt = 1; ; attempt++) {
    try {
      if (curl) {
        const result = await runProcess(curl.path, ['-q', '--proto', loopbackHttp ? '=http,https' : '=https',
          '--proto-redir', '=https', '--fail', '--silent', '--show-error', '--location', '--max-redirs', '8',
          '--connect-timeout', '20', '--max-time', String(LIMIT_MS / 1000), '--output', dest, '--', url],
        { env: { ...env, https_proxy: proxy, http_proxy: env.http_proxy || env.HTTP_PROXY || env.npm_config_proxy }, timeoutMs: LIMIT_MS + 5000 });
        if (result.code !== 0) throw new Error('Archive download failed (curl ' + result.code + ') from ' + source.host);
      } else {
        await directDownload(url, dest, fetchImpl || fetch);
      }
      return;
    } catch (error) {
      fs.rmSync(dest, { force: true });
      if (attempt === 3) throw error;
      await delay(attempt * 300);
    }
  }
}
