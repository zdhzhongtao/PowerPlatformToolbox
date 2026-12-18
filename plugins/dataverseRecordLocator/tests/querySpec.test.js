'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const q = require('../src/querySpec');

const LIMITS = { maxTop: 5, maxFields: 3 };

test('requireTable accepts logical names and rejects anything else', () => {
  assert.equal(q.requireTable('fep_eventlog'), 'fep_eventlog');
  assert.throws(() => q.requireTable(''), /缺少表逻辑名/);
  assert.throws(() => q.requireTable('Fep_EventLog'), /不合法/, 'Dataverse logical names are lowercase');
  assert.throws(() => q.requireTable('fep eventlog'), /不合法/);
  assert.throws(() => q.requireTable('1abc'), /不合法/);
});

test('requireGuid validates the 8-4-4-4-12 shape and lowercases', () => {
  const g = '0B6C4F9E-1111-4222-8333-444455556666';
  assert.equal(q.requireGuid(g), g.toLowerCase());
  assert.throws(() => q.requireGuid('nope'), /格式不合法/);
  assert.throws(() => q.requireGuid(''), /缺少/);
});

test('normalizeFields dedupes, validates and enforces the field cap', () => {
  assert.deepEqual(q.normalizeFields('a,b , a', LIMITS), ['a', 'b']);
  assert.deepEqual(q.normalizeFields(['x'], LIMITS), ['x']);
  assert.deepEqual(q.normalizeFields(null, LIMITS), []);
  assert.throws(() => q.normalizeFields('a,b,c,d', LIMITS), /字段数超过上限/);
  assert.throws(() => q.normalizeFields(['Bad-Field'], LIMITS), /字段名不合法/);
});

test('normalizeTop defaults, floors and rejects over-limit values', () => {
  assert.equal(q.normalizeTop(undefined, LIMITS), 5);
  assert.equal(q.normalizeTop(2, LIMITS), 2);
  assert.equal(q.normalizeTop('3', LIMITS), 3);
  assert.throws(() => q.normalizeTop(99, LIMITS), /超过上限/);
  assert.throws(() => q.normalizeTop(0, LIMITS), /不合法/);
  assert.throws(() => q.normalizeTop('abc', LIMITS), /不合法/);
});

test('normalizeTop defaults to min(10, maxTop) when unset', () => {
  assert.equal(q.normalizeTop(undefined, { maxTop: 50 }), 10);
  assert.equal(q.normalizeTop(undefined, { maxTop: 3 }), 3);
});

test('normalizeOrderBy validates field and direction', () => {
  assert.equal(q.normalizeOrderBy('modifiedon desc'), 'modifiedon desc');
  assert.equal(q.normalizeOrderBy('createdon'), 'createdon desc');
  assert.equal(q.normalizeOrderBy('createdon asc'), 'createdon asc');
  assert.equal(q.normalizeOrderBy(null), null);
  assert.throws(() => q.normalizeOrderBy('modifiedon sideways'), /排序方向不合法/);
  assert.throws(() => q.normalizeOrderBy('bad-field desc'), /排序字段不合法/);
});

test('buildODataFilter combines the standard triage conditions', () => {
  const f = q.buildODataFilter({
    statecode: 0,
    statuscode: 3,
    ownerId: '0B6C4F9E-1111-4222-8333-444455556666',
    errorType: 'Integration',
    modifiedAfter: '2026-11-01',
    modifiedBefore: '2026-11-13 10:00',
  });
  assert.equal(
    f,
    "statecode eq 0 and statuscode eq 3 and _ownerid_value eq 0b6c4f9e-1111-4222-8333-444455556666 and fcp_errortype eq 'Integration' and modifiedon ge 2026-11-01T00:00:00+08:00 and modifiedon le 2026-11-13T10:00:00+08:00"
  );
});

test('buildODataFilter supports generic equals pairs', () => {
  const f = q.buildODataFilter({ equals: { fep_code: 'ABC', fep_count: 3 } });
  assert.equal(f, "fep_code eq 'ABC' and fep_count eq 3");
});

test('buildODataFilter escapes single quotes in literals', () => {
  const f = q.buildODataFilter({ equals: { fep_name: "O'Brien" } });
  assert.equal(f, "fep_name eq 'O''Brien'");
});

test('buildODataFilter rejects malformed input instead of passing it through', () => {
  assert.throws(() => q.buildODataFilter({ statecode: 'open' }), /statecode 必须是整数/);
  assert.throws(() => q.buildODataFilter({ ownerId: 'not-a-guid' }), /负责人 GUID/);
  assert.throws(() => q.buildODataFilter({ equals: { 'bad field': 1 } }), /筛选字段不合法/);
  assert.throws(() => q.buildODataFilter({ raw: 'x'.repeat(q.MAX_FILTER_LEN + 1) }), /过长/);
});

test('buildODataFilter returns null when there is nothing to filter', () => {
  assert.equal(q.buildODataFilter({}), null);
  assert.equal(q.buildODataFilter(), null);
});

test('normalizeSpec turns a record id into an exact primary-key predicate', () => {
  const spec = q.normalizeSpec({ table: 'fep_eventlog', recordId: '0b6c4f9e-1111-4222-8333-444455556666', top: 2 }, LIMITS);
  assert.equal(spec.filter, 'fep_eventlogid eq 0b6c4f9e-1111-4222-8333-444455556666');
  assert.equal(spec.kind, 'byId');
  assert.equal(spec.top, 2);
});

test('normalizeSpec ANDs a record id with other conditions', () => {
  const spec = q.normalizeSpec({
    table: 'fep_eventlog',
    recordId: '0b6c4f9e-1111-4222-8333-444455556666',
    conditions: { statecode: 0 },
  }, LIMITS);
  assert.equal(spec.filter, '(statecode eq 0) and fep_eventlogid eq 0b6c4f9e-1111-4222-8333-444455556666');
});

test('normalizeSpec keeps a caller-supplied filter and marks the query kind', () => {
  const spec = q.normalizeSpec({ table: 'fep_eventlog', filter: "fep_code eq 'X'", top: 3 }, LIMITS);
  assert.equal(spec.filter, "fep_code eq 'X'");
  assert.equal(spec.kind, 'query');
  assert.deepEqual(spec.fields, []);
});

test('toIsoDateTime handles date-only, local datetime and ISO', () => {
  assert.equal(q.toIsoDateTime('2026-11-01'), '2026-11-01T00:00:00+08:00');
  assert.equal(q.toIsoDateTime('2026-11-01 08:30'), '2026-11-01T08:30:00+08:00');
  assert.equal(q.toIsoDateTime('2026-11-01T08:30:00+08:00'), '2026-11-01T00:30:00.000Z');
  assert.throws(() => q.toIsoDateTime('yesterday'), /无法识别/);
  assert.throws(() => q.toIsoDateTime('2026-02-31'), /日期不合法/);
});

test('normalizeSpec ANDs structured conditions with custom filter instead of dropping conditions', () => {
  const spec = q.normalizeSpec({
    table: 'fep_eventlog',
    conditions: { statecode: 0, statuscode: 3 },
    filter: "fep_code eq 'X'",
    top: 3,
  }, LIMITS);
  assert.equal(spec.filter, "(statecode eq 0 and statuscode eq 3) and (fep_code eq 'X')");
});

test('buildODataFilter rejects reversed modifiedAfter > modifiedBefore range', () => {
  assert.throws(
    () => q.buildODataFilter({ modifiedAfter: '2026-11-15', modifiedBefore: '2026-11-10' }),
    /更新时间范围不合法/,
  );
});
