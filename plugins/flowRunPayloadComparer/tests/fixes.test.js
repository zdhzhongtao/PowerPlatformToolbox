'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { compareSnapshots } = require('../src/compare');
const { MASK } = require('../src/redact');
const { createMatcher, compilePattern } = require('../src/ignoreRules');
const { diffValues, collectStats, flatten, STATUS } = require('../src/jsonDiff');
const { matchActions } = require('../src/actionMatcher');
const { InputError, detectFormat, FORMATS, parseJson } = require('../src/snapshotValidator');
const { adaptSnapshot } = require('../src/snapshotAdapter');
const { buildHtmlReport, buildJsonSummary, collectRows } = require('../src/report');
const { handleRequest, readBody } = require('../src/server');
const { main: cliMain } = require('../src/cli');

const FIX = path.join(__dirname, 'fixtures');
const CLI = path.join(__dirname, '..', 'src', 'cli.js');

/** Helper: invoke server.handleRequest in-process without opening TCP sockets. */
function invokeHandler(method, url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = { host: '127.0.0.1:3471', ...headers };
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

    try {
      handleRequest(req, res);
    } catch (e) {
      reject(e);
      return;
    }

    process.nextTick(() => {
      if (body !== undefined) {
        const raw = typeof body === 'string' ? body : JSON.stringify(body);
        req.emit('data', Buffer.from(raw, 'utf8'));
      }
      req.emit('end');
    });
  });
}

test('redactTree 按路径段脱敏标量敏感字段（password/apiKey/clientSecret/cookie/sas/sig/Basic/credentials.*）', () => {
  const base = adaptSnapshot({
    runId: 'r-base',
    trigger: {
      inputs: {
        headers: {
          Authorization: 'Basic dXNlcjpwYXNzMTIz',
          Cookie: 'session=secret-cookie-1',
        },
        body: {
          password: 'plain-password-1',
          apiKey: 'ak-plain-1',
          clientSecret: 'cs-plain-1',
          sas: 'raw-sas-1',
          sig: 'raw-sig-1',
          credentials: { username: 'alice', tokenValue: 'tok-1' },
          normal: 'keep-me-1',
        },
      },
    },
    actions: [
      {
        name: 'OnlyBase',
        type: 'Http',
        inputs: { headers: { apiKey: 'unmatched-secret-base' }, body: { password: 'base-only-pwd' } },
      },
    ],
  }).snapshot;

  const target = adaptSnapshot({
    runId: 'r-target',
    trigger: {
      inputs: {
        headers: {
          Authorization: 'Basic dXNlcjpwYXNzNDU2',
          Cookie: 'session=secret-cookie-2',
        },
        body: {
          password: 'plain-password-2',
          apiKey: 'ak-plain-2',
          clientSecret: 'cs-plain-2',
          sas: 'raw-sas-2',
          sig: 'raw-sig-2',
          credentials: { username: 'bob', tokenValue: 'tok-2' },
          normal: 'keep-me-2',
        },
      },
    },
    actions: [
      {
        name: 'OnlyTarget',
        type: 'Http',
        inputs: { headers: { clientSecret: 'unmatched-secret-target' } },
      },
    ],
  }).snapshot;

  const result = compareSnapshots(base, target);
  const serialized = JSON.stringify(result);

  for (const secret of [
    'dXNlcjpwYXNzMTIz', 'dXNlcjpwYXNzNDU2',
    'secret-cookie-1', 'secret-cookie-2',
    'plain-password-1', 'plain-password-2',
    'ak-plain-1', 'ak-plain-2',
    'cs-plain-1', 'cs-plain-2',
    'raw-sas-1', 'raw-sas-2',
    'raw-sig-1', 'raw-sig-2',
    'alice', 'bob', 'tok-1', 'tok-2',
    'unmatched-secret-base', 'base-only-pwd', 'unmatched-secret-target',
  ]) {
    assert.equal(serialized.includes(secret), false, `敏感值不应泄露: ${secret}`);
  }

  const rows = collectRows(result);
  const pwdRow = rows.find((r) => r.path === 'trigger.inputs.body.password');
  assert.equal(pwdRow.baseValue, MASK);
  assert.equal(pwdRow.targetValue, MASK);
  const normalRow = rows.find((r) => r.path === 'trigger.inputs.body.normal');
  assert.equal(normalRow.baseValue, 'keep-me-1');
  assert.equal(normalRow.targetValue, 'keep-me-2');

  // 原始快照未被修改
  assert.equal(base.trigger.inputs.body.password, 'plain-password-1');
  assert.equal(base.actions[0].inputs.headers.apiKey, 'unmatched-secret-base');
});

test('compareSnapshots 透传 extraIgnorePatterns 到 createMatcher', () => {
  const base = adaptSnapshot({ runId: 'b', trigger: { inputs: { trace: '1', keep: 'a' } } }).snapshot;
  const target = adaptSnapshot({ runId: 't', trigger: { inputs: { trace: '2', keep: 'b' } } }).snapshot;
  const result = compareSnapshots(base, target, { extraIgnorePatterns: ['**.trace'] });
  const rows = collectRows(result);
  const trace = rows.find((r) => r.path === 'trigger.inputs.trace');
  assert.equal(trace.status, STATUS.IGNORED);
  assert.equal(result.stats.ignored, 1);
  assert.equal(result.stats.changed, 1);
});

test('ignoreRules: builtin 标志、折叠连续 **、字符串规则、拒绝 null(InputError)、同名 id 覆盖默认规则', () => {
  assert.deepEqual(compilePattern('**.**.**.correlationId'), ['**', 'correlationId']);

  assert.throws(
    () => createMatcher({ rules: [null] }),
    (e) => e instanceof InputError && e.code === 'INVALID_IGNORE_RULE'
  );

  const m = createMatcher({
    rules: [
      '**.customField',
      { id: 'transport-correlation-id', enabled: false },
    ],
  });
  const desc = m.describe();
  const custom = desc.find((r) => r.pattern === '**.customField');
  assert.equal(custom.builtin, false, '无 id 的用户规则 builtin 必须为 false');
  assert.equal(custom.enabled, true);

  const overridden = desc.find((r) => r.id === 'transport-correlation-id');
  assert.equal(overridden.enabled, false, '同名 id 用户规则应可禁用默认规则');
  assert.equal(m.match(['trigger', 'outputs', 'correlationId']), null);
  assert.ok(m.match(['trigger', 'outputs', 'customField']));
});

test('jsonDiff: 父节点忽略不重复统计子规则、countHit 与 stats.ignored 对齐、空对象/数组保留值、truncated 不计入 unchanged', () => {
  const matcher = createMatcher({
    useDefaults: false,
    rules: [
      { id: 'parent-meta', pattern: 'meta' },
      { id: 'child-corr', pattern: '**.correlationId' },
    ],
  });
  const base = { meta: { correlationId: '1', other: 'a' }, removedEmptyObj: {}, removedEmptyArr: [] };
  const target = { meta: { correlationId: '2', other: 'b' }, addedEmptyObj: {}, addedEmptyArr: [] };
  const d = diffValues(base, target, { matcher });
  const stats = collectStats(d.root);

  assert.equal(stats.ignored, 2);
  const desc = matcher.describe();
  assert.equal(desc.find((r) => r.id === 'parent-meta').matched, 2);
  assert.equal(desc.find((r) => r.id === 'child-corr').matched, 0, '父节点已忽略时不应重复统计子规则');

  const rows = flatten(d.root);
  assert.deepEqual(rows.find((r) => r.path === 'addedEmptyObj').targetValue, {});
  assert.deepEqual(rows.find((r) => r.path === 'addedEmptyArr').targetValue, []);
  assert.deepEqual(rows.find((r) => r.path === 'removedEmptyObj').baseValue, {});
  assert.deepEqual(rows.find((r) => r.path === 'removedEmptyArr').baseValue, []);
  const ignoredRow = rows.find((r) => r.path === 'meta');
  assert.ok(ignoredRow.baseValue && ignoredRow.targetValue, 'IGNORED 节点应保留可展示的值');

  // truncated 节点不应膨胀 stats.unchanged
  const bigBase = {};
  const bigTarget = {};
  for (let i = 0; i < 50; i += 1) {
    bigBase[`k${i}`] = i;
    bigTarget[`k${i}`] = i + 1;
  }
  const td = diffValues(bigBase, bigTarget, { maxNodes: 5 });
  const tstats = collectStats(td.root);
  assert.equal(td.limitReached, true);
  assert.equal(tstats.unchanged, 0, '截断节点不应计入 unchanged');
});

test('actionMatcher: Unknown 且无 inputs 的无关 Action 不会误报 POSSIBLE_RENAME，深层嵌套安全', () => {
  const base = [{ name: 'Step_A', type: 'Unknown' }];
  const target = [{ name: 'Step_B', type: 'Unknown' }];
  const r = matchActions(base, target);
  assert.equal(r.renameCandidates.length, 0);
  assert.equal(r.warnings.some((w) => w.code === 'POSSIBLE_RENAME'), false);

  // 深层嵌套不栈溢出
  let deepA = { leaf: 1 };
  let deepB = { leaf: 1 };
  for (let i = 0; i < 80; i += 1) {
    deepA = { nest: deepA };
    deepB = { nest: deepB };
  }
  const r2 = matchActions(
    [{ name: 'Old', type: 'Compose', inputs: deepA }],
    [{ name: 'New', type: 'Compose', inputs: deepB }]
  );
  assert.equal(r2.renameCandidates.length, 1);
});

test('snapshotValidator & snapshotAdapter: triggerInputs=null、ARM+actions、TRIGGER_LINK_ONLY、runCarriesPayload', () => {
  assert.equal(detectFormat({ runId: 'r1', triggerInputs: null }), FORMATS.EXPORT_RUN);

  const armWithActions = {
    name: 'arm-run-1',
    properties: {
      status: 'Succeeded',
      trigger: {
        name: 'manual',
        inputsLink: { uri: 'https://example.invalid/sas' },
        inputs: { body: { a: 1 } },
      },
      actions: [{ name: 'A1', type: 'Compose', inputs: { x: 1 } }],
    },
  };
  assert.equal(detectFormat(armWithActions), FORMATS.ARM_RUN);
  const adapted = adaptSnapshot(armWithActions);
  assert.equal(adapted.warnings.some((w) => w.code === 'TRIGGER_LINK_ONLY'), false, '已有内联 inputs 时不应误报 TRIGGER_LINK_ONLY');
  assert.equal(adapted.snapshot.actions.length, 1);

  // 仅 link 无内联内容时应告警
  const linkOnly = adaptSnapshot({
    name: 'arm-run-2',
    properties: {
      status: 'Succeeded',
      trigger: { name: 'manual', inputsLink: { uri: 'https://example.invalid/sas' } },
      actions: [{ name: 'A1', inputs: { x: 1 } }],
    },
  });
  assert.equal(linkOnly.warnings.some((w) => w.code === 'TRIGGER_LINK_ONLY'), true);

  // 容器中某 run 只有空 actions 数组，另一 run 有有效 trigger -> 仅有效 run 进入候选
  const container = adaptSnapshot({
    flowId: 'f1',
    matchedRuns: [
      { runId: 'empty-run', actions: [] },
      { runId: 'real-run', trigger: { inputs: { ok: 1 } } },
    ],
  });
  assert.equal(container.snapshot.runId, 'real-run');

  // Node 20+/24 JSON 行列解析
  assert.throws(
    () => parseJson('{\n  "a": 1\n  "b": 2\n}', 'bad.json'),
    (e) => e instanceof InputError && e.code === 'INVALID_JSON' && /第 3 行第 3 列/.test(e.message)
  );
});

test('report: 透出 pair.alignmentWarnings、显示 IGNORED 规则信息、修复截断 title', () => {
  const longVal = 'A'.repeat(450) + 'TAIL_MARKER_END';
  const base = adaptSnapshot({
    runId: 'b1',
    trigger: { inputs: { headers: { 'X-Correlation-Id': 'c1' }, text: 'short' } },
    actions: [
      { name: 'Step1', type: 'OpenApiConnection', inputs: { v: 1 } },
      { name: 'Step2', type: 'Compose', inputs: { v: 2 } },
    ],
  }).snapshot;
  const target = adaptSnapshot({
    runId: 't1',
    trigger: { inputs: { headers: { 'X-Correlation-Id': 'c2' }, text: longVal } },
    actions: [
      { name: 'Step2', type: 'Compose', inputs: { v: 2 } },
      { name: 'Step1', type: 'Workflow', inputs: { v: 1 } },
    ],
  }).snapshot;

  const result = compareSnapshots(base, target);
  const summary = buildJsonSummary(result);
  const step1 = summary.alignment.matched.find((a) => a.name === 'Step1');
  assert.ok(step1.alignmentWarnings.some((w) => w.code === 'ACTION_TYPE_CHANGED'));
  assert.ok(step1.alignmentWarnings.some((w) => w.code === 'ACTION_INDEX_SHIFT'));

  const html = buildHtmlReport(result);
  assert.ok(html.includes('ACTION_TYPE_CHANGED'));
  assert.ok(html.includes('ACTION_INDEX_SHIFT'));
  assert.ok(html.includes('transport-x-correlation-id'));
  assert.ok(html.includes('TAIL_MARKER_END'), '截断元素的 title 应包含超出截断点的预览内容');
});

test('server (in-process): 非对象 body 返 400、上传超 maxBytes 返 413、export 缺文件返 404、readBody 超限不 destroy', async () => {
  const nullBody = await invokeHandler('POST', '/api/compare', 'null');
  assert.equal(nullBody.status, 400);
  assert.equal(nullBody.json.error.code, 'BAD_REQUEST');

  const arrBody = await invokeHandler('POST', '/api/compare', '[]');
  assert.equal(arrBody.status, 400);

  const tooLargeUpload = await invokeHandler('POST', '/api/compare', {
    base: { content: JSON.stringify({ runId: 'b', trigger: { inputs: { s: 'x'.repeat(200) } } }), name: 'b.json' },
    target: { content: JSON.stringify({ runId: 't', trigger: { inputs: { s: 'y' } } }), name: 't.json' },
    options: { maxBytes: 50 },
  });
  assert.equal(tooLargeUpload.status, 413);
  assert.equal(tooLargeUpload.json.error.code, 'FILE_TOO_LARGE');

  const exportMissing = await invokeHandler('POST', '/api/export', {
    base: { path: path.join(FIX, 'does-not-exist.json') },
    target: { path: path.join(FIX, 'standard-target.json') },
    format: 'html',
  });
  assert.equal(exportMissing.status, 404);
  assert.equal(exportMissing.json.error.code, 'FILE_NOT_FOUND');

  // readBody 超限不应调用 req.destroy()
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
});

test('cli: 校验非法数值参数、保留 enabled:false 配置规则、main() 重置 process.exitCode', async () => {
  const badNodes = spawnSync(process.execPath, [
    CLI, 'compare',
    '--base', path.join(FIX, 'standard-base.json'),
    '--target', path.join(FIX, 'standard-target.json'),
    '--max-nodes', '10abc',
  ], { encoding: 'utf8' });
  assert.equal(badNodes.status, 3);
  assert.match(badNodes.stderr, /BAD_OPTION/);

  const zeroPort = spawnSync(process.execPath, [CLI, 'serve', '--port', '0'], { encoding: 'utf8' });
  assert.equal(zeroPort.status, 3);

  // enabled: false 配置规则在 JSON 摘要中可见
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flowcli-'));
  const cfgPath = path.join(tmp, 'cfg.json');
  const jsonOut = path.join(tmp, 'out.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    compare: {
      ignoreRules: [{ id: 'disabled-biz', pattern: 'trigger.inputs.body.company', enabled: false }],
    },
  }));
  const okRun = spawnSync(process.execPath, [
    CLI, 'compare',
    '--config', cfgPath,
    '--base', path.join(FIX, 'standard-base.json'),
    '--target', path.join(FIX, 'standard-target.json'),
    '--json-output', jsonOut,
  ], { encoding: 'utf8' });
  assert.equal(okRun.status, 0, okRun.stderr);
  const summary = JSON.parse(fs.readFileSync(jsonOut, 'utf8'));
  const rule = summary.ignoreRules.find((r) => r.id === 'disabled-biz');
  assert.ok(rule, 'enabled: false 规则应保留在报告中');
  assert.equal(rule.enabled, false);
  fs.rmSync(tmp, { recursive: true, force: true });

  // main() 重置 process.exitCode
  process.exitCode = 1;
  const code = await cliMain(['node', 'flow-diff', '--version']);
  assert.equal(code, 0);
  assert.equal(process.exitCode, 0);
});
