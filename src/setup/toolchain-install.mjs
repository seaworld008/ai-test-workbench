// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { runNpm } from '../core/proc.mjs';
import { REPO_ROOT, WORKBENCH_VERSION } from '../core/version.mjs';

/** @param {string} dir */
export function recoverToolchain(dir) {
  const live = path.join(dir, 'node_modules');
  const backup = path.join(dir, '.previous-node_modules');
  if (fs.existsSync(backup)) {
    if (fs.existsSync(live)) fs.rmSync(backup, { recursive: true, force: true });
    else fs.renameSync(backup, live);
  }
}

/** Staged and switched under the QA workspace write lock. Runtime settings live outside node_modules.
 * @param {string} dir @param {string[]} addons @param {Record<string,string>} pins */
export async function installLocalToolchain(dir, addons, pins) {
  const stage = fs.mkdtempSync(path.join(dir, '.install-'));
  const live = path.join(dir, 'node_modules');
  const backup = path.join(dir, '.previous-node_modules');
  try {
    const result = await runNpm(['install', '--prefix', stage, '--install-links', '--ignore-scripts', '--no-save',
      '--no-package-lock', '--no-audit', '--no-fund', REPO_ROOT, ...addons.map(name => name + '@' + pins[name])], { cwd: stage });
    if (result.code !== 0) throw new Error('Local workbench install failed: ' + (result.stderr || result.stdout).slice(-1500));
    const modules = path.join(stage, 'node_modules');
    for (const [name, version] of [['ai-test-workbench', WORKBENCH_VERSION], ...addons.map(name => [name, pins[name]])]) {
      if (JSON.parse(fs.readFileSync(path.join(modules, name, 'package.json'), 'utf8')).version !== version) {
        throw new Error('Unexpected installed version of ' + name);
      }
    }
    fs.accessSync(path.join(modules, 'ai-test-workbench/tools/project-mcp.mjs'));
    if (fs.existsSync(live)) fs.renameSync(live, backup);
    try { fs.renameSync(modules, live); }
    finally { recoverToolchain(dir); }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
