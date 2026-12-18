'use strict';

/**
 * Local fake MCP server (Streamable HTTP, JSON-RPC 2.0) for the comparer tests.
 *
 * Deliberately vendored rather than imported from the locator: the three tools
 * must not share source. This one exposes only the two metadata tools the
 * comparer needs.
 */

const http = require('http');

const DEFAULT_TOOLS = [
  {
    name: 'list_tables',
    description: 'List Dataverse tables',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'describe_table',
    description: 'Describe a table',
    inputSchema: { type: 'object', properties: { tableName: { type: 'string' } }, required: ['tableName'] },
  },
];

/**
 * @param {object} opts
 *   mode        'json' | 'sse'
 *   tools       tool catalogue override
 *   tables      table rows returned by list_tables
 *   columns     { [tableName]: columnRows } for describe_table
 *   failTables  when true, list_tables returns an isError result
 *   failTableOn table name that makes describe_table fail
 */
function startFakeMcp({ mode = 'json', tools = DEFAULT_TOOLS, tables = [], columns = {}, failTables = false, failTableOn = null } = {}) {
  const state = { calls: [], toolsListCalls: 0 };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let msg = {};
      try { msg = raw ? JSON.parse(raw) : {}; } catch (e) { /* ignore */ }
      state.calls.push({ method: msg.method, params: msg.params });

      const send = (payload) => {
        if (payload == null) { res.writeHead(202); return res.end(); }
        if (mode === 'sse') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write('event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\n');
          res.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
          return res.end();
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(payload));
      };

      if (msg.method === 'initialize') {
        res.setHeader('mcp-session-id', 'sess-comparer');
        return send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'fake-dataverse-mcp', version: '0.0.1' },
          },
        });
      }
      if (msg.method === 'notifications/initialized') return send(null);
      if (msg.method === 'tools/list') {
        state.toolsListCalls += 1;
        return send({ jsonrpc: '2.0', id: msg.id, result: { tools } });
      }
      if (msg.method === 'tools/call') {
        const name = (msg.params && msg.params.name) || '';
        const args = (msg.params && msg.params.arguments) || {};
        const asText = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj) }] });

        if (name === 'list_tables') {
          if (failTables) {
            return send({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: 'list_tables failed: 403 Forbidden' }] } });
          }
          return send({ jsonrpc: '2.0', id: msg.id, result: asText({ value: tables }) });
        }
        if (name === 'describe_table') {
          const table = String(args.tableName || args.table || '').toLowerCase();
          if (failTableOn && table === String(failTableOn).toLowerCase()) {
            return send({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: `describe_table failed for ${table}: timeout` }] } });
          }
          const rows = columns[table];
          if (!rows) {
            return send({ jsonrpc: '2.0', id: msg.id, result: asText({ value: [] }) });
          }
          return send({ jsonrpc: '2.0', id: msg.id, result: asText({ value: rows }) });
        }
        return send({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: `unknown tool: ${name}` }] } });
      }
      return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}/api/mcp`,
        state,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

module.exports = { startFakeMcp, DEFAULT_TOOLS };
