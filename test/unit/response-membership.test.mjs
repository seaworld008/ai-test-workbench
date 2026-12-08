import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeSourceAst } from '../../src/kernel/gate/parser.mjs';

test('G104 distinguishes a field of a checked response from constant or empty membership', () => {
  const source = `
    import { test, expect, expectApiContract } from '../fixtures/base';
    test('mode', async ({ request }) => {
      const res = await request.get('/api/settings');
      const body = await expectApiContract(res, 200);
      expect(['light', 'dark']).toContain(body.mode);
      expect(['light', 'dark']).toContain('dark');
      expect([]).not.toContain(body.mode);
      const fixed = { mode: 'light' };
      expect(['light', 'dark']).toContain(fixed.mode);
    });
  `;
  const result = analyzeSourceAst('mode.spec.ts', source, { qaDir: process.cwd() });
  assert.equal(result.usedAst, true);
  const checks = result.testBlocks[0].assertions.filter((a) => a.matcher === 'toContain');
  assert.deepEqual(checks.map((a) => a.isTautology), [false, true, true, true]);
});
