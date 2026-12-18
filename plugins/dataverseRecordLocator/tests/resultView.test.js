'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const view = require('../src/resultView');
const { shapes } = require('./helpers/fakeMcpServer');

const RECORDS = [
  {
    fep_eventlogid: '0b6c4f9e-1111-4222-8333-444455556666',
    fep_code: 'ABC-001',
    'fep_code@OData.Community.Display.V1.FormattedValue': 'ABC-001 (formatted)',
    statecode: 0,
    'statecode@OData.Community.Display.V1.FormattedValue': 'Active',
    _ownerid_value: '11111111-2222-3333-4444-555555555555',
    '_ownerid_value@OData.Community.Display.V1.FormattedValue': '张三',
    '@odata.etag': 'W/"123"',
  },
];

test('extractRecords handles a plain JSON array in content text', () => {
  assert.equal(view.extractRecords(shapes.jsonArray(RECORDS)).length, 1);
});

test('extractRecords handles {value:[...]} in structuredContent', () => {
  assert.equal(view.extractRecords(shapes.valueWrapper(RECORDS)).length, 1);
});

test('extractRecords handles {records:[...]} and nested wrappers', () => {
  assert.equal(view.extractRecords(shapes.recordsWrapper(RECORDS)).length, 1);
  const nested = { structuredContent: { result: { value: RECORDS } } };
  assert.equal(view.extractRecords(nested).length, 1);
});

test('an empty result set is empty, not an error', () => {
  assert.deepEqual(view.extractRecords(shapes.emptyValue()), []);
});

test('a tool error surfaces as a typed error, never as "no records"', () => {
  assert.throws(() => view.extractRecords(shapes.errorText('Missing privilege to read entity')), /PERMISSION|Missing privilege/);
});

test('pickFields keeps only requested fields and their display values', () => {
  const picked = view.pickFields(RECORDS[0], ['fep_code', 'statecode']);
  assert.deepEqual(Object.keys(picked.values).sort(), ['fep_code', 'statecode']);
  assert.equal(picked.display.fep_code, 'ABC-001 (formatted)');
  assert.equal(picked.display.statecode, 'Active');
  assert.equal(picked.values['@odata.etag'], undefined, 'annotations must not leak into values');
});

test('pickFields reports missing fields as null instead of dropping the column', () => {
  const picked = view.pickFields(RECORDS[0], ['fep_code', 'not_there']);
  assert.equal(picked.values.not_there, null);
});

test('pickFields with no field list returns all non-annotation properties', () => {
  const picked = view.pickFields(RECORDS[0], []);
  assert.equal(picked.values['@odata.etag'], undefined);
  assert.equal(picked.values.fep_code, 'ABC-001');
  assert.equal(picked.values['_ownerid_value@OData.Community.Display.V1.FormattedValue'], undefined);
});

test('recordIdOf prefers <table>id and falls back to any *id', () => {
  assert.equal(view.recordIdOf(RECORDS[0], 'fep_eventlog'), RECORDS[0].fep_eventlogid);
  assert.equal(view.recordIdOf({ otherid: 'x' }, 'fep_eventlog'), 'x');
  assert.equal(view.recordIdOf({}, 'fep_eventlog'), null);
});

test('summarizeRecords produces the canonical shape', () => {
  const s = view.summarizeRecords(shapes.jsonArray(RECORDS), { table: 'fep_eventlog', fields: ['fep_code'] });
  assert.equal(s.count, 1);
  assert.deepEqual(s.ids, ['0b6c4f9e-1111-4222-8333-444455556666']);
  assert.equal(s.records[0].values.fep_code, 'ABC-001');
  assert.equal(s.records[0].display.fep_code, 'ABC-001 (formatted)');
});

test('extractNameList pulls logical names from several key spellings', () => {
  const result = shapes.valueWrapper([{ logicalName: 'account' }, { name: 'contact' }, { properties: { logicalName: 'lead' } }]);
  assert.deepEqual(view.extractNameList(result), ['account', 'contact', 'lead']);
});

test('asRecordArray does not mistake a scalar array for records', () => {
  assert.equal(view.asRecordArray(['a', 'b']), null);
  assert.equal(view.asRecordArray({ value: ['a'] }), null);
});
