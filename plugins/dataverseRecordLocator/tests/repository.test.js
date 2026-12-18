'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { DataverseRepository, normalizeColumn } = require('../src/dataverseRepository');
const { DEFAULT_TOOLS, shapes } = require('./helpers/fakeMcpServer');

const GUID = '0b6c4f9e-1111-4222-8333-444455556666';

const CFG = {
  dataverse: { environmentUrl: 'https://org.crm.dynamics.com', mcpEndpoint: 'https://org.crm.dynamics.com/api/mcp' },
  query: { maxTop: 50, maxFields: 30, defaultFields: ['fep_code'] },
  mcp: { toolMap: {} },
};

function fakeClient({ tools = DEFAULT_TOOLS, handlers = {} } = {}) {
  return {
    calls: [],
    async listTools() { return tools; },
    async callTool(name, args) {
      this.calls.push({ name, args });
      const h = handlers[name];
      if (!h) return shapes.emptyValue();
      return typeof h === 'function' ? h(args) : h;
    },
  };
}

function repoWith(handlers, opts = {}) {
  const client = fakeClient({ handlers, ...opts });
  return { repo: new DataverseRepository({ cfg: { ...CFG, ...(opts.cfg || {}) }, client }), client };
}

test('query builds schema-driven tool arguments', async () => {
  const { repo, client } = repoWith({
    query_records: shapes.valueWrapper([{ fep_eventlogid: GUID, fep_code: 'X' }]),
  });
  const res = await repo.query({ table: 'fep_eventlog', fields: ['fep_code'], top: 5, orderBy: 'modifiedon desc', conditions: { statecode: 0 } });
  assert.equal(res.count, 1);
  // validateFields() may issue a describe_table call first; the query itself is
  // always the last call.
  const call = client.calls.find((c) => c.name === 'query_records');
  assert.equal(call.name, 'query_records');
  assert.equal(call.args.tableName, 'fep_eventlog');
  assert.equal(call.args.odataFilter, 'statecode eq 0');
  assert.deepEqual(call.args.select, ['fep_code'], 'array-typed schema keeps an array');
  assert.equal(call.args.top, 5);
  assert.equal(call.args.orderBy, 'modifiedon desc');
});

test('select is joined when the schema declares a string', async () => {
  const tools = [{
    name: 'query_records',
    inputSchema: { type: 'object', properties: { tableName: { type: 'string' }, select: { type: 'string' } } },
  }];
  const client = fakeClient({ tools, handlers: { query_records: shapes.valueWrapper([]) } });
  const repo = new DataverseRepository({ cfg: CFG, client });
  await repo.query({ table: 'fep_eventlog', fields: ['a', 'b'] });
  assert.equal(client.calls[0].args.select, 'a,b');
});

test('getById turns the GUID into an exact primary-key filter and top=2', async () => {
  const { repo, client } = repoWith({ query_records: shapes.valueWrapper([{ fep_eventlogid: GUID }]) });
  const res = await repo.getById('fep_eventlog', GUID, ['fep_code']);
  assert.equal(res.count, 1);
  const call = client.calls.find((c) => c.name === 'query_records');
  assert.equal(call.args.odataFilter, `fep_eventlogid eq ${GUID}`);
  assert.equal(call.args.top, 2);
});

test('getById reports NOT_FOUND when nothing comes back', async () => {
  const { repo } = repoWith({ query_records: shapes.emptyValue() });
  await assert.rejects(() => repo.getById('fep_eventlog', GUID), (e) => e.kind === 'NOT_FOUND');
});

test('getById treats more than one row as an anomaly', async () => {
  const { repo } = repoWith({ query_records: shapes.valueWrapper([{ fep_eventlogid: GUID }, { fep_eventlogid: GUID }]) });
  await assert.rejects(() => repo.getById('fep_eventlog', GUID), (e) => e.kind === 'MULTIPLE_MATCHES');
});

test('findOne refuses to guess between multiple matches', async () => {
  const { repo } = repoWith({ query_records: shapes.valueWrapper([{ id: 'a' }, { id: 'b' }]) });
  await assert.rejects(() => repo.findOne({ table: 'fep_eventlog', conditions: { statecode: 0 } }), /多条记录/);
});

test('findOne reports NOT_FOUND for zero matches', async () => {
  const { repo } = repoWith({ query_records: shapes.emptyValue() });
  await assert.rejects(() => repo.findOne({ table: 'fep_eventlog', conditions: { statecode: 0 } }), /没有匹配记录/);
});

test('a missing capability raises UNSUPPORTED with the real catalogue', async () => {
  const client = fakeClient({ tools: [{ name: 'something_else', inputSchema: { properties: {} } }] });
  const repo = new DataverseRepository({ cfg: CFG, client });
  await assert.rejects(
    () => repo.query({ table: 'fep_eventlog' }),
    (e) => e.kind === 'UNSUPPORTED' && /something_else/.test(JSON.stringify(e.detail))
  );
});

test('listTables extracts logical names', async () => {
  const { repo } = repoWith({
    list_tables: shapes.valueWrapper([{ logicalName: 'account' }, { logicalName: 'fep_eventlog' }]),
  });
  const res = await repo.listTables();
  assert.deepEqual(res.tables, ['account', 'fep_eventlog']);
});

test('describeTable normalises column metadata', async () => {
  const { repo } = repoWith({
    describe_table: shapes.valueWrapper([{
      logicalName: 'fep_code',
      schemaName: 'fep_Code',
      attributeType: 'String',
      requiredLevel: 'ApplicationRequired',
      maxLength: 100,
    }]),
  });
  const res = await repo.describeTable('fep_eventlog');
  assert.equal(res.columns.length, 1);
  assert.equal(res.columns[0].logicalName, 'fep_code');
  assert.equal(res.columns[0].type, 'String');
  assert.equal(res.columns[0].maxLength, 100);
});

test('an empty query result is flagged instead of throwing', async () => {
  const { repo } = repoWith({ query_records: shapes.emptyValue() });
  const res = await repo.query({ table: 'fep_eventlog', conditions: { statecode: 0 } });
  assert.equal(res.count, 0);
  assert.equal(res.empty, true);
});

test('invalid input is rejected before any MCP call happens', async () => {
  const { repo, client } = repoWith({});
  await assert.rejects(() => repo.query({ table: 'Bad Name' }), /表逻辑名不合法/);
  assert.equal(client.calls.length, 0, 'validation must short-circuit the network call');
});

test('normalizeColumn tolerates properties-nested metadata', () => {
  const col = normalizeColumn({ properties: { logicalName: 'x', attributeType: 'Picklist' } });
  assert.equal(col.logicalName, 'x');
  assert.equal(col.type, 'Picklist');
});
