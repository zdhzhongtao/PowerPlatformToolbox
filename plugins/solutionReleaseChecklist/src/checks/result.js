'use strict';

/**
 * checks/result.js
 * One place that defines what a CheckResult looks like, so every check module
 * produces the same shape (id, category, title, status, blocking, message,
 * evidenceSummary, source, checkedAt, link, error).
 */

const STATUS = {
  PASS: 'PASS',
  WARN: 'WARN',
  FAIL: 'FAIL',
  MANUAL: 'MANUAL',
  NOT_CHECKED: 'NOT_CHECKED',
};

const CATEGORY_LABELS = {
  config: '本地配置',
  flows: 'Flow 状态',
  environmentVariables: '环境变量',
  connectionReferences: '连接引用',
  dependencies: '解决方案依赖',
  manual: '人工事项',
};

/** source 是机器可读值，界面上统一显示成中文（原始值保留在 title 里）。 */
const SOURCE_LABELS = {
  config: '配置',
  snapshot: '快照',
  mcp: 'MCP',
  manual: '人工',
  file: '证据文件',
  none: '无',
};

function nowIso() {
  return new Date().toISOString();
}

/**
 * @param {object} fields
 * @param {string} fields.id
 * @param {string} fields.category
 * @param {string} fields.title
 * @param {string} fields.status  one of STATUS
 * @param {boolean} fields.blocking
 * @param {string} fields.message
 * @param {string} [fields.evidenceSummary]
 * @param {string} [fields.source]  config | snapshot | mcp | manual | none
 * @param {string|null} [fields.link]
 * @param {string|null} [fields.error]
 */
function createResult(fields) {
  const status = fields.status;
  if (!Object.values(STATUS).includes(status)) {
    throw new Error(`createResult(): 未知状态 "${status}"`);
  }
  return {
    id: String(fields.id),
    category: fields.category,
    title: fields.title,
    status,
    blocking: fields.blocking === true,
    message: fields.message || '',
    evidenceSummary: fields.evidenceSummary || '',
    source: fields.source || 'config',
    checkedAt: fields.checkedAt || nowIso(),
    link: fields.link || null,
    error: fields.error || null,
  };
}

module.exports = { STATUS, CATEGORY_LABELS, SOURCE_LABELS, createResult, nowIso };
