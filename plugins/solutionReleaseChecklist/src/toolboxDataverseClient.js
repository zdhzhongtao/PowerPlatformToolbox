'use strict';

/**
 * toolboxDataverseClient.js — 通过 Toolbox.Host 统一认证网关实时只读核验 Dataverse 环境。
 * 支持 Online（国际版 / 21Vianet 中国区）与 On-Premises 本地版。
 */

const path = require('path');
const toolbox = require(path.resolve(__dirname, '..', '..', '..', 'src', 'Toolbox.NodeBridge', 'toolbox-client'));
const {
  normalizeFlow,
  normalizeEnvVar,
  normalizeConnectionRef,
} = require('./snapshotReader');

class ToolboxLiveDataverseClient {
  constructor(connId = 'active') {
    this.kind = 'toolbox';
    this.source = 'mcp';
    this.connId = connId;
    this.label = 'Toolbox 统一认证网关 (实时只读)';
  }

  describe() {
    return {
      kind: this.kind,
      enabled: true,
      bridgeConfigured: true,
      note: '已通过工作台统一连接直连目标环境（支持 Online + OP）',
    };
  }

  async probe() {
    try {
      const ctx = await toolbox.getConnectionContext(this.connId);
      if (!ctx || !ctx.connection) {
        return { available: false, reason: '工作台当前尚未连接目标环境，请先在顶部连接栏连接。' };
      }
      return { available: true, reason: null, connection: ctx.connection };
    } catch (e) {
      return { available: false, reason: e.message || '无法读取工作台活跃连接' };
    }
  }

  async getFlows() {
    const p = await this.probe();
    if (!p.available) return { available: false, reason: p.reason, items: [] };
    try {
      // category=5 为 Modern Flow；兼容 OP 经典流程时按需返回
      const data = await toolbox.dataverseJson(
        'workflows?$select=workflowid,name,statecode,statuscode,category,uniquename&$filter=category eq 5&$top=500',
        { connId: this.connId },
      );
      const rows = (data && Array.isArray(data.value) ? data.value : []).map((w) => normalizeFlow({
        id: w.workflowid,
        name: w.name,
        uniqueName: w.uniquename || w.name,
        state: w.statecode === 1 ? 'Activated' : (w.statecode === 0 ? 'Draft' : String(w.statecode)),
        enabled: w.statecode === 1,
      }));
      return { available: true, reason: null, items: rows, field: 'toolbox.flows' };
    } catch (e) {
      return { available: false, reason: `读取 workflows 失败：${e.message}`, items: [] };
    }
  }

  async getEnvironmentVariables() {
    const p = await this.probe();
    if (!p.available) return { available: false, reason: p.reason, items: [] };
    try {
      const defs = await toolbox.dataverseJson(
        'environmentvariabledefinitions?$select=environmentvariabledefinitionid,schemaname,displayname,defaultvalue,type&$top=500',
        { connId: this.connId },
      );
      const vals = await toolbox.dataverseJson(
        'environmentvariablevalues?$select=_environmentvariabledefinitionid_value,value&$top=500',
        { connId: this.connId },
      );
      const valByDef = new Map();
      for (const v of (vals && Array.isArray(vals.value) ? vals.value : [])) {
        if (v._environmentvariabledefinitionid_value) {
          valByDef.set(String(v._environmentvariabledefinitionid_value).toLowerCase(), v.value);
        }
      }
      const items = (defs && Array.isArray(defs.value) ? defs.value : []).map((d) => {
        const cur = valByDef.get(String(d.environmentvariabledefinitionid || '').toLowerCase());
        return normalizeEnvVar({
          schemaName: d.schemaname,
          displayName: d.displayname,
          defaultValue: d.defaultvalue,
          currentValue: cur !== undefined ? cur : null,
          value: cur !== undefined ? cur : d.defaultvalue,
        });
      });
      return { available: true, reason: null, items, field: 'toolbox.environmentVariables' };
    } catch (e) {
      return { available: false, reason: `读取环境变量失败（OP 旧版可能无此表）：${e.message}`, items: [] };
    }
  }

  async getConnectionReferences() {
    const p = await this.probe();
    if (!p.available) return { available: false, reason: p.reason, items: [] };
    try {
      const data = await toolbox.dataverseJson(
        'connectionreferences?$select=connectionreferenceid,connectionreferencelogicalname,connectionreferencedisplayname,connectionid,connectorid,statecode&$top=500',
        { connId: this.connId },
      );
      const items = (data && Array.isArray(data.value) ? data.value : []).map((c) => normalizeConnectionRef({
        logicalName: c.connectionreferencelogicalname,
        displayName: c.connectionreferencedisplayname,
        connectionId: c.connectionid || null,
        connectorId: c.connectorid || null,
        connected: Boolean(c.connectionid),
        status: c.connectionid ? 'Connected' : 'Missing',
      }));
      return { available: true, reason: null, items, field: 'toolbox.connectionReferences' };
    } catch (e) {
      return { available: false, reason: `读取连接引用失败（OP 旧版可能无此表）：${e.message}`, items: [] };
    }
  }

  async getSolution(uniqueName) {
    const p = await this.probe();
    if (!p.available) return { available: false, reason: p.reason, items: [] };
    try {
      const escaped = String(uniqueName || '').replace(/'/g, "''");
      const data = await toolbox.dataverseJson(
        `solutions?$select=solutionid,uniquename,friendlyname,version,ismanaged&$filter=uniquename eq '${encodeURIComponent(escaped)}'&$top=1`,
        { connId: this.connId },
      );
      const sol = data && Array.isArray(data.value) ? data.value[0] : null;
      if (!sol) return { available: true, reason: null, items: [] };
      return {
        available: true,
        reason: null,
        items: [{
          solutionId: sol.solutionid,
          uniqueName: sol.uniquename,
          friendlyName: sol.friendlyname,
          version: sol.version,
          isManaged: Boolean(sol.ismanaged),
        }],
      };
    } catch (e) {
      return { available: false, reason: `读取解决方案失败：${e.message}`, items: [] };
    }
  }

  async getSolutionDependencies(uniqueName) {
    const solRes = await this.getSolution(uniqueName);
    if (!solRes.available) return { available: false, reason: solRes.reason, deps: [], missing: [] };
    const sol = solRes.items[0] || null;
    if (!sol) {
      return { available: false, reason: `目标环境中未找到解决方案 '${uniqueName}'`, deps: [], missing: [] };
    }
    return {
      available: true,
      reason: null,
      deps: [],
      missing: [],
      solution: { uniqueName: sol.uniqueName, version: sol.version },
    };
  }
}

module.exports = { ToolboxLiveDataverseClient };
