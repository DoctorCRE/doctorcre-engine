import test from 'node:test';
import assert from 'node:assert/strict';
import { deepLinkView } from '../js/notifications-model.js';
import { handleDoctorcreRequest } from '../src/worker.js';
import { activeDestination } from '../js/navigation.js';
import * as routes from '../js/routes.js';
import { CONVERSATION, JOE_ASK, ANSWER } from './doc-request-fixture.mjs';
import { FixtureHtmlRewriter } from './fixtures/worker-html.ts';

Object.defineProperty(globalThis, 'HTMLRewriter', { configurable: true, value: FixtureHtmlRewriter });

const origin = 'https://doctorcre-app-staging.joe-bookout-carr-us.workers.dev';
const link = turn => `/doc/conversations/${CONVERSATION}/turns/${turn}`;

test('historical Doc links use the partner session and preserve both identities', async () => {
  for (const turn of [JOE_ASK, ANSWER]) {
    const path = link(turn);
    const gates = [];
    const response = await handleDoctorcreRequest(new Request(origin + path), {
      PARTNER_APP: { fetch: async req => { gates.push(new URL(req.url).pathname); return new Response(null); } },
      ASSETS: { fetch: async req => new Response(new URL(req.url).pathname) },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(gates, ['/auth/session']);
    assert.equal(await response.text(), '/doc-chats.html');
    assert.equal(deepLinkView(path).href, path);
    assert.deepEqual(routes.docRequestTarget(path), { id: CONVERSATION, targetMsgId: turn });
    assert.equal(activeDestination(path), '/doc-chats');
    assert.equal(routes.routeKey(path), '/doc/conversations/:conversation_id/turns/:msg_id');
  }
});

test('malformed links stay unrouted', () => {
  for (const path of ['/doc/conversations/not-a-uuid/turns/'+ANSWER,
    `/doc/conversations/${CONVERSATION}/turns/nope`,
    `/doc/conversations/${CONVERSATION}/turns/${ANSWER}/extra`]) {
    assert.equal(routes.docRequestTarget(path), null);
    assert.equal(deepLinkView(path).routed, false);
  }
  assert.equal(deepLinkView('/doc-conversations/'+CONVERSATION).href, '/doc-chats?id='+CONVERSATION);
});

test('signed-out deep links retain the original turn in return_to', async () => {
  const path = link(ANSWER);
  const response = await handleDoctorcreRequest(new Request(origin + path), {
    PARTNER_APP: { fetch: async () => new Response(null, { status: 401 }) },
    ASSETS: {fetch: async () => {throw new Error('Unauthenticated asset access');}},
  });
  assert.equal(response.status, 302);
  assert.equal(new URL(response.headers.get('location')).searchParams.get('return_to'), path);
});
