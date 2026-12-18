'use strict';

/**
 * toolboxAdapter.js — 通过 Toolbox.Host 统一认证网关访问 Dataverse Web API。
 * 与 DataverseRepository 保持同一接口签名，使记录定位器在工作台模式下自动复用统一登录态，
 * 并原生支持 Online（国际版 / 中国区 21Vianet）与 On-Premises（AD / IFD）。
 */

const path = require('path');
const toolbox = require(path.resolve(__dirname, '..', '..', '..', 'src', 'Toolbox.NodeBridge', 'toolbox-client'));
const querySpec = require('./querySpec');
const view = require('./resultView');
const errors = require('./errors');

class ToolboxDataverseRepository {
  constructor({ cfg, connId = 'active' } = {}) {
    this.cfg = cfg || { query: { maxTop: 50, maxFields: 30 } };
    this.connId = connId;
    this.helper = toolbox.createDataverseHelper(connId);
  }

  clearCache() {
    this.helper = toolbox.createDataverseHelper(this.connId);
  }

  async tools() {
    return [
      { name: 'webapi:EntityDefinitions', description: '通过统一网关只读列出表元数据 (Online + OP)', inputSchema: { properties: {} } },
      { name: 'webapi:EntityAttributes', description: '通过统一网关只读描述表字段与选项集', inputSchema: { properties: { table: {} } } },
      { name: 'webapi:ODataQuery', description: '通过统一网关只读查询 Dataverse 记录', inputSchema: { properties: { table: {}, select: {}, filter: {}, top: {}, orderBy: {} } } },
    ];
  }

  async capabilities() {
    return {
      listTables: { name: 'webapi:EntityDefinitions' },
      describeTable: { name: 'webapi:EntityAttributes' },
      queryRecords: { name: 'webapi:ODataQuery' },
      missing: [],
    };
  }

  async listTables() {
    const items = await this.helper.listTables();
    const names = items.map((t) => t.logicalName).filter(Boolean).sort();
    return { table: null, count: names.length, tables: names, raw: null };
  }

  async describeTable(table) {
    const tableName = querySpec.requireTable(table);
    const meta = await this.helper.describeTable(tableName);
    return {
      table: meta.logicalName || tableName,
      count: meta.columns.length,
      columns: meta.columns,
      rawText: null,
    };
  }

  async getById(table, id, fields) {
    const tableName = querySpec.requireTable(table);
    const recordId = querySpec.requireGuid(id);
    const meta = await this.helper.resolveEntityMeta(tableName);
    const pkField = meta.PrimaryIdAttribute || `${tableName}id`;
    const normalized = querySpec.normalizeSpec({
      table: tableName,
      recordId,
      primaryIdField: pkField,
      fields,
      top: 1,
    }, this.cfg.query);

    let rec;
    try {
      rec = await this.helper.getRecord(tableName, recordId, {
        select: normalized.fields && normalized.fields.length ? normalized.fields : null,
      });
    } catch (e) {
      if (e && e.statusCode === 404) {
        throw errors.notFound(`没有找到记录：${tableName} / ${recordId}`);
      }
      throw e;
    }

    const fakeResult = { structuredContent: { value: [rec] } };
    const summary = view.summarizeRecords(fakeResult, {
      table: tableName,
      fields: normalized.fields,
      primaryIdField: pkField,
    });
    return {
      ...summary,
      spec: normalized,
      tool: 'webapi:ODataGet',
      args: { table: tableName, recordId, select: normalized.fields },
      empty: summary.count === 0,
      rawText: null,
    };
  }

  async query(spec, limits) {
    const normalized = querySpec.normalizeSpec(spec, limits || this.cfg.query);
    const meta = await this.helper.resolveEntityMeta(normalized.table);
    const pkField = meta.PrimaryIdAttribute || `${normalized.table}id`;

    const rows = await this.helper.queryRecords(normalized.table, {
      select: normalized.fields && normalized.fields.length ? normalized.fields : null,
      filter: normalized.filter || null,
      orderby: normalized.orderBy || null,
      top: normalized.top,
    });

    const fakeResult = { structuredContent: { value: rows } };
    const summary = view.summarizeRecords(fakeResult, {
      table: normalized.table,
      fields: normalized.fields,
      primaryIdField: pkField,
    });
    return {
      ...summary,
      spec: normalized,
      tool: 'webapi:ODataQuery',
      args: { table: normalized.table, filter: normalized.filter, top: normalized.top },
      empty: summary.count === 0,
      rawText: null,
    };
  }
}

module.exports = { ToolboxDataverseRepository };
