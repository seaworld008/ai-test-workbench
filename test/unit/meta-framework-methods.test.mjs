import assert from 'node:assert/strict';
import test from 'node:test';
import { BUILTIN_BACKEND_ADAPTERS } from '../../src/codemap/backend-adapters.mjs';

test('file-routed APIs use declared HTTP methods, ignoring comments and literal examples', () => {
  const adapter = BUILTIN_BACKEND_ADAPTERS.find((a) => a.id === 'meta-framework-api');
  for (const relFile of ['src/app/api/preferences/route.ts', 'src/routes/api/preferences/+server.ts']) {
    const methods = (text) => adapter.extract({ relFile, ext: '.ts', text }).endpoints.map((e) => e.method);
    const source = [
      '/* export function DELETE() {} */',
      'const sample = `export const PUT = handler`;',
      'export async function GET() {}',
      'export const POST = handler;',
      'export { handler as PATCH, GET as fallback };',
    ].join('\n');
    assert.deepEqual(methods(source), ['GET', 'POST', 'PATCH']);
    assert.deepEqual(methods('export * from "./handlers";'), ['ANY']);
  }
});
