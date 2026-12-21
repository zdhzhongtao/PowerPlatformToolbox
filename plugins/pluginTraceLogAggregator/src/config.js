'use strict';

/**
 * config.js — 插件本地配置加载（config.json 可选，缺省用默认值；不含任何凭据）。
 */

const fs = require('fs');
const path = require('path');

const PLUGIN_ROOT = path.resolve(__dirname, '..');

const DEFAULTS = Object.freeze({
  server: { port: 3475 },
  query: {
    defaultWindowHours: 24,
    maxRecords: 5000,
    timeBudgetMs: 120000,
    pageSize: 500,
    timelineLimit: 200,
  },
  report: {
    defaultRedact: true,
  },
  templates: {
    file: 'queries.json',
  },
});

function isPlainObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}

function mergeSection(base, override) {
  if (!isPlainObject(override)) return { ...base };
  const out = { ...base };
  for (const [k, v] of Object.entries(override)) {
    if (isPlainObject(v) && isPlainObject(base[k])) out[k] = mergeSection(base[k], v);
    else if (v !== undefined) out[k] = v;
  }
  return out;
}

function coercePositiveInt(value, fallback, { min = 1, max = 100000 } = {}) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) return fallback;
  return n;
}

function normalizeConfig(raw) {
  const merged = {
    server: mergeSection(DEFAULTS.server, raw && raw.server),
    query: mergeSection(DEFAULTS.query, raw && raw.query),
    report: mergeSection(DEFAULTS.report, raw && raw.report),
    templates: mergeSection(DEFAULTS.templates, raw && raw.templates),
  };
  merged.query.defaultWindowHours = Number.isFinite(Number(merged.query.defaultWindowHours)) && Number(merged.query.defaultWindowHours) > 0
    ? Number(merged.query.defaultWindowHours)
    : DEFAULTS.query.defaultWindowHours;
  merged.query.maxRecords = coercePositiveInt(merged.query.maxRecords, DEFAULTS.query.maxRecords, { min: 1, max: 100000 });
  merged.query.timeBudgetMs = coercePositiveInt(merged.query.timeBudgetMs, DEFAULTS.query.timeBudgetMs, { min: 1000, max: 3600000 });
  merged.query.pageSize = 500; // 固定为 500，避免误配导致分页异常
  merged.query.timelineLimit = Math.min(200, coercePositiveInt(merged.query.timelineLimit, 200, { min: 1, max: 200 }));
  merged.server.port = coercePositiveInt(merged.server.port, DEFAULTS.server.port, { min: 1, max: 65535 });
  merged.report.defaultRedact = merged.report.defaultRedact !== false;
  merged.templates.file = path.basename(String(merged.templates.file || 'queries.json')) || 'queries.json';
  return merged;
}

function loadConfig({ pluginRoot = PLUGIN_ROOT, configFile = null } = {}) {
  const file = configFile || path.join(pluginRoot, 'config.json');
  let raw = null;
  try {
    if (fs.existsSync(file)) {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    }
  } catch (e) {
    // 本地配置损坏不应阻断插件启动，回退默认值
    raw = null;
  }
  return normalizeConfig(raw);
}

module.exports = {
  PLUGIN_ROOT,
  DEFAULTS,
  normalizeConfig,
  loadConfig,
};
