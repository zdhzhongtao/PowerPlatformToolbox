'use strict';

/**
 * mcpClient.js
 * Minimal Model Context Protocol client (JSON-RPC 2.0 over the Streamable
 * HTTP transport). Zero dependencies — Node's fetch is enough.
 *
 * NOTE: intentionally vendored per tool. The three tools must stay
 * independently runnable, so no cross-directory require of a "shared" module.
 *
 * Why hand-rolled instead of an SDK: this project only needs
 * initialize → tools/list → tools/call, and keeping it dependency-light
 * matches the rest of the toolbox. The Dataverse MCP endpoint is a plain
 * Streamable HTTP endpoint (verified against
 * https://<org>.crm.dynamics.com/api/mcp → 401 + OAuth resource metadata).
 *
 * Transport notes (all handled here):
 * - responses may be `application/json` OR `text/event-stream` (SSE); the
 *   JSON-RPC reply is picked out of the SSE `data:` frames by request id;
 * - the server may return an `mcp-session-id` header on initialize, which must
 *   be echoed on later requests;
 * - notifications (no id) legitimately answer with 202 and an empty body.
 */

const PROTOCOL_VERSION = '2025-06-18';

class McpError extends Error {
  constructor(message, { code = null, data = null, httpStatus = null } = {}) {
    super(message);
    this.name = 'McpError';
    this.code = code;
    this.data = data;
    this.httpStatus = httpStatus;
  }
}

/** Parse a `text/event-stream` body and return the JSON payloads it carries. */
function parseSseEvents(body) {
  const events = [];
  // Frames are separated by a blank line; tolerate \r\n.
  const frames = String(body).split(/\r?\n\r?\n/);
  for (const frame of frames) {
    const dataLines = [];
    for (const line of frame.split(/\r?\n/)) {
      if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (!dataLines.length) continue;
    const raw = dataLines.join('\n');
    try {
      events.push(JSON.parse(raw));
    } catch (e) {
      // Non-JSON data frame (e.g. a comment/keep-alive) — ignore.
    }
  }
  return events;
}

class McpClient {
  /**
   * @param {object} opts
   *   endpoint     full MCP URL (…/api/mcp)
   *   getToken     async () => string   (always called fresh, so refreshes work)
   *   timeoutMs    request timeout
   *   clientName   reported in the initialize handshake
   *   fetchImpl    injectable for tests
   */
  constructor({ endpoint, getToken, timeoutMs = 60000, clientName = 'dataverseEnvironmentComparer', fetchImpl = null } = {}) {
    if (!endpoint) throw new Error('McpClient: endpoint is required');
    if (typeof getToken !== 'function') throw new Error('McpClient: getToken function is required');
    this.endpoint = endpoint;
    this.getToken = getToken;
    this.timeoutMs = timeoutMs;
    this.clientName = clientName;
    this.fetchImpl = fetchImpl || ((...args) => fetch(...args));
    this.sessionId = null;
    this.serverInfo = null;
    this.protocolVersion = PROTOCOL_VERSION;
    this._nextId = 1;
    this._initialized = false;
    this._initPromise = null;
  }

  /** POST one JSON-RPC message; returns { json, httpStatus, headers }. */
  async _post(payload) {
    const token = await this.getToken();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const headers = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': this.protocolVersion,
    };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;

    let res;
    let text;
    try {
      res = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      text = await res.text();
    } catch (e) {
      if (e && e.name === 'AbortError') throw new McpError(`MCP request timed out after ${this.timeoutMs}ms`);
      throw new McpError(`MCP request failed: ${e.message}`);
    } finally {
      clearTimeout(timer);
    }

    const session = res.headers && res.headers.get ? res.headers.get('mcp-session-id') : null;
    if (session) this.sessionId = session;

    const contentType = (res.headers && res.headers.get ? res.headers.get('content-type') : '') || '';

    if (!res.ok) {
      const snippet = text ? text.trim().slice(0, 200) : '';
      const msg = snippet
        ? `MCP HTTP ${res.status} ${res.statusText}: ${snippet}`
        : `MCP HTTP ${res.status} ${res.statusText}`;
      throw new McpError(msg, {
        httpStatus: res.status,
        data: text.slice(0, 500),
      });
    }
    if (!text.trim()) return { json: null, httpStatus: res.status };

    if (contentType.includes('text/event-stream')) {
      const wantedId = payload && payload.id;
      const events = parseSseEvents(text);
      const match = events.find((e) => wantedId != null && e && e.id === wantedId)
        || events.find((e) => e && (e.result || e.error))
        || null;
      return { json: match, httpStatus: res.status };
    }
    try {
      return { json: JSON.parse(text), httpStatus: res.status };
    } catch (e) {
      throw new McpError('MCP response was not valid JSON', { data: text.slice(0, 500) });
    }
  }

  /** Send a request and unwrap `result`, turning JSON-RPC errors into McpError. */
  async _request(method, params) {
    const id = this._nextId++;
    const { json } = await this._post({ jsonrpc: '2.0', id, method, params });
    if (!json) throw new McpError(`MCP ${method}: empty response`);
    if (json.error) {
      throw new McpError(`MCP ${method} error: ${json.error.message || 'unknown error'}`, {
        code: json.error.code, data: json.error.data,
      });
    }
    return json.result;
  }

  async _notify(method, params) {
    await this._post({ jsonrpc: '2.0', method, params });
  }

  /** initialize + notifications/initialized. Idempotent and concurrent-safe. */
  async initialize() {
    if (this._initialized) return this.serverInfo;
    if (this._initPromise) return this._initPromise;
    this._initPromise = (async () => {
      const result = await this._request('initialize', {
        protocolVersion: this.protocolVersion,
        capabilities: {},
        clientInfo: { name: this.clientName, version: '0.2.0' },
      });
      if (result && result.protocolVersion) this.protocolVersion = result.protocolVersion;
      this.serverInfo = (result && result.serverInfo) || null;
      await this._notify('notifications/initialized', {});
      this._initialized = true;
      return this.serverInfo;
    })();
    try {
      return await this._initPromise;
    } finally {
      this._initPromise = null;
    }
  }

  /** tools/list — returns the raw tool descriptors. */
  async listTools() {
    await this.initialize();
    const tools = [];
    let cursor;
    // Guard against a server that keeps handing out cursors.
    for (let page = 0; page < 20; page++) {
      const result = await this._request('tools/list', cursor ? { cursor } : {});
      if (result && Array.isArray(result.tools)) tools.push(...result.tools);
      cursor = result && result.nextCursor;
      if (!cursor) break;
    }
    return tools;
  }

  /** tools/call — returns the raw CallToolResult. */
  async callTool(name, args = {}) {
    await this.initialize();
    if (!name) throw new McpError('callTool: tool name is required');
    return this._request('tools/call', { name, arguments: args });
  }
}

module.exports = { McpClient, McpError, parseSseEvents, PROTOCOL_VERSION };
