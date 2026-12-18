'use strict';

/**
 * auth.js
 * Microsoft Entra OAuth (China cloud) for Power Automate.
 *
 * Flow: Authorization Code + PKCE (public client).
 * Token cache is persisted to .cache/token-cache.json so login is only
 * needed once; subsequent runs use silent refresh.
 *
 * TWO WAYS TO OPEN THE LOGIN PAGE — and why it matters:
 *   - Web UI  : the server never launches a browser. It hands the authorize
 *               URL to the page (onAuthUrl), and the page opens it in the very
 *               browser the user is already looking at, so the existing
 *               session/cookies of that browser (and its signed-in account)
 *               are reused. Launching a browser from the server used to pick
 *               whatever Edge profile was configured, which is the wrong
 *               account whenever the UI is open in another browser.
 *   - CLI     : no page exists, so a system browser is launched (see
 *               makeOpenBrowser).
 *
 * NOTE: audience (resource) = https://service.powerautomate.cn
 *       api endpoint        = https://api.powerautomate.cn   (used in powerAutomateApi.js)
 *       Do NOT confuse the two.
 */

const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const msal = require('@azure/msal-node');

/**
 * 工具集入口（launcher）记住的「上次用的 Edge Profile」—— 与 launcher/browser.js
 * 共用同一个记录文件。找到就用它，让 CLI 登录落到同一个账号上。
 * 读不到 / 没装工具集时返回 null，由 config.edgeProfileDirectory 兜底。
 */
function sharedEdgeProfile() {
  try {
    // PP_BROWSER_PROFILE_FILE 只用于测试 / 特殊部署，正常走下面两个约定位置
    const candidates = [
      process.env.PP_BROWSER_PROFILE_FILE,
      path.join(PROJECT_ROOT, '..', 'launcher', '.browser-profile.json'),
      path.join(DATA_DIR, 'launcher', '.browser-profile.json'),
    ].filter(Boolean);
    for (const p of candidates) {
      if (!fs.existsSync(p)) continue;
      const v = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (v && v.profileDir) return v.profileDir;
    }
  } catch (e) {
    /* 记录坏了就当没有 */
  }
  return null;
}

/**
 * CLI / exe fallback: launch a browser process. Profile 顺序：
 *   ① launcher 记住的那个（上次启动工具集用的）
 *   ② config.edgeProfileDirectory（显式配置）
 *   ③ 都没有 → 系统默认浏览器
 * 只有没有页面可交（CLI）时才走到这里。
 */
function makeOpenBrowser(cfg) {
  return function openBrowser(url) {
    return new Promise((resolve, reject) => {
      const profile = sharedEdgeProfile() || (cfg && cfg.edgeProfileDirectory) || null;
      let cmd;
      if (process.platform === 'win32' && profile) {
        const edge = '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"';
        cmd = `${edge} --profile-directory="${profile}" "${url}"`;
      } else if (process.platform === 'win32') {
        // no profile pinned -> whatever the user's default browser is
        cmd = `start "" "${url}"`;
      } else if (process.platform === 'darwin') {
        cmd = `open "${url}"`;
      } else {
        cmd = `xdg-open "${url}"`;
      }
      exec(cmd, (err) => (err ? reject(err) : resolve()));
    });
  };
}

const PROJECT_ROOT = path.join(__dirname, '..');
// 打包成 exe 后 __dirname 指向只读快照，可写数据(config.json / .cache)要放到 exe 同级目录；
// 以源码方式运行时沿用项目根目录。
const isPackaged = () => !!process.pkg;
const DATA_DIR = isPackaged() ? path.dirname(process.execPath) : PROJECT_ROOT;
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const CACHE_DIR = path.join(DATA_DIR, '.cache');
const CACHE_FILE = path.join(CACHE_DIR, 'token-cache.json');
// Which account the user logged in with LAST. MSAL's cache happily holds several
// accounts (one per browser/profile), and picking `accounts[0]` meant a fresh
// login as B could keep querying as A. One small file fixes the ambiguity.
const ACTIVE_FILE = path.join(CACHE_DIR, 'active-account.json');

function readActiveAccount() {
  try {
    return JSON.parse(fs.readFileSync(ACTIVE_FILE, 'utf8'));
  } catch (e) {
    return null;
  }
}

function writeActiveAccount(account) {
  if (!account) return;
  try {
    if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(ACTIVE_FILE, JSON.stringify({
      homeAccountId: account.homeAccountId || null,
      username: account.username || null,
      at: new Date().toISOString(),
    }, null, 2));
  } catch (e) {
    // Not being able to remember the choice must not break login.
  }
}

function accountHomeId(acc) {
  if (!acc || typeof acc !== 'object') return null;
  return acc.homeAccountId || acc.home_account_id || null;
}

/**
 * Pick which cached account to use. Pure so it can be tested.
 * Handles both in-memory MSAL accounts (`homeAccountId`) and raw on-disk
 * token-cache.json entries (`home_account_id`).
 * @param {Array} accounts MSAL accounts from the token cache
 * @param {{homeAccountId?:string, username?:string}|null} active last login
 */
function pickAccount(accounts, active) {
  if (!accounts || !accounts.length) return null;
  if (active) {
    const targetId = active.homeAccountId || active.home_account_id || null;
    if (targetId) {
      const byId = accounts.find((a) => accountHomeId(a) === targetId);
      if (byId) return byId;
    }
    if (active.username) {
      const byName = accounts.find(
        (a) => String(a.username || '').toLowerCase() === String(active.username).toLowerCase(),
      );
      if (byName) return byName;
    }
  }
  return accounts[0];
}

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    // exe 首次运行：把内嵌在快照里的默认 config.json 释放到 exe 同级目录
    if (isPackaged()) {
      const embedded = path.join(PROJECT_ROOT, 'config.json');
      if (fs.existsSync(embedded)) {
        fs.writeFileSync(CONFIG_PATH, fs.readFileSync(embedded));
      }
    }
  }
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error(`config.json not found at ${CONFIG_PATH}`);
  }
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  if (!cfg.tenantId) {
    throw new Error('Please fill in tenantId in config.json first.');
  }
  if (!cfg.clientId) {
    throw new Error('Please fill in clientId in config.json first.');
  }
  return cfg;
}

function buildCachePlugin() {
  return {
    beforeCacheAccess: async (cacheContext) => {
      if (fs.existsSync(CACHE_FILE)) {
        cacheContext.tokenCache.deserialize(fs.readFileSync(CACHE_FILE, 'utf8'));
      }
    },
    afterCacheAccess: async (cacheContext) => {
      if (cacheContext.cacheHasChanged) {
        if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
        fs.writeFileSync(CACHE_FILE, cacheContext.tokenCache.serialize());
      }
    },
  };
}

/** Portal host for deep links (e.g. https://make.powerautomate.cn). */
function portalBaseFor(cfg) {
  const explicit = cfg && cfg.cloud && cfg.cloud.portalBase;
  if (explicit) return String(explicit).replace(/\/+$/, '');
  const apiBase = String((cfg && cfg.cloud && cfg.cloud.apiBase) || '');
  if (/\.powerautomate\.com\b/i.test(apiBase) || /flow\.microsoft\.com\b/i.test(apiBase)) {
    return 'https://make.powerautomate.com';
  }
  return 'https://make.powerautomate.cn';
}

/** Api hostname for TLS diagnostics (e.g. api.powerautomate.cn). */
function apiHostFor(cfg) {
  const raw = String((cfg && cfg.cloud && cfg.cloud.apiBase) || 'https://api.powerautomate.cn');
  try { return new URL(raw).hostname; } catch { return 'api.powerautomate.cn'; }
}

/** Whether an interactive error should abort immediately instead of retrying the next scope. */
function isAbortiveInteractiveError(err) {
  const text = `${String((err && err.errorCode) || '')} ${String((err && err.message) || err || '')}`;
  return /(user_cancelled|user cancelled|cancelled_by_user|interactive login timed out|timed out waiting for|EADDRINUSE|address already in use|endpoints_resolution_error|ENOTFOUND|ECONNREFUSED|ECONNRESET|SELF_SIGNED_CERT|CERT_)/i.test(text);
}

/** Authority host, e.g. "login.chinacloudapi.cn" (no scheme, no trailing slash). */
function cloudHost(cfg) {
  return String((cfg.cloud && cfg.cloud.authority) || '')
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
}

/**
 * Sovereign clouds must be declared up-front: passing `knownAuthorities` makes
 * MSAL skip the instance-discovery round trip (`/common/discovery/instance`)
 * and go straight to `{authority}/{tenant}/v2.0/.well-known/openid-configuration`.
 *
 * That round trip is a needless failure point — and when it fails MSAL reports
 * it as the opaque `endpoints_resolution_error: Endpoints cannot be resolved`,
 * hiding whether DNS, TLS or a corporate proxy broke.
 *
 * Override in config.json:
 *   cloud.knownAuthorities: ["login.chinacloudapi.cn"]   // use these, skip discovery
 *   cloud.knownAuthorities: []                           // opt out, use discovery
 */
function knownAuthoritiesFor(cfg) {
  const explicit = cfg.cloud && cfg.cloud.knownAuthorities;
  if (Array.isArray(explicit)) return explicit.length ? explicit.map(String) : undefined;
  const host = cloudHost(cfg);
  return host ? [host] : undefined;
}

function createPca(cfg) {
  const knownAuthorities = knownAuthoritiesFor(cfg);
  return new msal.PublicClientApplication({
    auth: {
      clientId: cfg.clientId,
      authority: `${cfg.cloud.authority}/${cfg.tenantId}`,
      ...(knownAuthorities ? { knownAuthorities } : {}),
    },
    cache: { cachePlugin: buildCachePlugin() },
    system: {
      loggerOptions: {
        logLevel: msal.LogLevel.Warning,
        loggerCallback: (level, message) => {
          if (level <= msal.LogLevel.Error) console.error('[msal]', message);
        },
      },
    },
  });
}

function scopeCandidates(cfg) {
  const resource = cfg.cloud.resource;
  if (Array.isArray(cfg.scopes) && cfg.scopes.length > 0) return cfg.scopes;
  // First try .default; some tenants only allow user_impersonation on this resource.
  return [`${resource}/.default`, `${resource}/user_impersonation`];
}

async function getAccounts(pca) {
  return pca.getTokenCache().getAllAccounts();
}

// ---------------------------------------------------------------- diagnostics
//
// MSAL wraps EVERY failure of its endpoint discovery into one opaque error:
//   endpoints_resolution_error: Endpoints cannot be resolved
// (see msal-common AuthorityFactory.createDiscoveredInstance — it catches and
// replaces the cause). DNS failure, a proxy block page, an expired corporate
// root CA and a 5xx all look identical.
//
// probeAuthority() re-creates the same request ourselves so the real reason
// survives. It is only run on the interactive path (or on demand), never in
// front of a silent token acquisition, so the fast path stays fast.

const PROBE_TIMEOUT_MS = 12000;

function explainNetworkError(err) {
  const code = String((err && (err.code || err.cause?.code)) || '');
  const name = String((err && err.name) || '');
  if (/ENOTFOUND|EAI_AGAIN/i.test(code)) {
    return 'DNS 解析失败：主机名查不到。检查网络 / DNS，或确认代理是否返回了错误页。';
  }
  if (/ECONNREFUSED/i.test(code)) {
    return '连接被拒绝：本机到该端点的 443 端口不通，多为防火墙 / 代理规则拦截。';
  }
  if (/ECONNRESET|socket hang up/i.test(code) || /ECONNRESET/i.test(String(err && err.message))) {
    return '连接被重置：常见于企业代理 / VPN 中途切断 TLS。';
  }
  if (/ETIMEDOUT|TimeoutError|AbortError/i.test(code) || /timed? ?out|AbortError|TimeoutError/i.test(name + ' ' + String(err && err.message))) {
    return `连接超时（>${Math.round(PROBE_TIMEOUT_MS / 1000)}s）：代理 / VPN 没放行该端点，或网络极慢。`;
  }
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/i.test(code)) {
    return 'TLS 证书链被本地网关替换了（VPN / 代理的 TLS 拦截）：浏览器读系统证书库所以正常，Node 默认只信任自带的 CA 列表 → 判定为自签名。不是网络问题。';
  }
  return `${code || name || '未知错误'}: ${String((err && err.message) || err).split('\n')[0]}`;
}

/**
 * Verify that the China-cloud authority can actually be resolved and that it
 * answers with a real openid-configuration document.
 *
 * @returns {Promise<{ok:boolean, url:string, ms:number, status?:number,
 *   tokenEndpoint?:string, issuer?:string, reason?:string, hint?:string,
 *   knownAuthorities:string[]}>}
 */
async function probeAuthority(cfg, { timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const cfgLocal = cfg || loadConfig();
  const authority = String(cfgLocal.cloud.authority).replace(/\/+$/, '');
  const tenant = cfgLocal.tenantId || 'organizations';
  const url = `${authority}/${tenant}/v2.0/.well-known/openid-configuration`;
  const knownAuthorities = knownAuthoritiesFor(cfgLocal) || [];
  const startedAt = Date.now();

  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    return {
      ok: false,
      url,
      ms: Date.now() - startedAt,
      reason: explainNetworkError(e),
      hint: '浏览器能打开该 url 却报证书 / TLS 错时，不要关 VPN：那是 Node 不信任企业根证书，'
        + '工具已在启动时接入系统证书库（见 src/tls.js），仍失败就重新启动一次工具。',
      knownAuthorities,
    };
  }

  const ms = Date.now() - startedAt;
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    const blocked = res.status === 403 || res.status === 407 || res.status === 451;
    return {
      ok: false,
      url,
      ms,
      status: res.status,
      reason: `HTTP ${res.status} ${res.statusText || ''}`.trim(),
      hint: blocked
        ? '请求被拦截（403/407）：多为企业代理要求认证或策略阻断该端点。'
        : `该端点返回 HTTP ${res.status}，把此状态码发给代理 / 网络管理员核对。`,
      bodyHead: text.slice(0, 200),
      knownAuthorities,
    };
  }

  let body = null;
  try { body = JSON.parse(text); } catch (e) { /* handled below */ }
  if (!body || !body.token_endpoint) {
    return {
      ok: false,
      url,
      ms,
      status: res.status,
      reason: '返回内容不是有效的 openid-configuration（缺 token_endpoint）',
      hint: '拿到的是 HTML / 拦截页而不是 JSON，通常是代理或 WAF 插入的响应。',
      bodyHead: text.slice(0, 200),
      knownAuthorities,
    };
  }

  return {
    ok: true,
    url,
    ms,
    status: res.status,
    tokenEndpoint: body.token_endpoint,
    issuer: body.issuer || null,
    knownAuthorities,
  };
}

/** Turn a failed probe into the error thrown at the caller. */
function endpointProbeError(probe) {
  const err = new Error(`无法解析登录端点（${probe.url}）：${probe.reason}`);
  err.kind = 'network';
  err.probe = probe;
  err.hint = probe.hint
    || '浏览器能打开该 url 而这里失败时，多半是 Node 不信任系统证书库里的企业根证书（工具已自动接入）'
     + '，或本进程走了残留代理；检查代理 / VPN / DNS 后重试。';
  return err;
}

/** One-line summary for CLI / UI. */
function describeProbe(probe) {
  if (!probe) return '未探测';
  const head = probe.ok
    ? `端点正常（HTTP ${probe.status}，${probe.ms}ms）`
    : `端点异常（${probe.reason}${probe.status ? ` / HTTP ${probe.status}` : ''}，${probe.ms}ms）`;
  const tail = probe.ok
    ? `token: ${probe.tokenEndpoint}`
    : `${probe.url}${probe.hint ? `\n  → ${probe.hint}` : ''}`;
  return `${head}\n  ${tail}`;
}


/**
 * Acquire an access token. Tries silent (cached/refreshed) first,
 * falls back to interactive browser login.
 * Scope strategy: try `.default`, fall back to `user_impersonation`.
 */
/**
 * @param {object}   [opts]
 * @param {boolean}  [opts.forceLogin] skip the silent/cache attempt
 * @param {Function} [opts.onAuthUrl]  async (url) => {} — hand the authorize URL
 *   to the caller instead of launching a browser. The web UI uses this so the
 *   login happens in the browser that is already showing the page (its cookies
 *   and signed-in accounts), never in some other configured browser/profile.
 */
async function getToken({ forceLogin = false, onAuthUrl = null, allowInteractive = true } = {}) {
  const cfg = loadConfig();
  const pca = createPca(cfg);
  const candidates = scopeCandidates(cfg);
  let cachedAccounts = [];
  let selectedAccount = null;

  if (!forceLogin) {
    const accounts = await getAccounts(pca);
    cachedAccounts = accounts;
    if (accounts.length > 0) {
      const account = pickAccount(accounts, readActiveAccount());
      selectedAccount = account;
      if (accounts.length > 1) {
        console.log(`[auth] 缓存中有 ${accounts.length} 个账号，本次使用 ${account.username}`);
      }
      let silentErr = null;
      for (const sc of candidates) {
        try {
          const res = await pca.acquireTokenSilent({ account, scopes: [sc] });
          return { token: res.accessToken, account, cfg };
        } catch (e) {
          silentErr = e;
          // A cached account can still be unusable (expired RT, tenant change).
          // Keep the reason - it used to be swallowed and the user only ever
          // saw the opaque error from the interactive attempt that followed.
          console.log(`[auth] 静默获取令牌失败（${sc}）：${String(e.message || e).split('\n')[0]}`);
        }
      }
      if (silentErr) console.log('[auth] 缓存令牌不可用，转为交互式登录');
    }
  }

  // The HTTP server passes allowInteractive:false. It must never launch a
  // browser by itself — the login window has to come from the page, so the
  // account used is the one signed in on the browser the user is looking at.
  // Otherwise a background query suddenly pops Edge (or some other profile).
  if (!allowInteractive) {
    const who = (selectedAccount && selectedAccount.username)
      || (cachedAccounts[0] && cachedAccounts[0].username);
    const e = new Error(who
      ? `缓存里的账号 ${who} 令牌已失效（需要重新登录）`
      : '尚未登录 Power Automate');
    e.kind = 'auth';
    e.hint = '点页面顶部的「登录」，登录窗口会在你当前这个浏览器里打开；'
      + '用的是它已经登录的账号，不会切到别的浏览器。';
    throw e;
  }

  // Interactive login needs a working authority. Probe it first so a DNS /
  // proxy / TLS problem is reported as such instead of "Endpoints cannot be
  // resolved" after the browser window has already opened.
  const probe = await probeAuthority(cfg);
  if (!probe.ok) throw endpointProbeError(probe);

  // Browser hand-off: the page opens the URL in ITS OWN browser. Only the CLI
  // (no page) falls back to launching a process.
  const openBrowser = typeof onAuthUrl === 'function'
    ? async (url) => { await onAuthUrl(url); }
    : makeOpenBrowser(cfg);
  if (typeof onAuthUrl === 'function') {
    console.log('Handing the login URL to the web page (same browser, same account)...');
  } else {
    console.log('Opening browser for Microsoft login (China cloud)...');
  }

  // Redirect lands on our local listener; this page is what the user closes.
  const successTemplate = [
    '<div style="font-family:Segoe UI,Microsoft YaHei,sans-serif;padding:28px;text-align:center">',
    '<h3 style="color:#15803d;margin:0 0 8px">登录成功</h3>',
    '<p style="color:#444;font-size:14px;margin:0">可以关闭此窗口，回到查询页面继续。</p>',
    '</div>',
    '<script>if (window.opener) setTimeout(function(){ window.close(); }, 1200);</script>',
  ].join('');
  const errorTemplate = [
    '<div style="font-family:Segoe UI,Microsoft YaHei,sans-serif;padding:28px;text-align:center">',
    '<h3 style="color:#b91c1c;margin:0 0 8px">登录失败</h3>',
    '<p style="color:#444;font-size:14px;margin:0">回到查询页面看具体原因。</p>',
    '</div>',
  ].join('');

  let lastErr = null;
  for (const sc of candidates) {
    try {
      const res = await pca.acquireTokenInteractive({
        scopes: [sc],
        redirectUri: `http://localhost:${cfg.redirectPort || 3456}`,
        openBrowser,
        successTemplate,
        errorTemplate,
      });
      console.log(`Logged in as: ${res.account ? res.account.username : '(unknown)'}`);
      // Remember the choice: the cache may already hold accounts from other
      // browsers/profiles, and later silent calls must keep using THIS one.
      writeActiveAccount(res.account);
      return { token: res.accessToken, account: res.account, cfg };
    } catch (e) {
      lastErr = e;
      const msg = String(e.message || e).split('\n')[0];
      console.error(`Scope ${sc} failed: ${msg}`);
      // MSAL collapses endpoint problems into one opaque code; the probe we
      // just ran proves the endpoint answers, so a failure HERE is the browser
      // flow (cancel / timeout / consent), not the network.
      if (/endpoints_resolution_error/i.test(String(e.errorCode || '') + msg)) {
        const wrapped = new Error(
          `端点探测正常（${probe.ms}ms），但浏览器登录流程仍报端点解析失败：${msg}。`
          + '这通常说明请求在打开浏览器后被代理接管，请检查代理 / VPN / TLS 诊断后重试。',
        );
        wrapped.kind = 'auth';
        wrapped.cause = e;
        lastErr = wrapped;
      }
      // Don't pop a second browser window when the user cancelled, timed out,
      // hit a busy callback port, or hit a transport/TLS failure.
      if (isAbortiveInteractiveError(e)) break;
    }
  }
  throw lastErr;
}

async function logout() {
  const cfg = loadConfig();
  const pca = createPca(cfg);
  const accounts = await getAccounts(pca);
  for (const acc of accounts) {
    await pca.getTokenCache().removeAccount(acc);
  }
  if (fs.existsSync(CACHE_FILE)) fs.unlinkSync(CACHE_FILE);
  if (fs.existsSync(ACTIVE_FILE)) fs.unlinkSync(ACTIVE_FILE);
  console.log('Logged out. Token cache cleared.');
}

/**
 * Parse a token's expiry epoch (in seconds) from an on-disk MSAL AccessToken entry.
 * MSAL Node serializes snake_case string numbers (`expires_on`, `cached_at`),
 * while some synthetic fixtures use camelCase (`cachedAt`, `expiresIn`).
 */
function tokenExpiryMs(at) {
  if (!at || typeof at !== 'object') return null;
  const expOn = Number(at.expires_on ?? at.expiresOn);
  if (Number.isFinite(expOn) && expOn > 0) return expOn * 1000;
  const cachedAt = Number(at.cached_at ?? at.cachedAt);
  const expiresIn = Number(at.expires_in ?? at.expiresIn);
  if (Number.isFinite(cachedAt) && cachedAt > 0 && Number.isFinite(expiresIn) && expiresIn > 0) {
    return (cachedAt + expiresIn) * 1000;
  }
  return null;
}

function tokenCachedAtSec(at) {
  const v = Number((at && (at.cached_at ?? at.cachedAt)) || 0);
  return Number.isFinite(v) ? v : 0;
}

/** Pure parser for on-disk MSAL token-cache.json — exported for unit tests. */
function parseAccountInfo(raw, activePref = null, nowMs = Date.now()) {
  const accounts = Object.values((raw && raw.Account) || {});
  // Report the account that will actually be used, not whichever MSAL lists first.
  const active = pickAccount(accounts, activePref) || accounts[0] || null;
  const activeId = accountHomeId(active);

  const allTokens = Object.values((raw && raw.AccessToken) || {});
  const matchedTokens = activeId
    ? allTokens.filter((t) => (t.home_account_id || t.homeAccountId) === activeId)
    : allTokens;
  const pool = matchedTokens.length ? matchedTokens : (active ? [] : allTokens);
  pool.sort((a, b) => (tokenExpiryMs(b) || tokenCachedAtSec(b) * 1000) - (tokenExpiryMs(a) || tokenCachedAtSec(a) * 1000));

  const at = pool[0] || null;
  const expMs = tokenExpiryMs(at);
  const expiresAt = expMs ? new Date(expMs).toISOString() : null;
  const expired = expMs != null ? nowMs > expMs : null;

  return {
    cached: accounts.length > 0,
    username: (active && active.username) || null,
    homeAccountId: activeId,
    accounts: accounts.map((a) => a.username).filter(Boolean),
    expiresAt,
    expired,
  };
}

/**
 * Switch the active cached account (written to .cache/active-account.json).
 * Returns the updated accountInfo() or throws if the account is not in cache.
 */
function switchAccount(usernameOrId) {
  const target = String(usernameOrId || '').trim();
  if (!target) throw new Error('username or homeAccountId required');
  if (!fs.existsSync(CACHE_FILE)) throw new Error('尚未登录，缓存中没有账号');
  const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
  const accounts = Object.values(raw.Account || {});
  const hit = accounts.find((a) =>
    accountHomeId(a) === target
    || String(a.username || '').toLowerCase() === target.toLowerCase(),
  );
  if (!hit) throw new Error(`缓存中找不到账号：${target}`);
  writeActiveAccount({
    homeAccountId: accountHomeId(hit),
    username: hit.username || null,
  });
  return accountInfo();
}

/**
 * Cheap read of the on-disk MSAL cache, so the web UI can say "logged in as X"
 * without attempting a network call. A cached token may still be expired; that
 * is reported as `expired: true` rather than hidden.
 */
function accountInfo() {
  const empty = { cached: false, username: null, homeAccountId: null, accounts: [], expiresAt: null, expired: null };
  if (!fs.existsSync(CACHE_FILE)) return empty;
  try {
    const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    return parseAccountInfo(raw, readActiveAccount());
  } catch (e) {
    return { ...empty, error: `token 缓存无法解析: ${e.message}` };
  }
}

module.exports = {
  getToken,
  logout,
  loadConfig,
  accountInfo,
  parseAccountInfo,
  switchAccount,
  probeAuthority,
  describeProbe,
  knownAuthoritiesFor,
  cloudHost,
  portalBaseFor,
  apiHostFor,
  isAbortiveInteractiveError,
  pickAccount,
  sharedEdgeProfile,
  CACHE_FILE,
  ACTIVE_FILE,
};
