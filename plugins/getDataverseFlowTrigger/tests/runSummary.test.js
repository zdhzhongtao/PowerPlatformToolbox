'use strict';

/**
 * runSummary.test.js — 结果表格 / 详情弹框靠的字段。
 *
 * 这些字段全部来自真实的 runs API（name、properties.startTime/endTime/status/
 * isAborted/correlation.clientTrackingId/trigger.{name,status,inputsLink,outputsLink}），
 * 一个都不许凭空造：上游缺就留 null，界面显示 "-"。
 */

const test = require('node:test');
const assert = require('node:assert');
const { runSummary } = require('../src/query');

function liveRun(overrides = {}) {
  // 结构取自一次真实响应（已裁剪 SAS uri）
  return {
    name: '08584062868725479299796639015CU01',
    id: '/providers/Microsoft.ProcessSimple/environments/e/flows/f/runs/r',
    type: 'Microsoft.ProcessSimple/environments/flows/runs',
    properties: {
      startTime: '2026-11-22T04:00:12.9500552Z',
      endTime: '2026-11-22T11:19:01.0783533Z',
      status: 'Succeeded',
      isAborted: false,
      correlation: { clientTrackingId: '08584062868725479299796639015CU01' },
      trigger: {
        name: 'When_a_row_is_added,_modified_or_deleted',
        status: 'Succeeded',
        inputsLink: { uri: 'https://x', contentSize: 650 },
        outputsLink: { uri: 'https://y', contentSize: 47514 },
      },
      ...overrides,
    },
  };
}

test('耗时由 startTime / endTime 算出', () => {
  const s = runSummary(liveRun());
  assert.equal(s.durationMs, Date.parse('2026-11-22T11:19:01.0783533Z') - Date.parse('2026-11-22T04:00:12.9500552Z'));
  assert.ok(s.durationMs > 7 * 3600 * 1000);
});

test('跑着没结束的 Run：endTime 为空 → 耗时 null（界面显示 -，不显示 0）', () => {
  const s = runSummary(liveRun({ status: 'Running', endTime: null }));
  assert.equal(s.endTime, null);
  assert.equal(s.durationMs, null);
});

test('触发名称 / 触发状态 / 跟踪 ID / 中止标记都带出来', () => {
  const s = runSummary(liveRun());
  assert.equal(s.triggerName, 'When_a_row_is_added,_modified_or_deleted');
  assert.equal(s.triggerStatus, 'Succeeded');
  assert.equal(s.trackingId, '08584062868725479299796639015CU01');
  assert.equal(s.isAborted, false);
  assert.equal(runSummary(liveRun({ isAborted: true })).isAborted, true);
});

test('载荷大小取 trigger 的 inputsLink / outputsLink contentSize', () => {
  const s = runSummary(liveRun());
  assert.deepEqual(s.payloadSize, { inputs: 650, outputs: 47514 });
});

test('缺字段不会炸：整条 properties 都没有也能生成行', () => {
  const s = runSummary({ name: 'r1' });
  assert.equal(s.runId, 'r1');
  assert.equal(s.status, undefined);
  assert.equal(s.durationMs, null);
  assert.equal(s.triggerName, null);
  assert.equal(s.triggerStatus, null);
  assert.equal(s.trackingId, null);
  assert.deepEqual(s.payloadSize, { inputs: null, outputs: null });
});
