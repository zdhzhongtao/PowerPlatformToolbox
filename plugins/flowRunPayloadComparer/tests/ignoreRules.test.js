'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { compilePattern, matchPattern, createMatcher, DEFAULT_RULES } = require('../src/ignoreRules');

test('compilePattern 支持多种写法', () => {
  assert.deepEqual(compilePattern('trigger.outputs.body.x'), ['trigger', 'outputs', 'body', 'x']);
  assert.deepEqual(compilePattern('$..correlationId'), ['**', 'correlationId']);
  assert.deepEqual(compilePattern('$.body.x'), ['body', 'x']);
  assert.deepEqual(compilePattern('items[0].id'), ['items', '0', 'id']);
  assert.throws(() => compilePattern(''));
  assert.throws(() => compilePattern(null));
});

test('* 只匹配一个层级，** 匹配任意层级', () => {
  const segs = ['trigger', 'outputs', 'body', 'correlationId'];
  assert.equal(matchPattern('trigger.outputs.*.correlationId', segs), true);
  assert.equal(matchPattern('trigger.*.body.correlationId', segs), true);
  assert.equal(matchPattern('trigger.*.correlationId', segs), false);
  assert.equal(matchPattern('**.correlationId', segs), true);
  assert.equal(matchPattern('correlationId', segs), false);
  assert.equal(matchPattern('**.body.**', segs), true);
});

test('数组索引按独立层级匹配', () => {
  const segs = ['trigger', 'outputs', 'body', 'items', '0', 'id'];
  assert.equal(matchPattern('**.items.*.id', segs), true);
  assert.equal(matchPattern('items[0].id', ['items', '0', 'id']), true);
  assert.equal(matchPattern('**.items.0.id', segs), true);
});

test('默认规则保守：只针对传输层字段', () => {
  assert.ok(DEFAULT_RULES.length > 0);
  for (const rule of DEFAULT_RULES) {
    assert.match(rule.pattern, /correlationId|clientTrackingId|X-Correlation-Id/);
  }
  const m = createMatcher();
  assert.ok(m.match(['trigger', 'outputs', 'body', 'correlationId']));
  assert.equal(m.match(['trigger', 'outputs', 'body', 'timestamp']), null);
  assert.equal(m.match(['trigger', 'outputs', 'body', 'name']), null);
});

test('可临时全部关闭（复核模式）', () => {
  const m = createMatcher({ disabled: true });
  assert.equal(m.match(['trigger', 'outputs', 'body', 'correlationId']), null);
  m.setDisabled(false);
  assert.ok(m.match(['trigger', 'outputs', 'body', 'correlationId']));
});

test('useDefaults=false 时只使用传入规则', () => {
  const m = createMatcher({ useDefaults: false });
  assert.equal(m.rules.length, 0);
  assert.equal(m.match(['correlationId']), null);
});

test('非法规则 pattern 直接报错，不静默忽略', () => {
  assert.throws(() => createMatcher({ rules: [{ id: 'bad', pattern: '' }] }), /忽略规则/);
});

test('describe 输出可序列化状态与命中数', () => {
  const m = createMatcher({ rules: [{ id: 'mine', pattern: '**.runId', note: '噪音' }] });
  const rule = m.match(['trigger', 'outputs', 'runId']);
  m.countHit(rule.id);
  const desc = m.describe();
  const mine = desc.find((d) => d.id === 'mine');
  assert.equal(mine.pattern, '**.runId');
  assert.equal(mine.matched, 1);
  assert.equal(mine.enabled, true);
});
