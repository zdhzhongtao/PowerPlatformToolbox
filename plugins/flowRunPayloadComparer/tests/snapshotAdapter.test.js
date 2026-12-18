'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { loadSnapshotFile, adaptSnapshotText, adaptSnapshot } = require('../src/snapshotAdapter');
const { InputError, normalizePortalLink } = require('../src/snapshotValidator');

const FIX = path.join(__dirname, 'fixtures');

function fixture(name) {
  return path.join(FIX, name);
}

test('标准 Run Snapshot 适配', () => {
  const { snapshot, warnings, format } = loadSnapshotFile(fixture('standard-base.json'));
  assert.equal(format, 'standard');
  assert.equal(snapshot.runId, '0858400000000000001');
  assert.equal(snapshot.environmentId, 'Default-uat-001');
  assert.equal(snapshot.status, 'Succeeded');
  assert.equal(snapshot.trigger.name, 'manual');
  assert.equal(snapshot.trigger.inputs.body.period, '2026-10');
  assert.equal(snapshot.actions.length, 4);
  assert.equal(snapshot.actions[0].name, 'List_rows');
  assert.equal(snapshot.source.path, fixture('standard-base.json'));
  assert.equal(warnings.length, 0);
});

test('getDataverseFlowTrigger 多运行导出：未指定 Run ID 时报 AMBIGUOUS_RUN', () => {
  assert.throws(
    () => loadSnapshotFile(fixture('export-multi-run.json')),
    (e) => e instanceof InputError && e.code === 'AMBIGUOUS_RUN' && /0858400000000000101/.test(e.hint)
  );
});

test('getDataverseFlowTrigger 多运行导出：指定 Run ID 后适配成功', () => {
  const { snapshot, format, warnings } = loadSnapshotFile(fixture('export-multi-run.json'), {
    runId: '0858400000000000102',
  });
  assert.equal(format, 'flow-trigger-export');
  assert.equal(snapshot.runId, '0858400000000000102');
  assert.equal(snapshot.flowId, 'flow-close-period');
  assert.equal(snapshot.trigger.inputs.TableName, 'cr_period');
  assert.equal(snapshot.trigger.outputs, undefined, '导出里没有 Trigger outputs');
  assert.equal(snapshot.actions[0].name, 'Update_record');
  assert.ok(warnings.some((w) => w.code === 'TRIGGER_INPUTS_ONLY'));
  assert.ok(warnings.some((w) => w.code === 'PARTIAL_ACTIONS' && w.message.includes('hitActionDetails')));
});

test('多运行导出选中第 1 个运行时带 container 提示', () => {
  const { warnings } = loadSnapshotFile(fixture('export-multi-run.json'), { runId: '0858400000000000101' });
  assert.ok(warnings.some((w) => w.code === 'CONTAINER_MULTI_RUN'));
});

test('只有运行列表的导出（无载荷）给出明确错误', () => {
  assert.throws(
    () => loadSnapshotFile(fixture('export-runs-only.json')),
    (e) => e instanceof InputError && e.code === 'NO_COMPARABLE_CONTENT'
  );
});

test('Power Automate 原始 run 对象（ARM 形状）适配', () => {
  const { snapshot, format } = loadSnapshotFile(fixture('arm-run.json'));
  assert.equal(format, 'arm-run');
  assert.equal(snapshot.runId, '0858400000000000401');
  assert.equal(snapshot.status, 'Succeeded');
  assert.equal(snapshot.trigger.name, 'When_a_record_is_created');
  assert.equal(snapshot.trigger.outputs.body.cr_periodid, 'aaaa-bbbb');
  assert.ok(snapshot.portalLink.includes('make.powerautomate.cn'));
});

test('非法 JSON 报 INVALID_JSON 并带行列', () => {
  assert.throws(
    () => loadSnapshotFile(fixture('invalid-json.json')),
    (e) => e instanceof InputError && e.code === 'INVALID_JSON' && /第 \d+ 行/.test(e.message)
  );
});

test('根节点是数组时报 ROOT_NOT_OBJECT', () => {
  assert.throws(
    () => loadSnapshotFile(fixture('not-object.json')),
    (e) => e instanceof InputError && e.code === 'ROOT_NOT_OBJECT'
  );
});

test('文件不存在 / 空文件 / 过大文件 / 目录路径都有明确错误码', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flowcmp-'));
  const empty = path.join(tmp, 'empty.json');
  fs.writeFileSync(empty, '');
  assert.throws(() => loadSnapshotFile(empty), (e) => e.code === 'EMPTY_INPUT');

  const big = path.join(tmp, 'big.json');
  fs.writeFileSync(big, JSON.stringify({ runId: 'x', trigger: { inputs: { a: 1 } } }));
  assert.throws(() => loadSnapshotFile(big, { maxBytes: 10 }), (e) => e.code === 'FILE_TOO_LARGE');

  assert.throws(() => loadSnapshotFile(path.join(tmp, 'nope.json')), (e) => e.code === 'FILE_NOT_FOUND');
  assert.throws(() => loadSnapshotFile(tmp), (e) => e.code === 'PATH_IS_DIRECTORY');

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('中文 + 带空格路径可读取', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flowcmp-'));
  const dir = path.join(tmp, '运行 快照');
  fs.mkdirSync(dir);
  const file = path.join(dir, '基准 运行.json');
  fs.copyFileSync(fixture('standard-base.json'), file);
  const { snapshot } = loadSnapshotFile(file);
  assert.equal(snapshot.runId, '0858400000000000001');
  assert.equal(snapshot.source.path, file);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('缺少 Run ID 不会丢弃有效载荷，只产生警告', () => {
  const { snapshot, warnings } = adaptSnapshot({
    trigger: { name: 'manual', outputs: { ok: true } },
  });
  assert.equal(snapshot.trigger.outputs.ok, true);
  assert.equal(snapshot.runId, '(未知)');
  assert.ok(warnings.some((w) => w.code === 'MISSING_RUN_ID'));
});

test('门户链接只从输入中提取，不猜测生成', () => {
  const withLink = adaptSnapshot({
    runId: 'r1',
    portalUrl: 'https://make.powerautomate.cn/environments/e/flows/f/runs/r1',
    trigger: { inputs: { a: 1 } },
  });
  assert.ok(withLink.snapshot.portalLink);

  const noLink = adaptSnapshot({ runId: 'r1', flowId: 'f', environmentId: 'e', trigger: { inputs: { a: 1 } } });
  assert.equal(noLink.snapshot.portalLink, undefined);
});

test('非法或非白名单门户链接被拒绝', () => {
  assert.equal(normalizePortalLink('http://make.powerautomate.cn/x'), null);
  assert.equal(normalizePortalLink('https://evil.example.com/run/1'), null);
  assert.equal(normalizePortalLink('not a url'), null);
  assert.ok(normalizePortalLink('https://make.powerautomate.com/environments/e/flows/f/runs/r'));
});

test('只有 Trigger outputs 的快照不会误报 Trigger inputs', () => {
  const { snapshot } = adaptSnapshotText(JSON.stringify({
    runId: 'r9',
    trigger: { name: 'recurrence', outputs: { body: { ok: 1 } } },
    actions: [],
  }), { label: 'outputs-only.json' });
  assert.equal(snapshot.trigger.inputs, undefined);
  assert.deepEqual(snapshot.trigger.outputs, { body: { ok: 1 } });
});

test('没有 Action 时给出提示而不是失败', () => {
  const { snapshot, warnings } = adaptSnapshot({
    runId: 'r1',
    trigger: { inputs: { a: 1 } },
    actions: [],
  });
  assert.equal(snapshot.actions.length, 0);
  assert.ok(warnings.some((w) => w.code === 'NO_ACTIONS'));
});
