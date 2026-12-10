// @ts-check
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { TRACE_EVENT_LIMIT, TRACE_PROPERTIES, replayEvents } from './trace-model.mjs';
/** @import { FailureTrace } from './trace-model.mjs' */

const MAX_BYTES = 128 * 1024;
export const TRACE_ID_PATTERN = '^exp_[0-9a-f]{12}(?:\\.(?:noDocumentHttpErrors|noUncaughtPageErrors))?$';
const traceIdPattern = new RegExp(TRACE_ID_PATTERN);

/** @param {string} qaDir @param {boolean} create */
function directory(qaDir, create) {
  let dir = fs.realpathSync(qaDir);
  for (const child of ['reports', 'explore-traces']) {
    dir = path.join(dir, child);
    if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory()) throw new Error('Expected a local trace directory.');
  }
  return dir;
}

/** @param {FailureTrace} trace */
function checksum(trace) {
  return createHash('sha256').update(JSON.stringify(trace)).digest('hex');
}

/** @param {FailureTrace} trace */
export function traceId(trace) {
  return trace.property ? `${trace.snapshotId}.${trace.property}` : trace.snapshotId;
}

/** @param {string} file */
function readBoundedFile(file) {
  if (!fs.lstatSync(file).isFile()) throw new Error('Expected a regular trace file.');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('Unsupported trace file size or type.');
    const buffer = Buffer.alloc(stat.size + 1);
    let used = 0;
    while (used < buffer.length) {
      const n = fs.readSync(fd, buffer, used, buffer.length - used, null);
      if (!n) break;
      used += n;
    }
    if (used !== stat.size) throw new Error('Trace file changed while reading.');
    return buffer.toString('utf8', 0, used);
  } finally {
    fs.closeSync(fd);
  }
}

/** @param {string} qaDir @param {FailureTrace} trace */
export function saveTrace(qaDir, trace) {
  const id = traceId(trace);
  if (!traceIdPattern.test(id)) throw new Error('Invalid trace ID.');
  const dir = directory(qaDir, true);
  const dest = path.join(dir, id + '.json');
  const tmp = path.join(dir, randomUUID() + '.tmp');
  const contents = JSON.stringify({ sha256: checksum(trace), trace }) + '\n';
  try {
    fs.writeFileSync(tmp, contents, { flag: 'wx', mode: 0o600 });
    try {
      fs.linkSync(tmp, dest);
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
      if (readBoundedFile(dest) !== contents) throw new Error('A different trace already uses this ID.');
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return dest;
}

/** @param {unknown} value @param {number} min @param {number} max */
function integerInRange(value, min, max) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

/** @param {any} entry @param {number} observedEvents */
function validEvent(entry, observedEvents) {
  if (!entry || !integerInRange(entry.event, 1, observedEvents)) return false;
  if (entry.route !== null && !integerInRange(entry.route, 1, TRACE_EVENT_LIMIT)) return false;
  const fields = Object.keys(entry).length;
  if (entry.kind === 'page-error') return fields === 3;
  return entry.kind === 'document' && fields === 4 && integerInRange(entry.httpStatus, 100, 999);
}

/** @param {string} qaDir @param {string} id @returns {FailureTrace} */
export function loadTrace(qaDir, id) {
  if (!traceIdPattern.test(id)) throw new Error('Expected an explore snapshot or minimized trace ID.');
  const json = readBoundedFile(path.join(directory(qaDir, false), id + '.json'));
  let envelope;
  try {
    envelope = JSON.parse(json);
  } catch {
    throw new Error('Invalid trace JSON.');
  }
  const { sha256, trace } = envelope ?? {};
  if (trace?.schemaVersion !== 1 || typeof sha256 !== 'string' || sha256 !== checksum(trace)) {
    throw new Error('Trace version or checksum mismatch.');
  }
  if (typeof trace.snapshotId !== 'string' || !/^exp_[0-9a-f]{12}$/.test(trace.snapshotId)
    || (trace.property !== null && !TRACE_PROPERTIES.includes(trace.property)) || traceId(trace) !== id) {
    throw new Error('Invalid trace identity.');
  }
  if (!integerInRange(trace.observedEvents, 1, Number.MAX_SAFE_INTEGER)
    || !Array.isArray(trace.events) || trace.events.length > TRACE_EVENT_LIMIT) throw new Error('Invalid trace length.');
  if (trace.property === null && trace.observedEvents !== trace.events.length) {
    throw new Error('Incomplete trace: the full event stream is required for replay.');
  }
  if (trace.property !== null && trace.events.length !== 1) throw new Error('Invalid minimized trace length.');
  for (const [index, entry] of trace.events.entries()) {
    if (!validEvent(entry, trace.observedEvents) || (trace.property === null && entry.event !== index + 1)) {
      throw new Error('Invalid observation in trace.');
    }
  }
  const findings = replayEvents(trace.events);
  const target = /** @type {keyof typeof findings | null} */ (trace.property);
  const hasFailure = target ? findings[target].count === 1 : TRACE_PROPERTIES.some((p) => findings[p].count > 0);
  if (!hasFailure || !isDeepStrictEqual(trace.expected, findings)) throw new Error('Replay diverged from the recorded property findings.');
  // Return only fields of the supported schema.
  return { schemaVersion: 1, snapshotId: trace.snapshotId, property: trace.property,
    observedEvents: trace.observedEvents, events: trace.events, expected: findings };
}
