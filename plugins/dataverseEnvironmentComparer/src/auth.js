'use strict';

/**
 * auth.js — per-environment Dataverse MCP authentication.
 *
 * Independent from both other tools: own cache file, own client, and per
 * environment authority (source and target may live in different tenants).
 */

const fs = require('fs');
const path = require('path');
const net = require('net');
const tls = require('tls');
const { exec } = require('child_process');
const msal = require('@azure/msal-node');
const { CACHE_FILE, CACHE_DIR } = require('./config');

const ACTIVE_FILE = path.join(CACHE_DIR, 'active-accounts.json');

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

function readActiveAccounts() {
  try {
    const v = JSON.parse(fs.readFileSync(ACTIVE_FILE, 'utf8'));
    return v && typeof v === 'object' ? v : {};
  } catch (e) {
    return {};
  }
}

function writeActiveAccount(envKey, account, tenantId) {
  if (!envKey || !account) return;
  try {
    const map = readActiveAccounts();
    map[envKey] = {
      homeAccountId: account.homeAccountId || account.home_account_id || null,
      username: account.username || null,
      tenantId: account.tenantId || tenantId || null,
      at: new Date().toISOString(),
    };
    if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(ACTIVE_FILE, JSON.stringify(map, null, 2));
  } catch (e) {
    // Non-fatal
  }
}

function clearActiveAccounts(keys) {
  try {
    if (!fs.existsSync(ACTIVE_FILE)) return;
    if (!keys || (keys.includes('source') && keys.includes('target'))) {
      fs.unlinkSync(ACTIVE_FILE);
      return;
    }
    const map = readActiveAccounts();
    for (const k of keys) delete map[k];
    if (Object.keys(map).length === 0) fs.unlinkSync(ACTIVE_FILE);
    else fs.writeFileSync(ACTIVE_FILE, JSON.stringify(map, null, 2));
  } catch (e) {
    // Non-fatal
  }
}

function accountHomeId(acc) {
  if (!acc || typeof acc !== 'object') return null;
  return acc.homeAccountId || acc.home_account_id || null;
}

function accountTenantId(acc) {
  if (!acc || typeof acc !== 'object') return null;
  if (acc.tenantId) return String(acc.tenantId).toLowerCase();
  if (acc.realm) return String(acc.realm).toLowerCase();
  const hid = accountHomeId(acc);
  if (hid && hid.includes('.')) return hid.split('.').pop().toLowerCase();
  return null;
}

/**
 * Pick the cached account belonging to `env` (cross-tenant safe).
 * Prefers matching tenantId, then active account record, then loginHint.
 */
function pickAccountForEnv(accounts, env, activeRec = null) {
  if (!Array.isArray(accounts) || !accounts.length) return null;
  const wantTenant = env && env.tenantId ? String(env.tenantId).toLowerCase() : null;
  let pool = accounts;
  if (wantTenant) {
    const byTenant = accounts.filter((a) => accountTenantId(a) === wantTenant);
    if (!byTenant.length) return null;
    pool = byTenant;
  }
  if (activeRec) {
    const targetId = activeRec.homeAccountId || activeRec.home_account_id || null;
    if (targetId) {
      const hit = pool.find((a) => accountHomeId(a) === targetId);
      if (hit) return hit;
    }
    if (activeRec.username) {
      const hit = pool.find((a) => String(a.username || '').toLowerCase() === String(activeRec.username).toLowerCase());
      if (hit) return hit;
    }
  }
  if (env && env.loginHint) {
    const hint = String(env.loginHint).toLowerCase();
    const hit = pool.find((a) => String(a.username || '').toLowerCase() === hint);
    if (hit) return hit;
  }
  return pool[0];
}

function isAbortiveInteractiveError(err) {
  const text = `${String((err && err.errorCode) || '')} ${String((err && err.message) || err || '')}`;
  return /(user_cancelled|user cancelled|cancelled_by_user|interactive login timed out|timed out waiting for|等待浏览器授权超时|EADDRINUSE|address already in use|endpoints_resolution_error|ENOTFOUND|ECONNREFUSED|ECONNRESET|SELF_SIGNED_CERT|CERT_|UNABLE_TO_VERIFY)/i.test(text);
}

function authorityHost(env) {
  return String((env && env.authority) || '')
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '');
}

function knownAuthoritiesFor(cfg, env) {
  const explicit = (env && env.knownAuthorities) || (cfg && cfg.auth && cfg.auth.knownAuthorities);
  if (Array.isArray(explicit)) return explicit.length ? explicit.map(String) : undefined;
  const host = authorityHost(env);
  return host ? [host] : undefined;
}

/**
 * Is a loopback port available for MSAL's redirect listener?
 * A timed-out login leaves the listener bound; probing lets the next attempt
 * move to the next port instead of failing with EADDRINUSE.
 */
function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    try { srv.listen(port, '127.0.0.1'); } catch (e) { resolve(false); }
  });
}

async function pickRedirectPort(base, attempts = 6) {
  for (let i = 0; i < attempts; i += 1) {
    const port = base + i;
    // eslint-disable-next-line no-await-in-loop
    if (await isPortFree(port)) return port;
  }
  const err = new Error(`登录回调端口 ${base}-${base + attempts - 1} 全部被占用`);
  err.kind = 'bad_request';
  throw err;
}

function makeOpenBrowser(cfg, env) {
  return function openBrowser(url) {
    return new Promise((resolve, reject) => {
      const profile = (env && env.edgeProfileDirectory) || (cfg.auth && cfg.auth.edgeProfileDirectory);
      let cmd;
      if (process.platform === 'win32' && profile) {
        const edge = '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"';
        cmd = `${edge} --profile-directory="${profile}" "${url}"`;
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

function createPca(cfg, env) {
  if (!env.tenantId) throw new Error(`环境 ${env.key} 缺少 tenantId`);
  const knownAuthorities = knownAuthoritiesFor(cfg, env);
  return new msal.PublicClientApplication({
    auth: {
      clientId: cfg.auth.clientId,
      authority: `${String(env.authority).replace(/\/+$/, '')}/${env.tenantId}`,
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
 * Acquire a token for one environment.
 * @param {object} cfg  normalised config
 * @param {'source'|'target'} key
 */
async function getTokenForEnv(cfg, key, { forceLogin = false, allowInteractive = true } = {}) {
  const env = cfg.environments[key];
  if (!env) throw new Error(`未知环境: ${key}`);
  const pca = createPca(cfg, env);
  let matchedAccount = null;

  if (!forceLogin) {
    const accounts = await pca.getTokenCache().getAllAccounts();
    const activeMap = readActiveAccounts();
    const account = pickAccountForEnv(accounts, env, activeMap[key] || null);
    matchedAccount = account;
    if (account) {
      for (const sc of env.scopes) {
        try {
          const res = await pca.acquireTokenSilent({ account, scopes: [sc] });
          return { token: res.accessToken, account, env, scope: sc };
        } catch (e) { /* next candidate */ }
      }
    }
  }

  if (!allowInteractive) {
    const err = new Error(
      matchedAccount && matchedAccount.username
        ? `[${key}] 缓存账号 ${matchedAccount.username} 的令牌已失效，请重新登录`
        : `[${key}] 尚未登录（${env.environmentUrl}）`,
    );
    err.kind = 'auth';
    err.hint = `请点击页面顶部的「登录 ${key === 'source' ? 'Source' : 'Target'}」按钮，或在终端执行 node src/cli.js login --env ${key}。`;
    throw err;
  }

  console.log(`[${key}] 打开浏览器登录 ${env.environmentUrl} ...`);
  if (env.loginHint) console.log(`  hint: ${env.loginHint}`);
  const basePort = cfg.auth.redirectPort;
  const redirectPort = await pickRedirectPort(basePort);
  if (redirectPort !== basePort) {
    console.log(`  回调端口 ${basePort} 被占用（可能是上次未完成的登录），改用 ${redirectPort}`);
  }
  let lastErr = null;
  for (const sc of env.scopes) {
    try {
      const res = await pca.acquireTokenInteractive({
        scopes: [sc],
        redirectUri: `http://localhost:${redirectPort}`,
        openBrowser: makeOpenBrowser(cfg, env),
        ...(env.loginHint ? { loginHint: env.loginHint } : {}),
        successTemplate: `<h3>${env.name} 登录成功，可以关闭此窗口。</h3>`,
        errorTemplate: '<h3>登录失败，请回到终端查看输出。</h3>',
      });
      console.log(`[${key}] 已登录: ${res.account ? res.account.username : '(unknown)'}`);
      writeActiveAccount(key, res.account, env.tenantId);
      return { token: res.accessToken, account: res.account, env, scope: sc };
    } catch (e) {
      lastErr = e;
      console.error(`[${key}] scope ${sc} 失败: ${String(e.message).split('\n')[0]}`);
      if (isAbortiveInteractiveError(e)) break;
    }
  }
  throw lastErr;
}

/** Cached, throttled token accessor for the MCP client. */
function tokenProviderFor(cfg, key, { allowInteractive = true } = {}) {
  let cached = null;
  let cachedAt = 0;
  return async function getAccessToken() {
    if (cached && Date.now() - cachedAt < 60_000) return cached;
    const { token } = await getTokenForEnv(cfg, key, { allowInteractive });
    cached = token;
    cachedAt = Date.now();
    return token;
  };
}

async function logout(cfg, keys = ['source', 'target']) {
  const targetKeys = Array.isArray(keys) && keys.length ? keys : ['source', 'target'];
  const fullLogout = targetKeys.includes('source') && targetKeys.includes('target');
  const activeMap = readActiveAccounts();
  const otherKeys = ['source', 'target'].filter((k) => !targetKeys.includes(k));
  const keepHomeIds = new Set(
    otherKeys.map((k) => activeMap[k] && activeMap[k].homeAccountId).filter(Boolean),
  );
  const keepTenants = new Set(
    otherKeys.map((k) => cfg.environments[k] && cfg.environments[k].tenantId && String(cfg.environments[k].tenantId).toLowerCase()).filter(Boolean),
  );

  for (const key of targetKeys) {
    const env = cfg.environments[key];
    if (!env) continue;
    const pca = createPca(cfg, env);
    const accounts = await pca.getTokenCache().getAllAccounts();
    const activeRec = activeMap[key] || null;
    for (const acc of accounts) {
      const hid = accountHomeId(acc);
      if (fullLogout) {
        try { await pca.getTokenCache().removeAccount(acc); } catch (e) { /* ignore */ }
        continue;
      }
      if (hid && keepHomeIds.has(hid)) continue;
      const accTid = accountTenantId(acc);
      const envTid = env.tenantId ? String(env.tenantId).toLowerCase() : null;
      const matchesActive = activeRec && activeRec.homeAccountId && hid === activeRec.homeAccountId;
      const matchesUniqueTenant = envTid && accTid === envTid && !keepTenants.has(envTid);
      const matchesHint = env.loginHint && String(acc.username || '').toLowerCase() === String(env.loginHint).toLowerCase();
      if (matchesActive || matchesUniqueTenant || matchesHint) {
        try { await pca.getTokenCache().removeAccount(acc); } catch (e) { /* ignore */ }
      }
    }
  }

  clearActiveAccounts(targetKeys);
  if (fullLogout && fs.existsSync(CACHE_FILE)) fs.unlinkSync(CACHE_FILE);
  console.log(fullLogout ? '已清除对比器的 token 缓存。' : `已清除 ${targetKeys.join(', ')} 的登录状态。`);
}

module.exports = {
  getTokenForEnv,
  tokenProviderFor,
  logout,
  isPortFree,
  pickRedirectPort,
  pickAccountForEnv,
  knownAuthoritiesFor,
  isAbortiveInteractiveError,
  enableSystemTrust,
  CACHE_FILE,
  ACTIVE_FILE,
};
