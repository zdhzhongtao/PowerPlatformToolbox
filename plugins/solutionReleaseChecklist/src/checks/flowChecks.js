'use strict';

/**
 * checks/flowChecks.js
 * Flow 是否存在 / 是否启用。
 *
 * 状态判定严格按证据：
 *   - 有 Flow 且状态明确满足要求 -> PASS
 *   - 缺失或未启用（按配置要求）-> FAIL（或非阻断时 WARN，由 blocking 决定）
 *   - 状态字段无法识别 -> NOT_CHECKED（绝不猜成"已启用"）
 *   - 数据源不可用 -> NOT_CHECKED
 */

const { STATUS, createResult } = require('./result');

function disabledResult() {
  return createResult({
    id: 'flows:disabled',
    category: 'flows',
    title: 'Flow 状态检查（未启用）',
    status: STATUS.NOT_CHECKED,
    blocking: false,
    message: '配置中禁用了 flows 检查',
    source: 'config',
  });
}

function findFlow(items, wanted) {
  const lower = wanted.toLowerCase();
  return items.find((f) => {
    return [f.name, f.displayName, f.workflowId].filter(Boolean).some((v) => String(v).toLowerCase() === lower);
  }) || null;
}

function failureStatus(blocking) {
  return blocking ? STATUS.FAIL : STATUS.WARN;
}

/**
 * @param {object} ctx { config, data }
 * @returns {Promise<Array>} CheckResult[]
 */
async function runFlowChecks(ctx) {
  const cfg = ctx.config.checks.flows;
  if (!cfg.enabled) return [disabledResult()];

  const wanted = ctx.config.flows;
  if (!wanted.length) {
    return [
      createResult({
        id: 'flows:none',
        category: 'flows',
        title: 'Flow 状态检查',
        status: STATUS.NOT_CHECKED,
        blocking: cfg.blocking,
        message: '配置中没有需要检查的 Flow',
        evidenceSummary: 'flows 列表为空',
        source: 'config',
      }),
    ];
  }

  let data;
  try {
    data = await ctx.data.getFlows();
  } catch (e) {
    data = { available: false, reason: e.message, items: [] };
  }

  if (!data.available) {
    return wanted.map((flow) =>
      createResult({
        id: `flow:${flow.name}`,
        category: 'flows',
        title: `Flow 是否存在并启用：${flow.displayName}`,
        status: STATUS.NOT_CHECKED,
        blocking: flow.blocking,
        message: `无法读取 Flow 数据：${data.reason || '数据源不可用'}`,
        evidenceSummary: '没有可用证据，不能判定存在性或启停状态',
        source: ctx.data.source,
        error: data.reason || '数据源不可用',
      })
    );
  }

  const results = [];
  for (const flow of wanted) {
    const hit = findFlow(data.items, flow.name) || findFlow(data.items, flow.displayName);

    if (!hit) {
      const status = flow.mustExist ? failureStatus(flow.blocking) : STATUS.PASS;
      results.push(
        createResult({
          id: `flow:${flow.name}`,
          category: 'flows',
          title: `Flow 是否存在并启用：${flow.displayName}`,
          status,
          blocking: flow.blocking,
          message: flow.mustExist
            ? `目标环境中未找到 Flow "${flow.name}"`
            : `Flow "${flow.name}" 不存在，但配置未要求必须存在`,
          evidenceSummary: `已检查 ${data.items.length} 个 Flow（来源 ${ctx.data.label}），未匹配到 ${flow.name}`,
          source: ctx.data.source,
          link: null,
          error: flow.mustExist ? 'FLOW_MISSING' : null,
        })
      );
      continue;
    }

    const baseEvidence = `匹配 "${hit.name}"${hit.workflowId ? `（workflowId ${hit.workflowId}）` : ''}，状态 ${hit.state || '未知'}`;

    if (!flow.mustBeEnabled) {
      results.push(
        createResult({
          id: `flow:${flow.name}`,
          category: 'flows',
          title: `Flow 是否存在并启用：${flow.displayName}`,
          status: STATUS.PASS,
          blocking: flow.blocking,
          message: `Flow 存在；配置不要求启用，当前状态 ${hit.state || '未知'}`,
          evidenceSummary: baseEvidence,
          source: ctx.data.source,
          link: hit.link,
        })
      );
      continue;
    }

    if (!hit.stateKnown) {
      results.push(
        createResult({
          id: `flow:${flow.name}`,
          category: 'flows',
          title: `Flow 是否存在并启用：${flow.displayName}`,
          status: STATUS.NOT_CHECKED,
          blocking: flow.blocking,
          message: `Flow 存在，但状态 "${hit.state || '(缺失)'}" 无法识别，不能判定是否已启用`,
          evidenceSummary: baseEvidence,
          source: ctx.data.source,
          link: hit.link,
          error: 'FLOW_STATE_UNKNOWN',
        })
      );
      continue;
    }

    if (hit.enabled) {
      results.push(
        createResult({
          id: `flow:${flow.name}`,
          category: 'flows',
          title: `Flow 是否存在并启用：${flow.displayName}`,
          status: STATUS.PASS,
          blocking: flow.blocking,
          message: 'Flow 存在且已启用',
          evidenceSummary: baseEvidence,
          source: ctx.data.source,
          link: hit.link,
        })
      );
    } else {
      results.push(
        createResult({
          id: `flow:${flow.name}`,
          category: 'flows',
          title: `Flow 是否存在并启用：${flow.displayName}`,
          status: failureStatus(flow.blocking),
          blocking: flow.blocking,
          message: `Flow 存在但未启用（状态 ${hit.state}）`,
          evidenceSummary: baseEvidence,
          source: ctx.data.source,
          link: hit.link,
          error: 'FLOW_NOT_ENABLED',
        })
      );
    }
  }
  return results;
}

module.exports = { runFlowChecks, findFlow };
