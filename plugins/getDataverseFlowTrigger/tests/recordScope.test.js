'use strict';

/**
 * Tests for the unified record-id search semantics.
 *
 * The point of these tests: `--record-id` used to scan actions only, the
 * server's `matchType: 'recordId'` used to scan the trigger only. Both now go
 * through one implementation with an explicit scope, and the difference
 * between trigger / action / both must be observable and stable.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const query = require('../src/query');
const { normalizeRecordSpec } = require('../src/flowDebugger');
const { createMockApi, makeRun } = require('./helpers/mockApi');

const GUID = '0b6c4f9e-1111-4222-8333-444455556666';

function fixture() {
  return createMockApi({
    runs: [makeRun('run-trigger'), makeRun('run-action'), makeRun('run-none')],
    triggerPayloads: {
      'run-trigger': { outputs: { body: { recordId: GUID } } },
      'run-action': { outputs: { body: { other: 'x' } } },
      'run-none': { outputs: { body: { other: 'y' } } },
    },
    actions: {
      'run-trigger': [{ name: 'A1', properties: { status: 'Succeeded' } }],
      'run-action': [{ name: 'List_rows', properties: { status: 'Succeeded' } }],
      'run-none': [{ name: 'List_rows', properties: { status: 'Succeeded' } }],
    },
    actionPayloads: {
      'run-trigger': { A1: { inputs: { note: 'no id here' } } },
      'run-action': { List_rows: { inputs: { filter: `_id eq ${GUID.toUpperCase()}` } } },
      'run-none': { List_rows: { inputs: { filter: 'other' } } },
    },
  });
}

test('scope=trigger matches only the trigger payload', async () => {
  const api = fixture();
  const r = await query.findRunsByRecordId(api, { flowId: 'f', recordId: GUID, scope: 'trigger' });
  assert.deepEqual(r.matched.map((m) => m.runId), ['run-trigger']);
  assert.deepEqual(r.matched[0].matchSource, ['trigger']);
});

test('scope=action matches only action payloads and ignores the trigger', async () => {
  const api = fixture();
  const r = await query.findRunsByRecordId(api, { flowId: 'f', recordId: GUID, scope: 'action' });
  assert.deepEqual(r.matched.map((m) => m.runId), ['run-action']);
  assert.deepEqual(r.matched[0].matchSource, ['action']);
  assert.equal(api.calls.getTriggerPayload, 0, 'action scope must not fetch trigger payloads');
});

test('scope=both returns the union of trigger and action hits', async () => {
  const api = fixture();
  const r = await query.findRunsByRecordId(api, { flowId: 'f', recordId: GUID, scope: 'both' });
  assert.deepEqual(r.matched.map((m) => m.runId).sort(), ['run-action', 'run-trigger']);
});

test('scope=both short-circuits the action scan when the trigger already matched', async () => {
  const api = fixture();
  await query.findRunsByRecordId(api, { flowId: 'f', recordId: GUID, scope: 'both' });
  // only the two non-trigger-matching runs need an action scan
  assert.equal(api.calls.getActions, 2);
});

test('deepBoth forces the action scan even after a trigger match', async () => {
  const api = fixture();
  await query.findRunsByRecordId(api, { flowId: 'f', recordId: GUID, scope: 'both', deepBoth: true });
  assert.equal(api.calls.getActions, 3);
});

test('an unknown scope is rejected instead of silently degrading', async () => {
  const api = fixture();
  await assert.rejects(
    () => query.findRunsByRecordId(api, { flowId: 'f', recordId: GUID, scope: 'triggerr' }),
    /unknown scope/
  );
});

test('a missing recordId is rejected', async () => {
  await assert.rejects(() => query.findRunsByRecordId(createMockApi(), { flowId: 'f' }), /recordId is required/);
});

test('normalizeRecordSpec: string record id defaults to the both scope', () => {
  assert.deepEqual(normalizeRecordSpec({ recordId: GUID }), { value: GUID, scope: 'both' });
});

test('normalizeRecordSpec: explicit object scope wins', () => {
  assert.deepEqual(
    normalizeRecordSpec({ recordId: { value: GUID, scope: 'action' } }),
    { value: GUID, scope: 'action' }
  );
});

test('normalizeRecordSpec: recordScope option applies to a bare string', () => {
  assert.deepEqual(
    normalizeRecordSpec({ recordId: GUID, recordScope: 'trigger' }),
    { value: GUID, scope: 'trigger' }
  );
});

test('normalizeRecordSpec: legacy trigger.recordId stays trigger-only', () => {
  assert.deepEqual(
    normalizeRecordSpec({ trigger: { recordId: GUID } }),
    { value: GUID, scope: 'trigger' }
  );
});

test('normalizeRecordSpec: no record id -> null', () => {
  assert.equal(normalizeRecordSpec({}), null);
  assert.equal(normalizeRecordSpec({ trigger: { values: ['x'] } }), null);
});
