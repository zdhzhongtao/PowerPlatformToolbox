'use strict';

/**
 * http.test.js — 网络错误的可读化与重试判定。
 *
 * 背景：undici 把所有传输层问题都报成 "fetch failed"，真实原因在 err.cause 里。
 * 这里锁住「能说出是哪个域名、什么原因」以及「哪些错误值得重试」。
 */

const test = require('node:test');
const assert = require('node:assert');
const http = require('../src/http');

/** 造一个 undici 风格的错误：message 是 fetch failed，code 藏在 cause。 */
function undiciError(code, url = 'https://api.powerautomate.cn/x') {
  const cause = new Error(`connect ${code}`);
  cause.code = code;
  const err = new TypeError('fetch failed');
  err.cause = cause;
  return { err, url };
}

test('causeChain digs the real code out of the undici cause', () => {
  const { err } = undiciError('ENOTFOUND');
  assert.deepEqual(http.causeChain(err), ['ENOTFOUND']);
});

test('DNS failure names the host and points at DNS/VPN', () => {
  const { err, url } = undiciError('ENOTFOUND');
  const wrapped = http.wrapFetchError(err, url);
  assert.match(wrapped.message, /api\.powerautomate\.cn/);
  assert.match(wrapped.message, /ENOTFOUND/);
  assert.match(wrapped.hint, /DNS/);
});

test('certificate problems are called out as interception', () => {
  const cause = new Error('unable to verify the first certificate');
  const err = new TypeError('fetch failed');
  err.cause = cause;
  const wrapped = http.wrapFetchError(err, 'https://login.chinacloudapi.cn/x');
  assert.match(wrapped.hint, /证书|代理/);
});

test('timeouts and resets keep a host-specific hint', () => {
  const reset = http.wrapFetchError(undiciError('ECONNRESET').err, 'https://example.cn/a');
  assert.match(reset.hint, /中断/);
  const timeout = http.wrapFetchError(undiciError('UND_ERR_CONNECT_TIMEOUT').err, 'https://example.cn/a');
  assert.match(timeout.hint, /超时/);
});

test('isTransient retries resets and timeouts but not cert failures', () => {
  assert.equal(http.isTransient(undiciError('ECONNRESET').err), true);
  assert.equal(http.isTransient(undiciError('EAI_AGAIN').err), true);
  const cert = new Error('fetch failed');
  cert.cause = Object.assign(new Error('self signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
  assert.equal(http.isTransient(cert), false);
});

test('an unknown cause still produces an actionable message', () => {
  const err = new TypeError('fetch failed');
  const wrapped = http.wrapFetchError(err, 'https://example.cn/a');
  assert.match(wrapped.message, /请求 example\.cn 失败/);
  assert.equal(wrapped.code, 'unknown');
});

test('fetchWithRetry gives up after the retry budget and reports the host', async () => {
  let calls = 0;
  const original = global.fetch;
  global.fetch = async () => {
    calls += 1;
    const cause = Object.assign(new Error('reset'), { code: 'ECONNRESET' });
    const e = new TypeError('fetch failed');
    e.cause = cause;
    throw e;
  };
  try {
    await assert.rejects(
      () => http.fetchWithRetry('https://api.powerautomate.cn/x', {}, { retries: 2 }),
      (e) => /api\.powerautomate\.cn/.test(e.message),
    );
    assert.equal(calls, 3);
  } finally {
    global.fetch = original;
  }
});

test('fetchWithRetry does not retry a 4xx answer', async () => {
  let calls = 0;
  const original = global.fetch;
  global.fetch = async () => { calls += 1; return { status: 403, ok: false }; };
  try {
    const res = await http.fetchWithRetry('https://api.powerautomate.cn/x', {}, { retries: 2 });
    assert.equal(res.status, 403);
    assert.equal(calls, 1);
  } finally {
    global.fetch = original;
  }
});
