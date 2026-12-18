'use strict';

/**
 * optimizations.test.js — behaviours added after the first delivery:
 *   - MATCH rows are collapsed by default (diff-first reading)
 *   - CSV export
 *   - table deep links point at the side that owns the object
 *   - system-table prefixes are skipped, but the skip list is reported
 *   - tableProps configurable, OptionSet depth basic vs full
 *   - placeholder detection for orgXXXXXXXX-style URLs
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildReportData, renderHtml, renderCsv } = require('../src/report');
const compare = require('../src/compare');
const normalize = require('../src/normalize');
const config = require('../src/config');

function sampleResult() {
  return {
    status: 'PARTIAL',
    startedAt: '2026-11-13T02:00:00.000Z',
    finishedAt: '2026-11-13T02:00:05.000Z',
    durationMs: 5000,
    environments: {
      source: {
        key: 'source', name: 'DEV', environmentUrl: 'https://dev.crm.dynamics.com',
        tenantId: 't1', mcpEndpoint: 'https://dev.crm.dynamics.com/api/mcp',
        catalogStatus: 'OK', catalogReason: null, tableCount: 3,
      },
      target: {
        key: 'target', name: 'UAT', environmentUrl: 'https://uat.crm.dynamics.com',
        tenantId: 't1', mcpEndpoint: 'https://uat.crm.dynamics.com/api/mcp',
        catalogStatus: 'OK', catalogReason: null, tableCount: 3,
      },
    },
    summary: {
      tables: { ONLY_SOURCE: 1, ONLY_TARGET: 0, DIFFERENT: 1, MATCH: 1, UNSUPPORTED: 0 },
      attributes: { ONLY_SOURCE: 0, ONLY_TARGET: 0, DIFFERENT: 1, MATCH: 1, UNSUPPORTED: 0 },
      totals: { ONLY_SOURCE: 1, ONLY_TARGET: 0, DIFFERENT: 2, MATCH: 2, UNSUPPORTED: 0 },
    },
    tables: [
      {
        logicalName: 'new_only_source', displayName: '源独有', status: 'ONLY_SOURCE',
        attributeStatus: 'SKIPPED', attributeReason: '目标环境无此表', differences: [], reason: null,
      },
      {
        logicalName: 'account', displayName: '客户', status: 'DIFFERENT',
        attributeStatus: 'OK', attributeCount: 2, attributeChanged: 1, attributeUnsupported: 0,
        reason: null,
        differences: [{ property: 'displayName', source: '客户', target: '账户' }],
      },
      {
        logicalName: 'contact', displayName: '联系人', status: 'MATCH',
        attributeStatus: 'OK', attributeCount: 2, attributeChanged: 0, attributeUnsupported: 0,
        reason: null, differences: [],
      },
    ],
    attributes: [
      {
        table: 'account', logicalName: 'name', displayName: '名称', status: 'DIFFERENT',
        reason: null, differences: [{ property: 'maxLength', source: 100, target: 200 }],
      },
      {
        table: 'account', logicalName: 'email', displayName: '电子邮件', status: 'MATCH',
        reason: null, differences: [],
      },
    ],
    unsupported: [],
    skipped: {
      prefixes: ['msdyn_', 'adx_'],
      tables: [{ logicalName: 'msdyn_workorder', displayName: '工单', sides: ['source', 'target'] }],
    },
  };
}

test('MATCH rows are hidden by default and "只看差异" is the active filter', () => {
  const html = renderHtml(buildReportData(sampleResult()));

  assert.match(html, /<button data-filter="changed" class="active">只看差异<\/button>/);
  assert.match(html, /<tr class="row hidden" data-kind="MATCH"/);
  assert.doesNotMatch(html, /<tr class="row" data-kind="MATCH"/);
  // Non-MATCH rows must stay visible without any interaction.
  assert.match(html, /<tr class="row" data-kind="DIFFERENT"/);
  assert.match(html, /<tr class="row" data-kind="ONLY_SOURCE"/);
});

test('Match count is surfaced so hidden rows are not forgotten', () => {
  const html = renderHtml(buildReportData(sampleResult()));
  assert.match(html, /id="matchCount"/);
});

test('CSV export has a header, one line per difference and quotes when needed', () => {
  const csv = renderCsv(buildReportData(sampleResult()));
  const lines = csv.split('\r\n');

  assert.equal(lines[0], '范围,表,字段,显示名,差异类型,类型代码,属性,源值,目标值,说明');
  assert.ok(lines.some((l) => l.startsWith('表,new_only_source')), 'ONLY_SOURCE table row missing');
  assert.ok(lines.some((l) => l.includes('定义不同') && l.includes('显示名')), 'table difference row missing');
  assert.ok(lines.some((l) => l.startsWith('字段,account,name')), 'attribute difference row missing');
  // Values containing commas must be quoted.
  const withComma = renderCsv(buildReportData({
    ...sampleResult(),
    tables: [{
      logicalName: 'x', displayName: 'a,b', status: 'MATCH',
      attributeStatus: 'OK', attributeCount: 0, attributeChanged: 0, attributeUnsupported: 0,
      differences: [], reason: null,
    }],
    attributes: [],
  }));
  assert.ok(withComma.includes('"a,b"'));
});

test('deep links point at the environment that owns the object', () => {
  const data = buildReportData(sampleResult());
  const only = data.tables.find((t) => t.logicalName === 'new_only_source');
  const account = data.tables.find((t) => t.logicalName === 'account');

  assert.equal(only.urlEnv, 'source');
  assert.match(only.url, /^https:\/\/dev\.crm\.dynamics\.com\/main\.aspx\?pagetype=entitylist&etn=new_only_source$/);
  assert.equal(account.urlEnv, 'target');
  assert.match(account.url, /uat\.crm\.dynamics\.com/);
  // The link is rendered next to the table name.
  const html = renderHtml(data);
  assert.match(html, /class="open" href="https:\/\/dev\.crm\.dynamics\.com/);
});

test('skipped system tables are listed in the report, never silent', () => {
  const data = buildReportData(sampleResult());
  const html = renderHtml(data);

  assert.equal(data.skipped.tables.length, 1);
  assert.match(html, /已跳过（1）/);
  assert.match(html, /msdyn_workorder/);
  assert.match(html, /不代表两侧一致|没有检查/);
});

test('merge: system table prefixes are filtered but reported', () => {
  const src = {
    status: 'OK',
    tables: [
      { logicalName: 'account', displayName: '客户', schemaName: 'Account' },
      { logicalName: 'msdyn_workorder', displayName: '工单', schemaName: 'msdyn_workorder' },
      { logicalName: 'adx_webpage', displayName: '网页', schemaName: 'adx_webpage' },
    ],
  };
  const tgt = {
    status: 'OK',
    tables: [
      { logicalName: 'account', displayName: '客户', schemaName: 'Account' },
      { logicalName: 'msdyn_workorder', displayName: '工单', schemaName: 'msdyn_workorder' },
    ],
  };

  const res = compare.compareTableCatalog(src, tgt, {
    tableProps: ['schemaName', 'displayName'],
    ignoreTablePrefixes: ['msdyn_', 'adx_'],
  });

  assert.deepEqual(res.rows.map((r) => r.logicalName), ['account']);
  assert.equal(res.summary.MATCH, 1);
  assert.equal(res.summary.ONLY_SOURCE, 0, 'adx_webpage must not appear as ONLY_SOURCE');
  assert.deepEqual(
    res.skippedTables.map((t) => t.logicalName).sort(),
    ['adx_webpage', 'msdyn_workorder'],
  );
  // Both sides had msdyn_workorder; only source had adx_webpage.
  const wo = res.skippedTables.find((t) => t.logicalName === 'msdyn_workorder');
  assert.deepEqual(wo.sides, ['source', 'target']);
});

test('empty prefix list disables the filter entirely', () => {
  const src = { status: 'OK', tables: [{ logicalName: 'msdyn_workorder', displayName: 'W', schemaName: 'W' }] };
  const tgt = { status: 'OK', tables: [] };
  const res = compare.compareTableCatalog(src, tgt, { ignoreTablePrefixes: [] });

  assert.equal(res.summary.ONLY_SOURCE, 1);
  assert.equal(res.skippedTables.length, 0);
});

test('tableProps is configurable: isCustom差异可被检出', () => {
  const src = { status: 'OK', tables: [{ logicalName: 'account', displayName: '客户', schemaName: 'Account', isCustom: true }] };
  const tgt = { status: 'OK', tables: [{ logicalName: 'account', displayName: '客户', schemaName: 'Account', isCustom: false }] };

  const withDefault = compare.compareTableCatalog(src, tgt, {
    tableProps: ['schemaName', 'displayName'],
  });
  assert.equal(withDefault.summary.MATCH, 1);

  const withCustom = compare.compareTableCatalog(src, tgt, {
    tableProps: ['schemaName', 'displayName', 'isCustom'],
  });
  assert.equal(withCustom.summary.DIFFERENT, 1);
  assert.equal(withCustom.rows[0].differences[0].property, 'isCustom');
});

function column(logicalName, options) {
  return normalize.normalizeColumn(
    { logicalName, attributeType: 'Picklist', options },
    { depth: 'full' },
  );
}

test('OptionSet depth basic ignores description/color, full reports them', () => {
  const src = column('status', [
    { value: 1, label: '启用', description: '启用状态', color: '#00ff00', state: 0 },
    { value: 2, label: '停用', description: '停用状态', color: '#ff0000', state: 0 },
  ]);
  const tgt = column('status', [
    { value: 1, label: '启用', description: '已启用', color: '#008800', state: 0 },
    { value: 2, label: '停用', description: '停用状态', color: '#ff0000', state: 0 },
  ]);

  const basic = compare.compareColumns([src], [tgt], {
    whitelist: ['options'], optionsCompareDepth: 'basic',
  });
  assert.equal(basic.summary.MATCH, 1, 'basic depth must not see description/color');

  const full = compare.compareColumns([src], [tgt], {
    whitelist: ['options'], optionsCompareDepth: 'full',
  });
  assert.equal(full.summary.DIFFERENT, 1);
  assert.equal(full.rows[0].differences[0].property, 'options');
});

test('placeholder detection names the exact field to fill', () => {
  const cfg = config.normalizeConfig({
    auth: { clientId: '22222222-2222-2222-2222-222222222222', tenantId: '11111111-1111-1111-1111-111111111111' },
    environments: {
      source: { environmentUrl: 'https://orgb11111111.crm.dynamics.com', tenantId: '11111111-1111-1111-1111-111111111111' },
      target: { environmentUrl: 'https://orgXXXXXXXX.crm.dynamics.com', tenantId: '11111111-1111-1111-1111-111111111111' },
    },
  });

  const issues = config.detectPlaceholders(cfg);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].field, 'environments.target.environmentUrl');
  assert.match(issues[0].value, /XXXX/);
});

test('placeholder detection accepts real GUIDs and org URLs', () => {
  const cfg = config.normalizeConfig({
    auth: { clientId: '22222222-2222-2222-2222-222222222222', tenantId: '11111111-1111-1111-1111-111111111111' },
    environments: {
      source: { environmentUrl: 'https://orgb11111111.crm.dynamics.com', tenantId: '11111111-1111-1111-1111-111111111111' },
      target: { environmentUrl: 'https://orgb11111111.crm.dynamics.com', tenantId: '11111111-1111-1111-1111-111111111111' },
    },
  });
  assert.deepEqual(config.detectPlaceholders(cfg), []);
});

test('mapLimit preserves order and respects the concurrency cap', async () => {
  let active = 0;
  let peak = 0;
  const items = Array.from({ length: 20 }, (_, i) => i);

  const out = await compare.mapLimit(items, 4, async (i) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 2));
    active -= 1;
    return i * 2;
  });

  assert.deepEqual(out, items.map((i) => i * 2));
  assert.ok(peak <= 4, `peak concurrency was ${peak}`);
  assert.ok(peak > 1, 'tasks should actually run concurrently');
});

test('classify() honours an explicit kind instead of guessing from the message', () => {
  const errors = require('../src/errors');
  const e = new Error('配置里仍有占位符，未执行对比：environments.target.environmentUrl');
  e.kind = 'bad_request';
  e.hint = '请填写真实环境地址';
  assert.equal(errors.classify(e), 'bad_request');
  assert.match(errors.describe(e), /请填写真实环境地址/);
});
