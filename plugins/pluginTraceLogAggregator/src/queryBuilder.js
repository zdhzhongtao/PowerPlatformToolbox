'use strict';

/**
 * queryBuilder.js — OData $filter/$select 白名单构造与校验。
 *
 * 安全约定：
 *  - 所有用户输入先经严格白名单 / GUID / ISO8601 校验，再拼进 $filter；
 *  - 从不把原始输入直接透传成 OData 表达式；
 *  - 字段选择仅允许标准 plugintracelog 字段白名单。
 */

const errors = require('./errors');

/** 标准核心字段白名单（不包含标准表不存在的 pluginstepname / solutionname）。 */
const FULL_SELECT_FIELDS = [
  'plugintracelogid',
  'createdon',
  'typename',
  'messagename',
  'primaryentity',
  'operationtype',
  'mode',
  'depth',
  'performanceexecutionduration',
  'performanceconstructorduration',
  'performanceexecutionstarttime',
  'exceptiondetails',
  'messageblock',
  'correlationid',
  'pluginstepid',
  'requestid',
  'persistencekey',
  'issystemcreated',
  'profile',
];

/** 400 字段不存在时的最小兼容字段集。 */
const MINIMAL_SELECT_FIELDS = [
  'plugintracelogid',
  'createdon',
  'typename',
  'messagename',
  'primaryentity',
  'operationtype',
  'mode',
  'depth',
  'performanceexecutionduration',
  'exceptiondetails',
  'correlationid',
];

const GUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const ENTITY_RE = /^[A-Za-z0-9_.]{1,64}$/;
const MESSAGE_RE = /^[A-Za-z0-9_.\- ]{1,100}$/;
const TYPENAME_RE = /^[A-Za-z0-9_.+-]{1,200}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,7})?)?(?:Z|[+-]\d{2}:\d{2})$/;

const MAX_WINDOW_HOURS = 24 * 30;

function trimStr(v) {
  return v == null ? '' : String(v).trim();
}

function parseBool(v, fallback = false) {
  if (v === true || v === false) return v;
  const s = trimStr(v).toLowerCase();
  if (!s) return fallback;
  if (s === '1' || s === 'true' || s === 'yes' || s === 'on') return true;
  if (s === '0' || s === 'false' || s === 'no' || s === 'off') return false;
  throw errors.badRequest(`布尔参数值不合法：${s.slice(0, 20)}`);
}

function normalizeGuid(v, label = 'GUID') {
  const raw = trimStr(v).replace(/^\{/, '').replace(/\}$/, '');
  if (!GUID_RE.test(raw)) {
    throw errors.badRequest(`${label} 格式不合法：必须是标准 GUID（如 00000000-0000-0000-0000-000000000000）`);
  }
  return raw.toLowerCase();
}

function validateIdentifier(v, label, re, hint) {
  const raw = trimStr(v);
  if (!raw) return '';
  if (!re.test(raw)) {
    throw errors.badRequest(`${label} 包含非法字符或长度超限${hint ? `（${hint}）` : ''}`);
  }
  return raw;
}

/**
 * 解析 ISO 8601 时间（必须带时区），返回规范化 UTC 字符串 `YYYY-MM-DDTHH:mm:ssZ`。
 */
function parseIsoUtc(v, label = '时间') {
  const raw = trimStr(v);
  if (!raw) return '';
  if (!ISO_RE.test(raw)) {
    throw errors.badRequest(`${label} 必须是 ISO 8601 格式（带 Z 或时区偏移，如 2026-01-01T00:00:00Z）`);
  }
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) {
    throw errors.badRequest(`${label} 不是合法的日期时间`);
  }
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function parseNonNegativeInt(v, label, { min = 0, max = 1000000 } = {}) {
  const raw = trimStr(v);
  if (!raw) return null;
  if (!/^-?\d{1,10}$/.test(raw)) {
    throw errors.badRequest(`${label} 必须是整数`);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw errors.badRequest(`${label} 必须在 ${min} ~ ${max} 之间`);
  }
  return n;
}

function escapeODataString(value) {
  return String(value).replace(/'/g, "''");
}

/**
 * 校验并规范化查询条件；返回规范化后的对象（不直接拼 OData）。
 * @param {object} input 来自前端 / CLI 的原始条件
 * @param {object} [opts] { now: Date, defaultWindowHours, maxRecords }
 */
function normalizeQueryInput(input = {}, opts = {}) {
  const nowMs = opts.now instanceof Date ? opts.now.getTime() : (opts.now ? Number(opts.now) : Date.now());
  const defaultWindowHours = Number(opts.defaultWindowHours) > 0 ? Number(opts.defaultWindowHours) : 24;

  let from = parseIsoUtc(input.from, '开始时间');
  let to = parseIsoUtc(input.to, '结束时间');

  if (!from && !to) {
    let hours = defaultWindowHours;
    if (input.hours !== undefined && input.hours !== null && trimStr(input.hours) !== '') {
      const rawHours = trimStr(input.hours);
      if (!/^\d{1,4}(\.\d+)?$/.test(rawHours)) {
        throw errors.badRequest('时间范围（小时）必须是正数');
      }
      hours = Number(rawHours);
      if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_WINDOW_HOURS) {
        throw errors.badRequest(`时间范围必须在 0 ~ ${MAX_WINDOW_HOURS} 小时之间`);
      }
    }
    to = new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
    from = new Date(nowMs - hours * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  } else if (from && !to) {
    to = new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
  } else if (!from && to) {
    from = new Date(Date.parse(to) - defaultWindowHours * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }

  if (Date.parse(from) >= Date.parse(to)) {
    throw errors.badRequest('开始时间必须早于结束时间');
  }
  const spanHours = (Date.parse(to) - Date.parse(from)) / 3600000;
  if (spanHours > MAX_WINDOW_HOURS) {
    throw errors.badRequest(`时间范围超过上限（${MAX_WINDOW_HOURS} 小时），请缩小范围`);
  }

  const entity = validateIdentifier(input.entity, '实体（primaryentity）', ENTITY_RE, '仅允许字母、数字、下划线、点号');
  const message = validateIdentifier(input.message, '消息（messagename）', MESSAGE_RE, '仅允许字母、数字、下划线、点号、连字符、空格');
  const typenameContains = validateIdentifier(
    input.typenameContains != null ? input.typenameContains : input.typename,
    '插件类型名',
    TYPENAME_RE,
    '仅允许字母、数字、下划线、点号、加号、连字符',
  );
  const correlationId = input.correlationId ? normalizeGuid(input.correlationId, 'CorrelationId') : '';
  const errorsOnly = parseBool(input.errorsOnly, false);
  const minDuration = parseNonNegativeInt(
    input.minDuration != null ? input.minDuration : input.minDurationMs,
    '最小耗时（ms）',
    { min: 0, max: 3600000 },
  );
  const depth = parseNonNegativeInt(input.depth, '深度（depth）', { min: 0, max: 100 });

  const maxRecordsRaw = input.maxRecords !== undefined && input.maxRecords !== null && trimStr(input.maxRecords) !== ''
    ? input.maxRecords
    : (opts.maxRecords != null ? opts.maxRecords : 5000);
  const maxRecords = parsePositiveMax(maxRecordsRaw);

  return {
    from,
    to,
    hours: Math.round(spanHours * 100) / 100,
    entity,
    message,
    typenameContains,
    correlationId,
    errorsOnly,
    minDuration,
    depth,
    maxRecords,
  };
}

function parsePositiveMax(v) {
  const raw = trimStr(v);
  if (!/^\d{1,6}$/.test(raw)) {
    throw errors.badRequest('最大记录数必须是正整数');
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1 || n > 100000) {
    throw errors.badRequest('最大记录数必须在 1 ~ 100000 之间');
  }
  return n;
}

/**
 * 由规范化条件构造 OData $filter。
 */
function buildFilter(q) {
  const parts = [];
  parts.push(`createdon ge ${q.from}`);
  parts.push(`createdon lt ${q.to}`);
  if (q.entity) parts.push(`primaryentity eq '${escapeODataString(q.entity)}'`);
  if (q.message) parts.push(`messagename eq '${escapeODataString(q.message)}'`);
  if (q.typenameContains) parts.push(`contains(typename,'${escapeODataString(q.typenameContains)}')`);
  if (q.correlationId) parts.push(`correlationid eq ${q.correlationId}`);
  if (q.errorsOnly) parts.push('exceptiondetails ne null');
  if (q.minDuration !== null && q.minDuration !== undefined) {
    parts.push(`performanceexecutionduration ge ${q.minDuration}`);
  }
  if (q.depth !== null && q.depth !== undefined) parts.push(`depth eq ${q.depth}`);
  return parts.join(' and ');
}

/**
 * 构造主查询相对路径（不传 $top，分页由 Prefer: odata.maxpagesize 控制）。
 */
function buildMainQueryPath(q, { select = FULL_SELECT_FIELDS } = {}) {
  const filter = buildFilter(q);
  const selectFields = select.filter((f) => FULL_SELECT_FIELDS.includes(f));
  const params = [
    `$select=${selectFields.join(',')}`,
    `$filter=${encodeURIComponent(filter)}`,
    `$orderby=${encodeURIComponent('createdon desc')}`,
  ];
  return `plugintracelogs?${params.join('&')}`;
}

/**
 * 构造 CorrelationId 时间线查询（仅该查询允许使用 $top，上限 200 条）。
 */
function buildTimelineQueryPath(correlationId, { limit = 200, select = FULL_SELECT_FIELDS } = {}) {
  const guid = normalizeGuid(correlationId, 'CorrelationId');
  const n = Number(limit);
  const top = Number.isSafeInteger(n) && n > 0 && n <= 200 ? n : 200;
  const filter = `correlationid eq ${guid}`;
  const selectFields = select.filter((f) => FULL_SELECT_FIELDS.includes(f));
  const params = [
    `$select=${selectFields.join(',')}`,
    `$filter=${encodeURIComponent(filter)}`,
    `$orderby=${encodeURIComponent('createdon asc')}`,
    `$top=${top}`,
  ];
  return `plugintracelogs?${params.join('&')}`;
}

/** 将前端/CLI 的筛选条件整理为可保存的模板（只保留已校验字段）。 */
function toTemplateSpec(input, opts = {}) {
  const q = normalizeQueryInput(input, opts);
  return {
    from: q.from,
    to: q.to,
    entity: q.entity,
    message: q.message,
    typenameContains: q.typenameContains,
    correlationId: q.correlationId,
    errorsOnly: q.errorsOnly,
    minDuration: q.minDuration,
    depth: q.depth,
  };
}

module.exports = {
  FULL_SELECT_FIELDS,
  MINIMAL_SELECT_FIELDS,
  GUID_RE,
  MAX_WINDOW_HOURS,
  normalizeGuid,
  parseIsoUtc,
  normalizeQueryInput,
  buildFilter,
  buildMainQueryPath,
  buildTimelineQueryPath,
  toTemplateSpec,
};
