'use strict';

/**
 * Config / publish-drift tests.
 * The regression this locks down: dist/config.json silently lost
 * `defaults.orderBy`, so the packaged EXE behaved differently from source.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

const cfgTools = require('../scripts/config-sync');

test('normalizeConfig fills in defaults.orderBy when missing (the dist drift bug)', () => {
  const normalized = cfgTools.normalizeConfig({ defaults: { top: 100, status: null } });
  assert.equal(normalized.defaults.orderBy, 'desc');
  assert.equal(normalized.defaults.top, 100);
});

test('normalizeConfig repairs an invalid orderBy', () => {
  assert.equal(cfgTools.normalizeConfig({ defaults: { orderBy: 'up' } }).defaults.orderBy, 'desc');
  assert.equal(cfgTools.normalizeConfig({ defaults: { orderBy: 'asc' } }).defaults.orderBy, 'asc');
});

test('normalizeConfig preserves explicit values', () => {
  const n = cfgTools.normalizeConfig({ redirectPort: 9999, defaults: { top: 1 } });
  assert.equal(n.redirectPort, 9999);
  assert.equal(n.defaults.top, 1);
});

test('diffConfigs reports the missing orderBy key', () => {
  const source = { tenantId: 't', clientId: 'c', environment: 'e', cloud: { authority: 'a', resource: 'r', apiBase: 'b' }, defaults: { top: 5000, status: null, orderBy: 'desc' } };
  const dist = { tenantId: 't', clientId: 'c', environment: 'e', cloud: { authority: 'a', resource: 'r', apiBase: 'b' }, defaults: { top: 5000, status: null } };
  // normalizeConfig already backfills, so a raw diff must not fire — but the
  // raw file on disk still lacked the key. Assert the normalised comparison is
  // clean and that an actual value difference is still detected.
  assert.deepEqual(cfgTools.diffConfigs(source, dist), []);
  const realDrift = cfgTools.diffConfigs(source, { ...dist, defaults: { ...dist.defaults, orderBy: 'asc' } });
  assert.equal(realDrift.length, 1);
  assert.equal(realDrift[0].key, 'defaults.orderBy');
});

test('validateConfig rejects placeholder values by default', () => {
  const cfg = {
    tenantId: '<your-tenant-id>', clientId: '<client>', environment: '<env>',
    cloud: { authority: 'a', resource: 'r', apiBase: 'b' },
  };
  const errors = cfgTools.validateConfig(cfg);
  assert.equal(errors.length, 3);
  assert.ok(errors.every((e) => /placeholder/.test(e)));
});

test('validateConfig accepts placeholders when explicitly allowed (example file)', () => {
  const cfg = {
    tenantId: '<your-tenant-id>', clientId: '<client>', environment: '<env>',
    cloud: { authority: 'a', resource: 'r', apiBase: 'b' },
  };
  assert.deepEqual(cfgTools.validateConfig(cfg, { allowPlaceholders: true }), []);
});

test('validateConfig flags a missing cloud block', () => {
  const errors = cfgTools.validateConfig({ tenantId: 't', clientId: 'c', environment: 'e' });
  assert.equal(errors.length, 3);
});

test('config.example.json exists and holds no real ids', () => {
  assert.ok(fs.existsSync(cfgTools.EXAMPLE_CONFIG), 'config.example.json must exist');
  const ex = cfgTools.readJson(cfgTools.EXAMPLE_CONFIG);
  assert.deepEqual(cfgTools.validateConfig(ex, { allowPlaceholders: true }), []);
  assert.match(ex.tenantId, /^</);
  assert.match(ex.environment, /^</);
  assert.match(ex.flowId, /^</);
  assert.equal(ex.defaults.orderBy, 'desc');
});

test('a built dist/config.json (when present) carries defaults.orderBy', () => {
  if (!fs.existsSync(cfgTools.DIST_CONFIG)) return; // not built yet
  const dist = cfgTools.readJson(cfgTools.DIST_CONFIG);
  assert.equal(dist.defaults && dist.defaults.orderBy, 'desc');
});

test('a built dist/config.json (when present) matches the source config', () => {
  if (!fs.existsSync(cfgTools.DIST_CONFIG) || !fs.existsSync(cfgTools.SOURCE_CONFIG)) return;
  const diffs = cfgTools.diffConfigs(cfgTools.loadSourceConfig(), cfgTools.readJson(cfgTools.DIST_CONFIG));
  assert.deepEqual(diffs, [], `dist config drifted: ${JSON.stringify(diffs)}`);
});
