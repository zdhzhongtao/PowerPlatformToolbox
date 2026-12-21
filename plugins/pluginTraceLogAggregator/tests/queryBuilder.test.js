'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const qb = require('../src/queryBuilder');

const NOW = new Date('2026-12-21T12:00:00Z');

test('normalizeQueryInput 默认最近 24 小时并校验时间', () => {
  const q = qb.normalizeQueryInput({}, { now: NOW });
  assert.equal(q.from, '2026-12-20T12:00:00Z');
  assert.equal(q.to, '2026-12-21T12:00:00Z');
  assert.equal(q.errorsOnly, false);

  const custom = qb.normalizeQueryInput({ from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z' }, { now: NOW });
  assert.equal(custom.from, '2026-12-01T00:00:00Z');
  assert.equal(custom.to, '2026-12-02T00:00:00Z');
});

test('normalizeQueryInput 拒绝非法时间 / 反对序 / 过大范围', () => {
  assert.throws(() => qb.normalizeQueryInput({ from: '2026-12-01' }, { now: NOW }), /ISO 8601/);
  assert.throws(() => qb.normalizeQueryInput({ from: '2026-12-02T00:00:00Z', to: '2026-12-01T00:00:00Z' }), /早于结束/);
  assert.throws(() => qb.normalizeQueryInput({ hours: '1000' }, { now: NOW }), /时间范围/);
  assert.throws(() => qb.normalizeQueryInput({ hours: '-1' }, { now: NOW }), /时间范围/);
  assert.throws(() => qb.normalizeQueryInput({ from: 'not-a-date' }, { now: NOW }), /ISO 8601/);
});

test('normalizeQueryInput 注入防护：实体/消息/类型名只接受白名单字符', () => {
  assert.throws(() => qb.normalizeQueryInput({ entity: "account' or name ne 'x" }, { now: NOW }), /非法字符/);
  assert.throws(() => qb.normalizeQueryInput({ entity: 'account) or 1 eq 1' }, { now: NOW }), /非法字符/);
  assert.throws(() => qb.normalizeQueryInput({ message: "Create' or '1' eq '1" }, { now: NOW }), /非法字符/);
  assert.throws(() => qb.normalizeQueryInput({ typenameContains: 'Contoso; drop table' }, { now: NOW }), /非法字符/);
  assert.throws(() => qb.normalizeQueryInput({ correlationId: "not-a-guid' or 1 eq 1" }, { now: NOW }), /GUID/);
  assert.throws(() => qb.normalizeQueryInput({ minDuration: '100 or 1 eq 1' }, { now: NOW }), /整数/);
  assert.throws(() => qb.normalizeQueryInput({ depth: '1.5' }, { now: NOW }), /整数/);
  assert.throws(() => qb.normalizeQueryInput({ depth: -1 }, { now: NOW }), /必须在/);
  assert.throws(() => qb.normalizeQueryInput({ errorsOnly: 'maybe' }, { now: NOW }), /布尔/);
  assert.throws(() => qb.normalizeQueryInput({ maxRecords: '0' }, { now: NOW }), /最大记录数/);

  const ok = qb.normalizeQueryInput({
    entity: 'account',
    message: 'Create',
    typenameContains: 'Contoso.Plugins.Account+Inner',
    correlationId: '{12345678-1234-1234-1234-123456789012}',
    errorsOnly: true,
    minDuration: '100',
    depth: '1',
  }, { now: NOW });
  assert.equal(ok.entity, 'account');
  assert.equal(ok.correlationId, '12345678-1234-1234-1234-123456789012');
  const filter = qb.buildFilter(ok);
  assert.match(filter, /primaryentity eq 'account'/);
  assert.match(filter, /messagename eq 'Create'/);
  assert.match(filter, /contains\(typename,'Contoso\.Plugins\.Account\+Inner'\)/);
  assert.match(filter, /correlationid eq 12345678-1234-1234-1234-123456789012(?!')/);
  assert.ok(!filter.includes("correlationid eq '"), 'Edm.Guid 过滤不应带单引号');
  assert.match(filter, /exceptiondetails ne null/);
  assert.match(filter, /performanceexecutionduration ge 100/);
  assert.match(filter, /depth eq 1/);
});

test('buildMainQueryPath 使用字段白名单且不包含 $top', () => {
  const q = qb.normalizeQueryInput({ entity: 'account' }, { now: NOW });
  const p = qb.buildMainQueryPath(q);
  assert.ok(p.startsWith('plugintracelogs?'));
  assert.ok(!p.includes('$top='));
  assert.ok(!p.includes('pluginstepname'));
  assert.ok(!p.includes('solutionname'));
  assert.ok(p.includes('$select=plugintracelogid,createdon,typename,messagename,primaryentity,operationtype,mode,depth,performanceexecutionduration,performanceconstructorduration,performanceexecutionstarttime,exceptiondetails,messageblock,correlationid,pluginstepid,requestid,persistencekey,issystemcreated,profile'));
  assert.ok(p.includes('%24orderby=createdon%20desc') || p.includes('$orderby=createdon%20desc'));
  // 白名单外的 select 被过滤
  const filtered = qb.buildMainQueryPath(q, { select: ['plugintracelogid', 'evilfield'] });
  assert.ok(filtered.includes('$select=plugintracelogid'));
  assert.ok(!filtered.includes('evilfield'));
});

test('buildTimelineQueryPath 允许且仅允许 $top<=200', () => {
  const p = qb.buildTimelineQueryPath('12345678-1234-1234-1234-123456789012');
  assert.ok(p.includes('$top=200'));
  assert.ok(p.includes('correlationid'));
  const p2 = qb.buildTimelineQueryPath('12345678-1234-1234-1234-123456789012', { limit: 9999 });
  assert.ok(p2.includes('$top=200'));
  assert.throws(() => qb.buildTimelineQueryPath('bad-guid'), /GUID/);
});

test('转义单引号防止 OData 字符串注入（白名单已先拦，双重防御）', () => {
  const raw = qb.buildFilter({
    from: '2026-12-20T00:00:00Z',
    to: '2026-12-21T00:00:00Z',
    entity: "O'Brien",
  });
  assert.ok(raw.includes("primaryentity eq 'O''Brien'"));
});
