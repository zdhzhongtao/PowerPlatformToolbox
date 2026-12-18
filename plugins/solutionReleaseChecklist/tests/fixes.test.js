'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { validateConfig, loadConfigFile } = require('../src/configValidator');
const { runConfigChecks } = require('../src/checks/configChecks');
const { runManualChecks, evidenceExists } = require('../src/checks/manualChecks');
const { loadManualResults } = require('../src/manualStore');
const { McpDataverseClient } = require('../src/mcpDataverseClient');
const { readSnapshotFile, SnapshotDataSource } = require('../src/snapshotReader');
const { runChecks } = require('../src/checkRunner');
const { buildHtmlReport } = require('../src/report');
const { handleRequest, readBody } = require('../src/server');
const { mapErrorToExit, EXIT } = require('../src/cli');
const { InputError } = require('../src/errors');

const FIX = path.join(__dirname, 'fixtures');
const CONFIG = path.join(FIX, 'release-checks.valid.json');
const SNAPSHOT = path.join(FIX, 'snapshot-ready.json');
const MANUAL = path.join(FIX, 'manual-results-all-confirmed.json');
const CLI = path.join(__dirname, '..', 'src', 'cli.js');

function readValidRaw() {
  return JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
}

function invokeHandler(method, url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = { host: '127.0.0.1:3473', ...headers };
    req.resume = () => {};

    let statusCode = 200;
    let resHeaders = {};
    const chunks = [];
    const res = {
      headersSent: false,
      writableEnded: false,
      writeHead(status, hdrs = {}) {
        statusCode = status;
        resHeaders = { ...hdrs };
        this.headersSent = true;
      },
      end(chunk) {
        if (chunk !== undefined) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        }
        this.writableEnded = true;
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* non-json */ }
        resolve({ status: statusCode, headers: resHeaders, text, json });
      },
    };

    Promise.resolve(handleRequest(req, res)).catch(reject);

    process.nextTick(() => {
      if (body !== undefined) {
        const raw = typeof body === 'string' ? body : JSON.stringify(body);
        req.emit('data', Buffer.from(raw, 'utf8'));
      }
      req.emit('end');
    });
  });
}

test('configChecks: 配置警告发出 blocking:false，不把 PASS 翻成 PENDING', async () => {
  const raw = readValidRaw();
  raw.extraUnknownTip = true;
  const v = validateConfig(raw, { configPath: CONFIG });
  assert.equal(v.valid, true);
  assert.ok(v.warnings.length > 0);

  const cfgRes = runConfigChecks({ config: v.config, validation: v, configPath: CONFIG });
  assert.equal(cfgRes[0].status, 'WARN');
  assert.equal(cfgRes[0].blocking, false, '配置告警不得阻断总体 PASS');

  const manual = loadManualResults(MANUAL);
  const doc = await runChecks({
    config: v.config,
    validation: { errors: v.errors, warnings: v.warnings },
    data: readSnapshotFile(SNAPSHOT).dataSource,
    manualResults: manual.data,
    configPath: CONFIG,
  });
  assert.equal(doc.summary.verdict, 'PASS');
});

test('configValidator: required=false 默认非阻断、拒绝禁用却阻断的 dependencies、拒绝空白 id/title、校验 timeoutMs 与布尔值、Node 20+/24 行列解析', () => {
  // required:false -> blocking 默认 false
  const raw1 = readValidRaw();
  raw1.postReleaseVerification = [{ id: 'opt-1', title: '可选验证', required: false }];
  const r1 = validateConfig(raw1, {});
  assert.equal(r1.valid, true, JSON.stringify(r1.errors));
  assert.equal(r1.config.manualItems.find((i) => i.id === 'opt-1').blocking, false);

  // required:false 但显式 blocking:true 保持 true
  const raw1b = readValidRaw();
  raw1b.postReleaseVerification = [{ id: 'opt-2', title: '显式阻断', required: false, blocking: true }];
  const r1b = validateConfig(raw1b, {});
  assert.equal(r1b.config.manualItems.find((i) => i.id === 'opt-2').blocking, true);

  // dependencies: { checkEnabled: false, blocking: true } -> INVALID_BLOCKING
  const raw2 = readValidRaw();
  raw2.dependencies = { checkEnabled: false, blocking: true };
  const r2 = validateConfig(raw2, {});
  assert.equal(r2.valid, false);
  assert.ok(r2.errors.some((e) => e.code === 'INVALID_BLOCKING' && e.path === 'dependencies'));

  // 空白 id/title -> MISSING_FIELD
  const raw3 = readValidRaw();
  raw3.publishSteps.push({ id: '   ', title: '   ' });
  const r3 = validateConfig(raw3, {});
  assert.equal(r3.valid, false);
  assert.ok(r3.errors.some((e) => e.code === 'MISSING_FIELD'));

  // mcp.timeoutMs <= 0 与非布尔 enabled/redaction.enabled
  const raw4 = readValidRaw();
  raw4.mcp = { enabled: 'yes', timeoutMs: 0 };
  raw4.redaction = { enabled: 'true' };
  const r4 = validateConfig(raw4, {});
  assert.equal(r4.valid, false);
  assert.ok(r4.errors.some((e) => e.path === 'mcp.timeoutMs'));
  assert.ok(r4.errors.some((e) => e.path === 'mcp.enabled'));
  assert.ok(r4.errors.some((e) => e.path === 'redaction.enabled'));

  // Node 20+/24 JSON 行列解析
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'relcfg-'));
  const badFile = path.join(tmp, 'bad.json');
  fs.writeFileSync(badFile, '{\n  "a": 1\n  "b": 2\n}');
  try {
    assert.throws(
      () => loadConfigFile(badFile),
      (e) => e instanceof InputError && e.code === 'CONFIG_INVALID_JSON' && /第 3 行/.test(e.message)
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('manualChecks & manualStore: evidenceExists 拒绝目录、manualStore 拒绝数组 items', () => {
  const dirCheck = evidenceExists('./evidence', FIX);
  assert.equal(dirCheck.configured, true);
  assert.equal(dirCheck.exists, false, '目录不能被当成测试证据文件');
  assert.equal(dirCheck.isDirectory, true);

  const raw = readValidRaw();
  raw.testEvidence[0].path = './evidence';
  const v = validateConfig(raw, { configPath: CONFIG });
  const res = runManualChecks({ config: v.config, manualResults: { items: {} } });
  const uat = res.find((r) => r.id === 'manual:uat-report');
  assert.equal(uat.status, 'FAIL');
  assert.equal(uat.error, 'EVIDENCE_FILE_MISSING');
  assert.match(uat.message, /目录/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'relman-'));
  const badManual = path.join(tmp, 'manual-results.json');
  fs.writeFileSync(badManual, JSON.stringify({ items: [] }));
  try {
    assert.throws(
      () => loadManualResults(badManual),
      (e) => e instanceof InputError && e.code === 'MANUAL_INVALID'
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('mcpDataverseClient: 缺 dependencies/missingDependencies 返回 available:false、容忍 null 条目、支持 payload.items 回退', async () => {
  const origFetch = global.fetch;
  try {
    global.fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      if (body.operation === 'ping') {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, data: { pong: true } }) };
      }
      if (body.operation === 'flows.list') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, items: [{ name: 'FlowA', state: 'Activated' }] }),
        };
      }
      if (body.operation === 'solution.dependencies' && body.arguments.uniqueName === 'EmptyObj') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, data: { solution: { uniqueName: 'EmptyObj' } } }),
        };
      }
      if (body.operation === 'solution.dependencies' && body.arguments.uniqueName === 'WithNulls') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            data: { dependencies: [null, { required: 'cr_entity', type: 'Entity' }], missingDependencies: [null, 'cr_missing'] },
          }),
        };
      }
      return { ok: false, status: 400, text: async () => JSON.stringify({ ok: false, error: { message: 'unknown' } }) };
    };

    const client = new McpDataverseClient({ enabled: true, bridgeUrl: 'http://mcp.local/bridge', environmentId: 'env-1' });
    const flows = await client.getFlows();
    assert.equal(flows.available, true);
    assert.equal(flows.items.length, 1);

    const noArrays = await client.getSolutionDependencies('EmptyObj');
    assert.equal(noArrays.available, false, '缺少数组时绝不能假 PASS');

    const withNulls = await client.getSolutionDependencies('WithNulls');
    assert.equal(withNulls.available, true);
    assert.equal(withNulls.deps.length, 2);
    assert.equal(withNulls.missing.length, 1);
  } finally {
    global.fetch = origFetch;
  }
});

test('snapshotReader & checkRunner: 小写别名不误告警、缺 solution 正确告警、环境/解决方案不匹配交叉验证告警', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'relsnap-'));
  const snapPath = path.join(tmp, 'snap.json');
  fs.writeFileSync(snapPath, JSON.stringify({
    schemaVersion: '1.0',
    environment: { id: 'env-prod-999', name: 'PROD', url: 'https://prod.crm.dynamics.com' },
    flows: [],
    environmentvariables: [],
    connectionreferences: [],
  }));
  try {
    const read = readSnapshotFile(snapPath);
    assert.equal(read.warnings.some((w) => w.includes('environmentVariables')), false, '小写别名不应误报缺少 environmentVariables');
    assert.equal(read.warnings.some((w) => w.includes('connectionReferences')), false, '小写别名不应误报缺少 connectionReferences');
    assert.equal(read.warnings.some((w) => w.includes('solution')), true, '缺少 solution 应告警');

    const loaded = loadConfigFile(CONFIG);
    const mismatchSnap = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
    mismatchSnap.environment.id = '99999999-9999-9999-9999-999999999999';
    mismatchSnap.solution.uniqueName = 'OtherSolution';
    const doc = await runChecks({
      config: loaded.config,
      validation: { errors: loaded.errors, warnings: loaded.warnings },
      data: new SnapshotDataSource(mismatchSnap, { path: snapPath }),
      manualResults: loadManualResults(MANUAL).data,
      configPath: CONFIG,
    });
    assert.ok(doc.validation.warnings.some((w) => w.code === 'SNAPSHOT_ENV_MISMATCH'));
    assert.ok(doc.validation.warnings.some((w) => w.code === 'SNAPSHOT_SOLUTION_MISMATCH'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('report & cli: buildHtmlReport 脱敏 + 错误码 title + --no-redact 生效 + OUTPUT_DIR_ERROR 映射 EXIT.RUNTIME + validate 容错 null config', async () => {
  const loaded = loadConfigFile(CONFIG);
  const doc = await runChecks({
    config: loaded.config,
    validation: { errors: loaded.errors, warnings: loaded.warnings },
    data: readSnapshotFile(SNAPSHOT).dataSource,
    manualResults: loadManualResults(MANUAL).data,
    configPath: CONFIG,
  });
  doc.results[0].error = 'CONNREF_BINDING_UNKNOWN';
  doc.results[1].evidenceSummary = 'Authorization: Bearer secretToken1234567890abcd; password=MySecretPass99';

  const htmlRedacted = buildHtmlReport(doc);
  assert.equal(htmlRedacted.includes('secretToken1234567890abcd'), false, 'HTML 报告必须脱敏 Bearer token');
  assert.equal(htmlRedacted.includes('MySecretPass99'), false, 'HTML 报告必须脱敏 password');
  assert.match(htmlRedacted, /title="CONNREF_BINDING_UNKNOWN"/);

  const htmlUnredacted = buildHtmlReport(doc, { redaction: false });
  assert.equal(htmlUnredacted.includes('MySecretPass99'), true);

  // CLI error exit mapping
  assert.equal(mapErrorToExit(new InputError('OUTPUT_DIR_ERROR', 'x')), EXIT.RUNTIME);
  assert.equal(mapErrorToExit(new InputError('REPORT_WRITE_ERROR', 'x')), EXIT.RUNTIME);

  // CLI validate on array root (loaded.config === null) -> exit 3, no crash
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'relcli-'));
  const arrCfg = path.join(tmp, 'arr.json');
  fs.writeFileSync(arrCfg, '[]');
  try {
    const r = spawnSync(process.execPath, [CLI, 'validate', '--config', arrCfg], { encoding: 'utf8' });
    assert.equal(r.status, 3, r.stderr + r.stdout);
    assert.match(r.stdout, /ROOT_NOT_OBJECT/);

    // CLI --no-redact works when snapshot contains secret in message/note
    const manualWithSecret = path.join(tmp, 'manual.json');
    fs.writeFileSync(manualWithSecret, JSON.stringify({
      items: {
        'export-managed': { confirmed: true, confirmedBy: 'ops', note: 'password=RawCliSecret123' },
        backup: { confirmed: true, confirmedBy: 'ops' },
        rollback: { confirmed: true, confirmedBy: 'ops' },
        'post-check': { confirmed: true, confirmedBy: 'ops' },
      },
    }));
    const outRedacted = path.join(tmp, 'out-redacted');
    const rRedacted = spawnSync(process.execPath, [
      CLI, 'run', '--config', CONFIG, '--snapshot', SNAPSHOT,
      '--manual-results', manualWithSecret, '--output-dir', outRedacted, '--json',
    ], { encoding: 'utf8' });
    assert.equal(rRedacted.status, 0, rRedacted.stderr);
    assert.equal(rRedacted.stdout.includes('RawCliSecret123'), false);
    assert.equal(fs.readFileSync(path.join(outRedacted, 'latest.html'), 'utf8').includes('RawCliSecret123'), false);

    const outRaw = path.join(tmp, 'out-raw');
    const rRaw = spawnSync(process.execPath, [
      CLI, 'run', '--config', CONFIG, '--snapshot', SNAPSHOT,
      '--manual-results', manualWithSecret, '--output-dir', outRaw, '--no-redact', '--json',
    ], { encoding: 'utf8' });
    assert.equal(rRaw.status, 0, rRaw.stderr);
    assert.equal(rRaw.stdout.includes('RawCliSecret123'), true);
    assert.equal(fs.readFileSync(path.join(outRaw, 'latest.html'), 'utf8').includes('RawCliSecret123'), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('server (in-process): CSRF 防护、/api/run 脱敏、GET/POST /api/manual 支持 outputDir/manualResultsPath、404/413/400 映射与 readBody', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'relsrv-'));
  const customOut = path.join(tmp, 'custom-out');
  const customManual = path.join(tmp, 'custom-manual.json');
  const arrCfg = path.join(tmp, 'arr.json');
  fs.writeFileSync(arrCfg, '[]');

  try {
    // /api/defaults 包含动态版本
    const defaults = await invokeHandler('GET', '/api/defaults');
    assert.equal(defaults.status, 200);
    assert.ok(defaults.json.version);
    assert.equal(defaults.json.tool, 'solution-release-checklist');

    // CSRF: 跨站 Origin 返回 403
    const evilOrigin = await invokeHandler(
      'POST',
      '/api/manual',
      { configPath: CONFIG, itemId: 'backup', confirmed: true, outputDir: customOut },
      { 'content-type': 'application/json', origin: 'https://evil.example.com' }
    );
    assert.equal(evilOrigin.status, 403);
    assert.equal(evilOrigin.json.error.code, 'FORBIDDEN_ORIGIN');

    // CSRF: 非 application/json Content-Type 返回 415
    const wrongCt = await invokeHandler(
      'POST',
      '/api/manual',
      JSON.stringify({ configPath: CONFIG, itemId: 'backup', confirmed: true }),
      { 'content-type': 'text/plain' }
    );
    assert.equal(wrongCt.status, 415);
    assert.equal(wrongCt.json.error.code, 'UNSUPPORTED_MEDIA_TYPE');

    // 非对象 body 返回 400
    const arrBody = await invokeHandler('POST', '/api/validate', '[]', { 'content-type': 'application/json' });
    assert.equal(arrBody.status, 400);
    assert.equal(arrBody.json.error.code, 'BAD_REQUEST');

    // loaded.config === null 在 GET /api/manual 不崩溃
    const nullCfgManual = await invokeHandler('GET', `/api/manual?configPath=${encodeURIComponent(arrCfg)}`);
    assert.equal(nullCfgManual.status, 400);
    assert.equal(nullCfgManual.json.error.code, 'CONFIG_INVALID');

    // SNAPSHOT_NOT_FOUND -> 404
    const missingSnap = await invokeHandler(
      'POST',
      '/api/run',
      { configPath: CONFIG, snapshotPath: path.join(tmp, 'nope.json'), outputDir: customOut },
      { 'content-type': 'application/json', origin: 'http://127.0.0.1:3473' }
    );
    assert.equal(missingSnap.status, 404);
    assert.equal(missingSnap.json.error.code, 'SNAPSHOT_NOT_FOUND');

    // POST/GET /api/manual 均尊重 outputDir 和 manualResultsPath
    const postManual = await invokeHandler(
      'POST',
      '/api/manual',
      { configPath: CONFIG, itemId: 'backup', confirmed: true, by: 'alice', note: 'password=TopSecretManual99', manualResultsPath: customManual },
      { 'content-type': 'application/json', origin: 'http://localhost:3473' }
    );
    assert.equal(postManual.status, 200, JSON.stringify(postManual.json));
    assert.equal(postManual.json.path, path.resolve(customManual));

    const getManual = await invokeHandler(
      'GET',
      `/api/manual?configPath=${encodeURIComponent(CONFIG)}&manualResultsPath=${encodeURIComponent(customManual)}`
    );
    assert.equal(getManual.status, 200);
    assert.equal(getManual.json.items.find((i) => i.id === 'backup').confirmed, true);

    // POST /api/run 返回体必须经过脱敏
    const runRes = await invokeHandler(
      'POST',
      '/api/run',
      { configPath: CONFIG, snapshotPath: SNAPSHOT, manualResultsPath: customManual, outputDir: customOut },
      { 'content-type': 'application/json' }
    );
    assert.equal(runRes.status, 200);
    assert.equal(JSON.stringify(runRes.json.doc).includes('TopSecretManual99'), false, '/api/run 响应必须脱敏');

    // readBody 超限不调用 req.destroy()
    const fakeReq = new EventEmitter();
    let destroyed = false;
    let resumed = false;
    fakeReq.destroy = () => { destroyed = true; };
    fakeReq.resume = () => { resumed = true; };
    const p = readBody(fakeReq, 10);
    fakeReq.emit('data', Buffer.from('0123456789abcdef'));
    fakeReq.emit('end');
    await assert.rejects(p, (e) => e instanceof InputError && e.code === 'BODY_TOO_LARGE');
    assert.equal(destroyed, false);
    assert.equal(resumed, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
