'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { McpDataverseClient, McpUnavailableError, UnavailableDataSource } = require('../src/mcpDataverseClient');

function startBridge(handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', async () => {
        let parsed = null;
        try { parsed = JSON.parse(body || '{}'); } catch { parsed = null; }
        const result = await handler(parsed, req);
        res.writeHead(result.status || 200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result.body));
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

test('未启用 MCP 时 probe 返回不可用并说明原因', async () => {
  const client = new McpDataverseClient({ enabled: false });
  const probe = await client.probe();
  assert.equal(probe.available, false);
  assert.match(probe.reason, /未启用/);
  assert.match(probe.reason, /无法直接调用当前会话的 MCP 工具/);
});

test('启用但没有桥接端点时 probe 明确要求配置端点', async () => {
  const client = new McpDataverseClient({ enabled: true });
  assert.equal(client.bridgeUrl, null);
  const probe = await client.probe();
  assert.equal(probe.available, false);
  assert.match(probe.reason, /桥接端点/);
});

test('桥接不可用时不抛未捕获异常，而是给出原因', async () => {
  const client = new McpDataverseClient({ enabled: true, bridgeUrl: 'http://127.0.0.1:1', timeoutMs: 800 });
  const probe = await client.probe();
  assert.equal(probe.available, false);
  assert.match(probe.reason, /MCP 桥接/);
});

test('可用桥接：probe 成功，flows / env vars / conn refs / deps 正常映射', async () => {
  const { server, url } = await startBridge((payload) => {
    if (payload.operation === 'ping') return { body: { ok: true, data: { pong: true } } };
    if (payload.operation === 'flows.list') {
      return {
        body: {
          ok: true,
          data: [
            { name: 'PE_ClosePeriod', state: 'Activated', workflowId: 'wf-1' },
            { name: 'PE_SendReminder', state: 'Stopped' },
          ],
        },
      };
    }
    if (payload.operation === 'environmentVariables.list') {
      return { body: { ok: true, data: [{ schemaName: 'cr_ApiBaseUrl', currentValue: 'https://x', hasCurrentValue: true }] } };
    }
    if (payload.operation === 'connectionReferences.list') {
      return { body: { ok: true, data: [{ logicalName: 'cr_shared', connectionId: 'conn-1' }] } };
    }
    if (payload.operation === 'solution.dependencies') {
      return {
        body: {
          ok: true,
          data: { dependencies: [{ required: 'cr_period', type: 'Entity' }], missingDependencies: ['msdyn_FieldService'] },
        },
      };
    }
    return { status: 400, body: { ok: false, error: { message: `unknown operation ${payload.operation}` } } };
  });

  try {
    const client = new McpDataverseClient({ enabled: true, bridgeUrl: url, environmentId: 'env-1' });
    const probe = await client.probe();
    assert.equal(probe.available, true, probe.reason);

    const flows = await client.getFlows();
    assert.equal(flows.available, true);
    assert.equal(flows.items.length, 2);
    assert.equal(flows.items[0].enabled, true);
    assert.equal(flows.items[1].enabled, false);

    const vars = await client.getEnvironmentVariables();
    assert.equal(vars.items[0].hasCurrentValue, true);

    const refs = await client.getConnectionReferences();
    assert.equal(refs.items[0].isBound, true);

    const deps = await client.getSolutionDependencies('ContosoClosing');
    assert.equal(deps.available, true);
    assert.deepEqual(deps.missing.map((d) => d.required), ['msdyn_FieldService']);
    assert.equal(deps.deps.length, 2);
  } finally {
    server.close();
  }
});

test('桥接返回 500 时 probe 报不可用，调用抛 McpUnavailableError', async () => {
  const { server, url } = await startBridge(() => ({ status: 500, body: { ok: false, error: { message: 'boom' } } }));
  try {
    const client = new McpDataverseClient({ enabled: true, bridgeUrl: url, timeoutMs: 2000 });
    const probe = await client.probe();
    assert.equal(probe.available, false);
    assert.match(probe.reason, /500|boom/);
    await assert.rejects(() => client.getFlows(), (e) => e instanceof McpUnavailableError);
  } finally {
    server.close();
  }
});

test('桥接返回非 JSON 时不静默当成功', async () => {
  const { server, url } = await startBridge(() => ({ status: 200, body: 'not-json' }));
  try {
    const client = new McpDataverseClient({ enabled: true, bridgeUrl: url });
    const probe = await client.probe();
    assert.equal(probe.available, false);
    assert.match(probe.reason, /非 JSON|非对象/);
  } finally {
    server.close();
  }
});

test('describe() 暴露能力边界供报告展示', () => {
  const client = new McpDataverseClient({ enabled: false, environmentId: 'env-1' });
  const desc = client.describe();
  assert.equal(desc.kind, 'mcp');
  assert.equal(desc.enabled, false);
  assert.equal(desc.bridgeConfigured, false);
  assert.match(desc.note, /无法直接调用/);
});

test('UnavailableDataSource 对每个查询都返回不可用', async () => {
  const ds = new UnavailableDataSource('没有证据');
  for (const fn of ['getFlows', 'getEnvironmentVariables', 'getConnectionReferences', 'getSolution', 'getSolutionDependencies']) {
    const res = await ds[fn]('x');
    assert.equal(res.available, false);
    assert.match(res.reason, /没有证据/);
  }
});
