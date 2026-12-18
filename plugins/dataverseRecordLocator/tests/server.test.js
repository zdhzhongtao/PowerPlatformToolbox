'use strict';

/**
 * server.test.js — the browser-driven login state machine.
 *
 * MSAL blocks for minutes, so the server starts the flow and returns 202; the
 * page polls /api/login/status. These tests drive that machine with a fake auth
 * layer, which is the only way to cover "success", "timeout" and "already
 * running" without a real browser.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const { createServer } = require('../server');

const CFG = {
  dataverse: {
    environmentUrl: 'https://orgb11111111.crm.dynamics.com',
    mcpEndpoint: 'https://orgb11111111.crm.dynamics.com/api/mcp',
  },
  query: { defaultTable: 'fep_eventlog', defaultFields: [], maxTop: 50, maxFields: 30 },
  auth: { redirectPort: 3462, loginHint: 'dev@contoso.com' },
  templates: { file: 'queries.json' },
};

/** Minimal fake auth: getToken resolves or rejects on command. */
function fakeAuth({ mode = 'ok', token = { account: { username: 'dev@contoso.com' }, scope: 's' } } = {}) {
  const calls = [];
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });

  return {
    calls,
    CACHE_FILE: null,
    async getToken(opts) {
      calls.push(opts);
      if (mode === 'ok') return token;
      if (mode === 'slow') {
        await gate;
        return token;
      }
      throw new Error(mode);
    },
    async logout() { calls.push({ logout: true }); },
    release: () => release(),
  };
}

function start(auth, { loginTimeoutMs = 2000 } = {}) {
  const server = createServer({
    auth,
    loadConfig: () => CFG,
    makeRepo: () => ({ tools: async () => [], capabilities: async () => ({ missing: [] }) }),
    loginTimeoutMs,
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function request(port, method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path,
      headers: payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* not json */ }
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function waitFor(fn, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('initial state is idle and reports no cached token', async () => {
  const { server, port } = await start(fakeAuth());
  try {
    const res = await request(port, 'GET', '/api/login/status');
    assert.equal(res.status, 200);
    assert.equal(res.json.status, 'idle');
    assert.equal(res.json.tokenCached, false);
  } finally {
    server.close();
  }
});

test('POST /api/login returns 202 immediately with pending state', async () => {
  const auth = fakeAuth({ mode: 'slow' });
  const { server, port } = await start(auth);
  try {
    const res = await request(port, 'POST', '/api/login');
    assert.equal(res.status, 202, 'the request must not wait for the browser');
    assert.equal(res.json.status, 'pending');
    assert.equal(res.json.alreadyRunning, false);
    assert.equal(auth.calls.length, 1);
    assert.equal(auth.calls[0].forceLogin, true);
    auth.release();
  } finally {
    server.close();
  }
});

test('a second login while pending is rejected with 409', async () => {
  const auth = fakeAuth({ mode: 'slow' });
  const { server, port } = await start(auth);
  try {
    await request(port, 'POST', '/api/login');
    const second = await request(port, 'POST', '/api/login');
    assert.equal(second.status, 409);
    assert.equal(second.json.alreadyRunning, true);
    assert.equal(auth.calls.length, 1, 'the fake browser flow must not be started twice');
    auth.release();
  } finally {
    server.close();
  }
});

test('a completed browser flow flips the state to success with the account', async () => {
  const auth = fakeAuth({ mode: 'ok' });
  const { server, port } = await start(auth);
  try {
    await request(port, 'POST', '/api/login');
    const status = await waitFor(async () => {
      const r = await request(port, 'GET', '/api/login/status');
      return r.json.status === 'success' ? r.json : null;
    });
    assert.equal(status.account, 'dev@contoso.com');
    assert.match(status.message, /登录成功/);
  } finally {
    server.close();
  }
});

test('a browser timeout becomes an AUTH error with a next step', async () => {
  const auth = fakeAuth({ mode: '等待浏览器授权超时（1s）：浏览器中没有完成登录' });
  const { server, port } = await start(auth);
  try {
    await request(port, 'POST', '/api/login');
    const status = await waitFor(async () => {
      const r = await request(port, 'GET', '/api/login/status');
      return r.json.status === 'error' ? r.json : null;
    });
    assert.equal(status.kind, 'AUTH', 'a timeout is an auth problem, not UNKNOWN');
    assert.match(status.hint, /浏览器/);
  } finally {
    server.close();
  }
});

test('a port conflict hint explains that a retry may be needed', async () => {
  const auth = fakeAuth({ mode: '登录回调端口 3462-3467 全部被占用' });
  const { server, port } = await start(auth);
  try {
    await request(port, 'POST', '/api/login');
    const status = await waitFor(async () => {
      const r = await request(port, 'GET', '/api/login/status');
      return r.json.status === 'error' ? r.json : null;
    });
    assert.match(status.hint, /端口|重启/);
  } finally {
    server.close();
  }
});

test('logout resets the state machine', async () => {
  const auth = fakeAuth({ mode: 'ok' });
  const { server, port } = await start(auth);
  try {
    await request(port, 'POST', '/api/login');
    await waitFor(async () => {
      const r = await request(port, 'GET', '/api/login/status');
      return r.json.status === 'success' ? r.json : null;
    });
    const out = await request(port, 'POST', '/api/logout');
    assert.equal(out.status, 200);
    assert.equal(out.json.status, 'idle');
    assert.ok(auth.calls.some((c) => c.logout), 'logout must reach the auth layer');
  } finally {
    server.close();
  }
});

test('unknown API paths still return a classified 400', async () => {
  const { server, port } = await start(fakeAuth());
  try {
    const res = await request(port, 'GET', '/api/nope');
    assert.equal(res.status, 400);
    assert.equal(res.json.kind, 'BAD_REQUEST');
  } finally {
    server.close();
  }
});

test('plugin mode caches hosted connection context within TTL, skips it on /api/templates, and invalidates on refresh=1', async () => {
  let ctxCalls = 0;
  let nowMs = 1_000_000;
  let currentOrg = 'https://dev-a.crm.dynamics.cn';
  let repoCreations = 0;

  const server = createServer({
    auth: fakeAuth(),
    loadConfig: () => CFG,
    isPluginMode: () => true,
    hostedContextTtlMs: 5_000,
    now: () => nowMs,
    getConnectionContext: async () => {
      ctxCalls += 1;
      return {
        ok: true,
        connection: {
          profileId: currentOrg.includes('dev-a') ? 'p-a' : 'p-b',
          profileName: currentOrg.includes('dev-a') ? 'Dev A' : 'UAT B',
          orgUrl: currentOrg,
          organizationName: currentOrg.includes('dev-a') ? 'Org A' : 'Org B',
          environmentType: 'Online',
          detectedApiVersion: 'v9.2',
          userDisplayName: 'alice@contoso.cn',
          connectedAt: '2026-12-16T08:00:00Z',
        },
      };
    },
    makeRepo: () => {
      repoCreations += 1;
      return {
        listTables: async () => ({ count: 1, tables: ['account'] }),
        tools: async () => [],
        capabilities: async () => ({ missing: [] }),
      };
    },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    // 1. 纯本地模板接口不触发宿主连接上下文请求
    const tplRes = await request(port, 'GET', '/api/templates');
    assert.equal(tplRes.status, 200);
    assert.equal(ctxCalls, 0);

    // 2. TTL 内多次需要环境上下文的请求仅触发 1 次宿主查询
    const cfgRes = await request(port, 'GET', '/api/config');
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.json.environmentUrl, 'https://dev-a.crm.dynamics.cn');
    const authRes = await request(port, 'GET', '/api/auth/status');
    assert.equal(authRes.status, 200);
    const tblRes = await request(port, 'GET', '/api/tables');
    assert.equal(tblRes.status, 200);
    assert.equal(ctxCalls, 1);
    assert.equal(repoCreations, 1);

    // 3. 连接切换时通过 ?refresh=1 强制失效并清理旧环境 repo 缓存
    currentOrg = 'https://uat-b.crm.dynamics.cn';
    const refreshed = await request(port, 'GET', '/api/auth/status?refresh=1');
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.json.hostedConnection.orgUrl, 'https://uat-b.crm.dynamics.cn');
    assert.equal(ctxCalls, 2);

    const tblRes2 = await request(port, 'GET', '/api/tables');
    assert.equal(tblRes2.status, 200);
    assert.equal(ctxCalls, 2);
    assert.equal(repoCreations, 2);

    // 4. 超过 TTL 后自动刷新
    nowMs += 6_000;
    const cfgRes2 = await request(port, 'GET', '/api/config');
    assert.equal(cfgRes2.status, 200);
    assert.equal(ctxCalls, 3);
  } finally {
    server.close();
  }
});
