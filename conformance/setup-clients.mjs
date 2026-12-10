// Verify a workspace produced by the public setup CLI using the reference MCP client.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

export async function verifyClients(cwd, servers, env) {
  const childEnv = getDefaultEnvironment();
  for (const key of [...Object.keys(childEnv), 'HOME', 'PATH', 'PLAYWRIGHT_BROWSERS_PATH', 'AITEST_DATA_DIR']) {
    if (env[key] !== undefined) childEnv[key] = env[key];
  }
  const fixture = http.createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><title>Setup fixture</title><h1>Local browser ready</h1>');
  });
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  const expected = {
    'ai-test-workbench': 'aitest_run',
    'playwright-test': 'planner_setup_page',
    'chrome-devtools': 'take_snapshot',
    'codebase-memory-mcp': 'list_projects',
  };
  try {
    for (const [name, expectedTool] of Object.entries(expected)) {
      const client = new Client({ name: 'first-use-conformance', version: '1.0' });
      const spec = servers[name];
      assert.ok(spec, name);
      const transport = new StdioClientTransport({ command: spec.command, args: spec.args, cwd, stderr: 'inherit', env: childEnv });
      try {
        await client.connect(transport);
        const { tools } = await client.listTools();
        assert.ok(tools.some(tool => tool.name === expectedTool), name + ': expected ' + expectedTool);
        if (name === 'chrome-devtools') {
          const url = 'http://127.0.0.1:' + fixture.address().port;
          const nav = await client.callTool({ name: 'new_page', arguments: { url } });
          assert.ok(!nav.isError, JSON.stringify(nav.content));
          const opened = nav.content.flatMap(item => (item.text || '').split('\n')).find(line => line.includes(url));
          const pageId = Number(opened?.match(/^(\d+): /)?.[1]);
          assert.ok(Number.isInteger(pageId), JSON.stringify(nav));
          const snap = await client.callTool({ name: 'take_snapshot', arguments: { pageId } });
          assert.ok(!snap.isError && snap.content.some(item => item.text?.includes('Local browser ready')), JSON.stringify(snap.content));
        }
        if (name === 'codebase-memory-mcp') {
          const projects = await client.callTool({ name: expectedTool, arguments: {} });
          assert.ok(!projects.isError, JSON.stringify(projects.content));
        }
        console.log(name + ' OK (' + tools.length + ' tools)');
      } finally {
        await client.close();
      }
    }
  } finally {
    fixture.closeAllConnections();
    await new Promise(resolve => fixture.close(resolve));
  }
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const qa = path.resolve(process.argv[2]);
  await verifyClients(qa, JSON.parse(fs.readFileSync(path.join(qa, '.mcp.json'), 'utf8')).mcpServers, process.env);
}
