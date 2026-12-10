#!/usr/bin/env node
// Launched from the QA workspace using its locally installed, release-pinned toolchain.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { buildCbmChildEnv } from '../src/codemap/providers/cbm-client.mjs';
import { verifyBinaryChecksum } from '../src/codemap/providers/engine-installer.mjs';

const qaDir = process.cwd();
const runtime = JSON.parse(fs.readFileSync(path.join(qaDir, '.aitest/toolchain/runtime.json'), 'utf8'));
const service = process.argv[2];
if (service === 'chrome-devtools') {
  const require = createRequire(path.join(qaDir, 'package.json'));
  const packageFile = require.resolve('chrome-devtools-mcp/package.json');
  const bin = JSON.parse(fs.readFileSync(packageFile, 'utf8')).bin['chrome-devtools-mcp'];
  const cli = path.resolve(path.dirname(packageFile), bin);
  process.argv = [process.execPath, cli, '--isolated', '--headless', '--no-usage-statistics', '--no-performance-crux', '--executablePath', runtime.chromium];
  await import(pathToFileURL(cli).href);
} else if (service === 'codebase-memory-mcp') {
  const engine = runtime.engine;
  if (!verifyBinaryChecksum(engine.binaryPath, engine.binarySha256).ok) throw new Error('Graph engine checksum mismatch. Run aitw setup again.');
  const child = spawn(engine.binaryPath, ['--ui=false'], {
    stdio: 'inherit',
    env: buildCbmChildEnv({ allowedRoot: path.dirname(qaDir), runtimeDir: engine.runtimeDir, cacheDir: engine.cacheDir }),
  });
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
  child.once('exit', code => { process.exitCode = code ?? 1; });
} else {
  throw new Error('Unknown QA MCP service');
}
