'use strict';

/**
 * mcpDataverseClient.js
 * ---------------------------------------------------------------------------
 * Capability boundary for live Dataverse checks.
 *
 * A Node process cannot call MCP tools in-process: MCP is a protocol between
 * the assistant runtime and a server. So the live path here is deliberately
 * narrow and explicit:
 *
 *   1. If no MCP bridge endpoint is configured, `probe()` reports
 *      "unavailable" with a reason. Every live check then reports
 *      NOT_CHECKED - never PASS, never a fabricated result.
 *   2. If a bridge is configured, this client speaks a small documented
 *      contract to it (see below). Nothing else is attempted.
 *
 * We intentionally do NOT fall back to PAC CLI or the Dataverse Web API.
 * A silent fallback would turn "I could not check" into "I checked with a
 * different, unverified mechanism", which is exactly what a release gate must
 * not do.
 *
 * Bridge contract (local adapter you own):
 *   POST <bridgeUrl>
 *   headers: content-type: application/json, authorization: Bearer <token>?
 *   body:    { "operation": "flows.list", "environmentId": "...", "arguments": {} }
 *   200:     { "ok": true, "data": [ ... ] }
 *   4xx/5xx: { "ok": false, "error": { "message": "..." } }
 *
 * Operations used:
 *   flows.list | environmentVariables.list | connectionReferences.list |
 *   solution.dependencies (arguments: { uniqueName })
 */

const {
  normalizeFlow,
  normalizeEnvVar,
  normalizeConnectionRef,
} = require('./snapshotReader');

class McpUnavailableError extends Error {
  constructor(message, hint) {
    super(message);
    this.name = 'McpUnavailableError';
    this.code = 'MCP_UNAVAILABLE';
    this.hint = hint || null;
  }
}

const DEFAULT_TIMEOUT_MS = 15000;

class McpDataverseClient {
  /**
   * @param {object} cfg { enabled, bridgeUrl, token, environmentId, timeoutMs }
   */
  constructor(cfg = {}) {
    this.kind = 'mcp';
    this.source = 'mcp';
    this.enabled = cfg.enabled === true;
    this.bridgeUrl = cfg.bridgeUrl || process.env.DATAVERSE_MCP_BRIDGE_URL || null;
    this.token = cfg.token || process.env.DATAVERSE_MCP_BRIDGE_TOKEN || null;
    this.environmentId = cfg.environmentId || null;
    this.timeoutMs = Number.isFinite(cfg.timeoutMs) ? cfg.timeoutMs : DEFAULT_TIMEOUT_MS;
    this.label = 'Dataverse MCP';
    this._probe = null;
  }

  /** Static description used by the report, before any call is made. */
  describe() {
    return {
      kind: this.kind,
      enabled: this.enabled,
      bridgeConfigured: Boolean(this.bridgeUrl),
      environmentId: this.environmentId,
      note: this.enabled
        ? '已配置 MCP 桥接端点；实时检查结果取决于桥接实现与权限'
        : 'MCP 实时检查未启用：本进程无法直接调用 MCP 工具',
    };
  }

  /**
   * @returns {Promise<{available: boolean, reason: string|null}>}
   */
  async probe() {
    if (!this.enabled) {
      return {
        available: false,
        reason:
          'MCP 实时检查未启用（配置 mcp.enabled=false）。本工具运行在独立 Node 进程中，无法直接调用当前会话的 MCP 工具；请使用离线快照或配置 MCP 桥接端点。',
      };
    }
    if (!this.bridgeUrl) {
      return {
        available: false,
        reason:
          '已启用 MCP，但未配置桥接端点（mcp.bridgeUrl 或环境变量 DATAVERSE_MCP_BRIDGE_URL）。没有端点就无法在进程内执行 MCP 调用，实时检查标记为 NOT_CHECKED。',
      };
    }
    if (this._probe) return this._probe;
    this._probe = (async () => {
      try {
        await this.request('ping', {});
        return { available: true, reason: null };
      } catch (e) {
        return { available: false, reason: `MCP 桥接端点不可用：${e.message}` };
      }
    })();
    return this._probe;
  }

  async request(operation, args = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(this.bridgeUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: JSON.stringify({
          operation,
          environmentId: this.environmentId,
          arguments: args,
        }),
        signal: controller.signal,
      });
      const text = await res.text();
      let payload = null;
      try {
        payload = text ? JSON.parse(text) : null;
      } catch {
        throw new McpUnavailableError(`MCP 桥接返回了非 JSON 响应 (HTTP ${res.status})`);
      }
      if (!res.ok) {
        const msg = payload && payload.error && payload.error.message;
        throw new McpUnavailableError(`MCP 桥接 HTTP ${res.status}${msg ? `: ${msg}` : ''}`);
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new McpUnavailableError('MCP 桥接返回了非对象响应，无法判定成功与否');
      }
      if (payload.ok === false) {
        const msg = payload.error && payload.error.message;
        throw new McpUnavailableError(msg || 'MCP 桥接返回 ok=false');
      }
      return payload.data !== undefined ? payload.data : payload.items;
    } catch (e) {
      if (e.name === 'AbortError') {
        throw new McpUnavailableError(`MCP 桥接请求超时（${this.timeoutMs} ms）`);
      }
      if (e instanceof McpUnavailableError) throw e;
      throw new McpUnavailableError(`MCP 桥接请求失败：${e.message}`, '请确认桥接端点已启动且本机可访问');
    } finally {
      clearTimeout(timer);
    }
  }

  async _requireAvailable() {
    const probe = await this.probe();
    if (!probe.available) throw new McpUnavailableError(probe.reason);
  }

  async getFlows() {
    await this._requireAvailable();
    const data = await this.request('flows.list', {});
    if (!Array.isArray(data)) {
      return { available: false, reason: 'MCP 返回的 flows 数据不是数组', items: [] };
    }
    return { available: true, reason: null, items: data.map(normalizeFlow), field: 'mcp.flows' };
  }

  async getEnvironmentVariables() {
    await this._requireAvailable();
    const data = await this.request('environmentVariables.list', {});
    if (!Array.isArray(data)) {
      return { available: false, reason: 'MCP 返回的环境变量数据不是数组', items: [] };
    }
    return { available: true, reason: null, items: data.map(normalizeEnvVar), field: 'mcp.environmentVariables' };
  }

  async getConnectionReferences() {
    await this._requireAvailable();
    const data = await this.request('connectionReferences.list', {});
    if (!Array.isArray(data)) {
      return { available: false, reason: 'MCP 返回的连接引用数据不是数组', items: [] };
    }
    return { available: true, reason: null, items: data.map(normalizeConnectionRef), field: 'mcp.connectionReferences' };
  }

  async getSolution(uniqueName) {
    await this._requireAvailable();
    const data = await this.request('solution.get', { uniqueName });
    if (!data || typeof data !== 'object') {
      return { available: false, reason: 'MCP 返回的 solution 数据无效', items: [] };
    }
    return { available: true, reason: null, items: [data] };
  }

  async getSolutionDependencies(uniqueName) {
    await this._requireAvailable();
    const data = await this.request('solution.dependencies', { uniqueName });
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { available: false, reason: 'MCP 返回的依赖数据无效', deps: [], missing: [] };
    }
    const hasDeps = Array.isArray(data.dependencies) || Array.isArray(data.missingDependencies);
    if (!hasDeps) {
      return {
        available: false,
        reason: 'MCP 返回的依赖数据缺少 dependencies / missingDependencies 数组',
        deps: [],
        missing: [],
      };
    }
    const deps = (Array.isArray(data.dependencies) ? data.dependencies : [])
      .filter((d) => d && typeof d === 'object')
      .map((d) => ({
        required: d.required || d.requiredComponent || d.name || null,
        type: d.type || d.componentType || null,
        missing: d.missing === true,
      }));
    const missing = (Array.isArray(data.missingDependencies) ? data.missingDependencies : [])
      .filter((d) => d !== null && d !== undefined)
      .map((d) =>
        typeof d === 'string'
          ? { required: d.trim() || null, type: null, missing: true }
          : typeof d === 'object'
            ? { required: d.required || d.requiredComponent || d.name || null, type: d.type || d.componentType || null, missing: true }
            : { required: null, type: null, missing: true }
      );
    const merged = new Map();
    for (const dep of deps.concat(missing)) {
      if (!dep.required) continue;
      const key = `${dep.type || ''}:${dep.required}`.toLowerCase();
      const prev = merged.get(key);
      if (prev) prev.missing = prev.missing || dep.missing;
      else merged.set(key, { ...dep });
    }
    const list = [...merged.values()];
    return {
      available: true,
      reason: null,
      deps: list,
      missing: list.filter((d) => d.missing),
      solution: data.solution || { uniqueName, version: null },
    };
  }
}

/** Data source used when neither a snapshot nor MCP is available. */
class UnavailableDataSource {
  constructor(reason) {
    this.kind = 'none';
    this.source = 'none';
    this.reason = reason || '没有可用的环境证据来源（既没有快照，也没有可用的 MCP 能力）';
    this.label = '无数据源';
  }

  async getFlows() { return { available: false, reason: this.reason, items: [] }; }
  async getEnvironmentVariables() { return { available: false, reason: this.reason, items: [] }; }
  async getConnectionReferences() { return { available: false, reason: this.reason, items: [] }; }
  async getSolution() { return { available: false, reason: this.reason, items: [] }; }
  async getSolutionDependencies() { return { available: false, reason: this.reason, deps: [], missing: [] }; }
}

module.exports = { McpDataverseClient, McpUnavailableError, UnavailableDataSource, DEFAULT_TIMEOUT_MS };
