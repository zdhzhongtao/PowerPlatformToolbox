'use strict';

/**
 * dataverseRepository.js — read-only Dataverse access over MCP.
 *
 * Every method funnels into one of three resolved capabilities
 * (listTables / describeTable / queryRecords) and calls exactly one MCP tool.
 * There is no code path that can create, update or delete: write tools are
 * never resolved, never called, and never named.
 */

const { McpClient } = require('./mcpClient');
const { resolveCapabilities, describeTools } = require('./capabilities');
const { tokenProvider } = require('./auth');
const querySpec = require('./querySpec');
const view = require('./resultView');
const errors = require('./errors');

class DataverseRepository {
  constructor({ cfg, client = null, allowInteractive = true } = {}) {
    if (!cfg) throw new Error('DataverseRepository: cfg is required');
    this.cfg = cfg;
    this.client = client || new McpClient({
      endpoint: cfg.dataverse.mcpEndpoint,
      getToken: tokenProvider(cfg, { allowInteractive }),
      timeoutMs: (cfg.query && cfg.query.timeoutMs) || 60000,
      clientName: 'dataverseRecordLocator',
    });
    this._toolList = null;
    this._caps = null;
    this._colCache = new Map();
  }

  /**
   * Column map for one table (logicalName → column), cached for metadataTtlMs.
   * Returns null when metadata cannot be read, so callers degrade to "cannot
   * validate" instead of blocking every query behind a describe call.
   */
  async columns(table) {
    const name = String(table).toLowerCase();
    const ttl = (this.cfg.query && this.cfg.query.metadataTtlMs) || 0;
    const hit = this._colCache.get(name);
    if (hit && ttl && Date.now() - hit.at < ttl) return hit.map;
    try {
      const d = await this.describeTable(name);
      if (!d.columns.length) return null;
      const map = new Map(d.columns.map((c) => [String(c.logicalName).toLowerCase(), c]));
      this._colCache.set(name, { at: Date.now(), map });
      return map;
    } catch (e) {
      return null;
    }
  }

  clearCache() {
    this._colCache.clear();
    this._toolList = null;
    this._caps = null;
  }

  /**
   * Reject unknown field names before querying.
   *
   * Dataverse silently ignores an unknown $select column in some MCP
   * implementations, so a typo (`fep_name` vs `fep_subject`) comes back as an
   * empty result — indistinguishable from "record does not exist". Validating
   * against real metadata turns that into a precise error with suggestions.
   */
  async validateFields(table, fields) {
    if (!fields || !fields.length) return;
    if (this.cfg.query && this.cfg.query.validateFields === false) return;

    const map = await this.columns(table);
    if (!map) return; // metadata unreadable → do not block the query

    const unknown = fields.filter((f) => !map.has(String(f).toLowerCase()));
    if (!unknown.length) return;

    const known = [...map.keys()];
    const hints = unknown.map((f) => {
      const needle = String(f).toLowerCase();
      const near = known
        .filter((k) => k.includes(needle) || needle.includes(k) || editDistance(k, needle) <= 2)
        .slice(0, 3);
      return near.length ? `${f}（相近字段：${near.join(' / ')}）` : f;
    });
    throw errors.badRequest(
      `字段在表 ${table} 中不存在：${hints.join('；')}。`
      + `可先运行 describe --table ${table} 查看全部字段，或加 --no-validate 跳过校验。`,
    );
  }

  /** Primary key column name, or null when metadata is unavailable. */
  async primaryIdField(table) {
    const map = await this.columns(table);
    if (!map) return null;
    // Metadata may carry a plain boolean or {Value:true}; a truthy object test
    // would treat {Value:false} as true.
    const isTrue = (v) => (v === true || v === 1 || v === 'true'
      || (v && typeof v === 'object' && (v.Value === true || v.value === true)));
    for (const col of map.values()) if (isTrue(col.isPrimaryId)) return col.logicalName;
    return null;
  }

  /** Raw tools/list — also the simplest end-to-end connectivity check. */
  async tools({ refresh = false } = {}) {
    if (!this._toolList || refresh) this._toolList = await this.client.listTools();
    return this._toolList;
  }

  /** Resolved capability map (cached). */
  async capabilities({ refresh = false } = {}) {
    if (!this._caps || refresh) {
      const tools = await this.tools({ refresh });
      this._caps = resolveCapabilities(tools, (this.cfg.mcp && this.cfg.mcp.toolMap) || {});
    }
    return this._caps;
  }

  /** Resolve a capability or fail loudly with the real catalogue attached. */
  async _require(capability) {
    const caps = await this.capabilities();
    const tool = caps[capability];
    if (tool) return { tool, args: caps.args[capability] || {} };
    const catalogue = describeTools(await this.tools()).map((t) => t.name);
    throw errors.unsupported(
      `当前 MCP 服务端没有可用于「${capability}」的工具。`,
      {
        detail: {
          capability,
          availableTools: catalogue,
          hint: '把 tools 命令的输出发出来，并可在 config.json 的 mcp.toolMap 中显式指定工具名。',
        },
      }
    );
  }

  /**
   * Build the tool arguments from the schema we discovered.
   * A missing schema property means the server does not accept that argument —
   * we omit it instead of inventing a key.
   */
  _buildArgs(argsMeta, { table, filter, select, top, orderBy, id }) {
    const out = {};
    const typeOf = (key) => {
      const p = argsMeta.allProps && argsMeta.allProps[key];
      return p && p.type;
    };
    const put = (argName, value) => {
      if (!argName || value == null || value === '') return;
      const t = typeOf(argName);
      if (Array.isArray(value) && t === 'string') out[argName] = value.join(',');
      else if (typeof value === 'string' && t === 'array') out[argName] = value.split(',').map((s) => s.trim()).filter(Boolean);
      else out[argName] = value;
    };

    put(argsMeta.table, table);
    put(argsMeta.filter, filter);
    put(argsMeta.select, select && select.length ? select : null);
    put(argsMeta.top, top);
    put(argsMeta.orderBy, orderBy);
    put(argsMeta.id, id);
    return out;
  }

  /** List table logical names (bounded — we never enumerate everything eagerly). */
  async listTables() {
    const { tool, args } = await this._require('listTables');
    const result = await this.client.callTool(tool.name, this._buildArgs(args, {}));
    const names = view.extractNameList(result);
    return { table: null, count: names.length, tables: names, raw: names.length ? null : view.textOf(result).slice(0, 800) };
  }

  /** Columns + attribute metadata for one table. */
  async describeTable(table) {
    const tableName = querySpec.requireTable(table);
    const { tool, args } = await this._require('describeTable');
    const result = await this.client.callTool(tool.name, this._buildArgs(args, { table: tableName }));
    const rows = view.extractRecords(result);
    return {
      table: tableName,
      count: rows.length,
      columns: rows.map((r) => normalizeColumn(r)),
      rawText: rows.length ? null : view.textOf(result).slice(0, 800),
    };
  }

  /** Query records with a normalised spec. */
  async query(spec, limits) {
    const normalized = querySpec.normalizeSpec(spec, limits || this.cfg.query);
    await this.validateFields(normalized.table, normalized.fields);
    const { tool, args } = await this._require('queryRecords');
    const toolArgs = this._buildArgs(args, {
      table: normalized.table,
      filter: normalized.filter,
      select: normalized.fields,
      top: normalized.top,
      orderBy: normalized.orderBy,
    });
    const result = await this.client.callTool(tool.name, toolArgs);
    const summary = view.summarizeRecords(result, {
      table: normalized.table,
      fields: normalized.fields,
      primaryIdField: normalized.primaryIdField,
    });
    return {
      ...summary,
      spec: normalized,
      tool: tool.name,
      args: toolArgs,
      empty: summary.count === 0,
      rawText: summary.count === 0 ? view.textOf(result).slice(0, 800) : null,
    };
  }

  /**
   * ID-only mode: ask for the primary key column alone.
   *
   * Meant for "which records match this filter" questions where the payload
   * would otherwise be carried for nothing. Falls back to no $select when the
   * primary key cannot be determined — still returns IDs, just more bytes.
   */
  async queryIds(spec, limits) {
    const normalized = querySpec.normalizeSpec(spec, limits || this.cfg.query);
    const pid = await this.primaryIdField(normalized.table);
    const fields = pid ? [pid] : [];
    const { tool, args } = await this._require('queryRecords');
    const toolArgs = this._buildArgs(args, {
      table: normalized.table,
      filter: normalized.filter,
      select: fields,
      top: normalized.top,
      orderBy: normalized.orderBy,
    });
    const result = await this.client.callTool(tool.name, toolArgs);
    const records = view.extractRecords(result);
    const ids = records.map((r) => view.recordIdOf(r, normalized.table, pid)).filter(Boolean);
    return {
      table: normalized.table,
      count: ids.length,
      ids,
      primaryKeyField: pid,
      payloadReduced: Boolean(pid),
      spec: normalized,
      tool: tool.name,
      args: toolArgs,
      empty: ids.length === 0,
      rawText: ids.length === 0 ? view.textOf(result).slice(0, 800) : null,
    };
  }

  /** Fetch exactly one record by GUID. */
  async getById(table, id, fields) {
    const tableName = querySpec.requireTable(table);
    const recordId = querySpec.requireGuid(id);
    const pkField = (await this.primaryIdField(tableName)) || `${tableName}id`;
    // Validate + query in one step: passing a pre-normalised spec into query()
    // would normalise twice and AND the id predicate with itself.
    const res = await this.query({
      table: tableName,
      recordId,
      primaryIdField: pkField,
      fields,
      top: 2,
    }, this.cfg.query);
    if (!res.count) {
      throw errors.notFound(`没有找到记录：${res.spec.table} / ${res.spec.recordId}`);
    }
    if (res.count > 1) {
      throw errors.multiple(`按 GUID 查询返回了 ${res.count} 条记录，这不正常，请确认表逻辑名是否与 GUID 属于同一张表`);
    }
    return res;
  }

  /**
   * Find one record by conditions: 0 → NOT_FOUND, >1 → MULTIPLE_MATCHES.
   * Never guesses which one the user meant.
   */
  async findOne(spec, limits) {
    const res = await this.query({ ...spec, top: 2 }, limits || this.cfg.query);
    if (!res.count) throw errors.notFound(`没有匹配记录：${res.spec.table}${res.spec.filter ? `（${res.spec.filter}）` : ''}`);
    if (res.count > 1) {
      throw errors.multiple(`条件匹配到多条记录（至少 ${res.count} 条），请补充条件或改用记录 GUID`);
    }
    return res;
  }
}

/** Flatten an attribute metadata row into a stable, display-friendly shape. */
function normalizeColumn(row) {
  const pick = (...keys) => {
    for (const k of keys) {
      if (row[k] != null) return row[k];
      if (row.properties && row.properties[k] != null) return row.properties[k];
    }
    return null;
  };
  return {
    logicalName: pick('logicalName', 'LogicalName', 'logicalname', 'name'),
    schemaName: pick('schemaName', 'SchemaName', 'schemaname'),
    displayName: pick('displayName', 'DisplayName', 'displayname', 'label'),
    type: pick('attributeType', 'AttributeType', 'type', 'attributetypename'),
    requiredLevel: pick('requiredLevel', 'RequiredLevel', 'requiredlevel'),
    maxLength: pick('maxLength', 'MaxLength', 'maxlength'),
    precision: pick('precision', 'Precision'),
    isCustom: pick('isCustomAttribute', 'IsCustomAttribute', 'iscustomattribute'),
    // Needed by --ids-only to know which column to $select.
    isPrimaryId: pick('isPrimaryId', 'IsPrimaryId', 'isprimaryid'),
    isPrimaryName: pick('isPrimaryName', 'IsPrimaryName', 'isprimaryname'),
    options: pick('options', 'Options', 'optionSet', 'optionset'),
  };
}

/** Small edit distance so field-name typos get a useful suggestion. */
function editDistance(a, b) {
  const s = String(a);
  const t = String(b);
  if (Math.abs(s.length - t.length) > 3) return 99;
  const prev = new Array(t.length + 1).fill(0).map((_, i) => i);
  for (let i = 1; i <= s.length; i += 1) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= t.length; j += 1) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (s[i - 1] === t[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[t.length];
}

module.exports = { DataverseRepository, normalizeColumn, editDistance };
