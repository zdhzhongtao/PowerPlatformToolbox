'use strict';

/**
 * server.js
 * Local HTTP UI. Binds 127.0.0.1 only - the payload never leaves the machine.
 *
 *   GET  /                Web UI
 *   GET  /app.js /styles.css
 *   GET  /api/health      liveness probe (used by launcher)
 *   GET  /api/config      default ignore rules + limits
 *   POST /api/compare     { base:{path|content,name}, target:{...}, options:{...} }
 *   POST /api/export      same input + { format: 'html' | 'json' }
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const pkg = require('../package.json');
const { loadSnapshotFile, adaptSnapshotText, DEFAULT_MAX_FILE_BYTES } = require('./snapshotAdapter');
const { compareSnapshots } = require('./compare');
const { buildHtmlReport, buildJsonSummary } = require('./report');
const { DEFAULT_RULES } = require('./ignoreRules');
const { InputError, isPlainObject } = require('./snapshotValidator');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const DEFAULT_PORT = 3471;
const DEFAULT_HOST = '127.0.0.1';
const MAX_BODY_BYTES = (DEFAULT_MAX_FILE_BYTES * 2) + (2 * 1024 * 1024);

const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
};

function sendJson(res, status, payload) {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify(payload);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  };
  if (status === 413) headers.Connection = 'close';
  res.writeHead(status, headers);
  res.end(body);
}

function sendText(res, status, body, type) {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(status, {
    'Content-Type': type || 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        reject(new InputError('BODY_TOO_LARGE', `请求体超过 ${(maxBytes / 1024 / 1024).toFixed(0)} MB 上限`));
        if (typeof req.resume === 'function') req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!tooLarge) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      if (!tooLarge) reject(err);
    });
  });
}

function resolveInput(input, sideLabel, options = {}) {
  if (!isPlainObject(input)) {
    throw new InputError('MISSING_INPUT', `缺少 ${sideLabel} 输入`);
  }
  const maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes > 0
    ? options.maxBytes
    : DEFAULT_MAX_FILE_BYTES;
  if (typeof input.path === 'string' && input.path.trim()) {
    return loadSnapshotFile(input.path.trim(), {
      runId: options.runId || undefined,
      maxBytes,
    });
  }
  if (typeof input.content === 'string') {
    const byteLen = Buffer.byteLength(input.content, 'utf8');
    if (byteLen > maxBytes) {
      throw new InputError(
        'FILE_TOO_LARGE',
        `${input.name || sideLabel} 内容过大 (${(byteLen / 1024 / 1024).toFixed(1)} MB，上限 ${(maxBytes / 1024 / 1024).toFixed(1)} MB)`,
        '请在导出前缩小范围（例如只导出单个 Action），或提高大小上限'
      );
    }
    return adaptSnapshotText(input.content, {
      label: input.name || `${sideLabel}-upload.json`,
      runId: options.runId || undefined,
    });
  }
  throw new InputError('MISSING_INPUT', `${sideLabel} 需要本地文件路径或上传内容`);
}

function errorHttpStatus(e) {
  const code = e && e.code;
  if (code === 'FILE_NOT_FOUND') return 404;
  if (code === 'FILE_TOO_LARGE' || code === 'BODY_TOO_LARGE') return 413;
  if (e instanceof InputError || code === 'BAD_REQUEST' || code === 'BAD_FORMAT') return 400;
  return 500;
}

/** Shared by /api/compare and /api/export. */
function buildComparison(body) {
  if (!isPlainObject(body)) {
    throw new InputError('BAD_REQUEST', '请求体必须是 JSON 对象');
  }
  if (body.options !== undefined && !isPlainObject(body.options)) {
    throw new InputError('BAD_REQUEST', 'options 必须是 JSON 对象');
  }
  const options = body.options || {};
  if (options.maxBytes !== undefined && (!Number.isFinite(options.maxBytes) || options.maxBytes <= 0)) {
    throw new InputError('BAD_OPTION', 'options.maxBytes 必须是正数');
  }
  if (options.maxNodes !== undefined && (!Number.isFinite(options.maxNodes) || options.maxNodes <= 0)) {
    throw new InputError('BAD_OPTION', 'options.maxNodes 必须是正数');
  }
  const base = resolveInput(body.base, '基准运行', { runId: options.baseRunId, maxBytes: options.maxBytes });
  const target = resolveInput(body.target, '目标运行', { runId: options.targetRunId, maxBytes: options.maxBytes });

  const result = compareSnapshots(base.snapshot, target.snapshot, {
    ignoreRules: Array.isArray(options.ignoreRules) ? options.ignoreRules : [],
    extraIgnorePatterns: Array.isArray(options.extraIgnorePatterns) ? options.extraIgnorePatterns : [],
    useDefaultIgnoreRules: options.useDefaultIgnoreRules !== false,
    useIgnoreRules: options.useIgnoreRules !== false,
    actions: Array.isArray(options.actions) ? options.actions : null,
    maxNodes: options.maxNodes,
    redact: options.redact !== false,
  });
  return { result, base, target };
}

function handleStatic(req, res, pathname) {
  const entry = STATIC_FILES[pathname];
  if (!entry) return false;
  const file = path.join(PUBLIC_DIR, entry.file);
  fs.readFile(file, (err, data) => {
    if (err) {
      sendText(res, 500, `无法读取静态文件 ${entry.file}: ${err.code || err.message}`);
      return;
    }
    res.writeHead(200, { 'Content-Type': entry.type, 'Cache-Control': 'no-store' });
    res.end(data);
  });
  return true;
}

async function parseJsonObjectBody(req) {
  const raw = await readBody(req);
  const parsed = raw ? JSON.parse(raw) : {};
  if (!isPlainObject(parsed)) {
    throw new InputError('BAD_REQUEST', '请求体必须是 JSON 对象');
  }
  return parsed;
}

async function handleCompare(req, res) {
  let body;
  try {
    body = await parseJsonObjectBody(req);
  } catch (e) {
    const status = e.code === 'BODY_TOO_LARGE' ? 413 : 400;
    sendJson(res, status, { ok: false, error: { code: e.code || 'BAD_REQUEST', message: e.message } });
    return;
  }
  try {
    const { result } = buildComparison(body);
    sendJson(res, 200, { ok: true, result });
  } catch (e) {
    const code = e.code || 'COMPARE_FAILED';
    sendJson(res, errorHttpStatus(e), {
      ok: false,
      error: { code, message: e.message, hint: e.hint || null },
    });
  }
}

async function handleExport(req, res) {
  let body;
  try {
    body = await parseJsonObjectBody(req);
  } catch (e) {
    sendJson(res, e.code === 'BODY_TOO_LARGE' ? 413 : 400, {
      ok: false,
      error: { code: e.code || 'BAD_REQUEST', message: e.message },
    });
    return;
  }
  try {
    const { result } = buildComparison(body);
    const format = String(body.format || 'html').toLowerCase();
    if (format === 'json') {
      sendJson(res, 200, { ok: true, filename: `flow-diff-${Date.now()}.json`, content: JSON.stringify(buildJsonSummary(result), null, 2) });
      return;
    }
    if (format !== 'html') {
      sendJson(res, 400, { ok: false, error: { code: 'BAD_FORMAT', message: `不支持的格式: ${format}` } });
      return;
    }
    sendJson(res, 200, { ok: true, filename: `flow-diff-${Date.now()}.html`, content: buildHtmlReport(result) });
  } catch (e) {
    const code = e.code || 'EXPORT_FAILED';
    sendJson(res, errorHttpStatus(e), { ok: false, error: { code, message: e.message, hint: e.hint || null } });
  }
}

function handleRequest(req, res) {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    sendText(res, 400, 'Bad request URL');
    return;
  }
  const pathname = url.pathname;

  if (req.method === 'GET' && handleStatic(req, res, pathname)) return;

  if (req.method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, { ok: true, tool: pkg.name, version: pkg.version, port: server.address()?.port || null });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/config') {
    sendJson(res, 200, {
      ok: true,
      tool: pkg.name,
      version: pkg.version,
      maxFileBytes: DEFAULT_MAX_FILE_BYTES,
      defaultIgnoreRules: DEFAULT_RULES,
      limits: { maxNodesDefault: 100000, maxValueChars: 400 },
    });
    return;
  }

  const onUnhandled = (e) => {
    if (!res.headersSent) {
      sendJson(res, 500, { ok: false, error: { code: 'INTERNAL', message: e && e.message ? e.message : String(e) } });
    } else if (!res.writableEnded) {
      res.end();
    }
  };

  if (req.method === 'POST' && pathname === '/api/compare') {
    handleCompare(req, res).catch(onUnhandled);
    return;
  }

  if (req.method === 'POST' && pathname === '/api/export') {
    handleExport(req, res).catch(onUnhandled);
    return;
  }

  sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: `未知路由: ${pathname}` } });
}

const server = http.createServer(handleRequest);

/**
 * Start the UI server.
 * @param {object} opts { port, host }
 * @returns {Promise<{server: import('http').Server, port: number, url: string}>}
 */
function startServer(opts = {}) {
  const port = Number.isFinite(opts.port) ? opts.port : DEFAULT_PORT;
  const host = opts.host || DEFAULT_HOST;
  return new Promise((resolve, reject) => {
    const onError = (e) => {
      server.removeListener('listening', onListening);
      reject(e);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      const actual = server.address().port;
      resolve({ server, port: actual, url: `http://${host}:${actual}` });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

module.exports = { server, startServer, buildComparison, handleRequest, readBody, DEFAULT_PORT, DEFAULT_HOST };
