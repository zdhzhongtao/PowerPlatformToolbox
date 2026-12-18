'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const query = require('../src/query');
const { createMockApi, makeRun } = require('./helpers/mockApi');

test('jsonContains is case-insensitive and null-safe', () => {
  assert.equal(query.jsonContains({ a: 'ABC-DEF' }, 'abc-def'), true);
  assert.equal(query.jsonContains(null, 'x'), false);
  assert.equal(query.jsonContains({ a: 1 }, 'zzz'), false);
});

test('parseTimeInput treats bare times as Beijing time (UTC+8)', () => {
  const d = query.parseTimeInput('2026-11-13 10:00');
  assert.equal(d.toISOString(), '2026-11-13T02:00:00.000Z');
});

test('parseTimeInput honours an explicit timezone suffix', () => {
  assert.equal(query.parseTimeInput('2026-11-13T10:00:00Z').toISOString(), '2026-11-13T10:00:00.000Z');
  assert.equal(query.parseTimeInput('2026-11-13T10:00:00+08:00').toISOString(), '2026-11-13T02:00:00.000Z');
});

test('parseTimeInput accepts compact form', () => {
  assert.equal(query.parseTimeInput('20261113 1000').toISOString(), '2026-11-13T02:00:00.000Z');
  assert.equal(query.parseTimeInput('202611131000').toISOString(), '2026-11-13T02:00:00.000Z');
});

test('parseTimeInput returns null for junk', () => {
  assert.equal(query.parseTimeInput('not-a-time'), null);
  assert.equal(query.parseTimeInput(''), null);
});

test('buildRunsFilter uses bare property names (ARM prefix is rejected by the API)', () => {
  const f = query.buildRunsFilter({ status: 'Failed', from: '2026-11-13 10:00' });
  assert.match(f, /^status eq 'Failed' and startTime ge /);
  assert.ok(!f.includes('properties/'), 'must not use the properties/ prefix');
  assert.ok(!/startTime ge '"/.test(f), 'date literals must be unquoted');
});

test('buildRunsFilter returns null when nothing to filter on', () => {
  assert.equal(query.buildRunsFilter({}), null);
  assert.equal(query.buildRunsFilter({ status: null, from: null }), null);
});

test('filterRuns applies status + time window', () => {
  const runs = [
    makeRun('r1', { status: 'Failed', startTime: '2026-11-01T00:00:00Z' }),
    makeRun('r2', { status: 'Succeeded', startTime: '2026-11-02T00:00:00Z' }),
    makeRun('r3', { status: 'Failed', startTime: '2026-11-05T00:00:00Z' }),
  ];
  const failed = query.filterRuns(runs, { status: 'Failed' });
  assert.deepEqual(failed.map((r) => r.name), ['r1', 'r3']);

  const windowed = query.filterRuns(runs, { from: '2026-11-02 00:00', to: '2026-11-04 00:00' });
  assert.deepEqual(windowed.map((r) => r.name), ['r2']);
});

test('fetchRunsInWindow keeps the newest N and sorts descending', async () => {
  const runs = Array.from({ length: 5 }, (_, i) => makeRun(`r${i}`, {
    startTime: `2026-11-0${i + 1}T00:00:00Z`,
  }));
  const api = createMockApi({ runs });
  const { runs: got } = await query.fetchRunsInWindow(api, { flowId: 'f', top: 2, orderBy: 'desc' });
  assert.deepEqual(got.map((r) => r.name), ['r4', 'r3']);
});

test('fetchRunsInWindow asc mode keeps the oldest N', async () => {
  const runs = Array.from({ length: 5 }, (_, i) => makeRun(`r${i}`, {
    startTime: `2026-11-0${i + 1}T00:00:00Z`,
  }));
  const api = createMockApi({ runs });
  const { runs: got } = await query.fetchRunsInWindow(api, { flowId: 'f', top: 2, orderBy: 'asc' });
  assert.deepEqual(got.map((r) => r.name), ['r0', 'r1']);
});

test('listRunsInWindow returns every run in the time window without reading payloads', async () => {
  const runs = [
    makeRun('r1', { startTime: '2026-11-01T00:00:00Z' }),
    makeRun('r2', { startTime: '2026-11-01T01:00:00Z' }),
    makeRun('r3', { startTime: '2026-11-02T00:00:00Z' }),
  ];
  const api = createMockApi({ runs });
  const r = await query.listRunsInWindow(api, {
    flowId: 'f', from: '2026-11-01 00:00', to: '2026-11-01 23:59', orderBy: 'desc',
  });
  assert.deepEqual(r.matched.map((m) => m.runId), ['r2', 'r1']);
  // 关键：不走载荷 —— 这是"只要某个时间点日志"能快的原因
  assert.equal(api.calls.getTriggerPayload, 0);
  assert.equal(api.calls.getActions, 0);
  assert.equal(api.calls.getActionPayload, 0);
  // runSummary 足够拼出日志深链
  assert.equal(r.matched[0].startTime, '2026-11-01T01:00:00Z');
});

test('findRunsByTriggerValues requires ALL values (AND) in the trigger payload', async () => {
  const runs = [makeRun('r1'), makeRun('r2')];
  const api = createMockApi({
    runs,
    triggerPayloads: {
      r1: { inputs: { schema: { properties: { text: { title: 'TableName' } } } }, outputs: { body: { text: 'account', text_1: 'guid-1' } } },
      r2: { outputs: { body: { text: 'account', text_1: 'guid-2' } } },
    },
  });
  const r = await query.findRunsByTriggerValues(api, { flowId: 'f', values: ['account', 'guid-1'] });
  assert.equal(r.matched.length, 1);
  assert.equal(r.matched[0].runId, 'r1');
  // schema titles replace internal keys (text -> TableName)
  assert.equal(r.matched[0].triggerInputs.TableName, 'account');
});

test('findRunsByActionText only scans actions, not the trigger payload', async () => {
  const runs = [makeRun('r1')];
  const api = createMockApi({
    runs,
    triggerPayloads: { r1: { outputs: { body: { id: 'GUID-TRIGGER' } } } },
    actions: { r1: [{ name: 'List_rows', properties: { status: 'Succeeded' } }] },
    actionPayloads: { r1: { List_rows: { inputs: { filter: 'nothing' } } } },
  });
  const r = await query.findRunsByActionText(api, { flowId: 'f', text: 'guid-trigger' });
  assert.equal(r.matched.length, 0, 'trigger payload hits must not count in action mode');
  assert.equal(api.calls.getTriggerPayload, 0, 'action mode must not fetch trigger payloads');
});

test('scanRunActions returns hit action payloads', async () => {
  const api = createMockApi({
    runs: [makeRun('r1')],
    actions: { r1: [{ name: 'Update_row', properties: { status: 'Failed' } }] },
    actionPayloads: { r1: { Update_row: { inputs: { recordId: 'ABC' }, outputs: { ok: false } } } },
  });
  const hits = await query.scanRunActions(api, { flowId: 'f', runName: 'r1', text: 'abc' });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, 'Update_row');
  assert.equal(hits[0].status, 'Failed');
});
