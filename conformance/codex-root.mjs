// Read the effective project layer with the real Codex app-server, without a model turn.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { killProcessTree } from '../src/core/proc.mjs';

export async function readCodexProject(binary, root, env) {
  const child = spawn(binary, ['app-server'], { cwd: root, env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = new Promise(resolve => child.once('close', resolve));
  const lines = createInterface({ input: child.stdout });
  const replies = lines[Symbol.asyncIterator]();
  const send = message => child.stdin.write(JSON.stringify(message) + '\n');
  const timer = setTimeout(() => killProcessTree(child.pid), 90000);
  async function request(id, method, params) {
    send({ id, method, params });
    for (;;) {
      const line = await replies.next();
      assert.ok(!line.done, 'Codex stopped before ' + method);
      const reply = JSON.parse(line.value);
      if (reply.id === id) {
        assert.ok(!reply.error, JSON.stringify(reply.error));
        return reply.result;
      }
    }
  }
  try {
    await request(1, 'initialize', { clientInfo: { name: 'first_use_test', version: '1' } });
    send({ method: 'initialized' });
    const reply = await request(2, 'config/read', { cwd: root, includeLayers: true });
    assert.ok(reply.layers.some(layer => layer.name?.type === 'project' && !layer.disabledReason), 'Expected trusted project config');
    const session = await request(3, 'thread/start', { cwd: root, ephemeral: true, approvalPolicy: 'never' });
    const threadId = session.thread.id;
    let id = 4;
    for (const name of ['ai-test-workbench', 'playwright-test', 'chrome-devtools', 'codebase-memory-mcp']) {
      const response = await request(id++, 'mcpServerStatus/list', { threadId, serverName: name, limit: 10 });
      const found = response.data.find(entry => entry.name === name);
      assert.ok(found && Object.keys(found.tools || {}).length, 'Codex could not connect to ' + name);
    }
    const pages = await request(id, 'mcpServer/tool/call', { threadId, server: 'chrome-devtools', tool: 'list_pages', arguments: {} });
    assert.ok(!pages.isError && pages.content.length, 'Codex DevTools call failed');
    console.log('Codex project root: four servers connected and DevTools list_pages succeeded.');
    await request(id + 1, 'thread/unsubscribe', { threadId });
    return reply.config.mcp_servers;
  } finally {
    clearTimeout(timer);
    child.stdin.end();
    const fallback = setTimeout(() => killProcessTree(child.pid), 5000);
    try { await closed; } finally { clearTimeout(fallback); lines.close(); }
  }
}

export function nativeCodex(packageDir) {
  const vendor = path.join(packageDir, 'node_modules/@openai/codex-' + process.platform + '-' + process.arch, 'vendor');
  const [triple] = fs.readdirSync(vendor);
  return path.join(vendor, triple, 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
}
