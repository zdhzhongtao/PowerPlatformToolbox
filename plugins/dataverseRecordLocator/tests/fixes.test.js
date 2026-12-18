'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');

const { createServer } = require('../server');
const auth = require('../src/auth');
const errors = require('../src/errors');
const view = require('../src/resultView');
const { McpClient } = require('../src/mcpClient');
const { DataverseRepository } = require('../src/dataverseRepository');
const { DEFAULT_TOOLS, shapes } = require('./helpers/fakeMcpServer');

const CFG = {
  dataverse: {
    environmentUrl: 'https://orgb11111111.crm.dynamics.com',
    mcpEndpoint: 'https://orgb11111111.crm.dynamics.com/api/mcp',
  },
  query: { defaultTable: 'fep_eventlog', defaultFields: [], maxTop: 50, maxFields: 30, validateFields: true, metadataTtlMs: 300000 },
  auth: {
    authority: 'https://login.chinacloudapi.cn',
    tenantId: 't-1',
    clientId: 'c-1',
    redirectPort: 3462,
    loginHint: 'dev@contoso.com',
  },
  templates: { file: 'queries.json' },
  server: { port: 3463 },
};

function dispatch(server, { method = 'GET', url = '/', body = null } = {}) {
  return new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = {};
    req.pause = () => {};

    const chunks = [];
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = {};
    res.writeHead = (status, headers = {}) => {
      res.statusCode = status;
      res.headers = headers;
    };
    res.write = (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    };
    res.end = (chunk) => {
      if (chunk != null) res.write(chunk);
      const text = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = JSON.parse(text); } catch (e) { /* ignore */ }
      res.emit('finish');
      resolve({ status: res.statusCode, headers: res.headers, text, json });
    };

    server.emit('request', req, res);
    setImmediate(() => {
      if (body != null) {
        const raw = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
        req.emit('data', Buffer.isBuffer(raw) ? raw : Buffer.from(raw));
      }
      req.emit('end');
    });
  });
}

test('errors.classify: removes 0x80040265 from NOT_FOUND, classifies invalid_token as AUTH, respects Error.kind', () => {
  assert.notEqual(errors.classify(new Error('0x80040265 plugin exception')).kind, 'NOT_FOUND');
  assert.equal(errors.classify(new Error('invalid_token: signature mismatch')).kind, 'AUTH');
  const plain = new Error('port busy');
  plain.kind = 'MCP_UNAVAILABLE';
  assert.equal(errors.classify(plain).kind, 'MCP_UNAVAILABLE');
});

test('resultView: isError always throws even without English keywords, and recordIdOf avoids FK fields', () => {
  assert.throws(
    () => view.extractRecords({ isError: true, content: [{ type: 'text', text: '查询失败：参数异常' }] }),
    /查询失败/,
  );
  assert.equal(
    view.recordIdOf({ ownerid: '111', transactioncurrencyid: '222', activityid: '333' }, 'email'),
    '333',
  );
  assert.equal(
    view.recordIdOf({ ownerid: '111', transactioncurrencyid: '222' }, 'fep_eventlog'),
    null,
  );
});

test('DataverseRepository.getById resolves activity primaryIdField (activityid)', async () => {
  const calls = [];
  const client = {
    async listTools() { return DEFAULT_TOOLS; },
    async callTool(name, args) {
      calls.push({ name, args });
      if (name === 'describe_table') {
        return shapes.valueWrapper([
          { logicalName: 'activityid', attributeType: 'Uniqueidentifier', isPrimaryId: true },
          { logicalName: 'subject', attributeType: 'String' },
        ]);
      }
      if (name === 'query_records') {
        return shapes.valueWrapper([{ activityid: '0b6c4f9e-1111-4222-8333-444455556666', subject: 'Hi' }]);
      }
      return shapes.emptyValue();
    },
  };
  const repo = new DataverseRepository({ cfg: CFG, client });
  const res = await repo.getById('email', '0b6c4f9e-1111-4222-8333-444455556666', ['subject']);
  const qCall = calls.find((c) => c.name === 'query_records');
  assert.equal(qCall.args.odataFilter, 'activityid eq 0b6c4f9e-1111-4222-8333-444455556666');
  assert.equal(res.ids[0], '0b6c4f9e-1111-4222-8333-444455556666');
});

test('auth helpers: knownAuthorities, abortive error guard, pickAccount, parseAccountInfo', () => {
  assert.deepEqual(auth.knownAuthoritiesFor(CFG), ['login.chinacloudapi.cn']);
  assert.equal(auth.isAbortiveInteractiveError({ errorCode: 'user_cancelled' }), true);
  assert.equal(auth.isAbortiveInteractiveError(new Error('EADDRINUSE 3462')), true);
  assert.equal(auth.isAbortiveInteractiveError(new Error('invalid_scope')), false);

  const accounts = [
    { home_account_id: 'id-a', username: 'a@contoso.com' },
    { home_account_id: 'id-b', username: 'b@contoso.com' },
  ];
  assert.equal(auth.pickAccount(accounts, { homeAccountId: 'id-b' }).username, 'b@contoso.com');

  const rawCache = {
    Account: { k1: accounts[0], k2: accounts[1] },
    AccessToken: {
      t1: { home_account_id: 'id-b', expires_on: '1800000000', cached_at: '1799996400' },
    },
  };
  const info = auth.parseAccountInfo(rawCache, { homeAccountId: 'id-b' }, 1799997000 * 1000);
  assert.equal(info.cached, true);
  assert.equal(info.username, 'b@contoso.com');
  assert.equal(info.expired, false);
  assert.equal(info.expiresAt, new Date(1800000000 * 1000).toISOString());
});

test('McpClient deduplicates concurrent initialize(), preserves HTTP error body, and times out stalled body', async () => {
  let initCount = 0;
  const client = new McpClient({
    endpoint: 'https://fake/api/mcp',
    getToken: async () => 'tok',
    fetchImpl: async (_url, init) => {
      const payload = JSON.parse(init.body);
      if (payload.method === 'initialize') {
        initCount += 1;
        await new Promise((r) => setTimeout(r, 20));
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: { get: () => 'application/json' },
          text: async () => JSON.stringify({ jsonrpc: '2.0', id: payload.id, result: { serverInfo: { name: 'x' } } }),
        };
      }
      return {
        ok: true,
        status: 202,
        statusText: 'Accepted',
        headers: { get: () => '' },
        text: async () => '',
      };
    },
  });
  await Promise.all([client.initialize(), client.initialize(), client.initialize()]);
  assert.equal(initCount, 1);

  const errClient = new McpClient({
    endpoint: 'https://fake/api/mcp',
    getToken: async () => 'tok',
    fetchImpl: async () => ({
      ok: false,
      status: 500,
      statusText: 'Server Error',
      headers: { get: () => 'text/plain' },
      text: async () => 'detailed server failure reason',
    }),
  });
  await assert.rejects(() => errClient.initialize(), /detailed server failure reason/);

  const slowBodyClient = new McpClient({
    endpoint: 'https://fake/api/mcp',
    getToken: async () => 'tok',
    timeoutMs: 40,
    fetchImpl: async (_u, { signal }) => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: () => 'text/event-stream' },
      text: () => new Promise((_, reject) => {
        signal.addEventListener('abort', () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
      }),
    }),
  });
  await assert.rejects(() => slowBodyClient.initialize(), /timed out/);
});

test('server in-process: body limit 413, bad JSON 400, bad link/template 400, traversal 403, repo reuse & runSeq guard', async () => {
  let repoCreations = 0;
  let releaseLogin = null;
  const fakeAuth = {
    CACHE_FILE: null,
    accountInfo: () => ({ cached: true, username: 'cached@contoso.com', accounts: ['cached@contoso.com'], expiresAt: null, expired: false }),
    getToken: () => new Promise((resolve) => {
      releaseLogin = () => resolve({ account: { username: 'late@contoso.com' }, scope: 's' });
    }),
    logout: async () => {},
  };
  const server = createServer({
    auth: fakeAuth,
    loadConfig: () => CFG,
    makeRepo: () => {
      repoCreations += 1;
      return {
        listTables: async () => ({ table: null, count: 0, tables: [] }),
        tools: async () => [],
        capabilities: async () => ({ missing: [] }),
      };
    },
  });

  // Body too large -> 413
  const big = await dispatch(server, { method: 'POST', url: '/api/query', body: 'x'.repeat(260 * 1024) });
  assert.equal(big.status, 413);

  // Invalid JSON -> 400
  const badJson = await dispatch(server, { method: 'POST', url: '/api/query', body: '{bad' });
  assert.equal(badJson.status, 400);

  // /api/link bad input -> 400
  const badLink = await dispatch(server, { method: 'GET', url: '/api/link?table=BAD' });
  assert.equal(badLink.status, 400);
  assert.equal(badLink.json.kind, 'BAD_REQUEST');

  // DELETE /api/templates/%E0%A4%A -> 400
  const badDel = await dispatch(server, { method: 'DELETE', url: '/api/templates/%E0%A4%A' });
  assert.equal(badDel.status, 400);
  assert.equal(badDel.json.kind, 'BAD_REQUEST');

  // Static traversal -> 403
  const trav = await dispatch(server, { method: 'GET', url: '/%2e%2e%2fpackage.json' });
  assert.equal(trav.status, 403);

  // Repo reused across requests, cleared on logout
  await dispatch(server, { method: 'GET', url: '/api/tables' });
  await dispatch(server, { method: 'GET', url: '/api/tables' });
  assert.equal(repoCreations, 1);

  // /api/auth/status reports real accountInfo
  const st = await dispatch(server, { method: 'GET', url: '/api/auth/status' });
  assert.equal(st.status, 200);
  assert.equal(st.json.account, 'cached@contoso.com');

  // runSeq prevents stale login from clobbering state after logout
  const loginRes = await dispatch(server, { method: 'POST', url: '/api/login' });
  assert.equal(loginRes.status, 202);
  await dispatch(server, { method: 'POST', url: '/api/logout' });
  releaseLogin();
  await new Promise((r) => setTimeout(r, 30));
  const afterStale = await dispatch(server, { method: 'GET', url: '/api/auth/status' });
  assert.equal(afterStale.json.status, 'idle');

  // Repo recreated after logout
  await dispatch(server, { method: 'GET', url: '/api/tables' });
  assert.equal(repoCreations, 2);
});
