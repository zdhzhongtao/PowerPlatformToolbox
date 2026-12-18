'use strict';

/**
 * integration.test.js — end-to-end through the real transport stack:
 * HTTP JSON-RPC → capabilities → MetadataReader → compare → report,
 * plus the server.js HTTP surface.
 *
 * Uses two local fake MCP servers (one per environment) so the whole pipeline
 * runs over real sockets without touching a real Dataverse tenant.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { startFakeMcp } = require('./helpers/fakeMcpServer');
const { McpClient } = require('../src/mcpClient');
const { MetadataReader } = require('../src/metadataReader');
const { compareEnvironments } = require('../src/compare');
const reportMod = require('../src/report');
const { createServer } = require('../server');

const WHITELIST = ['attributeType', 'requiredLevel', 'maxLength', 'options'];

function tableRow(logicalName, schemaName = logicalName) {
  return { logicalName, schemaName, displayName: logicalName };
}

function columnRows(spec) {
  return Object.entries(spec).map(([logicalName, extra]) => ({
    logicalName,
    schemaName: logicalName,
    displayName: logicalName,
    ...extra,
  }));
}

function makeCfg(sourceUrl, targetUrl) {
  return {
    auth: { clientId: 'test-client', tenantId: 'test-tenant', redirectPort: 3466 },
    environments: {
      source: { key: 'source', name: 'SRC', environmentUrl: sourceUrl, tenantId: 't', authority: 'https://login.microsoftonline.com', mcpEndpoint: `${sourceUrl}/api/mcp`, scopes: [], loginHint: '' },
      target: { key: 'target', name: 'TGT', environmentUrl: targetUrl, tenantId: 't', authority: 'https://login.microsoftonline.com', mcpEndpoint: `${targetUrl}/api/mcp`, scopes: [], loginHint: '' },
    },
    compare: {
      attributeWhitelist: WHITELIST,
      ignoreAttributes: ['createdon', 'modifiedon', 'statecode', 'statuscode'],
      tables: { include: [], exclude: [], maxTables: 300 },
      maxAttributesPerTable: 500,
      timeoutMs: 5000,
      optionsCompare: true,
    },
    mcp: { toolMap: {} },
    server: { port: 0 },
  };
}

function readerFor(cfg, key, url) {
  return new MetadataReader({
    cfg,
    envKey: key,
    client: new McpClient({ endpoint: `${url}/api/mcp`, getToken: async () => null, timeoutMs: 5000 }),
  });
}

async function withPair(fn) {
  const source = await startFakeMcp({
    mode: 'json',
    tables: [tableRow('account'), tableRow('contact'), tableRow('new_src_only')],
    columns: {
      account: columnRows({ name: { attributeType: 'String', maxLength: 100, requiredLevel: 'None' }, createdon: { attributeType: 'DateTime' } }),
      contact: columnRows({ email: { attributeType: 'String', maxLength: 100 } }),
    },
  });
  const target = await startFakeMcp({
    mode: 'sse',
    tables: [tableRow('account'), tableRow('contact')],
    columns: {
      account: columnRows({ name: { attributeType: 'String', maxLength: 200, requiredLevel: 'ApplicationRequired' }, createdon: { attributeType: 'DateTime' } }),
      contact: columnRows({ email: { attributeType: 'String', maxLength: 100 } }),
    },
  });
  try {
    return await fn({ source, target });
  } finally {
    await source.close();
    await target.close();
  }
}

test('真实 HTTP 链路：两侧 fake MCP → 对比 → 报告', async () => {
  await withPair(async ({ source, target }) => {
    const cfg = makeCfg(`http://127.0.0.1:${new URL(source.url).port}`, `http://127.0.0.1:${new URL(target.url).port}`);
    const readers = {
      source: readerFor(cfg, 'source', cfg.environments.source.environmentUrl),
      target: readerFor(cfg, 'target', cfg.environments.target.environmentUrl),
    };

    const result = await compareEnvironments({ cfg, readers });

    assert.equal(result.status, 'OK');
    assert.equal(result.environments.source.tableCount, 3);
    assert.equal(result.environments.target.tableCount, 2);
    assert.equal(result.summary.tables.ONLY_SOURCE, 1);
    // 计数按「字段行」统计：account.name 一行，内部含 2 项属性差异
    assert.equal(result.summary.attributes.DIFFERENT, 1);
    assert.equal(result.summary.attributes.MATCH, 1);     // contact.email
    const nameAttr = result.attributes.find((a) => a.logicalName === 'name');
    assert.equal(nameAttr.differences.length, 2);
    assert.deepEqual(nameAttr.differences.map((d) => d.property).sort(), ['maxLength', 'requiredLevel']);

    // 噪声字段 createdon 不应出现在任何字段差异里
    assert.equal(result.attributes.some((a) => a.logicalName === 'createdon'), false);

    const md = reportMod.renderMarkdown(reportMod.buildReportData(result, { version: '0.1.0' }));
    assert.match(md, /new_src_only/);
    assert.match(md, /最大长度/);

    // 两侧都完成了 tools/list（能力解析走的是真实协议，不是硬编码）
    assert.ok(source.state.toolsListCalls >= 1);
    assert.ok(target.state.toolsListCalls >= 1);
  });
});

test('SSE 与 JSON 混合传输都能解析，结果一致', async () => {
  await withPair(async ({ source, target }) => {
    const cfg = makeCfg(`http://127.0.0.1:${new URL(source.url).port}`, `http://127.0.0.1:${new URL(target.url).port}`);
    const jsonOnly = await readerFor(cfg, 'source', cfg.environments.source.environmentUrl).readTables();
    const sseOnly = await readerFor(cfg, 'target', cfg.environments.target.environmentUrl).readTables();
    assert.equal(jsonOnly.status, 'OK');
    assert.equal(sseOnly.status, 'OK');
    assert.equal(sseOnly.tables.length, 2);
  });
});

test('MCP 无 list_tables 能力 → 目录 UNSUPPORTED，整体不谎报一致', async () => {
  const source = await startFakeMcp({ tools: [{ name: 'something_else', inputSchema: { properties: {} } }] });
  const target = await startFakeMcp({ tools: [{ name: 'something_else', inputSchema: { properties: {} } }] });
  try {
    const cfg = makeCfg(`http://127.0.0.1:${new URL(source.url).port}`, `http://127.0.0.1:${new URL(target.url).port}`);
    const result = await compareEnvironments({
      cfg,
      readers: {
        source: readerFor(cfg, 'source', cfg.environments.source.environmentUrl),
        target: readerFor(cfg, 'target', cfg.environments.target.environmentUrl),
      },
    });
    assert.equal(result.status, 'UNSUPPORTED');
    assert.equal(result.summary.tables.MATCH, 0);
    assert.match(result.environments.source.catalogReason, /未提供「列出表」能力/);
  } finally {
    await source.close();
    await target.close();
  }
});

test('单表字段读取失败 → 该表 UNSUPPORTED，其余表照常对比', async () => {
  const tables = [tableRow('account'), tableRow('contact')];
  const source = await startFakeMcp({
    tables,
    columns: { account: columnRows({ name: { attributeType: 'String' } }), contact: columnRows({ email: { attributeType: 'String' } }) },
  });
  const target = await startFakeMcp({
    tables,
    columns: { account: columnRows({ name: { attributeType: 'String' } }) },
    failTableOn: 'contact',
  });
  try {
    const cfg = makeCfg(`http://127.0.0.1:${new URL(source.url).port}`, `http://127.0.0.1:${new URL(target.url).port}`);
    const result = await compareEnvironments({
      cfg,
      readers: {
        source: readerFor(cfg, 'source', cfg.environments.source.environmentUrl),
        target: readerFor(cfg, 'target', cfg.environments.target.environmentUrl),
      },
    });
    assert.equal(result.status, 'PARTIAL');
    const contact = result.tables.find((t) => t.logicalName === 'contact');
    assert.equal(contact.attributeStatus, 'UNSUPPORTED');
    assert.match(contact.attributeReason, /timeout/);
    const account = result.tables.find((t) => t.logicalName === 'account');
    assert.equal(account.attributeStatus, 'OK');
  } finally {
    await source.close();
    await target.close();
  }
});

// ------------------------------------------------------------ HTTP surface

function request(port, pathname, { method = 'GET', body = null } = {}) {
  return new Promise((resolve, reject) => {
    const http = require('http');
    const payload = body == null ? null : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: pathname,
      method,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('server.js：/api/compare 返回汇总，/api/report 复用结果输出 HTML', async () => {
  await withPair(async ({ source, target }) => {
    const cfg = makeCfg(`http://127.0.0.1:${new URL(source.url).port}`, `http://127.0.0.1:${new URL(target.url).port}`);
    const server = createServer({
      loadConfig: () => cfg,
      makeReader: (c, key) => new MetadataReader({
        cfg: c,
        envKey: key,
        client: new McpClient({ endpoint: c.environments[key].mcpEndpoint, getToken: async () => null, timeoutMs: 5000 }),
      }),
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();

    try {
      const health = await request(port, '/api/health');
      assert.equal(JSON.parse(health.body).ok, true);

      const cfgRes = await request(port, '/api/config');
      const cfgJson = JSON.parse(cfgRes.body);
      assert.equal(cfgJson.environments.source.name, 'SRC');
      assert.equal(cfgJson.tokenCached, require('fs').existsSync(require('../src/auth').CACHE_FILE));

      const cmp = await request(port, '/api/compare', { method: 'POST', body: {} });
      assert.equal(cmp.status, 200);
      const out = JSON.parse(cmp.body);
      assert.equal(out.status, 'OK');
      assert.equal(out.summary.tables.ONLY_SOURCE, 1);

      const html = await request(port, '/api/report?format=html');
      assert.equal(html.status, 200);
      assert.match(html.headers['content-type'], /text\/html/);
      assert.match(html.body, /Dataverse 环境元数据对比报告/);
      assert.match(html.body, /new_src_only/);

      const md = await request(port, '/api/report?format=markdown');
      assert.match(md.headers['content-type'], /text\/markdown/);
      assert.match(md.body, /## 汇总/);

      const json = await request(port, '/api/report?format=json');
      assert.equal(JSON.parse(json.body).status, 'OK');

      const missing = await request(port, '/api/nope');
      assert.equal(missing.status, 404);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

test('server.js：无对比结果时 /api/report 返回 409 而不是空报告', async () => {
  const cfg = makeCfg('http://127.0.0.1:1', 'http://127.0.0.1:2');
  const server = createServer({ loadConfig: () => cfg });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    const res = await request(port, '/api/report?format=html');
    assert.equal(res.status, 409);
    assert.match(JSON.parse(res.body).error, /还没有对比结果/);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('publicConfig 不输出 client secret / token 之类字段', async () => {
  const { publicConfig } = require('../server');
  const cfg = makeCfg('https://a.crm.dynamics.com', 'https://b.crm.dynamics.com');
  cfg.auth.clientSecret = 'super-secret';
  const pub = publicConfig(cfg);
  const text = JSON.stringify(pub);
  assert.equal(text.includes('super-secret'), false);
  assert.equal(text.includes('clientSecret'), false);
  assert.equal(pub.environments.source.environmentUrl, 'https://a.crm.dynamics.com');
});
