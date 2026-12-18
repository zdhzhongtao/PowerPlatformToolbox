'use strict';

/**
 * snapshotValidator.js
 * Input guards shared by the CLI, the HTTP server and the tests.
 *
 * Everything here fails loudly with a stable `code` so the CLI can map errors
 * to exit codes and the UI can show an actionable message instead of
 * "Unexpected token < in JSON at position 0".
 */

class InputError extends Error {
  constructor(code, message, hint) {
    super(message);
    this.name = 'InputError';
    this.code = code;
    this.hint = hint || null;
  }
}

const FORMATS = {
  STANDARD: 'standard',
  EXPORT_CONTAINER: 'flow-trigger-export',
  EXPORT_RUN: 'flow-trigger-run',
  ARM_RUN: 'arm-run',
  GENERIC: 'generic',
  UNKNOWN: 'unknown',
};

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Parse JSON text with a useful error (line/column when available).
 * @param {string} text
 * @param {string} label  file path or upload name, used in the message
 */
function parseJson(text, label = 'JSON') {
  if (typeof text !== 'string') {
    throw new InputError('INVALID_INPUT', `${label}: 输入不是文本`);
  }
  if (!text.trim()) {
    throw new InputError('EMPTY_INPUT', `${label}: 文件为空`, '请确认导出的是运行详情 JSON，而不是 0 字节文件');
  }
  const cleaned = text.replace(/^\uFEFF/, '');
  try {
    return JSON.parse(cleaned);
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
      const line = before.split('\n').length;
      const col = pos - before.lastIndexOf('\n');
      where = ` (第 ${line} 行第 ${col} 列)`;
    }
    throw new InputError('INVALID_JSON', `${label}: JSON 解析失败${where}: ${e.message}`, '请用浏览器/编辑器确认文件是完整 JSON');
  }
}

function assertRootObject(root, label = 'JSON') {
  if (!isPlainObject(root)) {
    const actual = root === null ? 'null' : Array.isArray(root) ? 'array' : typeof root;
    throw new InputError(
      'ROOT_NOT_OBJECT',
      `${label}: 根节点必须是 JSON 对象，当前是 ${actual}`,
      '本工具比较的是单次 Flow 运行快照；如果导出文件是数组，请选择其中一个运行对象'
    );
  }
}

/** Cheap structural sniffing - no guessing, one explicit format per shape. */
function detectFormat(root) {
  if (!isPlainObject(root)) return FORMATS.UNKNOWN;
  if (Array.isArray(root.matchedRuns)) return FORMATS.EXPORT_CONTAINER;
  if (isPlainObject(root.trigger)) return FORMATS.STANDARD;
  if (
    isPlainObject(root.properties) &&
    (isPlainObject(root.properties.trigger) || Array.isArray(root.properties.actions) || root.properties.status)
  ) {
    return FORMATS.ARM_RUN;
  }
  if (
    root.runId &&
    (root.action ||
      Array.isArray(root.actions) ||
      Array.isArray(root.hitActionDetails) ||
      root.triggerInputs !== undefined ||
      root.triggerOutputs !== undefined)
  ) {
    return FORMATS.EXPORT_RUN;
  }
  if (Array.isArray(root.actions)) return FORMATS.GENERIC;
  return FORMATS.UNKNOWN;
}

/** Does this object carry anything we can actually compare? */
function hasComparableContent(root) {
  if (!isPlainObject(root)) return false;
  if (isPlainObject(root.trigger)) {
    const t = root.trigger;
    if ('inputs' in t || 'outputs' in t) return true;
  }
  if (root.triggerInputs !== undefined || root.triggerOutputs !== undefined) return true;
  const actionSources = [root.actions, root.hitActionDetails];
  for (const list of actionSources) {
    if (Array.isArray(list) && list.some((a) => isPlainObject(a) && ('inputs' in a || 'outputs' in a || 'name' in a))) {
      return true;
    }
  }
  if (isPlainObject(root.action) && ('inputs' in root.action || 'outputs' in root.action)) return true;
  if (isPlainObject(root.properties)) {
    const p = root.properties;
    if (isPlainObject(p.trigger) && ('inputs' in p.trigger || 'outputs' in p.trigger)) return true;
    if (Array.isArray(p.actions) && p.actions.length) return true;
  }
  return false;
}

/**
 * Validate an already-normalised snapshot (the adapter output).
 * @returns {string[]} warning messages
 */
function validateSnapshot(snapshot) {
  const warnings = [];
  if (!isPlainObject(snapshot)) {
    throw new InputError('INVALID_SNAPSHOT', '内部快照模型无效');
  }
  if (!snapshot.runId) warnings.push('缺少 Run ID：报告与门户链接将无法定位这次运行');
  if (!snapshot.trigger || (!isPlainObject(snapshot.trigger))) {
    warnings.push('缺少 Trigger 节点：只比较 Action 载荷');
  }
  if (!Array.isArray(snapshot.actions) || snapshot.actions.length === 0) {
    warnings.push('没有 Action 载荷：只比较 Trigger');
  }
  return warnings;
}

const PORTAL_HOSTS = [
  'make.powerautomate.cn',
  'make.powerautomate.com',
  'make.powerapps.com',
  'flow.microsoft.com',
  'powerautomate.com',
];

/**
 * Accept a portal link only when the input actually contains one.
 * Never synthesise a link from environmentId/flowId/runId - a guessed link
 * that 404s is worse than no link.
 * @returns {string|null}
 */
function normalizePortalLink(candidate) {
  if (typeof candidate !== 'string' || !candidate.trim()) return null;
  let url;
  try {
    url = new URL(candidate.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  const allowed = PORTAL_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  if (!allowed) return null;
  return url.toString();
}

module.exports = {
  InputError,
  FORMATS,
  parseJson,
  assertRootObject,
  detectFormat,
  hasComparableContent,
  validateSnapshot,
  normalizePortalLink,
  isPlainObject,
};
