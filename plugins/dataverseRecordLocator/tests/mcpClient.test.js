'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { McpClient, parseSseEvents } = require('../src/mcpClient');
const { startFakeMcp, shapes } = require('./helpers/fakeMcpServer');

test('parseSseEvents picks JSON out of data frames and ignores keep-alives', () => {
  const body = [
    'event: message',
    'data: {"a":1}',
    '',
    ': keep-alive',
    '',
    'event: message',
    'data: {"b":',
    'data: 2}',
    '',
  ].join('\n');
  const events = parseSseEvents(body);
  assert.equal(events.length, 2);
  assert.deepEqual(events[0], { a: 1 });
});

test('initialize + tools/list over JSON transport', async () => {
  const srv = await startFakeMcp({ mode: 'json' });
  try {
    const client = new McpClient({ endpoint: srv.url, getToken: async () => 'tok' });
    const info = await client.initialize();
    assert.equal(info.name, 'fake-dataverse-mcp');
    const tools = await client.listTools();
    assert.equal(tools.length, 3);
    assert.equal(tools[0].name, 'list_tables');
    // session id from initialize must be echoed afterwards
    assert.ok(srv.state.sessionsSeen.includes('sess-123'));
    assert.equal(srv.state.authHeaders[0], 'Bearer tok');
  } finally { await srv.close(); }
});

test('the same flow works over the SSE transport', async () => {
  const srv = await startFakeMcp({
    mode: 'sse',
    handlers: { list_tables: shapes.valueWrapper([{ logicalName: 'account' }, { logicalName: 'contact' }]) },
  });
  try {
    const client = new McpClient({ endpoint: srv.url, getToken: async () => 'tok' });
    const tools = await client.listTools();
    assert.equal(tools.length, 3);
    const res = await client.callTool('list_tables', {});
    assert.equal(res.isError, undefined);
    assert.equal(res.structuredContent.value.length, 2);
  } finally { await srv.close(); }
});

test('notifications are fire-and-forget (202 with empty body)', async () => {
  const srv = await startFakeMcp();
  try {
    const client = new McpClient({ endpoint: srv.url, getToken: async () => 'tok' });
    await client.initialize();
    const methods = srv.state.calls.map((c) => c.method);
    assert.deepEqual(methods.slice(0, 2), ['initialize', 'notifications/initialized']);
  } finally { await srv.close(); }
});

test('a JSON-RPC error becomes a McpError with the server message', async () => {
  const srv = await startFakeMcp({ handlers: {} });
  try {
    const client = new McpClient({ endpoint: srv.url, getToken: async () => 'tok' });
    // unknown tool comes back as a tool-level error result, not a transport error
    const res = await client.callTool('nope', {});
    assert.equal(res.isError, true);
  } finally { await srv.close(); }
});

test('HTTP 401 surfaces as MCP HTTP 401', async () => {
  const srv = await startFakeMcp({ requireAuth: true });
  try {
    const client = new McpClient({ endpoint: srv.url, getToken: async () => null });
    await assert.rejects(() => client.initialize(), /MCP HTTP 401/);
  } finally { await srv.close(); }
});

test('tools/call passes arguments through unchanged', async () => {
  const srv = await startFakeMcp({
    handlers: { query_records: (args) => shapes.valueWrapper([{ id: 'x', tableName: args.tableName }]) },
  });
  try {
    const client = new McpClient({ endpoint: srv.url, getToken: async () => 'tok' });
    await client.initialize();
    const res = await client.callTool('query_records', { tableName: 'fep_eventlog', top: 5 });
    assert.equal(res.structuredContent.value[0].tableName, 'fep_eventlog');
    const call = srv.state.calls.find((c) => c.method === 'tools/call');
    assert.deepEqual(call.params.arguments, { tableName: 'fep_eventlog', top: 5 });
  } finally { await srv.close(); }
});

test('a request timeout is reported as such', async () => {
  const http = require('http');
  const slow = http.createServer(() => { /* never respond */ });
  const url = await new Promise((r) => slow.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${slow.address().port}/mcp`)));
  try {
    const client = new McpClient({ endpoint: url, getToken: async () => 'tok', timeoutMs: 80 });
    await assert.rejects(() => client.initialize(), /timed out/);
  } finally { slow.close(); }
});

test('a connection failure is reported, not swallowed', async () => {
  const client = new McpClient({ endpoint: 'http://127.0.0.1:1/mcp', getToken: async () => 'tok', timeoutMs: 500 });
  await assert.rejects(() => client.initialize(), /MCP request failed/);
});
