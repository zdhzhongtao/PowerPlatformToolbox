'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { loadSnapshotFile, adaptSnapshot } = require('../src/snapshotAdapter');
const { compareSnapshots } = require('../src/compare');
const { buildHtmlReport, buildJsonSummary, collectRows, formatValue, MAX_VALUE_CHARS } = require('../src/report');

const FIX = path.join(__dirname, 'fixtures');

function resultFromFixtures(opts = {}) {
  const base = loadSnapshotFile(path.join(FIX, 'standard-base.json')).snapshot;
  const target = loadSnapshotFile(path.join(FIX, 'standard-target.json')).snapshot;
  return compareSnapshots(base, target, opts);
}

test('HTML 报告自包含：无外部脚本、样式表或 CDN', () => {
  const html = buildHtmlReport(resultFromFixtures());
  assert.match(html, /<!DOCTYPE html>/);
  assert.match(html, /<style>/);
  assert.equal(/<script[^>]+src=/.test(html), false);
  assert.equal(/<link[^>]+stylesheet/i.test(html), false);
  assert.equal(/cdn\./i.test(html), false);
  assert.equal(/https?:\/\//.test(html), false, '没有输入链接时不应出现任何外部 URL');
});

test('HTML 报告包含统计、来源、字段路径与差异类型', () => {
  const html = buildHtmlReport(resultFromFixtures());
  assert.match(html, /Flow 运行对比报告/);
  assert.match(html, /0858400000000000001/);
  assert.match(html, /0858400000000000002/);
  assert.match(html, /trigger\.inputs\.body\.company/);
  assert.match(html, /ADDED|REMOVED|CHANGED/);
  assert.match(html, /忽略规则/);
  assert.match(html, /已截断|IGNORED|ADDED/);
});

test('HTML 报告默认脱敏，不出现原始密文', () => {
  const html = buildHtmlReport(resultFromFixtures());
  assert.equal(html.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  assert.equal(html.includes('p@ss'), false);
});

test('HTML 报告包含解析警告与门户链接（当输入提供时）', () => {
  const arm = loadSnapshotFile(path.join(FIX, 'arm-run.json')).snapshot;
  const base = adaptSnapshot({ runId: 'r1', trigger: { inputs: { a: 1 } } }).snapshot;
  const result = compareSnapshots(base, arm);
  const html = buildHtmlReport(result);
  assert.match(html, /https:\/\/make\.powerautomate\.cn/);
  assert.match(html, /打开运行/);
});

test('JSON 摘要结构完整且不泄露秘密', () => {
  const result = resultFromFixtures();
  const summary = buildJsonSummary(result);

  assert.equal(summary.tool, 'flow-run-payload-comparer');
  assert.equal(summary.base.runId, '0858400000000000001');
  assert.equal(summary.target.runId, '0858400000000000002');
  assert.ok(summary.differences.length > 0);
  assert.ok(Array.isArray(summary.ignoreRules));
  assert.ok(Array.isArray(summary.alignment.matched));
  assert.ok(typeof summary.stats.changed === 'number');
  assert.equal(JSON.stringify(summary).includes('eyJhbGciOiJIUzI1NiJ9'), false);

  const removed = summary.differences.find((d) => d.path === 'trigger.outputs.body.accepted');
  assert.equal(removed.status, 'REMOVED');
  assert.equal(removed.basePresent, true);
  assert.equal(removed.targetPresent, false);
  assert.equal(removed.targetValue, null);

  const added = summary.differences.find((d) => d.path === 'trigger.inputs.body.retry');
  assert.equal(added.status, 'ADDED');
  assert.equal(added.basePresent, false);
});

test('JSON 摘要的 checkedAt / generatedAt 是真实时间', () => {
  const result = resultFromFixtures();
  const summary = buildJsonSummary(result);
  const t = new Date(summary.generatedAt).getTime();
  assert.ok(Math.abs(Date.now() - t) < 5000);
});

test('collectRows 默认跳过 UNCHANGED', () => {
  const result = resultFromFixtures();
  const rows = collectRows(result);
  assert.ok(rows.length > 0);
  assert.equal(rows.some((r) => r.status === 'UNCHANGED'), false);

  const all = collectRows(result, { includeUnchanged: true });
  assert.ok(all.length > rows.length);
  assert.ok(all.some((r) => r.status === 'UNCHANGED'));
});

test('长文本被截断并在 HTML 中标记', () => {
  const longText = 'x'.repeat(MAX_VALUE_CHARS + 200);
  const base = adaptSnapshot({ runId: 'b', trigger: { inputs: { blob: 'short' } } }).snapshot;
  const target = adaptSnapshot({ runId: 't', trigger: { inputs: { blob: longText } } }).snapshot;
  const result = compareSnapshots(base, target);
  const html = buildHtmlReport(result);

  assert.match(html, /已截断/);
  assert.ok(html.includes(`${MAX_VALUE_CHARS + 200} 字符`));
});

test('formatValue 的截断标记可供程序判断', () => {
  assert.deepEqual(formatValue(undefined), { text: '（字段不存在）', truncated: false });
  assert.equal(formatValue(null).truncated, false);
  const r = formatValue('y'.repeat(500), { maxLen: 10 });
  assert.equal(r.truncated, true);
  assert.equal(r.fullLength, 500);
});

test('HTML 对值中的 HTML/脚本做转义', () => {
  const base = adaptSnapshot({ runId: 'b', trigger: { inputs: { v: 'safe' } } }).snapshot;
  const target = adaptSnapshot({ runId: 't', trigger: { inputs: { v: '<img src=x onerror=alert(1)>' } } }).snapshot;
  const html = buildHtmlReport(compareSnapshots(base, target));
  assert.equal(html.includes('<img src=x'), false);
  assert.ok(html.includes('&lt;img src=x'));
});

test('无差异时报告给出明确提示而不是空白', () => {
  const a = adaptSnapshot({ runId: 'a', trigger: { inputs: { x: 1 } } }).snapshot;
  const b = adaptSnapshot({ runId: 'b', trigger: { inputs: { x: 1 } } }).snapshot;
  const html = buildHtmlReport(compareSnapshots(a, b));
  assert.match(html, /没有差异|完全一致/);
});
