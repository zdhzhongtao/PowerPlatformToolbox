'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const tpl = require('../src/templates');
const links = require('../src/recordLinks');
const ctx = require('../src/context');
const errors = require('../src/errors');

const GUID = '0b6c4f9e-1111-4222-8333-444455556666';

test('validateTemplate catches the common mistakes', () => {
  assert.deepEqual(tpl.validateTemplate({ name: 'ok', table: 'fep_eventlog' }), []);
  assert.ok(tpl.validateTemplate({}).length >= 2);
  assert.match(tpl.validateTemplate({ name: 'bad name', table: 't' })[0], /name 不合法/);
  assert.match(tpl.validateTemplate({ name: 'ok', table: 't', top: -1 })[0], /top 必须是正整数/);
  assert.match(tpl.validateTemplate({ name: 'ok', table: 't', fields: 'a' })[0], /fields 必须是数组/);
});

test('upsertTemplate adds then replaces by name', () => {
  let store = tpl.emptyStore();
  store = tpl.upsertTemplate(store, { name: 'a', table: 'fep_eventlog', top: 5 });
  store = tpl.upsertTemplate(store, { name: 'a', table: 'fep_eventlog', top: 9 });
  assert.equal(store.templates.length, 1);
  assert.equal(store.templates[0].top, 9);
});

test('upsertTemplate rejects an invalid template', () => {
  assert.throws(() => tpl.upsertTemplate(tpl.emptyStore(), { name: 'x' }), /模板不合法/);
});

test('getTemplate reports the available names when missing', () => {
  const store = tpl.upsertTemplate(tpl.emptyStore(), { name: 'alpha', table: 'fep_eventlog' });
  assert.throws(() => tpl.getTemplate(store, 'beta'), /模板不存在.*alpha/);
});

test('removeTemplate deletes and errors on unknown names', () => {
  const store = tpl.upsertTemplate(tpl.emptyStore(), { name: 'alpha', table: 'fep_eventlog' });
  const after = tpl.removeTemplate(store, 'alpha');
  assert.equal(after.templates.length, 0);
  assert.throws(() => tpl.removeTemplate(store, 'ghost'), /模板不存在/);
});

test('applyOverrides only replaces provided values', () => {
  const base = { name: 'a', table: 'fep_eventlog', filter: 'statecode eq 0', top: 10, fields: ['x'] };
  const out = tpl.applyOverrides(base, { top: 3, filter: '', fields: undefined });
  assert.equal(out.top, 3);
  assert.equal(out.filter, 'statecode eq 0', 'empty override must not erase the template value');
  assert.deepEqual(out.fields, ['x']);
});

test('applyOverrides merges conditions', () => {
  const out = tpl.applyOverrides({ name: 'a', table: 't', conditions: { statecode: 0 } }, { conditions: { statuscode: 3 } });
  assert.deepEqual(out.conditions, { statecode: 0, statuscode: 3 });
});

test('templateToSpec maps template fields onto a query spec input', () => {
  const spec = tpl.templateToSpec({ name: 'a', table: 'fep_eventlog', fields: ['x'], top: 4, orderBy: 'modifiedon desc', conditions: { statecode: 0 } });
  assert.equal(spec.table, 'fep_eventlog');
  assert.equal(spec.top, 4);
  assert.equal(spec.orderBy, 'modifiedon desc');
  assert.deepEqual(spec.conditions, { statecode: 0 });
});

test('writeStore/readStore round-trips through disk', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-'));
  const file = path.join(dir, 'queries.json');
  const store = tpl.upsertTemplate(tpl.emptyStore(), { name: 'a', table: 'fep_eventlog', top: 2 });
  tpl.writeStore(file, store);
  const back = tpl.readStore(file);
  assert.equal(back.templates[0].name, 'a');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('readStore returns an empty store for a missing file', () => {
  assert.deepEqual(tpl.readStore('C:/definitely/not/here.json').templates, []);
});

test('buildRecordUrl builds the model-driven record link', () => {
  const url = links.buildRecordUrl({ environmentUrl: 'https://org.crm.dynamics.com/', table: 'fep_eventlog', recordId: GUID });
  assert.equal(url, `https://org.crm.dynamics.com/main.aspx?pagetype=entityrecord&etn=fep_eventlog&id=${GUID}`);
});

test('buildRecordUrl requires all three inputs', () => {
  assert.throws(() => links.buildRecordUrl({ table: 't', recordId: GUID }), /environmentUrl/);
  assert.throws(() => links.buildRecordUrl({ environmentUrl: 'https://x', recordId: GUID }), /table/);
  assert.throws(() => links.buildRecordUrl({ environmentUrl: 'https://x', table: 't' }), /recordId/);
});

test('parseContext accepts a JSON string, key=value pairs and a URL', () => {
  assert.deepEqual(ctx.parseContext(JSON.stringify({ table: 'fep_eventlog', recordId: GUID })), { table: 'fep_eventlog', recordId: GUID });
  const kv = ctx.parseContext(`table=fep_eventlog;recordId=${GUID}`);
  assert.equal(kv.table, 'fep_eventlog');
  const url = ctx.parseContext(`http://localhost:3463/?table=fep_eventlog&recordId=${GUID}&runId=abc`);
  assert.equal(url.runId, 'abc');
});

test('parseContext drops invalid values instead of guessing', () => {
  const parsed = ctx.parseContext(JSON.stringify({ table: 'Not A Table', recordId: 'nope' }));
  assert.equal(parsed.table, undefined);
  assert.equal(parsed.recordId, undefined);
  assert.deepEqual(parsed.droppedInvalid.sort(), ['recordId', 'table']);
});

test('parseContext maps tableName to table', () => {
  assert.equal(ctx.parseContext(JSON.stringify({ tableName: 'fep_eventlog' })).table, 'fep_eventlog');
});

test('parseContext rejects unparseable input', () => {
  assert.throws(() => ctx.parseContext('%%%'), errors.LocatorError);
});

test('mergeContext lets explicit flags win', () => {
  const merged = ctx.mergeContext({ table: 'a', runId: 'r1' }, { table: 'b', runId: '' });
  assert.equal(merged.table, 'b');
  assert.equal(merged.runId, 'r1', 'empty flag must not erase context');
});

test('toQueryString produces a stable deep link', () => {
  const qs = ctx.toQueryString({ table: 'fep_eventlog', recordId: GUID, runId: 'r 1' });
  assert.match(qs, /table=fep_eventlog/);
  assert.match(qs, /runId=r\+1/);
});

test('error classification distinguishes auth / permission / not found', () => {
  assert.equal(errors.classify(new Error('AADSTS700082: refresh token expired')).kind, 'AUTH');
  assert.equal(errors.classify(new Error('MCP HTTP 403 Forbidden')).kind, 'PERMISSION');
  assert.equal(errors.classify(new Error('0x80040217 The record does not exist')).kind, 'NOT_FOUND');
  assert.equal(errors.classify(new Error('Missing privilege to read entity')).kind, 'PERMISSION');
  assert.equal(errors.classify({ kind: 'UNSUPPORTED', message: 'x' }).kind, 'UNKNOWN');
});

test('describe prints kind plus hint', () => {
  const s = errors.describe(errors.notFound('no record'));
  assert.match(s, /^\[NOT_FOUND\]/);
  assert.match(s, /→/);
});
