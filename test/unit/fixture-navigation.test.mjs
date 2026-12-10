import assert from 'node:assert/strict';
import test from 'node:test';
import { navigateToFixture } from '../../conformance/fixture-navigation.mjs';

const url = 'http://127.0.0.1:8080/first-use';
const abort = 'Unable to navigate in the selected page: net::ERR_ABORTED at ' + url + '.';
const success = 'Successfully navigated to ' + url + '.';

for (const [name, replies, succeeds] of [
  ['successful navigation', [success], true],
  ['aborted initial navigation', [abort, success], true],
  ['repeated abort', [abort, abort], false],
  ['connection refused', ['Unable to navigate in the selected page: net::ERR_CONNECTION_REFUSED.'], false],
  ['different destination', ['Successfully navigated to about:blank.'], false],
]) {
  test(`fixture navigation: ${name}`, async () => {
    let calls = 0;
    const client = { callTool(request) {
      assert.deepEqual(request, { name: 'navigate_page', arguments: { type: 'url', url, pageId: 3 } });
      return { content: [{ type: 'text', text: replies[calls++] }] };
    } };
    if (succeeds) await navigateToFixture(client, url, 3);
    else await assert.rejects(navigateToFixture(client, url, 3), /navigate_page failed/);
    assert.equal(calls, replies.length);
  });
}
