'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { validateConfig } = require('../src/configValidator');
const { SnapshotDataSource } = require('../src/snapshotReader');
const { UnavailableDataSource } = require('../src/mcpDataverseClient');
const { runFlowChecks } = require('../src/checks/flowChecks');
const { runEnvironmentVariableChecks } = require('../src/checks/environmentVariableChecks');
const { runConnectionReferenceChecks } = require('../src/checks/connectionReferenceChecks');
const { runDependencyChecks } = require('../src/checks/dependencyChecks');
const { runManualChecks } = require('../src/checks/manualChecks');
const { runConfigChecks } = require('../src/checks/configChecks');

const FIX = path.join(__dirname, 'fixtures');

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(FIX, name), 'utf8'));
}

function readySnapshot() {
  return readJson('snapshot-ready.json');
}

function makeCtx(mutate = () => {}, opts = {}) {
  const raw = readJson('release-checks.valid.json');
  mutate(raw);
  const validation = validateConfig(raw, { configPath: path.join(FIX, 'release-checks.valid.json') });
  assert.equal(validation.valid, true, `fixture 配置本身应有效: ${JSON.stringify(validation.errors)}`);
  return {
    config: validation.config,
    validation: { errors: validation.errors, warnings: validation.warnings },
    data: opts.data || new SnapshotDataSource(opts.snapshot || readySnapshot(), { path: 'fixture-snapshot' }),
    manualResults: opts.manualResults || { items: {} },
    configPath: path.join(FIX, 'release-checks.valid.json'),
  };
}

function byId(results, id) {
  return results.find((r) => r.id === id);
}

/* ------------------------------- flows -------------------------------- */

test('Flow 全部存在且启用 -> PASS', async () => {
  const results = await runFlowChecks(makeCtx());
  assert.equal(results.length, 2);
  assert.equal(byId(results, 'flow:PE_ClosePeriod').status, 'PASS');
  assert.equal(byId(results, 'flow:PE_SendReminder').status, 'PASS');
  assert.match(byId(results, 'flow:PE_ClosePeriod').evidenceSummary, /Activated/);
});

test('Flow 未启用 -> 阻断时 FAIL', async () => {
  const snapshot = readySnapshot();
  snapshot.flows[1].state = 'Stopped';
  const results = await runFlowChecks(makeCtx(() => {}, { snapshot }));
  const r = byId(results, 'flow:PE_SendReminder');
  assert.equal(r.status, 'FAIL');
  assert.equal(r.blocking, true);
  assert.equal(r.error, 'FLOW_NOT_ENABLED');
  assert.match(r.message, /未启用/);
});

test('Flow 未启用但非阻断 -> WARN', async () => {
  const snapshot = readySnapshot();
  snapshot.flows[1].state = 'Stopped';
  const results = await runFlowChecks(
    makeCtx((raw) => {
      raw.checks.flows.blocking = false;
      raw.flows[1].blocking = false;
    }, { snapshot })
  );
  assert.equal(byId(results, 'flow:PE_SendReminder').status, 'WARN');
});

test('Flow 缺失 -> FAIL 并指出未找到', async () => {
  const snapshot = readySnapshot();
  snapshot.flows = snapshot.flows.filter((f) => f.name !== 'PE_SendReminder');
  const results = await runFlowChecks(makeCtx(() => {}, { snapshot }));
  const r = byId(results, 'flow:PE_SendReminder');
  assert.equal(r.status, 'FAIL');
  assert.match(r.message, /未找到/);
  assert.equal(r.error, 'FLOW_MISSING');
});

test('Flow 状态无法识别 -> NOT_CHECKED（不猜）', async () => {
  const snapshot = readySnapshot();
  snapshot.flows[0].state = 'WeirdState';
  const results = await runFlowChecks(makeCtx(() => {}, { snapshot }));
  const r = byId(results, 'flow:PE_ClosePeriod');
  assert.equal(r.status, 'NOT_CHECKED');
  assert.equal(r.error, 'FLOW_STATE_UNKNOWN');
});

test('数字状态码 1/0 能被识别', async () => {
  const snapshot = readySnapshot();
  snapshot.flows[0].state = 1;
  snapshot.flows[1].state = 0;
  const results = await runFlowChecks(makeCtx(() => {}, { snapshot }));
  assert.equal(byId(results, 'flow:PE_ClosePeriod').status, 'PASS');
  assert.equal(byId(results, 'flow:PE_SendReminder').status, 'FAIL');
});

test('数据源不可用 -> 每个 Flow 都 NOT_CHECKED', async () => {
  const results = await runFlowChecks(makeCtx(() => {}, { data: new UnavailableDataSource('没有快照') }));
  assert.equal(results.length, 2);
  for (const r of results) {
    assert.equal(r.status, 'NOT_CHECKED');
    assert.match(r.message, /没有快照/);
  }
});

test('flows 检查被禁用 -> NOT_CHECKED 且非阻断', async () => {
  const ctx = makeCtx((raw) => {
    raw.checks.flows = { enabled: false, blocking: false };
  });
  const results = await runFlowChecks(ctx);
  assert.equal(results.length, 1);
  assert.equal(results[0].status, 'NOT_CHECKED');
  assert.equal(results[0].blocking, false);
});

/* --------------------------- environment vars -------------------------- */

test('环境变量定义存在且当前值已配置 -> PASS', async () => {
  const results = await runEnvironmentVariableChecks(makeCtx());
  assert.equal(byId(results, 'envvar:cr_ApiBaseUrl').status, 'PASS');
  assert.match(byId(results, 'envvar:cr_ApiBaseUrl').evidenceSummary, /已配置/);
});

test('要求当前值但缺失 -> FAIL', async () => {
  const snapshot = readySnapshot();
  snapshot.environmentVariables[0].hasCurrentValue = false;
  snapshot.environmentVariables[0].currentValue = null;
  const results = await runEnvironmentVariableChecks(makeCtx(() => {}, { snapshot }));
  const r = byId(results, 'envvar:cr_ApiBaseUrl');
  assert.equal(r.status, 'FAIL');
  assert.equal(r.error, 'ENVVAR_VALUE_MISSING');
  assert.match(r.evidenceSummary, /未配置/);
});

test('不要求当前值时缺失 -> 仍然 PASS', async () => {
  const results = await runEnvironmentVariableChecks(makeCtx());
  const r = byId(results, 'envvar:cr_ApprovalGroup');
  assert.equal(r.status, 'PASS');
  assert.match(r.message, /未要求/);
});

test('环境变量定义缺失 -> FAIL', async () => {
  const snapshot = readySnapshot();
  snapshot.environmentVariables = [snapshot.environmentVariables[1]];
  const results = await runEnvironmentVariableChecks(makeCtx(() => {}, { snapshot }));
  const r = byId(results, 'envvar:cr_ApiBaseUrl');
  assert.equal(r.status, 'FAIL');
  assert.equal(r.error, 'ENVVAR_MISSING');
});

test('敏感环境变量的值不会出现在证据里', async () => {
  const snapshot = readySnapshot();
  snapshot.environmentVariables[0].currentValue = 'super-secret-value-123';
  const results = await runEnvironmentVariableChecks(
    makeCtx((raw) => {
      raw.environmentVariables[0].sensitive = true;
    }, { snapshot })
  );
  const r = byId(results, 'envvar:cr_ApiBaseUrl');
  assert.equal(r.status, 'PASS');
  assert.equal(JSON.stringify(r).includes('super-secret-value-123'), false);
});

test('环境变量数据源不可用 -> NOT_CHECKED', async () => {
  const results = await runEnvironmentVariableChecks(makeCtx(() => {}, { data: new UnavailableDataSource() }));
  assert.ok(results.every((r) => r.status === 'NOT_CHECKED'));
});

/* ------------------------- connection references ---------------------- */

test('连接引用存在且已绑定 -> PASS', async () => {
  const results = await runConnectionReferenceChecks(makeCtx());
  assert.equal(results[0].status, 'PASS');
  assert.match(results[0].message, /已绑定/);
});

test('连接引用存在但未绑定 -> FAIL', async () => {
  const snapshot = readySnapshot();
  snapshot.connectionReferences[0].isBound = false;
  snapshot.connectionReferences[0].connectionId = null;
  const results = await runConnectionReferenceChecks(makeCtx(() => {}, { snapshot }));
  assert.equal(results[0].status, 'FAIL');
  assert.equal(results[0].error, 'CONNREF_UNBOUND');
});

test('绑定状态不可判断 -> NOT_CHECKED', async () => {
  const snapshot = readySnapshot();
  delete snapshot.connectionReferences[0].isBound;
  delete snapshot.connectionReferences[0].connectionId;
  const results = await runConnectionReferenceChecks(makeCtx(() => {}, { snapshot }));
  assert.equal(results[0].status, 'NOT_CHECKED');
  assert.equal(results[0].error, 'CONNREF_BINDING_UNKNOWN');
});

test('连接引用缺失 -> FAIL', async () => {
  const snapshot = readySnapshot();
  snapshot.connectionReferences = [];
  const results = await runConnectionReferenceChecks(makeCtx(() => {}, { snapshot }));
  assert.equal(results[0].status, 'FAIL');
  assert.equal(results[0].error, 'CONNREF_MISSING');
});

/* ----------------------------- dependencies --------------------------- */

test('依赖齐全 -> PASS', async () => {
  const results = await runDependencyChecks(makeCtx());
  assert.equal(byId(results, 'dependencies:summary').status, 'PASS');
  assert.equal(byId(results, 'dependencies:component:cr_period').status, 'PASS');
});

test('依赖缺失 -> FAIL 并列出名称', async () => {
  const snapshot = readySnapshot();
  snapshot.solution.dependencies[1].missing = true;
  const results = await runDependencyChecks(makeCtx(() => {}, { snapshot }));
  const r = byId(results, 'dependencies:summary');
  assert.equal(r.status, 'FAIL');
  assert.match(r.message, /msdyn_FieldService/);
});

test('没有依赖数据 -> NOT_CHECKED，不伪造结论', async () => {
  const snapshot = readySnapshot();
  delete snapshot.solution.dependencies;
  delete snapshot.solution.missingDependencies;
  const results = await runDependencyChecks(makeCtx(() => {}, { snapshot }));
  assert.equal(byId(results, 'dependencies:summary').status, 'NOT_CHECKED');
  assert.match(byId(results, 'dependencies:summary').message, /没有可靠的依赖数据/);
});

test('必需组件不在依赖数据中 -> NOT_CHECKED', async () => {
  const results = await runDependencyChecks(
    makeCtx((raw) => {
      raw.dependencies.requiredComponents = ['cr_unknown_component'];
    })
  );
  assert.equal(byId(results, 'dependencies:component:cr_unknown_component').status, 'NOT_CHECKED');
});

test('关闭依赖检查 -> NOT_CHECKED', async () => {
  const results = await runDependencyChecks(
    makeCtx((raw) => {
      raw.dependencies.checkEnabled = false;
      raw.dependencies.blocking = false;
    })
  );
  assert.equal(results[0].status, 'NOT_CHECKED');
  assert.match(results[0].message, /关闭/);
});

/* ------------------------------- manual ------------------------------- */

test('未确认的人工事项 -> MANUAL，且不自动确认', async () => {
  const results = runManualChecks(makeCtx());
  const publish = byId(results, 'manual:export-managed');
  assert.equal(publish.status, 'MANUAL');
  assert.equal(publish.blocking, true);
  // 测试证据文件存在 -> 不靠人确认也有证据
  assert.equal(byId(results, 'manual:uat-report').status, 'PASS');
  assert.equal(byId(results, 'manual:uat-report').source, 'file');
});

test('已确认的人工事项 -> PASS 并记录确认人与时间', async () => {
  const manualResults = readJson('manual-results-all-confirmed.json');
  const results = runManualChecks(makeCtx(() => {}, { manualResults }));
  const backup = byId(results, 'manual:backup');
  assert.equal(backup.status, 'PASS');
  assert.match(backup.evidenceSummary, /zdh/);
  assert.match(backup.evidenceSummary, /BK-20261112-01/);
});

test('确认标记为 false 不算通过', async () => {
  const manualResults = { items: { backup: { confirmed: false } } };
  const results = runManualChecks(makeCtx(() => {}, { manualResults }));
  assert.equal(byId(results, 'manual:backup').status, 'MANUAL');
});

test('测试证据文件缺失 -> FAIL', async () => {
  const results = runManualChecks(
    makeCtx((raw) => {
      raw.testEvidence[0].path = './evidence/not-there.pdf';
    })
  );
  const r = byId(results, 'manual:uat-report');
  assert.equal(r.status, 'FAIL');
  assert.equal(r.error, 'EVIDENCE_FILE_MISSING');
});

test('非必填人工事项未确认 -> MANUAL 但非阻断', async () => {
  const results = runManualChecks(
    makeCtx((raw) => {
      raw.postReleaseVerification[0].required = false;
      raw.postReleaseVerification[0].blocking = false;
    })
  );
  const r = byId(results, 'manual:post-check');
  assert.equal(r.status, 'MANUAL');
  assert.equal(r.blocking, false);
});

/* ------------------------------- config ------------------------------- */

test('配置检查通过时给出来源与统计', async () => {
  const results = runConfigChecks(makeCtx());
  assert.equal(results.length, 1);
  assert.equal(results[0].status, 'PASS');
  assert.equal(results[0].source, 'config');
  assert.match(results[0].evidenceSummary, /Flow 2 个/);
});

test('配置错误时配置检查为 FAIL 并列出错误', async () => {
  const raw = readJson('release-checks.valid.json');
  delete raw.solution.uniqueName;
  const validation = validateConfig(raw, {});
  const results = runConfigChecks({
    config: validation.config || { checks: { config: { enabled: true, blocking: true } }, flows: [], environmentVariables: [], connectionReferences: [], manualItems: [] },
    validation,
    configPath: 'x',
  });
  assert.equal(results[0].status, 'FAIL');
  assert.ok(results[0].evidenceSummary.includes('solution.uniqueName'));
});

test('配置告警时状态为 WARN', async () => {
  const results = runConfigChecks(
    makeCtx((raw) => {
      raw.unknownField = true;
    })
  );
  assert.equal(results[0].status, 'WARN');
  assert.match(results[0].message, /提示/);
});
