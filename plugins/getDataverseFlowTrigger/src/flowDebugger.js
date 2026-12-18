'use strict';

/**
 * flowDebugger.js
 * Orchestration layer: combines api + query + failures into one call each.
 *
 * Examples:
 *   debug({ flowId, recordId: { value: guid, scope: 'both' } })
 *   debug({ flowId, trigger: { values: ['TableName', 'TableId'] } })
 *   debug({ flowId, runId, action: { name: 'List_rows' } })
 *   debug({ flowId, runs: { top: 5000, status: 'Succeeded' }, action: { contains: id } })
 *   failures({ flowId, from: '20261101 0000', to: '20261113 2359' })
 */

const path = require('path');
const { getToken } = require('./auth');
const { PowerAutomateApi } = require('./powerAutomateApi');
const query = require('./query');
const failures = require('./failures');
const toolbox = require(path.resolve(__dirname, '..', '..', '..', 'src', 'Toolbox.NodeBridge', 'toolbox-client'));

async function createApi(cfgOverride = {}) {
  if (toolbox.isPluginMode()) {
    const connCtx = await toolbox.getConnectionContext('active');
    const conn = connCtx && connCtx.connection;
    const cloud = connCtx && connCtx.cloud;
    if (!conn) {
      throw new Error('工作台尚未连接任何环境，请先在顶部连接栏连接一个 Online 环境。');
    }
    if (conn.environmentType === 'OnPremises' || !cloud || !cloud.powerAutomateApiBase) {
      throw new Error('当前工作台连接为 On-Premises 本地版，Power Automate 云端流仅支持 Online 环境，请在顶部切换到 Online 连接。');
    }
    const tokRes = await toolbox.getToken('active', 'powerautomate', cfgOverride.allowInteractive === true);
    if (!tokRes || !tokRes.accessToken) {
      throw new Error('无法从工作台获取 Power Automate 访问令牌，请重新连接该 Online 环境。');
    }
    const environment = cfgOverride.environment || conn.powerAutomateEnvId || '';
    const merged = {
      ...cfgOverride,
      environment,
      cloud: {
        apiBase: cloud.powerAutomateApiBase,
        portalBase: cloud.portalBaseUrl,
      },
    };
    return { api: new PowerAutomateApi(tokRes.accessToken, cloud.powerAutomateApiBase, environment), cfg: merged };
  }

  // allowInteractive:false → never start a login on the caller's behalf.
  // The HTTP server uses it so a query can't pop a browser window; the page
  // owns the login (same browser, same signed-in account).
  const { token, cfg } = await getToken({ allowInteractive: cfgOverride.allowInteractive !== false });
  const merged = { ...cfg, ...cfgOverride };
  const environment = cfgOverride.environment || cfg.environment;
  if (!environment) throw new Error('environment is required (config.json or options)');
  return { api: new PowerAutomateApi(token, merged.cloud.apiBase, environment), cfg: merged };
}

/**
 * Normalise the many ways callers express "find runs by record id".
 *
 * Accepted shapes:
 *   opts.recordId = '<guid>'                  -> scope opts.recordScope || 'both'
 *   opts.recordId = { value, scope }          -> explicit
 *   opts.trigger.recordId = '<guid>'          -> legacy trigger payload scan
 * Returns null when no record-id search was requested.
 */
function normalizeRecordSpec(opts) {
  const rec = opts.recordId;
  if (rec && typeof rec === 'object' && rec.value) {
    return { value: rec.value, scope: rec.scope || opts.recordScope || 'both' };
  }
  if (typeof rec === 'string' && rec.trim()) {
    return { value: rec.trim(), scope: opts.recordScope || 'both' };
  }
  if (opts.trigger && opts.trigger.recordId) {
    return { value: opts.trigger.recordId, scope: 'trigger' };
  }
  return null;
}

/**
 * @param {object} opts
 *   flowId     (required)
 *   environment (optional, falls back to config.json)
 *   runId      (optional) -> inspect a specific run
 *   orderBy    (optional) 'asc' | 'desc' 拉取 run 时按开始时间排序（默认 desc，最新在前）
 *   recordId   (optional) '<guid>' | { value, scope }  记录 ID 搜索，
 *              scope: 'trigger'（仅 Trigger 载荷）| 'action'（仅 Action 载荷）| 'both'（默认，并集）
 *   recordScope (optional) 与 recordId 字符串配合使用
 *   trigger    (optional) { values: [] }  Trigger 载荷多值 AND 匹配
 *   runs       (optional) { top, status, orderBy }
 *   action     (optional) { index } | { name } | { contains }
 *   onProgress (optional) callback
 */
async function debug(opts) {
  const { flowId } = opts;
  if (!flowId) throw new Error('debug(): flowId is required');

  const { api } = await createApi(opts);
  const onProgress = opts.onProgress || (() => {});
  const orderBy = opts.orderBy || (opts.runs && opts.runs.orderBy) || 'desc';
  const runWindow = {
    flowId,
    top: (opts.runs && opts.runs.top) || 5000,
    orderBy,
    status: (opts.runs && opts.runs.status) || null,
    from: opts.from || null,
    to: opts.to || null,
    concurrency: opts.concurrency || 8,
    onProgress,
  };
  const result = { flowId, matchedRuns: [] };
  const recordSpec = normalizeRecordSpec(opts);

  // Case 1: specific run given -> skip run search
  if (opts.runId) {
    const run = await api.getRun(flowId, opts.runId);
    result.matchedRuns.push(query.runSummary(run));
  } else if (recordSpec) {
    // Case 2: record id search — scope decides trigger payload / action payloads / both
    const r = await query.findRunsByRecordId(api, {
      ...runWindow,
      recordId: recordSpec.value,
      scope: recordSpec.scope,
      deepBoth: !!opts.deepBoth,
    });
    result.totalRuns = r.totalRuns;
    result.scanned = r.scanned;
    result.matchedRuns = r.matched;
    result.recordScope = recordSpec.scope;
  } else if (opts.trigger && opts.trigger.values && opts.trigger.values.length) {
    // Case 3: find runs whose trigger payload contains ALL given values
    // (e.g. manual trigger: body.text = TableName, body.text_1 = TableId)
    const r = await query.findRunsByTriggerValues(api, { ...runWindow, values: opts.trigger.values });
    result.totalRuns = r.totalRuns;
    result.scanned = r.scanned;
    result.matchedRuns = r.matched;
  } else if (opts.action && opts.action.contains) {
    // Case 4: find runs where any action payload contains text
    const r = await query.findRunsByActionText(api, { ...runWindow, text: opts.action.contains });
    result.totalRuns = r.totalRuns;
    result.scanned = r.scanned;
    result.matchedRuns = r.matched;
    // contains-scan already pinpoints actions; still fetch details below if requested
  } else {
    // Case 5: just list runs (status/time window + order honored client-side,
    // because the runs API ignores $orderby and only $filters on bare fields)
    const { runs, seen } = await query.fetchRunsInWindow(api, {
      flowId,
      top: runWindow.top,
      orderBy,
      status: runWindow.status,
      from: runWindow.from,
      to: runWindow.to,
      onProgress,
    });
    result.totalRuns = seen;
    result.matchedRuns = runs.map(query.runSummary);
    return result;
  }

  // Attach action details to matched runs when requested.
  // Note: contains/record scans already pin hitActions per run, so only
  // fetch payloads again for the explicit runId path.
  const wantAction = opts.action && (opts.action.index || opts.action.name);
  const wantContainsDetail = opts.action && opts.action.contains && opts.runId;
  if (wantAction || wantContainsDetail) {
    for (const run of result.matchedRuns) {
      if (opts.action.index) {
        run.action = await query.getNthAction(api, { flowId, runId: run.runId, index: opts.action.index });
      } else if (opts.action.name) {
        run.action = await query.getActionByName(api, { flowId, runId: run.runId, name: opts.action.name });
      } else if (opts.action.contains) {
        run.actions = await query.findActionsByText(api, {
          flowId, runId: run.runId, text: opts.action.contains,
        });
      }
    }
  }

  return result;
}

/**
 * Failure summary for a run window.
 *
 * @param {object} opts { flowId, environment, runs: { top, status, orderBy }, from, to, concurrency, onProgress }
 */
async function collectFailureSummary(opts) {
  const { flowId } = opts;
  if (!flowId) throw new Error('failures(): flowId is required');
  const { api, cfg } = await createApi(opts);
  const summary = await failures.collectFailures(api, {
    flowId,
    top: (opts.runs && opts.runs.top) || 5000,
    orderBy: (opts.runs && opts.runs.orderBy) || opts.orderBy || 'desc',
    status: (opts.runs && opts.runs.status) || opts.status || 'Failed',
    from: opts.from || null,
    to: opts.to || null,
    concurrency: opts.concurrency || 8,
    onProgress: opts.onProgress,
    signal: opts.signal,
  });
  return { summary, api, cfg };
}

module.exports = { debug, collectFailureSummary, createApi, normalizeRecordSpec };
