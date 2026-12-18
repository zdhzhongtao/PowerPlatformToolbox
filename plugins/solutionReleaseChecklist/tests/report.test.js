'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { loadConfigFile } = require('../src/configValidator');
const { readSnapshotFile } = require('../src/snapshotReader');
const { runChecks } = require('../src/checkRunner');
const { buildHtmlReport, buildJsonReport } = require('../src/report');
const { loadManualResults } = require('../src/manualStore');

const FIX = path.join(__dirname, 'fixtures');

async function passDoc(extra = {}) {
  const loaded = loadConfigFile(path.join(FIX, 'release-checks.valid.json'));
  const manual = loadManualResults(path.join(FIX, 'manual-results-all-confirmed.json'));
  return runChecks({
    config: loaded.config,
    validation: { errors: loaded.errors, warnings: loaded.warnings },
    data: readSnapshotFile(path.join(FIX, 'snapshot-ready.json')).dataSource,
    manualResults: manual.data,
    configPath: path.join(FIX, 'release-checks.valid.json'),
    ...extra,
  });
}

test('HTML 报告展示总体结论、计数与计算依据', async () => {
  const doc = await passDoc();
  const html = buildHtmlReport(doc);
  assert.match(html, /通过 PASS|失败 FAIL|待确认 PENDING/);
  assert.match(html, /总体 PASS/);
  assert.match(html, /结论计算依据/);
  assert.match(html, /任一阻断项为 FAIL/);
  assert.match(html, /ContosoClosing/);
  assert.match(html, /UAT/);
});

test('HTML 报告自包含：无外部脚本/样式表/CDN', async () => {
  const doc = await passDoc();
  const html = buildHtmlReport(doc);
  assert.match(html, /<!DOCTYPE html>/);
  assert.match(html, /<style>/);
  assert.equal(/<script[^>]+src=/.test(html), false);
  assert.equal(/<link[^>]+stylesheet/i.test(html), false);
  assert.equal(/cdn\./i.test(html), false);
  assert.equal(/fonts\.googleapis/i.test(html), false);
});

test('HTML 报告包含类别/状态/阻断性筛选控件', async () => {
  const doc = await passDoc();
  const html = buildHtmlReport(doc);
  assert.match(html, /id="f-category"/);
  assert.match(html, /id="f-status"/);
  assert.match(html, /id="f-blocking"/);
  assert.match(html, /id="f-search"/);
  assert.match(html, /仅阻断/);
});

test('HTML 不输出环境变量实际值', async () => {
  const doc = await passDoc();
  const html = buildHtmlReport(doc);
  assert.equal(html.includes('https://api.example.com'), false);
  assert.match(html, /已配置/);
});

test('PENDING 场景 HTML 显示待确认原因', async () => {
  const loaded = loadConfigFile(path.join(FIX, 'release-checks.valid.json'));
  const doc = await runChecks({
    config: loaded.config,
    validation: { errors: loaded.errors, warnings: loaded.warnings },
    data: readSnapshotFile(path.join(FIX, 'snapshot-ready.json')).dataSource,
    manualResults: { items: {} },
    configPath: path.join(FIX, 'release-checks.valid.json'),
  });
  const html = buildHtmlReport(doc);
  assert.match(html, /待确认 PENDING/);
  assert.match(html, /待人工确认/);
});

test('JSON 报告结构与 HTML 一致，且脱敏凭据文本', async () => {
  const doc = await passDoc();
  doc.results[0].error = 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123';
  doc.results[1].evidenceSummary = 'password=P@ssw0rd;Endpoint=sb://x';
  const json = buildJsonReport(doc, { extraKeys: ['customSecret'] });

  assert.equal(json.tool, 'solution-release-checklist');
  assert.equal(json.summary.verdict, 'PASS');
  assert.ok(Array.isArray(json.results));
  const text = JSON.stringify(json);
  assert.equal(text.includes('abcdefghijklmnopqrstuvwxyz0123'), false);
  assert.equal(text.includes('P@ssw0rd'), false);
  assert.match(text, /\*\*\*/);
});

test('中文路径在报告中正常展示', async () => {
  const doc = await passDoc({ configPath: 'C:/测试 目录/发布 配置.json' });
  const html = buildHtmlReport(doc);
  assert.match(html, /C:\/测试 目录\/发布 配置\.json/);
});

test('结果表中的错误码与来源都可见（来源显示中文、原始值留在 title）', async () => {
  const doc = await passDoc();
  doc.results.push({
    id: 'flow:demo',
    category: 'flows',
    title: '演示',
    status: 'FAIL',
    blocking: true,
    message: '未找到',
    evidenceSummary: '无',
    source: 'snapshot',
    checkedAt: new Date().toISOString(),
    link: null,
    error: 'FLOW_MISSING',
  });
  const html = buildHtmlReport(doc);
  assert.match(html, /FLOW_MISSING/);
  assert.match(html, /title="snapshot">快照</);
});
