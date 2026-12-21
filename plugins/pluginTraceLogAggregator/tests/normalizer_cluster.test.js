'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { normalizeException, exceptionSignature, normalizeText } = require('../src/normalizer');
const { clusterExceptions, sortClustersByRecent } = require('../src/cluster');
const { toTraceRecord, toTraceRecords } = require('../src/records');

const STACK_A = `System.NullReferenceException: Object reference not set to an instance of an object.
   at Contoso.Plugins.AccountPostCreate.Execute(IServiceProvider serviceProvider) in C:\\src\\Contoso\\AccountPostCreate.cs:line 42
   at Microsoft.Crm.Sdk.ExecutePlugin(IServiceProvider serviceProvider)
   at System.RuntimeMethodHandle.InvokeMethod(Object target, Object[] arguments)`;

const STACK_B = `System.NullReferenceException: Object reference not set to an instance of an object.
   at Contoso.Plugins.AccountPostCreate.Execute(IServiceProvider serviceProvider) in D:\\build\\agent\\Contoso\\AccountPostCreate.cs:line 87
   at Microsoft.Crm.Sdk.ExecutePlugin(IServiceProvider serviceProvider)`;

const STACK_C = `System.NullReferenceException: Object reference not set to an instance of an object.
   at Contoso.Plugins.AccountPostCreate.Execute(IServiceProvider serviceProvider) in C:\\src\\Contoso\\AccountPostCreate.cs:line 42
   at Microsoft.Crm.Sdk.ExecutePlugin(IServiceProvider serviceProvider)`;

const STACK_OTHER = `System.InvalidOperationException: Record 123e4567-e89b-12d3-a456-426614174000 not found at https://org.crm.dynamics.com/api/data/v9.2/accounts(12345678-1234-1234-1234-123456789012)
   at Contoso.Plugins.OrderValidate.Run(IServiceProvider serviceProvider) in C:\\src\\Contoso\\OrderValidate.cs:line 10
   at System.RuntimeMethodHandle.InvokeMethod(Object target, Object[] arguments)`;

function rec(overrides) {
  return toTraceRecord({
    plugintracelogid: '00000000-0000-0000-0000-000000000001',
    createdon: '2026-12-20T10:00:00Z',
    typename: 'Contoso.Plugins.AccountPostCreate',
    messagename: 'Create',
    primaryentity: 'account',
    depth: 1,
    performanceexecutionduration: 100,
    exceptiondetails: STACK_A,
    correlationid: '11111111-1111-1111-1111-111111111111',
    ...(overrides || {}),
  });
}

test('normalizeText 替换 GUID / URL / 时间 / 数字 / 十六进制', () => {
  const input = 'Record 123e4567-e89b-12d3-a456-426614174000 failed at https://x.crm.dynamics.com/api/data/v9.2/accounts?$top=5 on 2026-12-20T10:00:00Z at line 42 code 0x1A2B3C';
  const out = normalizeText(input);
  assert.ok(!/123e4567-e89b-12d3-a456-426614174000/.test(out));
  assert.ok(!/https:\/\/x\.crm\.dynamics\.com/.test(out));
  assert.ok(out.includes('GUID'));
  assert.ok(out.includes('URL'));
  assert.ok(out.includes('TIMESTAMP'));
  assert.ok(out.includes('HEX'));
  assert.ok(!/\b42\b/.test(out));
});

test('normalizeException 提取异常类型标题与首个非框架栈帧', () => {
  const norm = normalizeException(STACK_A);
  assert.equal(norm.title, 'System.NullReferenceException');
  assert.equal(norm.normalizedTitle, 'System.NullReferenceException');
  assert.match(norm.message, /Object reference not set/);
  assert.match(norm.topFrame, /Contoso\.Plugins\.AccountPostCreate\.Execute/);
  assert.ok(!/Microsoft\.Crm|System\.Runtime/.test(norm.topFrame), 'topFrame 不应取框架帧');
  assert.ok(norm.frames.length >= 3);
  assert.equal(norm.frames[0].isFramework, false);
  assert.equal(norm.frames[1].isFramework, true);
});

test('不同行号/路径/记录 ID/时间的同类异常归一到同一签名', () => {
  const sigA = exceptionSignature(STACK_A);
  const sigB = exceptionSignature(STACK_B);
  const sigC = exceptionSignature(STACK_C);
  assert.equal(sigA, sigB);
  assert.equal(sigA, sigC);
  const sigOther = exceptionSignature(STACK_OTHER);
  assert.notEqual(sigA, sigOther);
  // 不同实例的 GUID 不影响签名
  const stackOther2 = STACK_OTHER.replace(/123e4567-e89b-12d3-a456-426614174000/g, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  assert.equal(signatureOf(stackOther2), sigOther);

  function signatureOf(text) {
    return exceptionSignature(text);
  }
});

test('clusterExceptions 合并同签名异常并统计次数/首末时间/实体/消息/代表样本', () => {
  const records = [
    rec({ plugintracelogid: 'id-1', createdon: '2026-12-20T10:00:00Z', exceptiondetails: STACK_B, depth: 1 }),
    rec({ plugintracelogid: 'id-2', createdon: '2026-12-20T11:00:00Z', exceptiondetails: STACK_A, depth: 2 }),
    rec({ plugintracelogid: 'id-3', createdon: '2026-12-20T12:00:00Z', exceptiondetails: STACK_C, primaryentity: 'contact' }),
    rec({ plugintracelogid: 'id-4', createdon: '2026-12-20T13:00:00Z', typename: 'Contoso.Plugins.OrderValidate', exceptiondetails: STACK_OTHER, messagename: 'Update', primaryentity: 'salesorder' }),
    rec({ plugintracelogid: 'id-5', createdon: '2026-12-20T14:00:00Z', exceptiondetails: '' }),
  ];
  const clusters = clusterExceptions(records);
  assert.equal(clusters.length, 2);
  assert.equal(clusters[0].count, 3);
  assert.equal(clusters[0].firstSeen, '2026-12-20T10:00:00.000Z');
  assert.equal(clusters[0].lastSeen, '2026-12-20T12:00:00.000Z');
  assert.deepEqual(clusters[0].entities, ['account', 'contact']);
  assert.deepEqual(clusters[0].messages, ['Create']);
  // 代表样本取最新一条，且保留完整异常堆栈
  assert.equal(clusters[0].sampleId, 'id-3');
  assert.equal(clusters[0].sample.exceptiondetails, STACK_C);
  assert.equal(clusters[1].count, 1);
  // members 时间倒序
  assert.deepEqual(clusters[0].members.map((m) => m.plugintracelogid), ['id-3', 'id-2', 'id-1']);
});

test('clusterExceptions 忽略无异常记录，sortClustersByRecent 按最近出现排序', () => {
  const records = [
    rec({ plugintracelogid: 'a', createdon: '2026-12-20T10:00:00Z', exceptiondetails: STACK_A }),
    rec({ plugintracelogid: 'b', createdon: '2026-12-20T12:00:00Z', exceptiondetails: STACK_C }),
    rec({ plugintracelogid: 'c', createdon: '2026-12-20T15:00:00Z', typename: 'Contoso.Plugins.OrderValidate', exceptiondetails: STACK_OTHER }),
  ];
  const clusters = clusterExceptions(records);
  assert.equal(clusters.length, 2);
  assert.equal(clusters[0].count, 2);
  const recent = sortClustersByRecent(clusters);
  assert.equal(recent[0].count, 1);
  assert.equal(recent[0].lastSeen, '2026-12-20T15:00:00.000Z');
});

test('toTraceRecord 支持 FormattedValue 注解与静态映射兜底', () => {
  const withAnnotation = toTraceRecord({
    plugintracelogid: 'x',
    operationtype: 1,
    mode: 0,
    'operationtype@OData.Community.Display.V1.FormattedValue': 'Create (Formatted)',
    'mode@OData.Community.Display.V1.FormattedValue': 'Synchronous (Formatted)',
  });
  assert.equal(withAnnotation.operationTypeLabel, 'Create (Formatted)');
  assert.equal(withAnnotation.modeLabel, 'Synchronous (Formatted)');

  const fallback = toTraceRecord({ plugintracelogid: 'y', operationtype: 2, mode: 1 });
  assert.equal(fallback.operationTypeLabel, '工作流活动 (Workflow Activity)');
  assert.equal(fallback.modeLabel, '异步 (Asynchronous)');

  const fallbackPlugin = toTraceRecord({ plugintracelogid: 'z', operationtype: 1, mode: 0 });
  assert.equal(fallbackPlugin.operationTypeLabel, '插件 (Plug-in)');
  assert.equal(fallbackPlugin.modeLabel, '同步 (Synchronous)');

  assert.equal(toTraceRecords(null).length, 0);
  assert.equal(toTraceRecords([null, 'x', 1, {}]).length, 1);
});

test('normalizeException 支持中文 .NET 堆栈且不误伤 System 开头的业务命名空间', () => {
  const zhStack = `System.InvalidOperationException: 订单金额无效
   在 SystemIntegration.Plugins.OrderCheck.Execute(IServiceProvider sp) 位置 C:\\src\\OrderCheck.cs:行号 55
   在 Microsoft.Crm.Sdk.ExecutePlugin(IServiceProvider sp)`;
  const norm = normalizeException(zhStack);
  assert.equal(norm.frames.length, 2);
  assert.equal(norm.frames[0].isFramework, false);
  assert.equal(norm.frames[1].isFramework, true);
  assert.equal(norm.topFrame, 'SystemIntegration.Plugins.OrderCheck.Execute');
});

test('clusterExceptions 对无栈帧但消息不同的业务异常分开聚类', () => {
  const records = [
    rec({ plugintracelogid: 'm1', exceptiondetails: 'Microsoft.Xrm.Sdk.InvalidPluginExecutionException: Credit limit exceeded' }),
    rec({ plugintracelogid: 'm2', exceptiondetails: 'Microsoft.Xrm.Sdk.InvalidPluginExecutionException: Missing required field AccountNumber' }),
  ];
  const clusters = clusterExceptions(records);
  assert.equal(clusters.length, 2);
});

test('buildTimelineFromRecords 兼容带花括号与不带花括号的 CorrelationId', () => {
  const { buildTimelineFromRecords } = require('../src/aggregator');
  const records = [
    rec({ plugintracelogid: 'b1', createdon: '2026-12-20T10:00:00Z', correlationid: '{11111111-1111-1111-1111-111111111111}' }),
    rec({ plugintracelogid: 'b2', createdon: '2026-12-20T10:05:00Z', correlationid: '11111111-1111-1111-1111-111111111111' }),
  ];
  const tl = buildTimelineFromRecords(records, '11111111-1111-1111-1111-111111111111');
  assert.equal(tl.length, 2);
  assert.deepEqual(tl.map((r) => r.plugintracelogid), ['b1', 'b2']);
});
