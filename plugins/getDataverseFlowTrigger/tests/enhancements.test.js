'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const auth = require('../src/auth');
const query = require('../src/query');
const failures = require('../src/failures');
const report = require('../src/report');
const { createLoginController } = require('../src/loginController');
const { server, HOST, buildWarnings } = require('../server');

// ------------------------------------------------------------------ auth.js

test('parseAccountInfo reads MSAL snake_case expires_on and filters by active home_account_id', () => {
  const nowMs = Date.UTC(2026, 11, 8, 6, 0, 0);
  const nowSec = Math.floor(nowMs / 1000);
  const raw = {
    Account: {
      a: { home_account_id: 'uid-a.tid-1', username: 'alice@contoso.cn' },
      b: { home_account_id: 'uid-b.tid-1', username: 'bob@contoso.cn' },
    },
    AccessToken: {
      ta: {
        home_account_id: 'uid-a.tid-1',
        cached_at: String(nowSec - 7200),
        expires_on: String(nowSec - 600), // expired 10m ago
      },
      tb: {
        home_account_id: 'uid-b.tid-1',
        cached_at: String(nowSec - 60),
        expires_on: String(nowSec + 3600), // valid for 1h
      },
    },
  };

  const infoA = auth.parseAccountInfo(raw, { homeAccountId: 'uid-a.tid-1', username: 'alice@contoso.cn' }, nowMs);
  assert.equal(infoA.cached, true);
  assert.equal(infoA.username, 'alice@contoso.cn');
  assert.equal(infoA.homeAccountId, 'uid-a.tid-1');
  assert.equal(infoA.expired, true);
  assert.ok(infoA.expiresAt);
  assert.deepEqual(infoA.accounts, ['alice@contoso.cn', 'bob@contoso.cn']);

  const infoB = auth.parseAccountInfo(raw, { homeAccountId: 'uid-b.tid-1', username: 'bob@contoso.cn' }, nowMs);
  assert.equal(infoB.username, 'bob@contoso.cn');
  assert.equal(infoB.expired, false);
});

test('portalBaseFor and apiHostFor respect cloud config (CN, global, explicit)', () => {
  assert.equal(auth.portalBaseFor({ cloud: { apiBase: 'https://api.powerautomate.cn' } }), 'https://make.powerautomate.cn');
  assert.equal(auth.portalBaseFor({ cloud: { apiBase: 'https://api.flow.microsoft.com' } }), 'https://make.powerautomate.com');
  assert.equal(
    auth.portalBaseFor({ cloud: { apiBase: 'https://api.powerautomate.cn', portalBase: 'https://custom.example.com/' } }),
    'https://custom.example.com',
  );
  assert.equal(auth.apiHostFor({ cloud: { apiBase: 'https://api.flow.microsoft.com/v1' } }), 'api.flow.microsoft.com');
});

test('isAbortiveInteractiveError stops second scope retry on cancel, timeout, or busy port', () => {
  assert.equal(auth.isAbortiveInteractiveError(new Error('user_cancelled: User cancelled')), true);
  assert.equal(auth.isAbortiveInteractiveError(new Error('listen EADDRINUSE: address already in use')), true);
  assert.equal(auth.isAbortiveInteractiveError(new Error('interactive login timed out')), true);
  assert.equal(auth.isAbortiveInteractiveError(new Error('AADSTS65001: consent required for scope')), false);
});

test('loginController ignores stale run resolution after reset()', async () => {
  let resolveFirst;
  const ctrl = createLoginController({
    getToken: () => new Promise((r) => { resolveFirst = r; }),
    accountInfo: () => ({ cached: false, username: null, expired: null }),
  });
  ctrl.start();
  ctrl.reset();
  assert.equal(ctrl.state.status, 'idle');
  resolveFirst({ account: { username: 'stale@contoso.cn' } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ctrl.state.status, 'idle');
});

// ------------------------------------------------------------------ query.js

test('parseTimeInput parses bare YYYY-MM-DD as Beijing 00:00:00 (matching YYYYMMDD)', () => {
  const iso = query.parseTimeInput('2026-08-09');
  const compact = query.parseTimeInput('20260809');
  assert.ok(iso);
  assert.equal(iso.toISOString(), '2026-08-08T16:00:00.000Z');
  assert.equal(iso.getTime(), compact.getTime());
});

test('validateTimeRange rejects invalid dates and inverted ranges', () => {
  assert.equal(query.validateTimeRange({ from: 'not-a-date' }).ok, false);
  assert.equal(query.validateTimeRange({ to: 'bad' }).ok, false);
  assert.equal(query.validateTimeRange({ from: '2026-08-09T12:00', to: '2026-08-09T12:00' }).ok, false);
  assert.equal(query.validateTimeRange({ from: '2026-08-09T13:00', to: '2026-08-09T12:00' }).ok, false);
  assert.equal(query.validateTimeRange({ from: '2026-08-09T11:00', to: '2026-08-09T12:00' }).ok, true);
});

test('filterRuns does not throw when from/to is unparseable', () => {
  const runs = [{ name: 'r1', properties: { status: 'Succeeded', startTime: '2026-08-09T03:00:00Z' } }];
  assert.doesNotThrow(() => query.filterRuns(runs, { from: 'invalid', to: 'also-invalid' }));
});

test('scanRunActions still includes inputs/outputs when action metadata matches', async () => {
  const fakeApi = {
    async getActions() {
      return [{ name: 'List_rows_target', properties: { status: 'Succeeded' } }];
    },
    async getActionPayload() {
      return { inputs: { filter: 'abc' }, outputs: { count: 1 } };
    },
  };
  const hits = await query.scanRunActions(fakeApi, { flowId: 'f1', runName: 'r1', text: 'List_rows_target' });
  assert.equal(hits.length, 1);
  assert.deepEqual(hits[0].inputs, { filter: 'abc' });
  assert.deepEqual(hits[0].outputs, { count: 1 });
});

test('findRunsByTriggerValues and collectFailures surface scanErrors instead of silently returning 0', async () => {
  const brokenApi = {
    async listRuns(_flowId, { onPage }) {
      await onPage([
        { name: 'r1', properties: { status: 'Failed', startTime: '2026-08-09T03:00:00Z' } },
        { name: 'r2', properties: { status: 'Failed', startTime: '2026-08-09T02:00:00Z' } },
      ]);
    },
    async getTriggerPayload() { throw new Error('HTTP 404 workflow deleted'); },
    async getActions() { throw new Error('HTTP 404 workflow deleted'); },
  };
  const r1 = await query.findRunsByTriggerValues(brokenApi, { flowId: 'f1', values: ['abc'] });
  assert.equal(r1.matched.length, 0);
  assert.equal(r1.scanErrors.count, 2);
  assert.match(r1.scanErrors.sample, /404/);

  const r2 = await failures.collectFailures(brokenApi, { flowId: 'f1' });
  assert.equal(r2.failedRuns, 0);
  assert.equal(r2.scanErrors.count, 2);
  assert.match(r2.scanErrors.sample, /404/);
});

test('fetchRunsInWindow stops cleanly when AbortSignal is aborted', async () => {
  const ac = new AbortController();
  let pages = 0;
  const api = {
    async listRuns(_flowId, { onPage }) {
      for (let p = 0; p < 5; p++) {
        pages++;
        const cont = await onPage([{ name: `r${p}`, properties: { status: 'Succeeded', startTime: '2026-08-09T03:00:00Z' } }]);
        if (p === 0) ac.abort();
        if (cont === false) break;
      }
    },
  };
  const res = await query.fetchRunsInWindow(api, { flowId: 'f1', signal: ac.signal });
  assert.equal(res.cancelled, true);
  assert.ok(pages <= 2);
});

test('getRunDetail produces schemaVersion 1.0 snapshot with sorted actions', async () => {
  const api = {
    async getRun() {
      return {
        name: 'run-123',
        properties: {
          status: 'Failed',
          startTime: '2026-08-09T03:00:00Z',
          endTime: '2026-08-09T03:00:05Z',
          trigger: { name: 'manual', status: 'Succeeded', inputsLink: { uri: 'u1' }, outputsLink: { uri: 'u2' } },
        },
      };
    },
    async fetchLink(link) {
      return link && link.uri === 'u1' ? { body: { id: '42' } } : { headers: {} };
    },
    async getActions() {
      return [
        { name: 'Step_2', type: 'OpenApiConnection', properties: { status: 'Failed', startTime: '2026-08-09T03:00:02Z', endTime: '2026-08-09T03:00:04Z', error: { code: 'BadRequest', message: 'boom' } } },
        { name: 'Step_1', type: 'Compose', properties: { status: 'Succeeded', startTime: '2026-08-09T03:00:01Z', endTime: '2026-08-09T03:00:02Z' } },
      ];
    },
    async getActionPayload(act) {
      return { inputs: { step: act.name }, outputs: { ok: act.name === 'Step_1' } };
    },
  };
  const detail = await query.getRunDetail(api, { flowId: 'flow-1', runId: 'run-123' });
  assert.equal(detail.schemaVersion, '1.0');
  assert.equal(detail.runId, 'run-123');
  assert.equal(detail.durationMs, 5000);
  assert.deepEqual(detail.trigger.inputs, { body: { id: '42' } });
  assert.deepEqual(detail.actions.map((a) => a.name), ['Step_1', 'Step_2']);
  assert.equal(detail.actions[1].durationMs, 2000);
  assert.equal(detail.actions[1].error.code, 'BadRequest');
});

test('report.buildRunUrl respects custom portalBase', () => {
  const url = report.buildRunUrl({
    environment: 'env-1',
    flowId: 'flow-1',
    runId: 'run-1',
    portalBase: 'https://make.powerautomate.com',
  });
  assert.equal(url, 'https://make.powerautomate.com/environments/env-1/flows/flow-1/runs/run-1');
});

// ------------------------------------------------------------------ server.js

const { EventEmitter } = require('node:events');

function invokeServer(method, reqPath, bodyObj) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = reqPath;
    req.headers = {};
    req.destroy = () => {};

    const res = new EventEmitter();
    res.statusCode = 200;
    res._headers = {};
    const chunks = [];
    res.writeHead = (status, headers = {}) => {
      res.statusCode = status;
      for (const [k, v] of Object.entries(headers)) res._headers[k.toLowerCase()] = v;
    };
    res.end = (chunk) => {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      res.emit('finish');
      const text = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = JSON.parse(text); } catch { /* not json */ }
      resolve({ status: res.statusCode, headers: res._headers, text, json });
    };

    try {
      server.emit('request', req, res);
      if (bodyObj !== undefined) {
        req.emit('data', Buffer.from(JSON.stringify(bodyObj), 'utf8'));
      }
      req.emit('end');
    } catch (e) {
      reject(e);
    }
  });
}

test('server binds to 127.0.0.1 by default and serves core endpoints cleanly', async () => {
  assert.equal(HOST, '127.0.0.1');
  assert.equal(buildWarnings({ scanErrors: { count: 3, sample: 'HTTP 404' }, cancelled: true }).length, 2);

  const cfgRes = await invokeServer('GET', '/api/config');
  assert.equal(cfgRes.status, 200);
  assert.ok(cfgRes.json.portalBase);

  // Invalid time range returns 400 immediately without touching Power Automate
  const badTime = await invokeServer('POST', '/api/search', {
    flowId: 'f1', environment: 'e1', matchType: 'time',
    from: '2026-08-09T12:00', to: '2026-08-09T11:00',
  });
  assert.equal(badTime.status, 400);
  assert.match(badTime.json.error, /开始时间必须早于结束时间/);

  // Pre-computed summary report renders instantly without API calls
  const repHtml = await invokeServer('POST', '/api/report', {
    flowId: 'f1',
    environment: 'e1',
    flowName: 'Demo Flow',
    format: 'html',
    summary: {
      totalRuns: 10,
      scanned: 10,
      failedRuns: 2,
      clusters: [{
        actionName: 'Create_row',
        errorCode: 'BadRequest',
        errorMessage: 'Missing required field',
        count: 2,
        firstOccurred: '2026-08-09T01:00:00Z',
        lastOccurred: '2026-08-09T02:00:00Z',
        runIds: [{ runId: 'run-a', startTime: '2026-08-09T02:00:00Z' }],
      }],
    },
  });
  assert.equal(repHtml.status, 200);
  assert.match(repHtml.headers['content-type'], /text\/html/);
  assert.match(repHtml.text, /Demo Flow/);
  assert.match(repHtml.text, /Create_row/);

  const repMd = await invokeServer('POST', '/api/report', {
    flowId: 'f1',
    environment: 'e1',
    format: 'md',
    summary: { totalRuns: 0, scanned: 0, failedRuns: 0, clusters: [] },
  });
  assert.equal(repMd.status, 200);
  assert.match(repMd.headers['content-type'], /text\/markdown/);
  assert.match(repMd.text, /所选范围内没有失败记录/);

  // Progress & cancel on unknown jobId
  const prog = await invokeServer('GET', '/api/progress?jobId=nonexistent');
  assert.equal(prog.status, 200);
  assert.equal(prog.json.found, false);

  const cancel = await invokeServer('POST', '/api/cancel?jobId=nonexistent');
  assert.equal(cancel.status, 200);
  assert.equal(cancel.json.found, false);
});
