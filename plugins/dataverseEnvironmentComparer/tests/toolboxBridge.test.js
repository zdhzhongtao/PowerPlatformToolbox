'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const toolbox = require(path.resolve(__dirname, '..', '..', '..', 'src', 'Toolbox.NodeBridge', 'toolbox-client'));

function withPluginFetchMock(handler, fn) {
  const prevEnv = {
    TOOLBOX_PLUGIN_MODE: process.env.TOOLBOX_PLUGIN_MODE,
    TOOLBOX_HOST_URL: process.env.TOOLBOX_HOST_URL,
    TOOLBOX_PLUGIN_SECRET: process.env.TOOLBOX_PLUGIN_SECRET,
    TOOLBOX_PLUGIN_ID: process.env.TOOLBOX_PLUGIN_ID,
  };
  const prevFetch = global.fetch;

  process.env.TOOLBOX_PLUGIN_MODE = '1';
  process.env.TOOLBOX_HOST_URL = 'http://127.0.0.1:3400';
  process.env.TOOLBOX_PLUGIN_SECRET = 'test-secret';
  process.env.TOOLBOX_PLUGIN_ID = 'dataverse-env-comparer';

  global.fetch = async (url, opts) => {
    const res = await handler(String(url), opts);
    const status = res.status || 200;
    const bodyText = typeof res.body === 'string' ? res.body : JSON.stringify(res.body);
    return {
      ok: status >= 200 && status < 300,
      status,
      async text() { return bodyText; },
      async json() { return JSON.parse(bodyText); },
    };
  };

  return Promise.resolve()
    .then(fn)
    .finally(() => {
      global.fetch = prevFetch;
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
}

test('describeTable: 无选项集字段时不发出任何 OptionSet HTTP 请求，且复用 listTables 缓存', async () => {
  const calls = [];
  await withPluginFetchMock(async (url) => {
    calls.push(url);
    if (url.includes('/dataverse/EntityDefinitions?$select=')) {
      return {
        body: {
          value: [{
            LogicalName: 'new_plain',
            SchemaName: 'new_Plain',
            DisplayName: { UserLocalizedLabel: { Label: 'Plain Table' } },
            EntitySetName: 'new_plains',
            PrimaryIdAttribute: 'new_plainid',
            PrimaryNameAttribute: 'new_name',
            IsCustomEntity: true,
            ObjectTypeCode: 10001,
          }],
        },
      };
    }
    if (url.includes("/EntityDefinitions(LogicalName='new_plain')/Attributes?$select=")) {
      return {
        body: {
          value: [
            { LogicalName: 'new_plainid', SchemaName: 'new_PlainId', AttributeType: 'Uniqueidentifier', IsPrimaryId: true },
            { LogicalName: 'new_name', SchemaName: 'new_Name', AttributeType: 'String', IsPrimaryName: true },
            { LogicalName: 'new_count', SchemaName: 'new_Count', AttributeType: 'Integer' },
          ],
        },
      };
    }
    throw new Error(`不应发出多余请求: ${url}`);
  }, async () => {
    const helper = toolbox.createDataverseHelper('conn-1');
    const tables = await helper.listTables();
    assert.equal(tables.length, 1);

    const desc = await helper.describeTable('new_plain');
    assert.equal(desc.logicalName, 'new_plain');
    assert.equal(desc.columns.length, 3);

    // 仅 1 次 listTables + 1 次 Attributes，0 次 EntityDefinitions(LogicalName=...)，0 次 OptionSet 派生查询
    assert.equal(calls.length, 2);
    assert.equal(calls.some((u) => u.includes('AttributeMetadata')), false);
  });
});

test('describeTable: 仅并发请求实际存在的 OptionSet 类型，且记忆 OP v8.2 MultiSelect 404 不重复触发', async () => {
  const calls = [];
  let inFlightCasts = 0;
  let maxConcurrentCasts = 0;

  await withPluginFetchMock(async (url) => {
    calls.push(url);
    if (url.includes('AttributeMetadata')) {
      inFlightCasts += 1;
      maxConcurrentCasts = Math.max(maxConcurrentCasts, inFlightCasts);
      await new Promise((r) => setTimeout(r, 20));
      inFlightCasts -= 1;

      if (url.includes('MultiSelectPicklistAttributeMetadata')) {
        return { status: 404, body: { error: { message: 'Type not found in v8.2' } } };
      }
      if (url.includes('PicklistAttributeMetadata')) {
        return {
          body: {
            value: [{
              LogicalName: 'new_category',
              OptionSet: { Options: [{ Value: 1, Label: { UserLocalizedLabel: { Label: 'A' } } }] },
            }],
          },
        };
      }
      throw new Error(`不应请求未出现的选项集类型: ${url}`);
    }

    if (url.includes('/Attributes?$select=')) {
      return {
        body: {
          value: [
            { LogicalName: 'new_category', AttributeType: 'Picklist', AttributeTypeName: { Value: 'PicklistType' } },
            { LogicalName: 'new_tags', AttributeType: 'Virtual', AttributeTypeName: { Value: 'MultiSelectPicklistType' } },
          ],
        },
      };
    }

    if (url.includes("EntityDefinitions(LogicalName='")) {
      const m = url.match(/LogicalName='([^']+)'/);
      const name = m ? m[1] : 'unknown';
      return {
        body: {
          LogicalName: name,
          SchemaName: name,
          EntitySetName: `${name}s`,
          PrimaryIdAttribute: `${name}id`,
        },
      };
    }

    throw new Error(`未预期请求: ${url}`);
  }, async () => {
    const helper = toolbox.createDataverseHelper('op82');

    // 第一张表：存在 Picklist + MultiSelect，并发发出这两个请求（不发 State / Status）；MultiSelect 404 被记住
    const d1 = await helper.describeTable('new_t1');
    assert.equal(d1.columns.find((c) => c.logicalName === 'new_category').options[0].label, 'A');
    assert.equal(maxConcurrentCasts, 2);
    assert.equal(calls.filter((u) => u.includes('StateAttributeMetadata') || u.includes('StatusAttributeMetadata')).length, 0);
    assert.equal(calls.filter((u) => u.includes('MultiSelectPicklistAttributeMetadata')).length, 1);

    // 第二张表：同样有 Picklist + MultiSelect，但 MultiSelect 已记忆为 404，不再重复发请求
    await helper.describeTable('new_t2');
    assert.equal(calls.filter((u) => u.includes('/Microsoft.Dynamics.CRM.MultiSelectPicklistAttributeMetadata')).length, 1);
    assert.equal(calls.filter((u) => u.includes('/Microsoft.Dynamics.CRM.PicklistAttributeMetadata')).length, 2);
  });
});
