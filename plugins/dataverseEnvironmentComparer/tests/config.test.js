'use strict';

/**
 * config.test.js — strict validation is a feature here: comparing an
 * environment with itself, or with a half-filled config, must fail loudly.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const configMod = require('../src/config');

function baseCfg(overrides = {}) {
  return {
    auth: { clientId: 'client-1', tenantId: 'tenant-1' },
    environments: {
      source: { name: 'S', environmentUrl: 'https://src.crm.dynamics.com', tenantId: 'tenant-1' },
      target: { name: 'T', environmentUrl: 'https://tgt.crm.dynamics.com', tenantId: 'tenant-1' },
    },
    ...overrides,
  };
}

test('normalizeConfig 补全默认值并规范化 URL', () => {
  const cfg = configMod.normalizeConfig(baseCfg({
    environments: {
      source: { name: 'S', environmentUrl: 'https://src.crm.dynamics.com/' },
      target: { name: 'T', environmentUrl: ' https://tgt.crm.dynamics.com/// ' },
    },
  }));
  assert.equal(cfg.environments.source.environmentUrl, 'https://src.crm.dynamics.com');
  assert.equal(cfg.environments.target.environmentUrl, 'https://tgt.crm.dynamics.com');
  assert.equal(cfg.environments.source.mcpEndpoint, 'https://src.crm.dynamics.com/api/mcp');
  assert.deepEqual(cfg.environments.source.scopes, [
    'https://src.crm.dynamics.com/api/mcp/mcp.tools',
    'https://src.crm.dynamics.com/.default',
  ]);
  assert.equal(cfg.auth.redirectPort, 3466);
  assert.equal(cfg.server.port, 3465);
  assert.equal(cfg.compare.optionsCompare, true);
  assert.equal(cfg.compare.maxAttributesPerTable, 500);
  assert.ok(cfg.compare.attributeWhitelist.length > 0);
  assert.ok(cfg.compare.ignoreAttributes.length > 0);
  assert.equal(cfg.environments.source.tenantId, 'tenant-1');
});

test('validateConfig 拒绝源 = 目标', () => {
  const cfg = configMod.normalizeConfig(baseCfg({
    environments: {
      source: { environmentUrl: 'https://same.crm.dynamics.com', tenantId: 't' },
      target: { environmentUrl: 'https://same.crm.dynamics.com/', tenantId: 't' },
    },
  }));
  const problems = configMod.validateConfig(cfg);
  assert.ok(problems.some((p) => /源环境与目标环境相同/.test(p)));
});

test('validateConfig 拒绝占位符 clientId 与缺失 tenantId', () => {
  const cfg = configMod.normalizeConfig(baseCfg({
    auth: { clientId: '<application-client-id>' },
    environments: {
      source: { environmentUrl: 'https://a.crm.dynamics.com' },
      target: { environmentUrl: 'https://b.crm.dynamics.com' },
    },
  }));
  const problems = configMod.validateConfig(cfg);
  assert.ok(problems.some((p) => /占位符/.test(p)));
  assert.ok(problems.some((p) => /tenantId 必填/.test(p)));
});

test('validateConfig 要求非空属性白名单', () => {
  const cfg = configMod.normalizeConfig(baseCfg({ compare: { attributeWhitelist: [] } }));
  cfg.compare.attributeWhitelist = [];
  const problems = configMod.validateConfig(cfg);
  assert.ok(problems.some((p) => /属性白名单/.test(p)));
});

test('buildEnv 拒绝非 https 或带路径的 environmentUrl', () => {
  assert.throws(() => configMod.buildEnv({ environmentUrl: 'http://a.crm.dynamics.com' }, 'source'), /必须是 https/);
  assert.throws(() => configMod.buildEnv({ environmentUrl: 'https://a.crm.dynamics.com/api' }, 'source'), /必须是 https/);
  assert.throws(() => configMod.buildEnv({}, 'source'), /environmentUrl 必填/);
});

test('loadConfig 在文件缺失时给出可操作错误', () => {
  const missing = path.join(os.tmpdir(), `no-such-config-${Date.now()}.json`);
  assert.throws(() => configMod.loadConfig(missing), /config\.json not found/);
});

test('loadConfig 读取合法文件并完成规范化', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvcompare-'));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify(baseCfg()));
  const cfg = configMod.loadConfig(file);
  assert.equal(cfg.environments.target.environmentUrl, 'https://tgt.crm.dynamics.com');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('loadConfig 遇到非法配置时列出所有问题', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvcompare-'));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({
    auth: { clientId: '<x>' },
    environments: {
      source: { environmentUrl: 'https://same.crm.dynamics.com' },
      target: { environmentUrl: 'https://same.crm.dynamics.com' },
    },
  }));
  assert.throws(() => configMod.loadConfig(file), (e) => {
    assert.match(e.message, /校验失败/);
    assert.match(e.message, /源环境与目标环境相同/);
    assert.match(e.message, /占位符/);
    return true;
  });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('缓存文件独立于其他工具', () => {
  assert.match(configMod.CACHE_FILE, /comparer-token-cache\.json$/);
  assert.match(configMod.CACHE_FILE, /\.cache/);
});
