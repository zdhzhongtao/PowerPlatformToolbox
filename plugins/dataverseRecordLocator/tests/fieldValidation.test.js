'use strict';

/**
 * fieldValidation.test.js — pre-query field validation, ID-only queries, and
 * loopback port self-healing for the login callback.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');

const { DataverseRepository, editDistance } = require('../src/dataverseRepository');
const { DEFAULT_TOOLS, shapes } = require('./helpers/fakeMcpServer');
const auth = require('../src/auth');

const CFG = {
  dataverse: { environmentUrl: 'https://org.crm.dynamics.com', mcpEndpoint: 'https://org.crm.dynamics.com/api/mcp' },
  query: { maxTop: 50, maxFields: 30, defaultFields: [], validateFields: true, metadataTtlMs: 300000 },
  mcp: { toolMap: {} },
  auth: { redirectPort: 3462 },
};

const COLUMNS = [
  { logicalName: 'fep_eventlogid', attributeType: 'Uniqueidentifier', isPrimaryId: true },
  { logicalName: 'fep_code', attributeType: 'String', maxLength: 50 },
  { logicalName: 'fep_message', attributeType: 'String', maxLength: 2000 },
];

function makeClient({ columns = COLUMNS, records = [] } = {}) {
  return {
    calls: [],
    async listTools() { return DEFAULT_TOOLS; },
    async callTool(name, args) {
      this.calls.push({ name, args });
      if (name === 'describe_table') return shapes.valueWrapper(columns);
      if (name === 'query_records') return shapes.valueWrapper(records);
      return shapes.emptyValue();
    },
  };
}

function repo(client, cfgOverrides = {}) {
  return new DataverseRepository({ cfg: { ...CFG, query: { ...CFG.query, ...cfgOverrides } }, client });
}

test('a misspelled field is rejected before the query runs, with a suggestion', async () => {
  const client = makeClient();
  const r = repo(client);

  await assert.rejects(
    () => r.query({ table: 'fep_eventlog', fields: ['fep_cod'] }),
    (e) => {
      assert.equal(e.kind, 'BAD_REQUEST');
      assert.match(e.message, /fep_cod/);
      assert.match(e.message, /fep_code/, 'should suggest the near-matching column');
      return true;
    },
  );

  assert.equal(client.calls.filter((c) => c.name === 'query_records').length, 0,
    'an invalid field must not reach the query tool');
});

test('validation is skipped when the field list is empty', async () => {
  const client = makeClient({ records: [{ fep_eventlogid: 'x' }] });
  const r = repo(client);
  await r.query({ table: 'fep_eventlog' });
  assert.equal(client.calls.filter((c) => c.name === 'describe_table').length, 0);
});

test('validateFields:false disables the check', async () => {
  const client = makeClient();
  const r = repo(client, { validateFields: false });
  await r.query({ table: 'fep_eventlog', fields: ['nonexistent_field'] });
  assert.equal(client.calls.filter((c) => c.name === 'describe_table').length, 0);
  assert.equal(client.calls.filter((c) => c.name === 'query_records').length, 1);
});

test('unreadable metadata does not block the query', async () => {
  const client = {
    calls: [],
    async listTools() {
      // No describe tool at all → capability missing.
      return DEFAULT_TOOLS.filter((t) => t.name !== 'describe_table');
    },
    async callTool(name, args) {
      this.calls.push({ name, args });
      return shapes.valueWrapper([]);
    },
  };
  const r = repo(client);
  await r.query({ table: 'fep_eventlog', fields: ['whatever'] });
  assert.equal(client.calls.filter((c) => c.name === 'query_records').length, 1);
});

test('column metadata is cached across queries', async () => {
  const client = makeClient({ records: [{ fep_eventlogid: 'a' }] });
  const r = repo(client);
  await r.query({ table: 'fep_eventlog', fields: ['fep_code'] });
  await r.query({ table: 'fep_eventlog', fields: ['fep_message'] });
  assert.equal(client.calls.filter((c) => c.name === 'describe_table').length, 1,
    'describe should run once per table inside the TTL');
});

test('queryIds asks only for the primary key column', async () => {
  const client = makeClient({ records: [
    { fep_eventlogid: '11111111-1111-1111-1111-111111111111' },
    { fep_eventlogid: '22222222-2222-2222-2222-222222222222' },
  ] });
  const r = repo(client);
  const res = await r.queryIds({ table: 'fep_eventlog', top: 10 });

  assert.equal(res.count, 2);
  assert.deepEqual(res.ids, [
    '11111111-1111-1111-1111-111111111111',
    '22222222-2222-2222-2222-222222222222',
  ]);
  assert.equal(res.primaryKeyField, 'fep_eventlogid');
  assert.equal(res.payloadReduced, true);

  const call = client.calls.find((c) => c.name === 'query_records');
  assert.deepEqual(call.args.select, ['fep_eventlogid']);
});

test('queryIds degrades to full payload when the primary key is unknown', async () => {
  const client = makeClient({
    columns: [{ logicalName: 'fep_code', attributeType: 'String' }],
    records: [{ fep_eventlogid: 'abc' }],
  });
  const r = repo(client);
  const res = await r.queryIds({ table: 'fep_eventlog', top: 5 });

  assert.equal(res.primaryKeyField, null);
  assert.equal(res.payloadReduced, false);
  const call = client.calls.find((c) => c.name === 'query_records');
  // No $select at all means "all columns"; an empty array is never sent.
  assert.equal(call.args.select, undefined);
});

test('editDistance is bounded and correct for short typos', () => {
  assert.equal(editDistance('fep_code', 'fep_code'), 0);
  assert.equal(editDistance('fep_code', 'fep_cod'), 1);
  assert.equal(editDistance('fep_code', 'completely_different_column_name'), 99);
});

test('isPortFree reports a bound port as unavailable', async () => {
  const srv = net.createServer();
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;

  assert.equal(await auth.isPortFree(port), false);
  await new Promise((resolve) => srv.close(resolve));
  assert.equal(await auth.isPortFree(port), true);
});

test('pickRedirectPort skips a busy port instead of failing', async () => {
  const srv = net.createServer();
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const busy = srv.address().port;

  const picked = await auth.pickRedirectPort(busy, 4);
  assert.notEqual(picked, busy);
  assert.ok(picked > busy && picked <= busy + 3);

  await new Promise((resolve) => srv.close(resolve));
});
