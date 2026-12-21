'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { redactSecrets, redactDeep } = require('../src/redact');
const report = require('../src/report');
const aggregator = require('../src/aggregator');
const { toTraceRecord } = require('../src/records');

function sampleRecords() {
  const typename = 'Contoso.<script>alert(1)</script>|Pipe';
  return [
    toTraceRecord({
      plugintracelogid: 'id-1',
      createdon: '2026-12-20T10:00:00Z',
      typename,
      messagename: 'Create',
      primaryentity: 'account',
      depth: 1,
      performanceexecutionduration: 120,
      exceptiondetails: 'System.Exception: failed password=SuperSecret123 client_secret=abcXYZ AccountKey=abc==; Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig\n<img src=x onerror=alert(2)>\n   at Contoso.Plugin.Run() in C:\\src\\P.cs:line 10',
      messageblock: '<img src=x onerror=alert(2)> token=topsecret',
      correlationid: '11111111-1111-1111-1111-111111111111',
    }),
    toTraceRecord({
      plugintracelogid: 'id-2',
      createdon: '2026-12-20T11:00:00Z',
      typename,
      messagename: 'Create',
      primaryentity: 'account',
      depth: 2,
      performanceexecutionduration: 400,
      exceptiondetails: 'System.Exception: failed password=AnotherSecret client_secret=abcXYZ AccountKey=abc==; Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig\n<img src=x onerror=alert(2)>\n```\nmalicious fence\n```\n   at Contoso.Plugin.Run() in C:\\src\\P.cs:line 88',
      messageblock: 'ok token=topsecret',
      correlationid: '11111111-1111-1111-1111-111111111111',
    }),
  ];
}

test('redactSecrets 掩码 password / client_secret / Bearer / AccountKey', () => {
  assert.equal(redactSecrets('password=xxx'), 'password=******');
  assert.equal(redactSecrets('pwd = abc123;'), 'pwd = ******;');
  assert.equal(redactSecrets('client_secret=supersecret'), 'client_secret=******');
  assert.equal(redactSecrets('clientSecret: "s3cr3t"'), 'clientSecret: "******"');
  assert.equal(redactSecrets('Authorization: Bearer abcDEF123_-.'), 'Authorization: Bearer ******');
  assert.equal(redactSecrets('DefaultEndpointsProtocol=https;AccountKey=abc123==;EndpointSuffix=core.windows.net'), 'DefaultEndpointsProtocol=https;AccountKey=******;EndpointSuffix=core.windows.net');
  assert.equal(redactSecrets('token=abc&x=1'), 'token=******&x=1');
  assert.equal(redactSecrets('{"api_key":"k-12345","name":"n"}'), '{"api_key":"******","name":"n"}');
  assert.equal(redactSecrets('{"password": "my secret with spaces"}'), '{"password": "******"}');
  assert.equal(redactSecrets('Authorization: Basic dXNlcjpwYXNz'), 'Authorization: Basic ******');
  // 关闭掩码
  assert.equal(redactSecrets('password=xxx', false), 'password=xxx');
  assert.equal(redactSecrets(null), '');
  // 普通文本不受影响
  assert.equal(redactSecrets('System.Exception: plain failure at line 10'), 'System.Exception: plain failure at line 10');
  // deep 掩码
  const masked = redactDeep({ a: 'password=xxx', b: ['Bearer abcdef'], c: 1 });
  assert.equal(masked.a, 'password=******');
  assert.equal(masked.b[0], 'Bearer ******');
  assert.equal(masked.c, 1);
});

test('Markdown 报告：严格转义表格管道/换行，代码围栏处理反引号', () => {
  const analysis = aggregator.aggregate(sampleRecords(), { source: 'offline' });
  const md = report.buildMarkdown(analysis, { redact: true });
  assert.ok(md.includes('# Plugin Trace Log 诊断报告'));
  assert.ok(md.includes('## 异常聚类'));
  assert.ok(md.includes('## 慢执行榜'));
  // 表格管道被转义
  assert.ok(md.includes('Contoso.<script>alert(1)</script>\\|Pipe'));
  // password 已掩码，原文不出现
  assert.ok(!md.includes('SuperSecret123'));
  assert.ok(!md.includes('AnotherSecret'));
  assert.ok(md.includes('password=******'));
  assert.ok(md.includes('Bearer ******'));
  assert.ok(md.includes('AccountKey=******'));
  // 含反引号围栏内容时自动加长围栏
  assert.ok(md.includes('````'));
  // 关闭掩码后保留原文
  const mdNoRedact = report.buildMarkdown(analysis, { redact: false });
  assert.ok(mdNoRedact.includes('AnotherSecret'));
});

test('HTML 报告严格转义且自包含（无外部资源）', () => {
  const analysis = aggregator.aggregate(sampleRecords(), { source: 'offline' });
  const html = report.buildHtml(analysis, { redact: true });
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('<meta charset="UTF-8">'));
  // 所有危险标签被转义
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(!html.includes('<img src=x onerror=alert(2)>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(2)&gt;'));
  // 掩码生效
  assert.ok(!html.includes('SuperSecret123'));
  assert.ok(html.includes('password=******'));
  assert.ok(!html.includes('topsecret'));
  // 自包含：无外链 script/link/img
  assert.ok(!/<script\b/i.test(html));
  assert.ok(!/<link\b/i.test(html));
  assert.ok(!/<img\b/i.test(html));
  assert.ok(!/https?:\/\/[^"']+\.(js|css)/i.test(html));
  // 关闭掩码
  const htmlNo = report.buildHtml(analysis, { redact: false });
  assert.ok(htmlNo.includes('AnotherSecret'));
  assert.ok(!htmlNo.includes('<script>alert(1)</script>'));
});

test('JSON 报告包含聚类/耗时并默认掩码，可关闭', () => {
  const records = sampleRecords();
  const analysis = aggregator.aggregate(records, { source: 'offline' });
  const timeline = aggregator.buildTimelineFromRecords(analysis.records, '11111111-1111-1111-1111-111111111111');
  const jsonStr = report.buildJson(analysis, { redact: true, timeline, records });
  const parsed = JSON.parse(jsonStr);
  assert.equal(parsed.redacted, true);
  assert.equal(parsed.clusters.length, 1);
  assert.equal(parsed.durationRanking.length, 1);
  assert.equal(parsed.timeline.length, 2);
  assert.ok(!jsonStr.includes('SuperSecret123'));
  assert.ok(jsonStr.includes('password=******'));
  // raw 字段不写入报告
  assert.ok(!('raw' in parsed.records[0]));

  const jsonNo = report.buildJson(analysis, { redact: false, timeline, records });
  assert.ok(jsonNo.includes('SuperSecret123'));
  assert.equal(JSON.parse(jsonNo).redacted, false);
});

test('Markdown 时间线包含按时间正序的条目与异常堆栈', () => {
  const records = sampleRecords().reverse();
  const analysis = aggregator.aggregate(records, { source: 'offline' });
  const timeline = aggregator.buildTimelineFromRecords(records, '11111111-1111-1111-1111-111111111111');
  assert.equal(timeline[0].createdon, '2026-12-20T10:00:00Z');
  const md = report.buildMarkdown(analysis, { redact: true, timeline });
  assert.ok(md.includes('## CorrelationId 时间线'));
  assert.ok(md.includes('11111111-1111-1111-1111-111111111111'));
  assert.ok(md.includes('| 1 | 2026-12-20T10:00:00Z |'));
});

test('Markdown / HTML 报告对异常标题与签名中的密钥同样掩码', () => {
  const recs = [
    toTraceRecord({
      plugintracelogid: 's1',
      createdon: '2026-12-20T10:00:00Z',
      typename: 'Contoso.AuthPlugin',
      messagename: 'Create',
      primaryentity: 'account',
      exceptiondetails: 'Login failed with password=TopSecretTitlePwd\n   at Contoso.AuthPlugin.Run()',
    }),
  ];
  const analysis = aggregator.aggregate(recs, { source: 'offline' });
  const md = report.buildMarkdown(analysis, { redact: true });
  const html = report.buildHtml(analysis, { redact: true });
  assert.ok(!md.includes('TopSecretTitlePwd'));
  assert.ok(!html.includes('TopSecretTitlePwd'));
  assert.ok(md.includes('password=******'));
  assert.ok(html.includes('password=******'));
});
