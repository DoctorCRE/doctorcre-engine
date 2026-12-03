import test from 'node:test';
import assert from 'node:assert/strict';
import { handleDoctorcreRequest } from '../src/worker.js';

const path = '/a/al1_bGQ6MTExMTExMTEtMTExMS00MTExLTgxMTEtMTExMTExMTExMTEx';
test('signed-out action links retain their exact sign-in destination', async () => {
  const seen = [];
  const response = await handleDoctorcreRequest(new Request('https://app.doctorcre.com' + path), {
    PARTNER_APP: { fetch: async request => {
      seen.push(new URL(request.url).pathname);
      return new Response(null, { status: 401 });
    } },
  });
  assert.equal(response.status, 302);
  assert.deepEqual(seen, ['/auth/session']);
  assert.equal(new URL(response.headers.get('location')).searchParams.get('return_to'), path);
});

test('linked drafts keep Leads selected in the shared navigation', async () => {
  const { activeDestination } = await import('../js/navigation.js');
  assert.equal(activeDestination(path), '/leads');
});

test('retired action links show the unavailable page after the Home gate', async () => {
  for (const kind of ['cr', 'fe']) {
    const ref = `al1_${Buffer.from(`${kind}:11111111-1111-4111-8111-111111111111:1`).toString('base64url')}`;
    const response = await handleDoctorcreRequest(new Request(`https://app.doctorcre.com/a/${ref}`), {
      PARTNER_APP: { fetch: async request => new Response(null, { status: new URL(request.url).pathname === '/auth/session' ? 200 : 404 }) },
      ASSETS: { fetch: async () => new Response('legacy page') },
    });
    assert.equal(response.status, 404);
    const html = await response.text();
    assert.match(html, /This link is no longer available/);
    assert.match(html, /href="\/"/);
  }
});

test('unknown and malformed refs show the unavailable page', async () => {
  for (const ref of ['unknown', 'al1_Y3I6invalid', `al1_${Buffer.from('xx:11111111-1111-4111-8111-111111111111:1').toString('base64url')}`]) {
    const response = await handleDoctorcreRequest(new Request(`https://app.doctorcre.com/a/${ref}`), {
      PARTNER_APP: { fetch: async request => new Response(null, { status: new URL(request.url).pathname === '/auth/session' ? 200 : 404 }) },
      ASSETS: { fetch: async () => new Response('legacy page') },
    });
    assert.equal(response.status, 404);
    assert.match(await response.text(), /This link is no longer available/);
  }
});
