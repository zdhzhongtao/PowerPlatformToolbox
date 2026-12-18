'use strict';

/**
 * http.js
 * All outbound HTTP goes through here.
 *
 * Why this exists:
 *   Node's fetch (undici) reports every transport problem as the string
 *   "fetch failed" and hides the real reason in `err.cause` (ENOTFOUND /
 *   ECONNRESET / cert error / ...). A query fans out 8 requests at a time and
 *   pulls one SAS payload link per run, so a single transient reset used to
 *   abort the whole search with a message that told the user nothing.
 *
 *   Now: transient errors are retried a couple of times, and a real failure
 *   says which host failed and why.
 */

const TRANSIENT_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Walk the cause chain undici/MSAL attach and collect codes. */
function causeChain(err) {
  const codes = [];
  let cur = err;
  let guard = 0;
  while (cur && guard++ < 8) {
    if (typeof cur.code === 'string') codes.push(cur.code);
    if (typeof cur.errno === 'string' && !codes.includes(cur.errno)) codes.push(cur.errno);
    if (typeof cur.message === 'string' && /CERT|SSL|TLS/i.test(cur.message) && !codes.some((c) => /CERT|SSL|TLS/i.test(c))) {
      codes.push(cur.message.split('\n')[0]);
    }
    cur = cur.cause;
  }
  return codes;
}

function isTransient(err) {
  const codes = causeChain(err);
  return codes.some((c) => TRANSIENT_CODES.has(c));
}

const CERT_RE = /CERT|SSL|TLS|self.signed|unable to verify/i;

/** 证书类错误：值得"补信任"后再试一次，而不是当成网络抖动重试。 */
function isCertError(err) {
  return causeChain(err).some((c) => CERT_RE.test(c));
}

/**
 * 证书报错时的自愈：重新读一次系统证书库并进默认 CA 集合，再试一次。
 * 系统库是现读的（约 20ms），所以换了 VPN / 网关也能当场跟上。
 * 启动时 src/tls.js 已经做过一次；这里兜住"启动之后才连 VPN / 缓存过期 /
 * 启动时导出被安全软件拦了"这些情况。
 */
function healTrust() {
  try {
    return require('./tls').enableSystemTrust();
  } catch (e) {
    return null;
  }
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return String(url).slice(0, 60); }
}

/**
 * Turn a transport error into something a human can act on.
 * @returns {Error} with .hint consumed by errors.classifyError
 */
function wrapFetchError(err, url) {
  const host = hostOf(url);
  const codes = causeChain(err);
  const code = codes[0] || 'unknown';
  const raw = String((err && err.message) || err || 'fetch failed');
  const detail = codes.length ? codes.join(' / ') : raw;
  let hint = null;

  if (/ENOTFOUND|EAI_AGAIN/i.test(detail)) {
    hint = `DNS 解析不到 ${host}：多半是 VPN / 代理 / DNS 问题，先在浏览器打开同域名确认能否访问。`;
  } else if (/ECONNREFUSED/i.test(detail)) {
    hint = `到 ${host} 的连接被拒绝：常见于系统里残留的代理 / VPN 客户端，关掉代理后重试。`;
  } else if (/CERT|SSL|TLS|self.signed|unable to verify/i.test(detail)) {
    // 别再说"关 VPN"。同一台机器浏览器能打开、这里报自签名，原因是链被本地
    // 网关换掉了（Cato / Sangfor / 杀软做 TLS 拦截）：浏览器信任 Windows 根
    // 证书库里的拦截根证书，Node 只信任编译进去的那份 CA 列表。
    // 正常情况启动时 src/tls.js 已经把系统证书库并进来了，走到这条提示
    // 说明那次接入没成功。
    hint = `访问 ${host} 的证书链被本地网关替换（VPN / 代理的 TLS 拦截），浏览器信它、Node 默认不信 —— 不是网络不通。`
      + '工具会实时读取系统证书库并自动接入；若仍报此错，用 node --use-system-ca 启动，'
      + '或把 NODE_EXTRA_CA_CERTS 指向企业根证书后再试。';
  } else if (/ECONNRESET|UND_ERR_SOCKET|EPIPE|closed/i.test(detail)) {
    hint = `与 ${host} 的连接被中断（已自动重试仍失败）：重跑一次即可，持续出现请检查网络设备 / VPN。`;
  } else if (/TIMEOUT|ETIMEDOUT/i.test(detail)) {
    hint = `请求 ${host} 超时（已自动重试仍失败）：网络慢或被拦截，缩小时间范围后重试。`;
  }

  const e = new Error(`请求 ${host} 失败：${detail}`);
  e.code = code;
  e.hint = hint;
  e.url = url;
  e.cause = err;
  return e;
}

/**
 * fetch + 重试 + 可读错误。
 * @param {string} url
 * @param {RequestInit} [init]
 * @param {{retries?:number, timeoutMs?:number}} [opts]
 */
async function fetchWithRetry(url, init = {}, { retries = 2, timeoutMs = 45000 } = {}) {
  let lastErr;
  let healed = false;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      // 5xx / 429 are worth one more shot; everything else is the answer.
      if ((res.status >= 500 || res.status === 429) && attempt < retries) {
        await sleep(250 * (attempt + 1));
        continue;
      }
      return res;
    } catch (e) {
      lastErr = e;
      // 证书链被拦截 → 补上系统根证书再来一次（只做一次，且不占重试次数）。
      if (!healed && isCertError(e)) {
        healed = true;
        const st = healTrust();
        if (st && st.mode === 'system') {
          attempt -= 1;
          continue;
        }
      }
      if (attempt < retries && isTransient(e)) {
        await sleep(250 * (attempt + 1));
        continue;
      }
      throw wrapFetchError(e, url);
    }
  }
  throw wrapFetchError(lastErr, url);
}

module.exports = { fetchWithRetry, wrapFetchError, causeChain, isTransient, isCertError, hostOf };
