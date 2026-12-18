#!/usr/bin/env node
'use strict';

/**
 * verify-config.js — fail fast when published config drifts from source.
 *
 *   node scripts/verify-config.js
 *   node scripts/verify-config.js --fix      # rewrite dist/config.json from source
 *
 * Checks
 *   1. source config.json exists, is valid and holds no placeholders
 *   2. config.example.json is placeholder-only (never real credentials)
 *   3. dist/config.json (when present) matches the source config key-by-key
 *   4. source config.json carries no credential-like fields — it is committed
 *      on purpose, so it must stay secret-free
 */

const fs = require('fs');
const path = require('path');
const cfgTools = require('./config-sync');

const FIX = process.argv.includes('--fix');

function main() {
  const problems = [];

  // 1. source config
  let cfg = null;
  try {
    cfg = cfgTools.loadSourceConfig();
  } catch (e) {
    problems.push(e.message);
  }
  if (cfg) {
    for (const err of cfgTools.validateConfig(cfg)) problems.push(`config.json: ${err}`);
  }

  // 1b. config.json 入库，必须不含凭据类字段
  if (cfg) {
    const SECRET_KEY = /(secret|password|passwd|pwd|token|apikey|api_key|accountkey|connectionstring|sas|sig|credential)/i;
    const hits = [];
    (function walk(node, prefix) {
      if (!node || typeof node !== 'object') return;
      for (const [k, v] of Object.entries(node)) {
        const keyPath = prefix ? `${prefix}.${k}` : k;
        if (v && typeof v === 'object') walk(v, keyPath);
        else if (SECRET_KEY.test(k) && typeof v === 'string' && v.trim()) hits.push(keyPath);
      }
    })(cfg, '');
    if (hits.length) problems.push(`config.json 入库不能含凭据类字段（当前非空）: ${hits.join(', ')}`);
  }

  // 2. example config must not carry real values
  if (!fs.existsSync(cfgTools.EXAMPLE_CONFIG)) {
    problems.push('config.example.json is missing');
  } else {
    const ex = cfgTools.readJson(cfgTools.EXAMPLE_CONFIG);
    const exErrors = cfgTools.validateConfig(ex, { allowPlaceholders: true });
    for (const err of exErrors) problems.push(`config.example.json: ${err}`);
    const leaks = [];
    if (ex.tenantId && !/^</.test(ex.tenantId)) leaks.push('tenantId');
    if (ex.clientId && !/^</.test(ex.clientId)) leaks.push('clientId');
    if (ex.environment && !/^</.test(ex.environment)) leaks.push('environment');
    if (ex.flowId && !/^</.test(ex.flowId)) leaks.push('flowId');
    if (leaks.length) problems.push(`config.example.json must use <placeholder> values, found real value(s): ${leaks.join(', ')}`);
  }

  // 3. dist config drift
  if (fs.existsSync(cfgTools.DIST_CONFIG) && cfg) {
    const dist = cfgTools.readJson(cfgTools.DIST_CONFIG);
    const diffs = cfgTools.diffConfigs(cfg, dist);
    if (diffs.length) {
      if (FIX) {
        cfgTools.writeDistConfig(cfg);
        console.log('[verify-config] dist/config.json 已按源码配置重写');
      } else {
        for (const d of diffs) {
          problems.push(`dist/config.json drift on "${d.key}": source=${JSON.stringify(d.source)} dist=${JSON.stringify(d.dist)}`);
        }
      }
    }
  } else if (!fs.existsSync(cfgTools.DIST_CONFIG)) {
    console.log('[verify-config] dist/config.json 不存在（尚未构建），跳过漂移检查');
  }

  if (problems.length) {
    console.error('\n[verify-config] 发现问题：');
    for (const p of problems) console.error(`  - ${p}`);
    console.error('\n修复：node scripts/build.js --skip-pkg   （或 node scripts/verify-config.js --fix）');
    process.exit(1);
  }
  console.log('[verify-config] OK — 源码配置与发布配置一致');
}

main();
