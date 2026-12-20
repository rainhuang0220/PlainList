const assert = require('node:assert/strict');
const test = require('node:test');

function deferredPromise() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const { createDesktopApiRequest, createDesktopApiSession } = require('./desktop-api.cjs');

test('routes a relative API request only to the canonical production API', async () => {
  let seenUrl = null;
  let seenInit = null;
  const request = createDesktopApiRequest(async (url, init) => {
    seenUrl = url;
    seenInit = init;
    return new Response('{"ok":true}', { status: 200, statusText: 'OK' });
  });

  const result = await request({
    method: 'POST',
    path: '/auth/login',
    body: { username: 'desktop-test', password: 'not-logged' },
    authorization: 'Bearer example-token',
  });

  assert.equal(seenUrl, 'https://plainlist.space/api/auth/login');
  assert.deepEqual(seenInit, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer example-token',
    },
    body: '{"username":"desktop-test","password":"not-logged"}',
  });
  assert.deepEqual(result, { status: 200, statusText: 'OK', body: '{"ok":true}' });
});

test('rejects an API path that could select a different host', async () => {
  const request = createDesktopApiRequest(async () => {
    throw new Error('network must not be called');
  });

  await assert.rejects(
    request({ method: 'GET', path: '//attacker.example/api/auth/accounts' }),
    /relative API path/,
  );
});

test('rejects a method outside the renderer API contract', async () => {
  const request = createDesktopApiRequest(async () => {
    throw new Error('network must not be called');
  });

  await assert.rejects(
    request({ method: 'CONNECT', path: '/auth/accounts' }),
    /unsupported API method/,
  );
});

test('cancellation reaches net.fetch and late authentication cannot replace the new session', async () => {
  const first = deferredPromise();
  let signal;
  const identities = [];
  const api = createDesktopApiSession(async (_url, init) => {
    if (!signal) {
      signal = init.signal;
      return first.promise;
    }
    return Response.json({ userId: 2, token: 'new' });
  }, (identity) => identities.push(identity));
  const payload = { path: '/auth/login', method: 'POST' };
  const pending = api.request({ ...payload, requestId: 'old' });
  await api.request({ ...payload, requestId: 'new' });
  api.cancel('old');
  assert.equal(signal.aborted, true);
  first.resolve(Response.json({ userId: 1, token: 'old' }));
  await assert.rejects(pending);
  assert.deepEqual(identities.filter(Boolean), [{ userId: 2, token: 'new' }]);
  api.reset();
  assert.equal(identities.at(-1), null);
});

test('only a server-confirmed userId with its corresponding credential can authorize restored desktop sync', async () => {
  const identities = [];
  const api = createDesktopApiSession(async () => Response.json({ userId: 4 }), (identity) => identities.push(identity));
  await api.request({ path: '/auth/me', method: 'GET', authorization: 'Bearer restored' });
  assert.deepEqual(identities.at(-1), { userId: 4, token: 'restored' });
  await api.request({ path: '/other', method: 'GET', authorization: 'Bearer other' });
  assert.deepEqual(identities.at(-1), { userId: 4, token: 'restored' });
});

test('an earlier identity response is rejected even if transport cancellation arrives too late', async () => {
  const first = deferredPromise();
  const identities = [];
  const api = createDesktopApiSession(async (_url, init) => (
    init.headers.Authorization ? first.promise : Response.json({ userId: 3, token: 'registration' })
  ), (identity) => identities.push(identity));
  const pending = api.request({ method: 'GET', path: '/auth/me', authorization: 'Bearer previous' });
  await api.request({ method: 'POST', path: '/auth/register' });
  first.resolve(Response.json({ userId: 1 }));
  await assert.rejects(pending, /superseded/);
  assert.deepEqual(identities.filter(Boolean), [{ userId: 3, token: 'registration' }]);
});

test('main enforces a deadline even if the renderer disappears during a body read', async () => {
  let signal;
  const api = createDesktopApiSession(async (_url, init) => {
    signal = init.signal;
    return { status: 200, text: () => new Promise(() => {}) };
  }, () => {}, () => 10);
  const result = api.request({ method: 'GET', path: '/plans' });
  await assert.rejects(result, /timed out/);
  assert.equal(signal.aborted, true);
});
