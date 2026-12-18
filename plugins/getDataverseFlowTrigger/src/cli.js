#!/usr/bin/env node
'use strict';

/**
 * cli.js
 * Command line entry.
 *
 *   node src/cli.js login
 *   node src/cli.js runs     --flow <id> [--top 5000] [--status Succeeded]
 *   node src/cli.js debug    --flow <id> --record-id <guid> [--record-scope both|trigger|action]
 *   node src/cli.js debug    --flow <id> --trigger-record-id <guid>
 *   node src/cli.js debug    --flow <id> --action-contains <text>
 *   node src/cli.js debug    --flow <id> --run-id <runName> [--action-name List_rows]
 *   node src/cli.js debug    --flow <id> --table-name X --table-id Y
 *   node src/cli.js failures --flow <id> --from 20261101 --to 20261113
 *   node src/cli.js report   --flow <id> --from 20261101 --to 20261113 --format html
 *   node src/cli.js logout
 *
 * NOTE: every "record id" search here looks inside Power Automate run
 * payloads (trigger / action inputs-outputs). It is NOT a Dataverse query —
 * use dataverseRecordLocator for that.
 */

const fs = require('fs');
const path = require('path');
const { Command } = require('commander');
// 先修 TLS 信任，再加载会发请求的模块：企业 VPN / 代理的根证书不在 Node 自带 CA 里。
require('./tls').enableSystemTrust();
const { getToken, logout, loadConfig } = require('./auth');
const { debug, collectFailureSummary } = require('./flowDebugger');
const report = require('./report');
const { describeError } = require('./errors');

const program = new Command();
program
  .name('pa-debug')
  .description('Power Automate (China) flow run debugger — run history, payload search, failure summary')
  .version('0.2.0');

function saveResult(data, out) {
  const file = out || `result-${Date.now()}.json`;
  const abs = path.resolve(file);
  fs.writeFileSync(abs, JSON.stringify(data, null, 2));
  console.log(`\nSaved: ${abs}`);
}

function fmtTime(iso) {
  return report.formatLocal(iso);
}

// Shared option definitions for the run window
function addWindowOptions(cmd) {
  return cmd
    .option('--flow <flowId>', 'flow id (falls back to config.json)')
    .option('--env <environment>', 'environment name (falls back to config.json)')
    .option('--top <n>', 'max runs to fetch', (v) => parseInt(v, 10))
    .option('--status <status>', 'filter runs by status before scanning')
    .option('--order <asc|desc>', '按开始时间排序拉取：desc（最新在前，默认）| asc（最旧在前）')
    .option('--from <time>', 'only runs started after this time. Beijing time by default; add Z/+08:00 for explicit tz. e.g. 20260809 1120 or 2026-08-09T11:20:00+08:00')
    .option('--to <time>', 'only runs started before this time (same format as --from)')
    .option('--concurrency <n>', 'parallel requests while scanning', (v) => parseInt(v, 10));
}

function buildWindowOpts(opts, cfg, defaultStatus) {
  return {
    environment: opts.env,
    from: opts.from || null,
    to: opts.to || null,
    concurrency: opts.concurrency || 8,
    runs: {
      top: opts.top || (cfg.defaults && cfg.defaults.top) || 5000,
      status: opts.status || defaultStatus || null,
      orderBy: opts.order || (cfg.defaults && cfg.defaults.orderBy) || 'desc',
    },
  };
}

program
  .command('login')
  .description('Interactive Microsoft login (China cloud)')
  .action(async () => {
    await getToken({ forceLogin: true });
    console.log('Token cached. You can run queries now.');
  });

program
  .command('logout')
  .description('Clear cached tokens')
  .action(async () => {
    await logout();
  });

program
  .command('runs')
  .description('List runs of a flow')
  .option('--flow <flowId>', 'flow id (falls back to config.json)')
  .option('--env <environment>', 'environment name (falls back to config.json)')
  .option('--top <n>', 'max runs to fetch', (v) => parseInt(v, 10))
  .option('--status <status>', 'filter: Succeeded | Failed | Running | Cancelled')
  .option('--order <asc|desc>', '按开始时间排序拉取：desc（最新在前，默认）| asc（最旧在前）')
  .option('-o, --out <file>', 'output json file')
  .action(async (opts) => {
    const cfg = loadConfig();
    const flowId = opts.flow || cfg.flowId;
    if (!flowId) throw new Error('flow id required: --flow or config.json flowId');

    const result = await debug({
      flowId,
      environment: opts.env,
      runs: {
        top: opts.top || (cfg.defaults && cfg.defaults.top) || 5000,
        status: opts.status || null,
        orderBy: opts.order || (cfg.defaults && cfg.defaults.orderBy) || 'desc',
      },
      onProgress: (n) => {
        if (typeof n === 'number') process.stdout.write(`\rFetching runs... ${n}`);
      },
    });
    process.stdout.write('\n');
    console.log(`Total: ${result.totalRuns}, matched: ${result.matchedRuns.length}`);
    for (const r of result.matchedRuns.slice(0, 20)) {
      console.log(`  ${r.status.padEnd(10)} ${r.startTime}  ${r.runId}`);
    }
    if (result.matchedRuns.length > 20) console.log(`  ... and ${result.matchedRuns.length - 20} more`);
    saveResult(result, opts.out);
  });

addWindowOptions(program
  .command('debug')
  .description('Search runs and inspect actions (payload search, NOT a Dataverse query)'))
  .option('--run-id <runId>', 'inspect a specific run')
  .option('--record-id <guid>', '按记录 GUID 搜索运行载荷（默认同时扫描 Trigger 与 Action，见 --record-scope）')
  .option('--record-scope <scope>', '配合 --record-id：both（默认，Trigger ∪ Action）| trigger（仅 Trigger 载荷）| action（仅 Action 载荷）')
  .option('--trigger-record-id <guid>', '仅在 Trigger 载荷中搜索记录 GUID（Dataverse 触发流适用）')
  .option('--action-contains <text>', '仅在 Action 载荷中搜索文本/GUID（Recurrence 触发流适用）')
  .option('--table-name <value>', 'trigger input TableName to match (manual triggers)')
  .option('--table-id <value>', 'trigger input TableId to match (manual triggers)')
  .option('--trigger-value <value>', 'find runs whose trigger payload contains this value (repeatable, AND semantics)', (v, prev) => prev.concat([v]), [])
  .option('--contains <text>', '等同 --action-contains（保留的旧参数）')
  .option('--action-index <n>', 'get the Nth action of matched runs', (v) => parseInt(v, 10))
  .option('--action-name <name>', 'get the named action of matched runs')
  .option('-o, --out <file>', 'output json file')
  .action(async (opts) => {
    const cfg = loadConfig();
    const flowId = opts.flow || cfg.flowId;
    if (!flowId) throw new Error('flow id required: --flow or config.json flowId');

    const debugOpts = {
      flowId,
      runId: opts.runId,
      ...buildWindowOpts(opts, cfg),
      onProgress: (p) => {
        if (typeof p === 'number') {
          process.stdout.write(`\rFetching runs... ${p}`);
        } else if (p && p.phase) {
          process.stdout.write(`\rScanning ${p.phase}: ${p.checked}/${p.total}`);
        }
      },
    };

    // Trigger value matching: --table-name/--table-id are convenience aliases.
    const triggerValues = [];
    if (opts.tableName) triggerValues.push(opts.tableName);
    if (opts.tableId) triggerValues.push(opts.tableId);
    if (opts.triggerValue) triggerValues.push(...(Array.isArray(opts.triggerValue) ? opts.triggerValue : [opts.triggerValue]));
    if (triggerValues.length) debugOpts.trigger = { values: triggerValues };

    // Record-id search. Three explicit entry points, one shared implementation:
    //   --trigger-record-id -> trigger payload only
    //   --action-contains   -> action payloads only
    //   --record-id         -> both (scope overridable with --record-scope)
    const recordCandidates = [];
    if (opts.triggerRecordId) recordCandidates.push({ value: opts.triggerRecordId, scope: 'trigger', from: '--trigger-record-id' });
    if (opts.actionContains) recordCandidates.push({ value: opts.actionContains, scope: 'action', from: '--action-contains' });
    if (opts.recordId) recordCandidates.push({ value: opts.recordId, scope: opts.recordScope || 'both', from: '--record-id' });

    if (recordCandidates.length > 1) {
      throw new Error('请只使用一种记录搜索参数：--record-id / --trigger-record-id / --action-contains');
    }
    if (recordCandidates.length === 1 && triggerValues.length > 0 && !opts.runId) {
      throw new Error('不能同时混用记录搜索参数（--record-id / --trigger-record-id / --action-contains）与触发器匹配参数（--trigger-value / --table-name / --table-id），请分开查询');
    }
    if (recordCandidates.length === 1) {
      debugOpts.recordId = { value: recordCandidates[0].value, scope: recordCandidates[0].scope };
    }

    // --record-id used to scan actions only. It now scans trigger + action.
    // Say so loudly instead of silently changing what the user gets back.
    if (opts.recordId) {
      console.error('提示: --record-id 的语义已统一为「Trigger ∪ Action 载荷搜索」；');
      console.error('      仅搜 Action 请改用 --action-contains，仅搜 Trigger 请改用 --trigger-record-id。');
    }
    if (opts.contains && !opts.actionContains) debugOpts.action = { ...(debugOpts.action || {}), contains: opts.contains };
    if (opts.actionContains && !opts.contains) debugOpts.action = { ...(debugOpts.action || {}), contains: opts.actionContains };
    if (opts.actionIndex) debugOpts.action = { ...(debugOpts.action || {}), index: opts.actionIndex };
    if (opts.actionName) debugOpts.action = { ...(debugOpts.action || {}), name: opts.actionName };

    const result = await debug(debugOpts);
    process.stdout.write('\n');
    console.log(`Runs fetched: ${result.totalRuns ?? '-'}, scanned: ${result.scanned ?? '-'}, matched: ${result.matchedRuns.length}`);
    if (result.recordScope) console.log(`Record scope: ${result.recordScope}`);
    for (const r of result.matchedRuns) {
      console.log(`\nRun: ${r.runId}`);
      console.log(`  Status: ${r.status}  Start: ${r.startTime}`);
      if (r.matchSource) console.log(`  Matched in: ${r.matchSource.join(', ')}`);
      if (r.hitActions && r.hitActions.length) {
        console.log(`  Hit actions: ${r.hitActions.join(', ')}`);
      }
      if (r.action) {
        console.log(`  Action: ${r.action.name} (${r.action.status || ''})`);
      }
      if (r.actions) {
        console.log(`  Hit actions: ${r.actions.map((a) => a.name).join(', ')}`);
      }
    }
    saveResult(result, opts.out);
  });

addWindowOptions(program
  .command('failures')
  .description('失败运行摘要：按「动作 + 错误码 + 错误信息」聚类'))
  .option('-o, --out <file>', 'output json file')
  .action(async (opts) => {
    const cfg = loadConfig();
    const flowId = opts.flow || cfg.flowId;
    if (!flowId) throw new Error('flow id required: --flow or config.json flowId');

    const { summary } = await collectFailureSummary({
      flowId,
      ...buildWindowOpts(opts, cfg, 'Failed'),
      onProgress: (p) => {
        if (typeof p === 'number') process.stdout.write(`\rFetching runs... ${p}`);
        else if (p && p.phase) process.stdout.write(`\rScanning ${p.phase}: ${p.checked}/${p.total}`);
      },
    });
    process.stdout.write('\n');
    console.log(`Runs fetched: ${summary.totalRuns}, scanned: ${summary.scanned}, failed runs: ${summary.failedRuns}`);
    console.log(`Clusters: ${summary.clusters.length}, occurrences: ${summary.entries.length}\n`);
    if (!summary.clusters.length) {
      console.log('所选范围内没有失败记录。');
    }
    summary.clusters.forEach((c, i) => {
      console.log(`${i + 1}. [${c.count} 次] ${c.actionName} · ${c.errorCode}`);
      console.log(`   最近: ${fmtTime(c.lastOccurred)}   首次: ${fmtTime(c.firstOccurred)}`);
      console.log(`   信息: ${c.errorMessage}`);
      console.log(`   Run:  ${c.runIds.slice(0, 5).map((r) => r.runId).join(', ')}${c.runIds.length > 5 ? ` (+${c.runIds.length - 5})` : ''}`);
      console.log('');
    });
    saveResult(summary, opts.out);
  });

addWindowOptions(program
  .command('report')
  .description('生成指定时间范围的失败摘要报告（HTML / Markdown）')
  .option('--format <format>', 'html | md', 'html')
  .option('--out-dir <dir>', 'output directory', '.')
  .option('--open', 'open the report after writing it')
  .action(async (opts) => {
    const cfg = loadConfig();
    const flowId = opts.flow || cfg.flowId;
    if (!flowId) throw new Error('flow id required: --flow or config.json flowId');
    const format = String(opts.format || 'html').toLowerCase();
    if (!['html', 'md', 'markdown'].includes(format)) throw new Error(`unknown --format: ${opts.format} (expected html | md)`);

    const { summary, api } = await collectFailureSummary({
      flowId,
      ...buildWindowOpts(opts, cfg, 'Failed'),
      onProgress: (p) => {
        if (typeof p === 'number') process.stdout.write(`\rFetching runs... ${p}`);
        else if (p && p.phase) process.stdout.write(`\rScanning ${p.phase}: ${p.checked}/${p.total}`);
      },
    });
    process.stdout.write('\n');

    const environment = opts.env || cfg.environment;
    const [flowName, environmentName] = await Promise.all([
      api.getFlow(flowId).then((f) => (f.properties && f.properties.displayName) || null).catch(() => null),
      api.getEnvironment().then((e) => (e.properties && e.properties.displayName) || null).catch(() => null),
    ]);
    const notes = [];
    if (summary.scanned === 0) notes.push('所选时间范围内没有可扫描的 Run，请检查时间范围与状态过滤。');
    if (summary.totalRuns > summary.scanned) notes.push(`共拉取 ${summary.totalRuns} 个 Run，本次扫描 ${summary.scanned} 个（受 --top 限制）。`);

    const data = report.buildReportData({
      summary: { ...summary, notes },
      meta: {
        flowId,
        flowName,
        environment,
        environmentName,
        from: opts.from || null,
        to: opts.to || null,
        status: opts.status || 'Failed',
        orderBy: (opts.order || (cfg.defaults && cfg.defaults.orderBy) || 'desc'),
      },
    });

    const isMd = format !== 'html';
    const body = isMd ? report.renderMarkdown(data) : report.renderHtml(data);
    const dir = path.resolve(opts.outDir || '.');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const file = path.join(dir, `failure-report-${stamp}.${isMd ? 'md' : 'html'}`);
    fs.writeFileSync(file, body, 'utf8');
    console.log(`Report written: ${file}`);
    console.log(`Clusters: ${data.stats.clusters}, occurrences: ${data.stats.occurrences}, failed runs: ${data.stats.failedRuns}`);
    if (opts.open) {
      const { exec } = require('child_process');
      const cmd = process.platform === 'win32' ? `start "" "${file}"` : process.platform === 'darwin' ? `open "${file}"` : `xdg-open "${file}"`;
      exec(cmd);
    }
  }));

program.parseAsync(process.argv).catch((e) => {
  console.error(`\nError: ${describeError(e)}`);
  process.exit(1);
});
