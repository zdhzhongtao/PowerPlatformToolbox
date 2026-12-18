'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { startServer } = require('../src/server');

const FIX = path.join(__dirname, 'fixtures');

async function withServer(fn) {
  const { server, url } = await startServer({ port: 0 });
  try {
    await fn(url);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function post(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

test('健康检查与配置接口', async () => {
  await withServer(async (url) => {
    const health = await (await fetch(`${url}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.tool, 'flow-run-payload-comparer');

    const cfg = await (await fetch(`${url}/api/config`)).json();
    assert.ok(Array.isArray(cfg.defaultIgnoreRules));
    assert.ok(cfg.defaultIgnoreRules.length > 0);
    assert.equal(cfg.maxFileBytes > 0, true);
  });
});

test('首页与静态资源可访问', async () => {
  await withServer(async (url) => {
    const res = await fetch(`${url}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Flow 运行内容对比器/);
    assert.match(html, /\/app\.js/);

    const js = await fetch(`${url}/app.js`);
    assert.equal(js.status, 200);
    assert.match(await js.text(), /collectRows/);

    const css = await fetch(`${url}/styles.css`);
    assert.equal(css.status, 200);
  });
});

test('POST /api/compare 用本地路径完成对比', async () => {
  await withServer(async (url) => {
    const { status, data } = await post(`${url}/api/compare`, {
      base: { path: path.join(FIX, 'standard-base.json') },
      target: { path: path.join(FIX, 'standard-target.json') },
      options: {},
    });
    assert.equal(status, 200, JSON.stringify(data));
    assert.equal(data.ok, true);
    assert.ok(data.result.stats.diffTotal > 0);
    assert.equal(data.result.base.runId, '0858400000000000001');
    assert.equal(JSON.stringify(data.result).includes('eyJhbGciOiJIUzI1NiJ9'), false);
  });
});

test('POST /api/compare 支持上传内容（浏览器选择文件）', async () => {
  await withServer(async (url) => {
    const baseText = fs.readFileSync(path.join(FIX, 'standard-base.json'), 'utf8');
    const targetText = fs.readFileSync(path.join(FIX, 'standard-target.json'), 'utf8');
    const { status, data } = await post(`${url}/api/compare`, {
      base: { content: baseText, name: '基准 运行.json' },
      target: { content: targetText, name: '目标 运行.json' },
      options: { useIgnoreRules: false },
    });
    assert.equal(status, 200, JSON.stringify(data));
    assert.equal(data.result.options.ignoreRulesEnabled, false);
    assert.equal(data.result.stats.ignored, 0);
  });
});

test('POST /api/export 返回可直接保存的 HTML 与 JSON', async () => {
  await withServer(async (url) => {
    const request = {
      base: { path: path.join(FIX, 'standard-base.json') },
      target: { path: path.join(FIX, 'standard-target.json') },
      options: {},
    };
    const html = await post(`${url}/api/export`, { ...request, format: 'html' });
    assert.equal(html.status, 200);
    assert.match(html.data.filename, /\.html$/);
    assert.match(html.data.content, /<!DOCTYPE html>/);

    const json = await post(`${url}/api/export`, { ...request, format: 'json' });
    assert.equal(json.status, 200);
    const parsed = JSON.parse(json.data.content);
    assert.ok(parsed.differences.length > 0);
  });
});

test('输入错误返回 4xx 与可读错误码', async () => {
  await withServer(async (url) => {
    const missing = await post(`${url}/api/compare`, {
      base: { path: path.join(FIX, 'nope.json') },
      target: { path: path.join(FIX, 'standard-target.json') },
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.data.error.code, 'FILE_NOT_FOUND');

    const badJson = await post(`${url}/api/compare`, {
      base: { content: '{ broken', name: 'broken.json' },
      target: { path: path.join(FIX, 'standard-target.json') },
    });
    assert.equal(badJson.status, 400);
    assert.equal(badJson.data.error.code, 'INVALID_JSON');

    const noInput = await post(`${url}/api/compare`, {});
    assert.equal(noInput.status, 400);
    assert.equal(noInput.data.error.code, 'MISSING_INPUT');

    const badBody = await post(`${url}/api/compare`, 'not-json');
    assert.equal(badBody.status, 400);

    const badFormat = await post(`${url}/api/export`, {
      base: { path: path.join(FIX, 'standard-base.json') },
      target: { path: path.join(FIX, 'standard-target.json') },
      format: 'xml',
    });
    assert.equal(badFormat.status, 400);
    assert.equal(badFormat.data.error.code, 'BAD_FORMAT');
  });
});

test('未知路由返回 404 JSON', async () => {
  await withServer(async (url) => {
    const res = await fetch(`${url}/api/nope`);
    assert.equal(res.status, 404);
    const data = await res.json();
    assert.equal(data.error.code, 'NOT_FOUND');
  });
});
