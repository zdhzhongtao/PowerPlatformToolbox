#!/usr/bin/env node
'use strict';

/**
 * cli.js — dataverseEnvironmentComparer command line (read-only).
 *
 *   node src/cli.js login   [--env source|target|both]
 *   node src/cli.js logout
 *   node src/cli.js whoami
 *   node src/cli.js tools    [--env both]
 *   node src/cli.js tables   [--env source]
 *   node src/cli.js describe --table new_eventlog [--env target]
 *   node src/cli.js compare  [--table a,b] [--include p1,p2] [--exclude x*]
 *                            [--format html|markdown|json] [--out <file>]
 *                            [--max-tables N] [--skip-options]
 *
 * Every command only reads metadata. Nothing here can write to an environment.
 */

const fs = require('fs');
const path = require('path');
const { Command } = require('commander');

const configMod = require('./config');
const authMod = require('./auth');
const errors = require('./errors');
const { MetadataReader } = require('./metadataReader');
const { describeTools } = require('./capabilities');
const { compareEnvironments, KINDS } = require('./compare');
const reportMod = require('./report');
const { createRunLog } = require('./runlog');

authMod.enableSystemTrust();

const runlog = createRunLog({ app: 'dataverseEnvironmentComparer:cli' });

const VERSION = (() => {
  try { return require('../package.json').version || '0.1.0'; } catch (e) { return '0.1.0'; }
})();

const program = new Command();
program
  .name('dv-compare')
  .description('Dataverse 环境元数据对比器（只读，经 Dataverse MCP）')
  .version(VERSION)
  .option('--json', '以 JSON 输出（便于脚本 / 管道）');

program.configureHelp({ showGlobalOptions: true });

function cfgOrExit() {
  try {
    return configMod.loadConfig();
  } catch (e) {
    console.error(errors.describe(e));
    process.exit(2);
  }
}

function fail(e) {
  console.error(errors.describe(e));
  process.exit(1);
}

function envKeys(opt) {
  if (!opt || opt === 'both' || opt === 'all') return ['source', 'target'];
  if (opt !== 'source' && opt !== 'target') {
    console.error(`--env 只能是 source / target / both，收到 "${opt}"`);
    process.exit(2);
  }
  return [opt];
}

function readerFor(cfg, key) {
  return new MetadataReader({ cfg, envKey: key });
}

function outJson(value) {
  console.log(JSON.stringify(value, null, 2));
}

/**
 * Refuse to run against template values. Without this the first failure is a
 * DNS error minutes later that reads like "the tool is broken".
 */
function assertNoPlaceholders(cfg) {
  const issues = configMod.detectPlaceholders(cfg);
  if (!issues.length) return;
  const err = new Error(
    'config.json 中仍有占位符，无法对比：\n  - '
    + issues.map((i) => `${i.field} = ${i.value}`).join('\n  - ')
    + '\n请先填写真实值（config.example.json 只是模板）。',
  );
  err.kind = 'bad_request';
  err.hint = '把 config.example.json 复制成 config.json，填入真实的 environmentUrl / tenantId / clientId；'
    + 'npm run verify-config 可以先做一次自检。';
  throw err;
}

// ------------------------------------------------------------------ auth

program.command('login')
  .description('交互式登录（源 / 目标环境各自登录一次，scope 独立于其他工具）')
  .option('--env <env>', 'source | target | both', 'both')
  .action(async (opts) => {
    const cfg = cfgOrExit();
    for (const key of envKeys(opts.env)) {
      try {
        const { account, scope } = await authMod.getTokenForEnv(cfg, key, { forceLogin: true });
        console.log(`[${key}] 已登录: ${account ? account.username : '(unknown)'}`);
        console.log(`[${key}] scope: ${scope}`);
      } catch (e) {
        console.error(`[${key}] 登录失败`);
        console.error(errors.describe(e));
        process.exitCode = 1;
      }
    }
    console.log(`缓存: ${authMod.CACHE_FILE}`);
  });

program.command('logout')
  .description('清除本工具的 Dataverse token 缓存')
  .action(async () => {
    const cfg = cfgOrExit();
    await authMod.logout(cfg);
  });

program.command('whoami')
  .description('显示配置摘要与缓存状态（只读，不访问网络）')
  .action(() => {
    const cfg = cfgOrExit();
    const lines = [];
    for (const key of ['source', 'target']) {
      const env = cfg.environments[key];
      lines.push(`[${key}] ${env.name}`);
      lines.push(`  环境: ${env.environmentUrl}`);
      lines.push(`  MCP : ${env.mcpEndpoint}`);
      lines.push(`  租户: ${env.tenantId}`);
      lines.push(`  scope: ${env.scopes.join(' , ')}`);
    }
    lines.push(`客户端: ${cfg.auth.clientId}`);
    lines.push(`属性白名单: ${cfg.compare.attributeWhitelist.join(', ')}`);
    lines.push(`忽略字段(${cfg.compare.ignoreAttributes.length}): ${cfg.compare.ignoreAttributes.join(', ')}`);
    lines.push(`缓存: ${authMod.CACHE_FILE}${fs.existsSync(authMod.CACHE_FILE) ? '（存在）' : '（无）'}`);
    console.log(lines.join('\n'));
  });

// ------------------------------------------------------------- discovery

program.command('tools')
  .description('列出 MCP 工具并显示能力解析结果（最小连通性验证，不查询业务数据）')
  .option('--env <env>', 'source | target | both', 'both')
  .action(async (opts) => {
    const cfg = cfgOrExit();
    const keys = envKeys(opts.env);
    const jsonBag = {};
    for (const key of keys) {
      const reader = readerFor(cfg, key);
      try {
        const tools = await reader.tools();
        const caps = await reader.capabilities();
        const entry = {
          env: key,
          environmentUrl: cfg.environments[key].environmentUrl,
          tools: describeTools(tools),
          capabilities: {
            listTables: caps.listTables && caps.listTables.name,
            describeTable: caps.describeTable && caps.describeTable.name,
          },
          missing: caps.missing,
        };
        if (program.opts().json) {
          jsonBag[key] = entry;
          continue;
        }
        console.log(`\n=== [${key}] ${cfg.environments[key].environmentUrl} ===`);
        console.log(`工具数: ${tools.length}`);
        for (const t of entry.tools) {
          console.log(`  - ${t.name}${t.args.length ? `  (参数: ${t.args.join(', ')})` : ''}`);
          if (t.description) console.log(`      ${t.description}`);
        }
        console.log(`能力: listTables=${caps.listTables ? caps.listTables.name : '(缺失)'}  describeTable=${caps.describeTable ? caps.describeTable.name : '(缺失)'}`);
        if (caps.missing.length) console.log(`缺失能力: ${caps.missing.join(', ')}`);
      } catch (e) {
        process.exitCode = 1;
        if (program.opts().json) {
          const kind = errors.classify(e);
          jsonBag[key] = {
            env: key,
            environmentUrl: cfg.environments[key].environmentUrl,
            error: String(e.message || e).split('\n')[0],
            kind,
            hint: e.hint || errors.HINTS[kind],
          };
        } else {
          console.error(`[${key}] 读取 MCP 工具失败`);
          console.error(errors.describe(e));
        }
      }
    }
    if (program.opts().json) {
      outJson(keys.length === 1 ? jsonBag[keys[0]] : jsonBag);
    }
  });

program.command('tables')
  .description('列出某环境的表目录（已按 config.compare.tables 过滤）')
  .option('--env <env>', 'source | target', 'source')
  .action(async (opts) => {
    const cfg = cfgOrExit();
    const key = envKeys(opts.env)[0];
    const read = await readerFor(cfg, key).readTables();
    if (program.opts().json) { outJson(read); return; }
    console.log(`[${key}] 状态: ${read.status}  表数: ${read.tables.length}`);
    if (read.reason) console.log(`原因: ${read.reason}`);
    for (const t of read.tables) {
      console.log(`  ${t.logicalName}${t.schemaName ? `  (${t.schemaName})` : ''}${t.displayName ? `  ${t.displayName}` : ''}`);
    }
    if (read.status !== 'OK') process.exitCode = 1;
  });

program.command('describe')
  .description('读取单表字段元数据（只读）')
  .requiredOption('--table <name>', '表逻辑名，例如 new_eventlog')
  .option('--env <env>', 'source | target', 'source')
  .action(async (opts) => {
    const cfg = cfgOrExit();
    const key = envKeys(opts.env)[0];
    const read = await readerFor(cfg, key).readTable(opts.table);
    if (program.opts().json) { outJson(read); return; }
    console.log(`[${key}] ${read.table} 状态: ${read.status}  字段数: ${read.columns.length}`);
    if (read.reason) console.log(`原因: ${read.reason}`);
    for (const c of read.columns) {
      const bits = [c.attributeType, c.requiredLevel, c.maxLength != null ? `len=${c.maxLength}` : null, c.options ? `options=${c.options.length}` : null]
        .filter(Boolean).join(' · ');
      console.log(`  ${c.logicalName}${c.displayName ? ` (${c.displayName})` : ''}  ${bits}`);
    }
    if (read.status !== 'OK') process.exitCode = 1;
  });

// ---------------------------------------------------------------- compare

program.command('compare')
  .description('对比源环境与目标环境的元数据，输出 HTML / Markdown / CSV / JSON 报告（只读）')
  .option('--table <list>', '只比较指定表（逗号分隔）')
  .option('--include <list>', '表白名单（逗号分隔，覆盖 config.compare.tables.include）')
  .option('--exclude <list>', '表排除模式（逗号分隔，支持 * 通配）')
  .option('--max-tables <n>', '最多比较多少张表', (v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) {
      console.error(`--max-tables 必须是正整数，收到 "${v}"`);
      process.exit(2);
    }
    return n;
  })
  .option('--format <fmt>', 'html | markdown | csv | json', 'html')
  .option('--out <file>', '报告输出路径')
  .option('--skip-options', '不比较 OptionSet 选项值')
  .option('--options-depth <depth>', 'basic（默认，值+显示名）| full（含描述/颜色/状态）', 'basic')
  .option('--concurrency <n>', '并发读取的表数（默认 4，范围 1-16）', (v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 16) {
      console.error(`--concurrency 必须是 1-16 的整数，收到 "${v}"`);
      process.exit(2);
    }
    return n;
  })
  .option('--no-cache', '不使用元数据缓存，强制重新读取')
  .option('--quiet', '不打印进度')
  .action(async (opts) => {
    const cfg = cfgOrExit();

    try {
      assertNoPlaceholders(cfg);
    } catch (e) {
      fail(e);
      return;
    }

    if (opts.include) {
      cfg.compare.tables.include = String(opts.include).split(',').map((s) => s.trim()).filter(Boolean);
    }
    if (opts.exclude) {
      cfg.compare.tables.exclude = String(opts.exclude).split(',').map((s) => s.trim()).filter(Boolean);
    }
    if (opts.maxTables) cfg.compare.tables.maxTables = opts.maxTables;
    if (opts.skipOptions) cfg.compare.optionsCompare = false;
    if (opts.optionsDepth === 'full') cfg.compare.optionsCompareDepth = 'full';
    if (opts.concurrency) cfg.compare.concurrency = opts.concurrency;
    if (opts.cache === false) cfg.compare.cacheTtlMs = 0;

    const tables = opts.table ? String(opts.table).split(',').map((s) => s.trim()).filter(Boolean) : null;

    const readers = { source: readerFor(cfg, 'source'), target: readerFor(cfg, 'target') };
    const progress = opts.quiet ? null : ({ phase, done, total, table }) => {
      if (!process.stderr.isTTY) return;
      if (phase === 'catalogue') process.stderr.write('\r读取两侧表目录…');
      else process.stderr.write(`\r对比字段 ${done}/${total}${table ? `  (${table})` : ''}`.padEnd(70));
    };

    let result;
    try {
      result = await compareEnvironments({ cfg, readers, tables, onProgress: progress });
    } catch (e) {
      fail(e);
      return;
    }
    if (!opts.quiet && process.stderr.isTTY) process.stderr.write('\n');

    runlog.event('compare', {
      status: result.status,
      durationMs: result.durationMs,
      tables: result.summary.tables.total,
      attributes: result.summary.attributes.total,
      unsupported: result.unsupported.length,
      skippedTables: (result.skipped && result.skipped.tables.length) || 0,
    });

    const format = String(opts.format || 'html').toLowerCase();
    const meta = {
      tool: 'dataverseEnvironmentComparer',
      version: VERSION,
      generatedAt: new Date().toISOString(),
      configSummary: {
        attributeWhitelist: cfg.compare.attributeWhitelist,
        ignoreAttributes: cfg.compare.ignoreAttributes,
        optionsCompare: cfg.compare.optionsCompare,
        optionsCompareDepth: cfg.compare.optionsCompareDepth,
      },
    };

    if (format === 'json') {
      const payload = { ...result, meta };
      const file = path.resolve(opts.out || 'compare-report.json');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
      if (program.opts().json) outJson(payload);
      else printSummary(result, file);
      if (result.status === 'UNSUPPORTED') process.exitCode = 1;
      return;
    }

    const data = reportMod.buildReportData(result, meta);
    const isCsv = format === 'csv';
    const ext = isCsv ? 'csv' : (format === 'markdown' || format === 'md' ? 'md' : 'html');
    let content;
    if (isCsv) content = `\ufeff${reportMod.renderCsv(data)}`; // BOM so Excel reads UTF-8
    else content = ext === 'md' ? reportMod.renderMarkdown(data) : reportMod.renderHtml(data);
    const file = path.resolve(opts.out || `compare-report.${ext}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, 'utf8');

    if (program.opts().json) outJson({ status: result.status, summary: result.summary, report: file });
    else printSummary(result, file);
    if (result.status === 'UNSUPPORTED') process.exitCode = 1;
  });

function printSummary(result, file) {
  const t = result.summary.totals;
  const lines = [
    '',
    `对比状态: ${result.status}`,
    `源环境  : ${result.environments.source.environmentUrl}  表 ${result.environments.source.tableCount}（目录 ${result.environments.source.catalogStatus}）`,
    `目标环境: ${result.environments.target.environmentUrl}  表 ${result.environments.target.tableCount}（目录 ${result.environments.target.catalogStatus}）`,
    `汇总    : ${KINDS.map((k) => `${result.kindLabels[k]} ${t[k]}`).join('  |  ')}`,
  ];
  if (result.unsupported.length) {
    lines.push(`未检查项: ${result.unsupported.length} 处（详见报告 UNSUPPORTED 章节）`);
  }
  const skipped = (result.skipped && result.skipped.tables) || [];
  if (skipped.length) {
    lines.push(`已跳过  : ${skipped.length} 张系统表（前缀 ${result.skipped.prefixes.join(', ')}）— 未参与对比，不代表一致`);
  }
  lines.push(`报告    : ${file}`);
  console.log(lines.join('\n'));
}

program.parseAsync(process.argv).catch((e) => fail(e));
