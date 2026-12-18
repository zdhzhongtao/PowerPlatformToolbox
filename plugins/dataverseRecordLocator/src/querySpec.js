'use strict';

/**
 * querySpec.js — validation + OData filter building for read-only queries.
 *
 * Everything here is pure. The rules encoded below are the tool's safety rail:
 * a logical table name, an optional record GUID, a bounded field list, a
 * bounded top, and no way to express a write.
 */

const errors = require('./errors');

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOGICAL_NAME_RE = /^[a-z][a-z0-9_]{0,62}$/;
const FIELD_RE = /^[a-z][a-z0-9_]{0,62}$/;
const MAX_FILTER_LEN = 1200;

const DEFAULT_LIMITS = { maxTop: 50, maxFields: 30 };

function isGuid(v) {
  return typeof v === 'string' && GUID_RE.test(v.trim());
}

/** Validate a Dataverse logical table name (e.g. fcp_eventlog). */
function requireTable(table) {
  const t = String(table || '').trim();
  if (!t) throw errors.badRequest('缺少表逻辑名（如 fcp_eventlog）');
  if (!LOGICAL_NAME_RE.test(t)) {
    throw errors.badRequest(`表逻辑名不合法: "${t}"（应形如 fcp_eventlog，小写字母开头，仅含小写字母/数字/下划线）`);
  }
  return t;
}

function requireGuid(id, label = '记录 GUID') {
  const v = String(id || '').trim();
  if (!v) throw errors.badRequest(`缺少${label}`);
  if (!isGuid(v)) throw errors.badRequest(`${label}格式不合法: "${v}"（应为 8-4-4-4-12 的 GUID）`);
  return v.toLowerCase();
}

/** Normalise and bound the requested field list. */
function normalizeFields(fields, limits = DEFAULT_LIMITS) {
  if (fields == null) return [];
  const list = Array.isArray(fields) ? fields : String(fields).split(',');
  const out = [];
  for (const raw of list) {
    const f = String(raw || '').trim();
    if (!f) continue;
    if (!FIELD_RE.test(f)) throw errors.badRequest(`字段名不合法: "${f}"`);
    if (!out.includes(f)) out.push(f);
  }
  const max = limits.maxFields || DEFAULT_LIMITS.maxFields;
  if (out.length > max) {
    throw errors.badRequest(`字段数超过上限（${out.length} > ${max}）。请精简字段，避免整表拉取。`);
  }
  return out;
}

/** Clamp top into [1, maxTop]; an over-large value is an error, not a silent trim. */
function normalizeTop(top, limits = DEFAULT_LIMITS) {
  const max = limits.maxTop || DEFAULT_LIMITS.maxTop;
  if (top == null || top === '') return Math.min(10, max);
  const n = Number(top);
  if (!Number.isFinite(n) || n <= 0) throw errors.badRequest(`返回条数不合法: "${top}"`);
  if (n > max) throw errors.badRequest(`返回条数超过上限（${n} > ${max}），请缩小范围或调大 config.query.maxTop。`);
  return Math.floor(n);
}

/** Validate `field desc` style ordering. */
function normalizeOrderBy(orderBy) {
  if (!orderBy) return null;
  const parts = String(orderBy).trim().split(/\s+/);
  const field = parts[0];
  const dir = (parts[1] || 'desc').toLowerCase();
  if (!FIELD_RE.test(field)) throw errors.badRequest(`排序字段不合法: "${field}"`);
  if (dir !== 'asc' && dir !== 'desc') throw errors.badRequest(`排序方向不合法: "${parts[1]}"（asc | desc）`);
  return `${field} ${dir}`;
}

/** Escape a literal for embedding in an OData string comparison. */
function quote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function assertValidCalendarDate(year, month, day, hour = 0, minute = 0, second = 0, value, label) {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    throw errors.badRequest(`${label}日期不合法: "${value}"`);
  }
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    check.getUTCFullYear() !== year
    || check.getUTCMonth() + 1 !== month
    || check.getUTCDate() !== day
  ) {
    throw errors.badRequest(`${label}日期不合法: "${value}"`);
  }
}

/** Accept `2026-11-13`, `2026-11-13 10:00`, ISO with tz, or a Date. */
function toIsoDateTime(value, label = '时间') {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw errors.badRequest(`${label}格式无法识别: "${value}"`);
    return value.toISOString();
  }
  const s = String(value).trim();
  if (!s) return null;
  // Bare local date/time without a zone is treated as Beijing time (+08:00),
  // matching how the ops team reads these reports.
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (dateOnly) {
    assertValidCalendarDate(Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3]), 0, 0, 0, value, label);
    return `${s}T00:00:00+08:00`;
  }
  const localDt = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (localDt) {
    assertValidCalendarDate(
      Number(localDt[1]), Number(localDt[2]), Number(localDt[3]),
      Number(localDt[4]), Number(localDt[5]), Number(localDt[6] || 0),
      value, label,
    );
    const norm = s.replace(' ', 'T');
    const withSec = /\d{2}:\d{2}:\d{2}$/.test(norm) ? norm : `${norm}:00`;
    return `${withSec}+08:00`;
  }
  const isoDate = /^(\d{4})-(\d{2})-(\d{2})T/.exec(s);
  if (isoDate) {
    assertValidCalendarDate(Number(isoDate[1]), Number(isoDate[2]), Number(isoDate[3]), 0, 0, 0, value, label);
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw errors.badRequest(`${label}格式无法识别: "${value}"`);
  return d.toISOString();
}

/**
 * Build an OData $filter from the common triage conditions.
 * Only equality/range/comparison — never a function call that could be abused.
 */
function buildODataFilter(conditions = {}) {
  const parts = [];
  const { statecode, statuscode, ownerId, errorType, modifiedAfter, modifiedBefore, equals, raw } = conditions;

  if (statecode != null && statecode !== '') {
    const n = Number(statecode);
    if (!Number.isInteger(n)) throw errors.badRequest(`statecode 必须是整数: "${statecode}"`);
    parts.push(`statecode eq ${n}`);
  }
  if (statuscode != null && statuscode !== '') {
    const n = Number(statuscode);
    if (!Number.isInteger(n)) throw errors.badRequest(`statuscode 必须是整数: "${statuscode}"`);
    parts.push(`statuscode eq ${n}`);
  }
  if (ownerId) parts.push(`_ownerid_value eq ${requireGuid(ownerId, '负责人 GUID')}`);
  if (errorType) {
    // A value, not a field name — so validate length/characters, and let
    // quote() handle escaping.
    const v = String(errorType).trim();
    if (!v || v.length > 120 || /[\r\n\u0000]/.test(v)) throw errors.badRequest(`错误类型不合法: "${errorType}"`);
    parts.push(`fcp_errortype eq ${quote(v)}`);
  }
  const afterIso = modifiedAfter ? toIsoDateTime(modifiedAfter, '更新时间起点') : null;
  const beforeIso = modifiedBefore ? toIsoDateTime(modifiedBefore, '更新时间终点') : null;
  if (afterIso && beforeIso && Date.parse(afterIso) > Date.parse(beforeIso)) {
    throw errors.badRequest(`更新时间范围不合法：起点（${modifiedAfter}）晚于终点（${modifiedBefore}）`);
  }
  if (afterIso) parts.push(`modifiedon ge ${afterIso}`);
  if (beforeIso) parts.push(`modifiedon le ${beforeIso}`);

  if (equals && typeof equals === 'object') {
    for (const [field, value] of Object.entries(equals)) {
      if (!FIELD_RE.test(field)) throw errors.badRequest(`筛选字段不合法: "${field}"`);
      if (value == null) continue;
      if (typeof value === 'number' || typeof value === 'boolean') parts.push(`${field} eq ${value}`);
      else if (isGuid(String(value))) parts.push(`${field} eq ${String(value).toLowerCase()}`);
      else parts.push(`${field} eq ${quote(value)}`);
    }
  }

  if (raw) {
    const r = String(raw).trim();
    if (!r) {
      // nothing
    } else if (r.length > MAX_FILTER_LEN) {
      throw errors.badRequest(`自定义筛选过长（> ${MAX_FILTER_LEN} 字符）`);
    } else {
      parts.push(`(${r})`);
    }
  }
  return parts.length ? parts.join(' and ') : null;
}

/**
 * Normalise a complete query spec.
 * @param {object} spec { table, recordId, primaryIdField, fields, top, orderBy, conditions, filter }
 * @param {object} limits { maxTop, maxFields }
 */
function normalizeSpec(spec = {}, limits = DEFAULT_LIMITS) {
  const table = requireTable(spec.table);
  const recordId = spec.recordId ? requireGuid(spec.recordId) : null;
  const fields = normalizeFields(spec.fields, limits);
  const top = normalizeTop(spec.top, limits);
  const orderBy = normalizeOrderBy(spec.orderBy);
  const conditions = spec.conditions || {};
  const pkField = spec.primaryIdField && FIELD_RE.test(String(spec.primaryIdField))
    ? String(spec.primaryIdField)
    : `${table}id`;

  const condFilter = buildODataFilter(conditions);
  const customFilter = spec.filter != null ? String(spec.filter).trim() : '';
  let filter = null;
  if (condFilter && customFilter) filter = `(${condFilter}) and (${customFilter})`;
  else filter = customFilter || condFilter || null;

  if (filter && filter.length > MAX_FILTER_LEN) throw errors.badRequest(`筛选条件过长（> ${MAX_FILTER_LEN} 字符）`);

  // A record id is an exact-match condition, never a fuzzy search.
  if (recordId) filter = filter ? `(${filter}) and ${pkField} eq ${recordId}` : `${pkField} eq ${recordId}`;

  return { table, recordId, primaryIdField: pkField, fields, top, orderBy, filter, kind: recordId ? 'byId' : 'query' };
}

module.exports = {
  GUID_RE,
  LOGICAL_NAME_RE,
  DEFAULT_LIMITS,
  MAX_FILTER_LEN,
  isGuid,
  requireTable,
  requireGuid,
  normalizeFields,
  normalizeTop,
  normalizeOrderBy,
  buildODataFilter,
  normalizeSpec,
  quote,
  toIsoDateTime,
};
