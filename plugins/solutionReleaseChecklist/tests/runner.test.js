'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadConfigFile } = require('../src/configValidator');
const { readSnapshotFile, SnapshotDataSource } = require('../src/snapshotReader');
const { UnavailableDataSource } = require('../src/mcpDataverseClient');
const { runChecks } = require('../src/checkRunner');
const { loadManualResults } = require('../src/manualStore');

const FIX = path.join(__dirname, 'fixtures');
const CONFIG = path.join(FIX, 'release-checks.valid.json');
const SNAPSHOT = path.join(FIX, 'snapshot-ready.json');

function baseOpts(overrides = {}) {
  const loaded = loadConfigFile(CONFIG);
  return {
    config: loaded.config,
    validation: { errors: loaded.errors, warnings: loaded.warnings },
    data: readSnapshotFile(overrides.snapshotPath || SNAPSHOT).dataSource,
    manualResults: { items: {} },
    configPath: CONFIG,
    ...overrides,
  };
}

test('PASS 场景：配置 + 快照 + 人工确认全部满足', async () => {
  const manual = loadManualResults(path.join(FIX, 'manual-results-all-confirmed.json'));
  const doc = await runChecks(baseOpts({ manualResults: manual.data }));

  assert.equal(doc.summary.verdict, 'PASS', doc.summary.explanation);
  assert.equal(doc.summary.counts.FAIL, 0);
  assert.equal(doc.summary.counts.MANUAL, 0);
  assert.equal(doc.dataSource.kind, 'snapshot');
  assert.equal(doc.solution.uniqueName, 'ContosoClosing');
  assert.equal(doc.manual.total, 5);
  assert.equal(doc.manual.confirmed, 4); // 4 项在结论文件里；测试证据靠文件存在通过
});

test('PENDING 场景：人工事项未确认', async () => {
  const doc = await runChecks(baseOpts());
  assert.equal(doc.summary.verdict, 'PENDING');
  assert.ok(doc.summary.counts.MANUAL >= 3);
  assert.match(doc.summary.explanation, /待确认/);
});

test('FAIL 场景：Flow 未启用且为阻断项', async () => {
  const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
  snapshot.flows[0].state = 'Stopped';
  const doc = await runChecks(baseOpts({ data: new SnapshotDataSource(snapshot, { path: 'inline' }) }));
  assert.equal(doc.summary.verdict, 'FAIL');
  assert.ok(doc.summary.blockingFailures.includes('flow:PE_ClosePeriod'));
});

test('数据源不可用 -> 环境检查全部 NOT_CHECKED，总体 PENDING', async () => {
  const doc = await runChecks(baseOpts({ data: new UnavailableDataSource('没有快照也没有 MCP') }));
  assert.equal(doc.summary.verdict, 'PENDING');
  const envResults = doc.results.filter((r) => ['flows', 'environmentVariables', 'connectionReferences', 'dependencies'].includes(r.category));
  assert.ok(envResults.length >= 5);
  assert.ok(envResults.every((r) => r.status === 'NOT_CHECKED'), JSON.stringify(envResults.map((r) => [r.id, r.status])));
  assert.ok(doc.results.some((r) => /没有快照也没有 MCP/.test(r.message)));
});

test('配置错误时不访问环境数据源', async () => {
  const loaded = loadConfigFile(CONFIG);
  loaded.config.solution.uniqueName = null;
  let touched = 0;
  const spy = {
    kind: 'snapshot',
    source: 'snapshot',
    label: 'spy',
    async getFlows() { touched += 1; return { available: true, items: [] }; },
    async getEnvironmentVariables() { touched += 1; return { available: true, items: [] }; },
    async getConnectionReferences() { touched += 1; return { available: true, items: [] }; },
    async getSolutionDependencies() { touched += 1; return { available: true, deps: [], missing: [] }; },
  };
  const doc = await runChecks({
    config: loaded.config,
    validation: { errors: [{ code: 'MISSING_FIELD', path: 'solution.uniqueName', message: '缺少' }], warnings: [] },
    data: spy,
    manualResults: { items: {} },
    configPath: CONFIG,
  });

  assert.equal(touched, 0, '配置错误时不应读取环境');
  assert.equal(doc.results.length, 1);
  assert.equal(doc.results[0].category, 'config');
  assert.equal(doc.results[0].status, 'FAIL');
  assert.equal(doc.summary.verdict, 'FAIL');
});

test('每个结果都包含约定字段且 checkedAt 由程序生成', async () => {
  const before = Date.now();
  const doc = await runChecks(baseOpts());
  const fields = ['id', 'category', 'title', 'status', 'blocking', 'message', 'evidenceSummary', 'source', 'checkedAt', 'link', 'error'];
  for (const result of doc.results) {
    for (const field of fields) {
      assert.ok(field in result, `结果 ${result.id} 缺少字段 ${field}`);
    }
    const t = new Date(result.checkedAt).getTime();
    assert.ok(t >= before - 2000 && t <= Date.now() + 2000, `checkedAt 异常: ${result.checkedAt}`);
  }
  assert.ok(doc.results.every((r) => typeof r.blocking === 'boolean'));
  assert.ok(doc.results.every((r) => ['config', 'snapshot', 'mcp', 'manual', 'file', 'none'].includes(r.source)));
});

test('结果文档包含配置与目标环境摘要，且不含环境变量值', async () => {
  const doc = await runChecks(baseOpts());
  assert.equal(doc.target.environment.name, 'UAT');
  assert.equal(doc.validation.valid, true);
  const serialised = JSON.stringify(doc);
  assert.equal(serialised.includes('https://api.example.com'), false, '不应输出环境变量值');
});

test('禁用某个检查类别时该类只留 NOT_CHECKED 说明', async () => {
  const loaded = loadConfigFile(CONFIG);
  loaded.config.checks.connectionReferences = { enabled: false, blocking: false };
  const doc = await runChecks(baseOpts({ config: loaded.config }));
  const conn = doc.results.filter((r) => r.category === 'connectionReferences');
  assert.equal(conn.length, 1);
  assert.equal(conn[0].status, 'NOT_CHECKED');
  assert.equal(doc.summary.verdict, 'PENDING'); // 人工事项仍未确认
});
