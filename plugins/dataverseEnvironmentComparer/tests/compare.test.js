'use strict';

/**
 * compare.test.js — the five difference kinds, plus the one rule that matters
 * most: unreadable must never be reported as equal.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  KINDS,
  compareColumns,
  compareTableCatalog,
  compareTableAttributes,
  compareEnvironments,
  summarize,
} = require('../src/compare');
const normalize = require('../src/normalize');

const WHITELIST = ['attributeType', 'requiredLevel', 'maxLength', 'options', 'isCustomAttribute'];

function col(logicalName, overrides = {}) {
  return normalize.normalizeColumn({ logicalName, schemaName: logicalName, ...overrides });
}

function cfg(overrides = {}) {
  return {
    compare: {
      attributeWhitelist: WHITELIST,
      ignoreAttributes: ['createdon', 'modifiedon', 'statecode', 'statuscode'],
      tables: { include: [], exclude: [], maxTables: 300 },
      maxAttributesPerTable: 500,
      timeoutMs: 1000,
      optionsCompare: true,
      ...overrides,
    },
    environments: {
      source: {
        key: 'source', name: 'Source', environmentUrl: 'https://src.crm.dynamics.com',
        tenantId: 't1', mcpEndpoint: 'https://src.crm.dynamics.com/api/mcp',
      },
      target: {
        key: 'target', name: 'Target', environmentUrl: 'https://tgt.crm.dynamics.com',
        tenantId: 't1', mcpEndpoint: 'https://tgt.crm.dynamics.com/api/mcp',
      },
    },
  };
}

/** Minimal stand-in for MetadataReader. */
function reader({ tables = null, tableMap = {}, failTables = null, failTable = null } = {}) {
  return {
    async readTables() {
      if (failTables) return { env: 'x', status: 'ERROR', tables: [], reason: failTables };
      return { env: 'x', status: 'OK', tables: tables || [], reason: null };
    },
    async readTable(name) {
      if (failTable) return { env: 'x', table: name, status: 'ERROR', columns: [], reason: failTable };
      const list = tableMap[String(name).toLowerCase()];
      if (!list) return { env: 'x', table: name, status: 'ERROR', columns: [], reason: '表不存在' };
      return { env: 'x', table: name, status: 'OK', columns: list, reason: null };
    },
  };
}

test('compareColumns 覆盖五种差异类型', () => {
  const src = [
    col('name', { attributeType: 'String', maxLength: 100 }),
    col('onlysrc', { attributeType: 'String' }),
    col('differs', { attributeType: 'String', maxLength: 50 }),
    col('same', { attributeType: 'Integer' }),
  ];
  const tgt = [
    col('name', { attributeType: 'String', maxLength: 200 }),
    col('onlytgt', { attributeType: 'String' }),
    col('differs', { attributeType: 'String', maxLength: 50 }),
    col('same', { attributeType: 'Integer' }),
  ];
  const { rows, summary } = compareColumns(src, tgt, { whitelist: WHITELIST, ignore: new Set() });

  const byName = Object.fromEntries(rows.map((r) => [r.logicalName, r.status]));
  assert.equal(byName.name, 'DIFFERENT');
  assert.equal(byName.onlysrc, 'ONLY_SOURCE');
  assert.equal(byName.onlytgt, 'ONLY_TARGET');
  assert.equal(byName.differs, 'MATCH');
  assert.equal(byName.same, 'MATCH');

  assert.equal(summary.DIFFERENT, 1);
  assert.equal(summary.ONLY_SOURCE, 1);
  assert.equal(summary.ONLY_TARGET, 1);
  assert.equal(summary.MATCH, 2);
  assert.equal(summary.UNSUPPORTED, 0);

  const nameDiff = rows.find((r) => r.logicalName === 'name').differences;
  assert.equal(nameDiff.length, 1);
  assert.equal(nameDiff[0].property, 'maxLength');
  assert.equal(nameDiff[0].source, 100);
  assert.equal(nameDiff[0].target, 200);
});

test('compareColumns 忽略噪声字段，不产生差异', () => {
  const src = [col('name', { attributeType: 'String' }), col('createdon', { attributeType: 'DateTime' })];
  const tgt = [col('name', { attributeType: 'String' })];
  const ignore = normalize.noiseSet(['createdon', 'modifiedon']);
  const { rows, summary } = compareColumns(src, tgt, { whitelist: WHITELIST, ignore });

  assert.equal(rows.some((r) => r.logicalName === 'createdon'), false);
  assert.equal(summary.ONLY_SOURCE, 0);
  assert.equal(summary.MATCH, 1);
});

test('compareColumns 只比较白名单属性，白名单外的变化不算差异', () => {
  const src = [col('name', { attributeType: 'String', displayName: '名称 A' })];
  const tgt = [col('name', { attributeType: 'String', displayName: '名称 B' })];
  const { rows, summary } = compareColumns(src, tgt, { whitelist: ['attributeType'], ignore: new Set() });

  assert.equal(summary.MATCH, 1);
  assert.equal(rows[0].differences.length, 0);
  // 展示字段仍然带出来，方便人工核对
  assert.equal(rows[0].displayName, '名称 A');
});

test('compareColumns OptionSet 值差异被识别，并带出两侧取值', () => {
  const src = [col('status', { attributeType: 'Picklist', options: [{ value: 1, label: 'Active' }, { value: 2, label: 'Inactive' }] })];
  const tgt = [col('status', { attributeType: 'Picklist', options: [{ value: 1, label: 'Active' }, { value: 2, label: 'Archived' }] })];
  const { rows } = compareColumns(src, tgt, { whitelist: WHITELIST, ignore: new Set() });

  assert.equal(rows[0].status, 'DIFFERENT');
  const diff = rows[0].differences.find((d) => d.property === 'options');
  assert.ok(diff);
  assert.deepEqual(diff.source.map((o) => o.label), ['Active', 'Inactive']);
  assert.deepEqual(diff.target.map((o) => o.label), ['Active', 'Archived']);
});

test('optionsCompare=false 时不比较 OptionSet', () => {
  const src = [col('status', { attributeType: 'Picklist', options: [{ value: 1, label: 'A' }] })];
  const tgt = [col('status', { attributeType: 'Picklist', options: [{ value: 1, label: 'B' }] })];
  const { summary } = compareColumns(src, tgt, { whitelist: WHITELIST, ignore: new Set(), optionsCompare: false });
  assert.equal(summary.MATCH, 1);
});

test('compareColumns 字段数超上限时输出 UNSUPPORTED，而不是截断后假一致', () => {
  const src = Array.from({ length: 5 }, (_, i) => col(`c${i}`));
  const tgt = Array.from({ length: 3 }, (_, i) => col(`c${i}`));
  const { rows, summary } = compareColumns(src, tgt, { whitelist: WHITELIST, ignore: new Set(), maxAttributes: 4 });

  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'UNSUPPORTED');
  assert.match(rows[0].reason, /超过上限/);
  assert.equal(summary.MATCH, 0);
  assert.equal(summary.UNSUPPORTED, 1);
});

test('表目录两侧正常：表存在性 + 表级属性差异', () => {
  const srcRead = {
    status: 'OK',
    tables: [
      normalize.normalizeTable({ logicalName: 'account', schemaName: 'Account', displayName: 'Account' }),
      normalize.normalizeTable({ logicalName: 'new_only_src', schemaName: 'new_OnlySrc' }),
      normalize.normalizeTable({ logicalName: 'new_schema_diff', schemaName: 'new_SchemaA' }),
    ],
    reason: null,
  };
  const tgtRead = {
    status: 'OK',
    tables: [
      normalize.normalizeTable({ logicalName: 'account', schemaName: 'Account', displayName: 'Account' }),
      normalize.normalizeTable({ logicalName: 'new_only_tgt', schemaName: 'new_OnlyTgt' }),
      normalize.normalizeTable({ logicalName: 'new_schema_diff', schemaName: 'new_SchemaB' }),
    ],
    reason: null,
  };
  const { rows, summary, status } = compareTableCatalog(srcRead, tgtRead, {
    tableProps: ['schemaName', 'displayName'],
    tableWhitelist: ['displayName', 'schemaName'],
  });

  assert.equal(status, 'OK');
  const byName = Object.fromEntries(rows.map((r) => [r.logicalName, r]));
  assert.equal(byName.account.status, 'MATCH');
  assert.equal(byName.new_only_src.status, 'ONLY_SOURCE');
  assert.equal(byName.new_only_tgt.status, 'ONLY_TARGET');
  assert.equal(byName.new_schema_diff.status, 'DIFFERENT');
  assert.equal(byName.new_schema_diff.differences[0].property, 'schemaName');
  assert.equal(summary.ONLY_SOURCE, 1);
  assert.equal(summary.ONLY_TARGET, 1);
  assert.equal(summary.DIFFERENT, 1);
  assert.equal(summary.MATCH, 1);
});

test('一侧表目录不可读：所有表标记 UNSUPPORTED，绝不出现 MATCH', () => {
  const srcRead = {
    status: 'OK',
    tables: [normalize.normalizeTable({ logicalName: 'account' })],
    reason: null,
  };
  const tgtRead = { status: 'ERROR', tables: [], reason: '401 Unauthorized' };
  const { rows, summary, status, unsupported } = compareTableCatalog(srcRead, tgtRead, {});

  assert.equal(status, 'UNSUPPORTED');
  assert.equal(summary.MATCH, 0);
  assert.equal(summary.UNSUPPORTED, 1);
  assert.equal(rows[0].status, 'UNSUPPORTED');
  assert.match(rows[0].reason, /目标环境表目录不可读/);
  assert.equal(unsupported.length, 1);
});

test('两侧表目录都不可读：产出一条 UNSUPPORTED 行而不是空报告', () => {
  const { rows, summary } = compareTableCatalog(
    { status: 'UNSUPPORTED', tables: [], reason: 'MCP 未提供「列出表」能力' },
    { status: 'ERROR', tables: [], reason: 'network down' },
    {},
  );
  assert.equal(summary.UNSUPPORTED, 1);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].logicalName, null);
  assert.match(rows[0].reason, /源环境表目录不可读[\s\S]*目标环境表目录不可读/);
});

test('compareTableAttributes 一侧读取失败 → 整表 UNSUPPORTED 并保留原因', () => {
  const res = compareTableAttributes(
    { status: 'ERROR', columns: [], reason: '权限不足' },
    { status: 'OK', columns: [col('name')], reason: null },
    'account',
    { whitelist: WHITELIST, ignore: new Set() },
  );
  assert.equal(res.status, 'UNSUPPORTED');
  assert.match(res.reason, /源环境字段元数据不可读/);
  assert.equal(res.summary.MATCH, 0);
  assert.equal(res.rows[0].status, 'UNSUPPORTED');
});

test('compareEnvironments 汇总两侧环境与计数', async () => {
  const tables = (list) => list.map((t) => normalize.normalizeTable({ logicalName: t }));
  const readers = {
    source: reader({
      tables: tables(['account', 'contact', 'new_src']),
      tableMap: {
        account: [col('name', { attributeType: 'String', maxLength: 100 })],
        contact: [col('email', { attributeType: 'String', maxLength: 100 })],
      },
    }),
    target: reader({
      tables: tables(['account', 'contact']),
      tableMap: {
        account: [col('name', { attributeType: 'String', maxLength: 200 })],
        contact: [col('email', { attributeType: 'String', maxLength: 100 })],
      },
    }),
  };
  const result = await compareEnvironments({ cfg: cfg(), readers });

  // status 反映的是「对比是否完整可靠」，不是「有没有差异」：
  // 两侧都读到了 → OK，即差异是真实结论。
  assert.equal(result.status, 'OK');
  assert.equal(result.environments.source.environmentUrl, 'https://src.crm.dynamics.com');
  assert.equal(result.environments.source.tableCount, 3);
  assert.equal(result.environments.target.tableCount, 2);
  assert.equal(result.summary.tables.ONLY_SOURCE, 1);
  assert.equal(result.summary.attributes.DIFFERENT, 1);
  assert.equal(result.summary.attributes.MATCH, 1);
  assert.equal(result.summary.totals.DIFFERENT, 1);
  assert.ok(result.summary.totals.ONLY_SOURCE >= 1);
  assert.equal(KINDS.length, 5);
});

test('compareEnvironments 目录不可读时整体 UNSUPPORTED 且不含 MATCH', async () => {
  const readers = {
    source: reader({ failTables: '401' }),
    target: reader({ failTables: '403' }),
  };
  const result = await compareEnvironments({ cfg: cfg(), readers });
  assert.equal(result.status, 'UNSUPPORTED');
  assert.equal(result.summary.tables.MATCH, 0);
  assert.equal(result.summary.tables.UNSUPPORTED, 1);
  assert.match(result.environments.source.catalogReason, /401/);
});

test('compareEnvironments 支持用 tables 参数收窄范围', async () => {
  const tables = ['account', 'contact', 'lead'].map((t) => normalize.normalizeTable({ logicalName: t }));
  const readers = {
    source: reader({ tables, tableMap: { contact: [col('email')] } }),
    target: reader({ tables, tableMap: { contact: [col('email')] } }),
  };
  const result = await compareEnvironments({ cfg: cfg(), readers, tables: ['contact'] });
  assert.equal(result.tables.length, 1);
  assert.equal(result.tables[0].logicalName, 'contact');
  assert.equal(result.summary.tables.MATCH, 1);
});

test('compareEnvironments 部分表字段读失败 → PARTIAL，且该表不出现 MATCH', async () => {
  const tables = ['account', 'contact'].map((t) => normalize.normalizeTable({ logicalName: t }));
  const okReader = () => ({
    async readTables() { return { status: 'OK', tables, reason: null }; },
    async readTable(name) {
      return { status: 'OK', table: name, columns: [col('name', { attributeType: 'String' })], reason: null };
    },
  });
  const flakyReader = () => ({
    async readTables() { return { status: 'OK', tables, reason: null }; },
    async readTable(name) {
      if (String(name).toLowerCase() === 'contact') {
        return { status: 'ERROR', table: name, columns: [], reason: 'MCP 调用超时' };
      }
      return { status: 'OK', table: name, columns: [col('name', { attributeType: 'String' })], reason: null };
    },
  });

  const result = await compareEnvironments({
    cfg: cfg(),
    readers: { source: okReader(), target: flakyReader() },
  });

  assert.equal(result.status, 'PARTIAL');
  const contact = result.tables.find((t) => t.logicalName === 'contact');
  assert.equal(contact.status, 'MATCH');           // 表本身两侧都存在
  assert.equal(contact.attributeStatus, 'UNSUPPORTED'); // 但字段未检查
  assert.ok(result.unsupported.some((u) => u.scope === 'table-attributes' && u.object === 'contact'));
  const contactAttrs = result.attributes.filter((a) => a.table === 'contact');
  assert.equal(contactAttrs.length, 1);
  assert.equal(contactAttrs[0].status, 'UNSUPPORTED');
  assert.match(contactAttrs[0].reason, /MCP 调用超时/);
});

test('summarize 在存在 UNSUPPORTED 时不算 identical', () => {
  const s = summarize({ ONLY_SOURCE: 0, ONLY_TARGET: 0, DIFFERENT: 0, MATCH: 3, UNSUPPORTED: 1 });
  assert.equal(s.identical, false);
  assert.equal(s.changed, 0);
  assert.equal(s.total, 4);
});
