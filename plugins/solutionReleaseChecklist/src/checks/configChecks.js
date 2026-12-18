'use strict';

/**
 * checks/configChecks.js
 * Surfaces the local configuration validation as a first-class check result.
 * Config errors normally abort the run before this point; when the runner is
 * invoked with an already-validated config, this reports PASS/WARN.
 */

const { STATUS, CATEGORY_LABELS, createResult } = require('./result');

function runConfigChecks(ctx) {
  const checkCfg = ctx.config.checks.config;
  if (!checkCfg.enabled) {
    return [
      createResult({
        id: 'config:disabled',
        category: 'config',
        title: '本地配置校验（未启用）',
        status: STATUS.NOT_CHECKED,
        blocking: false,
        message: '配置中禁用了 config 检查',
        source: 'config',
      }),
    ];
  }

  const errors = (ctx.validation && ctx.validation.errors) || [];
  const warnings = (ctx.validation && ctx.validation.warnings) || [];
  const enabledCategories = Object.entries(ctx.config.checks)
    .filter(([, v]) => v.enabled)
    .map(([k]) => k);
  const blockingCategories = Object.entries(ctx.config.checks)
    .filter(([, v]) => v.enabled && v.blocking)
    .map(([k]) => k);

  const evidence = `配置：${ctx.configPath || '(内存)'}；启用检查 ${enabledCategories.length} 类（阻断 ${blockingCategories.length} 类）；Flow ${ctx.config.flows.length} 个，环境变量 ${ctx.config.environmentVariables.length} 个，连接引用 ${ctx.config.connectionReferences.length} 个，人工事项 ${ctx.config.manualItems.length} 个`;

  if (errors.length) {
    return [
      createResult({
        id: 'config:valid',
        category: 'config',
        title: '发布配置有效性',
        status: STATUS.FAIL,
        blocking: checkCfg.blocking,
        message: `配置存在 ${errors.length} 处错误，必须先修正`,
        evidenceSummary: errors.map((e) => `${e.path}: ${e.message}`).join('；'),
        source: 'config',
        error: errors[0].message,
      }),
    ];
  }

  const hasWarnings = warnings.length > 0;
  return [
    createResult({
      id: 'config:valid',
      category: 'config',
      title: '发布配置有效性',
      status: hasWarnings ? STATUS.WARN : STATUS.PASS,
      // Warnings surface configuration tips without silently flipping PASS into PENDING.
      blocking: hasWarnings ? false : checkCfg.blocking,
      message: hasWarnings
        ? `配置校验通过，但有 ${warnings.length} 条提示：${warnings.map((w) => w.message).join('；')}`
        : '配置校验通过：必填字段完整、无重复项、无未知检查类型',
      evidenceSummary: evidence,
      source: 'config',
    }),
  ];
}


module.exports = { runConfigChecks, CATEGORY_LABELS };
