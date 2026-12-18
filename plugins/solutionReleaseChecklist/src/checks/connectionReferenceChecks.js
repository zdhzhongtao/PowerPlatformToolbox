'use strict';

/**
 * checks/connectionReferenceChecks.js
 * 必需连接引用是否存在；有可靠数据时检查是否已绑定。
 * 绑定信息不可读 -> NOT_CHECKED（不猜）。
 */

const { STATUS, createResult } = require('./result');

function disabledResult() {
  return createResult({
    id: 'connectionReferences:disabled',
    category: 'connectionReferences',
    title: '连接引用检查（未启用）',
    status: STATUS.NOT_CHECKED,
    blocking: false,
    message: '配置中禁用了 connectionReferences 检查',
    source: 'config',
  });
}

function findRef(items, logicalName) {
  const lower = logicalName.toLowerCase();
  return items.find((c) => String(c.logicalName).toLowerCase() === lower) || null;
}

async function runConnectionReferenceChecks(ctx) {
  const cfg = ctx.config.checks.connectionReferences;
  if (!cfg.enabled) return [disabledResult()];

  const wanted = ctx.config.connectionReferences;
  if (!wanted.length) {
    return [
      createResult({
        id: 'connectionReferences:none',
        category: 'connectionReferences',
        title: '连接引用检查',
        status: STATUS.NOT_CHECKED,
        blocking: cfg.blocking,
        message: '配置中没有需要检查的连接引用',
        evidenceSummary: 'connectionReferences 列表为空',
        source: 'config',
      }),
    ];
  }

  let data;
  try {
    data = await ctx.data.getConnectionReferences();
  } catch (e) {
    data = { available: false, reason: e.message, items: [] };
  }

  if (!data.available) {
    return wanted.map((item) =>
      createResult({
        id: `connref:${item.logicalName}`,
        category: 'connectionReferences',
        title: `连接引用：${item.displayName}`,
        status: STATUS.NOT_CHECKED,
        blocking: item.blocking,
        message: `无法读取连接引用数据：${data.reason || '数据源不可用'}`,
        evidenceSummary: '没有可用证据，不能判定存在性',
        source: ctx.data.source,
        error: data.reason || '数据源不可用',
      })
    );
  }

  const results = [];
  for (const item of wanted) {
    const hit = findRef(data.items, item.logicalName);
    const id = `connref:${item.logicalName}`;
    const title = `连接引用：${item.displayName}`;

    if (!hit) {
      results.push(
        createResult({
          id,
          category: 'connectionReferences',
          title,
          status: item.blocking ? STATUS.FAIL : STATUS.WARN,
          blocking: item.blocking,
          message: `目标环境中未找到连接引用 "${item.logicalName}"`,
          evidenceSummary: `已检查 ${data.items.length} 个连接引用，未匹配到 ${item.logicalName}`,
          source: ctx.data.source,
          error: 'CONNREF_MISSING',
        })
      );
      continue;
    }

    if (!item.requireBound) {
      results.push(
        createResult({
          id,
          category: 'connectionReferences',
          title,
          status: STATUS.PASS,
          blocking: item.blocking,
          message: '连接引用存在（配置未要求绑定状态）',
          evidenceSummary: `连接引用存在${hit.connectionId ? '，已有 connectionId' : ''}`,
          source: ctx.data.source,
          link: hit.link,
        })
      );
      continue;
    }

    if (!hit.bindingKnown) {
      results.push(
        createResult({
          id,
          category: 'connectionReferences',
          title,
          status: STATUS.NOT_CHECKED,
          blocking: item.blocking,
          message: '连接引用存在，但数据源未提供绑定状态，无法判定是否已绑定',
          evidenceSummary: '缺少 connectionId / isBound 字段',
          source: ctx.data.source,
          link: hit.link,
          error: 'CONNREF_BINDING_UNKNOWN',
        })
      );
      continue;
    }

    if (hit.isBound) {
      results.push(
        createResult({
          id,
          category: 'connectionReferences',
          title,
          status: STATUS.PASS,
          blocking: item.blocking,
          message: '连接引用存在且已绑定连接',
          evidenceSummary: `connectionId ${hit.connectionId || '(已绑定)'}`,
          source: ctx.data.source,
          link: hit.link,
        })
      );
    } else {
      results.push(
        createResult({
          id,
          category: 'connectionReferences',
          title,
          status: item.blocking ? STATUS.FAIL : STATUS.WARN,
          blocking: item.blocking,
          message: '连接引用存在但未绑定连接',
          evidenceSummary: 'connectionId 为空',
          source: ctx.data.source,
          link: hit.link,
          error: 'CONNREF_UNBOUND',
        })
      );
    }
  }
  return results;
}

module.exports = { runConnectionReferenceChecks, findRef };
