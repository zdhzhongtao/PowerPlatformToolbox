'use strict';

/**
 * auth.js — Dataverse-only authentication.
 *
 * This is DELIBERATELY separate from the Power Automate tool:
 *   - different cloud (login.microsoftonline.com vs login.chinacloudapi.cn)
 *   - different resource/scope (…/api/mcp/mcp.tools vs service.powerautomate.cn)
 *   - different token cache file (.cache/dataverse-token-cache.json)
 *
 * Sharing a Power Automate access token with Dataverse is not possible and is
 * not attempted — an audience-mismatched token is rejected by the MCP endpoint.
 *
 * Scope source of truth: the MCP endpoint's protected-resource metadata
 *   GET https://<org>.crm.dynamics.com/.well-known/oauth-protected-resource
 *   → {"resource":"https://<org>.crm.dynamics.com/api/mcp",
 *      "scopes_supported":[...,"https://<org>.crm.dynamics.com/api/mcp/mcp.tools"],
 *      "authorization_servers":["https://login.microsoftonline.com/<tenant>/v2.0"]}
 */

const fs = require('fs');
const path = require('path');
const net = require('net');
const tls = require('tls');
const { exec } = require('child_process');
const msal = require('@azure/msal-node');
const errors = require('./errors');

const PROJECT_ROOT = path.join(__dirname, '..');
const isPackaged = () => !!process.pkg;
const DATA_DIR = isPackaged() ? path.dirname(process.execPath) : PROJECT_ROOT;
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const CACHE_DIR = path.join(DATA_DIR, '.cache');
const CACHE_FILE = path.join(CACHE_DIR, 'dataverse-token-cache.json');
const ACTIVE_FILE = path.join(CACHE_DIR, 'active-account.json');

const DEFAULT_SCOPE_SUFFIX = '/api/mcp/mcp.tools';

function enableSystemTrust(api = tls) {
  if (process.env.PA_SYSTEM_CA === '0' || process.env.NODE_EXTRA_CA_CERTS) return false;
  if (!api || typeof api.setDefaultCACertificates !== 'function' || typeof api.getCACertificates !== 'function') {
    return false;
  }
  try {
    const current = api.getCACertificates('default') || [];
    const system = api.getCACertificates('system') || [];
    if (!system.length) return false;
    const seen = new Set(current);
    const merged = [...current];
    for (const cert of system) {
      if (cert && !seen.has(cert)) {
        seen.add(cert);
        merged.push(cert);
      }
    }
    api.setDefaultCACertificates(merged);
    return true;
  } catch (e) {
    return false;
  }
}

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
      homeAccountId: accountHomeId(account),
      username: account.username || null,
      at: new Date().toISOString(),
    }, null, 2));
  } catch (e) {
    // Non-fatal: do not break login if writing active account fails.
  }
}

function accountHomeId(acc) {
  if (!acc || typeof acc !== 'object') return null;
  return acc.homeAccountId || acc.home_account_id || null;
}

/**
 * Pick which cached account to use (handles both MSAL `homeAccountId` and raw
 * on-disk `home_account_id`). Pure for unit testing.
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

function isAbortiveInteractiveError(err) {
  const text = `${String((err && err.errorCode) || '')} ${String((err && err.message) || err || '')}`;
  return /(user_cancelled|user cancelled|cancelled_by_user|interactive login timed out|timed out waiting for|等待浏览器授权超时|EADDRINUSE|address already in use|endpoints_resolution_error|ENOTFOUND|ECONNREFUSED|ECONNRESET|SELF_SIGNED_CERT|CERT_|UNABLE_TO_VERIFY)/i.test(text);
}

function authorityHost(cfg) {
  return String((cfg && cfg.auth && cfg.auth.authority) || '')
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '');
}

function knownAuthoritiesFor(cfg) {
  const explicit = cfg && cfg.auth && cfg.auth.knownAuthorities;
  if (Array.isArray(explicit)) return explicit.length ? explicit.map(String) : undefined;
  const host = authorityHost(cfg);
  return host ? [host] : undefined;
}

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    if (isPackaged()) {
      const embedded = path.join(PROJECT_ROOT, 'config.json');
      if (fs.existsSync(embedded)) fs.writeFileSync(CONFIG_PATH, fs.readFileSync(embedded));
    }
  }
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error(`config.json not found at ${CONFIG_PATH} — copy config.example.json to config.json first.`);
  }
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  const ds = cfg.dataverse || {};
  if (!ds.environmentUrl) throw new Error('config.json: "dataverse.environmentUrl" is required (e.g. https://orgxxxx.crm.dynamics.com)');
  if (!cfg.auth || !cfg.auth.clientId) throw new Error('config.json: "auth.clientId" is required');
  if (!cfg.auth.tenantId) throw new Error('config.json: "auth.tenantId" is required');
  return normalizeConfig(cfg);
}

function normalizeConfig(cfg) {
  const out = JSON.parse(JSON.stringify(cfg));
  out.dataverse = out.dataverse || {};
  out.dataverse.environmentUrl = String(out.dataverse.environmentUrl).replace(/\/+$/, '');
  out.dataverse.mcpEndpoint = out.dataverse.mcpEndpoint
    || `${out.dataverse.environmentUrl}/api/mcp`;
  out.auth = out.auth || {};
  out.auth.authority = out.auth.authority || 'https://login.microsoftonline.com';
  out.auth.redirectPort = out.auth.redirectPort || 3462;
  out.auth.scopes = resolveScopes(out);
  out.query = {
    maxTop: 50,
    maxFields: 30,
    timeoutMs: 60000,
    defaultFields: [],
    // Validate --fields against the table's real columns before querying.
    // A typo in a field name otherwise returns an empty result that looks
    // like "no such record".
    validateFields: true,
    metadataTtlMs: 300000,
    ...(out.query || {}),
  };
  out.mcp = { toolMap: {}, ...(out.mcp || {}) };
  out.templates = { file: 'queries.json', ...(out.templates || {}) };
  out.server = { port: 3463, ...(out.server || {}) };
  return out;
}

/**
 * Scope list for the MCP resource. Explicit `auth.scopes` wins; otherwise the
 * scope advertised by the endpoint metadata, with `.default` as a fallback for
 * tenants that grant the whole API instead of the per-tool scope.
 */
function resolveScopes(cfg) {
  if (Array.isArray(cfg.auth.scopes) && cfg.auth.scopes.length) return cfg.auth.scopes.slice();
  const env = String(cfg.dataverse.environmentUrl).replace(/\/+$/, '');
  return [`${env}${DEFAULT_SCOPE_SUFFIX}`, `${env}/.default`];
}

function makeOpenBrowser(cfg) {
  return function openBrowser(url) {
    return new Promise((resolve, reject) => {
      let cmd;
      if (process.platform === 'win32' && cfg.auth && cfg.auth.edgeProfileDirectory) {
        const edge = '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"';
        cmd = `${edge} --profile-directory="${cfg.auth.edgeProfileDirectory}" "${url}"`;
      } else if (process.platform === 'win32') {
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

function buildCachePlugin() {
  return {
    beforeCacheAccess: async (ctx) => {
      if (fs.existsSync(CACHE_FILE)) ctx.tokenCache.deserialize(fs.readFileSync(CACHE_FILE, 'utf8'));
    },
    afterCacheAccess: async (ctx) => {
      if (ctx.cacheHasChanged) {
        if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
        fs.writeFileSync(CACHE_FILE, ctx.tokenCache.serialize());
      }
    },
  };
}

function createPca(cfg) {
  const knownAuthorities = knownAuthoritiesFor(cfg);
  return new msal.PublicClientApplication({
    auth: {
      clientId: cfg.auth.clientId,
      authority: `${String(cfg.auth.authority).replace(/\/+$/, '')}/${cfg.auth.tenantId}`,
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

/**
 * Is a loopback port available for MSAL's redirect listener?
 *
 * A previous interactive login that timed out leaves the listener bound, so the
 * next attempt fails with EADDRINUSE and looks like an auth bug. Probing first
 * lets us quietly move to the next port instead.
 */
function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    try {
      srv.listen(port, '127.0.0.1');
    } catch (e) {
      resolve(false);
    }
  });
}

/** First free port at or after `base`, up to `attempts` tries. */
async function pickRedirectPort(base, attempts = 6) {
  for (let i = 0; i < attempts; i += 1) {
    const port = base + i;
    // eslint-disable-next-line no-await-in-loop
    if (await isPortFree(port)) return port;
  }
  const err = new Error(`登录回调端口 ${base}-${base + attempts - 1} 全部被占用`);
  err.kind = 'MCP_UNAVAILABLE';
  throw err;
}

/**
 * Acquire a Dataverse MCP access token.
 * Silent (cached/refresh) first, then browser login across scope candidates.
 *
 * @param {object} opts { forceLogin, cfg, allowInteractive }
 * @returns {{ token, account, cfg, scope }}
 */
async function getToken({ forceLogin = false, cfg: cfgIn = null, allowInteractive = true } = {}) {
  const cfg = cfgIn || loadConfig();
  const pca = createPca(cfg);
  const candidates = cfg.auth.scopes;
  let cachedAccounts = [];
  let selectedAccount = null;

  if (!forceLogin) {
    const accounts = await pca.getTokenCache().getAllAccounts();
    cachedAccounts = accounts;
    if (accounts.length) {
      const account = pickAccount(accounts, readActiveAccount());
      selectedAccount = account;
      for (const sc of candidates) {
        try {
          const res = await pca.acquireTokenSilent({ account, scopes: [sc] });
          return { token: res.accessToken, account, cfg, scope: sc };
        } catch (e) {
          // try next candidate; the last error is reported if all fail
        }
      }
    }
  }

  if (!allowInteractive) {
    const who = (selectedAccount && selectedAccount.username)
      || (cachedAccounts[0] && cachedAccounts[0].username);
    throw errors.auth(
      who
        ? `缓存账号 ${who} 的 Dataverse 令牌已失效或不可用，需要重新登录`
        : '尚未登录 Dataverse',
      {
        hint: '请点击页面顶部的「登录 Dataverse」按钮，或在终端执行 `node src/cli.js login`。',
      },
    );
  }

  console.log('Opening browser for Dataverse login (MCP scope)...');
  if (cfg.auth.loginHint) console.log(`  hint: ${cfg.auth.loginHint}`);
  const basePort = cfg.auth.redirectPort;
  const redirectPort = await pickRedirectPort(basePort);
  if (redirectPort !== basePort) {
    console.log(`  回调端口 ${basePort} 被占用（可能是上次未完成的登录），改用 ${redirectPort}`);
  }
  let lastErr = null;
  for (const sc of candidates) {
    try {
      const res = await pca.acquireTokenInteractive({
        scopes: [sc],
        redirectUri: `http://localhost:${redirectPort}`,
        openBrowser: makeOpenBrowser(cfg),
        ...(cfg.auth.loginHint ? { loginHint: cfg.auth.loginHint } : {}),
        successTemplate: '<h3>Dataverse 登录成功，可以关闭此窗口回到终端。</h3>',
        errorTemplate: '<h3>登录失败，可以关闭此窗口查看终端输出。</h3>',
      });
      console.log(`Logged in as: ${res.account ? res.account.username : '(unknown)'}`);
      writeActiveAccount(res.account);
      return { token: res.accessToken, account: res.account, cfg, scope: sc };
    } catch (e) {
      lastErr = e;
      console.error(`Scope ${sc} failed: ${String(e.message).split('\n')[0]}`);
      if (isAbortiveInteractiveError(e)) break;
    }
  }
  throw lastErr;
}

async function logout() {
  const cfg = loadConfig();
  const pca = createPca(cfg);
  const accounts = await pca.getTokenCache().getAllAccounts();
  for (const acc of accounts) await pca.getTokenCache().removeAccount(acc);
  if (fs.existsSync(CACHE_FILE)) fs.unlinkSync(CACHE_FILE);
  if (fs.existsSync(ACTIVE_FILE)) fs.unlinkSync(ACTIVE_FILE);
  console.log('Logged out. Dataverse token cache cleared.');
}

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

/** Pure parser for on-disk MSAL token-cache.json. */
function parseAccountInfo(raw, activePref = null, nowMs = Date.now()) {
  const accounts = Object.values((raw && raw.Account) || {});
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

/** Token accessor for the MCP client (refreshes silently; respects allowInteractive). */
function tokenProvider(cfg, { allowInteractive = true } = {}) {
  let cached = null;
  let cachedAt = 0;
  return async function getAccessToken() {
    // Re-acquire at most once per minute; MSAL itself returns cached tokens.
    if (cached && Date.now() - cachedAt < 60_000) return cached;
    const { token } = await getToken({ cfg, allowInteractive });
    cached = token;
    cachedAt = Date.now();
    return token;
  };
}

module.exports = {
  getToken,
  logout,
  loadConfig,
  normalizeConfig,
  resolveScopes,
  tokenProvider,
  pickRedirectPort,
  isPortFree,
  accountInfo,
  parseAccountInfo,
  pickAccount,
  knownAuthoritiesFor,
  isAbortiveInteractiveError,
  enableSystemTrust,
  CONFIG_PATH,
  CACHE_FILE,
  ACTIVE_FILE,
  DATA_DIR,
  DEFAULT_SCOPE_SUFFIX,
};
