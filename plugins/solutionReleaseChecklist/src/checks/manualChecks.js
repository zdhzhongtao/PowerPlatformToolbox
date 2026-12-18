'use strict';

/**
 * checks/manualChecks.js
 * 人工事项：发布步骤、测试证据、备份、回滚、发布后验证。
 *
 * 规则：
 *   - 只有人工结论文件中 confirmed === true 才算通过；程序从不自动确认。
 *   - 配置了测试证据路径的，按文件是否真实存在判定（这是可验证的证据）。
 *   - 未确认 -> MANUAL，总体结论为 PENDING（当其为阻断项时）。
 */

const fs = require('fs');
const path = require('path');
const { STATUS, createResult } = require('./result');

function disabledResult() {
  return createResult({
    id: 'manual:disabled',
    category: 'manual',
    title: '人工事项检查（未启用）',
    status: STATUS.NOT_CHECKED,
    blocking: false,
    message: '配置中禁用了 manual 检查',
    source: 'config',
  });
}

function resolveEvidence(evidencePath, configDir) {
  if (!evidencePath) return null;
  return path.isAbsolute(evidencePath) ? evidencePath : path.resolve(configDir || process.cwd(), evidencePath);
}

function evidenceExists(evidencePath, configDir) {
  const abs = resolveEvidence(evidencePath, configDir);
  if (!abs) return { configured: false, exists: false, abs: null, isDirectory: false };
  try {
    const stat = fs.statSync(abs);
    return { configured: true, exists: stat.isFile(), abs, isDirectory: stat.isDirectory() };
  } catch {
    return { configured: true, exists: false, abs, isDirectory: false };
  }
}

function runManualChecks(ctx) {
  const cfg = ctx.config.checks.manual;
  if (!cfg.enabled) return [disabledResult()];

  const items = ctx.config.manualItems;
  if (!items.length) {
    return [
      createResult({
        id: 'manual:none',
        category: 'manual',
        title: '人工事项',
        status: STATUS.NOT_CHECKED,
        blocking: cfg.blocking,
        message: '配置中没有人工事项',
        evidenceSummary: 'publishSteps / testEvidence / backup / rollback / postReleaseVerification 均为空',
        source: 'config',
      }),
    ];
  }

  const confirmations = (ctx.manualResults && ctx.manualResults.items) || {};
  const configDir = ctx.config.source.dir;
  const results = [];

  for (const item of items) {
    const id = `manual:${item.id}`;
    const title = `${item.title}`;
    const evidence = evidenceExists(item.evidencePath, configDir);

    // 1) 真实存在的测试证据文件就是证据
    if (evidence.configured && evidence.exists) {
      results.push(
        createResult({
          id,
          category: 'manual',
          title,
          status: STATUS.PASS,
          blocking: item.blocking,
          message: '测试证据文件存在',
          evidenceSummary: evidence.abs,
          source: 'file',
          link: null,
        })
      );
      continue;
    }

    if (evidence.configured && !evidence.exists) {
      results.push(
        createResult({
          id,
          category: 'manual',
          title,
          status: item.blocking ? STATUS.FAIL : STATUS.WARN,
          blocking: item.blocking,
          message: evidence.isDirectory
            ? `配置的测试证据路径是目录而非文件：${evidence.abs}`
            : `配置的测试证据文件不存在：${evidence.abs}`,
          evidenceSummary: '证据缺失，不能视为已提供测试证据',
          source: 'file',
          error: 'EVIDENCE_FILE_MISSING',
        })
      );
      continue;
    }

    // 2) 人工结论
    const confirmation = confirmations[item.id];
    if (confirmation && confirmation.confirmed === true) {
      const by = confirmation.confirmedBy ? `确认人 ${confirmation.confirmedBy}` : '确认人未填写';
      const at = confirmation.confirmedAt ? `，时间 ${confirmation.confirmedAt}` : '';
      const note = confirmation.note ? `，备注：${confirmation.note}` : '';
      results.push(
        createResult({
          id,
          category: 'manual',
          title,
          status: STATUS.PASS,
          blocking: item.blocking,
          message: '已人工确认',
          evidenceSummary: `${by}${at}${note}`,
          source: 'manual',
        })
      );
      continue;
    }

    results.push(
      createResult({
        id,
        category: 'manual',
        title,
        status: STATUS.MANUAL,
        blocking: item.blocking,
        message: item.required ? '待人工确认（必填）' : '待人工确认（非必填）',
        evidenceSummary: item.notes || '尚无人工结论',
        source: 'manual',
      })
    );
  }

  return results;
}

module.exports = { runManualChecks, evidenceExists, resolveEvidence };
