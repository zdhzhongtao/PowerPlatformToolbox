'use strict';

/**
 * errors.js
 * Turn raw failures into a classified error so the CLI / UI / API can say
 * "this is an auth problem" instead of dumping an MSAL stack trace.
 *
 * Kinds: auth | permission | network | bad_request | server | not_found | unknown
 */

const RULES = [
  {
    kind: 'auth',
    status: 401,
    test: /(interactive login timed out|timed out waiting for|user_cancelled|user cancelled|cancelled_by_user|授权超时|用户取消)/i,
    hint: '浏览器授权未完成（超时或取消）。请重新发起登录，并在弹出的浏览器窗口里完成账号选择与同意。',
  },
  {
    kind: 'local',
    status: 409,
    test: /(EADDRINUSE|address already in use)/i,
    hint: '本地回调端口被占用（通常是上一次未完成的登录还在监听）。等 1-2 分钟或重启服务后重试。',
  },
  {
    kind: 'auth',
    status: 401,
    test: /(interaction_required|login_required|invalid_grant|no_tokens_found|AADSTS\d+|Please sign|auth failed|could not acquire token|token has expired)/i,
    hint: '登录已失效或缺失，请重新运行 login 命令完成 Microsoft 登录。',
  },
  {
    kind: 'auth',
    status: 401,
    test: /HTTP 401|Unauthorized|Authorization header is missing/i,
    hint: '服务端返回 401：访问令牌无效或已过期，请重新登录。',
  },
  {
    kind: 'permission',
    status: 403,
    test: /HTTP 403|Forbidden|does not have privilege|MissingPrivilege|not authorized/i,
    hint: '权限不足：当前账号无权读取该对象，请检查环境/表的安全角色。',
  },
  {
    // 证书链被本地网关替换（Cato VPN / Sangfor / 杀软做 TLS 拦截）。
    // 浏览器读 Windows 根证书库所以正常，Node 默认只信任自带 CA 列表 → 报自签名。
    // 放在「请求 xx 失败」之前，这样 MSAL 抛上来的纯文本也能拿到这条解释。
    kind: 'network',
    status: 502,
    test: /(SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|DEPTH_ZERO_SELF_SIGNED|CERT_HAS_EXPIRED|ERR_TLS_CERT|self.signed certificate|unable to verify the first certificate)/i,
    hint: 'HTTPS 证书链被本地网关替换了（VPN / 代理的 TLS 拦截），浏览器信任它、Node 默认不信任 —— 不是网络不通。'
      + '工具会实时读取系统证书库并自动接入；仍失败就用 node --use-system-ca 启动，或设置 NODE_EXTRA_CA_CERTS。',
  },
  {
    // http.js already turned the undici failure into "请求 <host> 失败：<code>"
    // with a host-specific hint. Keep that hint instead of the generic one.
    kind: 'network',
    status: 502,
    test: /^请求 .+ 失败：/,
    hint: '网络不可达：请检查代理 / VPN / DNS，或确认目标端点可访问。',
  },
  {
    kind: 'network',
    status: 502,
    test: /(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|network|socket hang up|getaddrinfo)/i,
    hint: '网络不可达：请检查代理 / VPN / DNS，或确认目标端点可访问。',
  },
  {
    // MSAL collapses DNS / proxy / TLS / tenant-discovery failures into this
    // one code. It is NOT a "please log in again" situation, so it must not be
    // classified as auth — otherwise the UI tells the user to do the thing
    // that cannot possibly fix it.
    kind: 'network',
    status: 502,
    test: /(endpoints_resolution_error|Endpoints cannot be resolved|无法解析登录端点)/i,
    hint: '登录端点连不上（DNS / 代理 / TLS，不是账号问题）：点界面顶部的「诊断」确认是网络拦截还是企业根证书替换，检查代理 / DNS 后重试。',
  },
  {
    kind: 'bad_request',
    status: 400,
    test: /(HTTP 400|Bad Request|invalid \$filter|invalid request|unknown matchType|required)/i,
    hint: '请求参数有误，请检查命令参数或界面输入。',
  },
  {
    kind: 'not_found',
    status: 404,
    test: /(HTTP 404|Not Found|does not exist)/i,
    hint: '对象不存在：请检查表名 / 记录 ID / 环境地址是否正确。',
  },
  {
    kind: 'server',
    status: 502,
    test: /(HTTP 5\d\d|ServiceUnavailable|InternalServerError)/i,
    hint: '目标服务端错误，可稍后重试；持续出现请记录 REQ_ID 反馈。',
  },
];

const KIND_STATUS = {
  auth: 401,
  permission: 403,
  network: 502,
  bad_request: 400,
  not_found: 404,
  server: 502,
  local: 409,
  unknown: 500,
};

/**
 * @param {Error|string} err
 * @returns {{kind:string,status:number,message:string,hint:string|null}}
 */
function classifyError(err) {
  const message = String((err && err.message) || err || 'unknown error');
  // A caller that already knows why (e.g. auth.probeAuthority built a precise
  // DNS / proxy / TLS explanation) wins over the generic rule hint.
  const ownHint = err && typeof err === 'object' ? err.hint : null;
  for (const rule of RULES) {
    if (rule.test.test(message)) {
      return { kind: rule.kind, status: rule.status, message, hint: ownHint || rule.hint };
    }
  }
  // Errors that carry their own kind (auth.getToken's "尚未登录 …") still need
  // a sensible HTTP status — 500 would make the page look like a server bug.
  if (err && typeof err === 'object' && err.kind) {
    return { kind: err.kind, status: KIND_STATUS[err.kind] || 500, message, hint: ownHint || null };
  }
  return { kind: 'unknown', status: 500, message, hint: ownHint || null };
}

/** Human-readable single line for CLI output. */
function describeError(err) {
  const c = classifyError(err);
  const head = `[${c.kind}] ${c.message.split('\n')[0]}`;
  return c.hint ? `${head}\n  → ${c.hint}` : head;
}

module.exports = { classifyError, describeError };
