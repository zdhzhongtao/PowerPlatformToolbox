'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createServer } = require('../server');
const configMod = require('../src/config');

function startServer(overrides = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ptla-test-'));
  const server = createServer({
    loadConfig: () => configMod.normalizeConfig({ templates: { file: 'queries.json' } }),
    isPluginMode: () => false,
    getConnectionContext: async () => null,
    cacheDir: path.join(tmp, 'cache'),
    outDir: path.join(tmp, 'out'),
    pluginRoot: tmp,
    ...overrides,
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, tmp }));
  });
}

function request(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: urlPath,
      headers: payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const SAMPLE_JSON = {
  value: [
    {
      plugintracelogid: 'id-1',
      createdon: '2026-12-20T10:00:00Z',
      typename: 'Contoso.Plugin',
      messagename: 'Create',
      primaryentity: 'account',
      operationtype: 1,
      mode: 0,
      depth: 1,
      performanceexecutionduration: 120,
      exceptiondetails: 'System.NullReferenceException: boom\n   at Contoso.Plugin.Run() in C:\\src\\P.cs:line 10',
      correlationid: '11111111-1111-1111-1111-111111111111',
    },
    {
      plugintracelogid: 'id-2',
      createdon: '2026-12-20T11:00:00Z',
      typename: 'Contoso.Plugin',
      messagename: 'Create',
      primaryentity: 'account',
      operationtype: 1,
      mode: 0,
      depth: 1,
      performanceexecutionduration: 320,
      exceptiondetails: 'System.NullReferenceException: boom\n   at Contoso.Plugin.Run() in C:\\src\\P.cs:line 99',
      correlationid: '11111111-1111-1111-1111-111111111111',
    },
  ],
};

test('GET /api/health 返回 ok', async () => {
  const { server, port, tmp } = await startServer();
  try {
    const res = await request(port, 'GET', '/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.tool, 'pluginTraceLogAggregator');
    assert.equal(res.json.hostedInToolbox, false);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('静态页面 index.html 可访问，且 app.js 使用相对路径 api/ 而非绝对 /api/', async () => {
  const { server, port, tmp } = await startServer();
  try {
    const res = await request(port, 'GET', '/');
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /text\/html/);
    assert.ok(res.text.includes('/toolbox-embed.js'));
    assert.ok(res.text.includes('/toolbox-theme.css'));
    assert.ok(res.text.includes('离线导入'));

    const js = await request(port, 'GET', '/app.js');
    assert.equal(js.status, 200);
    assert.ok(js.text.includes('api/'));
    // 禁止硬编码根路径请求 /api/...
    assert.ok(!/fetch\(\s*['"`]\/api\//.test(js.text));
    assert.ok(!/fetch\(\s*['"`]\/plugins\//.test(js.text));
    assert.ok(!/['"`]\/api\/(query|offline|report|config|health|timeline|templates)/.test(js.text));

    // 路径穿越被拒绝
    const bad = await request(port, 'GET', '/..%2f..%2fserver.js');
    assert.ok(bad.status === 403 || bad.status === 404);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('未连接环境时 /api/query 返回中文 AUTH 提示且不白屏/不崩溃', async () => {
  const { server, port, tmp } = await startServer();
  try {
    const res = await request(port, 'POST', '/api/query', { hours: 24 });
    assert.equal(res.status, 409);
    assert.equal(res.json.kind, 'AUTH');
    assert.match(res.json.error, /未连接/);
    assert.match(res.json.hint, /离线/);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('离线导入 JSON 接口：聚类/耗时/时间线，并导出 Markdown/HTML/JSON', async () => {
  const { server, port, tmp } = await startServer();
  try {
    const offlineRes = await request(port, 'POST', '/api/offline', {
      content: JSON.stringify(SAMPLE_JSON),
      filename: 'traces.json',
      format: 'auto',
    });
    assert.equal(offlineRes.status, 200);
    const d = offlineRes.json;
    assert.equal(d.ok, true);
    assert.equal(d.count, 2);
    assert.equal(d.source, 'offline');
    assert.equal(d.summary.total, 2);
    assert.equal(d.summary.withException, 2);
    assert.equal(d.clusters.length, 1);
    assert.equal(d.clusters[0].count, 2);
    assert.equal(d.durationRanking.length, 1);
    assert.equal(d.durationRanking[0].max, 320);
    assert.equal(d.records[0].operationTypeLabel, '插件 (Plug-in)');

    const reportBody = {
      data: {
        generatedAt: d.generatedAt,
        source: d.source,
        query: d.query,
        summary: d.summary,
        clusters: d.clusters,
        durationRanking: d.durationRanking,
        slowest: d.slowest,
      },
      timeline: d.records,
      redact: true,
    };

    const md = await request(port, 'POST', '/api/report', { format: 'markdown', ...reportBody });
    assert.equal(md.status, 200);
    assert.ok(md.json.filename.endsWith('.md'));
    assert.ok(md.json.content.includes('# Plugin Trace Log 诊断报告'));
    assert.ok(md.json.content.includes('## 异常聚类'));

    const html = await request(port, 'POST', '/api/report', { format: 'html', ...reportBody });
    assert.equal(html.status, 200);
    assert.ok(html.json.filename.endsWith('.html'));
    assert.ok(html.json.content.startsWith('<!DOCTYPE html>'));
    assert.ok(html.json.content.includes('Plugin Trace Log 诊断报告'));

    const jsonRes = await request(port, 'POST', '/api/report', { format: 'json', ...reportBody, records: SAMPLE_JSON.value });
    assert.equal(jsonRes.status, 200);
    const parsed = JSON.parse(jsonRes.json.content);
    assert.equal(parsed.clusters.length, 1);
    assert.equal(parsed.timeline.length, 2);

    const badFormat = await request(port, 'POST', '/api/report', { format: 'xml', ...reportBody });
    assert.equal(badFormat.status, 400);
    assert.match(badFormat.json.error, /仅支持/);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('离线导入 CSV 接口与非法内容中文 400', async () => {
  const { server, port, tmp } = await startServer();
  try {
    const csv = 'CreatedOn,TypeName,MessageName,PrimaryEntity,Depth,PerformanceExecutionDuration,ExceptionDetails,CorrelationId\n'
      + '2026-12-20T10:00:00Z,Contoso.Plugin,Create,account,1,120,"System.Exception: x\n   at Contoso.Plugin.Run()",11111111-1111-1111-1111-111111111111\n';
    const res = await request(port, 'POST', '/api/offline', { content: csv, filename: 'traces.csv' });
    assert.equal(res.status, 200);
    assert.equal(res.json.meta.format, 'csv');
    assert.equal(res.json.count, 1);
    assert.equal(res.json.clusters.length, 1);

    const bad = await request(port, 'POST', '/api/offline', { content: '{not json', filename: 'x.json' });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.kind, 'BAD_REQUEST');
    assert.match(bad.json.error, /JSON 解析失败/);

    const noContent = await request(port, 'POST', '/api/offline', {});
    assert.equal(noContent.status, 400);
    assert.match(noContent.json.error, /为空/);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('在线查询接口注入防护：非法参数返回 400 中文错误', async () => {
  const fakeConn = {
    connection: {
      profileId: 'p1',
      profileName: 'Test',
      orgUrl: 'https://org.crm.dynamics.com',
      environmentType: 'Online',
      detectedApiVersion: '9.2',
    },
  };
  const { server, port, tmp } = await startServer({
    isPluginMode: () => true,
    getConnectionContext: async () => fakeConn,
    fetchPage: async () => ({ value: SAMPLE_JSON.value }),
  });
  try {
    const bad = await request(port, 'POST', '/api/query', { hours: 24, entity: "account' or 1 eq 1" });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.kind, 'BAD_REQUEST');
    assert.match(bad.json.error, /非法字符/);

    const badGuid = await request(port, 'POST', '/api/query', { hours: 24, correlationId: 'not-guid' });
    assert.equal(badGuid.status, 400);
    assert.match(badGuid.json.error, /GUID/);

    // 合法查询成功，返回聚类并写入本地缓存
    const ok = await request(port, 'POST', '/api/query', { hours: 24, errorsOnly: true });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.ok, true);
    assert.equal(ok.json.count, 2);
    assert.equal(ok.json.clusters.length, 1);
    assert.ok(ok.json.records[0].recordUrl.includes('/main.aspx?pagetype=entityrecord&etn=plugintracelog'));
    assert.ok(fs.existsSync(path.join(tmp, 'cache', 'last-query.json')));
    const cachedRaw = fs.readFileSync(path.join(tmp, 'cache', 'last-query.json'), 'utf8');
    assert.ok(!/token|secret|accessToken/i.test(cachedRaw));
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('模板接口保存/列出/删除（仅本地文件）', async () => {
  const { server, port, tmp } = await startServer();
  try {
    const save = await request(port, 'POST', '/api/templates', {
      name: '最近24小时异常',
      description: '演示',
      filters: { hours: 24, errorsOnly: true, entity: 'account' },
    });
    assert.equal(save.status, 200);
    assert.equal(save.json.templates.length, 1);
    assert.equal(save.json.templates[0].name, '最近24小时异常');

    const list = await request(port, 'GET', '/api/templates');
    assert.equal(list.status, 200);
    assert.equal(list.json.templates.length, 1);

    const bad = await request(port, 'POST', '/api/templates', { name: 'bad/name;drop', filters: {} });
    assert.equal(bad.status, 400);

    const del = await request(port, 'DELETE', '/api/templates/' + encodeURIComponent('最近24小时异常'));
    assert.equal(del.status, 200);
    assert.equal(del.json.templates.length, 0);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('HEAD 请求与离线过滤（含花括号 GUID 与 applyTime=false）', async () => {
  const { server, port, tmp } = await startServer();
  try {
    const headHealth = await request(port, 'HEAD', '/api/health');
    assert.equal(headHealth.status, 200);
    assert.equal(headHealth.text, '');
    assert.ok(Number(headHealth.headers['content-length']) > 0);

    const headIndex = await request(port, 'HEAD', '/');
    assert.equal(headIndex.status, 200);
    assert.equal(headIndex.text, '');
    assert.ok(Number(headIndex.headers['content-length']) > 0);

    // 历史记录 + 带花括号的 correlationid，开启 applyFilters 且 applyTime=false 不受默认 24h 限制
    const oldData = {
      value: [
        {
          plugintracelogid: 'old-1',
          createdon: '2025-01-01T10:00:00Z',
          typename: 'Contoso.Old',
          messagename: 'Create',
          primaryentity: 'account',
          correlationid: '{11111111-1111-1111-1111-111111111111}',
          exceptiondetails: 'System.Exception: old',
        },
        {
          plugintracelogid: 'old-2',
          createdon: '2025-01-01T10:05:00Z',
          typename: 'Contoso.Other',
          messagename: 'Update',
          primaryentity: 'contact',
          correlationid: '{22222222-2222-2222-2222-222222222222}',
        },
      ],
    };
    const res = await request(port, 'POST', '/api/offline', {
      content: JSON.stringify(oldData),
      filename: 'old.json',
      filters: {
        applyFilters: true,
        applyTime: false,
        correlationId: '11111111-1111-1111-1111-111111111111',
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.count, 1);
    assert.equal(res.json.meta.filteredOut, 1);
    assert.equal(res.json.records[0].plugintracelogid, 'old-1');
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
