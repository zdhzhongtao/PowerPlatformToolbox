'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { matchActions, payloadSimilarity } = require('../src/actionMatcher');

const A = (name, extra = {}) => ({ name, type: 'OpenApiConnection', status: 'Succeeded', inputs: { p: name }, ...extra });

test('名称相同、顺序相同时全部配对', () => {
  const r = matchActions([A('a'), A('b')], [A('a'), A('b')]);
  assert.equal(r.pairs.length, 2);
  assert.equal(r.baseOnly.length, 0);
  assert.equal(r.targetOnly.length, 0);
  assert.equal(r.warnings.length, 0);
});

test('乱序不会导致错配（按名称对齐，不按下标）', () => {
  const base = [A('a', { inputs: { v: 1 } }), A('b', { inputs: { v: 2 } })];
  const target = [A('b', { inputs: { v: 2 } }), A('a', { inputs: { v: 1 } })];
  const r = matchActions(base, target);

  assert.equal(r.pairs.length, 2);
  const pa = r.pairs.find((p) => p.name === 'a');
  assert.equal(pa.baseIndex, 0);
  assert.equal(pa.targetIndex, 1);
  assert.equal(pa.base.inputs.v, 1);
  assert.equal(pa.target.inputs.v, 1);
  assert.ok(r.warnings.some((w) => w.code === 'ACTION_ORDER_CHANGED'));
});

test('新增 Action 进入 targetOnly', () => {
  const r = matchActions([A('a')], [A('a'), A('new')]);
  assert.equal(r.pairs.length, 1);
  assert.deepEqual(r.targetOnly.map((a) => a.name), ['new']);
  assert.ok(r.warnings.some((w) => w.code === 'UNMATCHED_ACTIONS'));
});

test('删除 Action 进入 baseOnly', () => {
  const r = matchActions([A('a'), A('gone')], [A('a')]);
  assert.deepEqual(r.baseOnly.map((a) => a.name), ['gone']);
});

test('重名 Action 按出现次序配对，不互相覆盖', () => {
  const base = [A('loop', { inputs: { i: 1 } }), A('loop', { inputs: { i: 2 } })];
  const target = [A('loop', { inputs: { i: 1 } }), A('loop', { inputs: { i: 3 } })];
  const r = matchActions(base, target);

  assert.equal(r.pairs.length, 2);
  assert.equal(r.pairs[0].occurrence, 1);
  assert.equal(r.pairs[1].occurrence, 2);
  assert.equal(r.pairs[0].target.inputs.i, 1);
  assert.equal(r.pairs[1].target.inputs.i, 3);
  assert.ok(r.warnings.some((w) => w.code === 'DUPLICATE_ACTION_NAME'));
});

test('重名且数量不等时多出来的部分进入未匹配', () => {
  const base = [A('loop'), A('loop'), A('loop')];
  const target = [A('loop')];
  const r = matchActions(base, target);
  assert.equal(r.pairs.length, 1);
  assert.equal(r.baseOnly.length, 2);
});

test('改名会被识别为候选，但不会自动配对', () => {
  const base = [A('Old_name', { inputs: { same: true, n: 1 } })];
  const target = [A('New_name', { inputs: { same: true, n: 1 } })];
  const r = matchActions(base, target);

  assert.equal(r.pairs.length, 0, '改名不应静默配对');
  assert.equal(r.baseOnly.length, 1);
  assert.equal(r.targetOnly.length, 1);
  assert.equal(r.renameCandidates.length, 1);
  assert.equal(r.renameCandidates[0].baseName, 'Old_name');
  assert.equal(r.renameCandidates[0].targetName, 'New_name');
  assert.ok(r.warnings.some((w) => w.code === 'POSSIBLE_RENAME'));
});

test('完全不同类型的未匹配 Action 不会被当成改名', () => {
  const base = [{ name: 'X', type: 'Workflow', inputs: { a: 1 } }];
  const target = [{ name: 'Y', type: 'OpenApiConnection', inputs: { z: 9 } }];
  const r = matchActions(base, target);
  assert.equal(r.renameCandidates.length, 0);
});

test('类型变化在配对时给出警告', () => {
  const r = matchActions([A('a')], [{ name: 'a', type: 'Workflow', inputs: { p: 'a' } }]);
  assert.equal(r.pairs.length, 1);
  assert.ok(r.pairs[0].alignmentWarnings.some((w) => w.code === 'ACTION_TYPE_CHANGED'));
});

test('payloadSimilarity 计算叶片重合比例', () => {
  assert.equal(payloadSimilarity({ a: 1 }, { a: 1 }), 1);
  assert.equal(payloadSimilarity({ a: 1 }, { b: 2 }), 0);
  const half = payloadSimilarity({ a: 1, b: 2 }, { a: 1, c: 3 });
  assert.ok(half > 0 && half < 1);
});

test('空列表不抛错', () => {
  const r = matchActions([], []);
  assert.deepEqual(r.pairs, []);
  assert.deepEqual(r.warnings, []);
});
