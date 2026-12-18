'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const report = require('../src/report');

test('buildRunUrl encodes ids and points at the CN portal', () => {
  const url = report.buildRunUrl({ environment: 'env 1', flowId: 'flow/2', runId: 'run:3' });
  assert.equal(url, 'https://make.powerautomate.cn/environments/env%201/flows/flow%2F2/runs/run%3A3');
});

test('redact strips bearer tokens, SAS signatures and connection-string keys', () => {
  const input = [
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payloadpart.signaturepart',
    'AccountKey=abc123==;Endpoint=sb://x.servicebus.chinacloudapi.cn/',
    'https://x.blob.core.chinacloudapi.cn/c?sig=SECRETSIG&se=2026-01-01',
    'password=hunter2',
  ].join('\n');
  const out = report.redact(input);
  assert.ok(!out.includes('eyJhbGciOiJIUzI1NiJ9'), 'jwt must be gone');
  assert.ok(!out.includes('abc123=='), 'account key must be gone');
  assert.ok(!out.includes('SECRETSIG'), 'sas signature must be gone');
  assert.ok(!out.includes('hunter2'), 'password must be gone');
  assert.match(out, /Bearer \*\*\*/);
});

test('buildReportData maps clusters to portal links and readable stats', () => {
  const summary = {
    totalRuns: 12,
    scanned: 12,
    failedRuns: 3,
    entries: [{}, {}, {}],
    clusters: [{
      actionName: 'List_rows',
      errorCode: 'E1',
      errorMessage: 'boom',
      count: 3,
      firstOccurred: '2026-11-01T00:00:00Z',
      lastOccurred: '2026-11-03T00:00:00Z',
      runIds: [{ runId: 'r1', startTime: '2026-11-03T00:00:00Z' }],
    }],
  };
  const data = report.buildReportData({
    summary,
    meta: { flowId: 'f1', environment: 'e1', from: null, to: null, generatedAt: '2026-11-13T03:00:00Z' },
  });
  assert.equal(data.stats.clusters, 1);
  assert.equal(data.stats.occurrences, 3);
  assert.match(data.clusters[0].runIds[0].url, /environments\/e1\/flows\/f1\/runs\/r1$/);
});

test('renderMarkdown includes counts and clickable run links', () => {
  const data = report.buildReportData({
    summary: {
      totalRuns: 5, scanned: 5, failedRuns: 1,
      clusters: [{
        actionName: 'Update_row', errorCode: '0x80040265', errorMessage: 'not found',
        count: 2, firstOccurred: '2026-11-01T00:00:00Z', lastOccurred: '2026-11-02T00:00:00Z',
        runIds: [{ runId: 'r1', startTime: '2026-11-02T00:00:00Z' }],
      }],
    },
    meta: { flowId: 'f1', environment: 'e1' },
  });
  const md = report.renderMarkdown(data);
  assert.match(md, /失败 Run 数 \| 1/);
  assert.match(md, /错误聚类数 \| 1/);
  assert.match(md, /\[r1\]\(https:\/\/make\.powerautomate\.cn/);
  assert.match(md, /0x80040265/);
});

test('renderMarkdown says so when there is nothing to report', () => {
  const data = report.buildReportData({ summary: { totalRuns: 0, scanned: 0, failedRuns: 0, clusters: [] }, meta: {} });
  assert.match(report.renderMarkdown(data), /没有失败记录/);
});

test('renderHtml escapes html in error messages and never embeds payloads', () => {
  const data = report.buildReportData({
    summary: {
      totalRuns: 1, scanned: 1, failedRuns: 1,
      clusters: [{
        actionName: '<script>alert(1)</script>', errorCode: 'E1',
        errorMessage: '<img src=x onerror=alert(1)>',
        count: 1, firstOccurred: '2026-11-01T00:00:00Z', lastOccurred: '2026-11-01T00:00:00Z',
        runIds: [{ runId: 'r1', startTime: '2026-11-01T00:00:00Z' }],
      }],
    },
    meta: { flowId: 'f1', environment: 'e1' },
  });
  const html = report.renderHtml(data);
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.ok(!html.includes('onerror=alert(1)>'));
  assert.match(html, /失败 Run 数/);
});

test('renderHtml redacts secrets that leaked into error messages', () => {
  const data = report.buildReportData({
    summary: {
      totalRuns: 1, scanned: 1, failedRuns: 1,
      clusters: [{
        actionName: 'HTTP', errorCode: 'E1',
        errorMessage: 'call failed: Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345',
        count: 1, firstOccurred: null, lastOccurred: null, runIds: [],
      }],
    },
    meta: {},
  });
  const html = report.renderHtml(data);
  assert.ok(!html.includes('abcdefghijklmnopqrstuvwxyz012345'));
});

test('formatLocal renders Beijing time', () => {
  assert.match(report.formatLocal('2026-11-13T02:00:00Z'), /2026/);
  assert.equal(report.formatLocal(null), '-');
});
