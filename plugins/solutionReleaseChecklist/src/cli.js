#!/usr/bin/env node
'use strict';

/**
 * cli.js
 *
 *   release-check validate --config .\release-checks.json
 *   release-check run --config .\release-checks.json --snapshot .\target-environment.json
 *   release-check run --config .\release-checks.json --output-dir .\release-report
 *   release-check manual --config .\release-checks.json --list
 *   release-check manual --config .\release-checks.json --item backup --by zdh --note "BK-01"
 *   release-check serve
 *
 * Exit codes
 *   0  PASS
 *   1  FAIL（存在阻断性失败）
 *   2  PENDING（必填人工事项待确认 / 阻断项未检查）
 *   3  配置或参数错误（不会访问任何环境）
 *   4  运行期错误（快照/报告/端口等 IO 问题）
 */

const fs = require('fs');
const path = require('path');
const { Command } = require('commander');

const pkg = require('../package.json');
const { loadConfigFile } = require('./configValidator');
const { readSnapshotFile } = require('./snapshotReader');
const { McpDataverseClient, UnavailableDataSource } = require('./mcpDataverseClient');
const { runChecks } = require('./checkRunner');
const { buildHtmlReport, buildJsonReport } = require('./report');
const { loadManualResults, saveManualResults, setItem, defaultManualPath, emptyStore } = require('./manualStore');
const { verdictExitCode } = require('./resultSummary');
const { InputError } = require('./errors');
const { startServer, DEFAULT_PORT, DEFAULT_HOST } = require('./server');

const EXIT = { PASS: 0, FAIL: 1, PENDING: 2, CONFIG: 3, RUNTIME: 4 };

function reportError(error) {
  const code = error && error.code ? error.code : 'ERROR';
  process.stderr.write(`错误 [${code}]: ${error && error.message ? error.message : error}\n`);
  if (error && error.hint) process.stderr.write(`提示: ${error.hint}\n`);
}

function mapErrorToExit(error) {
  if (error instanceof InputError) {
    if (['CONFIG_NOT_FOUND', 'CONFIG_READ_ERROR', 'CONFIG_INVALID_JSON'].includes(error.code)) return EXIT.CONFIG;
    if (
      String(error.code).startsWith('SNAPSHOT_') ||
      String(error.code).startsWith('MANUAL_') ||
      error.code === 'OUTPUT_DIR_ERROR' ||
      error.code === 'REPORT_WRITE_ERROR'
    ) {
      return EXIT.RUNTIME;
    }
    return EXIT.CONFIG;
  }
  return EXIT.RUNTIME;
}

function resolveOutputDir(opts, config) {
  const raw = opts.outputDir || (config && config.output && config.output.dir) || null;
  return raw ? path.resolve(raw) : path.resolve(process.cwd(), 'release-report');
}

function ensureDir(dir) {
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    throw new InputError('OUTPUT_DIR_ERROR', `无法创建输出目录: ${dir} (${e.code || e.message})`);
  }
}

function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function writeReportFile(dir, name, content) {
  const abs = path.join(dir, name);
  try {
    fs.writeFileSync(abs, content, 'utf8');
  } catch (e) {
    throw new InputError('REPORT_WRITE_ERROR', `无法写入报告: ${abs} (${e.code || e.message})`);
  }
  return abs;
}

/* ------------------------------ validate ------------------------------ */

function doValidate(opts) {
  if (!opts.config) throw new InputError('MISSING_ARGUMENT', '缺少 --config', '例如: release-check validate --config .\\release-checks.json');
  const loaded = loadConfigFile(opts.config);
  const cfg = loaded.config;

  process.stdout.write(`配置文件: ${loaded.configPath}\n`);
  if (cfg) {
    process.stdout.write(`解决方案: ${cfg.solution.uniqueName || '(未填写)'}${cfg.solution.displayName ? ` (${cfg.solution.displayName})` : ''}\n`);
    process.stdout.write(`目标环境: ${cfg.target.environment.name || cfg.target.environment.id || '(未填写)'}\n`);
    process.stdout.write(
      `清单: Flow ${cfg.flows.length} · 环境变量 ${cfg.environmentVariables.length} · 连接引用 ${cfg.connectionReferences.length} · 人工事项 ${cfg.manualItems.length}\n`
    );
  }

  if (loaded.warnings.length) {
    process.stdout.write(`\n提示 (${loaded.warnings.length}):\n`);
    for (const w of loaded.warnings) process.stdout.write(`  - [${w.code}] ${w.path}: ${w.message}\n`);
  }

  if (!loaded.valid) {
    process.stdout.write(`\n校验失败：${loaded.errors.length} 处错误\n`);
    for (const e of loaded.errors) process.stdout.write(`  - [${e.code}] ${e.path}: ${e.message}\n`);
    return EXIT.CONFIG;
  }

  process.stdout.write('\n配置校验通过。validate 不访问任何外部环境。\n');
  return EXIT.PASS;
}

/* -------------------------------- data -------------------------------- */

function buildDataSource(opts, config) {
  const snapshotPath = opts.snapshot || config.target.snapshot;
  if (snapshotPath) {
    const read = readSnapshotFile(snapshotPath);
    return { data: read.dataSource, snapshotWarnings: read.warnings, kind: 'snapshot' };
  }
  if (config.mcp && config.mcp.enabled) {
    const client = new McpDataverseClient({
      enabled: true,
      bridgeUrl: config.mcp.bridgeUrl,
      token: config.mcp.token,
      environmentId: config.target.environment.id,
      timeoutMs: config.mcp.timeoutMs,
    });
    return { data: client, snapshotWarnings: [], kind: 'mcp' };
  }
  return {
    data: new UnavailableDataSource(
      '未提供环境快照（--snapshot），也未启用 MCP 实时检查（mcp.enabled）。环境相关检查无法执行。'
    ),
    snapshotWarnings: [],
    kind: 'none',
  };
}

/* --------------------------------- run -------------------------------- */

async function doRun(opts) {
  if (!opts.config) throw new InputError('MISSING_ARGUMENT', '缺少 --config', '例如: release-check run --config .\\release-checks.json --snapshot .\\env.json');
  const loaded = loadConfigFile(opts.config);
  if (!loaded.valid) {
    process.stderr.write(`配置校验失败：${loaded.errors.length} 处错误（未访问环境）\n`);
    for (const e of loaded.errors) process.stderr.write(`  - [${e.code}] ${e.path}: ${e.message}\n`);
    return EXIT.CONFIG;
  }

  const config = loaded.config;
  const outputDir = resolveOutputDir(opts, config);
  const manualPath = opts.manualResults ? path.resolve(opts.manualResults) : defaultManualPath(outputDir);
  const manual = loadManualResults(manualPath);

  const { data, snapshotWarnings } = buildDataSource(opts, config);

  const doc = await runChecks({
    config,
    validation: { errors: loaded.errors, warnings: loaded.warnings },
    data,
    manualResults: manual.data,
    configPath: loaded.configPath,
  });
  if (snapshotWarnings && snapshotWarnings.length) {
    doc.validation.warnings = doc.validation.warnings.concat(
      snapshotWarnings.map((message) => ({ code: 'SNAPSHOT_WARNING', path: 'snapshot', message }))
    );
  }
  doc.manualResultsPath = manual.path;
  doc.manualResultsExists = manual.exists;

  const redactionOpts = {
    redaction: opts.redact !== false && config.redaction.enabled !== false,
    extraKeys: config.redaction.keys,
  };
  const jsonReport = buildJsonReport(doc, redactionOpts);

  if (opts.outputDir || config.output.dir) {
    ensureDir(outputDir);
    const stamp = timestamp();
    const html = buildHtmlReport(doc, redactionOpts);
    const htmlPath = writeReportFile(outputDir, `release-check-${stamp}.html`, html);
    const jsonPath = writeReportFile(outputDir, `release-check-${stamp}.json`, `${JSON.stringify(jsonReport, null, 2)}\n`);
    writeReportFile(outputDir, 'latest.html', html);
    writeReportFile(outputDir, 'latest.json', `${JSON.stringify(jsonReport, null, 2)}\n`);
    doc.reportFiles = { html: htmlPath, json: jsonPath, dir: outputDir };
  }

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(jsonReport, null, 2)}\n`);
  } else if (opts.quiet) {
    process.stdout.write(
      `${doc.summary.verdict} · PASS ${doc.summary.counts.PASS} / FAIL ${doc.summary.counts.FAIL} / WARN ${doc.summary.counts.WARN} / MANUAL ${doc.summary.counts.MANUAL} / NOT_CHECKED ${doc.summary.counts.NOT_CHECKED}\n`
    );
  } else {
    const lines = [];
    lines.push(`发布检查: ${doc.solution.displayName || doc.solution.uniqueName} → ${doc.target.environment.name || doc.target.environment.id}`);
    lines.push(`数据来源: ${doc.dataSource.label}${doc.dataSource.path ? ` (${doc.dataSource.path})` : ''}`);
    lines.push(`结论: ${doc.summary.verdict}`);
    const c = doc.summary.counts;
    lines.push(`计数: PASS ${c.PASS} · WARN ${c.WARN} · FAIL ${c.FAIL} · MANUAL ${c.MANUAL} · NOT_CHECKED ${c.NOT_CHECKED}`);
    lines.push(`依据: ${doc.summary.explanation}`);
    lines.push(`人工结论文件: ${doc.manualResultsPath}${doc.manualResultsExists ? '' : '（尚未创建）'}`);
    if (doc.reportFiles) {
      lines.push(`HTML 报告: ${doc.reportFiles.html}`);
      lines.push(`JSON 报告: ${doc.reportFiles.json}`);
    } else {
      lines.push('（未指定 --output-dir，报告未保存）');
    }
    const failures = doc.results.filter((r) => r.status === 'FAIL');
    if (failures.length) {
      lines.push('');
      lines.push(`失败项 (${failures.length}):`);
      for (const f of failures) lines.push(`  - ${f.blocking ? '[阻断] ' : '[非阻断] '}${f.title}：${f.message}`);
    }
    const pending = doc.results.filter((r) => r.status === 'MANUAL' || r.status === 'NOT_CHECKED');
    if (pending.length) {
      lines.push('');
      lines.push(`待处理项 (${pending.length}):`);
      for (const p of pending.slice(0, 10)) lines.push(`  - ${p.status} ${p.title}：${p.message}`);
      if (pending.length > 10) lines.push(`  ... 还有 ${pending.length - 10} 项，见报告`);
    }
    lines.push('');
    lines.push('退出码: 0=PASS 1=FAIL 2=PENDING 3=配置/参数错误 4=运行期错误');
    process.stdout.write(`${lines.join('\n')}\n`);
  }

  return verdictExitCode(doc.summary.verdict);
}

/* ------------------------------- manual ------------------------------- */

function doManual(opts) {
  if (!opts.config) throw new InputError('MISSING_ARGUMENT', '缺少 --config');
  const loaded = loadConfigFile(opts.config);
  if (!loaded.valid) {
    process.stderr.write(`配置校验失败：${loaded.errors.length} 处错误\n`);
    for (const e of loaded.errors) process.stderr.write(`  - [${e.code}] ${e.path}: ${e.message}\n`);
    return EXIT.CONFIG;
  }
  const config = loaded.config;
  const outputDir = resolveOutputDir(opts, config);
  const manualPath = opts.manualResults ? path.resolve(opts.manualResults) : defaultManualPath(outputDir);
  const store = loadManualResults(manualPath);
  const data = store.data.items ? store.data : emptyStore();

  if (opts.list || (!opts.item && !opts.clear)) {
    process.stdout.write(`人工结论文件: ${store.path}${store.exists ? '' : '（尚未创建）'}\n\n`);
    for (const item of config.manualItems) {
      const c = data.items[item.id];
      const state = c && c.confirmed ? `已确认 · ${c.confirmedBy || '未署名'} · ${c.confirmedAt || ''}` : '待确认';
      process.stdout.write(`  ${item.id.padEnd(24)} ${item.blocking ? '[阻断]' : '[非阻断]'} ${state}  ${item.title}\n`);
    }
    process.stdout.write('\n确认：release-check manual --config <file> --item <id> --by <name> [--note "..."]\n');
    process.stdout.write('撤销：release-check manual --config <file> --item <id> --clear\n');
    return EXIT.PASS;
  }

  if (!opts.item) throw new InputError('MISSING_ARGUMENT', '缺少 --item（人工事项 id）', '用 --list 查看所有 id');
  const target = config.manualItems.find((i) => i.id === opts.item);
  if (!target) {
    throw new InputError(
      'UNKNOWN_MANUAL_ITEM',
      `配置中没有人工事项 "${opts.item}"`,
      `可用：${config.manualItems.map((i) => i.id).join(', ')}`
    );
  }

  if (opts.clear) {
    setItem(data, target.id, { confirmed: false });
  } else {
    setItem(data, target.id, { confirmed: true, confirmedBy: opts.by, note: opts.note });
  }
  ensureDir(path.dirname(manualPath));
  const saved = saveManualResults(manualPath, data);
  process.stdout.write(
    `${opts.clear ? '已撤销' : '已记录'}人工结论: ${target.id} (${target.title}) → ${saved.path}\n`
  );
  process.stdout.write('提示：人工结论保存在独立结果文件中，未修改发布配置。\n');
  return EXIT.PASS;
}

/* -------------------------------- serve ------------------------------- */

async function doServe(opts) {
  let port = DEFAULT_PORT;
  if (opts.port !== undefined) {
    const raw = String(opts.port).trim();
    if (!/^\d+$/.test(raw)) {
      throw new InputError('BAD_OPTION', `端口无效: ${opts.port}`, '端口范围 1-65535');
    }
    port = Number(raw);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new InputError('BAD_OPTION', `端口无效: ${opts.port}`, '端口范围 1-65535');
    }
  }
  const { url } = await startServer({
    port,
    host: opts.host || DEFAULT_HOST,
    configPath: opts.config || null,
    snapshotPath: opts.snapshot || null,
    outputDir: opts.outputDir || null,
  });
  process.stdout.write(`解决方案发布检查器已启动: ${url}\n`);
  process.stdout.write('全程只读：不激活 Flow、不绑定连接、不修改环境变量、不导入解决方案。Ctrl+C 停止。\n');
  return EXIT.PASS;
}

/* -------------------------------- wiring ------------------------------ */

function buildProgram() {
  const program = new Command();
  program
    .name('release-check')
    .description('解决方案发布检查器：按发布配置 + 环境证据生成 PASS / FAIL / PENDING 结论（只读）')
    .version(pkg.version)
    .exitOverride();

  program.addHelpText(
    'after',
    `
退出码:
  0  总体 PASS（所有阻断项通过）
  1  总体 FAIL（存在阻断性失败）
  2  总体 PENDING（必填人工事项待确认 / 阻断项未检查）
  3  配置或参数错误（不访问环境）
  4  运行期错误（快照、报告写入、端口等）

示例:
  release-check validate --config ".\\发布 配置.json"
  release-check run --config ".\\发布 配置.json" --snapshot ".\\UAT 环境快照.json" --output-dir ".\\报告"
  release-check manual --config ".\\发布 配置.json" --list
  release-check manual --config ".\\发布 配置.json" --item backup --by zdh --note "BK-20261112"
  release-check serve --port ${DEFAULT_PORT}
`
  );

  program
    .command('validate')
    .description('只校验发布配置，不访问外部环境')
    .option('--config <file>', '发布配置 JSON')
    .action((opts) => {
      try {
        process.exitCode = doValidate(opts);
      } catch (e) {
        reportError(e);
        process.exitCode = mapErrorToExit(e);
      }
    });

  program
    .command('run')
    .description('执行发布检查（离线快照或 MCP），输出报告')
    .option('--config <file>', '发布配置 JSON')
    .option('--snapshot <file>', '环境证据快照（离线模式；覆盖配置里的 target.snapshot）')
    .option('--output-dir <dir>', '报告输出目录（覆盖配置里的 output.dir）')
    .option('--manual-results <file>', '人工结论文件（默认 <output-dir>/manual-results.json）')
    .option('--json', '把 JSON 报告打印到 stdout')
    .option('--quiet', '只输出一行结论')
    .option('--no-redact', '不脱敏（仅本地调试）')
    .action(async (opts) => {
      try {
        process.exitCode = await doRun(opts);
      } catch (e) {
        reportError(e);
        process.exitCode = mapErrorToExit(e);
      }
    });

  program
    .command('manual')
    .description('查看/记录人工确认结论（写入独立结果文件，不修改发布配置）')
    .option('--config <file>', '发布配置 JSON')
    .option('--item <id>', '人工事项 id')
    .option('--by <name>', '确认人')
    .option('--note <text>', '备注')
    .option('--clear', '撤销确认')
    .option('--list', '列出所有人工事项及确认状态')
    .option('--manual-results <file>', '人工结论文件路径')
    .option('--output-dir <dir>', '输出目录（决定默认人工结论文件位置）')
    .action((opts) => {
      try {
        process.exitCode = doManual(opts);
      } catch (e) {
        reportError(e);
        process.exitCode = mapErrorToExit(e);
      }
    });

  program
    .command('serve')
    .description(`启动本地 Web UI（默认 ${DEFAULT_HOST}:${DEFAULT_PORT}）`)
    .option('-p, --port <n>', `监听端口（默认 ${DEFAULT_PORT}）`)
    .option('--host <host>', `监听地址（默认 ${DEFAULT_HOST}）`)
    .option('--config <file>', '启动时预填的发布配置')
    .option('--snapshot <file>', '启动时预填的环境快照')
    .option('--output-dir <dir>', '报告输出目录')
    .action(async (opts) => {
      try {
        process.exitCode = await doServe(opts);
      } catch (e) {
        reportError(e);
        process.exitCode = mapErrorToExit(e);
      }
    });

  return program;
}

async function main(argv = process.argv) {
  process.exitCode = EXIT.PASS;
  const program = buildProgram();
  try {
    await program.parseAsync(argv);
    return process.exitCode || EXIT.PASS;
  } catch (e) {
    if (e && (e.code === 'commander.helpDisplayed' || e.code === 'commander.version')) return EXIT.PASS;
    if (e && e.code && String(e.code).startsWith('commander.')) return EXIT.CONFIG;
    reportError(e);
    return mapErrorToExit(e);
  }
}

if (require.main === module) {
  main().then((code) => {
    process.exitCode = code;
  }).catch((e) => {
    reportError(e);
    process.exitCode = EXIT.RUNTIME;
  });
}

module.exports = { main, doValidate, doRun, doManual, doServe, EXIT, mapErrorToExit, buildDataSource, resolveOutputDir };
