'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { classifyError, describeError } = require('../src/errors');

test('classifies an expired/missing login as auth', () => {
  const c = classifyError(new Error('invalid_grant: AADSTS700082: The refresh token has expired'));
  assert.equal(c.kind, 'auth');
  assert.equal(c.status, 401);
  assert.ok(c.hint);
});

test('classifies a 401 from the service as auth', () => {
  assert.equal(classifyError(new Error('HTTP 401 Unauthorized for https://x')).kind, 'auth');
});

test('classifies a 403 as permission, not auth', () => {
  const c = classifyError(new Error('HTTP 403 Forbidden for https://x'));
  assert.equal(c.kind, 'permission');
  assert.equal(c.status, 403);
});

test('classifies DNS/socket failures as network', () => {
  assert.equal(classifyError(new Error('fetch failed: getaddrinfo ENOTFOUND api.example')).kind, 'network');
  assert.equal(classifyError(new Error('connect ECONNREFUSED 127.0.0.1:5000')).kind, 'network');
});

test('classifies a bad request', () => {
  assert.equal(classifyError(new Error('HTTP 400 Bad Request')).kind, 'bad_request');
});

test('classifies 5xx as a server error', () => {
  assert.equal(classifyError(new Error('HTTP 503 ServiceUnavailable')).kind, 'server');
});

test('falls back to unknown for unrecognised errors', () => {
  const c = classifyError(new Error('something odd happened'));
  assert.equal(c.kind, 'unknown');
  assert.equal(c.status, 500);
  assert.equal(c.hint, null);
});

test('describeError keeps the first line and appends the hint', () => {
  const s = describeError(new Error('HTTP 403 Forbidden\nlong body here'));
  assert.match(s, /^\[permission\] HTTP 403 Forbidden/);
  assert.ok(!s.includes('long body here'));
  assert.match(s, /→/);
});

test('describeError tolerates strings and nullish input', () => {
  assert.match(describeError('HTTP 404 Not Found'), /\[not_found\]/);
  assert.match(describeError(null), /\[unknown\]/);
});

// ---------------------------------------------------------------- regression
// MSAL's "Endpoints cannot be resolved" is a DNS / proxy / TLS failure. It used
// to fall through to `unknown`, and the server prefixed it with "auth failed:
// ... Run: node src/cli.js login", sending the user to re-login for a network
// problem. It must classify as network and never mention logging in.
test('endpoints_resolution_error is a network problem, not an auth problem', () => {
  const c = classifyError(new Error('endpoints_resolution_error: Endpoints cannot be resolved'));
  assert.equal(c.kind, 'network');
  assert.notEqual(c.kind, 'auth');
  assert.match(c.hint, /代理|VPN/);
  assert.ok(!/登录\b|login/.test(c.hint), 'must not tell the user to log in again');
});

test('a probe-built hint overrides the generic rule hint', () => {
  const err = new Error('无法解析登录端点（https://login.chinacloudapi.cn/x）：DNS 解析失败');
  err.hint = 'DNS 解析失败：主机名查不到。';
  const c = classifyError(err);
  assert.equal(c.kind, 'network');
  assert.equal(c.hint, 'DNS 解析失败：主机名查不到。');
});

test('an error-carried kind is used when no rule matches', () => {
  const err = new Error('浏览器被关掉了');
  err.kind = 'auth';
  err.hint = '重新点一次登录';
  const c = classifyError(err);
  assert.equal(c.kind, 'auth');
  assert.equal(c.hint, '重新点一次登录');
});
