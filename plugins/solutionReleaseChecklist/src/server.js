'use strict';

/**
 * server.js
 * 本地 Web UI。只监听 127.0.0.1。
 *
 *   GET  /                  界面
 *   GET  /app.js /styles.css
 *   GET  /api/health        存活探测（launcher 用）
 *   GET  /api/defaults      启动时指定的默认路径
 *   GET  /api/manual?configPath=...   人工事项与确认状态
 *   POST /api/validate      { configPath }
 *   POST /api/run           { configPath, snapshotPath, outputDir, live }
 *   POST /api/manual        { configPath, itemId, confirmed, by, note, outputDir }
 *   POST /api/export        { ...run 参数, format: 'html' | 'json' }
 *
 * 唯一会写盘的动作：人工结论文件（用户显式点击确认）与导出报告。
 * 不会对外部环境做任何写操作。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const pkg = require('../package.json');
const { loadConfigFile, isPlainObject } = require('./configValidator');
const { readSnapshotFile } = require('./snapshotReader');
const { McpDataverseClient, UnavailableDataSource } = require('./mcpDataverseClient');
const { ToolboxLiveDataverseClient } = require('./toolboxDataverseClient');
const toolbox = require(path.resolve(__dirname, '..', '..', '..', 'src', 'Toolbox.NodeBridge', 'toolbox-client'));
const { runChecks } = require('./checkRunner');
const { buildHtmlReport, buildJsonReport } = require('./report');
const { loadManualResults, saveManualResults, setItem, defaultManualPath, emptyStore } = require('./manualStore');
const { verdictExitCode } = require('./resultSummary');
const { CATEGORY_LABELS, SOURCE_LABELS } = require('./checks/result');
const { InputError } = require('./errors');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const DEFAULT_PORT = 3473;
const DEFAULT_HOST = '127.0.0.1';
const MAX_BODY_BYTES = 2 * 1024 * 1024;

const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
};

const serverDefaults = { configPath: null, snapshotPath: null, outputDir: null };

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

function sendText(res, status, body, type = 'text/plain; charset=utf-8') {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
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
        reject(new InputError('BODY_TOO_LARGE', `请求体超过 ${Math.round(maxBytes / 1024)} KB 上限`));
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

function assertCsrfSafe(req) {
  const headers = req.headers || {};
  const origin = headers.origin;
  if (origin) {
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      throw new InputError('FORBIDDEN_ORIGIN', '拒绝非法 Origin 请求');
    }
    const host = parsed.hostname.toLowerCase();
    const localHosts = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !localHosts.has(host)) {
      throw new InputError('FORBIDDEN_ORIGIN', `拒绝跨站请求来源: ${origin}`);
    }
  }
  const ct = String(headers['content-type'] || '').toLowerCase();
  if (!ct.startsWith('application/json')) {
    throw new InputError('UNSUPPORTED_MEDIA_TYPE', 'POST 请求必须使用 Content-Type: application/json');
  }
}

async function parseJsonObjectBody(req) {
  const raw = await readBody(req);
  let parsed;
  try {
    parsed = raw ? JSON.parse(raw) : {};
  } catch (e) {
    throw new InputError('BAD_REQUEST', `请求体 JSON 解析失败: ${e.message}`);
  }
  if (!isPlainObject(parsed)) {
    throw new InputError('BAD_REQUEST', '请求体必须是 JSON 对象');
  }
  return parsed;
}

function errorHttpStatus(e) {
  const code = e && e.code;
  if (code === 'FORBIDDEN_ORIGIN') return 403;
  if (code === 'UNSUPPORTED_MEDIA_TYPE') return 415;
  if (code === 'CONFIG_NOT_FOUND' || code === 'SNAPSHOT_NOT_FOUND') return 404;
  if (code === 'BODY_TOO_LARGE' || code === 'SNAPSHOT_TOO_LARGE') return 413;
  if (e instanceof InputError || e instanceof SyntaxError || code === 'BAD_REQUEST') return 400;
  return 500;
}

function requireConfigPath(body) {
  const configPath = body.configPath || serverDefaults.configPath;
  if (!configPath || !String(configPath).trim()) {
    throw new InputError('MISSING_INPUT', '请提供发布配置路径（--config 或界面输入）');
  }
  return path.resolve(String(configPath).trim());
}

function resolveOutputDir(body, config) {
  return path.resolve(
    (body && body.outputDir) || serverDefaults.outputDir || (config && config.output && config.output.dir) || 'release-report'
  );
}

function buildDataSourceFor(body, config) {
  const snapshotPath = body.snapshotPath || serverDefaults.snapshotPath || config.target.snapshot;
  if (snapshotPath) {
    const read = readSnapshotFile(snapshotPath);
    return { data: read.dataSource, warnings: read.warnings };
  }
  if (body.live === true && toolbox.isPluginMode()) {
    return {
      data: new ToolboxLiveDataverseClient('active'),
      warnings: [],
    };
  }
  if (body.live === true && config.mcp && config.mcp.enabled) {
    return {
      data: new McpDataverseClient({
        enabled: true,
        bridgeUrl: config.mcp.bridgeUrl,
        token: config.mcp.token,
        environmentId: config.target.environment.id,
        timeoutMs: config.mcp.timeoutMs,
      }),
      warnings: [],
    };
  }
  return {
    data: new UnavailableDataSource(
      body.live === true
        ? '已请求实时检查，但 MCP 未启用或未配置桥接端点；环境相关检查标记为 NOT_CHECKED。'
        : '未提供环境快照；勾选"尝试实时 MCP 检查"或输入快照路径。'
    ),
    warnings: [],
  };
}

async function buildRun(body) {
  const configPath = requireConfigPath(body);
  const loaded = loadConfigFile(configPath);
  if (!loaded.valid) {
    const err = new InputError(
      'CONFIG_INVALID',
      `配置校验失败：${loaded.errors.map((e) => `${e.path}: ${e.message}`).join('；')}`,
      '请先修正发布配置'
    );
    err.errors = loaded.errors;
    throw err;
  }
  const config = loaded.config;
  const outputDir = resolveOutputDir(body, config);
  const manualPath = body.manualResultsPath ? path.resolve(body.manualResultsPath) : defaultManualPath(outputDir);
  const manual = loadManualResults(manualPath);
  const { data, warnings } = buildDataSourceFor(body, config);

  const doc = await runChecks({
    config,
    validation: { errors: loaded.errors, warnings: loaded.warnings },
    data,
    manualResults: manual.data,
    configPath,
  });
  if (warnings.length) {
    doc.validation.warnings = doc.validation.warnings.concat(
      warnings.map((message) => ({ code: 'SNAPSHOT_WARNING', path: 'snapshot', message }))
    );
  }
  doc.manualResultsPath = manual.path;
  doc.manualResultsExists = manual.exists;
  doc.reportFiles = { dir: outputDir, html: null, json: null };
  return { doc, config, outputDir, manualPath };
}

async function handleRequest(req, res) {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    sendText(res, 400, 'Bad request URL');
    return;
  }
  const pathname = url.pathname;

  if (req.method === 'GET') {
    const entry = STATIC_FILES[pathname];
    if (entry) {
      fs.readFile(path.join(PUBLIC_DIR, entry.file), (err, data) => {
        if (err) {
          sendText(res, 500, `无法读取静态文件 ${entry.file}: ${err.code || err.message}`);
          return;
        }
        res.writeHead(200, { 'Content-Type': entry.type, 'Cache-Control': 'no-store' });
        res.end(data);
      });
      return;
    }
  }

  try {
    if (req.method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, { ok: true, tool: pkg.name, version: pkg.version, port: server.address()?.port || null });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/defaults') {
      let hostedConnection = null;
      if (toolbox.isPluginMode()) {
        try {
          const ctx = await toolbox.getConnectionContext('active');
          hostedConnection = ctx && ctx.connection ? ctx.connection : null;
        } catch { hostedConnection = null; }
      }
      sendJson(res, 200, {
        ok: true,
        tool: pkg.name,
        version: pkg.version,
        defaults: serverDefaults,
        categoryLabels: CATEGORY_LABELS,
        sourceLabels: SOURCE_LABELS,
        hostedInToolbox: toolbox.isPluginMode(),
        hostedConnection,
        port: server.address()?.port || null,
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/manual') {
      const configPath = requireConfigPath({ configPath: url.searchParams.get('configPath') });
      const loaded = loadConfigFile(configPath);
      if (!loaded.config) {
        throw new InputError('CONFIG_INVALID', '配置无效，无法读取人工事项', '请先修正发布配置');
      }
      const queryOutputDir = url.searchParams.get('outputDir');
      const queryManualPath = url.searchParams.get('manualResultsPath');
      const outputDir = resolveOutputDir({ outputDir: queryOutputDir || null }, loaded.config);
      const manualPath = queryManualPath ? path.resolve(queryManualPath) : defaultManualPath(outputDir);
      const store = loadManualResults(manualPath);
      sendJson(res, 200, {
        ok: true,
        path: store.path,
        exists: store.exists,
        items: loaded.config.manualItems.map((item) => {
          const c = store.data.items[item.id];
          return {
            ...item,
            confirmed: Boolean(c && c.confirmed === true),
            confirmedBy: (c && c.confirmedBy) || null,
            confirmedAt: (c && c.confirmedAt) || null,
            note: (c && c.note) || null,
          };
        }),
      });
      return;
    }

    if (req.method === 'POST' && pathname.startsWith('/api/')) {
      assertCsrfSafe(req);
    }

    if (req.method === 'POST' && pathname === '/api/validate') {
      const body = await parseJsonObjectBody(req);
      const loaded = loadConfigFile(requireConfigPath(body));
      sendJson(res, 200, {
        ok: true,
        valid: loaded.valid,
        errors: loaded.errors,
        warnings: loaded.warnings,
        summary: loaded.config
          ? {
              solution: loaded.config.solution,
              target: loaded.config.target,
              counts: {
                flows: loaded.config.flows.length,
                environmentVariables: loaded.config.environmentVariables.length,
                connectionReferences: loaded.config.connectionReferences.length,
                manualItems: loaded.config.manualItems.length,
              },
              checks: loaded.config.checks,
            }
          : null,
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/run') {
      const body = await parseJsonObjectBody(req);
      const { doc, config } = await buildRun(body);
      const safeDoc = buildJsonReport(doc, {
        redaction: config.redaction.enabled,
        extraKeys: config.redaction.keys,
      });
      sendJson(res, 200, {
        ok: true,
        doc: safeDoc,
        exitCode: verdictExitCode(safeDoc.summary.verdict),
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/manual') {
      const body = await parseJsonObjectBody(req);
      const configPath = requireConfigPath(body);
      const loaded = loadConfigFile(configPath);
      if (!loaded.valid || !loaded.config) throw new InputError('CONFIG_INVALID', '配置无效，无法记录人工结论');
      const item = loaded.config.manualItems.find((i) => i.id === body.itemId);
      if (!item) throw new InputError('UNKNOWN_MANUAL_ITEM', `配置中没有人工事项 "${body.itemId}"`);
      const outputDir = resolveOutputDir(body, loaded.config);
      const manualPath = body.manualResultsPath ? path.resolve(String(body.manualResultsPath)) : defaultManualPath(outputDir);
      const store = loadManualResults(manualPath);
      if (!store.data.items) store.data = emptyStore();
      setItem(store.data, item.id, {
        confirmed: body.confirmed !== false,
        confirmedBy: body.by,
        note: body.note,
      });
      const saved = saveManualResults(manualPath, store.data);
      sendJson(res, 200, { ok: true, path: saved.path, itemId: item.id, confirmed: body.confirmed !== false });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/export') {
      const body = await parseJsonObjectBody(req);
      const { doc, config } = await buildRun(body);
      const format = String(body.format || 'html').toLowerCase();
      const redactionOpts = { redaction: config.redaction.enabled, extraKeys: config.redaction.keys };
      if (format === 'json') {
        const json = buildJsonReport(doc, redactionOpts);
        sendJson(res, 200, { ok: true, filename: `release-check-${Date.now()}.json`, content: JSON.stringify(json, null, 2) });
        return;
      }
      if (format !== 'html') throw new InputError('BAD_FORMAT', `不支持的格式: ${format}`);
      sendJson(res, 200, {
        ok: true,
        filename: `release-check-${Date.now()}.html`,
        content: buildHtmlReport(doc, redactionOpts),
      });
      return;
    }

    sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: `未知路由: ${pathname}` } });
  } catch (e) {
    const status = errorHttpStatus(e);
    sendJson(res, status, {
      ok: false,
      error: { code: (e && e.code) || 'ERROR', message: (e && e.message) || String(e), hint: (e && e.hint) || null, errors: (e && e.errors) || null },
    });
  }
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((e) => {
    if (!res.headersSent) {
      sendJson(res, 500, { ok: false, error: { code: 'INTERNAL', message: e && e.message ? e.message : String(e) } });
    } else if (!res.writableEnded) {
      res.end();
    }
  });
});

/**
 * @param {object} opts { port, host, configPath, snapshotPath, outputDir }
 */
function startServer(opts = {}) {
  serverDefaults.configPath = opts.configPath || null;
  serverDefaults.snapshotPath = opts.snapshotPath || null;
  serverDefaults.outputDir = opts.outputDir || null;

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

module.exports = { server, startServer, buildRun, handleRequest, readBody, DEFAULT_PORT, DEFAULT_HOST };
