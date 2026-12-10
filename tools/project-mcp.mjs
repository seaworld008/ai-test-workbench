#!/usr/bin/env node
// This entry lives in <qa>/.aitest/toolchain/node_modules/ai-test-workbench/tools.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LOCAL_SERVERS } from '../src/setup/client-config.mjs';

const name = process.argv[2];
if (!Object.hasOwn(LOCAL_SERVERS, name)) throw new Error('Unknown workbench MCP server.');
const qa = fileURLToPath(new URL('../../../../../', import.meta.url));
const runtime = JSON.parse(fs.readFileSync(path.join(qa, '.aitest/toolchain/runtime.json'), 'utf8'));
process.chdir(qa);
process.env.PATH = path.dirname(process.execPath) + path.delimiter + (process.env.PATH || '');
if (runtime.browserCache) process.env.PLAYWRIGHT_BROWSERS_PATH = runtime.browserCache;
if (runtime.dataDir) process.env.AITEST_DATA_DIR = runtime.dataDir;
const [entry, ...args] = LOCAL_SERVERS[name].args;
const cli = path.resolve(qa, entry);
process.argv = [process.execPath, cli, ...args];
await import(pathToFileURL(cli).href);
