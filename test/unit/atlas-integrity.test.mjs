import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildLivingDataAtlas } from '../../src/codemap/data-atlas.mjs';
import { extractSqlDdlDetails } from '../../src/codemap/data-extractor.mjs';
import { syncLivingCodeMap } from '../../src/codemap/sync.mjs';
import { runInit } from '../../src/init.mjs';
import { McpJobManager } from '../../src/jobs.mjs';
import { handleMcpJsonRpcMessage } from '../../src/mcp-server.mjs';

test('DDL reads complete definitions after parameterized types, quoted delimiters and SQL comments', () => {
  const sql = [
    '-- CREATE TABLE commented_out (id INT);',
    'CREATE TABLE catalog.invoice (',
    '  amount DECIMAL(10,2),',
    "  state ENUM('gift)', 'normal,paid', 'user''s') NOT NULL,",
    "  label VARCHAR(64) DEFAULT 'CREATE TABLE quoted_out (id INT);',",
    '  /* fake closing delimiter: ), ; */ tenant_id BIGINT,',
    '  created_at DATETIME,',
    '  CONSTRAINT fk_tenant FOREIGN KEY (tenant_id) REFERENCES tenant(id),',
    '  CHECK ((amount >= 0) AND (amount <= 1000))',
    ") COMMENT='Invoice; monthly';",
    'CREATE TABLE tenant (id BIGINT PRIMARY KEY);',
  ].join('\n');
  const { dataEntities, relations } = extractSqlDdlDetails('schema.sql', sql);
  assert.deepEqual(dataEntities.map((x) => x.table), ['invoice', 'tenant']);
  assert.deepEqual(dataEntities[0].columns.map((x) => x.name), ['amount', 'state', 'label', 'tenant_id', 'created_at']);
  assert.equal(dataEntities[0].columns[0].type, 'DECIMAL(10,2)');
  assert.match(dataEntities[0].columns[1].type, /normal,paid/);
  assert.equal(dataEntities[0].comment, 'Invoice; monthly');
  assert.deepEqual(relations.map(({ foreignKey, toTable }) => [foreignKey, toTable]), [['tenant_id', 'tenant']]);
});

test('atlas fingerprint tracks changed labels without adding history for an identical build', () => {
  const input = (label) => ({
    sourceIndex: { domainEnums: [{ name: 'OrderStatus', system: 'JAVA', entries: [{ code: '1', name: 'PAID', label }] }] },
    codeMap: {},
  });
  const first = buildLivingDataAtlas(input('Paid'));
  const second = buildLivingDataAtlas({ ...input('Payment settled'), previousAtlas: first });
  assert.notEqual(first.contentFingerprint, second.contentFingerprint);
  const third = buildLivingDataAtlas({ ...input('Payment settled'), previousAtlas: second });
  assert.equal(third.contentFingerprint, second.contentFingerprint);
  assert.deepEqual(third.evolutionHistory, second.evolutionHistory);
});

test('MCP relative Atlas input resolves inside its target and schema-only edits invalidate cached queries', async (t) => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-atlas-integrity-'));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  await runInit({ target, name: 'atlas-fixture', skipInstall: true, skipBrowser: true, json: true });
  const qaDir = path.join(target, 'qa');
  const snapshot = path.join(target, 'atlas-fixture.sql');
  const update = (type) => fs.writeFileSync(snapshot, 'CREATE TABLE example (id INT, amount ' + type + ');');
  update('DECIMAL(10,2)');
  const reply = await handleMcpJsonRpcMessage({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'aitest_map_sync', arguments: { target, schemaPath: 'atlas-fixture.sql', engine: 'builtin' } },
  }, { workspaceRoots: [target], jobManager: new McpJobManager() });
  assert.equal(reply.result.isError, false, JSON.stringify(reply.result));
  const read = () => JSON.parse(fs.readFileSync(path.join(qaDir, 'knowledge', 'data-atlas.json'), 'utf8'));
  const first = read();
  assert.equal(first.entities[0].columns[1].type, 'DECIMAL(10,2)');
  update('DECIMAL(12,4)');
  const options = { engine: 'builtin', query: 'example', skipWriteIfUnchanged: true };
  const refreshed = await syncLivingCodeMap(qaDir, options);
  assert.equal(refreshed.unchanged, false);
  const second = read();
  assert.notEqual(second.contentFingerprint, first.contentFingerprint);
  assert.equal(second.entities[0].columns[1].type, 'DECIMAL(12,4)');
  assert.equal((await syncLivingCodeMap(qaDir, options)).unchanged, true);
});
