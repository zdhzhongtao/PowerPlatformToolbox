'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { MASK, isSensitiveKey, redactDeep, redactText, redactScalar } = require('../src/redact');

test('敏感 key 识别', () => {
  for (const k of ['Authorization', 'accessToken', 'client_secret', 'password', 'apiKey', 'X-Api-Key', 'secret', 'sig', 'SAS']) {
    assert.equal(isSensitiveKey(k), true, `${k} 应被识别为敏感`);
  }
  for (const k of ['period', 'company', 'state', 'name', 'status', 'note']) {
    assert.equal(isSensitiveKey(k), false, `${k} 不应被识别为敏感`);
  }
});

test('嵌套对象中的敏感值被替换，其他值保持原样', () => {
  const input = {
    headers: { Authorization: 'Bearer abcdefghijklmnop', 'Content-Type': 'application/json' },
    body: { password: 'p@ss', period: '2026-10', nested: { clientSecret: 'xyz' } },
  };
  const out = redactDeep(input);
  assert.equal(out.headers.Authorization, MASK);
  assert.equal(out.headers['Content-Type'], 'application/json');
  assert.equal(out.body.password, MASK);
  assert.equal(out.body.nested.clientSecret, MASK);
  assert.equal(out.body.period, '2026-10');
});

test('不修改原始对象', () => {
  const input = { token: 'abc', keep: 1 };
  const out = redactDeep(input);
  assert.equal(out.token, MASK);
  assert.equal(input.token, 'abc');
});

test('字符串中的 Bearer / JWT / 连接字符串被清洗', () => {
  assert.match(redactText('Authorization: Bearer abcdefghijklmnopqrstuvwxyz'), /Bearer \*\*\*/);
  assert.equal(redactText('token eyJhbGciOiJIUzI1NiJ9.cGF5bG9hZA.c2lnbmF0dXJl'), 'token ***');
  const cs = 'AccountKey=abcd1234;Endpoint=sb://x';
  assert.match(redactText(cs), /AccountKey=\*\*\*/);
  assert.match(redactText(cs), /Endpoint=sb:\/\/x/);
  assert.match(redactText('SharedAccessSignature sig=abc123&se=2026'), /sig=\*\*\*/);
});

test('数组中的敏感对象同样处理', () => {
  const out = redactDeep([{ apiKey: 'k1' }, { note: 'ok' }]);
  assert.equal(out[0].apiKey, MASK);
  assert.equal(out[1].note, 'ok');
});

test('redactScalar 只处理字符串', () => {
  assert.equal(redactScalar('Bearer abcdefghijklmnopqrstuvwxyz'), 'Bearer ***');
  assert.equal(redactScalar(42), 42);
  assert.equal(redactScalar(null), null);
});

test('enabled=false 时原样返回', () => {
  const value = { token: 'abc' };
  assert.equal(redactDeep(value, { enabled: false }), value);
});

test('循环引用不会导致死循环', () => {
  const a = { token: 'x' };
  a.self = a;
  const out = redactDeep(a);
  assert.equal(out.token, MASK);
  assert.equal(out.self, '[circular]');
});
