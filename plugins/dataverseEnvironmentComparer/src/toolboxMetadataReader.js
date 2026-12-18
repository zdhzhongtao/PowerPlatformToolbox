'use strict';

/**
 * toolboxMetadataReader.js — 基于 Toolbox.Host 统一认证网关的元数据读取器。
 * 继承 MetadataReader 的表过滤、缓存与归一化逻辑，直接通过统一 Web API 网关读取
 * EntityDefinitions / Attributes / OptionSets，支持 Online（国际版/中国区）与 OP 本地版跨环境对比。
 */

const path = require('path');
const toolbox = require(path.resolve(__dirname, '..', '..', '..', 'src', 'Toolbox.NodeBridge', 'toolbox-client'));
const { MetadataReader } = require('./metadataReader');
const normalize = require('./normalize');

class ToolboxMetadataReader extends MetadataReader {
  constructor({ cfg, envKey, connId }) {
    // 传入占位 client 避免父类实例化 MCP Client
    super({ cfg, envKey, client: { listTools: async () => [] }, allowInteractive: false });
    this.connId = connId;
    this.helper = toolbox.createDataverseHelper(connId);
  }

  async tools() {
    return [
      { name: 'webapi:EntityDefinitions', description: 'Toolbox 统一网关表元数据 (Online + OP)', inputSchema: { properties: {} } },
      { name: 'webapi:EntityAttributes', description: 'Toolbox 统一网关字段与 OptionSet 元数据 (Online + OP)', inputSchema: { properties: { table: {} } } },
    ];
  }

  async capabilities() {
    return {
      listTables: { name: 'webapi:EntityDefinitions' },
      describeTable: { name: 'webapi:EntityAttributes' },
      missing: [],
    };
  }

  async _readTablesRaw() {
    try {
      const list = await this.helper.listTables();
      if (!list.length) {
        return { env: this.envKey, status: 'ERROR', tables: [], reason: '表目录返回空' };
      }
      const tables = list.map((e) => normalize.normalizeTable({
        LogicalName: e.logicalName,
        SchemaName: e.schemaName,
        DisplayName: e.displayName,
        EntitySetName: e.entitySetName,
        PrimaryIdAttribute: e.primaryIdAttribute,
        PrimaryNameAttribute: e.primaryNameAttribute,
        IsCustomEntity: e.isCustom,
        ObjectTypeCode: e.objectTypeCode,
      })).filter((t) => t.logicalName);
      return { env: this.envKey, status: 'OK', tables, reason: null };
    } catch (e) {
      return { env: this.envKey, status: 'ERROR', tables: [], reason: `通过统一网关读取表目录失败: ${e.message}` };
    }
  }

  async _readTable(name, depth) {
    try {
      const meta = await this.helper.describeTable(name);
      const columns = (meta.columns || []).map((c) => normalize.normalizeColumn({
        LogicalName: c.logicalName,
        SchemaName: c.schemaName,
        DisplayName: c.displayName,
        AttributeType: c.attributeType || c.type,
        RequiredLevel: c.requiredLevel,
        IsCustomAttribute: c.isCustom,
        IsPrimaryId: c.isPrimaryId,
        IsPrimaryName: c.isPrimaryName,
        options: c.options || null,
      }, { depth })).filter((c) => c.logicalName);
      const dedup = new Map();
      for (const col of columns) if (!dedup.has(col.logicalName)) dedup.set(col.logicalName, col);
      return {
        env: this.envKey,
        table: name,
        status: 'OK',
        columns: [...dedup.values()].sort((a, b) => a.logicalName.localeCompare(b.logicalName)),
        reason: null,
      };
    } catch (e) {
      return { env: this.envKey, table: name, status: 'ERROR', columns: [], reason: `通过统一网关读取字段元数据失败: ${e.message}` };
    }
  }
}

module.exports = { ToolboxMetadataReader };
