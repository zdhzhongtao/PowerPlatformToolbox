'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { validateConfig, loadConfigFile, CHECK_TYPES } = require('../src/configValidator');
const { InputError } = require('../src/errors');

const FIX = path.join(__dirname, 'fixtures');

function loadValidRaw() {
  return JSON.parse(fs.readFileSync(path.join(FIX, 'release-checks.valid.json'), 'utf8'));
}

function codes(result) {
  return result.errors.map((e) => e.code);
}

test('有效配置通过校验并完成归一化', () => {
  const result = validateConfig(loadValidRaw(), { configPath: path.join(FIX, 'release-checks.valid.json') });
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.errors.length, 0);

  const cfg = result.config;
  assert.equal(cfg.solution.uniqueName, 'ContosoClosing');
  assert.equal(cfg.target.environment.name, 'UAT');
  assert.equal(cfg.flows.length, 2);
  assert.equal(cfg.environmentVariables.length, 2);
  assert.equal(cfg.connectionReferences.length, 1);
  assert.equal(cfg.checks.flows.blocking, true);
  // 5 个人工事项：发布步骤、测试证据、备份、回滚、发布后验证
  assert.equal(cfg.manualItems.length, 5);
  const ids = cfg.manualItems.map((m) => m.id).sort();
  assert.deepEqual(ids, ['backup', 'export-managed', 'post-check', 'rollback', 'uat-report']);
  assert.ok(cfg.manualItems.find((m) => m.id === 'uat-report').evidencePath.endsWith('uat-report.md'));
});

test('检查项默认值：未提供 checks 时全部启用，连接引用/依赖默认非阻断', () => {
  const raw = loadValidRaw();
  delete raw.checks;
  const result = validateConfig(raw, {});
  assert.equal(result.valid, true);
  assert.equal(result.config.checks.flows.enabled, true);
  assert.equal(result.config.checks.flows.blocking, true);
  assert.equal(result.config.checks.connectionReferences.blocking, false);
  assert.equal(result.config.checks.dependencies.blocking, false);
});

test('缺少 solution.uniqueName 报 MISSING_FIELD', () => {
  const raw = loadValidRaw();
  delete raw.solution.uniqueName;
  const result = validateConfig(raw, {});
  assert.equal(result.valid, false);
  assert.ok(codes(result).includes('MISSING_FIELD'));
});

test('缺少 target.environment 报错，只有 id 或 name 才有效', () => {
  const raw = loadValidRaw();
  raw.target = {};
  const r1 = validateConfig(raw, {});
  assert.ok(codes(r1).includes('MISSING_FIELD'));

  const raw2 = loadValidRaw();
  raw2.target = { environment: {} };
  const r2 = validateConfig(raw2, {});
  assert.equal(r2.valid, false);
  assert.ok(r2.errors.some((e) => e.path === 'target.environment'));
});

test('重复 Flow / 环境变量 / 连接引用 / 人工事项都被检出', () => {
  const raw = loadValidRaw();
  raw.flows.push({ name: 'PE_ClosePeriod' });
  raw.environmentVariables.push({ schemaName: 'cr_apibaseurl' });
  raw.connectionReferences.push({ logicalName: 'CR_SharedCommonDataServiceForApps' });
  raw.publishSteps.push({ id: 'export-managed', title: '重复 id' });

  const result = validateConfig(raw, {});
  assert.equal(result.valid, false);
  const dup = result.errors.filter((e) => e.code === 'DUPLICATE_ITEM');
  assert.equal(dup.length, 4, JSON.stringify(result.errors));
});

test('未知检查类型报 UNKNOWN_CHECK_TYPE', () => {
  const raw = loadValidRaw();
  raw.checks.sqlPerformance = { enabled: true, blocking: true };
  const result = validateConfig(raw, {});
  assert.equal(result.valid, false);
  const err = result.errors.find((e) => e.code === 'UNKNOWN_CHECK_TYPE');
  assert.ok(err);
  assert.match(err.message, /sqlPerformance/);
});

test('无效阻断配置：非布尔值 / 禁用却阻断', () => {
  const raw = loadValidRaw();
  raw.checks.flows.blocking = 'yes';
  const r1 = validateConfig(raw, {});
  assert.ok(codes(r1).includes('INVALID_BLOCKING'));

  const raw2 = loadValidRaw();
  raw2.checks.dependencies = { enabled: false, blocking: true };
  const r2 = validateConfig(raw2, {});
  assert.ok(r2.errors.some((e) => e.code === 'INVALID_BLOCKING' && e.path === 'checks.dependencies'));

  const raw3 = loadValidRaw();
  raw3.flows[0].blocking = 1;
  const r3 = validateConfig(raw3, {});
  assert.ok(codes(r3).includes('INVALID_BLOCKING'));
});

test('未知顶层字段只告警，不阻断', () => {
  const raw = loadValidRaw();
  raw.flows2 = [];
  const result = validateConfig(raw, {});
  assert.equal(result.valid, true);
  assert.ok(result.warnings.some((w) => w.code === 'UNKNOWN_CONFIG_KEY'));
});

test('缺少 flow.name / schemaName 被检出', () => {
  const raw = loadValidRaw();
  raw.flows.push({ displayName: '没有名字' });
  raw.environmentVariables.push({ displayName: '没有 schemaName' });
  const result = validateConfig(raw, {});
  assert.equal(result.valid, false);
  assert.equal(result.errors.filter((e) => e.code === 'MISSING_FIELD').length, 2);
});

test('checks 不是对象时报错', () => {
  const raw = loadValidRaw();
  raw.checks = [];
  const result = validateConfig(raw, {});
  assert.ok(codes(result).includes('INVALID_CHECK_CONFIG'));
});

test('根节点不是对象时报 ROOT_NOT_OBJECT', () => {
  const result = validateConfig([], {});
  assert.equal(result.valid, false);
  assert.equal(result.errors[0].code, 'ROOT_NOT_OBJECT');
});

test('loadConfigFile 读取真实文件并解析 JSON 错误', () => {
  const ok = loadConfigFile(path.join(FIX, 'release-checks.valid.json'));
  assert.equal(ok.valid, true);
  assert.ok(ok.configPath.endsWith('release-checks.valid.json'));

  assert.throws(
    () => loadConfigFile(path.join(FIX, 'nope.json')),
    (e) => e instanceof InputError && e.code === 'CONFIG_NOT_FOUND'
  );

  const tmp = path.join(FIX, '.tmp-invalid.json');
  fs.writeFileSync(tmp, '{ "solution": ');
  try {
    assert.throws(
      () => loadConfigFile(tmp),
      (e) => e instanceof InputError && e.code === 'CONFIG_INVALID_JSON'
    );
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});

test('所有已知检查类型都在常量里', () => {
  assert.deepEqual(CHECK_TYPES, ['config', 'flows', 'environmentVariables', 'connectionReferences', 'dependencies', 'manual']);
});
