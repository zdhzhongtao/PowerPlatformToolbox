'use strict';

/**
 * capabilities.test.js — capability discovery must be explicit: a missing tool
 * becomes UNSUPPORTED later, never a silent "no differences".
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { resolveCapabilities, extractArgs, describeTools, PATTERNS } = require('../src/capabilities');
const errors = require('../src/errors');

function tool(name, props = {}) {
  return { name, description: `${name} tool`, inputSchema: { type: 'object', properties: props } };
}

test('按名称模式解析出两个能力', () => {
  const tools = [tool('list_tables'), tool('describe_table', { tableName: { type: 'string' } })];
  const caps = resolveCapabilities(tools);
  assert.equal(caps.listTables.name, 'list_tables');
  assert.equal(caps.describeTable.name, 'describe_table');
  assert.deepEqual(caps.missing, []);
});

test('兼容命名变体：get_tables / entity_metadata', () => {
  assert.equal(resolveCapabilities([tool('get_tables')]).listTables.name, 'get_tables');
  assert.equal(resolveCapabilities([tool('entity_metadata')]).describeTable.name, 'entity_metadata');
});

test('缺失能力记入 missing，而不是假装存在', () => {
  const caps = resolveCapabilities([tool('query_records')]);
  assert.equal(caps.listTables, null);
  assert.equal(caps.describeTable, null);
  assert.deepEqual(caps.missing, ['listTables', 'describeTable']);
});

test('config.mcp.toolMap 显式固定工具名，缺失时给出原因', () => {
  const pinned = resolveCapabilities([tool('my_list')], { listTables: 'my_list' });
  assert.equal(pinned.listTables.name, 'my_list');

  const broken = resolveCapabilities([tool('my_list')], { listTables: 'not_there' });
  assert.equal(broken.listTables, null);
  assert.ok(broken.missing.some((m) => /config 指定 "not_there"/.test(m)));
});

test('参数名映射支持 tableName / entity / logicalName 等写法', () => {
  assert.equal(extractArgs(tool('describe_table', { tableName: {} })).table, 'tableName');
  assert.equal(extractArgs(tool('describe_table', { entity: {} })).table, 'entity');
  assert.equal(extractArgs(tool('describe_table', { logical_name: {} })).table, 'logical_name');
  assert.equal(extractArgs(tool('describe_table', { other: {} })).table, null);
});

test('describeTools 截断长描述并列出参数', () => {
  const listed = describeTools([{ name: 'x', description: 'line1\nline2', inputSchema: { properties: { a: {}, b: {} } } }]);
  assert.equal(listed[0].description, 'line1');
  assert.deepEqual(listed[0].args, ['a', 'b']);
});

test('每个能力至少有一条模式', () => {
  for (const key of Object.keys(PATTERNS)) assert.ok(PATTERNS[key].length > 0, key);
});

test('errors.classify 区分认证 / 权限 / 网络 / 服务端', () => {
  assert.equal(errors.classify(new Error('AADSTS700082: refresh token expired')), 'auth');
  assert.equal(errors.classify(new Error('403 Forbidden: insufficient privilege')), 'permission');
  assert.equal(errors.classify(new Error('getaddrinfo ENOTFOUND org.crm.dynamics.com')), 'network');
  assert.equal(errors.classify(new Error('404 not found')), 'not_found');
  assert.equal(errors.classify(new Error('500 internal server error')), 'server');
  assert.equal(errors.classify(new Error('MCP 未提供「列出表」能力')), 'unsupported');
  assert.equal(errors.classify(new Error('config.json 校验失败')), 'config');
  assert.equal(errors.classify(new Error('随便什么错')), 'unknown');
});

test('errors.describe 附带可执行提示', () => {
  const text = errors.describe(new Error('AADSTS700082'));
  assert.match(text, /^\[auth\]/);
  assert.match(text, /提示: 需要重新登录/);
});
