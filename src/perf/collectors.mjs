// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { resolvePlaywrightPackage } from '../core/playwright-resolve.mjs';
import { redactSecrets } from '../core/redact.mjs';
import { describeNavigationFailure } from '../explore/route-arrival.mjs';
import {
  detectEnvelopeBusinessError,
  redactEndpointUrl,
  shouldSilentlyAbortThirdPartyHost,
} from '../explore/safety.mjs';
import { computeNextRedirectRequest, MAX_REDIRECT_HOPS, REDIRECT_STATUSES } from '../kernel/target-redirect.mjs';
import { checkOutgoingRequestSafety } from '../origin-guard.mjs';
import { computeLatencyPercentiles, medianOfNullable, p75OfNullable } from './budget.mjs';

/** @param {string} p */
function readJsonSafe(p) {
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Profiles routes in Chromium using pre-injected `PerformanceObserver({ buffered: true })` for real LCP / CLS / INP (`P-01`),
 * plus multi-sample median/P75 aggregation and optional CDP CPU throttling (`P-02`).
 * @param {string} qaDir
 * @param {string} baseURL
 * @param {string[]} routes
 * @param {{ samples?: number | string, throttle?: boolean, guardConfig?: Record<string, any> }} [options]
 */
export async function runBrowserPerfProfile(qaDir, baseURL, routes, options = {}) {
  const pwPkg = resolvePlaywrightPackage(qaDir);
  if (!pwPkg) return [];

  const samplesPerRoute = Math.min(7, Math.max(1, Number(options.samples || 2)));
  const cpuSlowdownRate = options.throttle ? 4 : 1;

  const { chromium } = await import(pathToFileURL(pwPkg).href);
  const browser = await chromium.launch({ headless: true });
  const userAuthPath = path.join(qaDir, 'playwright', '.auth', 'user.json');
  const sessionAuthPath = path.join(qaDir, 'playwright', '.auth', 'session.json');
  const sessionData = readJsonSafe(sessionAuthPath);
  const metricsList = [];

  try {
    /** @type {Record<string, any>} */
    const ctxOpts = { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' };
    if (readJsonSafe(userAuthPath)) ctxOpts.storageState = userAuthPath;
    const context = await browser.newContext(ctxOpts);

    const guardCfg = options.guardConfig;
    if (guardCfg) {
      if (typeof context.routeWebSocket === 'function') {
        await context.routeWebSocket('**/*', (/** @type {any} */ ws) => {
          if (shouldSilentlyAbortThirdPartyHost(ws.url(), guardCfg)) {
            void ws.close({ code: 1008, reason: 'Third-party host aborted silently' });
            return;
          }
          const wsCheck = checkOutgoingRequestSafety('GET', ws.url(), {
            ...guardCfg,
            strictReadonly: true,
          });
          if (wsCheck.blocked) {
            void ws.close({ code: 1008, reason: 'Blocked by AI Test Workbench perf egress guard' });
            return;
          }
          ws.connectToServer();
        });
      }
      await context.route('**/*', async (/** @type {any} */ route) => {
        const req = route.request();
        let curMethod = req.method().toUpperCase();
        let curUrl = req.url();
        let curHeaders = { ...req.headers() };
        if (shouldSilentlyAbortThirdPartyHost(curUrl, guardCfg)) {
          await route.abort('blockedbyclient');
          return;
        }
        const initCheck = checkOutgoingRequestSafety(curMethod, curUrl, {
          ...guardCfg,
          strictReadonly: true,
        });
        if (initCheck.blocked) {
          await route.abort('blockedbyclient');
          return;
        }
        if (!/^https?:/i.test(curUrl)) {
          await route.continue();
          return;
        }
        try {
          for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
            const res =
              hop === 0
                ? await route.fetch({ maxRedirects: 0, headers: curHeaders })
                : await context.request.fetch(curUrl, {
                    method: curMethod,
                    headers: curHeaders,
                    maxRedirects: 0,
                  });
            const status = res.status();
            const location = res.headers()?.location;
            if (REDIRECT_STATUSES.has(status) && location) {
              if (hop >= MAX_REDIRECT_HOPS) {
                await route.abort('blockedbyclient');
                return;
              }
              const next = computeNextRedirectRequest(curMethod, status, location, curUrl, curHeaders);
              const hopCheck = checkOutgoingRequestSafety(next.method, next.url, {
                ...guardCfg,
                strictReadonly: true,
              });
              if (hopCheck.blocked) {
                await route.abort('blockedbyclient');
                return;
              }
              curMethod = next.method;
              curUrl = next.url;
              curHeaders = next.headers;
              continue;
            }
            if (hop === 0) {
              await route.fulfill({ response: res });
            } else {
              await route.fulfill({ status, headers: res.headers(), body: await res.body() });
            }
            return;
          }
        } catch {
          try {
            await route.abort('failed');
          } catch {
            // ignore on closed browser
          }
        }
      });
    }

    await context.addInitScript(
      (/** @type {{ sessionPayload: any }} */ { sessionPayload }) => {
        if (sessionPayload?.origin && Array.isArray(sessionPayload.entries) && window.location.origin === sessionPayload.origin) {
          for (const [k, v] of sessionPayload.entries) window.sessionStorage.setItem(k, v);
        }
        try {
          const nowStr = String(Date.now());
          for (const k of ['lastRecordTime', 'lastActiveTime']) {
            const cur = window.localStorage.getItem(k);
            if (cur !== null && /^\d+$/.test(cur.trim())) window.localStorage.setItem(k, nowStr);
          }
        } catch {
          // ignore opaque origin storage restriction
        }

        const anyWin = /** @type {any} */ (window);
        anyWin.__aitestWebVitals = { lcpMs: null, fcpMs: null, cls: 0, inpMs: null };
        /** @param {Record<string, any>} opts @param {(entries: PerformanceEntry[]) => void} cb */
        const observeSafe = (opts, cb) => {
          try {
            new PerformanceObserver((list) => cb(list.getEntries())).observe(/** @type {any} */ (opts));
          } catch {
            // ignore unsupported PerformanceObserver entry type
          }
        };
        observeSafe({ type: 'largest-contentful-paint', buffered: true }, (entries) => {
          for (const e of entries) {
            const ts = /** @type {any} */ (e).renderTime || /** @type {any} */ (e).loadTime || e.startTime;
            if (typeof ts === 'number') anyWin.__aitestWebVitals.lcpMs = Math.round(ts);
          }
        });
        observeSafe({ type: 'paint', buffered: true }, (entries) => {
          for (const e of entries) {
            if (e.name === 'first-contentful-paint') anyWin.__aitestWebVitals.fcpMs = Math.round(e.startTime);
          }
        });
        observeSafe({ type: 'layout-shift', buffered: true }, (entries) => {
          for (const e of entries) {
            const s = /** @type {any} */ (e);
            if (!s.hadRecentInput && typeof s.value === 'number') anyWin.__aitestWebVitals.cls += s.value;
          }
        });
        observeSafe({ type: 'event', durationThreshold: 16, buffered: true }, (entries) => {
          for (const e of entries) {
            if (/** @type {any} */ (e).interactionId && typeof e.duration === 'number') {
              anyWin.__aitestWebVitals.inpMs = Math.max(anyWin.__aitestWebVitals.inpMs ?? 0, Math.round(e.duration));
            }
          }
        });
      },
      { sessionPayload: sessionData }
    );

    const page = await context.newPage();
    let cdp = null;
    try {
      cdp = await context.newCDPSession(page);
      await cdp.send('Performance.enable');
      if (cpuSlowdownRate > 1) {
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuSlowdownRate });
      }
    } catch {
      cdp = null;
    }

    for (const rPath of routes) {
      const targetUrl = new URL(rPath, baseURL).toString();
      /** @type {Array<{ ttfbMs: number | null, domReadyMs: number | null, loadMs: number | null, fcpMs: number | null, lcpMs: number | null, inpMs: number | null, cls: number, domNodes: number, transferKb: number, jsHeapMb: number | null }>} */
      const sampleRuns = [];
      /** @type {Array<{ endpoint: string, count: number }>} */
      let lastDuplicateApis = [];
      /** @type {Array<{ endpoint: string, status: number, ms: number }>} */
      let lastSlowestApis = [];
      /** @type {{ failedSamples: number, httpStatus: number | null, firstFailure: string | null }} */
      const navigation = { failedSamples: 0, httpStatus: null, firstFailure: null };

      for (let sIdx = 0; sIdx < samplesPerRoute; sIdx += 1) {
        /** @type {Map<string, number>} */
        const apiCounts = new Map();
        /** @type {Array<{ endpoint: string, status: number, ms: number }>} */
        const apiDurations = [];

        const onRes = (/** @type {any} */ res) => {
          const rt = res.request().resourceType();
          if (rt === 'xhr' || rt === 'fetch') {
            const clean = redactEndpointUrl(res.url()).split('?')[0];
            apiCounts.set(clean, (apiCounts.get(clean) || 0) + 1);
            const timing = res.request().timing();
            if (timing && timing.responseEnd > 0 && timing.requestTime >= 0) {
              apiDurations.push({ endpoint: clean, status: res.status(), ms: Math.round(timing.responseEnd) });
            }
          }
        };
        page.on('response', onRes);

        /** @type {number | null} */
        let navStatus = null;
        /** @type {string | null} */
        let navError = null;
        try {
          const navRes = await page.goto(targetUrl, { waitUntil: 'load', timeout: 25_000 });
          navStatus = navRes ? navRes.status() : null;
        } catch (err) {
          // Metrics are still collected, but the sample is marked unmeasured below.
          navError = redactSecrets(String(/** @type {Error} */ (err)?.message || err)).split('\n')[0].slice(0, 160);
        }

        try {
          await page.mouse.move(10, 10);
        } catch {
          // ignore
        }

        const navMetrics = await page.evaluate(async () => {
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const anyWin = /** @type {any} */ (window);
          const vitals = anyWin.__aitestWebVitals || { lcpMs: null, fcpMs: null, cls: 0, inpMs: null };

          if (vitals.lcpMs === null) {
            await new Promise((resolve) => {
              try {
                const obs = new PerformanceObserver((list) => {
                  for (const e of list.getEntries()) {
                    const anyE = /** @type {any} */ (e);
                    const ts = anyE.renderTime || anyE.loadTime || e.startTime;
                    if (typeof ts === 'number') vitals.lcpMs = Math.round(ts);
                  }
                });
                obs.observe({ type: 'largest-contentful-paint', buffered: true });
                setTimeout(() => {
                  obs.disconnect();
                  resolve(null);
                }, 100);
              } catch {
                resolve(null);
              }
            });
          }

          const browserPerf = /** @type {any} */ (globalThis.performance);
          const nav = browserPerf.getEntriesByType('navigation')[0];
          const paints = browserPerf.getEntriesByType('paint') || [];
          const fcp = paints.find((/** @type {any} */ p) => p.name === 'first-contentful-paint');
          const resources = browserPerf.getEntriesByType('resource') || [];
          const transferBytes = resources.reduce((/** @type {number} */ sum, /** @type {any} */ r) => sum + (r.transferSize || 0), 0);

          return {
            ttfbMs: nav ? Math.round(nav.responseStart) : null,
            domReadyMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
            loadMs: nav ? Math.round(nav.loadEventEnd) : null,
            fcpMs: vitals.fcpMs ?? (fcp ? Math.round(fcp.startTime) : null),
            lcpMs: vitals.lcpMs,
            inpMs: vitals.inpMs,
            cls: Number((vitals.cls || 0).toFixed(4)),
            domNodes: document.getElementsByTagName('*').length,
            transferKb: Math.round(transferBytes / 1024),
          };
        });

        let jsHeapMb = null;
        if (cdp) {
          try {
            const { metrics } = await cdp.send('Performance.getMetrics');
            const heap = metrics.find((/** @type {any} */ m) => m.name === 'JSHeapUsedSize');
            if (heap) jsHeapMb = Number((heap.value / (1024 * 1024)).toFixed(2));
          } catch {
            // ignore unsupported CDP metric
          }
        }

        page.off('response', onRes);
        lastDuplicateApis = [...apiCounts.entries()]
          .filter(([, cnt]) => cnt >= 2)
          .map(([ep, count]) => ({ endpoint: ep, count }));
        apiDurations.sort((a, b) => b.ms - a.ms);
        lastSlowestApis = apiDurations.slice(0, 5);

        sampleRuns.push({ ...navMetrics, jsHeapMb });
        const failure = describeNavigationFailure(targetUrl, page.url(), navStatus, navError);
        if (failure) {
          navigation.failedSamples++;
          navigation.firstFailure ??= failure;
        }
        if (navStatus !== null) navigation.httpStatus = navStatus;
      }

      const lastSample = sampleRuns[sampleRuns.length - 1];
      metricsList.push({
        route: rPath,
        samples: sampleRuns.length,
        ttfbMs: medianOfNullable(sampleRuns.map((s) => s.ttfbMs)),
        domReadyMs: medianOfNullable(sampleRuns.map((s) => s.domReadyMs)),
        loadMs: medianOfNullable(sampleRuns.map((s) => s.loadMs)),
        fcpMs: medianOfNullable(sampleRuns.map((s) => s.fcpMs)),
        lcpMs: medianOfNullable(sampleRuns.map((s) => s.lcpMs)),
        lcpP75Ms: p75OfNullable(sampleRuns.map((s) => s.lcpMs)),
        inpMs: medianOfNullable(sampleRuns.map((s) => s.inpMs)),
        cls: medianOfNullable(sampleRuns.map((s) => s.cls)) ?? 0,
        domNodes: lastSample.domNodes,
        transferKb: lastSample.transferKb,
        jsHeapMb: medianOfNullable(sampleRuns.map((s) => s.jsHeapMb)),
        duplicateApisCount: lastDuplicateApis.length,
        duplicateApis: lastDuplicateApis,
        slowestApis: lastSlowestApis,
        navigation,
      });
    }
  } finally {
    await browser.close();
  }

  return metricsList;
}

/**
 * @param {string} endpointUrl
 * @param {number} concurrency
 * @param {number} iterations
 * @param {Record<string, any>} [guardConfig]
 */
export async function runReadOnlyApiBenchmark(endpointUrl, concurrency, iterations, guardConfig = {}) {
  /** @type {number[]} */
  const latencies = [];
  let errors = 0;
  let envelopeErrors = 0;
  let issued = 0;
  const wallStart = performance.now();

  const fetchValidated = async (/** @type {string} */ startUrl) => {
    let curMethod = 'GET';
    let curUrl = startUrl;
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
      const check = checkOutgoingRequestSafety(curMethod, curUrl, {
        ...guardConfig,
        strictReadonly: true,
      });
      if (check.blocked) {
        throw new Error(`[AI Test Workbench Perf Guard] ${check.reason}`);
      }
      const res = await fetch(curUrl, { method: curMethod, redirect: 'manual' });
      const location = res.headers.get('location');
      if (REDIRECT_STATUSES.has(res.status) && location) {
        if (hop >= MAX_REDIRECT_HOPS) {
          throw new Error(`[AI Test Workbench Perf Guard] Exceeded ${MAX_REDIRECT_HOPS} redirect hops`);
        }
        const next = computeNextRedirectRequest(curMethod, res.status, location, curUrl, {});
        curMethod = next.method;
        curUrl = next.url;
        continue;
      }
      return res;
    }
    throw new Error(`[AI Test Workbench Perf Guard] Exceeded ${MAX_REDIRECT_HOPS} redirect hops`);
  };

  const worker = async () => {
    while (issued < iterations) {
      const myIdx = issued;
      issued += 1;
      if (myIdx >= iterations) break;
      const t0 = performance.now();
      try {
        const res = await fetchValidated(endpointUrl);
        const contentType = String(res.headers.get('content-type') || '');
        let parsedJson = null;
        if (/application\/json/i.test(contentType)) {
          const text = await res.text();
          try {
            parsedJson = JSON.parse(text);
          } catch {
            // ignore non-JSON body
          }
        } else {
          await res.arrayBuffer();
        }
        latencies.push(performance.now() - t0);
        const envCheck = detectEnvelopeBusinessError(res.status, parsedJson);
        if (res.status >= 500 || (envCheck.isError && Number(envCheck.code) >= 500)) {
          errors += 1;
        }
        if (envCheck.isError && res.status < 500) {
          envelopeErrors += 1;
        }
      } catch {
        latencies.push(performance.now() - t0);
        errors += 1;
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const wallSec = Math.max(0.001, (performance.now() - wallStart) / 1000);
  const stats = computeLatencyPercentiles(latencies);

  return {
    endpoint: redactEndpointUrl(endpointUrl),
    method: 'GET',
    concurrency,
    totalRequests: latencies.length,
    errorCount: errors,
    envelopeErrorCount: envelopeErrors,
    errorRate: latencies.length > 0 ? Number((errors / latencies.length).toFixed(4)) : 0,
    rps: Number((latencies.length / wallSec).toFixed(2)),
    ...stats,
  };
}
