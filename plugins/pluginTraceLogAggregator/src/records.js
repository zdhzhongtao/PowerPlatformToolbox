'use strict';

/**
 * records.js — 将 Dataverse Web API 记录 / 离线 JSON / CSV 行归一化为统一 trace 记录。
 *
 * 字段名大小写与分隔符容错；operationtype / mode 优先读取
 * `@OData.Community.Display.V1.FormattedValue` 注解，缺失时按静态映射兜底。
 */

const FIELDS = [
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

const ALIASES = {
  plugintracelogid: ['plugintracelogid', 'id', 'tracelogid'],
  createdon: ['createdon', 'createdonutc', 'createdat', 'created'],
  typename: ['typename', 'plugintype', 'plugintypename', 'type'],
  messagename: ['messagename', 'message'],
  primaryentity: ['primaryentity', 'entity', 'entityname', 'primaryentityname'],
  operationtype: ['operationtype'],
  mode: ['mode'],
  depth: ['depth'],
  performanceexecutionduration: ['performanceexecutionduration', 'executionduration', 'duration', 'durationms'],
  performanceconstructorduration: ['performanceconstructorduration', 'constructorduration'],
  performanceexecutionstarttime: ['performanceexecutionstarttime', 'executionstarttime', 'starttime'],
  exceptiondetails: ['exceptiondetails', 'exception', 'stacktrace', 'exceptionstacktrace', 'exceptionmessage'],
  messageblock: ['messageblock', 'messageblocktext'],
  correlationid: ['correlationid'],
  pluginstepid: ['pluginstepid', 'stepid'],
  requestid: ['requestid'],
  persistencekey: ['persistencekey'],
  issystemcreated: ['issystemcreated', 'systemcreated'],
  profile: ['profile'],
};

const ALIAS_TO_FIELD = new Map();
for (const field of FIELDS) {
  for (const alias of ALIASES[field] || [field]) {
    ALIAS_TO_FIELD.set(alias, field);
  }
}

const OPERATION_TYPE_LABELS = {
  0: '未知 (Unknown)',
  1: '插件 (Plug-in)',
  2: '工作流活动 (Workflow Activity)',
};
const MODE_LABELS = {
  0: '同步 (Synchronous)',
  1: '异步 (Asynchronous)',
};

const ANNOTATION_SUFFIX = '@OData.Community.Display.V1.FormattedValue';

function normalizeKey(key) {
  return String(key == null ? '' : key)
    .replace(/^\uFEFF/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function parseNumberOrNull(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseCodeOrString(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).trim();
  if (!s) return null;
  if (/^-?\d+$/.test(s)) return Number(s);
  return s;
}

function parseBoolOrNull(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v;
  const s = String(v).trim().toLowerCase();
  if (!s) return null;
  if (['true', '1', 'yes', 'y'].includes(s)) return true;
  if (['false', '0', 'no', 'n'].includes(s)) return false;
  return null;
}

function labelForCode(code, labelMap, annotationLabel) {
  if (annotationLabel != null && String(annotationLabel).trim() !== '') {
    return String(annotationLabel).trim();
  }
  if (code === null || code === undefined || code === '') return '';
  if (typeof code === 'number' && Object.prototype.hasOwnProperty.call(labelMap, code)) {
    return labelMap[code];
  }
  if (typeof code === 'string') {
    const trimmed = code.trim();
    if (trimmed === '') return '';
    if (/^-?\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Object.prototype.hasOwnProperty.call(labelMap, n)) return labelMap[n];
    }
    return trimmed;
  }
  return String(code);
}

function normalizeCorrelationId(v) {
  return String(v == null ? '' : v).replace(/^\{/, '').replace(/\}$/, '').trim().toLowerCase();
}

/**
 * 将任意来源（Dataverse JSON / 离线 JSON / CSV 行）归一化为统一 trace 记录。
 * 已是归一化结果（_normalized: true）时原样返回。
 */
function toTraceRecord(raw) {
  if (!raw || typeof raw !== 'object') {
    return emptyRecord(raw);
  }
  if (raw._normalized === true) return raw;

  const values = {};
  const annotations = {};
  for (const [key, value] of Object.entries(raw)) {
    const keyStr = String(key);
    if (keyStr.toLowerCase().endsWith(ANNOTATION_SUFFIX.toLowerCase())) {
      const prefix = keyStr.slice(0, keyStr.length - ANNOTATION_SUFFIX.length);
      const field = ALIAS_TO_FIELD.get(normalizeKey(prefix));
      if (field && annotations[field] === undefined) annotations[field] = value;
      continue;
    }
    const field = ALIAS_TO_FIELD.get(normalizeKey(keyStr));
    if (!field) continue;
    if (values[field] === undefined || values[field] === null || values[field] === '') {
      if (value !== undefined) values[field] = value;
    }
  }

  const operationtype = parseCodeOrString(values.operationtype);
  const mode = parseCodeOrString(values.mode);

  const rec = {
    _normalized: true,
    plugintracelogid: values.plugintracelogid != null ? String(values.plugintracelogid).trim() : '',
    createdon: values.createdon != null ? String(values.createdon).trim() : '',
    typename: values.typename != null ? String(values.typename).trim() : '',
    messagename: values.messagename != null ? String(values.messagename).trim() : '',
    primaryentity: values.primaryentity != null ? String(values.primaryentity).trim() : '',
    operationtype,
    operationTypeLabel: labelForCode(operationtype, OPERATION_TYPE_LABELS, annotations.operationtype),
    mode,
    modeLabel: labelForCode(mode, MODE_LABELS, annotations.mode),
    depth: parseNumberOrNull(values.depth),
    performanceexecutionduration: parseNumberOrNull(values.performanceexecutionduration),
    performanceconstructorduration: parseNumberOrNull(values.performanceconstructorduration),
    performanceexecutionstarttime: values.performanceexecutionstarttime != null ? String(values.performanceexecutionstarttime).trim() : '',
    exceptiondetails: values.exceptiondetails != null ? String(values.exceptiondetails) : '',
    messageblock: values.messageblock != null ? String(values.messageblock) : '',
    correlationid: values.correlationid != null ? String(values.correlationid).trim() : '',
    pluginstepid: values.pluginstepid != null ? String(values.pluginstepid).trim() : '',
    requestid: values.requestid != null ? String(values.requestid).trim() : '',
    persistencekey: values.persistencekey != null ? String(values.persistencekey).trim() : '',
    issystemcreated: parseBoolOrNull(values.issystemcreated),
    profile: values.profile != null ? String(values.profile).trim() : '',
    raw,
  };
  rec.hasException = Boolean(rec.exceptiondetails && rec.exceptiondetails.trim());
  return rec;
}

function emptyRecord(raw) {
  return {
    _normalized: true,
    plugintracelogid: '',
    createdon: '',
    typename: '',
    messagename: '',
    primaryentity: '',
    operationtype: null,
    operationTypeLabel: '',
    mode: null,
    modeLabel: '',
    depth: null,
    performanceexecutionduration: null,
    performanceconstructorduration: null,
    performanceexecutionstarttime: '',
    exceptiondetails: '',
    messageblock: '',
    correlationid: '',
    pluginstepid: '',
    requestid: '',
    persistencekey: '',
    issystemcreated: null,
    profile: '',
    raw: raw && typeof raw === 'object' ? raw : {},
    hasException: false,
  };
}

function toTraceRecords(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    out.push(toTraceRecord(item));
  }
  return out;
}

function createdOnMs(rec) {
  if (!rec || !rec.createdon) return NaN;
  const t = Date.parse(rec.createdon);
  return Number.isFinite(t) ? t : NaN;
}

function sortByCreatedOn(records, order = 'asc') {
  const dir = String(order).toLowerCase() === 'desc' ? -1 : 1;
  return records
    .map((r, i) => ({ r, i, t: createdOnMs(r) }))
    .sort((a, b) => {
      const aHas = Number.isFinite(a.t);
      const bHas = Number.isFinite(b.t);
      if (aHas && bHas && a.t !== b.t) return (a.t - b.t) * dir;
      if (aHas !== bHas) return aHas ? -1 : 1;
      return a.i - b.i;
    })
    .map((x) => x.r);
}

function fieldForHeader(header) {
  const s = String(header == null ? '' : header).trim();
  if (!s) return '';
  if (s.toLowerCase().endsWith(ANNOTATION_SUFFIX.toLowerCase())) {
    const prefix = s.slice(0, s.length - ANNOTATION_SUFFIX.length);
    const field = ALIAS_TO_FIELD.get(normalizeKey(prefix));
    return field ? `${field}${ANNOTATION_SUFFIX}` : '';
  }
  return ALIAS_TO_FIELD.get(normalizeKey(s)) || '';
}

function filterTraceRecords(records, q, { applyTime = true } = {}) {
  if (!Array.isArray(records) || !q) return Array.isArray(records) ? records : [];
  const fromMs = applyTime && q.from ? Date.parse(q.from) : -Infinity;
  const toMs = applyTime && q.to ? Date.parse(q.to) : Infinity;
  const expectedCid = q.correlationId ? normalizeCorrelationId(q.correlationId) : '';
  return records.filter((r) => {
    if (applyTime && (q.from || q.to)) {
      const t = createdOnMs(r);
      if (Number.isFinite(t)) {
        if (t < fromMs || t >= toMs) return false;
      } else {
        return false;
      }
    }
    if (q.entity && String(r.primaryentity || '').toLowerCase() !== q.entity.toLowerCase()) return false;
    if (q.message && String(r.messagename || '').toLowerCase() !== q.message.toLowerCase()) return false;
    if (q.typenameContains && !String(r.typename || '').toLowerCase().includes(q.typenameContains.toLowerCase())) return false;
    if (expectedCid && normalizeCorrelationId(r.correlationid) !== expectedCid) return false;
    if (q.errorsOnly && !(r.exceptiondetails && String(r.exceptiondetails).trim())) return false;
    if (q.minDuration != null) {
      const d = r.performanceexecutionduration;
      if (typeof d !== 'number' || !Number.isFinite(d) || d < q.minDuration) return false;
    }
    if (q.depth != null && r.depth !== q.depth) return false;
    return true;
  });
}

module.exports = {
  FIELDS,
  OPERATION_TYPE_LABELS,
  MODE_LABELS,
  ANNOTATION_SUFFIX,
  normalizeKey,
  normalizeCorrelationId,
  fieldForHeader,
  toTraceRecord,
  toTraceRecords,
  createdOnMs,
  sortByCreatedOn,
  filterTraceRecords,
};
