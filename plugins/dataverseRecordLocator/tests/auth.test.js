'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { normalizeConfig, resolveScopes, DEFAULT_SCOPE_SUFFIX } = require('../src/auth');

const BASE = {
  dataverse: { environmentUrl: 'https://orgb11111111.crm.dynamics.com/' },
  auth: { tenantId: 't', clientId: 'c' },
};

test('normalizeConfig derives the MCP endpoint from the environment URL', () => {
  const cfg = normalizeConfig(BASE);
  assert.equal(cfg.dataverse.environmentUrl, 'https://orgb11111111.crm.dynamics.com');
  assert.equal(cfg.dataverse.mcpEndpoint, 'https://orgb11111111.crm.dynamics.com/api/mcp');
});

test('normalizeConfig keeps an explicit MCP endpoint', () => {
  const cfg = normalizeConfig({ ...BASE, dataverse: { ...BASE.dataverse, mcpEndpoint: 'https://x/api/mcp' } });
  assert.equal(cfg.dataverse.mcpEndpoint, 'https://x/api/mcp');
});

test('normalizeConfig defaults to the global cloud authority', () => {
  assert.equal(normalizeConfig(BASE).auth.authority, 'https://login.microsoftonline.com');
});

test('derived scopes follow the endpoint metadata, not the Power Automate resource', () => {
  const cfg = normalizeConfig(BASE);
  assert.equal(cfg.auth.scopes[0], `https://orgb11111111.crm.dynamics.com${DEFAULT_SCOPE_SUFFIX}`);
  assert.ok(!cfg.auth.scopes.some((s) => s.includes('powerautomate')),
    'Dataverse auth must never request a Power Automate scope');
});

test('explicit scopes win over the derived ones', () => {
  const cfg = normalizeConfig({ ...BASE, auth: { ...BASE.auth, scopes: ['https://x/.default'] } });
  assert.deepEqual(cfg.auth.scopes, ['https://x/.default']);
});

test('resolveScopes is pure and repeatable', () => {
  const cfg = normalizeConfig(BASE);
  assert.deepEqual(resolveScopes(cfg), cfg.auth.scopes);
});

test('query limits get sane defaults and survive overrides', () => {
  const cfg = normalizeConfig({ ...BASE, query: { maxTop: 7 } });
  assert.equal(cfg.query.maxTop, 7);
  assert.equal(cfg.query.maxFields, 30);
  assert.equal(cfg.query.timeoutMs, 60000);
});

test('templates and server sections are defaulted', () => {
  const cfg = normalizeConfig(BASE);
  assert.equal(cfg.templates.file, 'queries.json');
  assert.equal(cfg.server.port, 3463);
});

test('normalizeConfig does not mutate its input', () => {
  const input = JSON.parse(JSON.stringify(BASE));
  normalizeConfig(input);
  assert.equal(input.dataverse.mcpEndpoint, undefined);
});
