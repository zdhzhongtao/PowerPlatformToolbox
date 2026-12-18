'use strict';

/**
 * server.js — tiny zero-dependency HTTP server.
 * Serves the UI (public/index.html) and JSON endpoints that reuse the
 * existing query / failures / report logic.
 *
 *   node server.js           -> http://127.0.0.1:3457 (http://localhost:3457)
 *
 * Endpoints
 *   GET  /api/config            resolved defaults + auth state for the UI
 *   GET  /api/login/status      current interactive login state + cache
 *   POST /api/login             start interactive login (returns 202)
 *   POST /api/logout            clear local token cache
 *   POST /api/account/switch    switch active cached account
 *   GET  /api/auth/diagnose     explain why login endpoints / TLS fail
 *   POST /api/parse-link        portal URL -> environment / flow / run ids
 *   GET  /api/environments      list accessible Power Automate environments
 *   GET  /api/flows             list flows in an environment
 *   GET  /api/run               inspect a single run + all actions (schemaVersion 1.0)
 *   POST /api/search            run payload search (time / trigger / action / recordId)
 *   POST /api/failures          clustered failure summary for a run window
 *   POST /api/report            render failure report (html | md); reuses cached summary when passed
 *   GET  /api/progress          poll progress of an in-flight search / failure scan
 *   POST /api/cancel            cancel an in-flight search / failure scan
 */

const http = require('http');
const path = require('path');
const fs = require('fs');
const { URL } = require('url');

// 必须在任何出站请求之前：企业 VPN / 代理会把 TLS 链换成自家根证书，
// Node 默认只信任自带的 Mozilla CA 列表，会误报 SELF_SIGNED_CERT_IN_CHAIN。
const tlsGuard = require('./src/tls');
const trust = tlsGuard.enableSystemTrust();

const auth = require('./src/auth');
const { loadConfig } = require('./src/auth');
const { createApi, collectFailureSummary } = require('./src/flowDebugger');
const query = require('./src/query');
const portalLink = require('./src/portalLink');
const report = require('./src/report');
const { classifyError } = require('./src/errors');
const { createRunLog } = require('./src/runlog');
const toolbox = require(path.resolve(__dirname, '..', '..', 'src', 'Toolbox.NodeBridge', 'toolbox-client'));

async function hostedAuthPayload() {
  try {
    const connCtx = await toolbox.getConnectionContext('active');
    const c = connCtx && connCtx.connection;
    const cloud = connCtx && connCtx.cloud;
    if (!c) {
      return {
        hostedInToolbox: true,
        status: 'idle',
        hostedConnection: null,
        message: '工作台尚未连接环境，请先在顶部连接栏连接 Online 环境',
      };
    }
    if (c.environmentType === 'OnPremises') {
      return {
        hostedInToolbox: true,
        status: 'error',
        hostedConnection: c,
        message: '当前为 OP 本地版连接（Power Automate 云端流仅支持 Online）',
        hint: '请在顶部连接栏切换到 Online 环境',
      };
    }
    return {
      hostedInToolbox: true,
      status: 'ok',
      account: c.userDisplayName,
      hostedConnection: c,
      cloud,
      cache: { cached: true, expired: false, username: c.userDisplayName, accounts: [c.userDisplayName] },
    };
  } catch {
    return {
      hostedInToolbox: true,
      status: 'idle',
      hostedConnection: null,
      message: '工作台尚未连接环境',
    };
  }
}

const runlog = createRunLog({ app: 'getDataverseFlowTrigger' });

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT) || 3457;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DEFAULT_BODY_LIMIT = 256 * 1024;
const REPORT_BODY_LIMIT = 15 * 1024 * 1024;

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, contentType, body) {
  res.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
  res.end(body);
}

function sendFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
  }[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' });
  fs.createReadStream(filePath).pipe(res);
}

function readBody(req, limit = DEFAULT_BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        const err = new Error('请求体过大');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (e) {
        reject(new Error('invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

// ------------------------------------------------------------- login state
//
// MSAL interactive login blocks until the user finishes (or times out) in the
// browser, which can take minutes. The HTTP endpoints therefore never wait:
// POST /api/login starts it and the page polls /api/login/status.
// The state machine itself lives in src/loginController.js so it can be tested
// without a browser.
const { createLoginController } = require('./src/loginController');

const login = createLoginController({
  getToken: (opts) => auth.getToken(opts),
  classifyError,
  accountInfo: auth.accountInfo,
  timeoutMs: 180000,
});

// ------------------------------------------------------------- job progress
// Track active search/failure jobs by client-supplied jobId so the UI can show
// real progress ("已拉取 X 条 → 扫描 Y/Z") and cancel long scans.
const activeJobs = new Map(); // jobId -> { controller, phase, fetched, checked, total, cancelled, updatedAt }

function startJob(jobId) {
  const id = jobId ? String(jobId).slice(0, 64) : null;
  const controller = new AbortController();
  const state = {
    controller,
    phase: 'starting',
    fetched: 0,
    checked: 0,
    total: 0,
    cancelled: false,
    done: false,
    updatedAt: Date.now(),
  };
  if (id) activeJobs.set(id, state);

  const onProgress = (p) => {
    if (typeof p === 'number') {
      state.phase = 'fetching';
      state.fetched = p;
    } else if (p && p.phase) {
      state.phase = p.phase;
      state.checked = p.checked || 0;
      state.total = p.total || 0;
    }
    state.updatedAt = Date.now();
  };

  const finish = () => {
    state.done = true;
    state.updatedAt = Date.now();
    if (id) {
      const t = setTimeout(() => {
        if (activeJobs.get(id) === state) activeJobs.delete(id);
      }, 30_000);
      if (t.unref) t.unref();
    }
  };

  return { id, state, signal: controller.signal, onProgress, finish };
}

function buildWarnings({ api, scanErrors, cancelled } = {}) {
  const warnings = [];
  if (cancelled) {
    warnings.push({
      kind: 'cancelled',
      message: '扫描已中途取消，下方仅为取消前已处理部分的结果。',
    });
  }
  if (api && Array.isArray(api.payloadErrors) && api.payloadErrors.length) {
    warnings.push({
      kind: 'payload',
      host: api.payloadErrors[0].host,
      message: `有 ${api.payloadErrors.length} 个载荷域名抓取失败，命中的 Run 可能不全：${api.payloadErrors[0].message}`,
    });
  }
  if (scanErrors && scanErrors.count > 0) {
    warnings.push({
      kind: 'scan',
      count: scanErrors.count,
      message: `有 ${scanErrors.count} 个 Run 扫描失败（${scanErrors.sample || '未知错误'}），结果可能不完整。`,
    });
  }
  return warnings;
}

/** Resolve flow/environment + defaults shared by every endpoint. */
function resolveScope(body, cfg) {
  return {
    flowId: body.flowId || cfg.flowId,
    environment: body.environment || cfg.environment,
    top: Math.max(1, Number(body.top) || (cfg.defaults && cfg.defaults.top) || 5000),
    concurrency: Math.min(32, Math.max(1, Number(body.concurrency) || 8)),
    orderBy: (body.orderBy === 'asc' || body.orderBy === 'desc')
      ? body.orderBy
      : (cfg.defaults && cfg.defaults.orderBy) || 'desc',
  };
}

async function resolveDisplayNames(api, flowId) {
  const [flowName, environmentName] = await Promise.all([
    api.getFlow(flowId).then((f) => (f.properties && f.properties.displayName) || null).catch(() => null),
    api.getEnvironment().then((e) => (e.properties && e.properties.displayName) || null).catch(() => null),
  ]);
  return { flowName, environmentName };
}

/**
 * POST /api/search
 * Every matchType searches the Power Automate RUN PAYLOAD. None talks to Dataverse.
 */
async function handleSearch(req, res) {
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, e.statusCode || 400, { error: e.message }); }

  const cfg = loadConfig();
  const { flowId, environment, top, concurrency, orderBy } = resolveScope(body, cfg);
  if (!flowId) return sendJson(res, 400, { error: 'flowId required' });
  if (!environment) return sendJson(res, 400, { error: 'environment required' });

  const timeCheck = query.validateTimeRange({ from: body.from || null, to: body.to || null });
  if (!timeCheck.ok) return sendJson(res, 400, { error: timeCheck.error, kind: 'bad_request' });

  const matchType = body.matchType || 'trigger';
  if (!['time', 'trigger', 'action', 'recordId'].includes(matchType)) {
    return sendJson(res, 400, { error: `unknown matchType: ${matchType}` });
  }

  let api;
  try {
    ({ api } = await createApi({ environment, allowInteractive: false }));
  } catch (e) {
    const c = classifyError(e);
    return sendJson(res, c.status, {
      error: c.message,
      kind: c.kind,
      hint: c.hint,
    });
  }

  const job = startJob(body.jobId);
  const common = {
    flowId,
    top,
    concurrency,
    orderBy,
    status: body.status || null,
    from: body.from || null,
    to: body.to || null,
    onProgress: job.onProgress,
    signal: job.signal,
  };

  try {
    let r;
    let recordScope = null;
    if (matchType === 'time') {
      r = await query.listRunsInWindow(api, common);
    } else if (matchType === 'trigger') {
      const values = Array.isArray(body.values) ? body.values.filter(Boolean) : [];
      if (!values.length) return sendJson(res, 400, { error: 'values required for trigger match' });
      r = await query.findRunsByTriggerValues(api, { ...common, values });
    } else if (matchType === 'action') {
      if (!body.contains) return sendJson(res, 400, { error: 'contains required for action match' });
      r = await query.findRunsByActionText(api, { ...common, text: body.contains });
    } else if (matchType === 'recordId') {
      const recordId = body.recordId || body.contains;
      if (!recordId) return sendJson(res, 400, { error: 'recordId required for recordId match' });
      recordScope = ['both', 'trigger', 'action'].includes(body.recordScope) ? body.recordScope : 'both';
      r = await query.findRunsByRecordId(api, { ...common, recordId, scope: recordScope });
    }

    const portalBase = auth.portalBaseFor(cfg);
    const matchedRuns = (r.matched || []).map((m) => ({
      ...m,
      url: report.buildRunUrl({ environment, flowId, runId: m.runId, portalBase }),
    }));
    const names = await resolveDisplayNames(api, flowId);
    const warnings = buildWarnings({ api, scanErrors: r.scanErrors, cancelled: r.cancelled });

    return sendJson(res, 200, {
      flowId,
      environment,
      portalBase,
      matchType,
      recordScope,
      totalRuns: r.totalRuns,
      scanned: r.scanned,
      matched: matchedRuns.length,
      matchedRuns,
      cancelled: Boolean(r.cancelled),
      warnings,
      ...names,
    });
  } catch (e) {
    const c = classifyError(e);
    return sendJson(res, c.status, { error: c.message, kind: c.kind, hint: c.hint });
  } finally {
    job.finish();
  }
}

/**
 * POST /api/failures
 * body: { flowId, environment, from, to, status, top, orderBy, concurrency, jobId }
 * Response: clustered failure summary + per-cluster run links.
 */
async function handleFailures(req, res) {
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, e.statusCode || 400, { error: e.message }); }

  const cfg = loadConfig();
  const { flowId, environment, top, concurrency, orderBy } = resolveScope(body, cfg);
  if (!flowId) return sendJson(res, 400, { error: 'flowId required' });
  if (!environment) return sendJson(res, 400, { error: 'environment required' });

  const timeCheck = query.validateTimeRange({ from: body.from || null, to: body.to || null });
  if (!timeCheck.ok) return sendJson(res, 400, { error: timeCheck.error, kind: 'bad_request' });

  const job = startJob(body.jobId);
  try {
    const { summary, api } = await collectFailureSummary({
      flowId,
      environment,
      allowInteractive: false,
      from: body.from || null,
      to: body.to || null,
      concurrency,
      onProgress: job.onProgress,
      signal: job.signal,
      runs: { top, status: body.status || 'Failed', orderBy },
    });
    const portalBase = auth.portalBaseFor(cfg);
    const names = await resolveDisplayNames(api, flowId);
    const clusters = summary.clusters.map((c) => ({
      ...c,
      runIds: c.runIds.map((r) => ({
        ...r,
        url: report.buildRunUrl({ environment, flowId, runId: r.runId, portalBase }),
      })),
    }));
    const warnings = buildWarnings({ api, scanErrors: summary.scanErrors, cancelled: summary.cancelled });

    return sendJson(res, 200, {
      flowId,
      environment,
      portalBase,
      from: body.from || null,
      to: body.to || null,
      status: body.status || 'Failed',
      orderBy,
      totalRuns: summary.totalRuns,
      scanned: summary.scanned,
      failedRuns: summary.failedRuns,
      clusterCount: clusters.length,
      clusters,
      cancelled: Boolean(summary.cancelled),
      warnings,
      ...names,
    });
  } catch (e) {
    const c = classifyError(e);
    return sendJson(res, c.status, { error: `failure summary failed: ${c.message}`, kind: c.kind, hint: c.hint });
  } finally {
    job.finish();
  }
}

/**
 * POST /api/report
 * Supports two modes:
 *   1. Pre-computed `body.summary` (from a just-finished /api/failures call): renders
 *      HTML / Markdown immediately without re-scanning Power Automate.
 *   2. Fresh scan (no `body.summary`): runs collectFailureSummary with allowInteractive:false.
 */
async function handleReport(req, res) {
  let body;
  try { body = await readBody(req, REPORT_BODY_LIMIT); } catch (e) {
    return sendJson(res, e.statusCode || 400, { error: e.message });
  }

  const cfg = loadConfig();
  const portalBase = auth.portalBaseFor(cfg);
  const { flowId, environment, top, concurrency, orderBy } = resolveScope(body, cfg);
  if (!flowId) return sendJson(res, 400, { error: 'flowId required' });
  if (!environment) return sendJson(res, 400, { error: 'environment required' });
  const format = String(body.format || 'html').toLowerCase();

  try {
    let summary;
    let names = { flowName: body.flowName || null, environmentName: body.environmentName || null };
    let extraNotes = [];

    if (body.summary && Array.isArray(body.summary.clusters)) {
      summary = body.summary;
      if (Array.isArray(body.warnings)) {
        extraNotes = body.warnings.map((w) => w && w.message).filter(Boolean);
      }
    } else {
      const timeCheck = query.validateTimeRange({ from: body.from || null, to: body.to || null });
      if (!timeCheck.ok) return sendJson(res, 400, { error: timeCheck.error, kind: 'bad_request' });

      const collected = await collectFailureSummary({
        flowId,
        environment,
        allowInteractive: false,
        from: body.from || null,
        to: body.to || null,
        concurrency,
        runs: { top, status: body.status || 'Failed', orderBy },
      });
      summary = collected.summary;
      names = await resolveDisplayNames(collected.api, flowId);
      extraNotes = buildWarnings({
        api: collected.api,
        scanErrors: summary.scanErrors,
        cancelled: summary.cancelled,
      }).map((w) => w.message);
    }

    const notes = [...extraNotes];
    if (summary.scanned === 0) notes.push('所选时间范围内没有可扫描的 Run，请检查时间范围与状态过滤。');
    if (summary.totalRuns > summary.scanned) notes.push(`共拉取 ${summary.totalRuns} 个 Run，本次扫描 ${summary.scanned} 个（受「最多拉取 Run 数」限制）。`);

    const data = report.buildReportData({
      summary: { ...summary, notes },
      meta: {
        flowId,
        flowName: names.flowName,
        environment,
        environmentName: names.environmentName,
        portalBase,
        from: body.from || null,
        to: body.to || null,
        status: body.status || 'Failed',
        orderBy,
      },
    });

    if (format === 'md' || format === 'markdown') {
      return sendText(res, 200, 'text/markdown; charset=utf-8', report.renderMarkdown(data));
    }
    return sendText(res, 200, 'text/html; charset=utf-8', report.renderHtml(data));
  } catch (e) {
    const c = classifyError(e);
    return sendJson(res, c.status, { error: `report failed: ${c.message}`, kind: c.kind, hint: c.hint });
  }
}

/**
 * GET /api/run?environment=...&flowId=...&runId=...&payloads=1
 * Inspect a single Run + Trigger + all Actions (schemaVersion 1.0, ready for flowRunPayloadComparer).
 */
async function handleRunDetail(req, res, u) {
  const cfg = loadConfig();
  const environment = (u.searchParams.get('environment') || cfg.environment || '').trim();
  const flowId = (u.searchParams.get('flowId') || cfg.flowId || '').trim();
  const runId = (u.searchParams.get('runId') || '').trim();
  const includeActionPayloads = u.searchParams.get('payloads') !== '0';

  if (!environment) return sendJson(res, 400, { error: 'environment required' });
  if (!flowId) return sendJson(res, 400, { error: 'flowId required' });
  if (!runId) return sendJson(res, 400, { error: 'runId required' });

  let api;
  try {
    ({ api } = await createApi({ environment, allowInteractive: false }));
  } catch (e) {
    const c = classifyError(e);
    return sendJson(res, c.status, { error: c.message, kind: c.kind, hint: c.hint });
  }

  try {
    const [detail, names] = await Promise.all([
      query.getRunDetail(api, { flowId, runId, includeActionPayloads }),
      resolveDisplayNames(api, flowId),
    ]);
    const portalBase = auth.portalBaseFor(cfg);
    const url = report.buildRunUrl({ environment, flowId, runId: detail.runId || runId, portalBase });
    const warnings = buildWarnings({ api });
    if (detail.actionsError) {
      warnings.push({ kind: 'actions', message: `Action 列表读取失败：${detail.actionsError}` });
    }
    return sendJson(res, 200, {
      ...detail,
      environment,
      environmentName: names.environmentName,
      flowName: names.flowName,
      portalBase,
      portalUrl: url,
      url,
      warnings,
    });
  } catch (e) {
    const c = classifyError(e);
    return sendJson(res, c.status, { error: c.message, kind: c.kind, hint: c.hint });
  }
}

/** GET /api/environments — list accessible Power Automate environments. */
async function handleListEnvironments(req, res) {
  let api;
  try {
    ({ api } = await createApi({ allowInteractive: false }));
  } catch (e) {
    const c = classifyError(e);
    return sendJson(res, c.status, { error: c.message, kind: c.kind, hint: c.hint });
  }
  try {
    const raw = await api.listEnvironments();
    const environments = raw.map((e) => ({
      id: e.name,
      displayName: (e.properties && e.properties.displayName) || e.name,
      isDefault: Boolean(e.properties && e.properties.isDefault),
      sku: (e.properties && e.properties.environmentSku) || null,
    })).sort((a, b) => String(a.displayName).localeCompare(String(b.displayName)));
    return sendJson(res, 200, { environments });
  } catch (e) {
    const c = classifyError(e);
    return sendJson(res, c.status, { error: c.message, kind: c.kind, hint: c.hint });
  }
}

/** GET /api/flows?environment=... — list flows in one environment. */
async function handleListFlows(req, res, u) {
  const cfg = loadConfig();
  const environment = (u.searchParams.get('environment') || cfg.environment || '').trim();
  if (!environment) return sendJson(res, 400, { error: 'environment required' });

  let api;
  try {
    ({ api } = await createApi({ environment, allowInteractive: false }));
  } catch (e) {
    const c = classifyError(e);
    return sendJson(res, c.status, { error: c.message, kind: c.kind, hint: c.hint });
  }
  try {
    const raw = await api.listFlows({ maxItems: 500 });
    const flows = raw.map((f) => ({
      id: f.name,
      displayName: (f.properties && f.properties.displayName) || f.name,
      state: (f.properties && f.properties.state) || null,
      lastModifiedTime: (f.properties && f.properties.lastModifiedTime) || null,
    })).sort((a, b) => String(a.displayName).localeCompare(String(b.displayName)));
    return sendJson(res, 200, { environment, flows });
  } catch (e) {
    const c = classifyError(e);
    return sendJson(res, c.status, { error: c.message, kind: c.kind, hint: c.hint });
  }
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${HOST}:${PORT}`);
  const startedAt = Date.now();
  res.on('finish', () => {
    runlog.event('http', {
      method: req.method,
      path: u.pathname,
      status: res.statusCode,
      ms: Date.now() - startedAt,
    });
  });

  if (u.pathname === '/api/search' && req.method === 'POST') return handleSearch(req, res);
  if (u.pathname === '/api/failures' && req.method === 'POST') return handleFailures(req, res);
  if (u.pathname === '/api/report' && req.method === 'POST') return handleReport(req, res);
  if (u.pathname === '/api/run' && req.method === 'GET') return handleRunDetail(req, res, u);
  if (u.pathname === '/api/environments' && req.method === 'GET') return handleListEnvironments(req, res);
  if (u.pathname === '/api/flows' && req.method === 'GET') return handleListFlows(req, res, u);

  if (u.pathname === '/api/progress' && req.method === 'GET') {
    const jobId = u.searchParams.get('jobId');
    const st = jobId ? activeJobs.get(jobId) : null;
    if (!st) return sendJson(res, 200, { found: false });
    return sendJson(res, 200, {
      found: true,
      phase: st.phase,
      fetched: st.fetched,
      checked: st.checked,
      total: st.total,
      cancelled: st.cancelled,
      done: st.done,
    });
  }

  if (u.pathname === '/api/cancel' && req.method === 'POST') {
    let jobId = u.searchParams.get('jobId');
    if (!jobId) {
      try { const b = await readBody(req); jobId = b.jobId; } catch { /* ignore */ }
    }
    const st = jobId ? activeJobs.get(jobId) : null;
    if (!st) return sendJson(res, 200, { ok: false, found: false });
    st.cancelled = true;
    st.controller.abort();
    return sendJson(res, 200, { ok: true, found: true });
  }

  if (u.pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, tool: 'getDataverseFlowTrigger', hostedInToolbox: toolbox.isPluginMode() });
  }

  if (u.pathname === '/api/config' && req.method === 'GET') {
    try {
      let cfg = {};
      try { cfg = loadConfig(); } catch { /* plugin mode allows missing config.json */ }
      if (toolbox.isPluginMode()) {
        const hAuth = await hostedAuthPayload();
        const hc = hAuth.hostedConnection;
        const hCloud = hAuth.cloud;
        return sendJson(res, 200, {
          environment: (hc && hc.powerAutomateEnvId) || cfg.environment || '',
          flowId: cfg.flowId || '',
          portalBase: (hCloud && hCloud.portalBaseUrl) || (cfg.cloud ? auth.portalBaseFor(cfg) : 'https://make.powerautomate.cn'),
          defaults: cfg.defaults || {},
          hostedInToolbox: true,
          auth: hAuth,
        });
      }
      return sendJson(res, 200, {
        environment: cfg.environment,
        flowId: cfg.flowId,
        portalBase: auth.portalBaseFor(cfg),
        defaults: cfg.defaults || {},
        auth: login.payload(),
      });
    } catch (e) {
      return sendJson(res, 500, { error: e.message });
    }
  }

  if (u.pathname === '/api/login/status' && req.method === 'GET') {
    if (toolbox.isPluginMode()) return sendJson(res, 200, await hostedAuthPayload());
    return sendJson(res, 200, login.payload());
  }

  if (u.pathname === '/api/account/switch' && req.method === 'POST') {
    let body;
    try { body = await readBody(req); } catch (e) { return sendJson(res, e.statusCode || 400, { error: e.message }); }
    try {
      auth.switchAccount(body.account || body.username || body.homeAccountId);
      login.reset();
      return sendJson(res, 200, { ok: true, ...login.payload() });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (u.pathname === '/api/auth/diagnose' && req.method === 'GET') {
    try {
      const cfg = loadConfig();
      const probe = await auth.probeAuthority(cfg);
      const apiHost = auth.apiHostFor(cfg);
      const peer = await tlsGuard.probePeer(apiHost);
      return sendJson(res, 200, {
        ok: probe.ok,
        probe,
        summary: auth.describeProbe(probe),
        authority: cfg.cloud.authority,
        tenant: cfg.tenantId,
        resource: cfg.cloud.resource,
        apiHost,
        knownAuthorities: auth.knownAuthoritiesFor(cfg) || null,
        cache: auth.accountInfo(),
        tls: {
          trust: tlsGuard.trustState(),
          trustSummary: tlsGuard.describeTrust(),
          api: peer,
        },
      });
    } catch (e) {
      const c = classifyError(e);
      return sendJson(res, c.status, { ok: false, error: c.message, hint: c.hint });
    }
  }

  if (u.pathname === '/api/parse-link' && (req.method === 'POST' || req.method === 'GET')) {
    let raw = u.searchParams.get('url');
    if (req.method === 'POST') {
      let body;
      try { body = await readBody(req); } catch (e) { return sendJson(res, e.statusCode || 400, { ok: false, error: e.message }); }
      raw = body.url;
    }
    const parsed = portalLink.parsePortalLink(raw);
    return sendJson(res, parsed.ok ? 200 : 400, { ...parsed, summary: portalLink.describeParse(parsed) });
  }

  if (u.pathname === '/api/login' && req.method === 'POST') {
    const started = login.start();
    return sendJson(res, started ? 202 : 409, { ...login.payload(), alreadyRunning: !started });
  }

  if (u.pathname === '/api/logout' && req.method === 'POST') {
    try {
      await auth.logout();
    } catch (e) {
      return sendJson(res, 500, { error: e.message });
    }
    login.reset();
    return sendJson(res, 200, { ...login.payload(), ok: true });
  }

  // static
  if (req.method === 'GET') {
    const p = u.pathname === '/' ? '/index.html' : u.pathname;
    const filePath = path.normalize(path.join(PUBLIC_DIR, p));
    if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('forbidden'); }
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) return sendFile(res, filePath);
    res.writeHead(404); return res.end('not found');
  }

  res.writeHead(405); res.end('method not allowed');
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`Power Automate Flow Debugger UI: http://${HOST === '127.0.0.1' ? 'localhost' : HOST}:${PORT}`);
    if (trust.mode === 'system') console.log(`TLS：${tlsGuard.describeTrust(trust)}`);
    else if (trust.mode === 'failed' || trust.mode === 'unsupported') console.warn(`TLS 提醒：${tlsGuard.describeTrust(trust)}`);
    const info = auth.accountInfo();
    if (info.cached) {
      console.log(`已检测到登录缓存：${info.username || '(未知账号)'}${info.expired ? '（已过期，页面可一键重新登录）' : ''}`);
    } else {
      console.log('尚未登录：打开页面点「登录」，或运行 node src/cli.js login');
    }
  });
}

module.exports = { server, HOST, PORT, buildWarnings };
