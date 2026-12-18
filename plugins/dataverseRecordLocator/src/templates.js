'use strict';

/**
 * templates.js — saved query templates ("关账任务异常", "集成异常" …).
 *
 * A template is just a named, bounded query spec: table + conditions +
 * fields + order + top. Stored as JSON next to config.json so the operator can
 * keep their own library without touching code or the repo.
 */

const fs = require('fs');
const path = require('path');
const errors = require('./errors');

const STORE_VERSION = 1;
const NAME_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/i;

function emptyStore() {
  return { version: STORE_VERSION, templates: [] };
}

function readStore(file) {
  if (!fs.existsSync(file)) return emptyStore();
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw errors.badRequest(`模板文件无法解析: ${file}（${e.message}）`);
  }
  return normalizeStore(raw);
}

function normalizeStore(raw) {
  if (!raw || typeof raw !== 'object') return emptyStore();
  const templates = Array.isArray(raw.templates) ? raw.templates : [];
  return {
    version: raw.version || STORE_VERSION,
    templates: templates.filter((t) => t && typeof t === 'object' && t.name),
  };
}

function writeStore(file, store) {
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(normalizeStore(store), null, 2) + '\n', 'utf8');
  return file;
}

/** Structural validation for a template definition. */
function validateTemplate(tpl) {
  const problems = [];
  if (!tpl || typeof tpl !== 'object') return ['模板必须是对象'];
  if (!tpl.name) problems.push('缺少 name');
  else if (!NAME_RE.test(String(tpl.name))) problems.push(`name 不合法: "${tpl.name}"（字母数字开头，可用 _ . -）`);
  if (!tpl.table) problems.push('缺少 table（表逻辑名）');
  if (tpl.fields != null && !Array.isArray(tpl.fields)) problems.push('fields 必须是数组');
  if (tpl.top != null && (!Number.isInteger(Number(tpl.top)) || Number(tpl.top) <= 0)) problems.push('top 必须是正整数');
  if (tpl.conditions != null && typeof tpl.conditions !== 'object') problems.push('conditions 必须是对象');
  return problems;
}

function listTemplates(store) {
  return normalizeStore(store).templates;
}

function getTemplate(store, name) {
  const found = listTemplates(store).find((t) => t.name === name);
  if (!found) {
    const names = listTemplates(store).map((t) => t.name);
    throw errors.badRequest(`模板不存在: "${name}"${names.length ? `（可用：${names.join(', ')}）` : '（当前没有任何模板）'}`);
  }
  return found;
}

/** Insert or replace a template by name. */
function upsertTemplate(store, tpl) {
  const problems = validateTemplate(tpl);
  if (problems.length) throw errors.badRequest(`模板不合法: ${problems.join('; ')}`);
  const next = normalizeStore(store);
  const idx = next.templates.findIndex((t) => t.name === tpl.name);
  const clean = {
    name: tpl.name,
    description: tpl.description || '',
    table: tpl.table,
    filter: tpl.filter || null,
    conditions: tpl.conditions || null,
    fields: Array.isArray(tpl.fields) ? tpl.fields : [],
    orderBy: tpl.orderBy || null,
    top: tpl.top != null ? Number(tpl.top) : null,
  };
  if (idx >= 0) next.templates[idx] = clean;
  else next.templates.push(clean);
  return next;
}

function removeTemplate(store, name) {
  const next = normalizeStore(store);
  const before = next.templates.length;
  next.templates = next.templates.filter((t) => t.name !== name);
  if (next.templates.length === before) throw errors.badRequest(`模板不存在: "${name}"`);
  return next;
}

/**
 * Apply CLI/UI overrides on top of a template — this is how "改模板参数后重复
 * 执行" works without rewriting the stored template.
 * Overrides: { table, filter, top, fields, orderBy, conditions }
 */
function applyOverrides(tpl, overrides = {}) {
  const out = { ...tpl };
  for (const key of ['table', 'filter', 'top', 'fields', 'orderBy']) {
    if (overrides[key] !== undefined && overrides[key] !== null && overrides[key] !== '') out[key] = overrides[key];
  }
  if (overrides.conditions && typeof overrides.conditions === 'object') {
    out.conditions = { ...(tpl.conditions || {}), ...overrides.conditions };
  }
  return out;
}

/** Convert a template into a querySpec input object. */
function templateToSpec(tpl, overrides = {}) {
  const t = applyOverrides(tpl, overrides);
  return {
    table: t.table,
    filter: t.filter || undefined,
    conditions: t.conditions || undefined,
    fields: t.fields,
    orderBy: t.orderBy || undefined,
    top: t.top != null ? t.top : undefined,
  };
}

module.exports = {
  STORE_VERSION,
  NAME_RE,
  emptyStore,
  readStore,
  writeStore,
  normalizeStore,
  validateTemplate,
  listTemplates,
  getTemplate,
  upsertTemplate,
  removeTemplate,
  applyOverrides,
  templateToSpec,
};
