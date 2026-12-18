'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { resolveCapabilities, extractArgs, describeTools } = require('../src/capabilities');
const { DEFAULT_TOOLS } = require('./helpers/fakeMcpServer');

test('resolves the three capabilities from a typical tool catalogue', () => {
  const caps = resolveCapabilities(DEFAULT_TOOLS);
  assert.equal(caps.listTables.name, 'list_tables');
  assert.equal(caps.describeTable.name, 'describe_table');
  assert.equal(caps.queryRecords.name, 'query_records');
  assert.deepEqual(caps.missing, []);
});

test('maps schema properties onto abstract argument names', () => {
  const caps = resolveCapabilities(DEFAULT_TOOLS);
  const args = caps.args.queryRecords;
  assert.equal(args.table, 'tableName');
  assert.equal(args.filter, 'odataFilter');
  assert.equal(args.select, 'select');
  assert.equal(args.top, 'top');
  assert.equal(args.orderBy, 'orderBy');
  assert.equal(args.id, null, 'no id argument is advertised, so none is invented');
});

test('accepts alternate naming styles', () => {
  const tools = [
    { name: 'get_entity_list', description: '', inputSchema: { type: 'object', properties: {} } },
    { name: 'entity_metadata', description: '', inputSchema: { type: 'object', properties: { entityName: { type: 'string' } } } },
    { name: 'search', description: '', inputSchema: { type: 'object', properties: { entity: { type: 'string' }, where: { type: 'string' }, limit: { type: 'number' } } } },
  ];
  const caps = resolveCapabilities(tools);
  assert.equal(caps.listTables.name, 'get_entity_list');
  assert.equal(caps.describeTable.name, 'entity_metadata');
  assert.equal(caps.queryRecords.name, 'search');
  assert.equal(caps.args.queryRecords.table, 'entity');
  assert.equal(caps.args.queryRecords.filter, 'where');
  assert.equal(caps.args.queryRecords.top, 'limit');
});

test('an unknown catalogue yields no capabilities and a full missing list', () => {
  const caps = resolveCapabilities([{ name: 'do_something_else', inputSchema: { properties: {} } }]);
  assert.equal(caps.listTables, null);
  assert.equal(caps.queryRecords, null);
  assert.deepEqual(caps.missing.sort(), ['describeTable', 'listTables', 'queryRecords']);
});

test('config toolMap pins an exact tool name', () => {
  const tools = [
    { name: 'read_dv', description: '', inputSchema: { type: 'object', properties: { tableName: { type: 'string' } } } },
  ];
  const caps = resolveCapabilities(tools, { queryRecords: 'read_dv' });
  assert.equal(caps.queryRecords.name, 'read_dv');
  assert.equal(caps.args.queryRecords.table, 'tableName');
});

test('a pinned tool that does not exist is reported, not silently ignored', () => {
  const caps = resolveCapabilities(DEFAULT_TOOLS, { queryRecords: 'ghost_tool' });
  assert.equal(caps.queryRecords, null);
  assert.equal(caps.missing.length, 1);
  assert.match(caps.missing[0], /ghost_tool/);
});

test('a tool without inputSchema does not crash resolution', () => {
  const caps = resolveCapabilities([{ name: 'query_records' }]);
  assert.equal(caps.queryRecords.name, 'query_records');
  assert.deepEqual(caps.args.queryRecords.allProps, {});
});

test('describeTools reports name/args and capability hints', () => {
  const d = describeTools(DEFAULT_TOOLS);
  assert.equal(d.length, 3);
  const q = d.find((t) => t.name === 'query_records');
  assert.deepEqual(q.args.sort(), ['odataFilter', 'orderBy', 'select', 'tableName', 'top']);
  assert.equal(q.capabilityHints.table, 'tableName');
});

test('extractArgs marks required fields', () => {
  const args = extractArgs(DEFAULT_TOOLS[2]);
  assert.ok(args.required.has('tableName'));
  assert.ok(!args.required.has('top'));
});
