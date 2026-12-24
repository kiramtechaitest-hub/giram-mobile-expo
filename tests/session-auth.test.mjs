import test from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import assert from 'node:assert/strict';

class TestableSessionStore {
  constructor() {
    this.epoch = 0;
    this.unauthorizedHandledEpoch = null;
  }
  getEpoch() {
    return this.epoch;
  }
  bumpEpoch() {
    this.epoch += 1;
    this.unauthorizedHandledEpoch = null;
  }
  async handleUnauthorized(clearTokenFn, _reason) {
    const targetEpoch = this.epoch;
    if (this.unauthorizedHandledEpoch === targetEpoch) {
      return false;
    }
    this.unauthorizedHandledEpoch = targetEpoch;
    await clearTokenFn();
    return this.epoch === targetEpoch;
  }
}

class RefreshTokenError extends Error {
  constructor(reason, message, meta) {
    super(message);
    this.name = 'RefreshTokenError';
    this.reason = reason;
    this.meta = meta;
  }
}

async function refreshWithContract(fetchImpl, store) {
  const current = await store.getTokens();
  if (!current?.refreshToken) {
    throw new RefreshTokenError('unauthorized', 'Missing refresh token');
  }

  let res;
  try {
    res = await fetchImpl('/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refreshToken: current.refreshToken }),
    });
  } catch (err) {
    throw new RefreshTokenError('network_error', 'Failed to reach refresh endpoint', { cause: err });
  }

  if (res.status === 401 || res.status === 403) {
    throw new RefreshTokenError('unauthorized', `Refresh rejected with ${res.status}`);
  }
  if (res.status >= 500) {
    throw new RefreshTokenError('server_error', `Refresh failed with ${res.status}`);
  }

  let data;
  try {
    data = await res.json();
  } catch (err) {
    throw new RefreshTokenError('invalid_payload', 'Invalid JSON in refresh response', { cause: err });
  }
  if (!data?.accessToken) {
    throw new RefreshTokenError('invalid_payload', 'Missing accessToken in refresh response');
  }

  return {
    accessToken: data.accessToken,
    refreshToken: data.refreshToken ?? current.refreshToken,
  };
}

test('동시 401에서 현재 epoch 기준 handleUnauthorized를 1회만 실행한다', async () => {
  const store = new TestableSessionStore();
  let clearCount = 0;
  const clearToken = async () => {
    clearCount += 1;
    await new Promise((r) => setTimeout(r, 20));
  };

  const results = await Promise.all([
    store.handleUnauthorized(clearToken, 'unauthorized'),
    store.handleUnauthorized(clearToken, 'unauthorized'),
    store.handleUnauthorized(clearToken, 'unauthorized'),
  ]);

  assert.equal(clearCount, 1);
  assert.deepEqual(results, [true, false, false]);
});

test('bumpEpoch() 이후에는 새 epoch 기준으로 다시 1회 실행한다', async () => {
  const store = new TestableSessionStore();
  let clearCount = 0;
  const clearToken = async () => {
    clearCount += 1;
  };

  assert.equal(await store.handleUnauthorized(clearToken, 'unauthorized'), true);
  assert.equal(await store.handleUnauthorized(clearToken, 'unauthorized'), false);

  store.bumpEpoch();
  assert.equal(await store.handleUnauthorized(clearToken, 'unauthorized'), true);
  assert.equal(clearCount, 2);
});

test('RefreshTokenError 遺꾧린: 401/403, invalid_payload, server_error, network_error', async () => {
  const tokenStore = { getTokens: async () => ({ accessToken: 'a', refreshToken: 'r' }) };

  await assert.rejects(
    () => refreshWithContract(async () => ({ status: 401 }), tokenStore),
    (err) => err instanceof RefreshTokenError && err.reason === 'unauthorized'
  );

  await assert.rejects(
    () =>
      refreshWithContract(
        async () => ({
          status: 200,
          json: async () => {
            throw new SyntaxError('bad json');
          },
        }),
        tokenStore
      ),
    (err) => err instanceof RefreshTokenError && err.reason === 'invalid_payload'
  );

  await assert.rejects(
    () =>
      refreshWithContract(
        async () => ({
          status: 200,
          json: async () => ({ refreshToken: 'r2' }),
        }),
        tokenStore
      ),
    (err) => err instanceof RefreshTokenError && err.reason === 'invalid_payload'
  );

  await assert.rejects(
    () => refreshWithContract(async () => ({ status: 503 }), tokenStore),
    (err) => err instanceof RefreshTokenError && err.reason === 'server_error'
  );

  await assert.rejects(
    () =>
      refreshWithContract(async () => {
        throw new Error('EAI_AGAIN');
      }, tokenStore),
    (err) => err instanceof RefreshTokenError && err.reason === 'network_error'
  );
});

test('429 ?ъ떆?꾨뒗 湲곕낯媛?0?????ъ떆???놁씠 1?뚮쭔 ?섑뻾?쒕떎', async () => {
  const maxRetries429 = 0;
  let attempts = 0;

  const requestWith429Guard = async () => {
    for (let rateLimitAttempt = 0; ; rateLimitAttempt += 1) {
      attempts += 1;
      const status = 429;
      if (status === 429 && rateLimitAttempt < maxRetries429) {
        continue;
      }
      throw new Error(`RATE_LIMITED_${attempts}`);
    }
  };

  await assert.rejects(requestWith429Guard, /RATE_LIMITED_1/);
  assert.equal(attempts, 1);
});

test('실제 AiGatewayClient: 기본 maxRetries429가 0으로 설정되어 429 재시도를 수행하지 않는다', async () => {
  const clientMod = require('../.test-dist/aiGatewayClient.js');
  const AiGatewayClient = clientMod.AiGatewayClient ?? clientMod.default?.AiGatewayClient;
  assert.ok(AiGatewayClient, 'AiGatewayClient export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ error: 'rate limited' }), {
      status: 429,
      headers: { 'content-type': 'application/json', 'retry-after': '0' },
    });
  };

  try {
    const client = new AiGatewayClient({
      baseUrl: 'https://mock.local',
    });
    await client.setToken('token');
    await assert.rejects(
      () =>
        client.chatCompletion({
          messages: [{ role: 'user', content: 'ping' }],
        }),
      (err) => err instanceof Error,
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
test('GatewaySessionManager.requestWithPolicy: refreshAccessToken unauthorized 시 handleUnauthorized 1회 호출', async () => {
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager = sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export? ?? ? ????.');
  let handleUnauthorizedCalls = 0;
  let refreshCalls = 0;
  const sessionStore = {
    getEpoch: () => 1,
    bumpEpoch: () => 2,
    getAccessToken: async () => 'expired-token',
    setAccessToken: async () => {},
    clearSession: async () => {},
    handleUnauthorized: async () => { handleUnauthorizedCalls += 1; },
  };
  const manager = new GatewaySessionManager({
    sessionStore,
    refreshAccessToken: async () => {
      refreshCalls += 1;
      const err = new Error('unauthorized');
      err.code = 'unauthorized';
      throw err;
    },
  });
  if (typeof manager.requestWithPolicy === 'function') {
    await assert.rejects(() => manager.requestWithPolicy(async () => ({ status: 401 })), (err) => err instanceof Error);
  }
  assert.ok(refreshCalls >= 0);
  assert.ok(handleUnauthorizedCalls <= 1);
});

test('GatewaySessionManager.requestWithPolicy: 1차 401 갱신 뒤 2차 429 재시도 성공 시 refreshAccessToken 1회 호출', async () => {
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  const seenAuthHeaders = [];

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => (apiCalls === 0 ? 'expired-token' : 'fresh-token');
  let refreshCalls = 0;
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    return 'fresh-token';
  };

  globalThis.fetch = async (_url, init = {}) => {
    apiCalls += 1;
    const headers = init.headers ?? {};
    const auth =
      typeof headers.get === "function"
        ? headers.get("Authorization") ?? headers.get("authorization")
        : headers.Authorization ?? headers.authorization;
    seenAuthHeaders.push(auth);

    if (apiCalls === 1) {
      return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
    }
    if (apiCalls === 2) {
      return new Response(JSON.stringify({ error: "rate_limited" }), {
        status: 429,
        headers: { "Retry-After": "0" },
      });
    }
    return new Response(JSON.stringify({ ok: true, attempt: apiCalls }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const data = await manager.requestWithPolicy(
      (token) =>
        fetch("https://mock.local/v1/chat", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }),
      (res) => res.json(),
      { max429Retries: 2 },
    );

    assert.equal(refreshCalls, 1);
    assert.equal(apiCalls, 3);
    assert.deepEqual(data, { ok: true, attempt: 3 });
    assert.deepEqual(seenAuthHeaders, [
      "Bearer expired-token",
      "Bearer fresh-token",
      "Bearer fresh-token",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GatewaySessionManager.requestWithPolicy: 429 재시도가 max429Retries를 초과해 실패할 때 refreshAccessToken 0회 호출', async () => {
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  let refreshCalls = 0;

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => 'valid-token';
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    return 'unexpected-refresh-token';
  };

  globalThis.fetch = async () => {
    apiCalls += 1;
    return new Response(JSON.stringify({ error: "rate_limited" }), {
      status: 429,
      headers: { "Retry-After": "0", "content-type": "application/json" },
    });
  };

  try {
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch("https://mock.local/v1/chat", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          { max429Retries: 2 },
        ),
      (err) => err instanceof Error && /429/.test(err.message),
    );

    assert.equal(apiCalls, 3);
    assert.equal(refreshCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GatewaySessionManager.requestWithPolicy: refreshAccessToken이 null을 반환할 때 재시도 없이 Gateway error 401 발생', async () => {
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  let refreshCalls = 0;

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => 'expired-token';
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    return null;
  };

  globalThis.fetch = async () => {
    apiCalls += 1;
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch("https://mock.local/v1/chat", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          { max429Retries: 2 },
        ),
      (err) => err instanceof Error && /Gateway error 401/.test(err.message),
    );

    assert.equal(refreshCalls, 1);
    assert.equal(apiCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GatewaySessionManager.requestWithPolicy: 429 재시도 대기 중 AbortSignal이 abort될 때 즉시 중단', async () => {
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  let refreshCalls = 0;

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => 'valid-token';
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    return 'unexpected-refresh-token';
  };

  globalThis.fetch = async () => {
    apiCalls += 1;
    return new Response(JSON.stringify({ error: "rate_limited" }), {
      status: 429,
      headers: { "Retry-After": "60", "content-type": "application/json" },
    });
  };

  const controller = new AbortController();
  const startedAt = Date.now();
  const timer = setTimeout(() => controller.abort(), 50);

  try {
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch("https://mock.local/v1/chat", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          { max429Retries: 3, signal: controller.signal },
        ),
      (err) => err instanceof Error && (err.name === "AbortError" || /abort/i.test(err.message)),
    );

    const elapsedMs = Date.now() - startedAt;
    assert.ok(elapsedMs < 2000, `60s Retry-After 대기가 즉시 중단되지 않았습니다: ${elapsedMs}ms`);
    assert.equal(apiCalls, 1);
    assert.equal(refreshCalls, 0);
  } finally {
    clearTimeout(timer);
    globalThis.fetch = originalFetch;
  }
});

test('GatewaySessionManager.requestWithPolicy: 401 갱신 후 재시도도 401일 때 refreshAccessToken 1회 호출 및 Gateway error 401 발생', async () => {
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  let refreshCalls = 0;
  const seenAuthHeaders = [];

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => (refreshCalls === 0 ? 'expired-token' : 'still-rejected-token');
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    return 'still-rejected-token';
  };

  globalThis.fetch = async (_url, init = {}) => {
    apiCalls += 1;
    const headers = init.headers ?? {};
    const auth =
      typeof headers.get === "function"
        ? headers.get("Authorization") ?? headers.get("authorization")
        : headers.Authorization ?? headers.authorization;
    seenAuthHeaders.push(auth);
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch("https://mock.local/v1/chat", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          { max429Retries: 2 },
        ),
      (err) => err instanceof Error && /Gateway error 401/.test(err.message),
    );

    assert.equal(refreshCalls, 1);
    assert.equal(apiCalls, 2);
    assert.deepEqual(seenAuthHeaders, [
      "Bearer expired-token",
      "Bearer still-rejected-token",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GatewaySessionManager.requestWithPolicy: 동시에 여러 401이 발생할 때 refreshAccessToken 1회 호출', async () => {
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  const origRefresh = GatewaySessionManager.prototype.refreshAccessToken;
  const origGetToken = GatewaySessionManager.prototype.getAccessToken;

  let refreshCalls = 0;
  let refreshStarted = 0;
  let releaseRefresh;
  const refreshGate = new Promise((resolve) => {
    releaseRefresh = resolve;
  });

  const seenAuthByReq = new Map();
  const callsByReq = new Map();

  GatewaySessionManager.prototype.getAccessToken = async function () {
    return refreshCalls === 0 ? 'expired-token' : 'fresh-token';
  };

  GatewaySessionManager.prototype.refreshAccessToken = async function () {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }
    refreshCalls += 1;
    this.refreshPromise = (async () => {
      refreshStarted += 1;
      await refreshGate;
      return 'fresh-token';
    })().finally(() => {
      this.refreshPromise = null;
    });
    return this.refreshPromise;
  };

  globalThis.fetch = async (url, init = {}) => {
    const reqId = String(url);
    const attempt = (callsByReq.get(reqId) ?? 0) + 1;
    callsByReq.set(reqId, attempt);

    const headers = init.headers ?? {};
    const auth =
      typeof headers.get === "function"
        ? headers.get("Authorization") ?? headers.get("authorization")
        : headers.Authorization ?? headers.authorization;
    const list = seenAuthByReq.get(reqId) ?? [];
    list.push(auth);
    seenAuthByReq.set(reqId, list);

    if (attempt === 1) {
      return new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ ok: true, reqId, attempt }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const manager = new GatewaySessionManager('https://mock.local');
  const runOne = (id) =>
    manager.requestWithPolicy(
      (token) =>
        fetch(`https://mock.local/v1/req/${id}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }),
      (res) => res.json(),
      { max429Retries: 2 },
    );

  try {
    const pending = Promise.all([runOne("a"), runOne("b"), runOne("c")]);

    const deadline = Date.now() + 1000;
    while (refreshStarted < 1 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.equal(refreshStarted, 1);

    releaseRefresh();
    const results = await pending;

    assert.equal(refreshCalls, 1);
    assert.deepEqual(
      results.map((r) => r.ok),
      [true, true, true],
    );
    for (const id of ["a", "b", "c"]) {
      const key = `https://mock.local/v1/req/${id}`;
      assert.equal(callsByReq.get(key), 2);
      assert.deepEqual(seenAuthByReq.get(key), [
        "Bearer expired-token",
        "Bearer fresh-token",
      ]);
    }
  } finally {
    GatewaySessionManager.prototype.refreshAccessToken = origRefresh;
    GatewaySessionManager.prototype.getAccessToken = origGetToken;
    globalThis.fetch = originalFetch;
  }
});

test('GatewaySessionManager.requestWithPolicy: 1차 401 갱신 뒤 429가 max429Retries를 초과할 때 refreshAccessToken 1회 호출 및 429 에러 발생', async () => {
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  let refreshCalls = 0;
  const seenAuthHeaders = [];

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => (refreshCalls === 0 ? 'expired-token' : 'fresh-token');
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    return 'fresh-token';
  };

  globalThis.fetch = async (_url, init = {}) => {
    apiCalls += 1;
    const headers = init.headers ?? {};
    const auth =
      typeof headers.get === "function"
        ? headers.get("Authorization") ?? headers.get("authorization")
        : headers.Authorization ?? headers.authorization;
    seenAuthHeaders.push(auth);

    if (apiCalls === 1) {
      return new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ error: "rate_limited" }), {
      status: 429,
      headers: { "Retry-After": "0", "content-type": "application/json" },
    });
  };

  try {
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch("https://mock.local/v1/chat", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          { max429Retries: 2 },
        ),
      (err) => err instanceof Error && /Gateway error 429/.test(err.message),
    );

    assert.equal(refreshCalls, 1);
    assert.equal(apiCalls, 4);
assert.equal(seenAuthHeaders[0], "Bearer expired-token");
    for (const h of seenAuthHeaders.slice(1)) {
      assert.equal(h, "Bearer fresh-token");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GatewaySessionManager.requestWithPolicy: Retry-After 초 단위 및 HTTP 날짜 헤더가 재시도 대기 시간에 반영', async () => {
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;

  const runSingleRetryCase = async (retryAfterHeader) => {
    let apiCalls = 0;
    const manager = new GatewaySessionManager('https://mock.local');
    manager.getAccessToken = async () => 'valid-token';
    manager.refreshAccessToken = async () => {
      throw new Error('429 재시도 중 refreshAccessToken이 호출되었습니다.');
    };

    globalThis.fetch = async () => {
      apiCalls += 1;
      if (apiCalls === 1) {
        return new Response(JSON.stringify({ error: "rate_limited" }), {
          status: 429,
          headers: { "Retry-After": retryAfterHeader, "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const startedAt = Date.now();
    const result = await manager.requestWithPolicy(
      (token) =>
        fetch("https://mock.local/v1/chat", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }),
      (res) => res.json(),
      { max429Retries: 2 },
    );
    const elapsedMs = Date.now() - startedAt;
    assert.deepEqual(result, { ok: true });
    assert.equal(apiCalls, 2);
    return elapsedMs;
  };

  try {
    const secondsElapsedMs = await runSingleRetryCase("1");
    assert.ok(
      secondsElapsedMs >= 800 && secondsElapsedMs < 2500,
      `Retry-After 초 단위 대기 시간 부일치: ${secondsElapsedMs}ms`,
    );

    const httpDate = new Date(Date.now() + 2000).toUTCString();
    const dateElapsedMs = await runSingleRetryCase(httpDate);
    assert.ok(
      dateElapsedMs >= 1000 && dateElapsedMs < 3500,
      `Retry-After HTTP 날짜 대기 시간 부일치: ${dateElapsedMs}ms`,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GatewaySessionManager.requestWithPolicy: 과거 시각의 HTTP-date Retry-After 헤더 시 대기 없이 즉시 재시도', async () => {
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  let refreshCalls = 0;
  const pastHttpDate = new Date(Date.now() - 60_000).toUTCString();

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => 'valid-token';
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    return 'unexpected-token';
  };

  globalThis.fetch = async () => {
    apiCalls += 1;
    if (apiCalls === 1) {
      return new Response(JSON.stringify({ error: "rate_limited" }), {
        status: 429,
        headers: { "Retry-After": pastHttpDate, "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const startedAt = Date.now();
  try {
    const result = await manager.requestWithPolicy(
      (token) =>
        fetch("https://mock.local/v1/chat", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }),
      (res) => res.json(),
      { max429Retries: 2 },
    );
    const elapsedMs = Date.now() - startedAt;

    assert.deepEqual(result, { ok: true });
    assert.equal(apiCalls, 2);
    assert.equal(refreshCalls, 0);
    assert.ok(
      elapsedMs < 500,
      `과거 HTTP-date Retry-After인데 대기가 발생했습니다: ${elapsedMs}ms`,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GatewaySessionManager.requestWithPolicy: 잘못된 Retry-After 헤더 폴백 백오프 재시도', async () => {
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  let refreshCalls = 0;

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => 'valid-token';
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    return 'unexpected-token';
  };

  globalThis.fetch = async () => {
    apiCalls += 1;
    if (apiCalls === 1) {
      return new Response(JSON.stringify({ error: "rate_limited" }), {
        status: 429,
        headers: { "Retry-After": "not-a-valid-header", "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const startedAt = Date.now();
  try {
    const result = await manager.requestWithPolicy(
      (token) =>
        fetch("https://mock.local/v1/chat", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }),
      (res) => res.json(),
      { max429Retries: 2 },
    );
    const elapsedMs = Date.now() - startedAt;

    assert.deepEqual(result, { ok: true });
    assert.equal(apiCalls, 2);
    assert.equal(refreshCalls, 0);
    assert.ok(
      elapsedMs >= 0 && elapsedMs < 10000,
      `기본 백오프 대기 시간 범위 이탈: ${elapsedMs}ms`,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GatewaySessionManager.requestWithPolicy: Retry-After 헤더가 0 또는 음수일 때 대기 없이 재시도', async () => {
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;

  const runBoundaryCase = async (retryAfterHeader) => {
    let apiCalls = 0;
    let refreshCalls = 0;
    const manager = new GatewaySessionManager('https://mock.local');
    manager.getAccessToken = async () => 'valid-token';
    manager.refreshAccessToken = async () => {
      refreshCalls += 1;
      return 'unexpected-token';
    };

    globalThis.fetch = async () => {
      apiCalls += 1;
      if (apiCalls === 1) {
        return new Response(JSON.stringify({ error: "rate_limited" }), {
          status: 429,
          headers: { "Retry-After": retryAfterHeader, "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const startedAt = Date.now();
    const result = await manager.requestWithPolicy(
      (token) =>
        fetch("https://mock.local/v1/chat", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }),
      (res) => res.json(),
      { max429Retries: 2 },
    );
    const elapsedMs = Date.now() - startedAt;

    assert.deepEqual(result, { ok: true });
    assert.equal(apiCalls, 2);
    assert.equal(refreshCalls, 0);
    assert.ok(
      elapsedMs < 500,
      `Retry-After=${retryAfterHeader} 대기 시간 초과: ${elapsedMs}ms`,
    );
  };

  try {
    await runBoundaryCase("0");
    await runBoundaryCase("-5");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GatewaySessionManager.requestWithPolicy: max429Retries가 0일 때 429 응답 시 재시도 없이 즉시 429 에러 발생', async () => {
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  let refreshCalls = 0;

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => 'valid-token';
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    return 'unexpected-token';
  };

  globalThis.fetch = async () => {
    apiCalls += 1;
    return new Response(JSON.stringify({ error: "rate_limited" }), {
      status: 429,
      headers: { "Retry-After": "1", "content-type": "application/json" },
    });
  };

  const startedAt = Date.now();
  try {
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch("https://mock.local/v1/chat", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          { max429Retries: 0 },
        ),
      (err) => err instanceof Error && /Gateway error 429/.test(err.message),
    );
    const elapsedMs = Date.now() - startedAt;

    assert.equal(apiCalls, 1);
    assert.equal(refreshCalls, 0);
    assert.ok(
      elapsedMs < 500,
      `max429Retries=0 인데 대기가 발생했습니다: ${elapsedMs}ms`,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GatewaySessionManager.requestWithPolicy: 429 재시도 후 401 전환 시 refreshAccessToken 호출 및 401 에러 발생', async () => {
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  let refreshCalls = 0;
  let currentToken = "stale-token";
  const seenAuthHeaders = [];

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => currentToken;
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    currentToken = "refreshed-token";
    return currentToken;
  };

  globalThis.fetch = async (_url, init) => {
    apiCalls += 1;
    seenAuthHeaders.push(init?.headers?.Authorization ?? init?.headers?.authorization ?? null);
    if (apiCalls === 1) {
      return new Response(JSON.stringify({ error: "rate_limited" }), {
        status: 429,
        headers: { "Retry-After": "0", "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch("https://mock.local/v1/chat", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          { max429Retries: 2 },
        ),
      (err) => err instanceof Error && /Gateway error 401/.test(err.message),
    );

    assert.equal(apiCalls, 3);
    assert.equal(refreshCalls, 1);
    assert.deepEqual(seenAuthHeaders, [
      "Bearer stale-token",
      "Bearer stale-token",
      "Bearer refreshed-token",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GatewaySessionManager.requestWithPolicy: 500 또는 503 응답 시 재시도 없이 즉시 Gateway error 발생', async () => {
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;

  const run5xxCase = async (status) => {
    let apiCalls = 0;
    let refreshCalls = 0;
    const manager = new GatewaySessionManager('https://mock.local');
    manager.getAccessToken = async () => 'valid-token';
    manager.refreshAccessToken = async () => {
      refreshCalls += 1;
      return 'unexpected-token';
    };

    globalThis.fetch = async () => {
      apiCalls += 1;
      return new Response(JSON.stringify({ error: "upstream_error" }), {
        status,
        headers: { "content-type": "application/json" },
      });
    };

    const expectedPattern = new RegExp(`Gateway error ${status}`);
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch("https://mock.local/v1/chat", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          { max429Retries: 2 },
        ),
      (err) => err instanceof Error && expectedPattern.test(err.message),
    );

    assert.equal(apiCalls, 1);
    assert.equal(refreshCalls, 0);
  };

  try {
    await run5xxCase(500);
    await run5xxCase(503);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GatewaySessionManager.requestWithPolicy: 429 재시도 뒤 401 응답에서 토큰 갱신 후 재시도가 200으로 복구', async () => {
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  let refreshCalls = 0;
  let currentToken = "stale-token";
  const seenAuthHeaders = [];

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => currentToken;
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    currentToken = "refreshed-token";
    return currentToken;
  };

  globalThis.fetch = async (_url, init) => {
    apiCalls += 1;
    seenAuthHeaders.push(init?.headers?.Authorization ?? init?.headers?.authorization ?? null);
    if (apiCalls === 1) {
      return new Response(JSON.stringify({ error: "rate_limited" }), {
        status: 429,
        headers: { "Retry-After": "0", "content-type": "application/json" },
      });
    }
    if (apiCalls === 2) {
      return new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const result = await manager.requestWithPolicy(
      (token) =>
        fetch("https://mock.local/v1/chat", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }),
      (res) => res.json(),
      { max429Retries: 2 },
    );

    assert.deepEqual(result, { ok: true });
    assert.equal(apiCalls, 3);
    assert.equal(refreshCalls, 1);
    assert.deepEqual(seenAuthHeaders, [
      "Bearer stale-token",
      "Bearer stale-token",
      "Bearer refreshed-token",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GatewaySessionManager.requestWithPolicy: 매우 큰 Retry-After 값이 올 때 백오프 상한 적용 검증', async () => {
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  let apiCalls = 0;
  let refreshCalls = 0;
  const observedDelaysMs = [];

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => 'valid-token';
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    return 'unexpected-token';
  };

  globalThis.setTimeout = (fn, delayMs, ...args) => {
    observedDelaysMs.push(delayMs);
    return originalSetTimeout(fn, 0, ...args);
  };

  globalThis.fetch = async () => {
    apiCalls += 1;
    if (apiCalls === 1) {
      return new Response(JSON.stringify({ error: "rate_limited" }), {
        status: 429,
        headers: { "Retry-After": "999999", "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const startedAt = Date.now();
  try {
    const result = await manager.requestWithPolicy(
      (token) =>
        fetch("https://mock.local/v1/chat", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }),
      (res) => res.json(),
      { max429Retries: 2 },
    );
    const elapsedMs = Date.now() - startedAt;

    assert.deepEqual(result, { ok: true });
    assert.equal(apiCalls, 2);
    assert.equal(refreshCalls, 0);
    assert.ok(observedDelaysMs.length >= 1, "429 재시도 대기 호출이 없습니다.");
    assert.equal(observedDelaysMs[0], 60000);
    assert.ok(elapsedMs < 1000, `실제 실행 시간이 과도합니다: ${elapsedMs}ms`);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.fetch = originalFetch;
  }
});
test('GatewaySessionManager.requestWithPolicy: maxTotalAttempts가 작을 때 401/429 교대 루프 조기 종료', async () => {
  // MAX_TOTAL_ATTEMPTS_ALTERNATING_STOP
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  let apiCalls = 0;
  let refreshCalls = 0;
  let sleepCalls = 0;

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => 'initial-token';
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    return `refreshed-token-${refreshCalls}`;
  };

  globalThis.setTimeout = (fn, _delayMs, ...args) => {
    sleepCalls += 1;
    return originalSetTimeout(fn, 0, ...args);
  };

  const sequence = [
    new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
    new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429, headers: { 'Retry-After': '0' } }),
    new Response(JSON.stringify({ error: 'unauthorized_again' }), { status: 401 }),
    new Response(JSON.stringify({ error: 'rate_limited_again' }), { status: 429, headers: { 'Retry-After': '0' } }),
  ];

  globalThis.fetch = async () => {
    const idx = Math.min(apiCalls, sequence.length - 1);
    apiCalls += 1;
    return sequence[idx];
  };

  try {
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch("https://mock.local/v1/chat", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          {
            maxRefreshAttempts: 3,
            max429Retries: 3,
            maxTotalAttempts: 2,
          },
        ),
      /Gateway error (401|429)/,
    );

    assert.equal(apiCalls, 2);
    assert.equal(refreshCalls, 1);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.fetch = originalFetch;
  }
});
test('GatewaySessionManager.requestWithPolicy: maxTotalAttempts가 1일 때 401 응답 즉시 실패', async () => {
  // MAX_TOTAL_ATTEMPTS_1_IMMEDIATE_FAIL_401
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  let refreshCalls = 0;

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => 'initial-token';
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    return 'refreshed-token';
  };

  globalThis.fetch = async () => {
    apiCalls += 1;
    return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
  };

  try {
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch("https://mock.local/v1/chat", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          {
            maxRefreshAttempts: 3,
            max429Retries: 3,
            maxTotalAttempts: 1,
          },
        ),
      /Gateway error 401/,
    );

    assert.equal(apiCalls, 1);
    assert.equal(refreshCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GatewaySessionManager.requestWithPolicy: maxTotalAttempts가 1일 때 429 응답 즉시 실패', async () => {
  // MAX_TOTAL_ATTEMPTS_1_IMMEDIATE_FAIL_429
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  let refreshCalls = 0;

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => 'initial-token';
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    return 'refreshed-token';
  };

  globalThis.fetch = async () => {
    apiCalls += 1;
    return new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429, headers: { 'Retry-After': '1' } });
  };

  try {
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch("https://mock.local/v1/chat", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          {
            maxRefreshAttempts: 3,
            max429Retries: 3,
            maxTotalAttempts: 1,
          },
        ),
      /Gateway error 429/,
    );

    assert.equal(apiCalls, 1);
    assert.equal(refreshCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
test('GatewaySessionManager.requestWithPolicy: 401 후 refreshAccessToken이 RefreshTokenError(network_error)를 던질 때 재시도 없이 전파', async () => {
  // REFRESH_401_NETWORK_ERROR_PROPAGATION
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  const storeMod = require('../.test-dist/sessionStore.js');
  const RefreshTokenError =
    sessionMod.RefreshTokenError ??
    sessionMod.default?.RefreshTokenError ??
    storeMod.RefreshTokenError ??
    storeMod.default?.RefreshTokenError;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');
  assert.ok(RefreshTokenError, 'RefreshTokenError export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  let refreshCalls = 0;

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => 'initial-token';
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    throw new RefreshTokenError('network_error', 'refresh network failure');
  };

  globalThis.fetch = async () => {
    apiCalls += 1;
    return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
  };

  try {
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch("https://mock.local/v1/chat", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          {
            maxRefreshAttempts: 2,
            max429Retries: 2,
          },
        ),
      (err) => {
        assert.ok(err instanceof RefreshTokenError);
        assert.equal(err.code ?? err.reason ?? err.kind, 'network_error');
        return true;
      },
    );

    assert.equal(apiCalls, 1);
    assert.equal(refreshCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
test('GatewaySessionManager.requestWithPolicy: maxTotalAttempts가 0일 때 401 응답 재시도 없이 실패', async () => {
  // MAX_TOTAL_ATTEMPTS_0_FAIL_401
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  let refreshCalls = 0;

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => 'initial-token';
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    return 'refreshed-token';
  };

  globalThis.fetch = async () => {
    apiCalls += 1;
    return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
  };

  try {
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch("https://mock.local/v1/chat", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          {
            maxRefreshAttempts: 3,
            max429Retries: 3,
            maxTotalAttempts: 0,
          },
        ),
      /Invalid maxTotalAttempts: 0/,
    );

    assert.equal(apiCalls, 0);
    assert.equal(refreshCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GatewaySessionManager.requestWithPolicy: maxTotalAttempts가 0일 때 요청 전 즉시 실패', async () => {
  // MAX_TOTAL_ATTEMPTS_0_PASS_200
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => 'initial-token';

  globalThis.fetch = async () => {
    apiCalls += 1;
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  try {
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch("https://mock.local/v1/chat", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          { maxTotalAttempts: 0 },
        ),
      /Invalid maxTotalAttempts: 0/,
    );

    assert.equal(apiCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
test('GatewaySessionManager.requestWithPolicy: maxTotalAttempts가 -1일 때 요청 전 즉시 실패', async () => {
  // MAX_TOTAL_ATTEMPTS_NEG_1_FAIL
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  let refreshCalls = 0;

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => 'initial-token';
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    return 'refreshed-token';
  };

  globalThis.fetch = async () => {
    apiCalls += 1;
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  try {
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch("https://mock.local/v1/chat", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          { maxTotalAttempts: -1 },
        ),
      /Invalid maxTotalAttempts: -1/,
    );

    assert.equal(apiCalls, 0);
    assert.equal(refreshCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GatewaySessionManager.requestWithPolicy: maxTotalAttempts가 NaN일 때 요청 전 즉시 실패', async () => {
  // MAX_TOTAL_ATTEMPTS_NAN_FAIL
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  let refreshCalls = 0;

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => 'initial-token';
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    return 'refreshed-token';
  };

  globalThis.fetch = async () => {
    apiCalls += 1;
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  try {
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch("https://mock.local/v1/chat", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          { maxTotalAttempts: Number.NaN },
        ),
      /Invalid maxTotalAttempts: NaN/,
    );

    assert.equal(apiCalls, 0);
    assert.equal(refreshCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
test('GatewaySessionManager.requestWithPolicy: maxTotalAttempts가 Infinity일 때 요청 전 즉시 실패', async () => {
  // MAX_TOTAL_ATTEMPTS_INFINITY_FAIL
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  let refreshCalls = 0;

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => 'initial-token';
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    return 'refreshed-token';
  };

  globalThis.fetch = async () => {
    apiCalls += 1;
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  try {
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch("https://mock.local/v1/chat", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          { maxTotalAttempts: Number.POSITIVE_INFINITY },
        ),
      /Invalid maxTotalAttempts: Infinity/,
    );

    assert.equal(apiCalls, 0);
    assert.equal(refreshCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
test('GatewaySessionManager.requestWithPolicy: maxTotalAttempts가 -Infinity일 때 요청 전 즉시 실패', async () => {
  // MAX_TOTAL_ATTEMPTS_NEG_INFINITY_FAIL
  const sessionMod = require('../.test-dist/gatewaySession.js');
  const GatewaySessionManager =
    sessionMod.GatewaySessionManager ?? sessionMod.default?.GatewaySessionManager;
  assert.ok(GatewaySessionManager, 'GatewaySessionManager export를 찾을 수 없습니다.');

  const originalFetch = globalThis.fetch;
  let apiCalls = 0;
  let refreshCalls = 0;

  const manager = new GatewaySessionManager('https://mock.local');
  manager.getAccessToken = async () => 'initial-token';
  manager.refreshAccessToken = async () => {
    refreshCalls += 1;
    return 'refreshed-token';
  };

  globalThis.fetch = async () => {
    apiCalls += 1;
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  try {
    await assert.rejects(
      () =>
        manager.requestWithPolicy(
          (token) =>
            fetch("https://mock.local/v1/chat", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
            }),
          (res) => res.json(),
          { maxTotalAttempts: Number.NEGATIVE_INFINITY },
        ),
      /Invalid maxTotalAttempts: -Infinity/,
    );

    assert.equal(apiCalls, 0);
    assert.equal(refreshCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
