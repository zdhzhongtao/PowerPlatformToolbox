'use strict';

/**
 * dataverseClient.js — toolbox-client 只读封装：在线查询 plugintracelogs 并跟随分页。
 *
 * 只读约定：
 *  - 所有 Dataverse 请求只走 GET（toolbox.dataverseFetch 显式 method: 'GET'）；
 *  - 不使用 $top 分页（会抑制 @odata.nextLink），通过 Prefer: odata.maxpagesize=500 分页；
 *  - 跟随 @odata.nextLink 前强制同源校验并转换为宿主网关可接受的相对路径；
 *  - 首轮 $select 字段不存在（HTTP 400）时自动回退最小兼容字段集重试一次；
 *  - 续页继续携带相同的 Prefer 请求头。
 */

const path = require('path');
const errors = require('./errors');
const queryBuilder = require('./queryBuilder');

const toolbox = require(path.resolve(__dirname, '..', '..', '..', 'src', 'Toolbox.NodeBridge', 'toolbox-client'));

const PREFER_HEADER = 'odata.maxpagesize=500, odata.include-annotations="OData.Community.Display.V1.FormattedValue"';
const PREFER_ANNOTATIONS_HEADER = 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"';

function normalizeOrigin(value) {
  try {
    const u = new URL(String(value || '').trim());
    if (!/^https?:$/.test(u.protocol)) return '';
    return u.origin.toLowerCase();
  } catch (e) {
    return '';
  }
}

function orgPathOf(orgUrl) {
  try {
    const u = new URL(String(orgUrl || '').trim());
    return u.pathname.replace(/\/+$/, '');
  } catch (e) {
    return '';
  }
}

/**
 * 校验 @odata.nextLink 同源并转换为 dataverseFetch 可接受的相对路径。
 * 返回值形如 `api/data/v9.2/plugintracelogs?$skiptoken=...`（不含前导斜杠）。
 */
function nextLinkToRelative(nextLink, { allowedOrigins = [], expectedOrgPath = '' } = {}) {
  const raw = String(nextLink == null ? '' : nextLink).trim();
  if (!raw) throw errors.badRequest('@odata.nextLink 为空，无法续页');
  if (/[\r\n]/.test(raw)) throw errors.badRequest('@odata.nextLink 包含非法控制字符，已拒绝跟随');
  const rawPathPart = raw.split('?')[0].split('#')[0];
  if (rawPathPart.includes('..') || /%2e/i.test(rawPathPart)) {
    throw errors.badRequest('@odata.nextLink 路径包含非法片段，已拒绝跟随');
  }

  const isAbsolute = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw);

  // 相对路径（同源）允许直接接受（支持 OP 组织前缀），但同样做路径白名单校验
  if (!isAbsolute) {
    const normalizedExpected = String(expectedOrgPath || '').replace(/\/+$/, '');
    const lowerRaw = raw.toLowerCase();
    const okApiPrefix = lowerRaw.startsWith('/api/data/')
      || lowerRaw.startsWith('api/data/')
      || (normalizedExpected && lowerRaw.startsWith(`${normalizedExpected.toLowerCase()}/api/data/`));
    if (!okApiPrefix) {
      throw errors.badRequest('@odata.nextLink 不是合法的 Dataverse Web API 相对路径，已拒绝跟随');
    }
  }

  let url;
  try {
    url = new URL(raw, 'http://relative.invalid');
  } catch (e) {
    throw errors.badRequest('@odata.nextLink 不是合法 URL，已拒绝跟随');
  }

  if (isAbsolute) {
    if (!/^https?:$/i.test(url.protocol)) {
      throw errors.badRequest('@odata.nextLink 协议不合法（仅允许 http/https），已拒绝跟随');
    }
    if (url.username || url.password) {
      throw errors.badRequest('@odata.nextLink 不允许携带凭据，已拒绝跟随');
    }
    const origin = url.origin.toLowerCase();
    const allowed = (Array.isArray(allowedOrigins) ? allowedOrigins : [allowedOrigins])
      .map(normalizeOrigin)
      .filter(Boolean);
    if (!allowed.length) {
      throw errors.badRequest('无法校验 @odata.nextLink 同源（缺少当前环境地址），已拒绝跟随');
    }
    if (!allowed.includes(origin)) {
      throw errors.badRequest('@odata.nextLink 与当前环境不同源，已拒绝跟随（防 SSRF）');
    }
  }

  const pathname = url.pathname || '';
  if (pathname.includes('%') || pathname.includes('..') || pathname.includes('//')) {
    throw errors.badRequest('@odata.nextLink 路径包含非法片段，已拒绝跟随');
  }

  const apiIdx = pathname.toLowerCase().indexOf('/api/data/');
  if (apiIdx < 0) {
    throw errors.badRequest('@odata.nextLink 路径不是 Dataverse Web API 路径，已拒绝跟随');
  }
  const prefix = pathname.slice(0, apiIdx);
  if (isAbsolute && expectedOrgPath) {
    const normalizedPrefix = prefix.replace(/\/+$/, '');
    const normalizedExpected = String(expectedOrgPath).replace(/\/+$/, '');
    if (normalizedPrefix.toLowerCase() !== normalizedExpected.toLowerCase()) {
      throw errors.badRequest('@odata.nextLink 路径前缀与当前环境不一致，已拒绝跟随');
    }
  }
  const apiPart = pathname.slice(apiIdx);
  if (!/^\/api\/data\/v\d+\.\d+\/plugintracelogs$/i.test(apiPart)) {
    throw errors.badRequest('@odata.nextLink 路径不在允许的 plugintracelogs 范围内，已拒绝跟随');
  }

  const search = url.search || '';
  if (/[\r\n]/.test(search)) {
    throw errors.badRequest('@odata.nextLink 查询串包含非法控制字符，已拒绝跟随');
  }
  return `${apiPart.replace(/^\/+/, '')}${search}`;
}

/**
 * 默认页面请求：通过宿主统一认证网关发起 GET。
 * @returns {Promise<object>} 解析后的 JSON
 */
async function defaultFetchPage(relativePath, { headers = {}, connId = 'active' } = {}) {
  if (!toolbox.isPluginMode()) {
    throw errors.auth('当前未运行在 Toolbox.Host 插件模式下，无法在线查询 Dataverse。');
  }
  const reqHeaders = { Accept: 'application/json', ...headers };
  const res = await toolbox.dataverseFetch(relativePath, {
    connId,
    method: 'GET',
    headers: reqHeaders,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch (e) {
    json = null;
  }
  if (!res.ok) {
    let msg = '';
    if (json && json.error) {
      if (typeof json.error === 'string') msg = json.error;
      else msg = json.error.message || json.error.code || '';
    }
    if (!msg) msg = `Dataverse Web API HTTP ${res.status}`;
    const err = new Error(`HTTP ${res.status}: ${String(msg).slice(0, 500)}`);
    err.statusCode = res.status;
    err.hint = json && json.hint ? json.hint : null;
    throw err;
  }
  return json && typeof json === 'object' ? json : {};
}

function isFieldSelectError(err) {
  if (!err || err.statusCode !== 400) return false;
  const msg = String(err.message || '');
  // 仅针对 400 字段/属性不存在或无效 $select 列才降级重试，避免误伤其他 400 错误
  return /(could not find a property|no property .* exists|property .* does not exist|column .* does not exist|attribute .* does not exist|field .* does not exist|does not exist on type|doesn't exist on type|invalid (property|field|column|attribute|select)|unrecognized (property|field|column|attribute)|unknown (property|field|column|attribute)|not a valid (property|field|column|attribute)|could not find.*(property|field|column|attribute))/i.test(msg);
}

/**
 * 分页拉取 plugintracelogs。
 * @param {object} q normalizeQueryInput() 的结果
 * @param {object} opts
 */
async function queryTraceLogs(q, opts = {}) {
  const {
    connId = 'active',
    fetchPage = defaultFetchPage,
    allowedOrigins = [],
    expectedOrgPath = '',
    timeBudgetMs = 120000,
    signal,
    onProgress = null,
    now = () => Date.now(),
    maxPages = 200,
  } = opts;

  if (!q || !q.from || !q.to) {
    throw errors.badRequest('缺少查询时间范围');
  }
  const maxRecords = Number.isSafeInteger(Number(q.maxRecords)) && Number(q.maxRecords) > 0
    ? Number(q.maxRecords)
    : 5000;
  const startedAt = now();
  let select = queryBuilder.FULL_SELECT_FIELDS;
  let usedFallback = false;
  let relativePath = queryBuilder.buildMainQueryPath(q, { select });
  const headers = { Prefer: PREFER_HEADER };
  const records = [];
  let pages = 0;
  let truncated = false;
  let truncatedReason = null;
  let hasNextLink = false;
  let lastNextLink = null;

  while (relativePath) {
    if (signal && signal.aborted) {
      throw errors.cancelled('查询已取消');
    }
    if (pages >= maxPages) {
      truncated = true;
      truncatedReason = 'page_limit';
      break;
    }
    if (now() - startedAt > timeBudgetMs) {
      truncated = true;
      truncatedReason = 'time_budget';
      break;
    }

    let data;
    try {
      data = await fetchPage(relativePath, { headers, connId });
    } catch (err) {
      if (!usedFallback && pages === 0 && isFieldSelectError(err)) {
        usedFallback = true;
        select = queryBuilder.MINIMAL_SELECT_FIELDS;
        relativePath = queryBuilder.buildMainQueryPath(q, { select });
        continue;
      }
      throw err;
    }
    if (signal && signal.aborted) {
      throw errors.cancelled('查询已取消');
    }
    pages += 1;
    const pageRecords = data && Array.isArray(data.value) ? data.value : [];
    let cutInsidePage = false;
    for (const rec of pageRecords) {
      if (records.length >= maxRecords) {
        cutInsidePage = true;
        break;
      }
      records.push(rec);
    }
    const next = data && typeof data['@odata.nextLink'] === 'string' ? data['@odata.nextLink'] : null;
    hasNextLink = Boolean(next);

    if (onProgress) {
      try {
        onProgress({ pages, count: records.length, truncated: cutInsidePage || Boolean(next) });
      } catch (e) { /* progress callback must not break query */ }
    }

    if (cutInsidePage) {
      truncated = true;
      truncatedReason = 'max_records';
      break;
    }
    if (records.length >= maxRecords) {
      if (next) {
        truncated = true;
        truncatedReason = 'max_records';
      }
      break;
    }
    if (!next) break;
    if (now() - startedAt > timeBudgetMs) {
      truncated = true;
      truncatedReason = 'time_budget';
      break;
    }
    lastNextLink = next;
    relativePath = nextLinkToRelative(next, { allowedOrigins, expectedOrgPath });
  }

  return {
    records,
    count: records.length,
    pages,
    truncated,
    truncatedReason,
    hasNextLink: truncated ? hasNextLink : false,
    lastNextLink,
    usedFallbackSelect: usedFallback,
    select,
    elapsedMs: now() - startedAt,
  };
}

/**
 * 单次 CorrelationId 时间线查询（允许使用 $top=200）。
 */
async function fetchTimeline(correlationId, opts = {}) {
  const {
    connId = 'active',
    fetchPage = defaultFetchPage,
    limit = 200,
    now = () => Date.now(),
  } = opts;
  const startedAt = now();
  const headers = { Prefer: PREFER_ANNOTATIONS_HEADER };
  let select = queryBuilder.FULL_SELECT_FIELDS;
  let usedFallback = false;
  let relativePath = queryBuilder.buildTimelineQueryPath(correlationId, { limit, select });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const data = await fetchPage(relativePath, { headers, connId });
      const records = data && Array.isArray(data.value) ? data.value : [];
      return { records, count: records.length, usedFallbackSelect: usedFallback, elapsedMs: now() - startedAt };
    } catch (err) {
      if (!usedFallback && isFieldSelectError(err)) {
        usedFallback = true;
        select = queryBuilder.MINIMAL_SELECT_FIELDS;
        relativePath = queryBuilder.buildTimelineQueryPath(correlationId, { limit, select });
        continue;
      }
      throw err;
    }
  }
  return { records: [], count: 0, usedFallbackSelect: usedFallback, elapsedMs: now() - startedAt };
}

module.exports = {
  PREFER_HEADER,
  PREFER_ANNOTATIONS_HEADER,
  normalizeOrigin,
  orgPathOf,
  nextLinkToRelative,
  defaultFetchPage,
  queryTraceLogs,
  fetchTimeline,
};
