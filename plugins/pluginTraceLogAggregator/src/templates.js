'use strict';

/**
 * templates.js — 常用筛选模板（仅本地 queries.json，不入库）。
 */

const fs = require('fs');
const errors = require('./errors');

const NAME_RE = /^[A-Za-z0-9_\-\u4e00-\u9fa5 .]{1,60}$/;

function cleanFilters(input) {
  const f = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const key of ['hours', 'from', 'to', 'entity', 'message', 'typenameContains', 'correlationId', 'errorsOnly', 'minDuration', 'depth', 'maxRecords']) {
    if (f[key] !== undefined && f[key] !== null && f[key] !== '') out[key] = f[key];
  }
  // 时间窗口二选一：显式 from/to 优先于 hours
  if (out.from || out.to) delete out.hours;
  return out;
}

function readStore(file) {
  try {
    if (!fs.existsSync(file)) return { templates: [] };
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(raw)) return { templates: raw.filter((t) => t && typeof t === 'object') };
    if (raw && Array.isArray(raw.templates)) return { templates: raw.templates.filter((t) => t && typeof t === 'object') };
    return { templates: [] };
  } catch (e) {
    return { templates: [] };
  }
}

function writeStore(file, store) {
  const dir = require('path').dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ templates: store.templates || [] }, null, 2), 'utf8');
}

function validateName(name) {
  const trimmed = String(name == null ? '' : name).trim();
  if (!trimmed || !NAME_RE.test(trimmed)) {
    throw errors.badRequest('模板名称不合法：仅允许 1~60 位中文/字母/数字/空格/下划线/点/连字符');
  }
  return trimmed;
}

function listTemplates(store) {
  return (store.templates || []).map((t) => ({
    name: t.name,
    description: t.description || '',
    filters: t.filters && typeof t.filters === 'object' ? t.filters : {},
    savedAt: t.savedAt || null,
  }));
}

function upsertTemplate(store, input) {
  const name = validateName(input && input.name);
  const item = {
    name,
    description: input.description != null ? String(input.description).slice(0, 200) : '',
    filters: cleanFilters(input.filters),
    savedAt: new Date().toISOString(),
  };
  const templates = (store.templates || []).filter((t) => t.name !== name);
  templates.push(item);
  return { templates };
}

function removeTemplate(store, name) {
  return { templates: (store.templates || []).filter((t) => t.name !== name) };
}

module.exports = {
  NAME_RE,
  cleanFilters,
  readStore,
  writeStore,
  listTemplates,
  upsertTemplate,
  removeTemplate,
  validateName,
};
