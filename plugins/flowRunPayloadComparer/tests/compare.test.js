'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { loadSnapshotFile } = require('../src/snapshotAdapter');
const { compareSnapshots } = require('../src/compare');
const { collectRows } = require('../src/report');
const { STATUS } = require('../src/jsonDiff');

const FIX = path.join(__dirname, 'fixtures');

function loadPair(opts = {}) {
  const base = loadSnapshotFile(path.join(FIX, 'standard-base.json')).snapshot;
  const target = loadSnapshotFile(path.join(FIX, 'standard-target.json')).snapshot;
  return compareSnapshots(base, target, opts);
}

function rowAt(result, fieldPath) {
  const rows = collectRows(result, { includeUnchanged: true });
  return rows.find((r) => r.path === fieldPath) || null;
}

test('Trigger inputs 的字段级差异可追溯到路径', () => {
  const result = loadPair();
  assert.equal(rowAt(result, 'trigger.inputs.body.period').status, STATUS.UNCHANGED);
  assert.equal(rowAt(result, 'trigger.inputs.body.company').status, STATUS.CHANGED);
  assert.equal(rowAt(result, 'trigger.inputs.body.force').status, STATUS.CHANGED);
  assert.equal(rowAt(result, 'trigger.inputs.body.force').baseType, 'boolean');
  assert.equal(rowAt(result, 'trigger.inputs.body.force').targetType, 'string');
  assert.equal(rowAt(result, 'trigger.inputs.body.note').status, STATUS.CHANGED);
  assert.equal(rowAt(result, 'trigger.inputs.body.retry').status, STATUS.ADDED);
  assert.equal(rowAt(result, 'trigger.inputs.headers.Content-Type').status, STATUS.UNCHANGED);
});

test('Trigger outputs 的删除与新增被区分', () => {
  const result = loadPair();
  assert.equal(rowAt(result, 'trigger.outputs.body.accepted').status, STATUS.REMOVED);
  assert.equal(rowAt(result, 'trigger.outputs.body.durationMs').status, STATUS.ADDED);
  assert.equal(rowAt(result, 'trigger.outputs.body.requestId').status, STATUS.CHANGED);
});

test('默认忽略规则抑制了关联 ID 噪声并计数', () => {
  const result = loadPair();
  assert.equal(rowAt(result, 'trigger.inputs.headers.X-Correlation-Id').status, STATUS.IGNORED);
  assert.ok(result.stats.ignored >= 2, `ignored=${result.stats.ignored}`);
  const rule = result.ignoreRules.find((r) => r.id === 'transport-x-correlation-id');
  assert.ok(rule.matched >= 2);
});

test('关闭忽略规则后同样的差异被计入', () => {
  const withRules = loadPair();
  const without = loadPair({ useIgnoreRules: false });
  assert.equal(without.stats.ignored, 0);
  assert.ok(without.stats.changed > withRules.stats.changed);
  assert.ok(without.warnings.some((w) => w.code === 'IGNORE_RULES_OFF'));
});

test('自定义忽略规则命中指定业务路径', () => {
  const result = loadPair({ ignoreRules: [{ id: 'company', pattern: 'trigger.inputs.body.company' }] });
  assert.equal(rowAt(result, 'trigger.inputs.body.company').status, STATUS.IGNORED);
});

test('Action 乱序仍按名称配对', () => {
  const result = loadPair();
  const names = result.actions.matched.map((a) => a.name);
  assert.deepEqual(names.sort(), ['List_rows', 'Send_email', 'Update_record']);
  const listRows = result.actions.matched.find((a) => a.name === 'List_rows');
  assert.equal(listRows.baseIndex, 0);
  assert.equal(listRows.targetIndex, 1);
  assert.ok(result.actions.warnings.some((w) => w.code === 'ACTION_ORDER_CHANGED'));
  assert.ok(listRows.alignmentWarnings.some((w) => w.code === 'ACTION_INDEX_SHIFT'));
});

test('新增 / 删除 / 改名 Action 分别进入未匹配与改名候选', () => {
  const result = loadPair();
  assert.deepEqual(result.actions.baseOnly.map((a) => a.name), ['Legacy_cleanup']);
  assert.deepEqual(result.actions.targetOnly.map((a) => a.name).sort(), ['Archive_period', 'Cleanup_temp']);
  const rename = result.actions.renameCandidates.find((c) => c.baseName === 'Legacy_cleanup');
  assert.equal(rename.targetName, 'Cleanup_temp');
  assert.ok(result.actions.warnings.some((w) => w.code === 'POSSIBLE_RENAME'));
});

test('数组长度变化与数组成员变化都被记录', () => {
  const result = loadPair();
  const listRows = result.actions.matched.find((a) => a.name === 'List_rows');
  assert.equal(rowAt({ ...result, trigger: { inputs: null, outputs: null }, actions: { matched: [listRows], baseOnly: [], targetOnly: [] } }, 'actions.List_rows.outputs.body.value[2].id').status, STATUS.ADDED);
  assert.equal(
    rowAt({ ...result, trigger: { inputs: null, outputs: null }, actions: { matched: [listRows], baseOnly: [], targetOnly: [] } }, 'actions.List_rows.outputs.body.value[0].state').status,
    STATUS.CHANGED
  );
});

test('Action inputs 的新增字段被发现', () => {
  const result = loadPair();
  assert.equal(rowAt(result, 'actions.Send_email.inputs.parameters.cc').status, STATUS.ADDED);
  assert.equal(rowAt(result, 'actions.List_rows.inputs.parameters.top').status, STATUS.CHANGED);
});

test('敏感内容在结果中已脱敏，原始快照未被修改', () => {
  const base = loadSnapshotFile(path.join(FIX, 'standard-base.json')).snapshot;
  const target = loadSnapshotFile(path.join(FIX, 'standard-target.json')).snapshot;
  const result = compareSnapshots(base, target);

  const serialised = JSON.stringify(result);
  assert.equal(serialised.includes('eyJhbGciOiJIUzI1NiJ9'), false, '不应出现 JWT');

  const auth = rowAt(result, 'actions.Update_record.outputs.headers.Authorization');
  assert.equal(auth.status, STATUS.CHANGED);
  assert.match(String(auth.baseValue), /^\*\*\*$|^Bearer \*\*\*$/);
  assert.match(String(auth.targetValue), /^\*\*\*$|^Bearer \*\*\*$/);

  // 内存中的快照仍然是原值（只读原文件的前提）
  assert.match(base.actions[1].outputs.headers.Authorization, /^Bearer eyJ/);
});

test('--action 过滤只比较指定 Action', () => {
  const result = loadPair({ actions: ['List_rows'] });
  assert.equal(result.actions.matched.length, 1);
  assert.equal(result.actions.matched[0].name, 'List_rows');
  assert.ok(result.options.actionsFilter.includes('List_rows'));
  assert.equal(rowAt(result, 'actions.Send_email.inputs.parameters.cc'), null);
});

test('过滤到不存在的 Action 时给出明确警告', () => {
  const result = loadPair({ actions: ['Not_here'] });
  assert.equal(result.actions.matched.length, 0);
  assert.ok(result.warnings.some((w) => w.code === 'ACTION_FILTER_EMPTY'));
});

test('结果包含双方来源与 Run ID，且不复制整份快照', () => {
  const result = loadPair();
  assert.equal(result.base.runId, '0858400000000000001');
  assert.equal(result.target.runId, '0858400000000000002');
  assert.equal(result.base.status, 'Succeeded');
  assert.equal(result.target.status, 'Failed');
  assert.equal(JSON.stringify(result).includes('"actions":[{"name":"List_rows"'), false);
});

test('对比结果时间戳由程序生成', () => {
  const before = Date.now();
  const result = loadPair();
  const t = new Date(result.generatedAt).getTime();
  assert.ok(t >= before - 1000 && t <= Date.now() + 1000);
});
