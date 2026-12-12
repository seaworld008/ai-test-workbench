// @ts-check
import { createHash } from 'node:crypto';
import { redactSecrets } from '../core/redact.mjs';
import { isLoopbackHttpUrl } from '../core/runtime-config.mjs';
import { sanitizeUntrustedCodeMetadata } from '../mcp-hub/auditor.mjs';

/** @param {unknown} value */
export const fingerprint = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** @param {string} value */
const safe = (value) => sanitizeUntrustedCodeMetadata(redactSecrets(value)).slice(0, 100);

/** Only numbered, prevalidated actions are selectable. No URLs, request content, DOM text or code are sent.
 * @param {any[]} candidates @param {any} history @param {any} options */
export async function decide(candidates, history, options) {
  const { env = process.env, hostPlan, signal } = options;
  const base = env.AITEST_AI_BASE_URL;
  const name = env.AITEST_AI_MODEL;
  const contract = candidates
    .slice(0, 80)
    .map((c, i) => ({
      id: i,
      kind: c.kind,
      priority: c.tier,
      tests: c.tests,
      observed: c.observed,
      changes: c.changed,
      signals: c.signals,
      previousFailures: history[c.id]?.failures || 0,
    }));
  const prompt =
    'Choose high risk test actions in order. Return only JSON {"priority":[0],"strategy":"explore"} with valid unique integer IDs. Strategy: explore for missing flows, full for high uncertainty, impact for focused regression. ' +
    JSON.stringify(contract);
  const evidence = {
    llmCalls: 0,
    models: /** @type {string[]} */ ([]),
    promptHashes: /** @type {string[]} */ ([]),
    mode: 'deterministic',
    decisionHash: '',
    failure: '',
    usage: 0,
  };
  let choice = hostPlan;
  if (hostPlan) evidence.mode = 'host';
  else if (base && name && contract.length) {
    try {
      const url = new URL(base.replace(/\/+$/, '') + '/chat/completions');
      if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !isLoopbackHttpUrl(url.href)))
        throw Error();
      evidence.llmCalls++;
      evidence.models.push(safe(name));
      evidence.promptHashes.push(fingerprint(prompt));
      const response = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([AbortSignal.timeout(90000), ...(signal ? [signal] : [])]),
        headers: {
          'content-type': 'application/json',
          ...(env.AITEST_AI_API_KEY ? { authorization: 'Bearer ' + env.AITEST_AI_API_KEY } : {}),
        },
        body: JSON.stringify({
          model: name,
          temperature: 0,
          max_tokens: 512,
          ...(env.AITEST_AI_FORMAT === 'text'
            ? {}
            : {
                response_format: {
                  type: 'json_schema',
                  json_schema: {
                    name: 'test_plan',
                    strict: true,
                    schema: {
                      type: 'object',
                      properties: {
                        priority: { type: 'array', items: { type: 'integer' } },
                        strategy: { type: 'string', enum: ['explore', 'full', 'impact'] },
                      },
                      required: ['priority', 'strategy'],
                      additionalProperties: false,
                    },
                  },
                },
              }),
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      if (!response.ok || !response.body) throw Error();
      const reader = response.body.getReader();
      let raw = '';
      const decoder = new TextDecoder();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        raw += decoder.decode(value, { stream: true });
        if (raw.length > 65536) {
          await reader.cancel();
          throw Error();
        }
      }
      const result = JSON.parse(raw + decoder.decode());
      evidence.usage = Number(result.usage?.total_tokens) || 0;
      choice = JSON.parse(result.choices[0].message.content.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
      evidence.mode = 'model';
    } catch {
      signal?.throwIfAborted();
      evidence.failure = 'model-unavailable-or-invalid';
    }
  }
  const ids = choice?.priority;
  if (
    choice &&
    (!Array.isArray(ids) ||
      ids.length > contract.length ||
      new Set(ids).size !== ids.length ||
      !ids.every((i) => Number.isInteger(i) && i >= 0 && i < contract.length) ||
      !['explore', 'full', 'impact'].includes(choice.strategy))
  ) {
    evidence.failure = 'invalid-decision';
    evidence.mode = 'deterministic';
    choice = null;
  }
  // Never subtract required tests. A model can expand the scope, or prioritize new tests.
  const ordered = [...new Set([...(choice?.priority || []).map((/** @type {number} */ i) => candidates[i]), ...candidates])];
  const strategy = choice?.strategy || (history.regression ? 'full' : 'impact');
  evidence.decisionHash = fingerprint({ strategy, ids: ordered.map((c) => c.id) });
  return { ordered, strategy, evidence, actions: contract };
}

/** Update only scheduling weights. Compare prior risk ordering against a uniform
 * ordering using an independent, later result. Never learn expected values.
 * @param {any} memory @param {any[]} cases @param {any[]} results @param {string} runId */
export function learn(memory, cases, results, runId) {
  if (!runId || memory.lastRun === runId) return memory;
  const next = { ...memory, lastRun: runId };
  const ranking = [...cases].sort((a, b) => (memory[b.id]?.weight || 0) - (memory[a.id]?.weight || 0));
  const failed = new Set();
  for (const c of cases) {
    const rows = results.filter((t) => String(t.title || t.specTitle).includes(c.id));
    if (!rows.length || rows.some((t) => t.status === 'skipped')) continue;
    const fail = rows.some((t) => t.status === 'unexpected' || t.status === 'flaky');
    const prev = memory[c.id] || {};
    const failures = (prev.failures || 0) + Number(fail);
    const runs = (prev.runs || 0) + 1;
    if (fail) failed.add(c.id);
    next[c.id] = { failures, runs, lastRun: runId, weight: 0, proposed: Math.round((100 * failures) / runs), lastFailed: fail };
  }
  const proposed = [...cases].sort((a, b) => (memory[b.id]?.proposed || 0) - (memory[a.id]?.proposed || 0));
  /** @param {any[]} order */
  const cost = (order) => order.reduce((s, c, i) => s + (failed.has(c.id) ? i + 1 : 0), 0);
  const adopted = Boolean(memory.lastRun && failed.size && cost(proposed) < cost(ranking));
  const rollback = Boolean(failed.size && cost(ranking) > cost(cases));
  for (const c of cases)
    if (next[c.id])
      next[c.id] = { ...next[c.id], weight: rollback ? 0 : adopted ? memory[c.id]?.proposed || 0 : memory[c.id]?.weight || 0 };
  next.review = { adopted: adopted && !rollback, rollback, evaluated: results.length, failed: failed.size };
  next.regression = failed.size > 0;
  return next;
}
