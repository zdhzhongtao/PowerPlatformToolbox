'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const failures = require('../src/failures');
const { createMockApi, makeRun, makeAction } = require('./helpers/mockApi');

test('extractErrorCode prefers the connector error code over the engine code', () => {
  const action = { name: 'A', properties: { code: 'ActionFailed' } };
  const outputs = { body: { error: { code: '0x80040265' } } };
  assert.equal(failures.extractErrorCode(action, outputs), '0x80040265');
});

test('extractErrorCode falls back to the engine code', () => {
  const action = { name: 'A', properties: { code: 'ActionFailed' } };
  assert.equal(failures.extractErrorCode(action, null), 'ActionFailed');
});

test('extractErrorCode returns null when nothing is available', () => {
  assert.equal(failures.extractErrorCode({ name: 'A', properties: {} }, { body: {} }), null);
});

test('extractErrorMessage reads nested connector errors', () => {
  const outputs = { body: { error: { message: 'Record not found' } } };
  assert.equal(failures.extractErrorMessage({ properties: {} }, outputs), 'Record not found');
});

test('normalizeMessage collapses GUIDs, timestamps and long numbers but keeps wording', () => {
  const a = failures.normalizeMessage('Record 0b6c4f9e-1111-4222-8333-444455556666 was not found at 2026-11-13T02:00:00Z, batch 1234567890');
  const b = failures.normalizeMessage('Record 11111111-2222-3333-4444-555555555555 was not found at 2026-11-14T09:30:00Z, batch 9876543210');
  assert.equal(a, b);
  assert.match(a, /Record <guid> was not found/);
  assert.match(a, /<time>/);
  assert.match(a, /<num>/);
});

test('normalizeMessage leaves distinct wording distinct', () => {
  assert.notEqual(
    failures.normalizeMessage('Record not found'),
    failures.normalizeMessage('Permission denied')
  );
});

test('normalizeMessage collapses Power Automate request tracking ids', () => {
  // Real shape observed in a CN environment: digits + CU + digits, different
  // on every attempt — must not split one error into one cluster per run.
  const a = failures.normalizeMessage("The server did not receive a response from an upstream server. Request tracking id '08584070840623138762527558833CU19'.");
  const b = failures.normalizeMessage("The server did not receive a response from an upstream server. Request tracking id '08584070824534509717646116374CU12'.");
  assert.equal(a, b);
  assert.match(a, /<trackingid>/);
});

test('normalizeMessage truncates very long messages', () => {
  const long = 'x'.repeat(500);
  const n = failures.normalizeMessage(long);
  assert.ok(n.length <= 241, `expected <= 241 chars, got ${n.length}`);
});

test('buildRunFailure produces one entry per failed action', () => {
  const run = makeRun('r1', { status: 'Failed', startTime: '2026-11-01T00:00:00Z' });
  const actions = [makeAction('A1', 'Failed'), makeAction('A2', 'Failed')];
  const payloads = new Map([
    ['A1', { outputs: { body: { error: { code: 'E1', message: 'boom one' } } } }],
    ['A2', { outputs: { body: { error: { code: 'E2', message: 'boom two' } } } }],
  ]);
  const entries = failures.buildRunFailure(run, actions, payloads);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries.map((e) => e.errorCode), ['E1', 'E2']);
  assert.equal(entries[0].runId, 'r1');
  assert.equal(entries[0].runStatus, 'Failed');
});

test('buildRunFailure falls back to run-level info when no action failed', () => {
  const run = makeRun('r1', { status: 'Failed', error: { code: 'TriggerFailure', message: 'trigger blew up' } });
  const entries = failures.buildRunFailure(run, [], new Map());
  assert.equal(entries.length, 1);
  assert.equal(entries[0].actionName, '(run level)');
  assert.equal(entries[0].errorCode, 'TriggerFailure');
  assert.match(entries[0].errorMessage, /trigger blew up/);
});

test('clusterFailures groups identical errors and counts occurrences', () => {
  const mk = (runId, startTime, code = 'E1', msg = 'same error') => ({
    runId, startTime, actionName: 'List_rows', errorCode: code, errorMessage: msg,
    normalizedMessage: failures.normalizeMessage(msg),
  });
  const clusters = failures.clusterFailures([
    mk('r1', '2026-11-01T00:00:00Z'),
    mk('r2', '2026-11-03T00:00:00Z'),
    mk('r3', '2026-11-02T00:00:00Z', 'E2', 'other error'),
  ]);
  assert.equal(clusters.length, 2);
  assert.equal(clusters[0].count, 2);
  assert.equal(clusters[0].errorCode, 'E1');
  assert.equal(clusters[0].firstOccurred, '2026-11-01T00:00:00Z');
  assert.equal(clusters[0].lastOccurred, '2026-11-03T00:00:00Z');
  assert.deepEqual(clusters[0].runIds.map((r) => r.runId), ['r2', 'r1']);
});

test('clusterFailures never merges different error codes with identical messages', () => {
  const clusters = failures.clusterFailures([
    { runId: 'r1', startTime: '2026-11-01T00:00:00Z', actionName: 'A', errorCode: 'E1', errorMessage: 'same', normalizedMessage: 'same' },
    { runId: 'r2', startTime: '2026-11-01T00:00:00Z', actionName: 'A', errorCode: 'E2', errorMessage: 'same', normalizedMessage: 'same' },
  ]);
  assert.equal(clusters.length, 2);
});

test('clusterFailures deduplicates run ids inside one cluster', () => {
  const clusters = failures.clusterFailures([
    { runId: 'r1', startTime: '2026-11-01T00:00:00Z', actionName: 'A', errorCode: 'E1', errorMessage: 'x', normalizedMessage: 'x' },
    { runId: 'r1', startTime: '2026-11-01T00:00:00Z', actionName: 'A', errorCode: 'E1', errorMessage: 'x', normalizedMessage: 'x' },
  ]);
  assert.equal(clusters[0].count, 2);
  assert.equal(clusters[0].runIds.length, 1);
});

test('collectFailures scans failed actions only and clusters them', async () => {
  const api = createMockApi({
    runs: [makeRun('r1', { status: 'Failed', startTime: '2026-11-01T00:00:00Z' }),
      makeRun('r2', { status: 'Failed', startTime: '2026-11-02T00:00:00Z' })],
    actions: {
      r1: [makeAction('List_rows', 'Failed'), makeAction('Compose', 'Succeeded')],
      r2: [makeAction('List_rows', 'Failed')],
    },
    actionPayloads: {
      r1: { List_rows: { outputs: { body: { error: { code: 'E1', message: 'boom' } } } } },
      r2: { List_rows: { outputs: { body: { error: { code: 'E1', message: 'boom' } } } } },
    },
  });
  const summary = await failures.collectFailures(api, { flowId: 'f', status: 'Failed' });
  assert.equal(summary.scanned, 2);
  assert.equal(summary.failedRuns, 2);
  assert.equal(summary.clusters.length, 1);
  assert.equal(summary.clusters[0].count, 2);
  assert.equal(summary.clusters[0].actionName, 'List_rows');
  // only the failed action payload is fetched, not the succeeded one
  assert.equal(api.calls.getActionPayload, 2);
});

test('collectFailures returns an empty summary when nothing failed', async () => {
  const api = createMockApi({ runs: [] });
  const summary = await failures.collectFailures(api, { flowId: 'f' });
  assert.deepEqual(summary.clusters, []);
  assert.equal(summary.scanned, 0);
});
