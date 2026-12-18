'use strict';

/**
 * errors.js — typed, classified failures for the locator.
 *
 * The UI/CLI must be able to tell the operator which of these happened:
 *   auth / permission / network / bad input / not found / multiple matches /
 *   MCP capability missing / server error.
 */

const KINDS = {
  AUTH: 'AUTH',
  PERMISSION: 'PERMISSION',
  NETWORK: 'NETWORK',
  NOT_FOUND: 'NOT_FOUND',
  MULTIPLE_MATCHES: 'MULTIPLE_MATCHES',
  UNSUPPORTED: 'UNSUPPORTED',
  BAD_REQUEST: 'BAD_REQUEST',
  SERVER: 'SERVER',
  MCP_UNAVAILABLE: 'MCP_UNAVAILABLE',
  UNKNOWN: 'UNKNOWN',
};

const DEFAULT_HINTS = {
  AUTH: '登录缺失或已过期：运行 `node src/cli.js login` 重新登录 Dataverse。',
  PERMISSION: '当前账号没有该表/记录的读取权限，请检查安全角色，或确认记录属于其他业务部门。',
  NETWORK: '网络不可达：检查代理 / VPN / DNS，并确认 Dataverse 环境地址可访问。',
  NOT_FOUND: '没有找到匹配记录：确认表逻辑名与记录 GUID 是否正确。',
  MULTIPLE_MATCHES: '条件匹配到多条记录：请补充更精确的条件，或改用记录 GUID。',
  UNSUPPORTED: '当前 MCP 工具集不提供该能力，详见 tools 命令输出。',
  BAD_REQUEST: '参数有误：检查表名（逻辑名）、GUID 格式与筛选条件。',
  SERVER: 'Dataverse 服务端错误，可稍后重试。',
  MCP_UNAVAILABLE: 'MCP 端点不可用：检查 dataverse.mcpEndpoint 配置与网络连通性。',
  UNKNOWN: null,
};

class LocatorError extends Error {
  constructor(kind, message, { hint = null, detail = null } = {}) {
    super(message);
    this.name = 'LocatorError';
    this.kind = kind;
    this.hint = hint === null ? DEFAULT_HINTS[kind] || null : hint;
    this.detail = detail;
  }
}

const auth = (msg, extra) => new LocatorError(KINDS.AUTH, msg, extra);
const permission = (msg, extra) => new LocatorError(KINDS.PERMISSION, msg, extra);
const network = (msg, extra) => new LocatorError(KINDS.NETWORK, msg, extra);
const notFound = (msg, extra) => new LocatorError(KINDS.NOT_FOUND, msg, extra);
const multiple = (msg, extra) => new LocatorError(KINDS.MULTIPLE_MATCHES, msg, extra);
const unsupported = (msg, extra) => new LocatorError(KINDS.UNSUPPORTED, msg, extra);
const badRequest = (msg, extra) => new LocatorError(KINDS.BAD_REQUEST, msg, extra);
const mcpUnavailable = (msg, extra) => new LocatorError(KINDS.MCP_UNAVAILABLE, msg, extra);

/**
 * Turn an arbitrary thrown value into a LocatorError with the right kind.
 * Also knows the platform's own wording (AADSTS / 401 / 403 / 0x80040217 …).
 */
function classify(err) {
  if (err instanceof LocatorError) return err;
  const msg = String((err && err.message) || err || 'unknown error');
  if (err instanceof Error && typeof err.kind === 'string' && KINDS[err.kind]) {
    return new LocatorError(KINDS[err.kind], msg, {
      hint: err.hint != null ? err.hint : null,
      detail: err.detail != null ? err.detail : null,
    });
  }

  if (/(AADSTS\d+|invalid_grant|invalid_token|interaction_required|login_required|no_tokens_found|Please sign)/i.test(msg)) {
    return auth(msg);
  }
  if (/(HTTP|MCP HTTP) 401|Unauthorized|Authorization header is missing/i.test(msg)) return auth(msg);
  if (/(HTTP|MCP HTTP) 403|Forbidden|privilege|not authorized|PrincipalAccess/i.test(msg)) return permission(msg);
  if (/(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|socket hang up|timed out after)/i.test(msg)) {
    return network(msg);
  }
  if (/(HTTP|MCP HTTP) 404|Not Found/i.test(msg)) return notFound(msg);
  if (/(0x80040217|does not exist|could not be found|not found)/i.test(msg)) return notFound(msg);
  if (/(HTTP|MCP HTTP) 400|Bad Request|invalid/i.test(msg)) return badRequest(msg);
  if (/(HTTP|MCP HTTP) 5\d\d|ServiceUnavailable|InternalServerError/i.test(msg)) return new LocatorError(KINDS.SERVER, msg);
  return new LocatorError(KINDS.UNKNOWN, msg, { hint: null });
}

/** One-line rendering for CLI. */
function describe(err) {
  const e = classify(err);
  const first = String(e.message).split('\n')[0];
  return e.hint ? `[${e.kind}] ${first}\n  → ${e.hint}` : `[${e.kind}] ${first}`;
}

module.exports = {
  KINDS,
  LocatorError,
  auth,
  permission,
  network,
  notFound,
  multiple,
  unsupported,
  badRequest,
  mcpUnavailable,
  classify,
  describe,
};
