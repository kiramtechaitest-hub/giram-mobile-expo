import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { __resetSecureStore, setItemAsync } from './mocks/expo-secure-store.mjs';
import { sessionStore } from '../.test-dist/sessionStore.js';
import * as gatewayMod from '../.test-dist/gatewaySession.js';

const KEYS = gatewayMod.GATEWAY_STORAGE_KEYS;

beforeEach(() => {
  __resetSecureStore();
});

test('?ㅼ젣 sessionStore: ?숈떆 handleUnauthorized???꾩옱 epoch 湲곗? 1?뚮쭔 ?ㅽ뻾', async () => {
  let calls = 0;
  const clearFn = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 15));
  };

  await Promise.all([
    sessionStore.handleUnauthorized(clearFn, 'unauthorized'),
    sessionStore.handleUnauthorized(clearFn, 'unauthorized'),
  ]);

  assert.equal(calls, 1);
});

test('?ㅼ젣 sessionStore: markAuthenticated() ??援ъ꽭? 由ъ뒪???몄텧 ?앸왂', async () => {
  const fired = [];
  const unsubscribe = sessionStore.onUnauthorized((reason) => fired.push(reason));
  const startEpoch = sessionStore.getEpoch();

  try {
    const pending = sessionStore.handleUnauthorized(async () => {
      await new Promise((r) => setTimeout(r, 20));
    }, 'stale_epoch');

    sessionStore.markAuthenticated();
    await pending;

    assert.ok(sessionStore.getEpoch() > startEpoch);
    assert.deepEqual(fired, []);
  } finally {
    unsubscribe();
  }
});

test('?ㅼ젣 GatewaySessionManager: refreshAccessToken 401 ??RefreshTokenError(unauthorized)', async () => {
  await setItemAsync(KEYS.accessToken, 'expired-access');
  await setItemAsync(KEYS.refreshToken, 'bad-refresh');

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response('unauthorized', { status: 401, headers: { 'content-type': 'text/plain' } });

  try {
    const manager = new gatewayMod.GatewaySessionManager('https://mock.local');
    await assert.rejects(
      () => manager.refreshAccessToken(),
      (err) =>
        err instanceof gatewayMod.RefreshTokenError &&
        err.reason === 'unauthorized' &&
        err.shouldClearTokens === true
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('?ㅼ젣 GatewaySessionManager: ?숈떆 refreshAccessToken? ?⑥씪 鍮꾪뻾?쇰줈 1?뚮쭔 ?몄텧', async () => {
  await setItemAsync(KEYS.accessToken, 'expired-access');
  await setItemAsync(KEYS.refreshToken, 'valid-refresh');

  let fetchCount = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCount += 1;
    await new Promise((r) => setTimeout(r, 20));
    return new Response(JSON.stringify({ accessToken: 'new-access' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const manager = new gatewayMod.GatewaySessionManager('https://mock.local');
    const [t1, t2] = await Promise.all([
      manager.refreshAccessToken(),
      manager.refreshAccessToken(),
    ]);
    assert.equal(fetchCount, 1);
    assert.equal(t1, 'new-access');
    assert.equal(t2, 'new-access');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
test('실제 GatewaySessionManager: requestWithPolicy 401 후 refreshAccessToken 갱신 및 재시도 성공', async () => {
  await setItemAsync(KEYS.accessToken, 'expired-access');
  await setItemAsync(KEYS.refreshToken, 'valid-refresh');

  let apiCalls = 0;
  let refreshCalls = 0;
  const seenAuthHeaders = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target.endsWith('/auth/refresh')) {
      refreshCalls += 1;
      return new Response(JSON.stringify({ accessToken: 'fresh-access' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    apiCalls += 1;
    const headers = new Headers(init?.headers);
    seenAuthHeaders.push(headers.get('authorization') ?? headers.get('Authorization'));

    if (apiCalls === 1) {
      return new Response('unauthorized', { status: 401 });
    }
    return new Response(JSON.stringify({ ok: true, attempt: apiCalls }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const manager = new gatewayMod.GatewaySessionManager('https://mock.local');
    const data = await manager.requestWithPolicy(
      (token) =>
        fetch('https://mock.local/v1/chat', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        }),
      (res) => res.json(),
    );

    assert.equal(refreshCalls, 1);
    assert.equal(apiCalls, 2);
    assert.deepEqual(data, { ok: true, attempt: 2 });
    assert.deepEqual(seenAuthHeaders, ['Bearer expired-access', 'Bearer fresh-access']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('실제 GatewaySessionManager: requestWithPolicy 429가 max429Retries를 초과하면 실패', async () => {
  await setItemAsync(KEYS.accessToken, 'valid-access');
  await setItemAsync(KEYS.refreshToken, 'valid-refresh');

  let apiCalls = 0;
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () => {
    apiCalls += 1;
    return new Response('rate limited', {
      status: 429,
      headers: { 'retry-after': '0' },
    });
  };

  try {
    const manager = new gatewayMod.GatewaySessionManager('https://mock.local');
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch('https://mock.local/v1/chat', {
              method: 'POST',
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          { max429Retries: 2 },
        ),
      (err) => err instanceof Error && /429/.test(err.message),
    );

    assert.equal(apiCalls, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});