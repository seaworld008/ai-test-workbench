// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { sha256Text } from '../agents/staging.mjs';
import { checkDestination } from './paths.mjs';
import { projectServers, writeChanged } from './client-config.mjs';

/** @param {string} root @param {string} toolDir */
export function linkSkill(root, toolDir) {
  const dest = path.join(root, '.agents/skills/ai-test-workbench');
  const source = path.join(toolDir, 'node_modules/ai-test-workbench/skills/ai-test-workbench');
  if (fs.lstatSync(dest, { throwIfNoEntry: false })) {
    if (!fs.existsSync(path.join(dest, 'SKILL.md'))) return 'preserved';
    return fs.realpathSync(dest) === fs.realpathSync(source) ? 'linked' : 'preserved';
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.symlinkSync(process.platform === 'win32' ? source : path.relative(path.dirname(dest), source), dest,
    process.platform === 'win32' ? 'junction' : 'dir');
  return 'linked';
}

/** @param {string} source @param {{ command: string, args:string[] }} transport @param {string} qaDir @param {boolean} [fromProjectRoot] */
export function bindAgent(source, transport, qaDir, fromProjectRoot = false) {
  const { parse, stringify } = createRequire(path.join(qaDir, '.aitest/toolchain/package.json'))('smol-toml');
  const agent = parse(source);
  if (fromProjectRoot) {
    agent.developer_instructions += '\n\nThe Playwright QA workspace is ' + JSON.stringify(path.basename(qaDir)) +
      ' beneath the application repository root. Resolve test, spec and report paths relative to that QA workspace.';
  }
  Object.assign(agent.mcp_servers['playwright-test'], transport);
  return stringify(agent);
}

/** @param {string} qaDir @param {Array<{file: string, status:string, sidecar?:string}>} actions */
export function configureProjectAgents(qaDir, actions) {
  const root = path.dirname(qaDir);
  const record = path.join(qaDir, '.aitest/toolchain/project-agents.json');
  const hashes = fs.existsSync(record) ? JSON.parse(fs.readFileSync(record, 'utf8')) : {};
  const transport = projectServers(path.basename(qaDir), process.env.AITW_PORTABLE_NODE === '1' ? process.execPath : 'node')['playwright-test'];
  const preserved = [];
  for (const action of actions) {
    if (!/^\.codex\/agents\/[a-z0-9_-]+\.toml$/.test(action.file)) continue;
    const file = path.join(root, action.file);
    checkDestination(root, file);
    const source = fs.readFileSync(path.join(qaDir, action.sidecar || action.file), 'utf8');
    const content = bindAgent(source, transport, qaDir, true);
    if (fs.existsSync(file)) {
      const old = fs.readFileSync(file, 'utf8');
      if (old !== content && sha256Text(old) !== hashes[action.file]) {
        preserved.push(file);
        continue;
      }
    }
    writeChanged(file, content);
    hashes[action.file] = sha256Text(content);
  }
  writeChanged(record, JSON.stringify(hashes, null, 2) + '\n');
  return preserved;
}
