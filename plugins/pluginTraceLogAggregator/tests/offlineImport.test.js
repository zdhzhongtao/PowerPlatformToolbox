'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const offline = require('../src/offlineImport');
const aggregator = require('../src/aggregator');
const { parseCsvRows } = offline;

test('parseCsvRows 支持引号、转义引号、嵌入逗号与换行、BOM、CRLF', () => {
  const csv = '\uFEFFa,b,c\r\n1,"x,y","he said ""hi"""\r\n2,"line1\nline2",z\r\n';
  const rows = parseCsvRows(csv);
  assert.deepEqual(rows, [
    ['a', 'b', 'c'],
    ['1', 'x,y', 'he said "hi"'],
    ['2', 'line1\nline2', 'z'],
  ]);
});

test('JSON 离线导入支持数组、{value:[...]} 与大小写/注解容错', () => {
  const arr = offline.parseOfflineContent(JSON.stringify([
    {
      PluginTraceLogId: 'id-1',
      CreatedOn: '2026-12-20T10:00:00Z',
      TypeName: 'Contoso.Plugin',
      MessageName: 'Create',
      PrimaryEntity: 'account',
      OperationType: 1,
      Mode: 0,
      Depth: '1',
      PerformanceExecutionDuration: '250',
      ExceptionDetails: 'System.Exception: boom\n   at Contoso.Plugin.Run()',
      CorrelationId: '{11111111-1111-1111-1111-111111111111}',
      MessageBlock: '{"x":1}',
    },
  ]), { format: 'json' });
  assert.equal(arr.format, 'json');
  assert.equal(arr.records.length, 1);
  const r = arr.records[0];
  assert.equal(r.plugintracelogid, 'id-1');
  assert.equal(r.typename, 'Contoso.Plugin');
  assert.equal(r.performanceexecutionduration, 250);
  assert.equal(r.depth, 1);
  assert.equal(r.operationtype, 1);
  assert.equal(r.operationTypeLabel, '插件 (Plug-in)');
  assert.equal(r.modeLabel, '同步 (Synchronous)');
  assert.equal(r.hasException, true);
  assert.equal(r.correlationid, '{11111111-1111-1111-1111-111111111111}');

  const wrapped = offline.parseOfflineContent(JSON.stringify({
    value: [{
      plugintracelogid: 'id-2',
      operationtype: 1,
      'operationtype@OData.Community.Display.V1.FormattedValue': 'Create (注解)',
      mode: 1,
      'mode@OData.Community.Display.V1.FormattedValue': 'Asynchronous (注解)',
    }],
  }), { format: 'auto', filename: 'export.json' });
  assert.equal(wrapped.records[0].operationTypeLabel, 'Create (注解)');
  assert.equal(wrapped.records[0].modeLabel, 'Asynchronous (注解)');

  // 本插件快照格式 { records: [...] }
  const snapshot = offline.parseOfflineContent(JSON.stringify({ records: [{ plugintracelogid: 'id-3' }] }), { format: 'auto' });
  assert.equal(snapshot.records[0].plugintracelogid, 'id-3');
});

test('CSV 离线导入与 JSON 结果一致（含多行堆栈与引号）', () => {
  const exception = 'System.NullReferenceException: Object 123e4567-e89b-12d3-a456-426614174000 missing\n   at Contoso.Plugin.Execute() in C:\\src\\P.cs:line 10';
  const jsonData = {
    plugintracelogid: 'id-csv',
    createdon: '2026-12-20T10:00:00Z',
    typename: 'Contoso.Plugin',
    messagename: 'Update',
    primaryentity: 'contact',
    operationtype: 2,
    mode: 1,
    depth: 2,
    performanceexecutionduration: 321,
    exceptiondetails: exception,
    correlationid: '22222222-2222-2222-2222-222222222222',
    messageblock: 'a,"b"\nc',
  };
  const csv = [
    'PluginTraceLogId,CreatedOn,TypeName,MessageName,PrimaryEntity,OperationType,Mode,Depth,PerformanceExecutionDuration,ExceptionDetails,CorrelationId,MessageBlock',
    `"${jsonData.plugintracelogid}","${jsonData.createdon}","${jsonData.typename}","${jsonData.messagename}","${jsonData.primaryentity}",${jsonData.operationtype},${jsonData.mode},${jsonData.depth},${jsonData.performanceexecutionduration},"${exception.replace(/"/g, '""')}","${jsonData.correlationid}","a,""b""\nc"`,
  ].join('\r\n');

  const fromJson = offline.parseOfflineContent(JSON.stringify({ value: [jsonData] }), { format: 'json' });
  const fromCsv = offline.parseOfflineContent(csv, { format: 'auto', filename: 'traces.csv' });
  assert.equal(fromCsv.format, 'csv');
  assert.equal(fromCsv.records.length, 1);
  const a = fromJson.records[0];
  const b = fromCsv.records[0];
  for (const key of ['plugintracelogid', 'createdon', 'typename', 'messagename', 'primaryentity', 'operationtype', 'mode', 'depth', 'performanceexecutionduration', 'exceptiondetails', 'correlationid', 'messageblock']) {
    assert.deepEqual(b[key], a[key], `字段 ${key} 应一致`);
  }
  assert.equal(b.operationTypeLabel, '工作流活动 (Workflow Activity)');
  assert.equal(b.modeLabel, '异步 (Asynchronous)');

  // 两种入口聚合结果一致
  const aggJson = aggregator.aggregate(fromJson.records, { source: 'offline' });
  const aggCsv = aggregator.aggregate(fromCsv.records, { source: 'offline' });
  assert.equal(aggJson.clusters.length, 1);
  assert.equal(aggCsv.clusters.length, 1);
  assert.equal(aggJson.clusters[0].count, aggCsv.clusters[0].count);
  assert.equal(aggJson.durationRanking[0].p95, aggCsv.durationRanking[0].p95);
});

test('离线导入非法内容返回中文 400 错误', () => {
  assert.throws(() => offline.parseOfflineContent('', {}), /为空/);
  assert.throws(() => offline.parseOfflineContent('{bad json', { format: 'json' }), /JSON 解析失败/);
  assert.throws(() => offline.parseOfflineContent('{"foo":1}', { format: 'json' }), /未找到 trace 记录/);
  assert.throws(() => offline.parseOfflineContent('a,b\n1,2', { format: 'csv' }), /可识别/);
  assert.throws(() => offline.parseOfflineContent('[]', { format: 'json' }), /没有有效/);
  assert.throws(() => offline.parseOfflineContent('', { format: 'csv' }), /为空/);
});

test('离线导入 CSV 表头支持显示名（空格/大小写差异）', () => {
  const csv = 'Created On,Type Name,Message Name,Primary Entity,Duration (ms),Exception Details\r\n'
    + '2026-12-20T10:00:00Z,Contoso.Plugin,Create,account,150,"System.Exception: x"';
  const out = offline.parseOfflineContent(csv, { format: 'csv' });
  const r = out.records[0];
  assert.equal(r.createdon, '2026-12-20T10:00:00Z');
  assert.equal(r.typename, 'Contoso.Plugin');
  assert.equal(r.messagename, 'Create');
  assert.equal(r.primaryentity, 'account');
  assert.equal(r.performanceexecutionduration, 150);
  assert.equal(r.hasException, true);
});
