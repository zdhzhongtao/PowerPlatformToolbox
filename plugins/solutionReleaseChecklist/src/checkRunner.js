'use strict';

/**
 * checkRunner.js
 * 执行顺序固定：配置 -> Flow -> 环境变量 -> 连接引用 -> 依赖 -> 人工事项。
 * 离线快照与实时数据源走同一套检查模块，只有 data 对象不同。
 */

const pkg = require('../package.json');
const { runConfigChecks } = require('./checks/configChecks');
const { runFlowChecks } = require('./checks/flowChecks');
const { runEnvironmentVariableChecks } = require('./checks/environmentVariableChecks');
const { runConnectionReferenceChecks } = require('./checks/connectionReferenceChecks');
const { runDependencyChecks } = require('./checks/dependencyChecks');
const { runManualChecks } = require('./checks/manualChecks');
const { summarize } = require('./resultSummary');

function describeDataSource(data) {
  if (!data) return { kind: 'none', label: '无数据源', source: 'none' };
  const base = {
    kind: data.kind || 'unknown',
    label: data.label || data.kind || 'unknown',
    source: data.source || data.kind || 'unknown',
  };
  if (data.kind === 'snapshot') {
    base.path = data.path || null;
    base.capturedAt = data.capturedAt || null;
  }
  if (typeof data.describe === 'function') base.capability = data.describe();
  return base;
}

function normStr(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normUrl(value) {
  return normStr(value).replace(/\/+$/, '');
}

function crossValidateSnapshot(config, data) {
  const warnings = [];
  if (!data || data.kind !== 'snapshot') return warnings;
  const snap = data.snapshot && typeof data.snapshot === 'object' ? data.snapshot : null;
  const snapEnv = data.environment || (snap && snap.environment && typeof snap.environment === 'object' ? snap.environment : null);
  const cfgEnv = config && config.target && config.target.environment;

  if (snapEnv && cfgEnv) {
    if (normStr(snapEnv.id) && normStr(cfgEnv.id) && normStr(snapEnv.id) !== normStr(cfgEnv.id)) {
      warnings.push({
        code: 'SNAPSHOT_ENV_MISMATCH',
        path: 'snapshot.environment.id',
        message: `快照环境 ID (${snapEnv.id}) 与配置目标环境 ID (${cfgEnv.id}) 不一致，请确认未选错快照`,
      });
    } else if (normStr(snapEnv.name) && normStr(cfgEnv.name) && normStr(snapEnv.name) !== normStr(cfgEnv.name)) {
      warnings.push({
        code: 'SNAPSHOT_ENV_MISMATCH',
        path: 'snapshot.environment.name',
        message: `快照环境名称 (${snapEnv.name}) 与配置目标环境名称 (${cfgEnv.name}) 不一致，请确认未选错快照`,
      });
    }
    if (normUrl(snapEnv.url) && normUrl(cfgEnv.url) && normUrl(snapEnv.url) !== normUrl(cfgEnv.url)) {
      warnings.push({
        code: 'SNAPSHOT_ENV_MISMATCH',
        path: 'snapshot.environment.url',
        message: `快照环境地址 (${snapEnv.url}) 与配置目标环境地址 (${cfgEnv.url}) 不一致，请确认未选错快照`,
      });
    }
  }

  const snapSol = snap && snap.solution && typeof snap.solution === 'object' ? snap.solution : null;
  const cfgSol = config && config.solution;
  if (snapSol && cfgSol && normStr(snapSol.uniqueName) && normStr(cfgSol.uniqueName) && normStr(snapSol.uniqueName) !== normStr(cfgSol.uniqueName)) {
    warnings.push({
      code: 'SNAPSHOT_SOLUTION_MISMATCH',
      path: 'snapshot.solution.uniqueName',
      message: `快照解决方案 (${snapSol.uniqueName}) 与配置解决方案 (${cfgSol.uniqueName}) 不一致，请确认未选错快照`,
    });
  }

  return warnings;
}

/**
 * @param {object} opts
 *   config            normalised config (configValidator)
 *   validation        { errors, warnings }
 *   data              data source (SnapshotDataSource | McpDataverseClient | UnavailableDataSource)
 *   manualResults     { items: {...} }
 *   configPath        absolute path (for display)
 * @returns {Promise<object>} result document
 */
async function runChecks(opts) {
  const config = opts.config;
  const rawValidation = opts.validation || { errors: [], warnings: [] };
  const data = opts.data;
  const manualResults = opts.manualResults || { items: {} };
  const configPath = opts.configPath || config.source.path || null;

  const hasErrors = Boolean(rawValidation.errors && rawValidation.errors.length);
  const crossWarnings = hasErrors ? [] : crossValidateSnapshot(config, data);
  const validation = {
    errors: rawValidation.errors || [],
    warnings: (rawValidation.warnings || []).concat(crossWarnings),
  };

  const ctx = { config, validation, data, manualResults, configPath };

  let results;
  if (hasErrors) {
    // 配置错误时绝不访问环境：只返回配置检查结果。
    results = runConfigChecks(ctx);
  } else {
    results = [
      ...runConfigChecks(ctx),
      ...(await runFlowChecks(ctx)),
      ...(await runEnvironmentVariableChecks(ctx)),
      ...(await runConnectionReferenceChecks(ctx)),
      ...(await runDependencyChecks(ctx)),
      ...runManualChecks(ctx),
    ];
  }

  const summary = summarize(results);

  return {
    tool: 'solution-release-checklist',
    version: pkg.version,
    generatedAt: new Date().toISOString(),
    configPath,
    solution: config.solution,
    target: config.target,
    dataSource: describeDataSource(data),
    validation: {
      valid: !hasErrors,
      errors: validation.errors,
      warnings: validation.warnings,
    },
    results,
    summary,
    manual: {
      total: config.manualItems.length,
      confirmed: config.manualItems.filter((i) => {
        const c = manualResults.items && manualResults.items[i.id];
        return c && c.confirmed === true;
      }).length,
      pending: results.filter((r) => r.status === 'MANUAL').length,
    },
  };
}

module.exports = { runChecks, describeDataSource };
