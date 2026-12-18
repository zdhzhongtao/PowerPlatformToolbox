'use strict';

/**
 * resultSummary.js
 * 总体结论计算。规则集中在这里，报告只负责展示，避免两处逻辑漂移。
 *
 *   1. 任一「阻断项」为 FAIL            -> 总体 FAIL
 *   2. 无阻断失败，但存在阻断项 MANUAL / NOT_CHECKED / WARN -> 总体 PENDING
 *   3. 所有阻断项通过（PASS）           -> 总体 PASS
 *
 * 非阻断项的 FAIL/WARN 不影响总体结论，但会被单独统计并在解释中列出，
 * 不允许被 PASS 掩盖。
 */

const STATUSES = ['PASS', 'WARN', 'FAIL', 'MANUAL', 'NOT_CHECKED'];

function summarize(results = []) {
  const counts = {};
  for (const s of STATUSES) counts[s] = 0;
  for (const r of results) {
    if (counts[r.status] === undefined) counts[r.status] = 0;
    counts[r.status] += 1;
  }

  const blocking = results.filter((r) => r.blocking);
  const blockingFail = blocking.filter((r) => r.status === 'FAIL');
  const blockingManual = blocking.filter((r) => r.status === 'MANUAL');
  const blockingNotChecked = blocking.filter((r) => r.status === 'NOT_CHECKED');
  const blockingWarn = blocking.filter((r) => r.status === 'WARN');
  const nonBlockingFail = results.filter((r) => !r.blocking && r.status === 'FAIL');
  const nonBlockingWarn = results.filter((r) => !r.blocking && r.status === 'WARN');

  let verdict;
  const reasons = [];

  if (blockingFail.length) {
    verdict = 'FAIL';
    reasons.push(
      `总体 FAIL：${blockingFail.length} 个阻断项为 FAIL（${blockingFail.map((r) => r.id).join(', ')}）。规则：任一阻断项失败即判失败。`
    );
  } else if (blockingManual.length || blockingNotChecked.length || blockingWarn.length) {
    verdict = 'PENDING';
    const parts = [];
    if (blockingManual.length) parts.push(`${blockingManual.length} 个必填人工事项待确认（${blockingManual.map((r) => r.id).join(', ')}）`);
    if (blockingNotChecked.length) parts.push(`${blockingNotChecked.length} 个阻断项未检查（${blockingNotChecked.map((r) => r.id).join(', ')}）`);
    if (blockingWarn.length) parts.push(`${blockingWarn.length} 个阻断项为 WARN（${blockingWarn.map((r) => r.id).join(', ')}）`);
    reasons.push(`总体 PENDING：没有阻断失败，但存在 ${parts.join('；')}。规则：所需证据未齐备前不放行。`);
  } else {
    verdict = 'PASS';
    reasons.push(
      `总体 PASS：${blocking.length} 个阻断项全部通过（PASS ${blocking.filter((r) => r.status === 'PASS').length} 个）。`
    );
  }

  if (nonBlockingFail.length) {
    reasons.push(
      `另有 ${nonBlockingFail.length} 个非阻断项为 FAIL（${nonBlockingFail.map((r) => r.id).join(', ')}），按配置不影响总体结论，但需要人工判断是否放行。`
    );
  }
  if (nonBlockingWarn.length) {
    reasons.push(`非阻断 WARN ${nonBlockingWarn.length} 个，已单独统计。`);
  }
  if (blocking.length === 0) {
    reasons.push('注意：没有启用任何阻断项，因此总体结论为 PASS；这不等同于发布已就绪。');
  }

  return {
    verdict,
    counts,
    blocking: {
      total: blocking.length,
      passed: blocking.filter((r) => r.status === 'PASS').length,
      failed: blockingFail.length,
      manual: blockingManual.length,
      notChecked: blockingNotChecked.length,
      warn: blockingWarn.length,
    },
    nonBlocking: {
      total: results.length - blocking.length,
      failed: nonBlockingFail.length,
      warn: nonBlockingWarn.length,
    },
    reasons,
    explanation: reasons.join(' '),
    blockingFailures: blockingFail.map((r) => r.id),
    pendingItems: blockingManual.concat(blockingNotChecked, blockingWarn).map((r) => r.id),
  };
}

/** Exit code mapping used by the CLI: PASS 0, FAIL 1, PENDING 2. */
function verdictExitCode(verdict) {
  if (verdict === 'PASS') return 0;
  if (verdict === 'FAIL') return 1;
  return 2;
}

module.exports = { summarize, verdictExitCode, STATUSES };
