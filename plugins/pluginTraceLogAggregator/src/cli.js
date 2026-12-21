#!/usr/bin/env node
'use strict';

/**
 * cli.js — 独立命令行入口（零第三方依赖，Node 18+）。
 *
 *   node src/cli.js serve [--port 3475] [--host 127.0.0.1]
 *   node src/cli.js query --input trace.json [--format markdown|html|json] [--output report.md]
 *   node src/cli.js query --hours 1 --errors-only      （仅在工作台托管环境变量下在线执行）
 *   node src/cli.js report --input trace.csv --format html --output report.html [--no-redact]
 *
 * 所有在线查询只读（GET）；独立模式不读取、不保存令牌。
 */

const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');

const errors = require('./errors');
const configMod = require('./config');
const queryBuilder = require('./queryBuilder');
const dataverseClient = require('./dataverseClient');
const offlineImport = require('./offlineImport');
const recordsMod = require('./records');
const aggregator = require('./aggregator');
const report = require('./report');
const tlsMod = require('./tls');

function printHelp() {
  console.log(`Plugin Trace Log 聚合器 CLI（只读）

用法:
  node src/cli.js serve [--port 3475] [--host 127.0.0.1]
  node src/cli.js query [--input <file.json|file.csv>] [筛选参数] [--format markdown|html|json] [--output <file>]
  node src/cli.js report --input <file.json|file.csv> [--format markdown|html|json] [--output <file>] [--no-redact]

筛选参数（在线查询需在 Toolbox 工作台托管环境中运行）:
  --from <ISO8601> --to <ISO8601> --hours <n>
  --entity <逻辑名> --message <消息名> --typename-contains <字符串>
  --correlation-id <GUID> --errors-only --min-duration <ms> --depth <n>
  --max-records <n> --timeline-correlation-id <GUID>

离线模式提示: 未连接环境时使用 --input 导入 JSON（数组 / {value:[...]}）或 CSV，完整支持聚类、耗时榜与报告导出。`);
}

function fail(e) {
  console.error(errors.describe(e));
  process.exit(1);
}

function parseCli(argv) {
  const command = argv[0] || 'help';
  const rest = argv.slice(1);
  const defs = {
    port: { type: 'string' },
    host: { type: 'string' },
    input: { type: 'string' },
    output: { type: 'string' },
    format: { type: 'string' },
    from: { type: 'string' },
    to: { type: 'string' },
    hours: { type: 'string' },
    entity: { type: 'string' },
    message: { type: 'string' },
    'typename-contains': { type: 'string' },
    'correlation-id': { type: 'string' },
    'timeline-correlation-id': { type: 'string' },
    'errors-only': { type: 'boolean' },
    'min-duration': { type: 'string' },
    depth: { type: 'string' },
    'max-records': { type: 'string' },
    redact: { type: 'boolean' },
    'no-redact': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  };
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options: defs, allowPositionals: true, strict: true });
  } catch (e) {
    throw errors.badRequest(`命令行参数不合法：${e.message}`);
  }
  return { command, values: parsed.values };
}

function toQueryInput(values) {
  return {
    from: values.from,
    to: values.to,
    hours: values.hours,
    entity: values.entity,
    message: values.message,
    typenameContains: values['typename-contains'],
    correlationId: values['correlation-id'],
    errorsOnly: Boolean(values['errors-only']),
    minDuration: values['min-duration'],
    depth: values.depth,
    maxRecords: values['max-records'],
  };
}

function renderByFormat(analysis, format, opts) {
  const fmt = String(format || 'markdown').toLowerCase();
  if (fmt === 'markdown' || fmt === 'md') return report.buildMarkdown(analysis, opts);
  if (fmt === 'html') return report.buildHtml(analysis, opts);
  if (fmt === 'json') return report.buildJson(analysis, opts);
  throw errors.badRequest('报告格式仅支持 markdown / html / json');
}

function writeOutput(output, content) {
  if (!output) {
    process.stdout.write(content.endsWith('\n') ? content : `${content}\n`);
    return;
  }
  const file = path.resolve(output);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
  console.log(`已写入: ${file}`);
}

async function runServe(values) {
  const { createServer } = require('../server');
  const cfg = configMod.loadConfig();
  const rawPort = values.port !== undefined ? values.port : (process.env.PORT || cfg.server.port || 3475);
  const port = Number(rawPort);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw errors.badRequest(`端口参数不合法：${rawPort}（必须是 1 ~ 65535 之间的整数）`);
  }
  const host = String(values.host || process.env.HOST || '127.0.0.1');
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  console.log(`Plugin Trace Log 聚合器: http://${host}:${port}`);
}

function hasOfflineFilterFlags(values) {
  return Boolean(
    values.from || values.to || values.hours
    || values.entity || values.message || values['typename-contains']
    || values['correlation-id'] || values['errors-only']
    || values['min-duration'] !== undefined || values.depth !== undefined,
  );
}

async function loadRecordsForCommand(values) {
  if (values.input) {
    const file = path.resolve(values.input);
    if (!fs.existsSync(file)) throw errors.badRequest(`输入文件不存在：${file}`);
    const content = fs.readFileSync(file, 'utf8');
    const parsed = offlineImport.parseOfflineContent(content, {
      format: 'auto',
      filename: file,
    });
    let records = parsed.records;
    let appliedQuery = null;
    if (hasOfflineFilterFlags(values)) {
      const cfg = configMod.loadConfig();
      const applyTime = Boolean(values.from || values.to || values.hours);
      const q = queryBuilder.normalizeQueryInput(toQueryInput(values), {
        defaultWindowHours: cfg.query.defaultWindowHours,
        maxRecords: cfg.query.maxRecords,
      });
      records = recordsMod.filterTraceRecords(records, q, { applyTime });
      appliedQuery = applyTime ? q : { ...q, from: '', to: '', hours: null };
    }
    return { records, source: 'offline', format: parsed.format, query: appliedQuery };
  }
  if (!dataverseClient.defaultFetchPage) {
    throw errors.badRequest('无法在线查询');
  }
  const toolbox = require(path.resolve(__dirname, '..', '..', '..', 'src', 'Toolbox.NodeBridge', 'toolbox-client'));
  if (!toolbox.isPluginMode()) {
    throw errors.auth('独立命令行模式没有连接环境：请在工作台中使用「查询」，或使用 --input 导入 JSON/CSV 离线文件。', {
      hint: '示例: node src/cli.js query --input trace.json --format markdown --output report.md',
    });
  }
  const [connCtx] = await Promise.all([toolbox.getConnectionContext('active').catch(() => null)]);
  const conn = connCtx && connCtx.connection;
  if (!conn) throw errors.auth('工作台尚未连接环境。');
  const cfg = configMod.loadConfig();
  const q = queryBuilder.normalizeQueryInput(toQueryInput(values), {
    defaultWindowHours: cfg.query.defaultWindowHours,
    maxRecords: cfg.query.maxRecords,
  });
  const out = await dataverseClient.queryTraceLogs(q, {
    fetchPage: dataverseClient.defaultFetchPage,
    allowedOrigins: [dataverseClient.normalizeOrigin(conn.orgUrl)].filter(Boolean),
    expectedOrgPath: dataverseClient.orgPathOf(conn.orgUrl),
    timeBudgetMs: cfg.query.timeBudgetMs,
  });
  const records = recordsMod.toTraceRecords(out.records);
  return { records, source: 'online', query: q, truncated: out.truncated, truncatedReason: out.truncatedReason };
}

async function runQuery(values) {
  const loaded = await loadRecordsForCommand(values);
  const cmdCfg = configMod.loadConfig();
  const analysis = aggregator.aggregate(loaded.records, {
    source: loaded.source,
    query: loaded.query || null,
    truncated: loaded.truncated,
    truncatedReason: loaded.truncatedReason,
  });
  const redact = values['no-redact'] ? false : (values.redact === false ? false : cmdCfg.report.defaultRedact !== false);
  let timeline = [];
  if (values['timeline-correlation-id']) {
    const guid = queryBuilder.normalizeGuid(values['timeline-correlation-id'], 'CorrelationId');
    timeline = aggregator.buildTimelineFromRecords(analysis.records, guid);
  }
  const format = values.format || 'markdown';
  const content = renderByFormat(analysis, format, { redact, timeline });
  writeOutput(values.output || null, content);
}

async function main() {
  const argv = process.argv.slice(2);
  const { command, values } = parseCli(argv);
  if (values.help || command === 'help') return printHelp();
  if (command === 'serve') return runServe(values);
  if (command === 'query') return runQuery(values);
  if (command === 'report') {
    if (!values.input) throw errors.badRequest('report 命令需要 --input <file.json|file.csv>');
    return runQuery(values);
  }
  throw errors.badRequest(`未知命令：${command}`);
}

if (require.main === module) {
  tlsMod.enableSystemTrust();
  main().catch((e) => fail(e));
}

module.exports = { main, toQueryInput, renderByFormat };
