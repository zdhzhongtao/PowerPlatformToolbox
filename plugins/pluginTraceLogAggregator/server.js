'use strict';

/**
 * server.js — Plugin Trace Log 聚合器 本地 HTTP 服务（零第三方依赖）。
 *
 *   node server.js                    -> http://127.0.0.1:3475
 *   工作台托管时由宿主注入 PORT / TOOLBOX_PLUGIN_MODE / 网关环境变量。
 *
 * 只读约定：
 *  - 所有对 Dataverse 的请求仅通过 dataverseClient（GET）发出；
 *  - 本地 /api/* 仅用于前端与本进程交互（查询、离线解析、报告生成、本地模板/缓存）；
 *  - 不读取、不保存任何访问令牌。
 */

const http = require('http');
const path = require('path');
const fs = require('fs');
const { URL } = require('url');

const errors = require('./src/errors');
const configMod = require('./src/config');
const queryBuilder = require('./src/queryBuilder');
const toolbox = require(path.resolve(__dirname, '..', '..', 'src', 'Toolbox.NodeBridge', 'toolbox-client'));
const dataverseClient = require('./src/dataverseClient');
const offlineImport = require('./src/offlineImport');
const recordsMod = require('./src/records');
const aggregator = require('./src/aggregator');
const report = require('./src/report');
const templatesMod = require('./src/templates');
const { createRunLog } = require('./src/runlog');
const tlsMod = require('./src/tls');

const PUBLIC_DIR = path.resolve(__dirname, 'public');
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const MAX_OFFLINE_BYTES = 32 * 1024 * 1024;
const CACHE_DIR = path.resolve(__dirname, 'cache');
const OUT_DIR = path.resolve(__dirname, 'out');
const MOUNT_PREFIX = (process.env.TOOLBOX_MOUNT_PATH || '/plugins/plugin-trace-log-aggregator').replace(/\/+$/, '');

const runlog = createRunLog({ app: 'pluginTraceLogAggregator' });

const STATUS_BY_KIND = {
  AUTH: 401,
  PERMISSION: 403,
  NOT_FOUND: 404,
  BAD_REQUEST: 400,
  TRUNCATED: 200,
  CANCELLED: 499,
  NETWORK: 502,
  SERVER: 502,
  UNKNOWN: 500,
};

function sendJson(res, status, obj, method = 'GET') {
  const body = JSON.stringify(obj);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (status === 413) headers.Connection = 'close';
  res.writeHead(status, headers);
  if (method === 'HEAD') res.end();
  else res.end(body);
}

function sendError(res, e, method = 'GET') {
  const err = errors.classify(e);
  const status = err.httpStatus || STATUS_BY_KIND[err.kind] || 500;
  sendJson(res, status, {
    ok: false,
    error: String(err.message).split('\n')[0],
    kind: err.kind,
    hint: err.hint || null,
  }, method);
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
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (e) {
        reject(errors.badRequest('请求体不是合法 JSON'));
      }
    });
    req.on('error', (e) => fail(e));
  });
}

function sendFile(res, filePath, method = 'GET') {
  const ext = path.extname(filePath).toLowerCase();
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
  }[ext] || 'application/octet-stream';
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (e) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('not found');
  }
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': stat.size,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (method === 'HEAD') return res.end();
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    res.end();
  });
  stream.pipe(res);
}

function stripMountPrefix(pathname) {
  if (MOUNT_PREFIX && pathname.toLowerCase().startsWith(MOUNT_PREFIX.toLowerCase())) {
    const rest = pathname.slice(MOUNT_PREFIX.length);
    return rest.startsWith('/') ? rest : `/${rest}`;
  }
  return pathname;
}

function templatesPathFor(pluginRoot, cfg) {
  return path.resolve(pluginRoot, cfg.templates.file || 'queries.json');
}

function safeWriteJson(file, obj) {
  try {
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(obj, null, 2), 'utf8');
    return true;
  } catch (e) {
    return false;
  }
}

function sanitizeConnection(conn) {
  if (!conn) return null;
  return {
    profileId: conn.profileId || null,
    profileName: conn.profileName || null,
    orgUrl: conn.orgUrl || null,
    environmentType: conn.environmentType || null,
    cloudName: conn.cloudName || null,
    detectedApiVersion: conn.detectedApiVersion || null,
    organizationName: conn.organizationName || null,
    userDisplayName: conn.userDisplayName || null,
    authModeLabel: conn.authModeLabel || null,
  };
}

function buildRecordLink(environmentUrl, recordId) {
  if (!environmentUrl || !recordId) return null;
  const base = String(environmentUrl).replace(/\/+$/, '');
  return `${base}/main.aspx?pagetype=entityrecord&etn=plugintracelog&id=${encodeURIComponent(recordId)}`;
}

function publicQueryForEcho(q) {
  return {
    from: q.from,
    to: q.to,
    hours: q.hours,
    entity: q.entity || '',
    message: q.message || '',
    typenameContains: q.typenameContains || '',
    correlationId: q.correlationId || '',
    errorsOnly: Boolean(q.errorsOnly),
    minDuration: q.minDuration,
    depth: q.depth,
    maxRecords: q.maxRecords,
  };
}

function attachLinks(result, connection) {
  const envUrl = connection && connection.orgUrl ? connection.orgUrl : '';
  if (!envUrl) return result;
  for (const r of result.records || []) {
    if (r.plugintracelogid) r.recordUrl = buildRecordLink(envUrl, r.plugintracelogid);
  }
  if (result.clusters) {
    for (const c of result.clusters) {
      if (c.sampleId) c.sampleUrl = buildRecordLink(envUrl, c.sampleId);
    }
  }
  if (result.clustersByRecent) {
    for (const c of result.clustersByRecent) {
      if (c.sampleId) c.sampleUrl = buildRecordLink(envUrl, c.sampleId);
    }
  }
  return result;
}

function createServer({
  loadConfig = () => configMod.loadConfig(),
  isPluginMode = toolbox.isPluginMode,
  getConnectionContext = toolbox.getConnectionContext,
  fetchPage = dataverseClient.defaultFetchPage,
  now = () => Date.now(),
  cacheDir = CACHE_DIR,
  outDir = OUT_DIR,
  pluginRoot = __dirname,
} = {}) {
  const hosted = {
    cacheAt: 0,
    connection: null,
    inFlight: null,
  };

  async function resolveHostedConnection({ forceRefresh = false } = {}) {
    if (!isPluginMode()) return null;
    const t = now();
    if (!forceRefresh && hosted.cacheAt && (t - hosted.cacheAt) < 3000) return hosted.connection;
    if (!forceRefresh && hosted.inFlight) return hosted.inFlight;
    const pending = (async () => {
      let conn = null;
      try {
        const ctx = await getConnectionContext('active');
        conn = (ctx && ctx.connection) || null;
      } catch (e) {
        conn = null;
      }
      hosted.connection = conn;
      hosted.cacheAt = now();
      return conn;
    })();
    hosted.inFlight = pending;
    try {
      return await pending;
    } finally {
      if (hosted.inFlight === pending) hosted.inFlight = null;
    }
  }

  async function handle(req, res, ctx) {
    let u;
    try {
      u = new URL(req.url, 'http://localhost');
    } catch (e) {
      throw errors.badRequest('请求 URL 不合法');
    }
    const pathname = stripMountPrefix(u.pathname);
    const cfg = loadConfig();
    const templatesPath = (c) => templatesPathFor(pluginRoot, c);

    if (pathname === '/api/health' && (req.method === 'GET' || req.method === 'HEAD')) {
      return sendJson(res, 200, {
        ok: true,
        tool: 'pluginTraceLogAggregator',
        hostedInToolbox: isPluginMode(),
        version: require('./package.json').version,
      }, req.method);
    }

    if (pathname === '/api/config' && req.method === 'GET') {
      const forceRefresh = u.searchParams.get('refresh') === '1';
      const conn = await resolveHostedConnection({ forceRefresh });
      return sendJson(res, 200, {
        ok: true,
        hostedInToolbox: isPluginMode(),
        connection: sanitizeConnection(conn),
        connected: Boolean(conn),
        defaults: {
          defaultWindowHours: cfg.query.defaultWindowHours,
          maxRecords: cfg.query.maxRecords,
          timeBudgetMs: cfg.query.timeBudgetMs,
          timelineLimit: cfg.query.timelineLimit,
          defaultRedact: cfg.report.defaultRedact,
        },
        templatesFile: cfg.templates.file,
        readOnly: true,
      });
    }

    if (pathname === '/api/templates' && req.method === 'GET') {
      const file = templatesPath(cfg);
      return sendJson(res, 200, { ok: true, file, templates: templatesMod.listTemplates(templatesMod.readStore(file)) });
    }

    if (pathname === '/api/templates' && req.method === 'POST') {
      const file = templatesPath(cfg);
      const body = await readBody(req);
      const store = templatesMod.upsertTemplate(templatesMod.readStore(file), body);
      templatesMod.writeStore(file, store);
      return sendJson(res, 200, { ok: true, templates: templatesMod.listTemplates(store) });
    }

    if (pathname.startsWith('/api/templates/') && req.method === 'DELETE') {
      const file = templatesPath(cfg);
      let name;
      try {
        name = decodeURIComponent(pathname.slice('/api/templates/'.length)).trim();
      } catch (e) {
        throw errors.badRequest('模板名称 URL 编码不合法');
      }
      if (!name) throw errors.badRequest('缺少模板名称');
      const store = templatesMod.removeTemplate(templatesMod.readStore(file), name);
      templatesMod.writeStore(file, store);
      return sendJson(res, 200, { ok: true, templates: templatesMod.listTemplates(store) });
    }

    if (pathname === '/api/query' && (req.method === 'POST' || req.method === 'GET')) {
      const input = req.method === 'POST'
        ? await readBody(req)
        : Object.fromEntries(u.searchParams.entries());
      if (!isPluginMode()) {
        throw errors.auth('当前未连接工作台环境：请先在工作台顶部连接 Online 或 OP 环境，或切换到「离线导入（JSON/CSV）」。', {
          hint: '未连接环境不影响离线导入：选择 JSON/CSV 文件即可完成聚类、耗时榜与报告导出。',
          httpStatus: 409,
        });
      }
      const conn = await resolveHostedConnection();
      if (!conn) {
        throw errors.auth('工作台尚未连接环境：请先在顶部连接栏连接目标环境，或使用「离线导入（JSON/CSV）」。', {
          hint: '离线导入不需要连接环境。',
          httpStatus: 409,
        });
      }
      const q = queryBuilder.normalizeQueryInput(input, {
        now: new Date(now()),
        defaultWindowHours: cfg.query.defaultWindowHours,
        maxRecords: cfg.query.maxRecords,
      });
      const startedAt = now();
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      const onResClose = () => {
        if (ac && !res.writableEnded) ac.abort();
      };
      if (ac) res.on('close', onResClose);
      let out;
      try {
        out = await dataverseClient.queryTraceLogs(q, {
          fetchPage,
          allowedOrigins: [dataverseClient.normalizeOrigin(conn.orgUrl)].filter(Boolean),
          expectedOrgPath: dataverseClient.orgPathOf(conn.orgUrl),
          timeBudgetMs: cfg.query.timeBudgetMs,
          signal: ac ? ac.signal : undefined,
          now,
        });
      } finally {
        if (ac) res.removeListener('close', onResClose);
      }
      let records = recordsMod.toTraceRecords(out.records);
      if (q.errorsOnly) {
        records = records.filter((r) => r.hasException);
      }
      const result = aggregator.aggregate(records, {
        source: 'online',
        query: publicQueryForEcho(q),
        truncated: out.truncated,
        truncatedReason: out.truncatedReason,
      });
      attachLinks(result, conn);
      result.meta = {
        pages: out.pages,
        elapsedMs: now() - startedAt,
        usedFallbackSelect: out.usedFallbackSelect,
        hostedConnection: sanitizeConnection(conn),
      };
      safeWriteJson(path.join(cacheDir, 'last-query.json'), {
        savedAt: new Date(now()).toISOString(),
        query: publicQueryForEcho(q),
        count: records.length,
        truncated: out.truncated,
        truncatedReason: out.truncatedReason,
        records: out.records,
      });
      runlog.event('query', {
        source: 'online',
        count: records.length,
        pages: out.pages,
        truncated: out.truncated,
        fallbackSelect: out.usedFallbackSelect,
        ms: now() - startedAt,
      });
      return sendJson(res, 200, { ok: true, count: records.length, ...result });
    }

    if (pathname === '/api/timeline' && req.method === 'GET') {
      const correlationId = queryBuilder.normalizeGuid(u.searchParams.get('correlationId') || '', 'CorrelationId');
      if (!isPluginMode()) {
        throw errors.auth('当前未连接工作台环境：在线拉取时间线需要先连接环境。', { httpStatus: 409 });
      }
      const conn = await resolveHostedConnection();
      if (!conn) {
        throw errors.auth('工作台尚未连接环境：请先在顶部连接栏连接目标环境。', { httpStatus: 409 });
      }
      const startedAt = now();
      const out = await dataverseClient.fetchTimeline(correlationId, {
        fetchPage,
        limit: cfg.query.timelineLimit,
        now,
      });
      const records = recordsMod.toTraceRecords(out.records).map((r) => {
        const url = buildRecordLink(conn.orgUrl, r.plugintracelogid);
        if (url) r.recordUrl = url;
        return r;
      });
      const timeline = recordsMod.sortByCreatedOn(records, 'asc');
      runlog.event('timeline', { count: timeline.length, ms: now() - startedAt });
      return sendJson(res, 200, {
        ok: true,
        correlationId,
        records: timeline,
        count: timeline.length,
        limit: cfg.query.timelineLimit,
        usedFallbackSelect: out.usedFallbackSelect,
        elapsedMs: now() - startedAt,
      });
    }

    if (pathname === '/api/offline' && req.method === 'POST') {
      const body = await readBody(req, MAX_OFFLINE_BYTES);
      const parsed = offlineImport.parseOfflineContent(body.content, {
        format: body.format || 'auto',
        filename: body.filename || '',
      });
      const filters = body.filters && typeof body.filters === 'object' && body.filters.applyFilters === true
        ? queryBuilder.normalizeQueryInput(body.filters, {
          now: new Date(now()),
          defaultWindowHours: cfg.query.defaultWindowHours,
          maxRecords: cfg.query.maxRecords,
        })
        : null;
      let records = parsed.records;
      let filteredOut = 0;
      if (filters) {
        const before = records.length;
        const applyTime = Boolean(body.filters.applyTime !== false);
        records = applyOfflineFilters(records, filters, { applyTime });
        filteredOut = before - records.length;
      }
      const result = aggregator.aggregate(records, {
        source: 'offline',
        query: filters ? publicQueryForEcho(filters) : null,
        truncated: false,
      });
      result.meta = {
        format: parsed.format,
        totalRows: parsed.totalRows,
        skipped: parsed.skipped,
        filteredOut,
        warnings: parsed.warnings,
      };
      const conn = await resolveHostedConnection();
      attachLinks(result, conn);
      const saved = safeWriteJson(path.join(cacheDir, 'last-query.json'), {
        savedAt: new Date(now()).toISOString(),
        query: filters ? publicQueryForEcho(filters) : null,
        source: 'offline',
        count: records.length,
        records: records.map((r) => r.raw || r),
      });
      runlog.event('offline', { format: parsed.format, count: records.length, skipped: parsed.skipped });
      return sendJson(res, 200, { ok: true, cached: saved, count: records.length, ...result });
    }

    if (pathname === '/api/report' && req.method === 'POST') {
      const body = await readBody(req, MAX_OFFLINE_BYTES);
      const format = String(body.format || 'markdown').toLowerCase();
      const redact = body.redact !== false;
      const data = body.data;
      if (!data || typeof data !== 'object') {
        throw errors.badRequest('缺少要导出的聚合数据（data）');
      }
      // 仅接受前端传回的聚合结果字段，不信任任意大对象
      const safeData = {
        generatedAt: data.generatedAt,
        source: data.source,
        query: data.query,
        truncated: Boolean(data.truncated),
        truncatedReason: data.truncatedReason || null,
        summary: data.summary || {},
        clusters: Array.isArray(data.clusters) ? data.clusters : [],
        durationRanking: Array.isArray(data.durationRanking) ? data.durationRanking : [],
        slowest: Array.isArray(data.slowest) ? data.slowest : [],
        records: Array.isArray(body.records) ? body.records : [],
      };
      const timeline = Array.isArray(body.timeline) ? body.timeline : [];
      let content;
      let filename;
      let mime;
      if (format === 'markdown' || format === 'md') {
        content = report.buildMarkdown(safeData, { redact, timeline });
        filename = `plugin-trace-report-${stamp(new Date(now()))}.md`;
        mime = 'text/markdown; charset=utf-8';
      } else if (format === 'html') {
        content = report.buildHtml(safeData, { redact, timeline });
        filename = `plugin-trace-report-${stamp(new Date(now()))}.html`;
        mime = 'text/html; charset=utf-8';
      } else if (format === 'json') {
        content = report.buildJson(safeData, { redact, timeline, records: safeData.records });
        filename = `plugin-trace-report-${stamp(new Date(now()))}.json`;
        mime = 'application/json; charset=utf-8';
      } else {
        throw errors.badRequest('报告格式仅支持 markdown / html / json');
      }
      if (body.saveToOut === true) {
        try {
          if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
          fs.writeFileSync(path.join(outDir, filename), content, 'utf8');
        } catch (e) {
          // 落盘失败不影响返回内容
        }
      }
      runlog.event('report', { format, redact, bytes: Buffer.byteLength(content, 'utf8') });
      return sendJson(res, 200, { ok: true, filename, mime, content, redacted: redact });
    }

    if (pathname === '/api/cache/last' && req.method === 'GET') {
      const file = path.join(cacheDir, 'last-query.json');
      if (!fs.existsSync(file)) {
        return sendJson(res, 200, { ok: true, exists: false });
      }
      try {
        const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
        return sendJson(res, 200, {
          ok: true,
          exists: true,
          savedAt: cached.savedAt || null,
          query: cached.query || null,
          source: cached.source || 'online',
          count: cached.count || 0,
        });
      } catch (e) {
        return sendJson(res, 200, { ok: true, exists: false });
      }
    }

    throw errors.badRequest(`未知接口: ${req.method} ${pathname}`);
  }

  const server = http.createServer(async (req, res) => {
    const startedAt = Date.now();
    res.on('finish', () => {
      runlog.event('http', {
        method: req.method,
        path: String(req.url || '').split('?')[0],
        status: res.statusCode,
        ms: Date.now() - startedAt,
      });
    });
    let pathname = '/';
    try {
      pathname = stripMountPrefix(new URL(req.url, 'http://localhost').pathname);
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('bad request');
    }
    try {
      if (pathname.startsWith('/api/')) return await handle(req, res, {});
    } catch (e) {
      if (e && e.kind === 'UNKNOWN') {
        runlog.event('error', { message: String(e.message || '').split('\n')[0].slice(0, 200) });
      }
      return sendError(res, e, req.method);
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      let decodedPath;
      try {
        decodedPath = decodeURIComponent(pathname);
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('bad request');
      }
      const p = decodedPath === '/' ? '/index.html' : decodedPath;
      const filePath = path.resolve(PUBLIC_DIR, `.${p}`);
      if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
        res.writeHead(403);
        return res.end('forbidden');
      }
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) return sendFile(res, filePath, req.method);
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('not found');
    }
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('method not allowed');
  });

  server.cacheDir = cacheDir;
  server.outDir = outDir;
  server.pluginRoot = pluginRoot;
  return server;
}

function stamp(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}

function applyOfflineFilters(records, q, opts = {}) {
  return recordsMod.filterTraceRecords(records, q, opts);
}

function resolveListenTarget(cfg) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || (cfg && cfg.server && cfg.server.port) || 3475);
  return { host, port: Number.isFinite(port) && port > 0 ? port : 3475 };
}

if (require.main === module) {
  tlsMod.enableSystemTrust();
  const cfg = configMod.loadConfig();
  const { host, port } = resolveListenTarget(cfg);
  const server = createServer();
  server.listen(port, host, () => {
    console.log(`Plugin Trace Log 聚合器已启动: http://${host}:${port}`);
    console.log('只读模式：仅通过 Toolbox 统一认证网关 GET 查询 plugintracelogs；未连接环境时可在页面使用离线导入。');
  });
}

module.exports = {
  createServer,
  readBody,
  resolveListenTarget,
  sanitizeConnection,
  buildRecordLink,
  applyOfflineFilters,
  stripMountPrefix,
  MAX_BODY_BYTES,
  MAX_OFFLINE_BYTES,
};
