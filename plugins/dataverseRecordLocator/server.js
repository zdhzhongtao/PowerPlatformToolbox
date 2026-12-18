'use strict';

/**
 * server.js — zero-dependency HTTP server for the locator UI.
 *
 *   node server.js          -> http://localhost:3463
 *
 * Read-only: every endpoint maps to a Dataverse read; there is no POST that
 * mutates Dataverse (template save/delete only touches the local JSON file).
 */

const http = require('http');
const path = require('path');
const fs = require('fs');
const { URL } = require('url');

const authMod = require('./src/auth');
const { DataverseRepository } = require('./src/dataverseRepository');
const templatesMod = require('./src/templates');
const querySpec = require('./src/querySpec');
const { buildRecordUrl } = require('./src/recordLinks');
const errors = require('./src/errors');
const { createRunLog } = require('./src/runlog');
const toolbox = require(path.resolve(__dirname, '..', '..', 'src', 'Toolbox.NodeBridge', 'toolbox-client'));
const { ToolboxDataverseRepository } = require('./src/toolboxAdapter');

const runlog = createRunLog({ app: 'dataverseRecordLocator' });

const PUBLIC_DIR = path.resolve(__dirname, 'public');
const MAX_BODY_BYTES = 256 * 1024;

const STATUS_BY_KIND = {
  AUTH: 401,
  PERMISSION: 403,
  NOT_FOUND: 404,
  MULTIPLE_MATCHES: 409,
  UNSUPPORTED: 501,
  BAD_REQUEST: 400,
  NETWORK: 502,
  MCP_UNAVAILABLE: 503,
  SERVER: 502,
  UNKNOWN: 500,
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function sendError(res, e) {
  const httpOverride = e && e.httpStatus;
  const err = errors.classify(e);
  const status = httpOverride || STATUS_BY_KIND[err.kind] || 500;
  sendJson(res, status, {
    error: String(err.message).split('\n')[0],
    kind: err.kind,
    hint: err.hint,
    detail: err.detail || null,
  });
}

function readBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (c) => {
      if (settled) return;
      total += c.length;
      if (total > maxBytes) {
        const err = errors.badRequest(`请求体超过上限（${Math.round(maxBytes / 1024)} KB）`);
        err.httpStatus = 413;
        fail(err);
        if (typeof req.pause === 'function') req.pause();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch (e) { reject(errors.badRequest('请求体不是合法 JSON')); }
    });
    req.on('error', (e) => fail(e));
  });
}

function sendFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' }[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' });
  fs.createReadStream(filePath).pipe(res);
}

function sanitizedConfig(cfg, auth = authMod) {
  const info = typeof auth.accountInfo === 'function' ? auth.accountInfo() : null;
  const cachedToken = info ? info.cached : (Boolean(auth.CACHE_FILE) && fs.existsSync(auth.CACHE_FILE));
  return {
    environmentUrl: cfg.dataverse.environmentUrl,
    mcpEndpoint: cfg.dataverse.mcpEndpoint,
    defaultTable: cfg.query.defaultTable || null,
    defaultFields: cfg.query.defaultFields || [],
    maxTop: cfg.query.maxTop,
    maxFields: cfg.query.maxFields,
    templatesFile: (cfg.templates && cfg.templates.file) || 'queries.json',
    cachedToken,
  };
}

function templatesPath(cfg) {
  return path.resolve(authMod.DATA_DIR, (cfg.templates && cfg.templates.file) || 'queries.json');
}

// ---------------------------------------------------------------- auth (UI)

/**
 * Interactive login triggered from the browser page instead of the terminal.
 *
 * MSAL blocks until the user finishes the browser flow, which can take minutes —
 * far too long for a single HTTP request. So POST /api/login starts the flow and
 * returns immediately; the page polls GET /api/login/status.
 */
const LOGIN_TIMEOUT_MS = 180_000;
const DEFAULT_HOSTED_CONTEXT_TTL_MS = 5_000;

function freshLoginState() {
  return {
    status: 'idle', // idle | pending | success | error
    startedAt: null,
    finishedAt: null,
    account: null,
    scope: null,
    message: null,
    kind: null,
    hint: null,
  };
}

function resetLoginState(ctx) {
  ctx.runSeq += 1;
  Object.assign(ctx.state, freshLoginState());
}

function authPayload(ctx) {
  const info = typeof ctx.auth.accountInfo === 'function' ? ctx.auth.accountInfo() : null;
  const cacheFile = ctx.auth.CACHE_FILE;
  const tokenCached = info ? Boolean(info.cached) : (Boolean(cacheFile) && fs.existsSync(cacheFile));
  return {
    ...ctx.state,
    tokenCached,
    account: ctx.state.account || (info ? info.username : null),
    cachedAccount: info ? info.username : null,
    accounts: info ? info.accounts : [],
    expiresAt: info ? info.expiresAt : null,
    expired: info ? info.expired : null,
  };
}

function getRepo(ctx, cfg) {
  const key = `${cfg.dataverse.environmentUrl}|${cfg.dataverse.mcpEndpoint || ''}`;
  if (ctx.repos.has(key)) return ctx.repos.get(key);
  const repo = ctx.makeRepo(cfg);
  ctx.repos.set(key, repo);
  return repo;
}

async function runLogin(ctx, cfg, seq) {
  let timer = null;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`等待浏览器授权超时（${ctx.timeoutMs / 1000}s）：浏览器中没有完成登录`)),
        ctx.timeoutMs,
      );
      if (timer.unref) timer.unref();
    });
    const loginPromise = Promise.resolve().then(() => ctx.auth.getToken({ forceLogin: true, cfg }));
    loginPromise.catch(() => { /* suppress late rejection if timeout/logout won */ });
    const res = await Promise.race([loginPromise, timeout]);
    if (seq !== ctx.runSeq) return;
    ctx.repos.clear();
    Object.assign(ctx.state, {
      status: 'success',
      finishedAt: new Date().toISOString(),
      account: res.account ? res.account.username : null,
      scope: res.scope || null,
      message: `登录成功${res.account ? `：${res.account.username}` : ''}`,
      kind: null,
      hint: null,
    });
  } catch (e) {
    if (seq !== ctx.runSeq) return;
    const raw = String(e.message || e).split('\n')[0];
    const err = errors.classify(e);
    let kind = err.kind;
    let hint = err.hint || null;
    // classify() only understands HTTP/OData failures, so browser-flow problems
    // are mapped explicitly — otherwise the user sees [UNKNOWN] with no next step.
    if (/等待浏览器授权超时/.test(raw)) {
      kind = 'AUTH';
      hint = '浏览器没有完成授权。请在浏览器中选择正确账号完成登录后重试；若反复失败，改用终端 node src/cli.js login 观察详细输出。';
    } else if (/端口 .* 全部被占用|EADDRINUSE|address already in use/i.test(raw)) {
      kind = 'AUTH';
      hint = '本地回调端口被上一次未完成的授权占用。已尝试自动换端口；仍失败时请重启本服务后重试。';
    }
    Object.assign(ctx.state, {
      status: 'error',
      finishedAt: new Date().toISOString(),
      message: raw,
      kind,
      hint,
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function startLogin(ctx, cfg) {
  if (ctx.state.status === 'pending') return false;
  ctx.runSeq += 1;
  const seq = ctx.runSeq;
  Object.assign(ctx.state, {
    status: 'pending',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    account: null,
    scope: null,
    message: '已打开浏览器窗口，请在其中完成 Dataverse 登录授权',
    kind: null,
    hint: cfg.auth.loginHint || null,
  });
  runLogin(ctx, cfg, seq);
  return true;
}

function loadBaseConfig(ctx) {
  if (!ctx.isPluginMode()) return ctx.loadConfig();
  try {
    return ctx.loadConfig();
  } catch {
    return {
      dataverse: { environmentUrl: '', mcpEndpoint: 'via Toolbox.Host Gateway (Web API)' },
      query: { maxTop: 50, maxFields: 30, defaultTable: '', defaultFields: [] },
      templates: { file: 'queries.json' },
    };
  }
}

function invalidateHostedContext(ctx) {
  ctx.hostedContextCache = null;
}

function hostedConnectionKey(conn) {
  if (!conn) return '';
  return `${conn.profileId || ''}|${conn.orgUrl || ''}|${conn.connectedAt || ''}`;
}

async function resolveHostedConnection(ctx, { forceRefresh = false } = {}) {
  if (!ctx.isPluginMode()) return null;
  const now = ctx.now();
  if (!forceRefresh && ctx.hostedContextCache && (now - ctx.hostedContextCache.at) < ctx.hostedContextTtlMs) {
    return ctx.hostedContextCache.connection;
  }
  if (!forceRefresh && ctx.hostedContextInFlight) {
    return ctx.hostedContextInFlight;
  }

  const pending = (async () => {
    let conn = null;
    try {
      const connCtx = await ctx.getConnectionContext('active');
      conn = (connCtx && connCtx.connection) || null;
    } catch {
      conn = null;
    }
    const nextKey = hostedConnectionKey(conn);
    if (ctx.lastHostedConnectionKey !== null && ctx.lastHostedConnectionKey !== nextKey) {
      ctx.repos.clear();
    }
    ctx.lastHostedConnectionKey = nextKey;
    ctx.hostedContextCache = { at: ctx.now(), connection: conn };
    return conn;
  })();

  ctx.hostedContextInFlight = pending;
  try {
    return await pending;
  } finally {
    if (ctx.hostedContextInFlight === pending) {
      ctx.hostedContextInFlight = null;
    }
  }
}

async function resolveEffectiveConfig(ctx, { forceRefresh = false } = {}) {
  const baseCfg = loadBaseConfig(ctx);
  if (!ctx.isPluginMode()) return baseCfg;
  const conn = await resolveHostedConnection(ctx, { forceRefresh });
  if (!conn) return { ...baseCfg, _hostedConnection: null };
  return {
    ...baseCfg,
    dataverse: {
      ...baseCfg.dataverse,
      environmentUrl: conn.orgUrl,
      mcpEndpoint: `Toolbox 统一网关 (${conn.environmentType} · ${conn.detectedApiVersion})`,
    },
    _hostedConnection: conn,
  };
}

async function handle(req, res, ctx) {
  let u;
  try {
    u = new URL(req.url, 'http://localhost');
  } catch (e) {
    throw errors.badRequest('请求 URL 不合法');
  }
  if (u.pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, tool: 'dataverseRecordLocator', hostedInToolbox: ctx.isPluginMode() });
  }

  // 纯本地模板与缓存失效接口无需访问宿主连接上下文
  if (u.pathname === '/api/templates' && req.method === 'GET') {
    const baseCfg = loadBaseConfig(ctx);
    return sendJson(res, 200, { file: templatesPath(baseCfg), templates: templatesMod.listTemplates(templatesMod.readStore(templatesPath(baseCfg))) });
  }

  if (u.pathname === '/api/templates' && req.method === 'POST') {
    const baseCfg = loadBaseConfig(ctx);
    const body = await readBody(req);
    const store = templatesMod.upsertTemplate(templatesMod.readStore(templatesPath(baseCfg)), body);
    templatesMod.writeStore(templatesPath(baseCfg), store);
    return sendJson(res, 200, { ok: true, templates: templatesMod.listTemplates(store) });
  }

  if (u.pathname.startsWith('/api/templates/') && req.method === 'DELETE') {
    const baseCfg = loadBaseConfig(ctx);
    let name;
    try {
      name = decodeURIComponent(u.pathname.slice('/api/templates/'.length)).trim();
    } catch (e) {
      throw errors.badRequest('模板名称 URL 编码不合法');
    }
    if (!name) throw errors.badRequest('缺少模板名称');
    const store = templatesMod.removeTemplate(templatesMod.readStore(templatesPath(baseCfg)), name);
    templatesMod.writeStore(templatesPath(baseCfg), store);
    return sendJson(res, 200, { ok: true, templates: templatesMod.listTemplates(store) });
  }

  if (u.pathname === '/api/logout' && req.method === 'POST') {
    await ctx.auth.logout();
    ctx.repos.clear();
    invalidateHostedContext(ctx);
    resetLoginState(ctx);
    return sendJson(res, 200, { ...authPayload(ctx), ok: true });
  }

  const forceRefresh = u.searchParams.get('refresh') === '1';
  const cfg = await resolveEffectiveConfig(ctx, { forceRefresh });

  if (u.pathname === '/api/config' && req.method === 'GET') {
    if (ctx.isPluginMode()) {
      return sendJson(res, 200, {
        ...sanitizedConfig(cfg, ctx.auth),
        hostedInToolbox: true,
        hostedConnection: cfg._hostedConnection || null,
        cachedToken: Boolean(cfg._hostedConnection),
      });
    }
    return sendJson(res, 200, sanitizedConfig(cfg, ctx.auth));
  }

  if (u.pathname === '/api/login' && req.method === 'POST') {
    if (ctx.isPluginMode()) {
      return sendJson(res, 200, { hostedInToolbox: true, status: cfg._hostedConnection ? 'success' : 'idle', tokenCached: Boolean(cfg._hostedConnection), hostedConnection: cfg._hostedConnection || null });
    }
    const started = startLogin(ctx, cfg);
    return sendJson(res, started ? 202 : 409, { ...authPayload(ctx), alreadyRunning: !started });
  }

  if ((u.pathname === '/api/login/status' || u.pathname === '/api/auth/status') && req.method === 'GET') {
    if (ctx.isPluginMode()) {
      const hc = cfg._hostedConnection || null;
      return sendJson(res, 200, {
        hostedInToolbox: true,
        status: hc ? 'success' : 'idle',
        tokenCached: Boolean(hc),
        account: hc ? hc.userDisplayName : null,
        hostedConnection: hc,
        message: hc
          ? `已复用工作台连接：${hc.profileName}（${hc.organizationName} · ${hc.environmentType} · ${hc.detectedApiVersion}）`
          : '工作台尚未连接环境，请先在顶部连接栏连接 Online 或 OP 环境',
      });
    }
    return sendJson(res, 200, authPayload(ctx));
  }

  if (u.pathname === '/api/tools' && req.method === 'GET') {
    const repo = getRepo(ctx, cfg);
    const refresh = u.searchParams.get('refresh') === '1';
    const tools = await repo.tools({ refresh });
    const caps = await repo.capabilities({ refresh: false });
    return sendJson(res, 200, {
      endpoint: cfg.dataverse.mcpEndpoint,
      tools: tools.map((t) => ({
        name: t.name,
        description: (t.description || '').split('\n')[0].slice(0, 200),
        args: Object.keys((t.inputSchema && t.inputSchema.properties) || {}),
      })),
      mapping: {
        listTables: caps.listTables && caps.listTables.name,
        describeTable: caps.describeTable && caps.describeTable.name,
        queryRecords: caps.queryRecords && caps.queryRecords.name,
      },
      missing: caps.missing,
    });
  }

  if (u.pathname === '/api/tables' && req.method === 'GET') {
    return sendJson(res, 200, await getRepo(ctx, cfg).listTables());
  }

  if (u.pathname === '/api/describe' && req.method === 'GET') {
    const table = u.searchParams.get('table');
    return sendJson(res, 200, await getRepo(ctx, cfg).describeTable(table));
  }

  if (u.pathname === '/api/link' && req.method === 'GET') {
    const table = querySpec.requireTable(u.searchParams.get('table'));
    const id = querySpec.requireGuid(u.searchParams.get('id') || u.searchParams.get('recordId'));
    return sendJson(res, 200, { url: buildRecordUrl({ environmentUrl: cfg.dataverse.environmentUrl, table, recordId: id }) });
  }

  if (u.pathname === '/api/get' && req.method === 'POST') {
    const body = await readBody(req);
    const table = body.table || cfg.query.defaultTable;
    const fields = body.fields && body.fields.length ? body.fields : (cfg.query.defaultFields || []);
    const res2 = await getRepo(ctx, cfg).getById(table, body.recordId || body.id, fields);
    return sendJson(res, 200, {
      ...res2,
      url: buildRecordUrl({ environmentUrl: cfg.dataverse.environmentUrl, table, recordId: body.recordId || body.id }),
    });
  }

  if (u.pathname === '/api/query' && req.method === 'POST') {
    const body = await readBody(req);
    const table = body.table || cfg.query.defaultTable;
    const fields = body.fields && body.fields.length ? body.fields : (cfg.query.defaultFields || []);
    const out = await getRepo(ctx, cfg).query({
      table,
      fields,
      filter: body.filter || undefined,
      conditions: body.conditions || undefined,
      top: body.top,
      orderBy: body.orderBy,
    });
    return sendJson(res, 200, {
      ...out,
      links: out.ids.map((id) => buildRecordUrl({ environmentUrl: cfg.dataverse.environmentUrl, table, recordId: id })),
    });
  }

  throw errors.badRequest(`未知接口: ${req.method} ${u.pathname}`);
}

/**
 * Factory so the HTTP layer can be tested with a fake auth/repository.
 * Nothing in here talks to Dataverse directly; every call goes through
 * ctx.makeRepo() / ctx.auth, both injectable.
 */
function createServer({
  loadConfig = authMod.loadConfig,
  makeRepo = (cfg) => (toolbox.isPluginMode() ? new ToolboxDataverseRepository({ cfg }) : new DataverseRepository({ cfg, allowInteractive: false })),
  auth = authMod,
  loginTimeoutMs = LOGIN_TIMEOUT_MS,
  isPluginMode = toolbox.isPluginMode,
  getConnectionContext = toolbox.getConnectionContext,
  hostedContextTtlMs = DEFAULT_HOSTED_CONTEXT_TTL_MS,
  now = () => Date.now(),
} = {}) {
  const ctx = {
    loadConfig,
    makeRepo,
    auth,
    timeoutMs: loginTimeoutMs,
    isPluginMode,
    getConnectionContext,
    hostedContextTtlMs,
    now,
    hostedContextCache: null,
    hostedContextInFlight: null,
    lastHostedConnectionKey: null,
    state: freshLoginState(),
    runSeq: 0,
    repos: new Map(),
  };

  return http.createServer(async (req, res) => {
    const startedAt = Date.now();
    res.on('finish', () => {
      runlog.event('http', {
        method: req.method,
        path: String(req.url || '').split('?')[0],
        status: res.statusCode,
        ms: Date.now() - startedAt,
      });
    });
    try {
      if (String(req.url || '').startsWith('/api/')) return await handle(req, res, ctx);
    } catch (e) {
      if (ctx.isPluginMode() && e && (e.statusCode === 401 || e.statusCode === 409)) {
        invalidateHostedContext(ctx);
      }
      return sendError(res, e);
    }

    if (req.method === 'GET') {
      let u;
      let decodedPath;
      try {
        u = new URL(req.url, 'http://localhost');
        decodedPath = decodeURIComponent(u.pathname);
      } catch (e) {
        res.writeHead(400);
        return res.end('bad request');
      }
      const p = decodedPath === '/' ? '/index.html' : decodedPath;
      const filePath = path.resolve(PUBLIC_DIR, `.${p}`);
      if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
        res.writeHead(403);
        return res.end('forbidden');
      }
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) return sendFile(res, filePath);
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(405);
    res.end('method not allowed');
  });
}

function resolveListenTarget() {
  const host = process.env.HOST || '127.0.0.1';
  let cfgPort = null;
  try {
    const cfg = authMod.loadConfig();
    if (cfg && cfg.server && cfg.server.port) cfgPort = cfg.server.port;
  } catch (e) {
    // Missing/unconfigured config.json should still let the server start and show errors in UI.
  }
  const port = Number(process.env.PORT || cfgPort || 3463);
  return { host, port };
}

if (require.main === module) {
  authMod.enableSystemTrust();
  const { host, port } = resolveListenTarget();
  createServer().listen(port, host, () => {
    console.log(`Dataverse 记录定位器: http://${host}:${port}`);
    console.log('登录：页面顶部的「登录 Dataverse」按钮，或终端 node src/cli.js login');
  });
}

module.exports = { createServer, freshLoginState, readBody, resolveListenTarget, MAX_BODY_BYTES };
