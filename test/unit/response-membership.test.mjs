import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeSourceAst } from '../../src/kernel/gate/parser.mjs';

test('G104 distinguishes trusted response-derived membership from tautologies and untrusted bindings', () => {
  const positiveSource = `
    import { test, expect, expectApiContract } from '../fixtures/base';
    test('mode positive', async ({ request }) => {
      const res = await request.get('/api/settings');
      const body = await expectApiContract(res, 200);
      expect(['light', 'dark']).toContain(body.mode);
      expect(['zh', 'en']).toContain(body.data.locale);
      expect(['zh', 'en']).toContain(body?.data?.['locale']);
      expect(['zh', 'en']).toContain(body.items[0].locale);

      const { locale } = await expectApiContract(res, 200);
      expect(['zh', 'en']).toContain(locale);

      const { data: { locale: nestedLocale } } = await expectApiContract(res, 200);
      expect(['zh', 'en']).toContain(nestedLocale);

      const { data: { code } } = await expectApiContract(res, 200);
      expect(['OK', 'ERR']).toContain(code);

      const { locale: l } = await expectApiContract(res, 200);
      expect(['zh', 'en']).toContain(l);

      const { data } = await expectApiContract(res, 200);
      expect(['zh', 'en']).toContain(data.locale);

      const l2 = body.data.locale;
      expect(['zh', 'en']).toContain(l2);
    });
  `;
  const posResult = analyzeSourceAst('mode-pos.spec.ts', positiveSource, { qaDir: process.cwd() });
  assert.equal(posResult.usedAst, true);
  const posChecks = posResult.testBlocks[0].assertions.filter((a) => a.matcher === 'toContain');
  assert.equal(posChecks.length, 10);
  for (const chk of posChecks) {
    assert.equal(chk.isTautology, false, `Expected trusted positive check not to be tautology: ${chk.raw}`);
    assert.equal(chk.tier, 3, `Expected S3 tier for trusted check: ${chk.raw}`);
  }

  const negativeSource = `
    import { test, expect, expectApiContract } from '../fixtures/base';
    test('mode negative', async ({ request }) => {
      const res = await request.get('/api/settings');
      const body = await expectApiContract(res, 200);

      let letBody = await expectApiContract(res, 200);
      expect(['zh', 'en']).toContain(letBody.locale);

      var varBody = await expectApiContract(res, 200);
      expect(['zh', 'en']).toContain(varBody.locale);

      let aliasL = body.data.locale;
      expect(['zh', 'en']).toContain(aliasL);

      function checkParam(paramVal: string) {
        expect(['zh', 'en']).toContain(paramVal);
      }
      checkParam('zh');

      async function checkDef(pBody = await expectApiContract(res, 200)) {
        expect(['zh', 'en']).toContain(pBody.locale);
      }
      await checkDef();

      expect(['zh', 'en']).toContain('zh');
      const arr = ['zh'];
      expect(['zh', 'en']).toContain(arr[0]);

      expect(['zh', 'en']).not.toContain(body.locale);
      expect([]).toContain(body.locale);

      const fixed = { mode: 'light' };
      expect(['light', 'dark']).toContain(fixed.mode);

      const { fallback = 'zh' } = await expectApiContract(res, 200);
      expect(['zh', 'en']).toContain(fallback);

      const mutBody = await expectApiContract(res, 200);
      mutBody.locale = 'zh';
      expect(['zh', 'en']).toContain(mutBody.locale);

      expect(['zh', 'en']).toContain(body.locale || 'zh');
    });
  `;
  const negResult = analyzeSourceAst('mode-neg.spec.ts', negativeSource, { qaDir: process.cwd() });
  assert.equal(negResult.usedAst, true);
  const negChecks = negResult.testBlocks[0].assertions.filter((a) => a.matcher === 'toContain');
  assert.equal(negChecks.length, 13);
  for (const chk of negChecks) {
    assert.equal(chk.isTautology, true, `Expected negative check to be tautology: ${chk.raw}`);
    assert.equal(chk.tier, 0, `Expected S0 tier for negative check: ${chk.raw}`);
  }

  const untrustedImportSource = `
    import { test, expect } from '../fixtures/base';
    import { expectApiContract } from 'untrusted-pkg';
    test('untrusted import', async ({ request }) => {
      const res = await request.get('/api/settings');
      const body = await expectApiContract(res, 200);
      expect(['zh', 'en']).toContain(body.locale);
    });
  `;
  const untrustedRes = analyzeSourceAst('untrusted.spec.ts', untrustedImportSource, { qaDir: process.cwd() });
  const untrustedChecks = untrustedRes.testBlocks[0].assertions.filter((a) => a.matcher === 'toContain');
  assert.deepEqual(untrustedChecks.map((a) => a.isTautology), [true]);
  assert.deepEqual(untrustedChecks.map((a) => a.tier), [0]);

  const localShadowSource = `
    import { test, expect } from '../fixtures/base';
    async function expectApiContract() { return { locale: 'zh' }; }
    test('local shadow', async () => {
      const body = await expectApiContract();
      expect(['zh', 'en']).toContain(body.locale);
    });
  `;
  const shadowRes = analyzeSourceAst('shadow.spec.ts', localShadowSource, { qaDir: process.cwd() });
  const shadowChecks = shadowRes.testBlocks[0].assertions.filter((a) => a.matcher === 'toContain');
  assert.deepEqual(shadowChecks.map((a) => a.isTautology), [true]);
  assert.deepEqual(shadowChecks.map((a) => a.tier), [0]);
});
