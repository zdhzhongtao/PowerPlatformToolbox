'use strict';

/**
 * checks/dependencyChecks.js
 * 解决方案依赖检查。
 *
 * 没有可靠依赖数据时输出 NOT_CHECKED —— 绝不凭配置里的期望值伪造"依赖齐全"。
 */

const { STATUS, createResult } = require('./result');

function disabledResult() {
  return createResult({
    id: 'dependencies:disabled',
    category: 'dependencies',
    title: '解决方案依赖检查（未启用）',
    status: STATUS.NOT_CHECKED,
    blocking: false,
    message: '配置中禁用了 dependencies 检查',
    source: 'config',
  });
}

async function runDependencyChecks(ctx) {
  const cfg = ctx.config.checks.dependencies;
  if (!cfg.enabled) return [disabledResult()];

  const depsCfg = ctx.config.dependencies;
  if (!depsCfg.checkEnabled) {
    return [
      createResult({
        id: 'dependencies:summary',
        category: 'dependencies',
        title: `解决方案依赖：${ctx.config.solution.uniqueName}`,
        status: STATUS.NOT_CHECKED,
        blocking: depsCfg.blocking,
        message: '配置中关闭了依赖检查（dependencies.checkEnabled=false）',
        evidenceSummary: '未执行依赖分析',
        source: 'config',
      }),
    ];
  }

  let data;
  try {
    data = await ctx.data.getSolutionDependencies(ctx.config.solution.uniqueName);
  } catch (e) {
    data = { available: false, reason: e.message, deps: [], missing: [] };
  }

  if (!data.available) {
    return [
      createResult({
        id: 'dependencies:summary',
        category: 'dependencies',
        title: `解决方案依赖：${ctx.config.solution.uniqueName}`,
        status: STATUS.NOT_CHECKED,
        blocking: depsCfg.blocking,
        message: `没有可靠的依赖数据：${data.reason || '数据源不可用'}`,
        evidenceSummary: '未伪造依赖结论；需要 MCP 依赖查询能力或快照中的 solution.dependencies',
        source: ctx.data.source,
        error: data.reason || 'DEPENDENCY_DATA_UNAVAILABLE',
      }),
    ];
  }

  const results = [];
  const missing = data.missing || [];
  const blocking = depsCfg.blocking;

  if (missing.length) {
    results.push(
      createResult({
        id: 'dependencies:summary',
        category: 'dependencies',
        title: '缺失的解决方案依赖',
        status: blocking ? STATUS.FAIL : STATUS.WARN,
        blocking,
        message: `存在 ${missing.length} 个缺失依赖：${missing.map((d) => d.required).join(', ')}`,
        evidenceSummary: `已检查 ${data.deps.length} 个依赖项（来源 ${ctx.data.label}）`,
        source: ctx.data.source,
        error: 'DEPENDENCY_MISSING',
      })
    );
  } else {
    results.push(
      createResult({
        id: 'dependencies:summary',
        category: 'dependencies',
        title: '缺失的解决方案依赖',
        status: STATUS.PASS,
        blocking,
        message: data.deps.length ? `未发现缺失依赖（共 ${data.deps.length} 个依赖项）` : '未发现缺失依赖',
        evidenceSummary: `来源 ${ctx.data.label}${data.solution && data.solution.version ? `，解决方案版本 ${data.solution.version}` : ''}`,
        source: ctx.data.source,
      })
    );
  }

  for (const component of depsCfg.requiredComponents) {
    const hit = (data.deps || []).find((d) => String(d.required || '').toLowerCase() === component.toLowerCase());
    if (!hit) {
      results.push(
        createResult({
          id: `dependencies:component:${component}`,
          category: 'dependencies',
          title: `必需组件：${component}`,
          status: STATUS.NOT_CHECKED,
          blocking,
          message: `依赖数据中没有 "${component}"，无法确认它是否随解决方案一同发布`,
          evidenceSummary: '缺少该组件的明确证据，不做推断',
          source: ctx.data.source,
          error: 'COMPONENT_NOT_IN_DEPENDENCY_DATA',
        })
      );
      continue;
    }
    results.push(
      createResult({
        id: `dependencies:component:${component}`,
        category: 'dependencies',
        title: `必需组件：${component}`,
        status: hit.missing ? (blocking ? STATUS.FAIL : STATUS.WARN) : STATUS.PASS,
        blocking,
        message: hit.missing ? `组件 "${component}" 标记为缺失` : `组件 "${component}" 已包含`,
        evidenceSummary: `类型 ${hit.type || '未标注'}`,
        source: ctx.data.source,
        error: hit.missing ? 'COMPONENT_MISSING' : null,
      })
    );
  }

  return results;
}

module.exports = { runDependencyChecks };
