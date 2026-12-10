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

/** @param {string} qaDir */
export function configureLocalClients(qaDir) {
  const { parse } = createRequire(path.join(qaDir, '.aitest/toolchain/package.json'))('smol-toml');
  const jsonFile = path.join(qaDir, '.mcp.json');
  const tomlFile = path.join(qaDir, '.codex', 'config.toml');
  const jsonText = fs.existsSync(jsonFile) ? fs.readFileSync(jsonFile, 'utf8') : '{}';
  const json = JSON.parse(jsonText);
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('Expected an object in .mcp.json');
  json.mcpServers ??= {};
  if (typeof json.mcpServers !== 'object' || Array.isArray(json.mcpServers)) throw new Error('Expected an object at .mcp.json#mcpServers');
  let toml = fs.existsSync(tomlFile) ? fs.readFileSync(tomlFile, 'utf8') : '';
  const servers = parse(toml).mcp_servers || {};
  const conflicts = [];
  let jsonChanged = false;
  for (const [name, spec] of Object.entries(LOCAL_SERVERS)) {
    if (Object.hasOwn(json.mcpServers, name)) {
      if (!isDeepStrictEqual(json.mcpServers[name], spec)) conflicts.push(jsonFile + '#' + name);
    } else {
      json.mcpServers[name] = spec;
      jsonChanged = true;
    }
    if (Object.hasOwn(servers, name)) {
      const entry = servers[name];
      if (entry.command !== spec.command || !isDeepStrictEqual(entry.args, spec.args) ||
          Object.keys(entry).some(key => !['command', 'args'].includes(key))) conflicts.push(tomlFile + '#' + name);
    } else {
      toml += '\n[mcp_servers.' + name + ']\ncommand = "node"\nargs = ' + JSON.stringify(spec.args) + '\n';
    }
  }
  if (conflicts.length) throw new Error('Existing custom MCP entries preserved. Review these entries before retrying setup: ' + conflicts.join(', '));
  // Validate the complete document before either file is replaced (also catches inline TOML table conflicts).
  parse(toml);
  if (jsonChanged) writeChanged(jsonFile, JSON.stringify(json, null, 2) + '\n');
  writeChanged(tomlFile, toml);
  return { jsonFile, tomlFile, servers: Object.keys(LOCAL_SERVERS) };
}
