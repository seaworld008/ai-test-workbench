#!/usr/bin/env node
import { runCli } from '../src/cli.mjs';

const exitCode = await runCli(process.argv.slice(2));
// A forced CLI exit must still flush piped output, especially on Windows.
await Promise.all([process.stdout, process.stderr].map((stream) =>
  new Promise((resolve) => stream.write('', resolve))
));
process.exit(exitCode);
