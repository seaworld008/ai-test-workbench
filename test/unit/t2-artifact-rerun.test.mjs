import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const workflow = fs.readFileSync(new URL('../../.github/workflows/aitest-verify.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const producer = workflow.split('\n  attest:\n')[0];
const consumer = workflow.split('\n  attest:\n')[1];

test('T2 partial rerun uses the actual immutable producer artifact ID, not the consumer attempt', () => {
  assert.match(producer, /verification-artifact-id: \$\{\{ steps\.upload-verification\.outputs\.artifact-id \}\}/);
  assert.match(producer, /name: Upload unattested verification artifacts\n        id: upload-verification\n/);
  const download = consumer.match(/- name: Download verification artifacts[^\n]*\n([\s\S]*?)(?=\n      - name:)/)?.[1];
  assert.ok(download);
  assert.match(download, /artifact-ids: \$\{\{ needs\.verify\.outputs\.verification-artifact-id \}\}/);
  assert.match(download, /digest-mismatch: error/);
  assert.doesNotMatch(download, /github\.run_attempt|\n\s+name:|\n\s+pattern:|continue-on-error/);
});

test('T2 artifact download fails closed before any download for missing or malformed producer ID', () => {
  const guard = consumer.match(/- name: Require exact verification artifact ID before download\n([\s\S]*?)(?=\n      - name:)/)?.[1];
  assert.ok(guard);
  assert.match(guard, /ARTIFACT_ID: \$\{\{ needs\.verify\.outputs\.verification-artifact-id \}\}/);
  assert.doesNotMatch(guard, /continue-on-error|\n\s+if:/);
  const code = guard.match(/node -e '([^']+)'/)?.[1];
  assert.ok(code);
  assert.ok(consumer.indexOf(guard) < consumer.indexOf('- name: Download verification artifacts'));
  for (const id of ['', '0', '-1', '12,34', 'abc', ' 123', '123x', '123\n']) {
    const result = spawnSync(process.execPath, ['-e', code], { env: { ...process.env, ARTIFACT_ID: id }, encoding: 'utf8' });
    assert.equal(result.status, 1, JSON.stringify(id));
    assert.match(result.stderr, /Attest Security Blocked/);
  }
  const result = spawnSync(process.execPath, ['-e', code], { env: { ...process.env, ARTIFACT_ID: '16499575960' }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('only independently verified bundles can be labeled T2, even after a signer retry', () => {
  const stage = consumer.slice(consumer.indexOf('id: bundle-path'), consumer.indexOf('- name: Upload SARIF'));
  assert.match(stage, /gh attestation verify .*--bundle/);
  assert.match(stage, /--signer-workflow seaworld008\/ai-test-workbench/);
  assert.match(stage, /if: success\(\) && steps\.bundle-path\.outputs\.bundle-path != ''/);
  assert.doesNotMatch(stage, /always\(\)|continue-on-error/);
  assert.match(consumer, /steps\.github-attest\.outcome == 'failure'/);
  assert.match(consumer, /\[ ! -s "\$BUNDLE_PATH" \]/);
});
