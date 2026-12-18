'use strict';

/**
 * loginController.js — the browser-login state machine used by the web UI.
 *
 * MSAL's acquireTokenInteractive blocks until the user finishes (or the flow
 * times out), which is far too long to hold an HTTP request open. The pattern
 * is therefore:
 *
 *   POST /api/login        → start(), returns immediately (202 / 409)
 *   GET  /api/login/status → payload(), polled by the page
 *
 * Extracted from server.js so the transitions (pending → success / error,
 * timeout → AUTH, double-start → rejected) can be tested without a browser.
 */

const DEFAULT_TIMEOUT_MS = 180_000;

function freshState() {
  return {
    status: 'idle', // idle | pending | ok | error
    account: null,
    startedAt: null,
    finishedAt: null,
    message: null,
    kind: null,
    hint: null,
    // The authorize URL, published as soon as MSAL builds it. The page opens
    // it in ITS OWN browser (same profile, same signed-in account) instead of
    // letting the server launch some other browser.
    authUrl: null,
  };
}

function withTimeout(promise, ms, message) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(message);
      err.isTimeout = true;
      reject(err);
    }, ms);
    if (timer.unref) timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * @param {object} deps
 * @param {Function} deps.getToken         ({forceLogin}) => {account:{username}}
 * @param {Function} deps.classifyError    (err) => {kind, hint}
 * @param {Function} deps.accountInfo      () => {cached, username, expired}
 * @param {number}   [deps.timeoutMs]
 */
function createLoginController({
  getToken,
  classifyError,
  accountInfo,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (typeof getToken !== 'function') throw new Error('createLoginController(): getToken 必填');
  const classify = typeof classifyError === 'function'
    ? classifyError
    : () => ({ kind: 'unknown', hint: null });

  let state = freshState();
  let runSeq = 0;

  function payload() {
    let cache = { cached: false, username: null, expired: null };
    if (typeof accountInfo === 'function') {
      try { cache = accountInfo(); } catch (e) { /* cache unreadable is not fatal */ }
    }
    return { ...state, cache };
  }

  async function run(seq) {
    try {
      const res = await withTimeout(
        getToken({
          forceLogin: true,
          // Publish the URL, don't open a browser here: the page owns that.
          onAuthUrl: async (url) => {
            if (seq !== runSeq) return;
            state = { ...state, authUrl: url, message: '已生成登录链接，正在当前浏览器中打开' };
          },
        }),
        timeoutMs,
        `等待浏览器授权超时（${Math.round(timeoutMs / 1000)}s）：浏览器中没有完成登录`,
      );
      if (seq !== runSeq) return;
      state = {
        ...state,
        status: 'ok',
        finishedAt: new Date().toISOString(),
        account: (res && res.account && res.account.username) || null,
        message: '登录成功',
        kind: null,
        hint: null,
        authUrl: null,
      };
    } catch (e) {
      if (seq !== runSeq) return;
      const raw = String((e && e.message) || e).split('\n')[0];
      const c = classify(e);
      let kind = c.kind;
      let hint = c.hint || null;
      // Browser-flow failures are not HTTP errors; classify() cannot see them.
      if (/等待浏览器授权超时/.test(raw)) {
        kind = 'auth';
        hint = '浏览器里没有完成授权。重新点登录，在「当前浏览器」弹出的登录窗口里选择账号并同意；'
          + '若窗口被拦截，用登录条右侧那个「打开登录页」链接。';
      } else if (/端口 .* 全部被占用|EADDRINUSE|address already in use/i.test(raw)) {
        kind = 'local';
        hint = '本地回调端口（redirectPort）被上一次未完成的登录占用：请关闭旧的登录弹窗，等 1-2 分钟或重启服务后重试。';
      }
      state = {
        ...state,
        status: 'error',
        finishedAt: new Date().toISOString(),
        message: raw,
        kind,
        hint,
      };
    }
  }

  /** Returns false when a login is already running. */
  function start() {
    if (state.status === 'pending') return false;
    runSeq += 1;
    const seq = runSeq;
    state = {
      ...freshState(),
      status: 'pending',
      startedAt: new Date().toISOString(),
      message: '正在准备登录链接…',
    };
    // Intentionally not awaited: the caller returns 202 right away.
    run(seq);
    return true;
  }

  function reset() {
    runSeq += 1;
    state = freshState();
  }

  return {
    start,
    reset,
    payload,
    get state() { return { ...state }; },
  };
}

module.exports = { createLoginController, freshState, withTimeout, DEFAULT_TIMEOUT_MS };
