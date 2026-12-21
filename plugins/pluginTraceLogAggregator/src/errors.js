'use strict';

/**
 * errors.js — classified failures for the Plugin Trace Log Aggregator.
 * Mirrors the conventions used by the other Node plugins in this repo.
 */

const KINDS = {
  AUTH: 'AUTH',
  PERMISSION: 'PERMISSION',
  NETWORK: 'NETWORK',
  NOT_FOUND: 'NOT_FOUND',
  BAD_REQUEST: 'BAD_REQUEST',
  TRUNCATED: 'TRUNCATED',
  CANCELLED: 'CANCELLED',
  SERVER: 'SERVER',
  UNKNOWN: 'UNKNOWN',
};

const DEFAULT_HINTS = {
  AUTH: '连接缺失或已过期：请回到工作台顶部连接栏重新连接目标环境。',
  PERMISSION: '当前账号没有读取 plugintracelog 的权限：请在环境安全角色中授予“插件跟踪日志”读取权限。',
  NETWORK: '网络不可达：检查代理 / VPN / DNS，并确认环境地址可访问。',
  NOT_FOUND: '没有找到匹配记录：确认筛选条件与记录 GUID 是否正确。',
  BAD_REQUEST: '参数有误：检查时间范围、实体/消息名称与 GUID 格式。',
  TRUNCATED: '结果已达到最大记录数上限，请缩小时间范围或增加筛选条件。',
  CANCELLED: '查询已取消。',
  SERVER: 'Dataverse 服务端错误，可稍后重试。',
  UNKNOWN: null,
};

class AggregatorError extends Error {
  constructor(kind, message, { hint = null, detail = null, httpStatus = null } = {}) {
    super(message);
    this.name = 'AggregatorError';
    this.kind = kind;
    this.hint = hint === null ? DEFAULT_HINTS[kind] || null : hint;
    this.detail = detail;
    this.httpStatus = httpStatus;
  }
}

const auth = (msg, extra) => new AggregatorError(KINDS.AUTH, msg, extra);
const permission = (msg, extra) => new AggregatorError(KINDS.PERMISSION, msg, extra);
const network = (msg, extra) => new AggregatorError(KINDS.NETWORK, msg, extra);
const notFound = (msg, extra) => new AggregatorError(KINDS.NOT_FOUND, msg, extra);
const badRequest = (msg, extra) => new AggregatorError(KINDS.BAD_REQUEST, msg, { httpStatus: 400, ...(extra || {}) });
const truncated = (msg, extra) => new AggregatorError(KINDS.TRUNCATED, msg, extra);
const cancelled = (msg, extra) => new AggregatorError(KINDS.CANCELLED, msg, extra);

/** Turn an arbitrary thrown value into an AggregatorError with a readable kind. */
function classify(err) {
  if (err instanceof AggregatorError) return err;
  const msg = String((err && err.message) || err || 'unknown error');
  if (err && typeof err.kind === 'string' && KINDS[err.kind]) {
    return new AggregatorError(KINDS[err.kind], msg, {
      hint: err.hint != null ? err.hint : null,
      detail: err.detail != null ? err.detail : null,
      httpStatus: err.httpStatus != null ? err.httpStatus : null,
    });
  }
  if (/(AADSTS\d+|invalid_grant|invalid_token|interaction_required|login_required|no_tokens_found|Please sign)/i.test(msg)) {
    return auth(msg);
  }
  if (/HTTP 401|Unauthorized|Authorization header is missing|当前尚未连接任何环境|未处于已连接状态/i.test(msg)) return auth(msg);
  if (/HTTP 403|Forbidden|privilege|not authorized|PrincipalAccess/i.test(msg)) return permission(msg);
  if (/(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|socket hang up|timed out after)/i.test(msg)) {
    return network(msg);
  }
  if (/HTTP 404|Not Found/i.test(msg)) return notFound(msg);
  if (/HTTP 400|Bad Request|invalid/i.test(msg)) return badRequest(msg);
  if (/HTTP 5\d\d|ServiceUnavailable|InternalServerError/i.test(msg)) return new AggregatorError(KINDS.SERVER, msg);
  return new AggregatorError(KINDS.UNKNOWN, msg, { hint: null });
}

function describe(err) {
  const e = classify(err);
  const first = String(e.message).split('\n')[0];
  return e.hint ? `[${e.kind}] ${first}\n  → ${e.hint}` : `[${e.kind}] ${first}`;
}

module.exports = {
  KINDS,
  AggregatorError,
  auth,
  permission,
  network,
  notFound,
  badRequest,
  truncated,
  cancelled,
  classify,
  describe,
};
