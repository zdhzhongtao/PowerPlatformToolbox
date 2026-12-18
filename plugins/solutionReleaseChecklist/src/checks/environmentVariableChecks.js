'use strict';

/**
 * checks/environmentVariableChecks.js
 * 环境变量定义是否存在 + 按配置检查当前值是否存在。
 *
 * 永远不输出变量的实际值：证据摘要只写"已配置 / 未配置"。
 */

const { STATUS, createResult } = require('./result');
const { describeConfigured } = require('../redact');

function disabledResult() {
  return createResult({
    id: 'environmentVariables:disabled',
    category: 'environmentVariables',
    title: '环境变量检查（未启用）',
    status: STATUS.NOT_CHECKED,
    blocking: false,
    message: '配置中禁用了 environmentVariables 检查',
    source: 'config',
  });
}

function findVar(items, schemaName) {
  const lower = schemaName.toLowerCase();
  return items.find((v) => String(v.schemaName).toLowerCase() === lower) || null;
}

async function runEnvironmentVariableChecks(ctx) {
  const cfg = ctx.config.checks.environmentVariables;
  if (!cfg.enabled) return [disabledResult()];

  const wanted = ctx.config.environmentVariables;
  if (!wanted.length) {
    return [
      createResult({
        id: 'environmentVariables:none',
        category: 'environmentVariables',
        title: '环境变量检查',
        status: STATUS.NOT_CHECKED,
        blocking: cfg.blocking,
        message: '配置中没有需要检查的环境变量',
        evidenceSummary: 'environmentVariables 列表为空',
        source: 'config',
      }),
    ];
  }

  let data;
  try {
    data = await ctx.data.getEnvironmentVariables();
  } catch (e) {
    data = { available: false, reason: e.message, items: [] };
  }

  if (!data.available) {
    return wanted.map((item) =>
      createResult({
        id: `envvar:${item.schemaName}`,
        category: 'environmentVariables',
        title: `环境变量：${item.displayName}`,
        status: STATUS.NOT_CHECKED,
        blocking: item.blocking,
        message: `无法读取环境变量数据：${data.reason || '数据源不可用'}`,
        evidenceSummary: '没有可用证据，不能判定定义或当前值',
        source: ctx.data.source,
        error: data.reason || '数据源不可用',
      })
    );
  }

  const results = [];
  for (const item of wanted) {
    const hit = findVar(data.items, item.schemaName);
    const title = `环境变量：${item.displayName}`;
    const id = `envvar:${item.schemaName}`;

    if (!hit) {
      results.push(
        createResult({
          id,
          category: 'environmentVariables',
          title,
          status: item.blocking ? STATUS.FAIL : STATUS.WARN,
          blocking: item.blocking,
          message: `目标环境中未找到环境变量定义 "${item.schemaName}"`,
          evidenceSummary: `已检查 ${data.items.length} 个环境变量定义，未匹配到 ${item.schemaName}`,
          source: ctx.data.source,
          error: 'ENVVAR_MISSING',
        })
      );
      continue;
    }

    const hasValue = hit.hasCurrentValue === true;
    const evidence = `定义存在；当前值：${describeConfigured(hasValue)}`;

    if (item.requireCurrentValue && !hasValue) {
      results.push(
        createResult({
          id,
          category: 'environmentVariables',
          title,
          status: item.blocking ? STATUS.FAIL : STATUS.WARN,
          blocking: item.blocking,
          message: `环境变量 "${item.schemaName}" 缺少当前值`,
          evidenceSummary: evidence,
          source: ctx.data.source,
          link: hit.link,
          error: 'ENVVAR_VALUE_MISSING',
        })
      );
      continue;
    }

    results.push(
      createResult({
        id,
        category: 'environmentVariables',
        title,
        status: STATUS.PASS,
        blocking: item.blocking,
        message: item.requireCurrentValue
          ? `定义存在且当前值已配置`
          : `定义存在（配置未要求当前值）`,
        evidenceSummary: evidence,
        source: ctx.data.source,
        link: hit.link,
      })
    );
  }
  return results;
}

module.exports = { runEnvironmentVariableChecks, findVar };
