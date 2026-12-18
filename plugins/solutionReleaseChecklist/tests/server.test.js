'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { startServer } = require('../src/server');

const FIX = path.join(__dirname, 'fixtures');
const CONFIG = path.join(FIX, 'release-checks.valid.json');
const SNAPSHOT = path.join(FIX, 'snapshot-ready.json');
const MANUAL = path.join(FIX, 'manual-results-all-confirmed.json');

async function withServer(opts, fn) {
  const { server, url } = await startServer({ port: 0, ...opts });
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
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

test('健康检查与默认路径接口', async () => {
  await withServer({ configPath: CONFIG, snapshotPath: SNAPSHOT }, async (url) => {
    const health = await (await fetch(`${url}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.tool, 'solution-release-checklist');

    const defaults = await (await fetch(`${url}/api/defaults`)).json();
    assert.equal(defaults.defaults.configPath, CONFIG);
    assert.equal(defaults.defaults.snapshotPath, SNAPSHOT);
  });
});

test('首页与静态资源可访问', async () => {
  await withServer({}, async (url) => {
    const index = await fetch(`${url}/`);
    assert.equal(index.status, 200);
    const html = await index.text();
    assert.match(html, /解决方案发布检查器/);
    assert.match(html, /\/app\.js/);

    assert.equal((await fetch(`${url}/app.js`)).status, 200);
    assert.equal((await fetch(`${url}/styles.css`)).status, 200);
  });
});

test('POST /api/validate 返回校验结果与清单摘要', async () => {
  await withServer({}, async (url) => {
    const { status, data } = await post(`${url}/api/validate`, { configPath: CONFIG });
    assert.equal(status, 200, JSON.stringify(data));
    assert.equal(data.valid, true);
    assert.equal(data.summary.solution.uniqueName, 'ContosoClosing');
    assert.equal(data.summary.counts.flows, 2);
    assert.equal(data.summary.counts.manualItems, 5);
    assert.equal(data.summary.checks.flows.blocking, true);
  });
});

test('POST /api/validate 配置错误时 valid=false 且列出错误', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relcheck-srv-'));
  const cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  cfg.checks.unknownType = { enabled: true, blocking: true };
  const file = path.join(dir, 'bad.json');
  fs.writeFileSync(file, JSON.stringify(cfg));

  await withServer({}, async (url) => {
    const { status, data } = await post(`${url}/api/validate`, { configPath: file });
    assert.equal(status, 200);
    assert.equal(data.valid, false);
    assert.ok(data.errors.some((e) => e.code === 'UNKNOWN_CHECK_TYPE'));
  });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('POST /api/run 用快照完成检查', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relcheck-srv-'));
  await withServer({}, async (url) => {
    const { status, data } = await post(`${url}/api/run`, {
      configPath: CONFIG,
      snapshotPath: SNAPSHOT,
      manualResultsPath: MANUAL,
      outputDir: dir,
    });
    assert.equal(status, 200, JSON.stringify(data));
    assert.equal(data.doc.summary.verdict, 'PASS');
    assert.equal(data.exitCode, 0);
    assert.equal(data.doc.dataSource.kind, 'snapshot');
    assert.ok(data.doc.results.length > 5);
    const serialised = JSON.stringify(data.doc);
    assert.equal(serialised.includes('https://api.example.com'), false);
  });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('POST /api/run 未确认人工事项 -> PENDING', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relcheck-srv-'));
  await withServer({}, async (url) => {
    const { data } = await post(`${url}/api/run`, {
      configPath: CONFIG,
      snapshotPath: SNAPSHOT,
      outputDir: dir,
    });
    assert.equal(data.doc.summary.verdict, 'PENDING');
    assert.equal(data.exitCode, 2);
  });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('POST /api/manual 记录确认并写入独立文件', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relcheck-srv-'));
  await withServer({}, async (url) => {
    const res = await post(`${url}/api/manual`, {
      configPath: CONFIG,
      itemId: 'backup',
      confirmed: true,
      by: 'zdh',
      note: 'BK-01',
      outputDir: dir,
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const file = path.join(dir, 'manual-results.json');
    assert.ok(fs.existsSync(file));
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.items.backup.confirmedBy, 'zdh');

    const list = await (await fetch(`${url}/api/manual?configPath=${encodeURIComponent(CONFIG)}`)).json();
    assert.ok(Array.isArray(list.items));
    assert.ok(list.items.length >= 5);
  });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('POST /api/export 返回可保存的 HTML/JSON', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relcheck-srv-'));
  await withServer({}, async (url) => {
    const request = { configPath: CONFIG, snapshotPath: SNAPSHOT, manualResultsPath: MANUAL, outputDir: dir };
    const html = await post(`${url}/api/export`, { ...request, format: 'html' });
    assert.equal(html.status, 200);
    assert.match(html.data.filename, /\.html$/);
    assert.match(html.data.content, /通过 PASS/);

    const json = await post(`${url}/api/export`, { ...request, format: 'json' });
    assert.equal(json.status, 200);
    const doc = JSON.parse(json.data.content);
    assert.equal(doc.summary.verdict, 'PASS');
  });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('错误路径：缺配置 / 配置不存在 / 未知手工事项', async () => {
  await withServer({}, async (url) => {
    const missing = await post(`${url}/api/validate`, {});
    assert.equal(missing.status, 400);
    assert.equal(missing.data.error.code, 'MISSING_INPUT');

    const notFound = await post(`${url}/api/validate`, { configPath: path.join(FIX, 'nope.json') });
    assert.equal(notFound.status, 404);
    assert.equal(notFound.data.error.code, 'CONFIG_NOT_FOUND');

    const badItem = await post(`${url}/api/manual`, { configPath: CONFIG, itemId: 'nope', confirmed: true });
    assert.equal(badItem.status, 400);
    assert.equal(badItem.data.error.code, 'UNKNOWN_MANUAL_ITEM');
  });
});

test('未知路由返回 404 JSON', async () => {
  await withServer({}, async (url) => {
    const res = await fetch(`${url}/api/nope`);
    assert.equal(res.status, 404);
    const data = await res.json();
    assert.equal(data.error.code, 'NOT_FOUND');
  });
});
