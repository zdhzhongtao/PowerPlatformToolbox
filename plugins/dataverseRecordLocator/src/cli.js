#!/usr/bin/env node
'use strict';

/**
 * cli.js — dataverseRecordLocator command line.
 *
 *   node src/cli.js login
 *   node src/cli.js tools                          # MCP 能力探测（最小连通性验证）
 *   node src/cli.js tables
 *   node src/cli.js describe --table fep_eventlog
 *   node src/cli.js get    --table fep_eventlog --id <guid> [--fields a,b]
 *   node src/cli.js query  --table fep_eventlog --statuscode 3 --top 20 --fields a,b
 *   node src/cli.js find   --table fep_eventlog --equals fep_code=ABC
 *   node src/cli.js open   --table fep_eventlog --id <guid>
 *   node src/cli.js template list | show <name> | save <file.json> | remove <name> | run <name>
 *
 * All commands are read-only.
 */

const fs = require('fs');
const path = require('path');
const { Command } = require('commander');

const authMod = require('./auth');
const { DataverseRepository } = require('./dataverseRepository');
const templatesMod = require('./templates');
const contextMod = require('./context');
const { buildRecordUrl } = require('./recordLinks');
const errors = require('./errors');
const pkg = require('../package.json');

authMod.enableSystemTrust();

const program = new Command();
program
  .name('dv-locator')
  .description('Dataverse 记录快速定位器（只读，经 Dataverse MCP）')
  .version(pkg.version || '0.2.0')
  .option('--json', '以 JSON 输出（便于脚本 / 管道）')
  .option('--context <ctx>', '来源上下文：JSON 字符串、JSON 文件路径或带参数的 URL');

program.configureHelp({ showGlobalOptions: true });

// ---------- helpers ----------

function cfgOrExit() {
  try {
    return authMod.loadConfig();
  } catch (e) {
    console.error(`配置错误: ${e.message}`);
    process.exit(2);
  }
}

function templatesPath(cfg) {
  return path.resolve(authMod.DATA_DIR, (cfg.templates && cfg.templates.file) || 'queries.json');
}

function repoFor(cfg) {
  return new DataverseRepository({ cfg });
}

function out(program, json, text) {
  if (program.opts().json) console.log(JSON.stringify(json, null, 2));
  else console.log(text);
}

function fail(e) {
  console.error(errors.describe(e));
  process.exit(1);
}

function formatRecord(rec, fields) {
  const keys = fields && fields.length ? fields : Object.keys(rec.values);
  return keys.map((k) => {
    const v = rec.values[k];
    const shown = rec.display[k] != null ? `${rec.display[k]}${v != null && String(v) !== String(rec.display[k]) ? ` (${v})` : ''}` : (v == null ? '-' : String(v));
    return `${k} = ${shown}`;
  }).join('\n');
}

function contextFlags(program, opts) {
  const raw = program.opts().context;
  const fromCtx = raw ? contextMod.parseContext(raw) : {};
  const merged = contextMod.mergeContext(fromCtx, {
    table: opts.table, recordId: opts.id || opts.recordId, runId: opts.runId,
    flowId: opts.flowId, environment: opts.env,
  });
  return merged;
}

// ---------- auth ----------

program.command('login')
  .description('交互式登录 Dataverse（MCP 专用 scope，与 Power Automate 工具相互独立）')
  .action(async () => {
    const cfg = cfgOrExit();
    const { account, scope } = await authMod.getToken({ forceLogin: true, cfg });
    console.log(`已登录: ${account ? account.username : '(unknown)'}`);
    console.log(`scope: ${scope}`);
    console.log(`缓存: ${authMod.CACHE_FILE}`);
  });

program.command('logout')
  .description('清除 Dataverse token 缓存')
  .action(async () => { await authMod.logout(); });

program.command('whoami')
  .description('显示当前登录账号与配置摘要（只读，不访问网络）')
  .action(async () => {
    const cfg = cfgOrExit();
    const parts = [
      `环境: ${cfg.dataverse.environmentUrl}`,
      `MCP : ${cfg.dataverse.mcpEndpoint}`,
      `租户: ${cfg.auth.tenantId}`,
      `客户端: ${cfg.auth.clientId}`,
      `scope: ${cfg.auth.scopes.join(' , ')}`,
      `缓存: ${authMod.CACHE_FILE}${fs.existsSync(authMod.CACHE_FILE) ? '（存在）' : '（无）'}`,
    ];
    console.log(parts.join('\n'));
  });

// ---------- discovery ----------

program.command('tools')
  .description('列出 MCP 服务端暴露的工具与能力映射（最小真实连通性验证）')
  .action(async () => {
    const cfg = cfgOrExit();
    const repo = repoFor(cfg);
    try {
      const tools = await repo.tools({ refresh: true });
      const caps = await repo.capabilities();
      const catalog = tools.map((t) => ({
        name: t.name,
        description: (t.description || '').split('\n')[0].slice(0, 160),
        args: Object.keys((t.inputSchema && t.inputSchema.properties) || {}),
      }));
      const mapping = {
        listTables: caps.listTables && caps.listTables.name,
        describeTable: caps.describeTable && caps.describeTable.name,
        queryRecords: caps.queryRecords && caps.queryRecords.name,
        missing: caps.missing,
      };
      let text = `MCP: ${cfg.dataverse.mcpEndpoint}\n工具数: ${tools.length}\n\n`;
      text += catalog.map((t) => `- ${t.name}\n    ${t.description || '(无描述)'}\n    args: ${t.args.join(', ') || '(无)'}`).join('\n');
      text += `\n\n能力映射:\n${JSON.stringify(mapping, null, 2)}`;
      if (caps.missing.length) text += `\n\n⚠ 未解析的能力: ${caps.missing.join(', ')}`;
      out(program, { endpoint: cfg.dataverse.mcpEndpoint, tools: catalog, mapping }, text);
    } catch (e) { fail(e); }
  });

program.command('tables')
  .description('列出表逻辑名')
  .action(async () => {
    const cfg = cfgOrExit();
    try {
      const res = await repoFor(cfg).listTables();
      if (program.opts().json) return out(program, res, '');
      if (!res.tables.length) {
        console.log(`没有取到表清单（${res.count} 条）。原始返回：\n${res.raw || '(空)'}`);
        return;
      }
      console.log(`表数量: ${res.tables.length}`);
      for (const t of res.tables) console.log(`  ${t}`);
    } catch (e) { fail(e); }
  });

program.command('describe')
  .description('查看表的字段元数据')
  .requiredOption('--table <table>', '表逻辑名')
  .action(async (opts) => {
    const cfg = cfgOrExit();
    try {
      const res = await repoFor(cfg).describeTable(opts.table);
      if (program.opts().json) return out(program, res, '');
      if (!res.columns.length) {
        console.log(`没有取到字段（${res.count} 条）。原始返回：\n${res.rawText || '(空)'}`);
        return;
      }
      console.log(`表 ${res.table} 字段数: ${res.columns.length}`);
      for (const c of res.columns) {
        const bits = [c.logicalName];
        if (c.type) bits.push(`type=${c.type}`);
        if (c.requiredLevel) bits.push(`required=${JSON.stringify(c.requiredLevel)}`);
        if (c.maxLength != null) bits.push(`maxLength=${c.maxLength}`);
        if (c.precision != null) bits.push(`precision=${c.precision}`);
        if (c.displayName) bits.push(`display=${typeof c.displayName === 'object' ? JSON.stringify(c.displayName) : c.displayName}`);
        console.log(`  ${bits.join('  ')}`);
      }
    } catch (e) { fail(e); }
  });

// ---------- record access ----------

function addConditionOptions(cmd) {
  return cmd
    .option('--statecode <n>', '按 statecode 过滤')
    .option('--statuscode <n>', '按 statuscode 过滤')
    .option('--owner <guid>', '按负责人（_ownerid_value）过滤')
    .option('--error-type <value>', '按 fcp_errortype 过滤（关账/集成异常常用）')
    .option('--modified-after <time>', 'modifiedon >= 时间（2026-11-01 或 ISO）')
    .option('--modified-before <time>', 'modifiedon <= 时间')
    .option('--equals <field=value>', '通用等值条件，可重复', (v, prev) => { (prev || []).push(v); return prev; }, [])
    .option('--filter <odata>', '直接给 OData $filter（会与其它条件 AND）');
}

function conditionsFrom(opts) {
  const equals = {};
  for (const pair of opts.equals || []) {
    const i = pair.indexOf('=');
    if (i > 0) equals[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
  }
  return {
    statecode: opts.statecode,
    statuscode: opts.statuscode,
    ownerId: opts.owner,
    errorType: opts.errorType,
    modifiedAfter: opts.modifiedAfter,
    modifiedBefore: opts.modifiedBefore,
    equals: Object.keys(equals).length ? equals : null,
    raw: opts.filter || null,
  };
}

addConditionOptions(program.command('get')
  .description('按表 + 记录 GUID 查询单条记录')
  .option('--table <table>', '表逻辑名')
  .option('--id <guid>', '记录 GUID')
  .option('--record-id <guid>', '同 --id（兼容日志工具的输出字段名）')
  .option('--fields <list>', '返回字段，逗号分隔')
  .option('--run-id <runId>', '来源 Run ID（仅记录来源，便于回看）')
  .option('--flow-id <flowId>', '来源 Flow ID（仅记录来源）')
  .option('--env <environment>', '来源环境（仅记录来源）')
  .option('--open', '同时用浏览器打开记录页面'))
  .action(async (opts) => {
    const cfg = cfgOrExit();
    try {
      const ctx = contextFlags(program, opts);
      const table = ctx.table || cfg.query.defaultTable;
      const id = ctx.recordId;
      if (!table) throw errors.badRequest('缺少表逻辑名：--table（或上下文中的 table）');
      if (!id) throw errors.badRequest('缺少记录 GUID：--id（或上下文中的 recordId）');
      const fields = opts.fields ? opts.fields.split(',').map((s) => s.trim()).filter(Boolean)
        : (cfg.query.defaultFields || []);
      const res = await repoFor(cfg).getById(table, id, fields);
      const url = buildRecordUrl({ environmentUrl: cfg.dataverse.environmentUrl, table, recordId: id });
      const payload = {
        source: ctx.runId || ctx.flowId || ctx.environment ? {
          runId: ctx.runId || null, flowId: ctx.flowId || null, environment: ctx.environment || null,
        } : null,
        table, recordId: id, url, count: res.count,
        record: res.records[0] || null,
        fields: res.spec.fields,
      };
      if (program.opts().json) return out(program, payload, '');
      console.log(`表: ${table}\n记录: ${id}\n链接: ${url}`);
      if (payload.source && (payload.source.runId || payload.source.flowId)) {
        console.log(`来源: run=${payload.source.runId || '-'} flow=${payload.source.flowId || '-'}`);
      }
      console.log('');
      console.log(formatRecord(res.records[0], res.spec.fields));
      if (opts.open) openExternal(url);
    } catch (e) { fail(e); }
  });

addConditionOptions(program.command('query')
  .description('按条件查询记录（默认限制字段数与条数）')
  .option('--table <table>', '表逻辑名')
  .option('--fields <list>', '返回字段，逗号分隔')
  .option('--top <n>', '返回条数上限')
  .option('--order-by <spec>', '排序，如 modifiedon desc')
  .option('--ids-only', '只返回记录 ID（按主键字段查询，减少载荷）')
  .option('--no-validate', '跳过字段名校验')
  .option('--run-id <runId>', '来源 Run ID（仅记录来源）')
  .option('--flow-id <flowId>', '来源 Flow ID（仅记录来源）')
  .option('--env <environment>', '来源环境（仅记录来源）'))
  .action(async (opts) => {
    const cfg = cfgOrExit();
    try {
      const ctx = contextFlags(program, opts);
      const table = ctx.table || cfg.query.defaultTable;
      if (!table) throw errors.badRequest('缺少表逻辑名：--table（或上下文中的 table）');
      if (opts.validate === false) cfg.query.validateFields = false;
      const repo = repoFor(cfg);

      if (opts.idsOnly) {
        const res = await repo.queryIds({
          table,
          top: opts.top,
          orderBy: opts.orderBy,
          conditions: conditionsFrom(opts),
        });
        const payload = {
          source: ctx.runId || ctx.flowId ? { runId: ctx.runId || null, flowId: ctx.flowId || null } : null,
          table, count: res.count, filter: res.spec.filter, top: res.spec.top,
          ids: res.ids, primaryKeyField: res.primaryKeyField, payloadReduced: res.payloadReduced,
          empty: res.empty, rawText: res.rawText,
        };
        if (program.opts().json) return out(program, payload, '');
        console.log(`表: ${table}\n条件: ${res.spec.filter || '(无)'}\n命中: ${res.count} 条（上限 ${res.spec.top}）`
          + `${res.payloadReduced ? ` · 仅取主键 ${res.primaryKeyField}` : ' · 主键未知，已取全字段'}`);
        if (!res.ids.length) {
          if (res.rawText) console.log(`MCP 原始返回：\n${res.rawText}`);
          else console.log('没有匹配记录。');
          return;
        }
        res.ids.forEach((id) => console.log(id));
        return;
      }

      const fields = opts.fields ? opts.fields.split(',').map((s) => s.trim()).filter(Boolean)
        : (cfg.query.defaultFields || []);
      const res = await repo.query({
        table,
        fields,
        top: opts.top,
        orderBy: opts.orderBy,
        conditions: conditionsFrom(opts),
      });
      const payload = {
        source: ctx.runId || ctx.flowId ? { runId: ctx.runId || null, flowId: ctx.flowId || null } : null,
        table, count: res.count, filter: res.spec.filter, top: res.spec.top,
        fields: res.spec.fields, records: res.records,
        links: res.ids.map((id) => buildRecordUrl({ environmentUrl: cfg.dataverse.environmentUrl, table, recordId: id })),
        empty: res.empty, rawText: res.rawText,
      };
      if (program.opts().json) return out(program, payload, '');
      console.log(`表: ${table}\n条件: ${res.spec.filter || '(无)'}\n命中: ${res.count} 条（上限 ${res.spec.top}）`);
      if (!res.count) {
        if (res.rawText) console.log(`MCP 原始返回：\n${res.rawText}`);
        else console.log('没有匹配记录。');
        return;
      }
      res.records.forEach((r, i) => {
        console.log(`\n[${i + 1}] ${r.id || '(无 id)'}`);
        console.log(formatRecord(r, res.spec.fields));
        if (r.id) console.log(`  link: ${buildRecordUrl({ environmentUrl: cfg.dataverse.environmentUrl, table, recordId: r.id })}`);
      });
    } catch (e) { fail(e); }
  });

addConditionOptions(program.command('find')
  .description('按条件精确定位唯一一条记录（0 条或多条都会明确报错）')
  .option('--table <table>', '表逻辑名')
  .option('--fields <list>', '返回字段，逗号分隔'))
  .action(async (opts) => {
    const cfg = cfgOrExit();
    try {
      const table = opts.table || cfg.query.defaultTable;
      if (!table) throw errors.badRequest('缺少表逻辑名：--table');
      const fields = opts.fields ? opts.fields.split(',').map((s) => s.trim()).filter(Boolean) : (cfg.query.defaultFields || []);
      const res = await repoFor(cfg).findOne({ table, fields, conditions: conditionsFrom(opts) });
      const rec = res.records[0];
      const url = rec.id ? buildRecordUrl({ environmentUrl: cfg.dataverse.environmentUrl, table, recordId: rec.id }) : null;
      if (program.opts().json) return out(program, { table, count: res.count, record: rec, url, filter: res.spec.filter }, '');
      console.log(`唯一命中: ${rec.id || '(无 id)'}\n${formatRecord(rec, res.spec.fields)}${url ? `\nlink: ${url}` : ''}`);
    } catch (e) { fail(e); }
  });

program.command('open')
  .description('生成并在浏览器打开记录页面（只读）')
  .option('--table <table>', '表逻辑名')
  .option('--id <guid>', '记录 GUID')
  .option('--record-id <guid>', '同 --id')
  .action(async (opts) => {
    const cfg = cfgOrExit();
    try {
      const ctx = contextFlags(program, opts);
      const table = ctx.table;
      const id = ctx.recordId;
      if (!table || !id) throw errors.badRequest('需要 --table 与 --id（或上下文提供）');
      const url = buildRecordUrl({ environmentUrl: cfg.dataverse.environmentUrl, table, recordId: id });
      if (program.opts().json) return out(program, { url }, '');
      console.log(url);
      openExternal(url);
    } catch (e) { fail(e); }
  });

// ---------- templates ----------

const tpl = program.command('template').description('查询模板管理');

tpl.command('list')
  .description('列出已保存的查询模板')
  .action(async () => {
    const cfg = cfgOrExit();
    const store = templatesMod.readStore(templatesPath(cfg));
    const list = templatesMod.listTemplates(store);
    if (program.opts().json) return out(program, { file: templatesPath(cfg), templates: list }, '');
    if (!list.length) {
      console.log(`暂无模板（文件: ${templatesPath(cfg)}）。可用 template save 添加。`);
      return;
    }
    for (const t of list) {
      console.log(`- ${t.name}  [${t.table}]${t.description ? `  ${t.description}` : ''}`);
      console.log(`    filter: ${t.filter || '(无)'}  top: ${t.top || '-'}  fields: ${(t.fields || []).join(',') || '(默认)'}`);
    }
  });

tpl.command('show')
  .description('查看某个模板')
  .argument('<name>')
  .action(async (name) => {
    const cfg = cfgOrExit();
    try {
      const t = templatesMod.getTemplate(templatesMod.readStore(templatesPath(cfg)), name);
      out(program, t, JSON.stringify(t, null, 2));
    } catch (e) { fail(e); }
  });

tpl.command('save')
  .description('从 JSON 文件保存/覆盖模板')
  .argument('<file>')
  .action(async (file) => {
    const cfg = cfgOrExit();
    try {
      const raw = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
      const items = Array.isArray(raw) ? raw : [raw];
      let store = templatesMod.readStore(templatesPath(cfg));
      for (const item of items) store = templatesMod.upsertTemplate(store, item);
      templatesMod.writeStore(templatesPath(cfg), store);
      console.log(`已保存 ${items.length} 个模板 → ${templatesPath(cfg)}`);
    } catch (e) { fail(e); }
  });

tpl.command('remove')
  .description('删除模板')
  .argument('<name>')
  .action(async (name) => {
    const cfg = cfgOrExit();
    try {
      const store = templatesMod.removeTemplate(templatesMod.readStore(templatesPath(cfg)), name);
      templatesMod.writeStore(templatesPath(cfg), store);
      console.log(`已删除模板: ${name}`);
    } catch (e) { fail(e); }
  });

addConditionOptions(tpl.command('run')
  .description('执行模板（可覆盖参数）')
  .argument('<name>')
  .option('--table <table>', '覆盖表')
  .option('--fields <list>', '覆盖字段')
  .option('--top <n>', '覆盖条数')
  .option('--order-by <spec>', '覆盖排序')
  .option('--run-id <runId>', '来源 Run ID'))
  .action(async (name, opts) => {
    const cfg = cfgOrExit();
    try {
      const store = templatesMod.readStore(templatesPath(cfg));
      const template = templatesMod.getTemplate(store, name);
      const overrides = {};
      if (opts.table) overrides.table = opts.table;
      if (opts.filter) overrides.filter = opts.filter;
      if (opts.fields) overrides.fields = opts.fields.split(',').map((s) => s.trim()).filter(Boolean);
      if (opts.top != null) overrides.top = Number(opts.top);
      if (opts.orderBy) overrides.orderBy = opts.orderBy;
      const conds = conditionsFrom(opts);
      delete conds.raw;
      const definedConds = Object.fromEntries(
        Object.entries(conds).filter(([, v]) => v !== undefined && v !== null && v !== ''),
      );
      if (Object.keys(definedConds).length) overrides.conditions = definedConds;
      const spec = templatesMod.templateToSpec(template, overrides);
      const res = await repoFor(cfg).query(spec);
      const payload = {
        template: name, table: res.table, count: res.count, filter: res.spec.filter,
        top: res.spec.top, fields: res.spec.fields, records: res.records,
        links: res.ids.map((id) => buildRecordUrl({ environmentUrl: cfg.dataverse.environmentUrl, table: res.table, recordId: id })),
      };
      if (program.opts().json) return out(program, payload, '');
      console.log(`模板: ${name}  表: ${res.table}\n条件: ${res.spec.filter || '(无)'}\n命中: ${res.count} 条`);
      res.records.forEach((r, i) => {
        console.log(`\n[${i + 1}] ${r.id || ''}`);
        console.log(formatRecord(r, res.spec.fields));
      });
    } catch (e) { fail(e); }
  });

// ---------- misc ----------

function openExternal(url) {
  const { exec } = require('child_process');
  const cmd = process.platform === 'win32' ? `start "" "${url}"`
    : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => {});
}

program.parseAsync(process.argv).catch((e) => fail(e));
