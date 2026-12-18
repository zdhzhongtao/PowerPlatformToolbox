'use strict';

/**
 * sharedProfile.test.js — CLI 登录用的 Edge Profile 会不会跟着工具集入口走。
 * 只读一个记录文件，不启动浏览器。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const auth = require('../src/auth');

function withStateFile(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-shared-'));
  const file = path.join(dir, '.browser-profile.json');
  if (content != null) fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content), 'utf8');
  process.env.PP_BROWSER_PROFILE_FILE = file;
  return file;
}

test('sharedEdgeProfile returns the profile remembered by the launcher', () => {
  withStateFile({ profileDir: 'Profile 15', name: 'Test Profile' });
  assert.equal(auth.sharedEdgeProfile(), 'Profile 15');
});

test('sharedEdgeProfile returns null when the record is missing or has no profileDir', () => {
  withStateFile(null);
  assert.equal(auth.sharedEdgeProfile(), null);

  withStateFile({ name: 'no dir here' });
  assert.equal(auth.sharedEdgeProfile(), null);
});

test('a corrupt record is ignored instead of throwing', () => {
  withStateFile('{not json');
  assert.equal(auth.sharedEdgeProfile(), null);
});

test.after(() => { delete process.env.PP_BROWSER_PROFILE_FILE; });
