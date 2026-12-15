// Check the actual deployment. Local TS execution cannot detect a missing runtime module.
import assert from 'node:assert/strict';
export async function disabled(origin, request = fetch) {
  assert.match(
    origin ?? '',
    /^https:\/\/greentick-rc-[a-z0-9-]+\.vercel\.app$/,
    'Set GT_TEST_ORIGIN to the dedicated greentick-rc-* test project',
  );
  for (const path of ['/api/demo/status', '/api/telegram/webhook', '/api/demo/session']) {
    const res = await request(
      origin + path,
      path.endsWith('status')
        ? { redirect: 'error' }
        : {
            redirect: 'error',
            method: 'POST',
            headers: { origin, 'content-type': 'application/json' },
            body: '{}',
          },
    );
    assert.equal(res.status, 503, path);
    assert.equal(res.headers.has('set-cookie'), false);
    assert.match((await res.json()).error, /Interactive demo paused/);
    console.log(path, 'disabled as expected');
  }
}
if (import.meta.main) await disabled(process.env.GT_TEST_ORIGIN);
