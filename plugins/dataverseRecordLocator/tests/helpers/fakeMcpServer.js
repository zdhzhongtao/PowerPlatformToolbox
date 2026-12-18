'use strict';

/**
 * In-process fake MCP server (Streamable HTTP) used by the transport tests.
 * It implements just enough of the protocol: initialize (with session header),
 * notifications/initialized, tools/list, tools/call.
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
  {
    name: 'query_records',
    description: 'Query records',
    inputSchema: {
      type: 'object',
      properties: {
        tableName: { type: 'string' },
        odataFilter: { type: 'string' },
        select: { type: 'array' },
        top: { type: 'number' },
        orderBy: { type: 'string' },
      },
      required: ['tableName'],
    },
  },
];

function startFakeMcp({ mode = 'json', tools = DEFAULT_TOOLS, handlers = {}, requireAuth = false } = {}) {
  const state = { calls: [], sessionIssued: false, sessionsSeen: [], authHeaders: [] };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let msg = {};
      try { msg = raw ? JSON.parse(raw) : {}; } catch (e) { /* ignore */ }
      state.calls.push({ method: msg.method, params: msg.params, id: msg.id });
      state.authHeaders.push(req.headers.authorization || null);
      if (req.headers['mcp-session-id']) state.sessionsSeen.push(req.headers['mcp-session-id']);

      const authHeader = req.headers.authorization;
      if (requireAuth && (!authHeader || authHeader === 'Bearer null')) {
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        return res.end('Authorization header is missing.');
      }

      const send = (payload, status = 200) => {
        if (payload == null) { res.writeHead(202); return res.end(); }
        if (mode === 'sse') {
          res.writeHead(status, { 'Content-Type': 'text/event-stream' });
          // an unrelated event first, to prove the client filters by id
          res.write('event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\n');
          res.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
          return res.end();
        }
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      };

      if (msg.method === 'initialize') {
        state.sessionIssued = true;
        res.setHeader('mcp-session-id', 'sess-123');
        return send({
          jsonrpc: '2.0', id: msg.id,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'fake-dataverse-mcp', version: '0.0.1' },
          },
        });
      }
      if (msg.method === 'notifications/initialized') return send(null);
      if (msg.method === 'tools/list') return send({ jsonrpc: '2.0', id: msg.id, result: { tools } });
      if (msg.method === 'tools/call') {
        const name = msg.params && msg.params.name;
        const args = (msg.params && msg.params.arguments) || {};
        const handler = handlers[name];
        if (!handler) {
          return send({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: `unknown tool: ${name}` }] } });
        }
        const result = typeof handler === 'function' ? handler(args) : handler;
        return send({ jsonrpc: '2.0', id: msg.id, result });
      }
      return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } }, 200);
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

/** Canned CallToolResult shapes seen in the wild. */
const shapes = {
  jsonArray: (records) => ({ content: [{ type: 'text', text: JSON.stringify(records) }] }),
  valueWrapper: (records) => ({ structuredContent: { value: records } }),
  recordsWrapper: (records) => ({ content: [{ type: 'text', text: JSON.stringify({ records }) }] }),
  emptyValue: () => ({ structuredContent: { value: [] } }),
  errorText: (msg) => ({ isError: true, content: [{ type: 'text', text: msg }] }),
};

module.exports = { startFakeMcp, DEFAULT_TOOLS, shapes };
