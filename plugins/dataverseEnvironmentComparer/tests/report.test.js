'use strict';

/**
 * report.test.js — the report must carry counts, object/source/target/type per
 * difference, and never leak credentials.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildReportData,
  renderMarkdown,
  renderHtml,
  formatValue,
  redact,
  propertyLabel,
} = require('../src/report');

function sampleResult() {
  return {
    status: 'PARTIAL',
    startedAt: '2026-11-13T02:00:00.000Z',
    finishedAt: '2026-11-13T02:00:12.000Z',
    durationMs: 12000,
    environments: {
      source: {
        key: 'source', name: 'DEV', environmentUrl: 'https://dev.crm.dynamics.com',
        tenantId: 'tenant-1', mcpEndpoint: 'https://dev.crm.dynamics.com/api/mcp',
        catalogStatus: 'OK', catalogReason: null, tableCount: 2,
      },
      target: {
        key: 'target', name: 'UAT', environmentUrl: 'https://uat.crm.dynamics.com',
        tenantId: 'tenant-1', mcpEndpoint: 'https://uat.crm.dynamics.com/api/mcp',
        catalogStatus: 'OK', catalogReason: null, tableCount: 2,
      },
    },
    kindLabels: {
      ONLY_SOURCE: '仅源环境有', ONLY_TARGET: '仅目标环境有', DIFFERENT: '定义不同',
      MATCH: '一致', UNSUPPORTED: '未检查 / 无法读取',
    },
    summary: {
      tables: { ONLY_SOURCE: 1, ONLY_TARGET: 0, DIFFERENT: 1, MATCH: 1, UNSUPPORTED: 0, total: 3, changed: 2, identical: false },
      attributes: { ONLY_SOURCE: 1, ONLY_TARGET: 0, DIFFERENT: 2, MATCH: 1, UNSUPPORTED: 1, total: 5, changed: 3, identical: false },
      totals: { ONLY_SOURCE: 2, ONLY_TARGET: 0, DIFFERENT: 3, MATCH: 2, UNSUPPORTED: 1 },
    },
    tables: [
      {
        logicalName: 'new_src_only', displayName: '源独有表', status: 'ONLY_SOURCE',
        reason: null, attributeStatus: 'SKIPPED', attributeReason: '目标环境无此表，字段无需对比',
        attributeCount: 0, attributeChanged: 0, attributeUnsupported: 0, differences: [],
      },
      {
        logicalName: 'new_diff', displayName: '差异表', status: 'DIFFERENT',
        reason: null, attributeStatus: 'OK', attributeReason: null,
        attributeCount: 4, attributeChanged: 2, attributeUnsupported: 0,
        differences: [{ property: 'schemaName', source: 'new_SchemaA', target: 'new_SchemaB' }],
      },
      {
        logicalName: 'account', displayName: 'Account', status: 'MATCH',
        reason: null, attributeStatus: 'UNSUPPORTED', attributeReason: 'MCP 调用超时',
        attributeCount: 1, attributeChanged: 0, attributeUnsupported: 1, differences: [],
      },
    ],
    attributes: [
      {
        table: 'new_diff', logicalName: 'new_amount', displayName: '金额', status: 'DIFFERENT',
        reason: null,
        differences: [
          { property: 'maxLength', source: 100, target: 200 },
          { property: 'options', source: [{ value: 1, label: 'Active' }], target: [{ value: 1, label: 'Archived' }] },
        ],
      },
      {
        table: 'new_diff', logicalName: 'new_only', displayName: '仅源字段', status: 'ONLY_SOURCE',
        reason: null, differences: [],
      },
      {
        table: 'new_diff', logicalName: 'new_same', displayName: '一致字段', status: 'MATCH',
        reason: null, differences: [],
      },
      {
        table: 'account', logicalName: null, displayName: null, status: 'UNSUPPORTED',
        reason: '源环境字段元数据不可读（ERROR）: MCP 调用超时', differences: [],
      },
    ],
    unsupported: [
      { scope: 'table-attributes', object: 'account', kind: 'UNSUPPORTED', reason: '源环境字段元数据不可读（ERROR）: MCP 调用超时' },
    ],
  };
}

test('buildReportData 保留汇总计数与差异三要素', () => {
  const data = buildReportData(sampleResult(), { version: '0.1.0', generatedAt: '2026-11-13T02:00:30.000Z' });
  assert.equal(data.status, 'PARTIAL');
  assert.equal(data.counts.totals.DIFFERENT, 3);
  assert.equal(data.counts.tables.ONLY_SOURCE, 1);

  const attr = data.attributes.find((a) => a.logicalName === 'new_amount');
  assert.equal(attr.differences.length, 2);
  assert.equal(attr.differences[0].label, '最大长度');
  assert.equal(attr.differences[0].source, '100');
  assert.equal(attr.differences[0].target, '200');
  assert.match(attr.differences[1].source, /1=Active/);
  assert.match(attr.differences[1].target, /1=Archived/);

  const t = data.tables.find((x) => x.logicalName === 'new_diff');
  assert.equal(t.differences[0].label, '架构名');
});

test('Markdown 报告包含汇总表、差异行与 UNSUPPORTED 原因', () => {
  const data = buildReportData(sampleResult(), {});
  const md = renderMarkdown(data);

  assert.match(md, /# Dataverse 环境元数据对比报告/);
  assert.match(md, /\| 仅源环境有 \(`ONLY_SOURCE`\) \| 1 \| 1 \| 2 \|/);
  assert.match(md, /new_src_only/);
  assert.match(md, /new_diff/);
  assert.match(md, /最大长度/);
  assert.match(md, /1=Active/);
  assert.match(md, /## 未检查 \/ 无法读取（UNSUPPORTED）/);
  assert.match(md, /MCP 调用超时/);
  assert.match(md, /只读对比/);
});

test('HTML 报告包含计数卡片、筛选控件与原因', () => {
  const data = buildReportData(sampleResult(), {});
  const html = renderHtml(data);

  assert.match(html, /<!DOCTYPE html>/);
  assert.match(html, /card-num/);
  assert.match(html, /data-filter="ONLY_SOURCE"/);
  assert.match(html, /data-scope="attribute"/);
  assert.match(html, /data-kind="DIFFERENT"/);
  assert.match(html, /MCP 调用超时/);
  assert.match(html, /dev\.crm\.dynamics\.com/);
  assert.match(html, /不代表<\/b>两侧一致|不代表「两边一样」/);
});

test('报告不含令牌/密钥，含敏感字样的错误信息被脱敏', () => {
  const result = sampleResult();
  result.unsupported.push({
    scope: 'catalogue', object: '(表目录)', kind: 'UNSUPPORTED',
    reason: 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payloadpart.sigpart client_secret=abc123',
  });
  const data = buildReportData(result, {});
  const md = renderMarkdown(data);
  const html = renderHtml(data);

  for (const out of [md, html]) {
    assert.equal(/eyJhbGciOiJIUzI1NiJ9/.test(out), false);
    assert.equal(/abc123/.test(out), false);
    assert.match(out, /Bearer \*\*\*|\*\*\*jwt\*\*\*|client_secret=\*\*\*/);
  }
});

test('HTML 转义对象名中的尖括号，避免破坏结构', () => {
  const result = sampleResult();
  result.attributes[0].logicalName = '<script>alert(1)</script>';
  const html = renderHtml(buildReportData(result, {}));
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.match(html, /&lt;script&gt;/);
});

test('formatValue 处理空值 / 布尔 / OptionSet / 集合', () => {
  assert.equal(formatValue(null), '(未设置)');
  assert.equal(formatValue(''), '(空)');
  assert.equal(formatValue(true), '是');
  assert.equal(formatValue(false), '否');
  assert.equal(formatValue([]), '(空集合)');
  assert.equal(formatValue([{ value: 1, label: null }]), '1=(无显示名)');
  assert.equal(formatValue(['account', 'contact']), 'account, contact');
});

test('propertyLabel 未知属性回退原始键名', () => {
  assert.equal(propertyLabel('maxLength'), '最大长度');
  assert.equal(propertyLabel('unknownProp'), 'unknownProp');
});

test('redact 只替换凭据，不动普通文本', () => {
  assert.equal(redact('plain text'), 'plain text');
  assert.equal(redact(null), null);
  assert.match(redact('password=hunter2'), /password=\*\*\*/);
});
