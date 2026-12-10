import assert from 'node:assert/strict';

export async function navigateToFixture(client, url, pageId) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const nav = await client.callTool({ name: 'navigate_page', arguments: { type: 'url', url, pageId } });
    const lines = nav.content.flatMap(item => (item.text || '').split(/\r?\n/));
    if (!nav.isError && lines.includes(`Successfully navigated to ${url}.`)) return;
    // DevTools can report an interrupted initial navigation as normal text with isError unset.
    if (attempt === 1 && lines.some(line => /^(?:Unable to navigate in the selected page: |Error: )net::ERR_ABORTED\b/.test(line))) continue;
    assert.fail(`navigate_page failed for page ${pageId} on attempt ${attempt}: ${JSON.stringify(nav.content)}`);
  }
}
