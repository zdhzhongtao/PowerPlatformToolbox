'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const qb = require('../src/queryBuilder');
const dc = require('../src/dataverseClient');
const errors = require('../src/errors');

const NOW = new Date('2026-12-21T12:00:00Z');
const ORG = 'https://org.crm.dynamics.com';
const ORG_OP = 'https://crm.contoso.local:5555/Contoso';

function q() {
  return qb.normalizeQueryInput({ entity: 'account', errorsOnly: true }, { now: NOW });
}

test('nextLinkToRelative 校验同源并保留 /api/data/vX.Y/... 与 queryString', () => {
  const rel = dc.nextLinkToRelative(
    'https://org.crm.dynamics.com/api/data/v9.2/plugintracelogs?$skiptoken=abc%26def&$select=plugintracelogid',
    { allowedOrigins: [ORG] },
  );
  assert.equal(rel, 'api/data/v9.2/plugintracelogs?$skiptoken=abc%26def&$select=plugintracelogid');

  const relOp = dc.nextLinkToRelative(
    'https://crm.contoso.local:5555/Contoso/api/data/v9.0/plugintracelogs?$skiptoken=1',
    { allowedOrigins: [dc.normalizeOrigin(ORG_OP)], expectedOrgPath: dc.orgPathOf(ORG_OP) },
  );
  assert.equal(relOp, 'api/data/v9.0/plugintracelogs?$skiptoken=1');

  const relAlreadyRelative = dc.nextLinkToRelative('/api/data/v9.2/plugintracelogs?$skiptoken=2', { allowedOrigins: [ORG] });
  assert.equal(relAlreadyRelative, 'api/data/v9.2/plugintracelogs?$skiptoken=2');

  const relOpRelative = dc.nextLinkToRelative('/Contoso/api/data/v9.0/plugintracelogs?$skiptoken=3', {
    allowedOrigins: [dc.normalizeOrigin(ORG_OP)],
    expectedOrgPath: dc.orgPathOf(ORG_OP),
  });
  assert.equal(relOpRelative, 'api/data/v9.0/plugintracelogs?$skiptoken=3');
});

test('nextLinkToRelative 拒绝非同源 / 凭据 / 非白名单路径（防 SSRF）', () => {
  assert.throws(
    () => dc.nextLinkToRelative('https://evil.example.com/api/data/v9.2/plugintracelogs?x=1', { allowedOrigins: [ORG] }),
    /不同源/,
  );
  assert.throws(
    () => dc.nextLinkToRelative('https://user:pass@org.crm.dynamics.com/api/data/v9.2/plugintracelogs', { allowedOrigins: [ORG] }),
    /凭据/,
  );
  assert.throws(
    () => dc.nextLinkToRelative('https://org.crm.dynamics.com/api/data/v9.2/accounts?$top=1', { allowedOrigins: [ORG] }),
    /plugintracelogs/,
  );
  assert.throws(
    () => dc.nextLinkToRelative('https://org.crm.dynamics.com/api/data/v9.2/plugintracelogs/../accounts', { allowedOrigins: [ORG] }),
    /非法/,
  );
  assert.throws(
    () => dc.nextLinkToRelative('https://org.crm.dynamics.com/api/data/v9.2/plugintracelogs%2f..%2faccounts', { allowedOrigins: [ORG] }),
    /非法/,
  );
  assert.throws(
    () => dc.nextLinkToRelative('ftp://org.crm.dynamics.com/api/data/v9.2/plugintracelogs', { allowedOrigins: [ORG] }),
    /协议/,
  );
  assert.throws(
    () => dc.nextLinkToRelative('https://org.crm.dynamics.com/api/data/v9.2/plugintracelogs', { allowedOrigins: [] }),
    /缺少当前环境地址/,
  );
  assert.throws(
    () => dc.nextLinkToRelative('https://org.crm.dynamics.com.evil.com/api/data/v9.2/plugintracelogs', { allowedOrigins: [ORG] }),
    /不同源/,
  );
  assert.throws(
    () => dc.nextLinkToRelative('https://org.crm.dynamics.com/Contoso/api/data/v9.2/plugintracelogs', { allowedOrigins: [ORG], expectedOrgPath: '/Other' }),
    /路径前缀/,
  );
});

test('queryTraceLogs 使用 Prefer: odata.maxpagesize=500 分页并跟随 @odata.nextLink', async () => {
  const calls = [];
  const pages = [
    {
      value: [
        { plugintracelogid: '1', createdon: '2026-12-20T10:00:00Z' },
        { plugintracelogid: '2', createdon: '2026-12-20T11:00:00Z' },
      ],
      '@odata.nextLink': 'https://org.crm.dynamics.com/api/data/v9.2/plugintracelogs?$skiptoken=page2&$select=plugintracelogid',
    },
    {
      value: [{ plugintracelogid: '3', createdon: '2026-12-20T12:00:00Z' }],
    },
  ];
  const out = await dc.queryTraceLogs(q(), {
    allowedOrigins: [ORG],
    fetchPage: async (relativePath, { headers }) => {
      calls.push({ relativePath, headers });
      return pages[calls.length - 1];
    },
  });

  assert.equal(calls.length, 2);
  assert.equal(out.count, 3);
  assert.equal(out.pages, 2);
  assert.equal(out.truncated, false);
  assert.equal(out.usedFallbackSelect, false);

  // 首页：无 $top，带 $select/$filter/$orderby
  assert.ok(!calls[0].relativePath.includes('$top='));
  assert.ok(calls[0].relativePath.startsWith('plugintracelogs?'));
  assert.ok(calls[0].relativePath.includes('$select='));
  assert.ok(calls[0].relativePath.includes('$filter='));
  assert.equal(calls[0].headers.Prefer, dc.PREFER_HEADER);
  assert.equal(calls[0].headers.Prefer, 'odata.maxpagesize=500, odata.include-annotations="OData.Community.Display.V1.FormattedValue"');

  // 续页：转换为相对路径，保留 queryString，继续携带相同 Prefer
  assert.equal(calls[1].relativePath, 'api/data/v9.2/plugintracelogs?$skiptoken=page2&$select=plugintracelogid');
  assert.equal(calls[1].headers.Prefer, dc.PREFER_HEADER);
});

test('queryTraceLogs 遇 400 字段不存在时自动回退最小字段集并仅重试一次', async () => {
  const calls = [];
  const out = await dc.queryTraceLogs(q(), {
    allowedOrigins: [ORG],
    fetchPage: async (relativePath) => {
      calls.push(relativePath);
      if (calls.length === 1) {
        const err = new Error("HTTP 400: Could not find a property named 'profile' on type 'Microsoft.Dynamics.CRM.plugintracelog'.");
        err.statusCode = 400;
        throw err;
      }
      return { value: [{ plugintracelogid: 'ok', createdon: '2026-12-20T10:00:00Z' }] };
    },
  });
  assert.equal(calls.length, 2);
  assert.equal(out.usedFallbackSelect, true);
  assert.equal(out.count, 1);
  assert.ok(calls[0].includes('profile'));
  assert.ok(calls[0].includes('messageblock'));
  assert.ok(!calls[1].includes('profile'));
  assert.ok(!calls[1].includes('messageblock'));
  assert.ok(calls[1].includes('plugintracelogid'));
  assert.ok(out.select.includes('correlationid'));
  assert.ok(!out.select.includes('profile'));

  // 二次仍 400 则抛出，不再重试
  let attempts = 0;
  await assert.rejects(
    () => dc.queryTraceLogs(q(), {
      allowedOrigins: [ORG],
      fetchPage: async () => {
        attempts += 1;
        const err = new Error('HTTP 400: Could not find a property named x');
        err.statusCode = 400;
        throw err;
      },
    }),
    /HTTP 400/,
  );
  assert.equal(attempts, 2);
});

test('queryTraceLogs 非字段类 400 不降级，403 直接抛出', async () => {
  let calls = 0;
  await assert.rejects(
    () => dc.queryTraceLogs(q(), {
      allowedOrigins: [ORG],
      fetchPage: async () => {
        calls += 1;
        const err = new Error('HTTP 403: Forbidden');
        err.statusCode = 403;
        throw err;
      },
    }),
    /HTTP 403/,
  );
  assert.equal(calls, 1);

  // 非字段不存在类 400（即便消息里出现 property/select 词汇）也不应误触发降级重试
  let badFilterCalls = 0;
  await assert.rejects(
    () => dc.queryTraceLogs(q(), {
      allowedOrigins: [ORG],
      fetchPage: async () => {
        badFilterCalls += 1;
        const err = new Error("HTTP 400: A binary operator with incompatible types was detected for property 'correlationid'.");
        err.statusCode = 400;
        throw err;
      },
    }),
    /HTTP 400/,
  );
  assert.equal(badFilterCalls, 1);
});

test('queryTraceLogs 超上限截断 / 时间预算 / 取消', async () => {
  const truncated = await dc.queryTraceLogs({ ...q(), maxRecords: 2 }, {
    allowedOrigins: [ORG],
    fetchPage: async () => ({
      value: [
        { plugintracelogid: '1' },
        { plugintracelogid: '2' },
        { plugintracelogid: '3' },
      ],
      '@odata.nextLink': 'https://org.crm.dynamics.com/api/data/v9.2/plugintracelogs?$skiptoken=x',
    }),
  });
  assert.equal(truncated.count, 2);
  assert.equal(truncated.truncated, true);
  assert.equal(truncated.truncatedReason, 'max_records');

  const exact = await dc.queryTraceLogs({ ...q(), maxRecords: 2 }, {
    allowedOrigins: [ORG],
    fetchPage: async () => ({
      value: [{ plugintracelogid: '1' }, { plugintracelogid: '2' }],
    }),
  });
  assert.equal(exact.truncated, false);

  const withNext = await dc.queryTraceLogs({ ...q(), maxRecords: 2 }, {
    allowedOrigins: [ORG],
    fetchPage: async () => ({
      value: [{ plugintracelogid: '1' }, { plugintracelogid: '2' }],
      '@odata.nextLink': 'https://org.crm.dynamics.com/api/data/v9.2/plugintracelogs?$skiptoken=next',
    }),
  });
  assert.equal(withNext.truncated, true);
  assert.equal(withNext.truncatedReason, 'max_records');

  // 时间预算：now 每次调用递增，第二次超过预算
  let tick = 0;
  const budget = await dc.queryTraceLogs(q(), {
    allowedOrigins: [ORG],
    timeBudgetMs: 100,
    now: () => {
      const v = tick;
      tick += 80;
      return v;
    },
    fetchPage: async () => ({
      value: [{ plugintracelogid: '1' }],
      '@odata.nextLink': 'https://org.crm.dynamics.com/api/data/v9.2/plugintracelogs?$skiptoken=next',
    }),
  });
  assert.equal(budget.truncated, true);
  assert.equal(budget.truncatedReason, 'time_budget');

  // 取消
  await assert.rejects(
    () => dc.queryTraceLogs(q(), {
      allowedOrigins: [ORG],
      signal: { aborted: true },
      fetchPage: async () => { throw new Error('should not fetch'); },
    }),
    (err) => err.kind === errors.KINDS.CANCELLED,
  );
});

test('queryTraceLogs 拒绝跨域 nextLink', async () => {
  await assert.rejects(
    () => dc.queryTraceLogs(q(), {
      allowedOrigins: [ORG],
      fetchPage: async () => ({
        value: [{ plugintracelogid: '1' }],
        '@odata.nextLink': 'https://evil.example.com/api/data/v9.2/plugintracelogs?$skiptoken=1',
      }),
    }),
    /不同源/,
  );
});

test('fetchTimeline 使用 $top=200、createdon asc 与注解 Prefer，支持 400 降级', async () => {
  const calls = [];
  let tick = 1000;
  const out = await dc.fetchTimeline('12345678-1234-1234-1234-123456789012', {
    now: () => {
      const v = tick;
      tick += 42;
      return v;
    },
    fetchPage: async (relativePath, { headers }) => {
      calls.push({ relativePath, headers });
      if (calls.length === 1) {
        const err = new Error("HTTP 400: Could not find a property named 'profile'");
        err.statusCode = 400;
        throw err;
      }
      return { value: [{ plugintracelogid: 't1', createdon: '2026-12-20T10:00:00Z' }] };
    },
  });
  assert.equal(calls.length, 2);
  assert.equal(out.count, 1);
  assert.equal(out.usedFallbackSelect, true);
  assert.equal(out.elapsedMs, 42);
  assert.ok(calls[0].relativePath.includes('$top=200'));
  assert.ok(calls[0].relativePath.includes(encodeURIComponent('createdon asc')));
  assert.ok(calls[0].relativePath.includes(encodeURIComponent('correlationid eq 12345678-1234-1234-1234-123456789012')));
  assert.equal(calls[0].headers.Prefer, dc.PREFER_ANNOTATIONS_HEADER);
  assert.ok(!calls[1].relativePath.includes('profile'));
  assert.ok(calls[1].relativePath.includes('$top=200'));
});
