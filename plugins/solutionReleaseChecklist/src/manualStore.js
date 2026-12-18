'use strict';

/**
 * manualStore.js
 * 人工确认结论的本地存储。
 *
 * 绝不写回发布配置：结论单独保存在 manual-results.json（默认在报告输出目录），
 * 这样重新拉取/修改发布配置不会丢失也不会污染人工结论。
 */

const fs = require('fs');
const path = require('path');
const { InputError } = require('./errors');

const FILE_NAME = 'manual-results.json';

function emptyStore() {
  return { schemaVersion: '1.0', updatedAt: null, items: {} };
}

/**
 * @param {string} filePath
 * @returns {{ path: string, exists: boolean, data: object }}
 */
function loadManualResults(filePath) {
  const abs = path.resolve(String(filePath));
  if (!fs.existsSync(abs)) return { path: abs, exists: false, data: emptyStore() };

  let text;
  try {
    text = fs.readFileSync(abs, 'utf8');
  } catch (e) {
    throw new InputError('MANUAL_READ_ERROR', `无法读取人工结论文件: ${abs} (${e.code || e.message})`);
  }
  let parsed;
  try {
    parsed = text.trim() ? JSON.parse(text.replace(/^\uFEFF/, '')) : emptyStore();
  } catch (e) {
    throw new InputError('MANUAL_INVALID_JSON', `人工结论文件 JSON 解析失败: ${abs}: ${e.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new InputError('MANUAL_INVALID', `人工结论文件根节点必须是对象: ${abs}`);
  }
  if (parsed.items !== undefined && (parsed.items === null || typeof parsed.items !== 'object' || Array.isArray(parsed.items))) {
    throw new InputError('MANUAL_INVALID', `人工结论文件的 items 字段必须是对象: ${abs}`);
  }
  if (!parsed.items) parsed.items = {};
  return { path: abs, exists: true, data: parsed };
}

function saveManualResults(filePath, data) {
  const abs = path.resolve(String(filePath));
  const payload = {
    schemaVersion: data.schemaVersion || '1.0',
    updatedAt: new Date().toISOString(),
    items: data.items || {},
  };
  try {
    const dir = path.dirname(abs);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(abs, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  } catch (e) {
    throw new InputError('MANUAL_WRITE_ERROR', `无法写入人工结论文件: ${abs} (${e.code || e.message})`);
  }
  return { path: abs, data: payload };
}

/**
 * Set/clear one confirmation.
 * @param {object} store loaded store data
 * @param {string} itemId
 * @param {object} patch { confirmed, confirmedBy, note, confirmedAt }
 */
function setItem(store, itemId, patch) {
  if (!store.items) store.items = {};
  if (patch.confirmed === false) {
    delete store.items[itemId];
    return store;
  }
  store.items[itemId] = {
    confirmed: true,
    confirmedBy: patch.confirmedBy || null,
    confirmedAt: patch.confirmedAt || new Date().toISOString(),
    note: patch.note || null,
  };
  return store;
}

function defaultManualPath(outputDir) {
  return path.join(outputDir || process.cwd(), FILE_NAME);
}

module.exports = {
  FILE_NAME,
  emptyStore,
  loadManualResults,
  saveManualResults,
  setItem,
  defaultManualPath,
};
