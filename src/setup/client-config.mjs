// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';

const toolRoot = '.aitest/toolchain/node_modules/ai-test-workbench/tools';
export const LOCAL_SERVERS = {
  'ai-test-workbench': { command: 'node', args: [toolRoot + '/aitest.mjs', 'mcp-serve', '--target', '..', '--workspace-root', '..'] },
  'playwright-test': { command: 'node', args: ['node_modules/playwright/cli.js', 'run-test-mcp-server', '--config', 'playwright.config.ts'] },
  'chrome-devtools': { command: 'node', args: [toolRoot + '/qa-mcp.mjs', 'chrome-devtools'] },
  'codebase-memory-mcp': { command: 'node', args: [toolRoot + '/qa-mcp.mjs', 'codebase-memory-mcp', '--ui=false'] },
};

/** @param {string} file @param {string} content */
export function writeChanged(file, content) {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    const mode = fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : 0o600;
    fs.writeFileSync(temp, content, { mode, flag: 'wx' });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/** @typedef {{command: string, args: string[]}} ServerSpec */
/** @typedef {Record<string, ServerSpec>} Servers */

/** @param {string} relativeQa @param {string} command @returns {Servers} */
export function projectServers(relativeQa, command) {
  const launcher = path.posix.join(relativeQa, toolRoot, 'project-mcp.mjs');
  return Object.fromEntries(Object.keys(LOCAL_SERVERS).map(name => [name, { command, args: [launcher, name] }]));
}

/** @param {string} name @param {ServerSpec} spec */
function table(name, spec) {
  return '[mcp_servers.' + name + ']\ncommand = ' + JSON.stringify(spec.command) + '\nargs = ' + JSON.stringify(spec.args) + '\n';
}

/** @param {string} file @param {string} fallback */
function readText(file, fallback) {
  try { return fs.readFileSync(file, 'utf8'); } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'ENOENT') throw err;
    return fallback;
  }
}

/** @param {string} qaDir @param {string} [projectRoot] */
export function configureLocalClients(qaDir, projectRoot) {
  const { parse } = createRequire(path.join(qaDir, '.aitest/toolchain/package.json'))('smol-toml');
  const stateFile = path.join(qaDir, '.aitest/toolchain/client-state.json');
  const state = JSON.parse(readText(stateFile, '{}'));
  const command = process.env.AITW_PORTABLE_NODE === '1' ? process.execPath : 'node';
  const qaSpecs = command === 'node' ? LOCAL_SERVERS : projectServers('.', command);
  const jsonFile = path.join(qaDir, '.mcp.json');
  const tomlFile = path.join(qaDir, '.codex/config.toml');
  const rootTomlFile = projectRoot ? path.join(projectRoot, '.codex/config.toml') : null;
  const preserved = [];
  /** @type {Map<string,string>} */
  const writes = new Map();
  const json = JSON.parse(readText(jsonFile, '{}'));
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('Expected an object in .mcp.json');
  if (!Object.hasOwn(json, 'mcpServers')) json.mcpServers = {};
  if (!json.mcpServers || typeof json.mcpServers !== 'object' || Array.isArray(json.mcpServers)) throw new Error('Invalid .mcp.json#mcpServers');
  for (const [name, spec] of Object.entries(qaSpecs)) {
    const existing = json.mcpServers[name];
    if (Object.hasOwn(json.mcpServers, name) && !isDeepStrictEqual(existing, spec) &&
        !isDeepStrictEqual(existing, state.qa?.[name] || LOCAL_SERVERS[/** @type {keyof typeof LOCAL_SERVERS} */ (name)])) {
      preserved.push(jsonFile + '#' + name);
    } else if (!isDeepStrictEqual(existing, spec)) {
      json.mcpServers[name] = spec;
      writes.set(jsonFile, JSON.stringify(json, null, 2) + '\n');
    }
  }
  /** @param {string} file @param {Servers} specs @param {Servers} previous */
  function prepareToml(file, specs, previous) {
    let content = readText(file, '');
    const existing = parse(content).mcp_servers ?? {};
    for (const [name, spec] of Object.entries(specs)) {
      const entry = existing[name];
      if (entry === undefined) content += '\n' + table(name, spec);
      else if (!isDeepStrictEqual({ ...entry }, spec)) {
        const old = previous[name];
        // Replace only a byte-identical generated table. Preserve user options, comments and formatting.
        if (old && isDeepStrictEqual({ ...entry }, old) && content.includes(table(name, old))) {
          content = content.replace(table(name, old), () => table(name, spec));
        } else preserved.push(file + '#' + name);
      }
    }
    parse(content);
    writes.set(file, content);
  }
  prepareToml(tomlFile, qaSpecs, state.qa || LOCAL_SERVERS);
  const rootSpecs = projectServers(path.basename(qaDir), command);
  if (rootTomlFile) prepareToml(rootTomlFile, rootSpecs, state.root || {});
  for (const [file, body] of writes) writeChanged(file, body);
  writeChanged(stateFile, JSON.stringify({ qa: qaSpecs, root: rootSpecs }, null, 2) + '\n');
  return { jsonFile, tomlFile, rootTomlFile, servers: Object.keys(LOCAL_SERVERS), preserved };
}
