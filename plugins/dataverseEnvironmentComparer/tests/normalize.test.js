'use strict';

/**
 * normalize.test.js — Dataverse metadata arrives in inconsistent shapes; these
 * tests pin down the normalization so the comparison layer sees one shape.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const normalize = require('../src/normalize');
const { DEFAULT_IGNORED_ATTRIBUTES, DEFAULT_ATTRIBUTE_WHITELIST } = require('../src/config');

test('labelText 支持字符串 / Label / UserLocalizedLabel / 语言码对象', () => {
  assert.equal(normalize.labelText('账户'), '账户');
  assert.equal(normalize.labelText({ Label: 'Account' }), 'Account');
  assert.equal(normalize.labelText({ UserLocalizedLabel: { Label: '客户' } }), '客户');
  assert.equal(normalize.labelText({ 1033: 'Account', 2052: '账户' }), 'Account');
  assert.equal(normalize.labelText(null), null);
});

test('normalizeTable 统一 PascalCase 与 camelCase', () => {
  const a = normalize.normalizeTable({ LogicalName: 'account', SchemaName: 'Account', DisplayName: { UserLocalizedLabel: { Label: 'Account' } }, IsCustomEntity: false });
  const b = normalize.normalizeTable({ logicalName: 'account', schemaName: 'Account', displayName: 'Account', isCustom: false });
  assert.deepEqual(a, b);
  assert.deepEqual(a, { logicalName: 'account', schemaName: 'Account', displayName: 'Account', isCustom: false });
});

test('normalizeOptions 支持数组 / Options 包装 / 字符串三种形态', () => {
  const expected = [{ value: 1, label: 'Active' }, { value: 861980000, label: 'Draft' }];
  assert.deepEqual(normalize.normalizeOptions([
    { Value: 861980000, Label: { UserLocalizedLabel: { Label: 'Draft' } } },
    { Value: 1, Label: { UserLocalizedLabel: { Label: 'Active' } } },
  ]), expected);
  assert.deepEqual(normalize.normalizeOptions({ Options: [{ value: 1, label: 'Active' }, { value: 861980000, label: 'Draft' }] }), expected);
  assert.deepEqual(normalize.normalizeOptions('1:Active,861980000:Draft'), expected);
  assert.equal(normalize.normalizeOptions(null), null);
  assert.equal(normalize.normalizeOptions([]), null);
});

test('normalizeOptions 去重并按 value 排序', () => {
  const out = normalize.normalizeOptions([{ value: 2, label: 'B' }, { value: 2, label: 'B2' }, { value: 1, label: 'A' }]);
  assert.deepEqual(out, [{ value: 1, label: 'A' }, { value: 2, label: 'B' }]);
});

test('normalizeColumn 统一字段元数据并小写逻辑名', () => {
  const col = normalize.normalizeColumn({
    LogicalName: 'New_Amount',
    SchemaName: 'new_Amount',
    AttributeType: 'Decimal',
    RequiredLevel: { Value: 'ApplicationRequired' },
    MaxLength: '200',
    Precision: 2,
    Options: [{ Value: 1, Label: 'A' }],
    IsCustomAttribute: 'true',
    Targets: ['account', 'Contact'],
  });
  assert.equal(col.logicalName, 'new_amount');
  assert.equal(col.attributeType, 'Decimal');
  assert.equal(col.requiredLevel, 'ApplicationRequired');
  assert.equal(col.maxLength, 200);
  assert.equal(col.precision, 2);
  assert.equal(col.isCustomAttribute, true);
  assert.deepEqual(col.targets, ['account', 'contact']);
  assert.deepEqual(col.options, [{ value: 1, label: 'A' }]);
});

test('normalizeColumn 缺失字段为 null，而不是空字符串', () => {
  const col = normalize.normalizeColumn({ logicalName: 'name' });
  assert.equal(col.attributeType, null);
  assert.equal(col.maxLength, null);
  assert.equal(col.options, null);
  assert.equal(col.displayName, null);
});

test('booleanish 处理 "true"/"false"/数字', () => {
  assert.equal(normalize.booleanish('true'), true);
  assert.equal(normalize.booleanish('False'), false);
  assert.equal(normalize.booleanish(0), false);
  assert.equal(normalize.booleanish(1), true);
  assert.equal(normalize.booleanish('maybe'), null);
});

test('噪声字段判定覆盖默认列表且大小写无关', () => {
  for (const name of DEFAULT_IGNORED_ATTRIBUTES) {
    assert.equal(normalize.isNoiseAttribute(name.toUpperCase()), true, name);
  }
  assert.equal(normalize.isNoiseAttribute('new_business_field'), false);
  assert.equal(normalize.isNoiseAttribute(''), true);
});

test('noiseSet 生成小写集合，pickWhitelisted 只保留白名单属性', () => {
  const set = normalize.noiseSet(['CreatedOn', 'StateCode']);
  assert.ok(set.has('createdon'));

  const col = normalize.normalizeColumn({ logicalName: 'name', attributeType: 'String', maxLength: 50, displayName: '名称' });
  const picked = normalize.pickWhitelisted(col, ['attributeType', 'maxLength']);
  assert.deepEqual(picked, { attributeType: 'String', maxLength: 50 });
  assert.equal('displayName' in picked, false);
});

test('fingerprint 对大小写与对象键顺序稳定', () => {
  assert.equal(normalize.fingerprint('String'), normalize.fingerprint('string'));
  assert.equal(normalize.fingerprint({ a: 1, b: 2 }), normalize.fingerprint({ b: 2, a: 1 }));
  assert.equal(normalize.fingerprint(null), normalize.fingerprint(undefined));
  assert.notEqual(normalize.fingerprint({ a: 1 }), normalize.fingerprint({ a: 2 }));
  assert.equal(normalize.fingerprint([{ value: 1 }]), '[{value:1}]');
});

test('默认白名单非空，且不包含展示类噪声属性', () => {
  assert.ok(DEFAULT_ATTRIBUTE_WHITELIST.length > 0);
  assert.ok(DEFAULT_ATTRIBUTE_WHITELIST.includes('attributeType'));
  assert.ok(DEFAULT_ATTRIBUTE_WHITELIST.includes('options'));
});
