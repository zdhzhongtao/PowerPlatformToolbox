'use strict';

/**
 * metadataReader.js — read table + column metadata from ONE environment.
 *
 * Returns an explicit status per read:
 *   OK          — data read, usable
 *   UNSUPPORTED — the MCP server exposes no tool for this
 *   ERROR       — the call failed (auth/permission/network/…)
 *
 * The compare layer turns any non-OK status into an UNSUPPORTED report row
 * carrying the reason. "We could not read it" must never look like "they match".
 */

const { McpClient } = require('./mcpClient');
const { tokenProviderFor } = require('./auth');
const { resolveCapabilities, describeTools } = require('./capabilities');
const normalize = require('./normalize');

const ARRAY_KEYS = ['value', 'records', 'items', 'rows', 'data', 'results', 'entities', 'tables', 'attributes', 'columns'];
const NEST_KEYS = ['result', 'body', 'payload', 'output'];

/** Every JSON payload carried by a CallToolResult. */
function payloads(result) {
  const out = [];
  if (!result) return out;
  if (result.structuredContent) out.push(result.structuredContent);
  if (Array.isArray(result.content)) {
    for (const c of result.content) {
      if (!c) continue;
      if (typeof c.text === 'string') {
        try { out.push(JSON.parse(c.text)); } catch (e) { /* plain text */ }
      } else if (c.type === 'resource' && c.resource && typeof c.resource.text === 'string') {
        try { out.push(JSON.parse(c.resource.text)); } catch (e) { /* ignore */ }
      }
    }
  }
  return out;
}

function asRecordArray(node, depth = 0) {
  if (node == null || depth > 6) return null;
  if (Array.isArray(node)) {
    return node.every((x) => x && typeof x === 'object' && !Array.isArray(x)) ? node : null;
  }
  if (typeof node !== 'object') return null;
  for (const k of ARRAY_KEYS) {
    if (Array.isArray(node[k]) && node[k].every((x) => x && typeof x === 'object' && !Array.isArray(x))) return node[k];
  }
  for (const k of NEST_KEYS) {
    const found = asRecordArray(node[k], depth + 1);
    if (found) return found;
  }
  return null;
}

function textOf(result) {
  if (!result || !Array.isArray(result.content)) return '';
  return result.content.filter((c) => c && typeof c.text === 'string').map((c) => c.text).join('\n');
}

/** Records out of a tool result; an isError result throws so it is not read as empty. */
function extractRecords(result) {
  if (!result) return [];
  if (result.isError) {
    const msg = textOf(result) || 'MCP 工具返回错误';
    const err = new Error(msg);
    err.isToolError = true;
    throw err;
  }
  for (const p of payloads(result)) {
    const arr = asRecordArray(p);
    if (arr) return arr;
  }
  return [];
}

class MetadataReader {
  constructor({ cfg, envKey, client = null, allowInteractive = true }) {
    this.cfg = cfg;
    this.envKey = envKey;
    this.env = cfg.environments[envKey];
    if (!this.env) throw new Error(`未知环境: ${envKey}`);
    this.client = client || new McpClient({
      endpoint: this.env.mcpEndpoint,
      getToken: tokenProviderFor(cfg, envKey, { allowInteractive }),
      timeoutMs: cfg.compare.timeoutMs,
      clientName: `dataverseEnvironmentComparer:${envKey}`,
    });
    this._tools = null;
    this._caps = null;
    // Metadata is stable over minutes; a short TTL makes repeated compare runs
    // (page refresh, CSV then HTML export) cheap. Only OK results are cached —
    // a transient ERROR must never stick.
    this._ttl = (cfg.compare && cfg.compare.cacheTtlMs) || 0;
    this._catalogCache = null;
    this._tableCache = new Map();
  }

  _fresh(entry) {
    if (!entry || !this._ttl) return false;
    return Date.now() - entry.at < this._ttl;
  }

  /** Drop cached metadata (used by --no-cache and /api/cache/clear). */
  clearCache() {
    this._tools = null;
    this._caps = null;
    this._catalogCache = null;
    this._tableCache.clear();
  }

  get cacheStats() {
    return { enabled: this._ttl > 0, ttlMs: this._ttl, tables: this._tableCache.size };
  }

  async tools({ refresh = false } = {}) {
    if (!this._tools || refresh) this._tools = await this.client.listTools();
    return this._tools;
  }

  async capabilities({ refresh = false } = {}) {
    if (!this._caps || refresh) {
      const tools = await this.tools({ refresh });
      this._caps = resolveCapabilities(tools, (this.cfg.mcp && this.cfg.mcp.toolMap) || {});
    }
    return this._caps;
  }

  _buildArgs(argsMeta, table) {
    const out = {};
    if (argsMeta && argsMeta.table && table) out[argsMeta.table] = table;
    return out;
  }

  /** Read the table catalogue (filtered dynamically by compare.tables + optional overrides). */
  async readTables(filterOpts = null) {
    let base;
    let cached = false;
    if (this._fresh(this._catalogCache)) {
      base = this._catalogCache.value;
      cached = true;
    } else {
      base = await this._readTablesRaw();
      if (base.status === 'OK') this._catalogCache = { at: Date.now(), value: base };
    }
    if (base.status !== 'OK') return base;
    const filtered = this._filterTables(base.tables, filterOpts);
    return {
      env: this.envKey,
      status: 'OK',
      tables: filtered.tables,
      skippedTables: filtered.skippedTables,
      truncated: filtered.truncated,
      reason: null,
      ...(cached ? { cached: true } : {}),
    };
  }

  async _readTablesRaw() {
    let caps;
    try {
      caps = await this.capabilities();
    } catch (e) {
      return { env: this.envKey, status: 'ERROR', tables: [], reason: `读取 MCP 工具目录失败: ${e.message}` };
    }
    if (!caps.listTables) {
      const available = describeTools(await this.tools().catch(() => [])).map((t) => t.name);
      return {
        env: this.envKey,
        status: 'UNSUPPORTED',
        tables: [],
        reason: `MCP 未提供「列出表」能力；可用工具: ${available.join(', ') || '(无)'}`,
      };
    }
    try {
      const result = await this.client.callTool(caps.listTables.name, this._buildArgs(caps.args.listTables));
      const rows = extractRecords(result);
      if (!rows.length) {
        // An empty list on a real environment is suspicious; say so rather than
        // pretending both sides have zero tables (which would read as "match").
        const text = textOf(result).slice(0, 300);
        return {
          env: this.envKey,
          status: 'ERROR',
          tables: [],
          reason: `表目录返回空${text ? `（原始返回: ${text}）` : ''}`,
        };
      }
      const tables = rows.map(normalize.normalizeTable).filter((t) => t.logicalName);
      return { env: this.envKey, status: 'OK', tables, reason: null };
    } catch (e) {
      return { env: this.envKey, status: 'ERROR', tables: [], reason: `读取表目录失败: ${e.message}` };
    }
  }

  _filterTables(tables, filterOpts = null) {
    const cfgTables = (this.cfg.compare && this.cfg.compare.tables) || {};
    const explicit = filterOpts && Array.isArray(filterOpts.tables) && filterOpts.tables.length
      ? filterOpts.tables
      : null;
    const include = filterOpts && Array.isArray(filterOpts.include)
      ? filterOpts.include
      : (cfgTables.include || []);
    const exclude = filterOpts && Array.isArray(filterOpts.exclude)
      ? filterOpts.exclude
      : (cfgTables.exclude || []);
    const maxTables = filterOpts && filterOpts.maxTables != null
      ? Number(filterOpts.maxTables)
      : Number(cfgTables.maxTables || 300);
    const ignorePrefixes = filterOpts && Array.isArray(filterOpts.ignoreSystemPrefixes)
      ? filterOpts.ignoreSystemPrefixes
      : (cfgTables.ignoreSystemPrefixes || []);

    let out = tables.slice();
    if (explicit) {
      const wanted = new Set(explicit.map((t) => String(t).toLowerCase()));
      out = out.filter((t) => wanted.has(String(t.logicalName).toLowerCase()));
    } else if (include.length) {
      const wanted = new Set(include.map((t) => String(t).toLowerCase()));
      out = out.filter((t) => wanted.has(String(t.logicalName).toLowerCase()));
    }
    if (exclude.length) {
      const patterns = exclude.map((p) => new RegExp(`^${String(p).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i'));
      out = out.filter((t) => !patterns.some((re) => re.test(t.logicalName)));
    }

    const skippedTables = [];
    const kept = [];
    for (const t of out) {
      if (!explicit && ignorePrefixes.length && normalize.isSystemTable(t.logicalName, ignorePrefixes)) {
        skippedTables.push(t);
      } else {
        kept.push(t);
      }
    }

    kept.sort((a, b) => String(a.logicalName).localeCompare(String(b.logicalName)));
    let truncated = null;
    let finalTables = kept;
    if (maxTables > 0 && kept.length > maxTables) {
      truncated = {
        limit: maxTables,
        total: kept.length,
        dropped: kept.length - maxTables,
        sample: kept.slice(maxTables, maxTables + 5).map((t) => t.logicalName),
      };
      finalTables = kept.slice(0, maxTables);
    }
    return { tables: finalTables, skippedTables, truncated };
  }

  /** Read column metadata for one table. */
  async readTable(table, opts = {}) {
    const name = String(table).toLowerCase();
    const depth = (opts && opts.depth) || (this.cfg.compare && this.cfg.compare.optionsCompareDepth) || 'basic';
    const cacheKey = `${name}|${depth}`;
    const cached = this._tableCache.get(cacheKey);
    if (this._fresh(cached)) return { ...cached.value, cached: true };

    const value = await this._readTable(name, depth);
    if (value.status === 'OK') this._tableCache.set(cacheKey, { at: Date.now(), value });
    return value;
  }

  async _readTable(name, depth) {
    let caps;
    try {
      caps = await this.capabilities();
    } catch (e) {
      return { env: this.envKey, table: name, status: 'ERROR', columns: [], reason: `读取 MCP 工具目录失败: ${e.message}` };
    }
    if (!caps.describeTable) {
      return { env: this.envKey, table: name, status: 'UNSUPPORTED', columns: [], reason: 'MCP 未提供「表字段元数据」能力' };
    }
    try {
      const result = await this.client.callTool(caps.describeTable.name, this._buildArgs(caps.args.describeTable, name));
      const rows = extractRecords(result);
      if (!rows.length) {
        const text = textOf(result).slice(0, 300);
        return {
          env: this.envKey, table: name, status: 'ERROR', columns: [],
          reason: `字段元数据返回空${text ? `（原始返回: ${text}）` : ''}`,
        };
      }
      const columns = rows.map((r) => normalize.normalizeColumn(r, { depth })).filter((c) => c.logicalName);
      const dedup = new Map();
      for (const c of columns) if (!dedup.has(c.logicalName)) dedup.set(c.logicalName, c);
      return {
        env: this.envKey, table: name, status: 'OK',
        columns: [...dedup.values()].sort((a, b) => a.logicalName.localeCompare(b.logicalName)),
        reason: null,
      };
    } catch (e) {
      return { env: this.envKey, table: name, status: 'ERROR', columns: [], reason: `读取字段元数据失败: ${e.message}` };
    }
  }
}

module.exports = { MetadataReader, payloads, asRecordArray, extractRecords, textOf };
