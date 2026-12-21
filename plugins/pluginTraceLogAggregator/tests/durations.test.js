'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { percentile, summarizeDurations, buildDurationRanking, slowestRecords } = require('../src/durations');
const { toTraceRecord } = require('../src/records');

function rec(id, typename, messagename, dur, createdon, ctor) {
  return toTraceRecord({
    plugintracelogid: id,
    createdon: createdon || '2026-12-20T10:00:00Z',
    typename,
    messagename,
    primaryentity: 'account',
    performanceexecutionduration: dur,
    performanceconstructorduration: ctor,
  });
}

test('percentile 线性插值', () => {
  assert.equal(percentile([], 95), null);
  assert.equal(percentile([10], 95), 10);
  assert.equal(percentile([10, 20], 50), 15);
  const nums = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  // rank = 0.95 * 9 = 8.55 → 9 + 0.55 * (10 - 9) = 9.55
  assert.equal(percentile(nums, 95), 9.55);
  assert.equal(percentile(nums, 50), 5.5);
});

test('summarizeDurations 计算 count/avg/p50/p95/max', () => {
  const s = summarizeDurations([100, 200, 300, 400]);
  assert.equal(s.count, 4);
  assert.equal(s.avg, 250);
  assert.equal(s.p50, 250);
  // rank = 0.95 * 3 = 2.85 → 300 + 0.85*100 = 385
  assert.equal(s.p95, 385);
  assert.equal(s.max, 400);
  assert.equal(s.min, 100);
  assert.equal(s.total, 1000);
  const empty = summarizeDurations([null, undefined, 'x']);
  assert.equal(empty.count, 0);
  assert.equal(empty.avg, null);
});

test('buildDurationRanking 按类型+消息分组并排序', () => {
  const records = [
    rec('1', 'Contoso.A', 'Create', 100),
    rec('2', 'Contoso.A', 'Create', 200),
    rec('3', 'Contoso.A', 'Create', 400),
    rec('4', 'Contoso.B', 'Create', 50, '2026-12-20T11:00:00Z'),
    rec('5', 'Contoso.B', 'Update', 900, '2026-12-20T12:00:00Z', 30),
  ];
  const desc = buildDurationRanking(records);
  assert.equal(desc.length, 3);
  assert.equal(desc[0].typename, 'Contoso.B');
  assert.equal(desc[0].messagename, 'Update');
  assert.equal(desc[0].max, 900);
  assert.equal(desc[0].constructorMax, 30);
  const aCreate = desc.find((r) => r.typename === 'Contoso.A');
  assert.equal(aCreate.count, 3);
  assert.equal(aCreate.avg, 233.33);
  assert.equal(aCreate.p95, 380);
  assert.equal(aCreate.max, 400);
  assert.equal(aCreate.slowestRecordId, '3');

  const asc = buildDurationRanking(records, { order: 'asc' });
  assert.equal(asc[0].typename, 'Contoso.B');
  assert.equal(asc[0].messagename, 'Create');

  const top1 = buildDurationRanking(records, { limit: 1 });
  assert.equal(top1.length, 1);
  assert.equal(top1[0].max, 900);
});

test('slowestRecords 返回单条最慢记录', () => {
  const records = [
    rec('1', 'A', 'Create', 100),
    rec('2', 'B', 'Update', 500, '2026-12-20T11:00:00Z'),
    rec('3', 'C', 'Delete', 300, '2026-12-20T12:00:00Z'),
  ];
  const slow = slowestRecords(records, { limit: 2 });
  assert.equal(slow.length, 2);
  assert.equal(slow[0].plugintracelogid, '2');
  assert.equal(slow[0].duration, 500);
  assert.equal(slow[1].plugintracelogid, '3');
});

test('buildDurationRanking 无耗时分组在升序与降序中都排在末尾', () => {
  const records = [
    rec('1', 'Contoso.NullDur', 'Create', null),
    rec('2', 'Contoso.Fast', 'Create', 20),
    rec('3', 'Contoso.Slow', 'Create', 500),
  ];
  const asc = buildDurationRanking(records, { order: 'asc' });
  assert.equal(asc[0].typename, 'Contoso.Fast');
  assert.equal(asc[1].typename, 'Contoso.Slow');
  assert.equal(asc[2].typename, 'Contoso.NullDur');

  const desc = buildDurationRanking(records, { order: 'desc' });
  assert.equal(desc[0].typename, 'Contoso.Slow');
  assert.equal(desc[1].typename, 'Contoso.Fast');
  assert.equal(desc[2].typename, 'Contoso.NullDur');
});
