'use strict';

/**
 * snapshotReader.js
 * Offline environment evidence: reads a local JSON snapshot and exposes it as a
 * data source with the same interface the MCP client implements.
 *
 * The snapshot is *evidence*, not configuration: a missing section yields
 * "不可用" (and therefore NOT_CHECKED), never an implicit PASS.
 *
 * Snapshot shape (all sections optional, but a missing one means NOT_CHECKED):
 * {
 *   "schemaVersion": "1.0",
 *   "capturedAt": "2026-11-12T10:00:00Z",
 *   "environment": { "id": "...", "name": "UAT", "url": "https://org.crm.dynamics.com" },
 *   "flows": [ { "name": "PE_ClosePeriod", "state": "Activated", "workflowId": "...", "link": "..." } ],
 *   "environmentVariables": [ { "schemaName": "cr_ApiBaseUrl", "currentValue": "https://...", "hasCurrentValue": true } ],
 *   "connectionReferences": [ { "logicalName": "cr_shared...", "connectionId": "...", "isBound": true } ],
 *   "solution": { "uniqueName": "...", "version": "...", "dependencies": [ { "required": "cr_period", "type": "Entity" } ], "missingDependencies": [] }
 * }
 */

const fs = require('fs');
const path = require('path');
const { InputError } = require('./errors');

const MAX_SNAPSHOT_BYTES = 20 * 1024 * 1024;

const ENABLED_STATES = new Set(['activated', 'started', 'on', 'enabled', 'active', 'running']);
const DISABLED_STATES = new Set(['stopped', 'suspended', 'off', 'disabled', 'draft', 'draft (stopped)']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function pickArray(snapshot, keys) {
  for (const key of keys) {
    if (Array.isArray(snapshot[key])) return { items: snapshot[key], key };
  }
  return { items: null, key: null };
}

/**
 * Normalise the many ways an export can express "is this flow on".
 * @returns {{ known: boolean, enabled: boolean|null, raw: string|null }}
 */
function readFlowState(flow) {
  const candidates = [flow.state, flow.status, flow.stateCode, flow.statecode];
  for (const raw of candidates) {
    if (raw === undefined || raw === null) continue;
    if (typeof raw === 'boolean') return { known: true, enabled: raw, raw: String(raw) };
    if (typeof raw === 'number') {
      if (raw === 1) return { known: true, enabled: true, raw: String(raw) };
      if (raw === 0 || raw === 2) return { known: true, enabled: false, raw: String(raw) };
      return { known: false, enabled: null, raw: String(raw) };
    }
    const text = String(raw).trim();
    const lower = text.toLowerCase();
    if (ENABLED_STATES.has(lower)) return { known: true, enabled: true, raw: text };
    if (DISABLED_STATES.has(lower)) return { known: true, enabled: false, raw: text };
    return { known: false, enabled: null, raw: text };
  }
  return { known: false, enabled: null, raw: null };
}

function normalizeFlow(raw, index) {
  const flow = isPlainObject(raw) ? raw : {};
  const name = flow.name || flow.flowName || flow.displayName || flow.workflowId || `flow-${index + 1}`;
  const state = readFlowState(flow);
  return {
    name: String(name),
    displayName: String(flow.displayName || flow.name || name),
    workflowId: flow.workflowId || flow.id || null,
    state: state.raw,
    enabled: state.enabled,
    stateKnown: state.known,
    link: flow.link || flow.portalUrl || null,
    raw: flow,
  };
}

function normalizeEnvVar(raw, index) {
  const item = isPlainObject(raw) ? raw : {};
  const schemaName = item.schemaName || item.name || item.definitionName || `var-${index + 1}`;
  const hasExplicit = typeof item.hasCurrentValue === 'boolean';
  const currentValue = item.currentValue !== undefined ? item.currentValue : item.value;
  const hasValue = hasExplicit
    ? item.hasCurrentValue
    : currentValue !== undefined && currentValue !== null && String(currentValue).length > 0;
  return {
    schemaName: String(schemaName),
    displayName: String(item.displayName || schemaName),
    type: item.type || null,
    defaultValue: item.defaultValue,
    currentValue,
    hasCurrentValue: hasValue,
    link: item.link || null,
    raw: item,
  };
}

function normalizeConnectionRef(raw, index) {
  const item = isPlainObject(raw) ? raw : {};
  const logicalName = item.logicalName || item.name || `conn-${index + 1}`;
  const connectionId = item.connectionId || item.connectionid || null;
  const isBound = typeof item.isBound === 'boolean' ? item.isBound : Boolean(connectionId);
  return {
    logicalName: String(logicalName),
    displayName: String(item.displayName || logicalName),
    connectionId,
    isBound,
    bindingKnown: typeof item.isBound === 'boolean' || Boolean(connectionId) || item.bindingKnown === true,
    stateCode: item.stateCode,
    link: item.link || null,
    raw: item,
  };
}

function unavailable(reason) {
  return { available: false, reason, items: [] };
}

/** Snapshot-backed data source. All methods are synchronous but async-shaped. */
class SnapshotDataSource {
  constructor(snapshot, meta = {}) {
    this.kind = 'snapshot';
    this.source = 'snapshot';
    this.snapshot = snapshot || {};
    this.label = '离线快照（本地 JSON）';
    this.path = meta.path || null;
    this.capturedAt = this.snapshot.capturedAt || null;
    this.environment = isPlainObject(this.snapshot.environment) ? this.snapshot.environment : null;
  }

  async getFlows() {
    const picked = pickArray(this.snapshot, ['flows', 'workflows']);
    if (!picked.items) return unavailable('快照未包含 flows 数据');
    return { available: true, reason: null, items: picked.items.map(normalizeFlow), field: picked.key };
  }

  async getEnvironmentVariables() {
    const picked = pickArray(this.snapshot, ['environmentVariables', 'environmentVariableDefinitions', 'environmentvariables']);
    if (!picked.items) return unavailable('快照未包含 environmentVariables 数据');
    return { available: true, reason: null, items: picked.items.map(normalizeEnvVar), field: picked.key };
  }

  async getConnectionReferences() {
    const picked = pickArray(this.snapshot, ['connectionReferences', 'connectionreferences', 'connectionRefs']);
    if (!picked.items) return unavailable('快照未包含 connectionReferences 数据');
    return { available: true, reason: null, items: picked.items.map(normalizeConnectionRef), field: picked.key };
  }

  async getSolution(uniqueName) {
    const solution = isPlainObject(this.snapshot.solution) ? this.snapshot.solution : null;
    if (!solution) return { available: false, reason: '快照未包含 solution 数据', items: [] };
    return {
      available: true,
      reason: null,
      items: [
        {
          uniqueName: solution.uniqueName || uniqueName,
          version: solution.version || null,
          managed: solution.managed,
          raw: solution,
        },
      ],
    };
  }

  async getSolutionDependencies(uniqueName) {
    const solution = isPlainObject(this.snapshot.solution) ? this.snapshot.solution : null;
    if (!solution) return { available: false, reason: '快照未包含 solution 数据', deps: [], missing: [] };
    const hasDeps = Array.isArray(solution.dependencies) || Array.isArray(solution.missingDependencies);
    if (!hasDeps) {
      return { available: false, reason: '快照的 solution 节点未包含 dependencies / missingDependencies', deps: [], missing: [] };
    }
    const deps = (solution.dependencies || [])
      .filter((d) => d && typeof d === 'object')
      .map((d) => ({
        required: d.required || d.requiredComponent || d.name || null,
        type: d.type || d.componentType || null,
        missing: d.missing === true,
      }));
    const explicitMissing = (solution.missingDependencies || [])
      .filter(Boolean)
      .map((d) => (typeof d === 'string' ? { required: d, type: null, missing: true } : { required: d.required || d.name || null, type: d.type || null, missing: true }));
    const byName = new Map();
    for (const dep of deps.concat(explicitMissing)) {
      if (!dep.required) continue;
      const key = `${dep.type || ''}:${dep.required}`.toLowerCase();
      const existing = byName.get(key);
      if (existing) existing.missing = existing.missing || dep.missing;
      else byName.set(key, { ...dep });
    }
    const merged = [...byName.values()];
    return {
      available: true,
      reason: null,
      deps: merged,
      missing: merged.filter((d) => d.missing),
      solution: { uniqueName: solution.uniqueName || uniqueName, version: solution.version || null },
    };
  }
}

/**
 * Read a snapshot file. Throws InputError when the operator pointed at
 * something unusable - that is an input mistake, not "no data".
 */
function readSnapshotFile(filePath) {
  const abs = path.resolve(String(filePath));
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch (e) {
    if (e.code === 'ENOENT') {
      throw new InputError('SNAPSHOT_NOT_FOUND', `找不到环境快照: ${abs}`, '请检查 --snapshot 路径；中文/空格路径需要加引号');
    }
    throw new InputError('SNAPSHOT_READ_ERROR', `无法读取环境快照: ${abs} (${e.code || e.message})`);
  }
  if (stat.isDirectory()) throw new InputError('SNAPSHOT_IS_DIRECTORY', `快照路径是目录: ${abs}`);
  if (stat.size === 0) throw new InputError('SNAPSHOT_EMPTY', `环境快照为空: ${abs}`);
  if (stat.size > MAX_SNAPSHOT_BYTES) {
    throw new InputError(
      'SNAPSHOT_TOO_LARGE',
      `环境快照过大: ${abs} (${(stat.size / 1024 / 1024).toFixed(1)} MB)`,
      `上限 ${(MAX_SNAPSHOT_BYTES / 1024 / 1024).toFixed(0)} MB`
    );
  }

  let text;
  try {
    text = fs.readFileSync(abs, 'utf8');
  } catch (e) {
    throw new InputError('SNAPSHOT_READ_ERROR', `无法读取环境快照: ${abs} (${e.code || e.message})`);
  }

  let snapshot;
  try {
    snapshot = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new InputError('SNAPSHOT_INVALID_JSON', `环境快照 JSON 解析失败: ${abs}: ${e.message}`);
  }
  if (!isPlainObject(snapshot)) {
    throw new InputError('SNAPSHOT_INVALID', `环境快照根节点必须是对象: ${abs}`);
  }

  const warnings = [];
  if (!snapshot.schemaVersion) warnings.push('快照没有 schemaVersion，按 1.0 处理');
  if (!isPlainObject(snapshot.environment)) warnings.push('快照没有 environment 节点，无法交叉验证目标环境');
  for (const [label, keys] of [
    ['flows', ['flows', 'workflows']],
    ['environmentVariables', ['environmentVariables', 'environmentVariableDefinitions', 'environmentvariables']],
    ['connectionReferences', ['connectionReferences', 'connectionreferences', 'connectionRefs']],
  ]) {
    if (!keys.some((k) => Array.isArray(snapshot[k]))) {
      warnings.push(`快照没有 ${label} 数据：相关检查将为 NOT_CHECKED`);
    }
  }
  if (!isPlainObject(snapshot.solution)) {
    warnings.push('快照没有 solution 数据：依赖相关检查将为 NOT_CHECKED');
  }

  return {
    snapshot,
    path: abs,
    warnings,
    dataSource: new SnapshotDataSource(snapshot, { path: abs }),
  };
}

module.exports = {
  MAX_SNAPSHOT_BYTES,
  SnapshotDataSource,
  readSnapshotFile,
  readFlowState,
  normalizeFlow,
  normalizeEnvVar,
  normalizeConnectionRef,
};
