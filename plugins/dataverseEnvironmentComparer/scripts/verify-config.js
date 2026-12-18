#!/usr/bin/env node
'use strict';

/**
 * verify-config.js — pre-flight check for this tool's own configuration.
 *
 * Catches the failures that actually happen before a comparison runs:
 *   1. placeholder values in config.json (orgXXXXXXXX) — fails as a DNS error
 *      minutes later, which reads like "the tool is broken";
 *   2. config.example.json containing something that looks like a real tenant
 *      or client id — a template must not carry anyone's identifiers;
 *   3. .cache/ not covered by .gitignore — that directory holds refresh tokens.
 *
 * config.json is committed on purpose (private repo, ships a ready-to-run
 * configuration). It must therefore stay secret-free, which is check 4.
 *
 * Usage: node scripts/verify-config.js [--fix] [--json]
 */

const fs = require('fs');
const path = require('path');

const configMod = require('../src/config');

const ROOT = path.join(__dirname, '..');
const args = new Set(process.argv.slice(2));
const asJson = args.has('--json');

const problems = [];
const notes = [];

function problem(code, message, fix) {
  problems.push({ code, message, fix: fix || null });
}

function checkGitignore() {
  const file = path.join(ROOT, '.gitignore');
  if (!fs.existsSync(file)) {
    problem('gitignore', '.gitignore 不存在，.cache/（含 refresh token）会被提交', 'create');
    return;
  }
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim());
  const covers = (needle) => lines.some((l) => l === needle || l === `${needle}/` || l === `/${needle}`);

  if (!covers('.cache')) {
    problem('gitignore', '.gitignore 未覆盖 .cache/（该目录含 refresh token）', 'append');
  }
  if (covers('config.json')) {
    notes.push('config.json 当前被 .gitignore 覆盖；本项目约定 config.json 入库，若新克隆缺配置请删掉该行');
  }
}

const SECRET_KEY = /(secret|password|passwd|pwd|token|apikey|api_key|accountkey|connectionstring|sas|sig|credential)/i;

function checkSecrets() {
  const file = configMod.CONFIG_PATH;
  if (!fs.existsSync(file)) return;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return; // JSON 错误已由 checkRealConfig 报告
  }
  const hits = [];
  (function walk(node, prefix) {
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node)) {
      const keyPath = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object') walk(v, keyPath);
      else if (SECRET_KEY.test(k) && typeof v === 'string' && v.trim()) hits.push(keyPath);
    }
  })(raw, '');
  if (hits.length) {
    problem('secret', `config.json 入库不能含凭据类字段（当前非空）: ${hits.join(', ')}`);
  }
}

function checkExample() {
  const file = path.join(ROOT, 'config.example.json');
  if (!fs.existsSync(file)) {
    problem('example', 'config.example.json 不存在');
    return;
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    problem('example', `config.example.json 不是合法 JSON: ${e.message}`);
    return;
  }
  const text = JSON.stringify(raw);
  // A template may contain guidance text, but never a plausible real identifier.
  const guid = text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || [];
  const realGuids = guid.filter((g) => !/^0{8}-0{4}-0{4}-0{4}-0{12}$/i.test(g) && !/^1111/i.test(g) && !/^1234/i.test(g));
  if (realGuids.length) {
    problem('example', `config.example.json 含 GUID 形态的值（可能是真实租户/客户端 id）: ${realGuids.join(', ')}`);
  }
  const orgUrls = text.match(/https:\/\/org[a-z0-9]+\.crm\d*\.dynamics\.com/gi) || [];
  // Real org names are lowercase; a run of capitals (orgXXXX, orgYYYYY) is template text.
  const placeholderUrls = orgUrls.filter((u) => !/[A-Z]{3,}/.test(u));
  if (placeholderUrls.length) {
    problem('example', `config.example.json 含具体环境地址: ${placeholderUrls.join(', ')}`);
  }
}

function checkRealConfig() {
  const file = configMod.CONFIG_PATH;
  if (!fs.existsSync(file)) {
    notes.push(`config.json 不存在（${file}）—— 复制 config.example.json 后填写即可；当前工具无法运行。`);
    return;
  }
  let cfg;
  try {
    cfg = configMod.loadConfig(file);
  } catch (e) {
    problem('config', `config.json 校验失败: ${String(e.message).split('\n').join(' ')}`);
    return;
  }
  const issues = configMod.detectPlaceholders(cfg);
  for (const i of issues) {
    problem('placeholder', `config.json 中 ${i.field} 仍是占位符: ${i.value}`, 'placeholder');
  }
  if (!issues.length) {
    notes.push(`配置可用：源 ${cfg.environments.source.environmentUrl} → 目标 ${cfg.environments.target.environmentUrl}`);
    notes.push(`并发 ${cfg.compare.concurrency} · 元数据缓存 ${cfg.compare.cacheTtlMs ? `${Math.round(cfg.compare.cacheTtlMs / 1000)}s` : '关闭'}`
      + ` · OptionSet 深度 ${cfg.compare.optionsCompareDepth}`);
  }
  const cacheDirGit = path.join(ROOT, '.cache');
  if (fs.existsSync(cacheDirGit)) notes.push(`token 缓存目录存在：${cacheDirGit}（已由 .gitignore 排除）`);
}

checkRealConfig();
checkSecrets();
checkExample();
checkGitignore();

if (asJson) {
  console.log(JSON.stringify({ ok: problems.length === 0, problems, notes }, null, 2));
} else {
  for (const n of notes) console.log(`  · ${n}`);
  if (!problems.length) {
    console.log('\n配置自检通过。');
  } else {
    console.log('');
    for (const p of problems) console.log(`  ✖ [${p.code}] ${p.message}`);
    console.log(`\n发现 ${problems.length} 个问题。`);
  }
}
process.exit(problems.length ? 1 : 0);
