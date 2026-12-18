'use strict';

/**
 * loginController.test.js — the pending → ok/error state machine behind the
 * "登录 Power Automate" button. Driven with fake token providers so no browser
 * is involved.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createLoginController } = require('../src/loginController');
const { classifyError } = require('../src/errors');

function make(opts = {}) {
  const calls = [];
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });

  const controller = createLoginController({
    getToken: async (o) => {
      calls.push(o);
      if (opts.mode === 'ok') return { account: { username: 'svc@contoso.com' } };
      if (opts.mode === 'slow') { await gate; return { account: { username: 'svc@contoso.com' } }; }
      throw new Error(opts.mode);
    },
    classifyError,
    accountInfo: opts.accountInfo || (() => ({ cached: true, username: 'svc@contoso.com', expired: false })),
    timeoutMs: opts.timeoutMs || 1000,
  });
  return { controller, calls, release: () => release() };
}

async function waitFor(fn, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('starts idle and exposes the token cache state', () => {
  const { controller } = make({ mode: 'ok' });
  const p = controller.payload();
  assert.equal(p.status, 'idle');
  assert.equal(p.cache.cached, true);
  assert.equal(p.cache.username, 'svc@contoso.com');
});

test('start() returns immediately with pending', () => {
  const { controller, calls } = make({ mode: 'slow' });
  const started = controller.start();
  assert.equal(started, true);
  assert.equal(controller.payload().status, 'pending');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].forceLogin, true);
});

test('a second start while pending returns false', () => {
  const { controller, calls } = make({ mode: 'slow' });
  controller.start();
  assert.equal(controller.start(), false);
  assert.equal(calls.length, 1, 'the browser flow must not start twice');
});

test('success records the account', async () => {
  const { controller } = make({ mode: 'ok' });
  controller.start();
  const p = await waitFor(() => {
    const s = controller.payload();
    return s.status === 'ok' ? s : null;
  });
  assert.equal(p.account, 'svc@contoso.com');
  assert.equal(p.message, '登录成功');
  assert.ok(p.finishedAt);
});

test('a timeout is reported as auth with an actionable hint', async () => {
  const { controller } = make({ mode: 'slow', timeoutMs: 60 });
  controller.start();
  const p = await waitFor(() => {
    const s = controller.payload();
    return s.status === 'error' ? s : null;
  });
  assert.equal(p.kind, 'auth');
  assert.match(p.message, /等待浏览器授权超时/);
  assert.match(p.hint, /浏览器/);
});

test('a busy callback port is reported as local, not auth', async () => {
  const { controller } = make({ mode: 'EADDRINUSE: address already in use 127.0.0.1:3456' });
  controller.start();
  const p = await waitFor(() => {
    const s = controller.payload();
    return s.status === 'error' ? s : null;
  });
  assert.equal(p.kind, 'local');
  assert.match(p.hint, /端口|重启/);
});

test('reset() returns to idle so the page can retry', async () => {
  const { controller } = make({ mode: 'ok' });
  controller.start();
  await waitFor(() => controller.payload().status === 'ok');
  controller.reset();
  assert.equal(controller.payload().status, 'idle');
  assert.equal(controller.payload().account, null);
});

test('an unreadable token cache does not break the payload', () => {
  const { controller } = make({
    mode: 'ok',
    accountInfo: () => { throw new Error('bad json'); },
  });
  const p = controller.payload();
  assert.equal(p.status, 'idle');
  assert.equal(p.cache.cached, false);
});

// The regression this locks down: the server used to launch a browser itself
// (hardcoded Edge + configured profile), so a UI opened in another browser
// logged in with the wrong account. The URL must be handed to the PAGE, which
// opens it in its own browser/profile.
test('hands the authorize URL to the caller instead of opening a browser', async () => {
  let seen = null;
  const controller = createLoginController({
    getToken: async ({ onAuthUrl }) => {
      assert.equal(typeof onAuthUrl, 'function', 'getToken must receive onAuthUrl');
      await onAuthUrl('https://login.chinacloudapi.cn/organizations/oauth2/v2.0/authorize?client_id=x&state=y');
      seen = 'handed';
      await new Promise((r) => setTimeout(r, 200));
      return { account: { username: 'svc@contoso.com' } };
    },
    classifyError,
    accountInfo: () => ({ cached: false, username: null, expired: null }),
    timeoutMs: 2000,
  });

  controller.start();
  const pending = await waitFor(() => {
    const s = controller.payload();
    return s.authUrl ? s : null;
  });
  assert.equal(seen, 'handed');
  assert.equal(pending.status, 'pending');
  assert.match(pending.authUrl, /^https:\/\/login\.chinacloudapi\.cn\//);

  const done = await waitFor(() => {
    const s = controller.payload();
    return s.status === 'ok' ? s : null;
  });
  assert.equal(done.authUrl, null, 'a finished login must not leave a stale URL exposed');
});

test('a failed login keeps the authUrl for the "open it manually" fallback', async () => {
  const controller = createLoginController({
    getToken: async ({ onAuthUrl }) => {
      await onAuthUrl('https://login.chinacloudapi.cn/organizations/oauth2/v2.0/authorize?client_id=x');
      const err = new Error('user_cancelled');
      err.errorCode = 'user_cancelled';
      throw err;
    },
    classifyError,
    accountInfo: () => ({ cached: false }),
    timeoutMs: 2000,
  });
  controller.start();
  const p = await waitFor(() => {
    const s = controller.payload();
    return s.status === 'error' ? s : null;
  });
  assert.match(p.authUrl, /authorize/);
});
