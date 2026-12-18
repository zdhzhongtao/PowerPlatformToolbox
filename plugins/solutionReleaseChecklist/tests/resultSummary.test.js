'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { summarize, verdictExitCode } = require('../src/resultSummary');

function r(id, status, blocking = true) {
  return { id, status, blocking };
}

test('全部阻断项通过 -> PASS', () => {
  const s = summarize([r('a', 'PASS'), r('b', 'PASS')]);
  assert.equal(s.verdict, 'PASS');
  assert.equal(s.counts.PASS, 2);
  assert.equal(s.blocking.failed, 0);
  assert.match(s.explanation, /总体 PASS/);
});

test('任一阻断项 FAIL -> FAIL（WARN 不能掩盖）', () => {
  const s = summarize([r('a', 'PASS'), r('b', 'FAIL'), r('c', 'WARN', false)]);
  assert.equal(s.verdict, 'FAIL');
  assert.deepEqual(s.blockingFailures, ['b']);
  assert.equal(s.counts.WARN, 1);
  assert.match(s.explanation, /总体 FAIL/);
  assert.match(s.explanation, /b/);
});

test('无阻断失败但存在必填 MANUAL -> PENDING', () => {
  const s = summarize([r('a', 'PASS'), r('manual:x', 'MANUAL')]);
  assert.equal(s.verdict, 'PENDING');
  assert.ok(s.pendingItems.includes('manual:x'));
  assert.match(s.explanation, /待确认/);
});

test('阻断项 NOT_CHECKED -> PENDING', () => {
  const s = summarize([r('a', 'PASS'), r('dep', 'NOT_CHECKED')]);
  assert.equal(s.verdict, 'PENDING');
  assert.equal(s.blocking.notChecked, 1);
});

test('阻断项 WARN -> PENDING', () => {
  const s = summarize([r('a', 'PASS'), r('b', 'WARN')]);
  assert.equal(s.verdict, 'PENDING');
});

test('非阻断 FAIL 不改变总体结论，但必须被说明', () => {
  const s = summarize([r('a', 'PASS'), r('b', 'FAIL', false)]);
  assert.equal(s.verdict, 'PASS');
  assert.equal(s.nonBlocking.failed, 1);
  assert.match(s.explanation, /非阻断项为 FAIL/);
});

test('非阻断 WARN 单独统计', () => {
  const s = summarize([r('a', 'PASS'), r('b', 'WARN', false)]);
  assert.equal(s.verdict, 'PASS');
  assert.equal(s.nonBlocking.warn, 1);
  assert.match(s.explanation, /非阻断 WARN/);
});

test('没有任何阻断项时 PASS 会附带提醒', () => {
  const s = summarize([r('a', 'PASS', false)]);
  assert.equal(s.verdict, 'PASS');
  assert.match(s.explanation, /没有启用任何阻断项/);
});

test('空结果集不会崩溃', () => {
  const s = summarize([]);
  assert.equal(s.verdict, 'PASS');
  assert.equal(s.counts.PASS, 0);
});

test('退出码映射：PASS 0 / FAIL 1 / PENDING 2', () => {
  assert.equal(verdictExitCode('PASS'), 0);
  assert.equal(verdictExitCode('FAIL'), 1);
  assert.equal(verdictExitCode('PENDING'), 2);
});
