'use strict';

/**
 * server.js — zero-dependency HTTP server for the comparer UI.
 *
 *   node server.js          -> http://localhost:3465
 *
 * Read-only by construction: the only outbound calls are Dataverse MCP metadata
 * reads. There is no endpoint that writes to an environment, and no endpoint
 * that syncs anything between environments.
 */

const http = require('http');
const path = require('path');
const fs = require('fs');
const { URL } = require('url');

const configMod = require('./src/config');
const authMod = require('./src/auth');
const errors = require('./src/errors');
const { createRunLog } = require('./src/runlog');

const runlog = createRunLog({ app: 'dataverseEnvironmentComparer' });
const { MetadataReader } = require('./src/metadataReader');
const { ToolboxMetadataReader } = require('./src/toolboxMetadataReader');
const toolbox = require(path.resolve(__dirname, '..', '..', 'src', 'Toolbox.NodeBridge', 'toolbox-client'));
const { describeTools } = require('./src/capabilities');
const { compareEnvironments, KINDS } = require('./src/compare');
const reportMod = require('./src/report');

const PUBLIC_DIR = path.resolve(__dirname, 'public');
const MAX_BODY_BYTES = 256 * 1024;

const VERSION = (() => {
  try { return require('./package.json').version || '0.1.0'; } catch (e) { return '0.1.0'; }
})();

const STATUS_BY_KIND = {
  auth: 401,
  permission: 403,
  not_found: 404,
  unsupported: 501,
  bad_request: 400,
  network: 502,
  server: 502,
  config: 500,
  unknown: 500,
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj, null, 2);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function sendText(res, status, text, contentType) {
  res.writeHead(status, { 'Content-Type': `${contentType}; charset=utf-8`, 'Cache-Control': 'no-store' });
  res.end(text);
}

function sendError(res, e) {
  const kind = errors.classify(e);
  const status = (e && e.httpStatus) || STATUS_BY_KIND[kind] || 500;
  sendJson(res, status, {
    error: String(e.message || e).split('\n')[0],
    kind,
    // An explicit hint on the error is more specific than the kind default.
    hint: e.hint || errors.HINTS[kind],
  });
}

function badReq(msg, extra = {}) {
  const err = new Error(msg);
  err.kind = 'bad_request';
  if (extra.httpStatus) err.httpStatus = extra.httpStatus;
  if (extra.hint) err.hint = extra.hint;
  return err;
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
        fail(badReq(`请求体超过上限（${Math.round(maxBytes / 1024)} KB）`, { httpStatus: 413 }));
        if (typeof req.pause === 'function') req.pause();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (err) { reject(badReq('请求体不是合法 JSON')); }
    });
    req.on('error', (e) => fail(e));
  });
}

function sendFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
  }[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' });
  fs.createReadStream(filePath).pipe(res);
}

function publicConfig(cfg) {
  return {
    environments: {
      source: { name: cfg.environments.source.name, environmentUrl: cfg.environments.source.environmentUrl, mcpEndpoint: cfg.environments.source.mcpEndpoint, tenantId: cfg.environments.source.tenantId },
      target: { name: cfg.environments.target.name, environmentUrl: cfg.environments.target.environmentUrl, mcpEndpoint: cfg.environments.target.mcpEndpoint, tenantId: cfg.environments.target.tenantId },
    },
    compare: {
      attributeWhitelist: cfg.compare.attributeWhitelist,
      ignoreAttributes: cfg.compare.ignoreAttributes,
      tableProps: cfg.compare.tableProps,
      optionsCompare: cfg.compare.optionsCompare,
      optionsCompareDepth: cfg.compare.optionsCompareDepth,
      maxTables: cfg.compare.tables.maxTables,
      maxAttributesPerTable: cfg.compare.maxAttributesPerTable,
      include: cfg.compare.tables.include,
      exclude: cfg.compare.tables.exclude,
      ignoreSystemPrefixes: cfg.compare.tables.ignoreSystemPrefixes,
      concurrency: cfg.compare.concurrency,
      cacheTtlMs: cfg.compare.cacheTtlMs,
    },
    cacheFile: authMod.CACHE_FILE,
    tokenCached: fs.existsSync(authMod.CACHE_FILE),
    kinds: KINDS,
  };
}

/** Apply request overrides onto a config copy. */
function withOverrides(cfg, body = {}) {
  const out = JSON.parse(JSON.stringify(cfg));
  if (Array.isArray(body.include)) out.compare.tables.include = body.include.filter(Boolean);
  if (Array.isArray(body.exclude)) out.compare.tables.exclude = body.exclude.filter(Boolean);
  if (body.maxTables !== undefined && body.maxTables !== null && body.maxTables !== '') {
    const n = Number(body.maxTables);
    if (!Number.isInteger(n) || n <= 0) throw badReq(`maxTables 必须是正整数，收到 "${body.maxTables}"`);
    out.compare.tables.maxTables = n;
  }
  if (typeof body.optionsCompare === 'boolean') out.compare.optionsCompare = body.optionsCompare;
  if (body.optionsCompareDepth === 'full' || body.optionsCompareDepth === 'basic') {
    out.compare.optionsCompareDepth = body.optionsCompareDepth;
  }
  if (body.concurrency !== undefined && body.concurrency !== null && body.concurrency !== '') {
    const c = Number(body.concurrency);
    if (!Number.isInteger(c) || c < 1 || c > 16) throw badReq(`concurrency 必须是 1-16 的整数，收到 "${body.concurrency}"`);
    out.compare.concurrency = c;
  }
  return out;
}

function tableList(body) {
  const raw = body.tables || body.table;
  if (!raw) return null;
  const list = Array.isArray(raw) ? raw : String(raw).split(',');
  const clean = list.map((s) => String(s).trim()).filter(Boolean);
  return clean.length ? clean : null;
}

// ---------------------------------------------------------------- auth (UI)

/**
 * Per-environment interactive login, triggered from the page.
 *
 * Two environments means two independent consents, so state is tracked per
 * environment. MSAL blocks until the browser flow finishes, therefore the POST
 * returns immediately and the page polls GET /api/login/status.
 */
const LOGIN_TIMEOUT_MS = 180_000;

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

function createServer({
  loadConfig = configMod.loadConfig,
  makeReader = null,
  auth = authMod,
  loginTimeoutMs = LOGIN_TIMEOUT_MS,
} = {}) {
  /** Last successful comparison + effective config, reused by /api/report so the UI does not re-run it. */
  let last = null;
  let lastCfg = null;

  const loginStates = { source: freshLoginState(), target: freshLoginState() };
  const loginSeq = { source: 0, target: 0 };

  function authPayload() {
    return {
      source: { ...loginStates.source },
      target: { ...loginStates.target },
      tokenCached: Boolean(auth.CACHE_FILE) && fs.existsSync(auth.CACHE_FILE),
    };
  }

  function safeLoadConfig() {
    if (!toolbox.isPluginMode()) return loadConfig();
    try {
      return loadConfig();
    } catch {
      return {
        environments: {
          source: { name: '源环境', environmentUrl: '', mcpEndpoint: '', tenantId: '' },
          target: { name: '目标环境', environmentUrl: '', mcpEndpoint: '', tenantId: '' },
        },
        compare: {
          attributeWhitelist: [],
          ignoreAttributes: [],
          tableProps: [],
          optionsCompare: true,
          optionsCompareDepth: 'basic',
          tables: { maxTables: 300, include: [], exclude: [], ignoreSystemPrefixes: [] },
          maxAttributesPerTable: 500,
          concurrency: 4,
          cacheTtlMs: 300000,
        },
      };
    }
  }

  // Injection point for tests: keep the HTTP layer independent from MSAL/MCP.
  const readerFor = (cfg, key) => {
    if (makeReader) return makeReader(cfg, key);
    if (toolbox.isPluginMode() && cfg.environments[key] && cfg.environments[key].toolboxConnectionId) {
      return new ToolboxMetadataReader({ cfg, envKey: key, connId: cfg.environments[key].toolboxConnectionId });
    }
    return new MetadataReader({ cfg, envKey: key, allowInteractive: false });
  };

  // Metadata cache lives on the reader, so readers survive across requests for
  // `cacheTtlMs` to work. Keyed by env + endpoint + toolMap; per-run filter /
  // depth overrides update `reader.cfg` dynamically so UI overrides NEVER get
  // silently ignored on run 2+.
  const sharedReaders = new Map();
  const sharedReader = (cfg, key) => {
    const toolMapSig = JSON.stringify((cfg.mcp && cfg.mcp.toolMap) || {});
    const mapKey = `${key}|${cfg.environments[key].environmentUrl}|${cfg.environments[key].mcpEndpoint || ''}|${toolMapSig}`;
    if (!sharedReaders.has(mapKey)) {
      sharedReaders.set(mapKey, readerFor(cfg, key));
    } else {
      const existing = sharedReaders.get(mapKey);
      if (existing && typeof existing === 'object') {
        existing.cfg = cfg;
        if ('_ttl' in existing) existing._ttl = (cfg.compare && cfg.compare.cacheTtlMs) || 0;
      }
    }
    return sharedReaders.get(mapKey);
  };

  async function runLogin(cfg, envKey, seq) {
    const state = loginStates[envKey];
    let timer = null;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`等待浏览器授权超时（${loginTimeoutMs / 1000}s）：${envKey} 环境在浏览器中没有完成登录`)),
          loginTimeoutMs,
        );
        if (timer.unref) timer.unref();
      });
      const loginPromise = Promise.resolve().then(() => auth.getTokenForEnv(cfg, envKey, { forceLogin: true }));
      loginPromise.catch(() => { /* suppress late rejection if timeout/logout won */ });
      const res = await Promise.race([loginPromise, timeout]);
      if (seq !== loginSeq[envKey]) return;
      sharedReaders.clear();
      Object.assign(state, {
        status: 'success',
        finishedAt: new Date().toISOString(),
        account: res.account ? res.account.username : null,
        scope: res.scope || null,
        message: `登录成功${res.account ? `：${res.account.username}` : ''}`,
        kind: null,
        hint: null,
      });
    } catch (e) {
      if (seq !== loginSeq[envKey]) return;
      const raw = String(e.message || e).split('\n')[0];
      let kind = errors.classify(e);
      let hint = e.hint || errors.HINTS[kind] || null;
      if (/等待浏览器授权超时/.test(raw)) {
        kind = 'auth';
        hint = '浏览器没有完成授权。请重试，或改用终端 node src/cli.js login --env ' + envKey + ' 观察详细输出。';
      } else if (/EADDRINUSE|address already in use|端口 .* 全部被占用/i.test(raw)) {
        kind = 'auth';
        hint = `本地回调端口 ${cfg.auth.redirectPort} 被上一次未完成的授权占用：重启本服务后重试。`;
      }
      Object.assign(state, {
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

  function startLogin(cfg, envKey) {
    if (envKey !== 'source' && envKey !== 'target') {
      throw badReq(`未知环境: "${envKey}"（仅支持 source 或 target）`);
    }
    if (loginStates[envKey].status === 'pending') return false;
    loginSeq[envKey] += 1;
    const seq = loginSeq[envKey];
    Object.assign(loginStates[envKey], {
      ...freshLoginState(),
      status: 'pending',
      startedAt: new Date().toISOString(),
      message: `已打开浏览器窗口，请完成 ${cfg.environments[envKey].environmentUrl} 的登录授权`,
      hint: cfg.environments[envKey].loginHint || null,
    });
    runLogin(cfg, envKey, seq);
    return true;
  }

  const requireRealConfig = (cfg) => {
    const issues = configMod.detectPlaceholders(cfg);
    if (!issues.length) return;
    const err = new Error(
      `配置里仍有占位符，未执行对比：${issues.map((i) => `${i.field} = ${i.value}`).join('；')}`,
    );
    err.kind = 'bad_request';
    err.hint = '请在 config.json 填写真实环境地址，或先用 config.example.json 对照检查。';
    throw err;
  };

  return http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch (e) {
      return sendError(res, badReq('请求 URL 不合法'));
    }
    const startedAt = Date.now();
    res.on('finish', () => {
      // Only record what is useful for diagnosis — no query strings with table
      // names would help, but the path is enough and avoids logging user input.
      runlog.event('http', {
        method: req.method,
        path: url.pathname,
        status: res.statusCode,
        ms: Date.now() - startedAt,
      });
    });

    try {
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        return sendFile(res, path.join(PUBLIC_DIR, 'index.html'));
      }

      if (req.method === 'GET' && url.pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, tool: 'dataverseEnvironmentComparer', time: new Date().toISOString() });
      }

      if (req.method === 'GET' && url.pathname === '/api/config') {
        const cfg = safeLoadConfig();
        if (toolbox.isPluginMode()) {
          let hosted = { connections: [], activeConnectionId: null };
          try { hosted = (await toolbox.getConnections()) || hosted; } catch { /* ignore */ }
          return sendJson(res, 200, {
            ...publicConfig(cfg),
            hostedInToolbox: true,
            hostedConnections: hosted.connections || [],
            activeConnectionId: hosted.activeConnectionId || null,
            placeholderIssues: [],
          });
        }
        return sendJson(res, 200, {
          ...publicConfig(cfg),
          placeholderIssues: configMod.detectPlaceholders(cfg),
        });
      }

      if (req.method === 'POST' && url.pathname === '/api/cache/clear') {
        for (const reader of sharedReaders.values()) {
          if (typeof reader.clearCache === 'function') reader.clearCache();
        }
        return sendJson(res, 200, { ok: true, cleared: sharedReaders.size });
      }

      if (req.method === 'GET' && url.pathname === '/api/login/status') {
        if (toolbox.isPluginMode()) {
          let hosted = { connections: [], activeConnectionId: null };
          try { hosted = (await toolbox.getConnections()) || hosted; } catch { /* ignore */ }
          return sendJson(res, 200, {
            hostedInToolbox: true,
            hostedConnections: hosted.connections || [],
            activeConnectionId: hosted.activeConnectionId || null,
            source: { status: 'success' },
            target: { status: 'success' },
            tokenCached: true,
          });
        }
        return sendJson(res, 200, authPayload());
      }

      if (req.method === 'POST' && url.pathname === '/api/login') {
        const body = await readBody(req);
        const envKey = String(body.env || 'source');
        if (envKey !== 'source' && envKey !== 'target') {
          throw badReq(`参数 env 必须是 source 或 target，收到 "${envKey}"`);
        }
        const cfg = loadConfig();
        const started = startLogin(cfg, envKey);
        return sendJson(res, started ? 202 : 409, { ...authPayload(), env: envKey, alreadyRunning: !started });
      }

      if (req.method === 'POST' && url.pathname === '/api/logout') {
        const cfg = loadConfig();
        await auth.logout(cfg);
        loginSeq.source += 1;
        loginSeq.target += 1;
        loginStates.source = freshLoginState();
        loginStates.target = freshLoginState();
        sharedReaders.clear();
        return sendJson(res, 200, { ...authPayload(), ok: true });
      }

      if (req.method === 'GET' && url.pathname === '/api/tools') {
        const cfg = loadConfig();
        const which = url.searchParams.get('env') || 'both';
        if (which !== 'both' && which !== 'source' && which !== 'target') {
          throw badReq(`参数 env 必须是 source、target 或 both，收到 "${which}"`);
        }
        const keys = which === 'both' ? ['source', 'target'] : [which];
        const result = {};
        for (const key of keys) {
          const reader = readerFor(cfg, key);
          try {
            const tools = await reader.tools();
            const caps = await reader.capabilities();
            result[key] = {
              environmentUrl: cfg.environments[key].environmentUrl,
              toolCount: tools.length,
              tools: describeTools(tools),
              capabilities: { listTables: caps.listTables && caps.listTables.name, describeTable: caps.describeTable && caps.describeTable.name },
              missing: caps.missing,
            };
          } catch (e) {
            const kind = errors.classify(e);
            result[key] = { environmentUrl: cfg.environments[key].environmentUrl, error: String(e.message).split('\n')[0], kind, hint: e.hint || errors.HINTS[kind] };
          }
        }
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && (url.pathname === '/api/compare' || url.pathname === '/api/report')) {
        const body = await readBody(req);
        const cfg = withOverrides(safeLoadConfig(), body);

        if (toolbox.isPluginMode() && (body.sourceConnectionId || body.targetConnectionId)) {
          const hosted = await toolbox.getConnections();
          const list = (hosted && hosted.connections) || [];
          const srcConn = list.find((c) => c.id === body.sourceConnectionId);
          const tgtConn = list.find((c) => c.id === body.targetConnectionId);
          if (!srcConn || !srcConn.isConnected) throw badReq('请先在工作台连接所选的「源环境」。');
          if (!tgtConn || !tgtConn.isConnected) throw badReq('请先在工作台连接所选的「目标环境」。');
          cfg.environments.source = {
            ...cfg.environments.source,
            name: `[${srcConn.environmentTag}] ${srcConn.name}`,
            environmentUrl: srcConn.orgUrl,
            mcpEndpoint: `Toolbox 统一网关 (${srcConn.environmentType})`,
            toolboxConnectionId: srcConn.id,
          };
          cfg.environments.target = {
            ...cfg.environments.target,
            name: `[${tgtConn.environmentTag}] ${tgtConn.name}`,
            environmentUrl: tgtConn.orgUrl,
            mcpEndpoint: `Toolbox 统一网关 (${tgtConn.environmentType})`,
            toolboxConnectionId: tgtConn.id,
          };
        }

        const format = String(body.format || url.searchParams.get('format') || (url.pathname === '/api/report' ? 'html' : 'json')).toLowerCase();
        const wantsReport = format === 'html' || format === 'markdown' || format === 'md' || format === 'csv';

        // /api/compare always re-reads Dataverse; /api/report reuses the last run
        // so exporting a document does not hit the environments again.
        if (url.pathname === '/api/compare' || !last) {
          if (!toolbox.isPluginMode()) requireRealConfig(cfg);
          const readers = {
            source: sharedReader(cfg, 'source'),
            target: sharedReader(cfg, 'target'),
          };
          if (body.reuse === false) {
            for (const r of Object.values(readers)) if (typeof r.clearCache === 'function') r.clearCache();
          }
          last = await compareEnvironments({ cfg, readers, tables: tableList(body) });
          lastCfg = cfg;
        }

        if (!wantsReport) {
          return sendJson(res, 200, {
            status: last.status,
            startedAt: last.startedAt,
            finishedAt: last.finishedAt,
            durationMs: last.durationMs,
            environments: last.environments,
            summary: last.summary,
            tables: last.tables,
            attributes: last.attributes,
            unsupported: last.unsupported,
            skipped: last.skipped,
          });
        }

        const effectiveCfg = lastCfg || cfg;
        const data = reportMod.buildReportData(last, {
          tool: 'dataverseEnvironmentComparer',
          version: VERSION,
          generatedAt: new Date().toISOString(),
          configSummary: {
            attributeWhitelist: effectiveCfg.compare.attributeWhitelist,
            ignoreAttributes: effectiveCfg.compare.ignoreAttributes,
            optionsCompare: effectiveCfg.compare.optionsCompare,
            optionsCompareDepth: effectiveCfg.compare.optionsCompareDepth,
          },
        });
        if (format === 'csv') {
          return sendText(res, 200, `\ufeff${reportMod.renderCsv(data)}`, 'text/csv');
        }
        if (format === 'markdown' || format === 'md') {
          return sendText(res, 200, reportMod.renderMarkdown(data), 'text/markdown');
        }
        return sendText(res, 200, reportMod.renderHtml(data), 'text/html');
      }

      if (req.method === 'GET' && url.pathname === '/api/report') {
        if (!last) return sendJson(res, 409, { error: '还没有对比结果，请先运行一次对比', kind: 'bad_request' });
        const format = String(url.searchParams.get('format') || 'html').toLowerCase();
        const effectiveCfg = lastCfg || loadConfig();
        const data = reportMod.buildReportData(last, {
          tool: 'dataverseEnvironmentComparer',
          version: VERSION,
          generatedAt: new Date().toISOString(),
          configSummary: {
            attributeWhitelist: effectiveCfg.compare.attributeWhitelist,
            ignoreAttributes: effectiveCfg.compare.ignoreAttributes,
            optionsCompare: effectiveCfg.compare.optionsCompare,
            optionsCompareDepth: effectiveCfg.compare.optionsCompareDepth,
          },
        });
        if (format === 'csv') return sendText(res, 200, `\ufeff${reportMod.renderCsv(data)}`, 'text/csv');
        if (format === 'markdown' || format === 'md') return sendText(res, 200, reportMod.renderMarkdown(data), 'text/markdown');
        if (format === 'json') return sendJson(res, 200, last);
        return sendText(res, 200, reportMod.renderHtml(data), 'text/html');
      }

      return sendJson(res, 404, { error: `未知路径: ${url.pathname}` });
    } catch (e) {
      return sendError(res, e);
    }
  });
}

function resolveListenTarget() {
  const host = process.env.HOST || '127.0.0.1';
  let cfgPort = null;
  let cfg = null;
  try {
    cfg = configMod.loadConfig();
    if (cfg && cfg.server && cfg.server.port) cfgPort = cfg.server.port;
  } catch (e) {
    // Allow startup even if config needs fixing
  }
  const port = Number(process.env.PORT || cfgPort || 3465);
  return { host, port, cfg };
}

if (require.main === module) {
  authMod.enableSystemTrust();
  const { host, port, cfg } = resolveListenTarget();
  createServer().listen(port, host, () => {
    console.log(`dataverseEnvironmentComparer UI: http://${host}:${port}`);
    if (cfg) {
      console.log(`  源环境  : ${cfg.environments.source.environmentUrl}`);
      console.log(`  目标环境: ${cfg.environments.target.environmentUrl}`);
    }
    console.log('  只读对比，不会修改任何环境。');
  });
}

module.exports = { createServer, publicConfig, withOverrides, readBody, resolveListenTarget, STATUS_BY_KIND, MAX_BODY_BYTES };
