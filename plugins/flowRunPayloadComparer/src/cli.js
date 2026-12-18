#!/usr/bin/env node
'use strict';

/**
 * cli.js
 *
 *   flow-diff compare --base <file> --target <file>
 *   flow-diff compare --base a.json --target b.json --action Update_record --output diff.html
 *   flow-diff compare --base a.json --target b.json --json-output diff.json
 *   flow-diff serve [--port 3471]
 *
 * Exit codes
 *   0  comparison completed (differences are a normal result, not a failure)
 *   1  input problem (missing file, invalid JSON, unrecognised payload)
 *   2  output/runtime problem (cannot write report, port in use)
 *   3  usage problem (missing/unknown arguments)
 *   4  unexpected internal error
 */

const fs = require('fs');
const path = require('path');
const { Command } = require('commander');

const pkg = require('../package.json');
const { loadSnapshotFile } = require('./snapshotAdapter');
const { compareSnapshots } = require('./compare');
const { buildHtmlReport, buildJsonSummary } = require('./report');
const { InputError } = require('./snapshotValidator');
const { startServer, DEFAULT_PORT, DEFAULT_HOST } = require('./server');

const EXIT = { OK: 0, INPUT: 1, OUTPUT: 2, USAGE: 3, INTERNAL: 4 };

class OutputError extends Error {
  constructor(message, hint) {
    super(message);
    this.code = 'OUTPUT_WRITE_FAILED';
    this.hint = hint || null;
  }
}

const INPUT_CODES = new Set([
  'FILE_NOT_FOUND',
  'FILE_READ_ERROR',
  'FILE_TOO_LARGE',
  'EMPTY_INPUT',
  'INVALID_JSON',
  'INVALID_INPUT',
  'ROOT_NOT_OBJECT',
  'NO_COMPARABLE_CONTENT',
  'AMBIGUOUS_RUN',
  'RUN_NOT_FOUND',
  'PATH_IS_DIRECTORY',
  'MISSING_INPUT',
  'INVALID_SNAPSHOT',
  'INVALID_IGNORE_RULE',
]);

function parsePositiveIntOption(value, name, opts = {}) {
  if (value === undefined || value === null) return undefined;
  const raw = String(value).trim();
  if (!/^\d+$/.test(raw)) {
    throw new InputError('BAD_OPTION', `${name} 无效: ${value}`, opts.hint || `${name} 必须是正整数`);
  }
  const n = Number(raw);
  const max = opts.max || Number.MAX_SAFE_INTEGER;
  if (!Number.isSafeInteger(n) || n <= 0 || n > max) {
    throw new InputError('BAD_OPTION', `${name} 超出范围: ${value}`, opts.hint || `${name} 必须是 1-${max} 的正整数`);
  }
  return n;
}

function mapExitCode(error) {
  if (error instanceof OutputError) return EXIT.OUTPUT;
  if (error instanceof InputError) {
    if (error.code === 'MISSING_ARGUMENT' || error.code === 'BAD_OPTION') return EXIT.USAGE;
    return INPUT_CODES.has(error.code) ? EXIT.INPUT : EXIT.INPUT;
  }
  if (error && (error.code === 'EADDRINUSE' || error.code === 'EACCES' || error.code === 'EPERM')) return EXIT.OUTPUT;
  if (error && error.code === 'OUTPUT_WRITE_FAILED') return EXIT.OUTPUT;
  return EXIT.INTERNAL;
}

function reportError(error) {
  const code = error && error.code ? error.code : 'ERROR';
  process.stderr.write(`错误 [${code}]: ${error && error.message ? error.message : error}\n`);
  if (error && error.hint) process.stderr.write(`提示: ${error.hint}\n`);
}

function writeFileSafely(file, content) {
  const abs = path.resolve(file);
  try {
    const dir = path.dirname(abs);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  } catch (e) {
    throw new OutputError(
      `无法写入输出文件: ${abs} (${e.code || e.message})`,
      '请确认目标目录存在且可写；也可以换一个 --output 路径'
    );
  }
  return abs;
}

/**
 * Optional local config (config.example.json -> config.json).
 * CLI options always win; the file only supplies defaults.
 */
function loadConfigFile(file) {
  if (!file) return {};
  const abs = path.resolve(file);
  let text;
  try {
    text = fs.readFileSync(abs, 'utf8');
  } catch (e) {
    throw new InputError('FILE_NOT_FOUND', `找不到配置文件: ${abs}`, '可以省略 --config，或参考 config.example.json');
  }
  try {
    const parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('根节点必须是对象');
    }
    return parsed;
  } catch (e) {
    throw new InputError('INVALID_JSON', `配置文件 JSON 无效: ${abs}: ${e.message}`);
  }
}

function formatCounts(stats) {
  return `新增 ${stats.added} / 缺失 ${stats.removed} / 变化 ${stats.changed} / 忽略 ${stats.ignored} / 一致 ${stats.unchanged}`;
}

function describeSide(snap) {
  const status = snap.status ? `[${snap.status}]` : '[状态未知]';
  return `Run ${snap.runId || '(未知)'} ${status} ${snap.startTime || ''} · ${snap.source.format} · ${snap.source.path || snap.source.label || ''}`.trim();
}

async function doCompare(opts) {
  if (!opts.base) throw new InputError('MISSING_ARGUMENT', '缺少 --base', '例如: flow-diff compare --base ".\\a.json" --target ".\\b.json"');
  if (!opts.target) throw new InputError('MISSING_ARGUMENT', '缺少 --target', '例如: flow-diff compare --base ".\\a.json" --target ".\\b.json"');

  const cfg = loadConfigFile(opts.config);
  const compareCfg = cfg.compare || {};

  const maxBytes = opts.maxBytes !== undefined
    ? parsePositiveIntOption(opts.maxBytes, '--max-bytes')
    : compareCfg.maxBytes !== undefined
      ? parsePositiveIntOption(compareCfg.maxBytes, 'compare.maxBytes')
      : undefined;
  const maxNodes = opts.maxNodes !== undefined
    ? parsePositiveIntOption(opts.maxNodes, '--max-nodes')
    : compareCfg.maxNodes !== undefined
      ? parsePositiveIntOption(compareCfg.maxNodes, 'compare.maxNodes')
      : undefined;

  const base = loadSnapshotFile(opts.base, { runId: opts.baseRunId, maxBytes });
  const target = loadSnapshotFile(opts.target, { runId: opts.targetRunId, maxBytes });

  const configRules = [];
  if (Array.isArray(compareCfg.ignoreRules)) {
    for (const rule of compareCfg.ignoreRules) {
      if (typeof rule === 'string') configRules.push({ pattern: rule });
      else if (rule && typeof rule === 'object' && !Array.isArray(rule)) configRules.push(rule);
      else throw new InputError('INVALID_IGNORE_RULE', '配置文件中的 ignoreRules 项必须是对象或非空字符串');
    }
  }
  const cliRules = (opts.ignore || []).map((pattern) => ({ pattern }));

  const result = compareSnapshots(base.snapshot, target.snapshot, {
    ignoreRules: configRules.concat(cliRules),
    useDefaultIgnoreRules: opts.defaultIgnoreRules !== false && compareCfg.useDefaultIgnoreRules !== false,
    useIgnoreRules: opts.ignoreRules !== false && compareCfg.useIgnoreRules !== false,
    actions: opts.action && opts.action.length ? opts.action : null,
    maxNodes,
    redact: opts.redact !== false && compareCfg.redact !== false,
  });

  const written = {};
  if (opts.output) written.html = writeFileSafely(opts.output, buildHtmlReport(result));
  if (opts.jsonOutput) written.json = writeFileSafely(opts.jsonOutput, JSON.stringify(buildJsonSummary(result), null, 2));

  const s = result.stats;
  if (opts.quiet) {
    process.stdout.write(
      `差异 ${s.diffTotal}（+${s.added} -${s.removed} ~${s.changed} ignored ${s.ignored}）` +
        `${written.html ? ` HTML=${written.html}` : ''}${written.json ? ` JSON=${written.json}` : ''}\n`
    );
    return EXIT.OK;
  }

  const lines = [];
  lines.push(`基准: ${describeSide(base.snapshot)}`);
  lines.push(`目标: ${describeSide(target.snapshot)}`);
  lines.push('');
  lines.push(`差异: ${formatCounts(s)}`);
  lines.push(
    `Action: 配对 ${result.actions.matched.length} · 仅基准 ${result.actions.baseOnly.length} · 仅目标 ${result.actions.targetOnly.length}`
  );
  if (!result.options.ignoreRulesEnabled) lines.push('忽略规则: 已临时关闭');
  const allAlignmentWarnings = [
    ...(result.actions.warnings || []),
    ...result.actions.matched.flatMap((a) => a.alignmentWarnings || []),
  ];
  if (allAlignmentWarnings.length) {
    lines.push(`对齐提示 (${allAlignmentWarnings.length}):`);
    for (const w of allAlignmentWarnings.slice(0, 8)) lines.push(`  - [${w.code}] ${w.message}`);
    if (allAlignmentWarnings.length > 8) lines.push(`  ... 还有 ${allAlignmentWarnings.length - 8} 条，见报告`);
  }
  if (result.warnings.length) {
    lines.push(`警告 (${result.warnings.length}):`);
    for (const w of result.warnings.slice(0, 8)) lines.push(`  - [${w.code}] ${w.message}`);
    if (result.warnings.length > 8) lines.push(`  ... 还有 ${result.warnings.length - 8} 条，见报告`);
  }
  if (written.html) lines.push(`HTML 报告: ${written.html}`);
  if (written.json) lines.push(`JSON 摘要: ${written.json}`);
  if (!written.html && !written.json) lines.push('（未指定 --output / --json-output，报告未保存）');
  lines.push('');
  lines.push('说明: 有差异是正常结果，退出码 0；只有输入/输出失败才返回非零。');
  process.stdout.write(`${lines.join('\n')}\n`);
  return EXIT.OK;
}

async function doServe(opts) {
  const cfg = loadConfigFile(opts.config);
  const serverCfg = cfg.server || {};
  const rawPort = opts.port === undefined ? serverCfg.port : opts.port;
  const port = rawPort === undefined || rawPort === null
    ? DEFAULT_PORT
    : parsePositiveIntOption(rawPort, '--port', { max: 65535, hint: '端口范围 1-65535' });
  const { url } = await startServer({ port, host: opts.host || serverCfg.host || DEFAULT_HOST });
  process.stdout.write(`Flow 运行对比器已启动: ${url}\n`);
  process.stdout.write(`数据只在本机内存中处理，不上传任何外部服务。Ctrl+C 停止。\n`);
  return EXIT.OK;
}

function buildProgram() {
  const program = new Command();
  program
    .name('flow-diff')
    .description('对比两次 Power Automate 运行的 Trigger/Action 输入输出（本地 JSON 快照，只读）')
    .version(pkg.version)
    .exitOverride();

  program.addHelpText(
    'after',
    `
输入格式:
  1. 标准 Run Snapshot: { runId, status, trigger:{name,inputs,outputs}, actions:[{name,inputs,outputs}] }
  2. getDataverseFlowTrigger debug 导出: { flowId, matchedRuns:[{runId,triggerInputs,actions[]|hitActionDetails[]|action}] }
  3. Power Automate 原始 run 对象: { name, properties:{status,trigger:{...}} }

退出码:
  0  对比完成（有差异也是 0）
  1  输入问题（文件不存在 / JSON 非法 / 无法识别载荷）
  2  输出或运行问题（报告写入失败 / 端口占用）
  3  参数问题（缺少 --base/--target、端口非法）
  4  未预期的内部错误

示例:
  flow-diff compare --base ".\\成功 运行.json" --target ".\\失败 运行.json" --output ".\\diff.html"
  flow-diff compare --base a.json --target b.json --action Update_record --json-output diff.json
  flow-diff compare --base a.json --target b.json --base-run-id 0858400000000000001 --target-run-id 0858400000000000002
  flow-diff serve --port ${DEFAULT_PORT}
`
  );

  program
    .command('compare')
    .description('比较两份运行快照并输出摘要/报告')
    .option('--config <file>', '可选本地配置（默认值来自 config.json / config.example.json）')
    .option('--base <file>', '基准运行 JSON（中文/空格路径请加引号）')
    .option('--target <file>', '目标运行 JSON')
    .option('--action <name...>', '只比较指定 Action（可多次指定）')
    .option('-o, --output <file>', '输出独立 HTML 报告')
    .option('--json-output <file>', '输出机器可读 JSON 摘要')
    .option('--ignore <pattern...>', '追加忽略规则（如 "**.correlationId"）')
    .option('--no-ignore-rules', '临时关闭所有忽略规则')
    .option('--no-default-ignore-rules', '不使用内置默认忽略规则')
    .option('--no-redact', '不脱敏（仅本地调试；报告可能包含密钥）')
    .option('--base-run-id <id>', '当 --base 是多运行导出时，指定要比较的 Run ID')
    .option('--target-run-id <id>', '当 --target 是多运行导出时，指定要比较的 Run ID')
    .option('--max-nodes <n>', '每部分最大展开节点数（显示保护）', (v) => parsePositiveIntOption(v, '--max-nodes'))
    .option('--max-bytes <n>', '单个输入文件大小上限（字节）', (v) => parsePositiveIntOption(v, '--max-bytes'))
    .option('--quiet', '只输出一行摘要')
    .action(async (opts) => {
      try {
        process.exitCode = await doCompare(opts);
      } catch (e) {
        reportError(e);
        process.exitCode = mapExitCode(e);
      }
    });

  program
    .command('serve')
    .description('启动本地 Web UI（默认 127.0.0.1:3471）')
    .option('--config <file>', '可选本地配置（端口/主机默认值）')
    .option('-p, --port <n>', `监听端口（默认 ${DEFAULT_PORT}）`, (v) => parsePositiveIntOption(v, '--port', { max: 65535, hint: '端口范围 1-65535' }))
    .option('--host <host>', `监听地址（默认 ${DEFAULT_HOST}）`)
    .action(async (opts) => {
      try {
        process.exitCode = await doServe(opts);
      } catch (e) {
        reportError(e);
        process.exitCode = mapExitCode(e);
      }
    });

  return program;
}

async function main(argv = process.argv) {
  process.exitCode = EXIT.OK;
  const program = buildProgram();
  try {
    await program.parseAsync(argv);
    return process.exitCode || EXIT.OK;
  } catch (e) {
    if (e && (e.code === 'commander.helpDisplayed' || e.code === 'commander.version')) return EXIT.OK;
    if (e && e.code && String(e.code).startsWith('commander.')) {
      // Commander already printed usage/help for this case.
      return EXIT.USAGE;
    }
    reportError(e);
    return mapExitCode(e);
  }
}

if (require.main === module) {
  main().then((code) => {
    process.exitCode = code;
  }).catch((e) => {
    reportError(e);
    process.exitCode = EXIT.INTERNAL;
  });
}

module.exports = { main, doCompare, doServe, EXIT, mapExitCode, OutputError };
