'use strict';

/**
 * configValidator.js
 * Validates the release configuration *before* anything touches an
 * environment, and normalises it into the shape the check runner expects.
 *
 * Errors block the run entirely (exit code 3). Warnings are surfaced in the
 * report - they never silently change a verdict.
 */

const fs = require('fs');
const path = require('path');
const { InputError } = require('./errors');

const CHECK_TYPES = [
  'config',
  'flows',
  'environmentVariables',
  'connectionReferences',
  'dependencies',
  'manual',
];

const DEFAULT_CHECKS = {
  config: { enabled: true, blocking: true },
  flows: { enabled: true, blocking: true },
  environmentVariables: { enabled: true, blocking: true },
  connectionReferences: { enabled: true, blocking: false },
  dependencies: { enabled: true, blocking: false },
  manual: { enabled: true, blocking: true },
};

const KNOWN_TOP_KEYS = new Set([
  'schemaVersion',
  'solution',
  'target',
  'checks',
  'flows',
  'environmentVariables',
  'connectionReferences',
  'dependencies',
  'publishSteps',
  'testEvidence',
  'backup',
  'rollback',
  'postReleaseVerification',
  'manualItems',
  'output',
  'redaction',
  'mcp',
  '$comment',
  '$schema',
]);

class Validation {
  constructor() {
    this.errors = [];
    this.warnings = [];
  }

  error(code, at, message) {
    this.errors.push({ code, path: at, message });
  }

  warn(code, at, message) {
    this.warnings.push({ code, path: at, message });
  }

  get valid() {
    return this.errors.length === 0;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function asString(value) {
  return isNonEmptyString(value) ? value.trim() : null;
}

/** Validate one `{ enabled, blocking }` pair. */
function readCheckToggle(raw, type, v) {
  const at = `checks.${type}`;
  const fallback = DEFAULT_CHECKS[type];
  if (raw === undefined) return { ...fallback };
  if (!isPlainObject(raw)) {
    v.error('INVALID_CHECK_CONFIG', at, `检查项 ${type} 必须是对象 { enabled, blocking }`);
    return { ...fallback };
  }
  const enabled = raw.enabled === undefined ? fallback.enabled : raw.enabled;
  const blocking = raw.blocking === undefined ? fallback.blocking : raw.blocking;

  if (typeof enabled !== 'boolean') v.error('INVALID_CHECK_CONFIG', `${at}.enabled`, 'enabled 必须是布尔值');
  if (typeof blocking !== 'boolean') v.error('INVALID_BLOCKING', `${at}.blocking`, 'blocking 必须是布尔值');
  if (enabled === false && blocking === true) {
    v.error(
      'INVALID_BLOCKING',
      at,
      `检查项 ${type} 被禁用却标记为阻断：禁用项不产生 FAIL，无法阻断发布，这是无效配置`
    );
  }
  return { enabled: enabled !== false, blocking: blocking === true };
}

function readItemBlocking(raw, at, v, fallback) {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'boolean') {
    v.error('INVALID_BLOCKING', at, 'blocking 必须是布尔值');
    return fallback;
  }
  return raw;
}

function readBoolean(raw, at, v, fallback, fieldName) {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'boolean') {
    v.error('INVALID_FIELD', at, `${fieldName} 必须是布尔值`);
    return fallback;
  }
  return raw;
}

function duplicateCheck(list, keyFn, code, v, at) {
  const seen = new Map();
  list.forEach((item, index) => {
    const key = keyFn(item);
    if (!key) return;
    const lower = key.toLowerCase();
    if (seen.has(lower)) {
      v.error(code, `${at}[${index}]`, `重复项 "${key}"（与第 ${seen.get(lower) + 1} 项重复）`);
    } else {
      seen.set(lower, index);
    }
  });
}

/**
 * @param {object} raw        parsed JSON
 * @param {object} ctx        { configPath, configDir }
 * @returns {{ valid: boolean, errors: Array, warnings: Array, config: object|null }}
 */
function validateConfig(raw, ctx = {}) {
  const v = new Validation();

  if (!isPlainObject(raw)) {
    v.error('ROOT_NOT_OBJECT', '$', '发布配置根节点必须是 JSON 对象');
    return { valid: false, errors: v.errors, warnings: v.warnings, config: null };
  }

  for (const key of Object.keys(raw)) {
    if (!KNOWN_TOP_KEYS.has(key)) {
      v.warn('UNKNOWN_CONFIG_KEY', key, `未知配置字段 "${key}"，已忽略（拼写错误？）`);
    }
  }

  // ---- solution ---------------------------------------------------------
  const solutionRaw = isPlainObject(raw.solution) ? raw.solution : {};
  if (!isPlainObject(raw.solution)) v.error('MISSING_FIELD', 'solution', '缺少 solution 配置');
  const solution = {
    uniqueName: asString(solutionRaw.uniqueName),
    displayName: asString(solutionRaw.displayName),
    version: asString(solutionRaw.version),
  };
  if (!solution.uniqueName) {
    v.error('MISSING_FIELD', 'solution.uniqueName', '缺少解决方案唯一名称 solution.uniqueName');
  }

  // ---- target -----------------------------------------------------------
  const targetRaw = isPlainObject(raw.target) ? raw.target : {};
  if (!isPlainObject(raw.target)) v.error('MISSING_FIELD', 'target', '缺少 target 配置');
  const envRaw = isPlainObject(targetRaw.environment) ? targetRaw.environment : null;
  if (!envRaw) v.error('MISSING_FIELD', 'target.environment', '缺少 target.environment（目标环境标识）');

  const environment = {
    id: envRaw ? asString(envRaw.id) : null,
    name: envRaw ? asString(envRaw.name) : null,
    url: envRaw ? asString(envRaw.url) : null,
  };
  if (envRaw && !environment.id && !environment.name) {
    v.error('MISSING_FIELD', 'target.environment', '目标环境至少需要 id 或 name 之一');
  }

  const snapshotRaw = asString(targetRaw.snapshot);
  const configDir = ctx.configDir || (ctx.configPath ? path.dirname(path.resolve(ctx.configPath)) : process.cwd());
  const snapshotPath = snapshotRaw ? path.resolve(configDir, snapshotRaw) : null;
  const target = { environment, snapshot: snapshotPath, snapshotRaw };

  // ---- checks -----------------------------------------------------------
  let checksRaw = {};
  if (raw.checks !== undefined && !isPlainObject(raw.checks)) {
    v.error('INVALID_CHECK_CONFIG', 'checks', 'checks 必须是对象');
  } else if (isPlainObject(raw.checks)) {
    checksRaw = raw.checks;
  }
  for (const type of Object.keys(checksRaw)) {
    if (!CHECK_TYPES.includes(type)) {
      v.error(
        'UNKNOWN_CHECK_TYPE',
        `checks.${type}`,
        `未知检查类型 "${type}"，可用：${CHECK_TYPES.join(' / ')}`
      );
    }
  }
  const checks = {};
  for (const type of CHECK_TYPES) {
    checks[type] = readCheckToggle(checksRaw[type], type, v);
  }

  // ---- flows ------------------------------------------------------------
  const flowsRaw = raw.flows === undefined ? [] : raw.flows;
  const flows = [];
  if (!Array.isArray(flowsRaw)) {
    v.error('INVALID_FIELD', 'flows', 'flows 必须是数组');
  } else {
    flowsRaw.forEach((item, index) => {
      const at = `flows[${index}]`;
      if (!isPlainObject(item)) {
        v.error('INVALID_FIELD', at, 'Flow 条目必须是对象');
        return;
      }
      const name = asString(item.name) || asString(item.flowName);
      if (!name) {
        v.error('MISSING_FIELD', `${at}.name`, 'Flow 条目缺少 name');
        return;
      }
      flows.push({
        name,
        displayName: asString(item.displayName) || name,
        mustExist: readBoolean(item.mustExist, `${at}.mustExist`, v, true, 'mustExist'),
        mustBeEnabled: readBoolean(item.mustBeEnabled, `${at}.mustBeEnabled`, v, true, 'mustBeEnabled'),
        blocking: readItemBlocking(item.blocking, `${at}.blocking`, v, checks.flows.blocking),
      });
    });
    duplicateCheck(flows, (f) => f.name, 'DUPLICATE_ITEM', v, 'flows');
  }
  if (checks.flows.enabled && flows.length === 0) {
    v.warn('EMPTY_REQUIRED_LIST', 'flows', 'flows 检查已启用，但没有配置任何 Flow');
  }

  // ---- environment variables -------------------------------------------
  const envVarsRaw = raw.environmentVariables === undefined ? [] : raw.environmentVariables;
  const environmentVariables = [];
  if (!Array.isArray(envVarsRaw)) {
    v.error('INVALID_FIELD', 'environmentVariables', 'environmentVariables 必须是数组');
  } else {
    envVarsRaw.forEach((item, index) => {
      const at = `environmentVariables[${index}]`;
      if (!isPlainObject(item)) {
        v.error('INVALID_FIELD', at, '环境变量条目必须是对象');
        return;
      }
      const schemaName = asString(item.schemaName) || asString(item.name);
      if (!schemaName) {
        v.error('MISSING_FIELD', `${at}.schemaName`, '环境变量条目缺少 schemaName');
        return;
      }
      environmentVariables.push({
        schemaName,
        displayName: asString(item.displayName) || schemaName,
        requireCurrentValue: readBoolean(item.requireCurrentValue, `${at}.requireCurrentValue`, v, false, 'requireCurrentValue'),
        sensitive: readBoolean(item.sensitive, `${at}.sensitive`, v, false, 'sensitive'),
        blocking: readItemBlocking(item.blocking, `${at}.blocking`, v, checks.environmentVariables.blocking),
      });
    });
    duplicateCheck(environmentVariables, (e) => e.schemaName, 'DUPLICATE_ITEM', v, 'environmentVariables');
  }
  if (checks.environmentVariables.enabled && environmentVariables.length === 0) {
    v.warn('EMPTY_REQUIRED_LIST', 'environmentVariables', '环境变量检查已启用，但没有配置任何变量');
  }

  // ---- connection references -------------------------------------------
  const connRefsRaw = raw.connectionReferences === undefined ? [] : raw.connectionReferences;
  const connectionReferences = [];
  if (!Array.isArray(connRefsRaw)) {
    v.error('INVALID_FIELD', 'connectionReferences', 'connectionReferences 必须是数组');
  } else {
    connRefsRaw.forEach((item, index) => {
      const at = `connectionReferences[${index}]`;
      if (!isPlainObject(item)) {
        v.error('INVALID_FIELD', at, '连接引用条目必须是对象');
        return;
      }
      const logicalName = asString(item.logicalName) || asString(item.name);
      if (!logicalName) {
        v.error('MISSING_FIELD', `${at}.logicalName`, '连接引用条目缺少 logicalName');
        return;
      }
      connectionReferences.push({
        logicalName,
        displayName: asString(item.displayName) || logicalName,
        requireBound: readBoolean(item.requireBound, `${at}.requireBound`, v, false, 'requireBound'),
        blocking: readItemBlocking(item.blocking, `${at}.blocking`, v, checks.connectionReferences.blocking),
      });
    });
    duplicateCheck(connectionReferences, (c) => c.logicalName, 'DUPLICATE_ITEM', v, 'connectionReferences');
  }

  // ---- dependencies -----------------------------------------------------
  const depsRaw = isPlainObject(raw.dependencies) ? raw.dependencies : {};
  if (raw.dependencies !== undefined && !isPlainObject(raw.dependencies)) {
    v.error('INVALID_FIELD', 'dependencies', 'dependencies 必须是对象');
  }
  const requiredComponents = Array.isArray(depsRaw.requiredComponents)
    ? depsRaw.requiredComponents.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())
    : [];
  const depCheckEnabled = readBoolean(depsRaw.checkEnabled, 'dependencies.checkEnabled', v, true, 'checkEnabled');
  const depBlocking = readItemBlocking(
    depsRaw.blocking,
    'dependencies.blocking',
    v,
    depCheckEnabled ? checks.dependencies.blocking : false
  );
  if (depCheckEnabled === false && depBlocking === true) {
    v.error(
      'INVALID_BLOCKING',
      'dependencies',
      'dependencies.checkEnabled 为 false 却标记为阻断：禁用项不产生 FAIL，无法阻断发布，这是无效配置'
    );
  }
  const dependencies = {
    checkEnabled: depCheckEnabled,
    blocking: depBlocking,
    requiredComponents,
  };

  // ---- manual items -----------------------------------------------------
  const manualItems = [];
  const pushManual = (item, category, itemAt) => {
    const id = asString(item.id) || `${category}-${manualItems.length + 1}`;
    const title = asString(item.title) || id;
    const required = readBoolean(item.required, `${itemAt || `${category}.${id}`}.required`, v, true, 'required');
    const defaultBlocking = required ? checks.manual.blocking : false;
    manualItems.push({
      id,
      title,
      category,
      required,
      blocking: readItemBlocking(item.blocking, `${category}.${id}.blocking`, v, defaultBlocking),
      evidencePath: asString(item.path) || null,
    });
  };

  const collect = (listRaw, category, at) => {
    if (listRaw === undefined) return;
    if (!Array.isArray(listRaw)) {
      v.error('INVALID_FIELD', at, `${at} 必须是数组`);
      return;
    }
    listRaw.forEach((item, index) => {
      const itemAt = `${at}[${index}]`;
      if (!isPlainObject(item)) {
        v.error('INVALID_FIELD', itemAt, '人工事项必须是对象');
        return;
      }
      const id = asString(item.id);
      const title = asString(item.title);
      if (item.id !== undefined && !id) {
        v.error('MISSING_FIELD', `${itemAt}.id`, '人工事项 id 不能为空白');
        return;
      }
      if (item.title !== undefined && !title) {
        v.error('MISSING_FIELD', `${itemAt}.title`, '人工事项 title 不能为空白');
        return;
      }
      if (!id && !title) {
        v.error('MISSING_FIELD', itemAt, '人工事项至少需要 id 或 title');
        return;
      }
      pushManual(item, category, itemAt);
    });
  };

  collect(raw.publishSteps, 'publishSteps', 'publishSteps');
  collect(raw.testEvidence, 'testEvidence', 'testEvidence');
  collect(raw.postReleaseVerification, 'postReleaseVerification', 'postReleaseVerification');
  collect(raw.manualItems, 'manual', 'manualItems');

  for (const single of ['backup', 'rollback']) {
    const value = raw[single];
    if (value === undefined) continue;
    if (typeof value === 'boolean') {
      if (value) pushManual({ id: single, title: single === 'backup' ? '已准备环境备份' : '已确认回滚方案' }, single, single);
      continue;
    }
    if (!isPlainObject(value)) {
      v.error('INVALID_FIELD', single, `${single} 必须是对象或布尔值`);
      continue;
    }
    const reqFlag = readBoolean(value.required, `${single}.required`, v, true, 'required');
    if (reqFlag === false) continue;
    if (value.title !== undefined && !asString(value.title)) {
      v.error('MISSING_FIELD', `${single}.title`, `${single}.title 不能为空白`);
      continue;
    }
    pushManual(
      {
        id: single,
        title: asString(value.title) || (single === 'backup' ? '已准备环境备份' : '已确认回滚方案'),
        required: true,
        blocking: value.blocking,
      },
      single,
      single
    );
    manualItems[manualItems.length - 1].notes = asString(value.notes) || null;
  }

  duplicateCheck(manualItems, (m) => m.id, 'DUPLICATE_ITEM', v, 'manualItems');

  // ---- output / redaction ----------------------------------------------
  if (raw.output !== undefined && !isPlainObject(raw.output)) {
    v.error('INVALID_FIELD', 'output', 'output 必须是对象');
  }
  const outputRaw = isPlainObject(raw.output) ? raw.output : {};
  const output = {
    dir: asString(outputRaw.dir) ? path.resolve(configDir, outputRaw.dir.trim()) : null,
  };
  if (raw.mcp !== undefined && !isPlainObject(raw.mcp)) {
    v.error('INVALID_FIELD', 'mcp', 'mcp 必须是对象');
  }
  const mcpRaw = isPlainObject(raw.mcp) ? raw.mcp : {};
  let mcpTimeoutMs = 15000;
  if (mcpRaw.timeoutMs !== undefined) {
    if (typeof mcpRaw.timeoutMs !== 'number' || !Number.isFinite(mcpRaw.timeoutMs) || mcpRaw.timeoutMs <= 0) {
      v.error('INVALID_FIELD', 'mcp.timeoutMs', 'mcp.timeoutMs 必须是大于 0 的数字');
    } else {
      mcpTimeoutMs = mcpRaw.timeoutMs;
    }
  }
  const mcp = {
    enabled: readBoolean(mcpRaw.enabled, 'mcp.enabled', v, false, 'enabled'),
    bridgeUrl: asString(mcpRaw.bridgeUrl),
    token: asString(mcpRaw.token),
    timeoutMs: mcpTimeoutMs,
  };
  if (raw.redaction !== undefined && !isPlainObject(raw.redaction)) {
    v.error('INVALID_FIELD', 'redaction', 'redaction 必须是对象');
  }
  const redactionRaw = isPlainObject(raw.redaction) ? raw.redaction : {};
  const redaction = {
    enabled: readBoolean(redactionRaw.enabled, 'redaction.enabled', v, true, 'enabled'),
    keys: Array.isArray(redactionRaw.keys) ? redactionRaw.keys.filter((k) => typeof k === 'string') : [],
  };

  const config = {
    schemaVersion: asString(raw.schemaVersion) || '1.0',
    solution,
    target,
    checks,
    flows,
    environmentVariables,
    connectionReferences,
    dependencies,
    manualItems,
    output,
    redaction,
    mcp,
    source: { path: ctx.configPath || null, dir: configDir },
  };

  return { valid: v.valid, errors: v.errors, warnings: v.warnings, config };
}

/** Read + validate a config file. Throws InputError for unreadable/invalid JSON. */
function loadConfigFile(filePath) {
  const abs = path.resolve(String(filePath));
  let text;
  try {
    text = fs.readFileSync(abs, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') {
      throw new InputError('CONFIG_NOT_FOUND', `找不到发布配置: ${abs}`, '请检查 --config 路径；中文/空格路径需要加引号');
    }
    throw new InputError('CONFIG_READ_ERROR', `无法读取发布配置: ${abs} (${e.code || e.message})`);
  }
  const cleaned = text.replace(/^\uFEFF/, '');
  let raw;
  try {
    raw = JSON.parse(cleaned);
  } catch (e) {
    const msg = e.message || '';
    const mLineCol = /\(line (\d+) column (\d+)\)/i.exec(msg);
    const mPos = /position (\d+)/i.exec(msg);
    let where = '';
    if (mLineCol) {
      where = ` (第 ${mLineCol[1]} 行第 ${mLineCol[2]} 列)`;
    } else if (mPos) {
      const pos = Number(mPos[1]);
      const before = cleaned.slice(0, pos);
      where = ` (第 ${before.split('\n').length} 行)`;
    }
    throw new InputError('CONFIG_INVALID_JSON', `发布配置 JSON 解析失败${where}: ${e.message}`);
  }
  const result = validateConfig(raw, { configPath: abs, configDir: path.dirname(abs) });
  result.configPath = abs;
  return result;
}

module.exports = {
  CHECK_TYPES,
  DEFAULT_CHECKS,
  validateConfig,
  loadConfigFile,
  isPlainObject,
};
