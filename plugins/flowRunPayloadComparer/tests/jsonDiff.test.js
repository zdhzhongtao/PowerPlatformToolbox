'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { diffValues, collectStats, flatten, STATUS, deepEqual } = require('../src/jsonDiff');
const { createMatcher } = require('../src/ignoreRules');

function run(base, target, opts = {}) {
  const d = diffValues(base, target, opts);
  return { root: d.root, stats: collectStats(d.root), ...d };
}

function nodeAt(root, path) {
  const hit = flatten(root, [], { includeUnchanged: true }).find((n) => n.path === path);
  return hit || null;
}

test('新增 / 删除 / 变化 / 一致 四种状态', () => {
  const base = { keep: 1, change: 'a', remove: true };
  const target = { keep: 1, change: 'b', add: 'new' };
  const { root, stats } = run(base, target);

  assert.equal(nodeAt(root, 'keep').status, STATUS.UNCHANGED);
  assert.equal(nodeAt(root, 'change').status, STATUS.CHANGED);
  assert.equal(nodeAt(root, 'remove').status, STATUS.REMOVED);
  assert.equal(nodeAt(root, 'add').status, STATUS.ADDED);

  assert.equal(stats.changed, 1);
  assert.equal(stats.removed, 1);
  assert.equal(stats.added, 1);
  assert.equal(stats.unchanged, 1);
  assert.equal(stats.total, 3);
});

test('嵌套对象逐层展开，路径可追溯', () => {
  const base = { a: { b: { c: 1 } } };
  const target = { a: { b: { c: 2 } } };
  const { root, stats } = run(base, target);

  const leaf = nodeAt(root, 'a.b.c');
  assert.ok(leaf, '应能按路径找到叶子节点');
  assert.equal(leaf.status, STATUS.CHANGED);
  assert.deepEqual(leaf.segments, ['a', 'b', 'c']);
  assert.equal(stats.changed, 1);
});

test('数组默认按索引比较，长度变化被记录', () => {
  const base = { list: [1, 2] };
  const target = { list: [1, 9, 3] };
  const { root, stats } = run(base, target);

  assert.equal(nodeAt(root, 'list[1]').status, STATUS.CHANGED);
  assert.equal(nodeAt(root, 'list[2]').status, STATUS.ADDED);
  assert.equal(root.children[0].baseLength, 2);
  assert.equal(root.children[0].targetLength, 3);
  assert.equal(root.children[0].lengthChanged, true);
  assert.equal(stats.changed, 1);
  assert.equal(stats.added, 1);
});

test('对象数组按索引比较，不猜测业务唯一键', () => {
  const base = { rows: [{ id: 'a', v: 1 }, { id: 'b', v: 2 }] };
  const target = { rows: [{ id: 'b', v: 2 }, { id: 'a', v: 1 }] };
  const { stats } = run(base, target);
  // 顺序变了但按索引比较，因此第 0、1 项都算变化（id 与 v 都不同）
  assert.equal(stats.changed, 4);
});

test('区分缺失字段、null、空字符串、空对象、空数组', () => {
  const base = { missingLater: 1, nullVal: null, emptyStr: '', emptyObj: {}, emptyArr: [] };
  const target = { nullVal: null, emptyStr: '', emptyObj: {}, emptyArr: [], extra: null };
  const { root, stats } = run(base, target);

  assert.equal(nodeAt(root, 'missingLater').status, STATUS.REMOVED);
  assert.equal(nodeAt(root, 'extra').status, STATUS.ADDED);
  assert.equal(nodeAt(root, 'nullVal').status, STATUS.UNCHANGED);
  assert.equal(nodeAt(root, 'emptyStr').status, STATUS.UNCHANGED);
  assert.equal(nodeAt(root, 'emptyObj').status, STATUS.UNCHANGED);
  assert.equal(nodeAt(root, 'emptyArr').status, STATUS.UNCHANGED);
  assert.equal(stats.removed, 1);
  assert.equal(stats.added, 1);
});

test('null 与缺失、null 与空字符串不是同一件事', () => {
  const a = run({ x: null }, {}).root;
  assert.equal(nodeAt(a, 'x').status, STATUS.REMOVED);

  const b = run({ x: null }, { x: '' }).root;
  const leaf = nodeAt(b, 'x');
  assert.equal(leaf.status, STATUS.CHANGED);
  assert.equal(leaf.baseType, 'null');
  assert.equal(leaf.targetType, 'string');
});

test('数据类型变化被标记为 type-change', () => {
  const { root } = run({ n: 1, b: true }, { n: '1', b: 'true' });
  const n = nodeAt(root, 'n');
  const b = nodeAt(root, 'b');
  assert.equal(n.status, STATUS.CHANGED);
  assert.equal(n.kind, 'type-change');
  assert.equal(n.baseType, 'number');
  assert.equal(n.targetType, 'string');
  assert.equal(b.status, STATUS.CHANGED);
  assert.equal(b.baseType, 'boolean');
  assert.equal(b.targetType, 'string');
});

test('对象与数组互换会被计为一次类型变化', () => {
  const { root, stats } = run({ x: { a: 1 } }, { x: [1] });
  const leaf = nodeAt(root, 'x');
  assert.equal(leaf.status, STATUS.CHANGED);
  assert.equal(leaf.kind, 'type-change');
  assert.equal(stats.changed, 1);
});

test('命中忽略规则的差异变成 IGNORED 并单独计数', () => {
  const matcher = createMatcher({ useDefaults: false, rules: [{ id: 'corr', pattern: '**.correlationId' }] });
  const base = { body: { correlationId: 'a', value: 1 } };
  const target = { body: { correlationId: 'b', value: 1 } };
  const { root, stats } = run(base, target, { matcher });

  const leaf = nodeAt(root, 'body.correlationId');
  assert.equal(leaf.status, STATUS.IGNORED);
  assert.equal(leaf.ignoredBy.id, 'corr');
  assert.equal(stats.ignored, 1);
  assert.equal(stats.changed, 0);
  assert.equal(matcher.describe()[0].matched, 1);
});

test('忽略规则关闭后差异重新计入', () => {
  const matcher = createMatcher({ useDefaults: false, rules: [{ id: 'corr', pattern: '**.correlationId' }], disabled: true });
  const { stats } = run({ correlationId: 'a' }, { correlationId: 'b' }, { matcher });
  assert.equal(stats.changed, 1);
  assert.equal(stats.ignored, 0);
});

test('忽略整个子树时记录被抑制的叶子数量', () => {
  const matcher = createMatcher({ useDefaults: false, rules: [{ id: 'noise', pattern: 'meta' }] });
  const { root, stats } = run({ meta: { a: 1, b: 2 }, keep: 1 }, { meta: { a: 9, b: 8 }, keep: 1 }, { matcher });
  const meta = nodeAt(root, 'meta');
  assert.equal(meta.status, STATUS.IGNORED);
  assert.equal(meta.ignoredLeafCount, 2);
  assert.equal(stats.ignored, 2);
});

test('新增的对象会被展开成字段级 ADDED', () => {
  const { root, stats } = run({}, { added: { a: 1, b: { c: 2 } } });
  assert.equal(nodeAt(root, 'added.a').status, STATUS.ADDED);
  assert.equal(nodeAt(root, 'added.b.c').status, STATUS.ADDED);
  assert.equal(stats.added, 2);
});

test('节点上限会截断并给出标记', () => {
  const big = {};
  for (let i = 0; i < 200; i += 1) big[`k${i}`] = i;
  const target = {};
  for (let i = 0; i < 200; i += 1) target[`k${i}`] = i + 1;
  const d = diffValues(big, target, { maxNodes: 10 });
  assert.equal(d.limitReached, true);
});

test('深度上限保护极深结构', () => {
  let base = { v: 1 };
  let target = { v: 1 };
  for (let i = 0; i < 30; i += 1) {
    base = { n: base };
    target = { n: target };
  }
  const d = diffValues(base, target, { maxDepth: 5 });
  assert.equal(d.depthLimitReached, true);
});

test('deepEqual 忽略对象键顺序', () => {
  assert.equal(deepEqual({ a: 1, b: 2 }, { b: 2, a: 1 }), true);
  assert.equal(deepEqual([1, 2], [2, 1]), false);
  assert.equal(deepEqual(null, null), true);
  assert.equal(deepEqual(1, '1'), false);
});
