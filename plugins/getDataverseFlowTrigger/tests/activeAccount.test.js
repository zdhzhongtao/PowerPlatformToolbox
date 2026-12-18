'use strict';

/**
 * Which cached account gets used.
 *
 * The regression this locks down: MSAL's cache keeps one account per browser /
 * profile, and the tool always used `accounts[0]`. After logging in with a
 * second account (different browser), queries silently kept running as the
 * first one — wrong tenant, empty results, no visible reason.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { pickAccount } = require('../src/auth');

const A = { homeAccountId: 'uid-a.tenant-1', username: 'a@contoso.com' };
const B = { homeAccountId: 'uid-b.tenant-2', username: 'b@contoso.com' };

test('uses the last logged-in account by homeAccountId', () => {
  assert.equal(pickAccount([A, B], { homeAccountId: B.homeAccountId }), B);
});

test('falls back to the username when the id is missing', () => {
  assert.equal(pickAccount([A, B], { username: 'b@contoso.com' }), B);
});

test('matches the username case-insensitively', () => {
  assert.equal(pickAccount([A, B], { username: 'B@Contoso.COM' }), B);
});

test('a stale active account (removed from cache) falls back to the first one', () => {
  assert.equal(pickAccount([A, B], { homeAccountId: 'gone', username: 'gone@x' }), A);
});

test('no remembered account means the first cached one', () => {
  assert.equal(pickAccount([A, B], null), A);
});

test('an empty cache yields null instead of throwing', () => {
  assert.equal(pickAccount([], { username: 'a@contoso.com' }), null);
  assert.equal(pickAccount(null, null), null);
});

test('the homeAccountId wins over a username that points elsewhere', () => {
  const stray = { homeAccountId: 'uid-b.tenant-1', username: 'a@contoso.com' };
  assert.equal(pickAccount([stray, B], { homeAccountId: B.homeAccountId }), B);
});
