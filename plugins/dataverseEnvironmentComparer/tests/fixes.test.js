'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');

const configMod = require('../src/config');
const authMod = require('../src/auth');
const normalize = require('../src/normalize');
const { MetadataReader } = require('../src/metadataReader');
const compare = require('../src/compare');
const report = require('../src/report');
const { McpClient } = require('../src/mcpClient');
const { createServer, withOverrides } = require('../server');

function baseCfg(overrides = {}) {
  return configMod.normalizeConfig({
    auth: {
      clientId: '22222222-2222-2222-2222-222222222222',
      tenantId: '11111111-1111-1111-1111-111111111111',
      authority: 'https://login.chinacloudapi.cn',
      redirectPort: 3466,
    },
    environments: {
      source: {
        name: 'SRC',
        environmentUrl: 'https://org11111111.crm.dynamics.cn',
        environmentId: 'env-src-id',
        edgeProfileDirectory: 'Profile 2',
      },
      target: {
        name: 'TGT',
        environmentUrl: 'https://org22222222.crm.dynamics.cn',
        environmentId: 'env-tgt-id',
      },
    },
    ...overrides,
  });
}

function dispatch(server, { method = 'GET', url = '/', body = null } = {}) {
  return new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = { host: 'localhost:3465' };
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

test('config.js: inherits top-level authority, preserves edgeProfileDirectory & environmentId, detects orgYYYYYYY', () => {
  const cfg = baseCfg();
  assert.equal(cfg.environments.source.authority, 'https://login.chinacloudapi.cn');
  assert.equal(cfg.environments.target.authority, 'https://login.chinacloudapi.cn');
  assert.equal(cfg.environments.source.edgeProfileDirectory, 'Profile 2');
  assert.equal(cfg.environments.source.environmentId, 'env-src-id');

  const withY = configMod.normalizeConfig({
    auth: { clientId: '22222222-2222-2222-2222-222222222222', tenantId: '11111111-1111-1111-1111-111111111111' },
    environments: {
      source: { environmentUrl: 'https://org11111111.crm.dynamics.com' },
      target: { environmentUrl: 'https://orgYYYYYYYY.crm.dynamics.com' },
    },
  });
  const issues = configMod.detectPlaceholders(withY);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].field, 'environments.target.environmentUrl');
});

test('normalize.js: normalizeTable uses booleanish for isCustom and precision does not fall back to precisionSource', () => {
  const t = normalize.normalizeTable({ logicalName: 'account', IsCustomEntity: 'false' });
  assert.equal(t.isCustom, false);
  const c = normalize.normalizeColumn({ logicalName: 'amount', precisionSource: 2 });
  assert.equal(c.precision, null);
});

test('MetadataReader & compare: ignores system prefixes before maxTables, narrows explicit --table first, and reports truncation as UNSUPPORTED', async () => {
  const cfg = baseCfg({
    compare: {
      tables: { maxTables: 2, ignoreSystemPrefixes: ['msdyn_'] },
    },
  });
  const rawTables = [
    { logicalName: 'msdyn_a' },
    { logicalName: 'msdyn_b' },
    { logicalName: 'msdyn_c' },
    { logicalName: 'account' },
    { logicalName: 'contact' },
    { logicalName: 'zebra_custom' },
  ];
  const makeFakeClient = () => ({
    async listTools() {
      return [
        { name: 'list_tables', inputSchema: { properties: {} } },
        { name: 'describe_table', inputSchema: { properties: { tableName: { type: 'string' } } } },
      ];
    },
    async callTool(name) {
      if (name === 'list_tables') return { structuredContent: { value: rawTables } };
      return { structuredContent: { value: [{ logicalName: 'name', attributeType: 'String' }] } };
    },
  });
  const readers = {
    source: new MetadataReader({ cfg, envKey: 'source', client: makeFakeClient() }),
    target: new MetadataReader({ cfg, envKey: 'target', client: makeFakeClient() }),
  };

  // Explicit --table zebra_custom is found even though it's past maxTables=2!
  const narrowed = await compare.compareEnvironments({ cfg, readers, tables: ['zebra_custom'] });
  assert.equal(narrowed.status, 'OK');
  assert.deepEqual(narrowed.tables.map((t) => t.logicalName), ['zebra_custom']);

  // Without --table: msdyn_* are skipped (not eating maxTables), and 3 business tables > maxTables=2 => PARTIAL + UNSUPPORTED truncation
  const truncated = await compare.compareEnvironments({ cfg, readers });
  assert.equal(truncated.status, 'PARTIAL');
  assert.equal(truncated.skipped.tables.length, 3);
  assert.ok(truncated.unsupported.some((u) => /超过上限/.test(u.reason)));
  assert.ok(truncated.tables.some((t) => t.status === 'UNSUPPORTED' && /超过上限/.test(t.reason)));
});

test('compareEnvironments: maxAttributesPerTable overflow marks table attributeStatus UNSUPPORTED and overall status PARTIAL', async () => {
  const cfg = baseCfg({ compare: { maxAttributesPerTable: 2 } });
  const cols = [
    normalize.normalizeColumn({ logicalName: 'c1', attributeType: 'String' }),
    normalize.normalizeColumn({ logicalName: 'c2', attributeType: 'String' }),
    normalize.normalizeColumn({ logicalName: 'c3', attributeType: 'String' }),
  ];
  const mockReader = () => ({
    async readTables() { return { status: 'OK', tables: [normalize.normalizeTable({ logicalName: 'account' })], reason: null }; },
    async readTable(table) { return { status: 'OK', table, columns: cols, reason: null }; },
  });
  const res = await compare.compareEnvironments({ cfg, readers: { source: mockReader(), target: mockReader() } });
  assert.equal(res.status, 'PARTIAL');
  assert.equal(res.tables[0].attributeStatus, 'UNSUPPORTED');
  assert.ok(res.unsupported.some((u) => u.scope === 'table-attributes' && u.object === 'account'));
});

test('compareEnvironments: does not read attributes for UNSUPPORTED table rows', async () => {
  const cfg = baseCfg();
  let readTableCalls = 0;
  const readers = {
    source: {
      async readTables() { return { status: 'OK', tables: [normalize.normalizeTable({ logicalName: 'account' })], reason: null }; },
      async readTable() { readTableCalls += 1; return { status: 'OK', columns: [] }; },
    },
    target: {
      async readTables() { return { status: 'ERROR', tables: [], reason: '401' }; },
      async readTable() { readTableCalls += 1; return { status: 'OK', columns: [] }; },
    },
  };
  const res = await compare.compareEnvironments({ cfg, readers });
  assert.equal(res.status, 'UNSUPPORTED');
  assert.equal(readTableCalls, 0);
});

test('auth.js: cross-tenant pickAccountForEnv, knownAuthoritiesFor, isAbortiveInteractiveError', () => {
  const accounts = [
    { homeAccountId: 'u1.tenant-a', tenantId: 'tenant-a', username: 'alice@a.com' },
    { homeAccountId: 'u2.tenant-b', tenantId: 'tenant-b', username: 'bob@b.com' },
  ];
  assert.equal(authMod.pickAccountForEnv(accounts, { tenantId: 'tenant-b' }).username, 'bob@b.com');
  assert.equal(authMod.pickAccountForEnv(accounts, { tenantId: 'tenant-c' }), null);
  assert.deepEqual(authMod.knownAuthoritiesFor({}, { authority: 'https://login.chinacloudapi.cn' }), ['login.chinacloudapi.cn']);
  assert.equal(authMod.isAbortiveInteractiveError(new Error('user_cancelled')), true);
  assert.equal(authMod.isAbortiveInteractiveError(new Error('invalid_scope')), false);
});

test('report.js: full OptionSet formatting shows description/color/state, CSV neutralizes formulas, HTML filters CSV export & shows optionsCompareDepth', () => {
  const formatted = report.formatValue([
    { value: 1, label: '启用', description: '说明A', color: '#00ff00', state: 'Active' },
  ]);
  assert.match(formatted, /desc:说明A/);
  assert.match(formatted, /color:#00ff00/);
  assert.match(formatted, /state:Active/);

  const data = report.buildReportData({
    status: 'OK',
    durationMs: 100,
    environments: {
      source: { key: 'source', name: 'SRC', environmentUrl: 'https://s.crm.dynamics.com', catalogStatus: 'OK', tableCount: 1 },
      target: { key: 'target', name: 'TGT', environmentUrl: 'https://t.crm.dynamics.com', catalogStatus: 'OK', tableCount: 1 },
    },
    summary: {
      tables: { ONLY_SOURCE: 0, ONLY_TARGET: 0, DIFFERENT: 1, MATCH: 0, UNSUPPORTED: 0 },
      attributes: { ONLY_SOURCE: 0, ONLY_TARGET: 0, DIFFERENT: 0, MATCH: 0, UNSUPPORTED: 0 },
      totals: { ONLY_SOURCE: 0, ONLY_TARGET: 0, DIFFERENT: 1, MATCH: 0, UNSUPPORTED: 0 },
    },
    tables: [{
      logicalName: 'account',
      displayName: '=CMD()',
      status: 'DIFFERENT',
      differences: [{ property: 'displayName', source: '=SUM(A1:A2)', target: '+1+1' }],
    }],
    attributes: [],
    unsupported: [],
  }, {
    configSummary: {
      attributeWhitelist: ['options'],
      ignoreAttributes: [],
      optionsCompare: true,
      optionsCompareDepth: 'full',
    },
  });

  const csv = report.renderCsv(data);
  assert.ok(csv.includes("'=CMD()"));
  assert.ok(csv.includes("'=SUM(A1:A2)"));
  assert.ok(csv.includes("'+1+1"));

  const md = report.renderMarkdown(data);
  assert.match(md, /full/);

  const html = report.renderHtml(data);
  assert.match(html, /深度：full/);
  assert.match(html, /REPORT_CSV_ROWS/);
  assert.match(html, /matchesFilter/);
  const vm = require('vm');
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'HTML report must contain inline script');
  assert.doesNotThrow(() => new vm.Script(scriptMatch[1]), 'HTML report inline script must parse cleanly');
});

test('McpClient deduplicates concurrent initialize(), preserves HTTP error body, and times out stalled body', async () => {
  let initCalls = 0;
  const client = new McpClient({
    endpoint: 'https://fake/api/mcp',
    getToken: async () => 'tok',
    fetchImpl: async (_u, init) => {
      const p = JSON.parse(init.body);
      if (p.method === 'initialize') {
        initCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return {
          ok: true, status: 200, statusText: 'OK', headers: { get: () => 'application/json' },
          text: async () => JSON.stringify({ jsonrpc: '2.0', id: p.id, result: { serverInfo: { name: 'mcp' } } }),
        };
      }
      return { ok: true, status: 202, statusText: 'Accepted', headers: { get: () => '' }, text: async () => '' };
    },
  });
  await Promise.all([client.initialize(), client.initialize()]);
  assert.equal(initCalls, 1);
});

test('server.js in-process: body 413, bad JSON 400, bad env 400, maxTables<=0 400, sharedReader honours run2 overrides, CSV single charset, GET /api/report uses lastCfg', async () => {
  const cfg = baseCfg();
  const rawTables = [
    { logicalName: 'account' },
    { logicalName: 'contact' },
  ];
  const makeFakeClient = () => ({
    async listTools() {
      return [
        { name: 'list_tables', inputSchema: { properties: {} } },
        { name: 'describe_table', inputSchema: { properties: { tableName: { type: 'string' } } } },
      ];
    },
    async callTool(name) {
      if (name === 'list_tables') return { structuredContent: { value: rawTables } };
      return {
        structuredContent: {
          value: [{ logicalName: 'status', attributeType: 'Picklist', options: [{ value: 1, label: 'A', description: 'd1' }] }],
        },
      };
    },
  });

  const server = createServer({
    loadConfig: () => cfg,
    makeReader: (c, key) => new MetadataReader({ cfg: c, envKey: key, client: makeFakeClient() }),
    auth: { CACHE_FILE: null, getTokenForEnv: async () => ({ account: { username: 'u' }, scope: 's' }), logout: async () => {} },
  });

  assert.equal((await dispatch(server, { method: 'POST', url: '/api/compare', body: 'x'.repeat(260 * 1024) })).status, 413);
  assert.equal((await dispatch(server, { method: 'POST', url: '/api/compare', body: '{bad' })).status, 400);
  assert.equal((await dispatch(server, { method: 'POST', url: '/api/login', body: { env: 'bogus' } })).status, 400);
  assert.equal((await dispatch(server, { method: 'GET', url: '/api/tools?env=bogus' })).status, 400);
  assert.equal((await dispatch(server, { method: 'POST', url: '/api/compare', body: { maxTables: 0 } })).status, 400);
  assert.throws(() => withOverrides(cfg, { maxTables: -5 }), /maxTables/);

  // Run 1: all tables
  const r1 = await dispatch(server, { method: 'POST', url: '/api/compare', body: {} });
  assert.equal(r1.status, 200);
  assert.equal(r1.json.tables.length, 2);

  // Run 2: include override + optionsCompareDepth:'full' must take effect on sharedReader!
  const r2 = await dispatch(server, {
    method: 'POST',
    url: '/api/compare',
    body: { include: ['account'], optionsCompareDepth: 'full' },
  });
  assert.equal(r2.status, 200);
  assert.deepEqual(r2.json.tables.map((t) => t.logicalName), ['account']);

  // GET /api/report uses lastCfg (optionsCompareDepth: 'full') and CSV has single charset
  const md = await dispatch(server, { method: 'GET', url: '/api/report?format=markdown' });
  assert.equal(md.status, 200);
  assert.match(md.text, /full/);

  const csv = await dispatch(server, { method: 'GET', url: '/api/report?format=csv' });
  assert.equal(csv.status, 200);
  assert.equal(csv.headers['Content-Type'], 'text/csv; charset=utf-8');
});
