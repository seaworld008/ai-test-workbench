import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

const root = new URL('../', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('upstream/manifest.json', root), 'utf8'));
const semver = /^v?(\d+)\.(\d+)\.(\d+)$/;
const revision = /^\d{4}-\d{2}-\d{2}$/;
const levels = { current: 0, patch: 1, minor: 2, major: 3, revision: 3, none: 4 };
const reads = new Map();

function readRepoFile(name) {
  if (!reads.has(name)) reads.set(name, readFile(new URL(name, root), 'utf8'));
  return reads.get(name);
}

function versionParts(version) {
  const match = semver.exec(version);
  if (!match) throw new Error(`Expected a stable release version, got ${JSON.stringify(version)}`);
  return match.slice(1).map(Number);
}

function updateLevel(pinned, latest) {
  if (revision.test(pinned)) {
    if (!revision.test(latest)) throw new Error('Upstream MCP protocol revision is invalid');
    return latest > pinned ? 'revision' : latest === pinned ? 'current' : 'ahead';
  }
  const before = versionParts(pinned);
  const after = versionParts(latest);
  const changed = before.findIndex((part, index) => part !== after[index]);
  if (changed === -1) return 'current';
  return before[changed] < after[changed] ? ['major', 'minor', 'patch'][changed] : 'ahead';
}

async function request(source) {
  const res = await fetch(source, {
    headers: { 'User-Agent': 'ai-test-workbench-upstream-check' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`${new URL(source).hostname} returned HTTP ${res.status}`);
  return res;
}

async function latestRelease(entry) {
  const name = entry.source || entry.id;
  if (entry.kind === 'node-lts') {
    const releases = await (await request('https://nodejs.org/dist/index.json')).json();
    const major = entry.version.split('.')[0];
    const newest = releases.find(release => release.lts && release.version.startsWith('v' + major + '.'));
    if (!newest) throw new Error('No matching Node LTS release');
    return newest.version.slice(1);
  }
  if (entry.kind === 'spec') {
    const res = await request(name);
    await res.body?.cancel();
    const version = new URL(res.url).pathname.match(/\/(?:docs|specification)\/(\d{4}-\d{2}-\d{2})(?:\/|$)/)?.[1];
    if (!version) throw new Error('Official MCP version page did not redirect to a dated revision');
    return version;
  }
  if (entry.kind === 'npm') {
    const res = await request(`https://registry.npmjs.org/${encodeURIComponent(name)}/latest`);
    return (await res.json()).version;
  }
  if (entry.kind === 'pypi') {
    const res = await request(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`);
    return (await res.json()).info?.version;
  }
  if (entry.kind === 'github') {
    const res = await request(`https://api.github.com/repos/${name}/releases/latest`);
    return (await res.json()).tag_name?.replace(/^v/, '');
  }
  if (entry.kind === 'mcr') {
    const res = await request(`https://mcr.microsoft.com/v2/${name}/tags/list`);
    const versions = (await res.json()).tags
      .map((tag) => /^v(\d+\.\d+\.\d+)-noble$/.exec(tag)?.[1])
      .filter(Boolean)
      .sort((a, b) => updateLevel(a, b) === 'current' ? 0 : updateLevel(a, b) === 'ahead' ? -1 : 1);
    return versions[0];
  }
  if (entry.kind === 'dockerhub') {
    const res = await request(`https://hub.docker.com/v2/repositories/${name}/tags?page_size=100`);
    const tags = await res.json();
    const versions = tags.results
      .map(({ name: tag }) => tag)
      .filter((tag) => semver.test(tag))
      .sort((a, b) => updateLevel(a, b) === 'current' ? 0 : updateLevel(a, b) === 'ahead' ? -1 : 1);
    return versions[0];
  }
  throw new Error(`Unknown release source ${entry.kind}`);
}

async function verifyPin(entry, { path, keys, match }) {
  const text = await readRepoFile(path);
  if (keys) {
    const pinned = keys.reduce((value, key) => value?.[key], JSON.parse(text));
    if (pinned !== entry.version) throw new Error(`${path}: ${keys.join('/')} is ${pinned ?? 'missing'}`);
    const lockPath = path.replace(/package\.json$/, 'package-lock.json');
    const lock = JSON.parse(await readRepoFile(lockPath));
    const name = keys.at(-1);
    if (lock.packages?.['']?.devDependencies?.[name] !== entry.version ||
        lock.packages?.[`node_modules/${name}`]?.version !== entry.version) {
      throw new Error(`${lockPath}: ${name} does not resolve to ${entry.version}`);
    }
    return;
  }
  const expected = match.replaceAll('{version}', entry.version);
  const lines = expected.startsWith('uses:') ? text.split(/\r?\n/).filter((line) => line.includes(`uses: ${entry.id}@`)) : [];
  if (lines.length ? lines.some((line) => line.trim().replace(/^- +/, '') !== expected) : !text.includes(expected)) {
    throw new Error(`${path} does not match ${expected}`);
  }
}

async function inspect(entry, offline) {
  const base = { id: entry.id, pinned: entry.version, policy: entry.policy, ...(entry.notes ? { notes: entry.notes } : {}) };
  const checks = await Promise.allSettled(entry.pins.map((pin) => verifyPin(entry, pin)));
  const drift = checks.filter((check) => check.status === 'rejected').map((check) => check.reason.message);
  if (drift.length) return { ...base, status: 'drift', details: drift };
  if (offline) return { ...base, status: 'verified' };
  try {
    const latest = await latestRelease(entry);
    return { ...base, latest, status: updateLevel(entry.version, latest) };
  } catch (err) {
    const details = [err.cause?.code ? `${err.message} (${err.cause.code})` : err.message];
    return { ...base, status: 'unavailable', details };
  }
}

const { values } = parseArgs({
  options: {
    offline: { type: 'boolean' },
    json: { type: 'boolean' },
    'fail-on': { type: 'string', default: 'patch' },
  },
});
const failOn = values['fail-on'];
if (!['patch', 'minor', 'major', 'none'].includes(failOn)) {
  console.error('--fail-on must be patch, minor, major, or none');
  process.exitCode = 64;
} else {
  const results = await Promise.all(manifest.components.map((entry) => inspect(entry, values.offline)));
  const failed = results.some(({ status }) => status === 'drift' || status === 'unavailable');
  const updates = results.filter(({ status }) => levels[status] >= levels[failOn]);
  if (values.json) {
    console.log(JSON.stringify({ schemaVersion: 1, offline: Boolean(values.offline), results }, null, 2));
  } else {
    for (const row of results) {
      console.log(`${row.id}: ${row.pinned}${row.latest ? ` -> ${row.latest}` : ''} (${row.status})`);
      for (const detail of row.details || []) console.log(`  ${detail}`);
      if (row.notes) console.log(`  ${row.notes}`);
    }
  }
  process.exitCode = failed ? 2 : updates.length ? 1 : 0;
}
