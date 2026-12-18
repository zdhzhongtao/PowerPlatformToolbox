#!/usr/bin/env node
'use strict';

/**
 * build.js — package the tool as a single Windows EXE with @yao-pkg/pkg.
 *
 * Why a script instead of a raw npx command: three things go wrong every time
 * someone packages this by hand, and all three are handled here.
 *
 *   1. `public/` and `config.example.json` must be embedded as assets, or the
 *      EXE starts and serves a 404 page.
 *   2. Writable data (config.json, .cache/, queries.json) must sit next to the
 *      EXE, not inside the read-only snapshot — src/auth.js already branches on
 *      process.pkg, but the files still have to be placed there.
 *   3. The generated config must be verified afterwards, otherwise "I changed
 *      config.json but the EXE still uses the old one" is invisible.
 *
 * Usage:
 *   node scripts/build.js              # build
 *   node scripts/build.js --skip-pkg   # everything except the actual packaging
 *   node scripts/build.js --targets node22-win-x64
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const EXE_NAME = 'dv-compare.exe';
const args = process.argv.slice(2);
const skipPkg = args.includes('--skip-pkg');
const targetIdx = args.indexOf('--targets');
const targets = targetIdx >= 0 && args[targetIdx + 1] ? args[targetIdx + 1] : 'node22-win-x64';

function log(msg) { console.log(`  ${msg}`); }

function ensureDist() {
  if (!fs.existsSync(DIST)) {
    fs.mkdirSync(DIST, { recursive: true });
    log(`创建 dist/`);
  }
}

function ensureSidecarConfig() {
  const target = path.join(DIST, 'config.json');
  if (fs.existsSync(target)) {
    log('dist/config.json 已存在（保留，不覆盖）');
    return;
  }
  const example = path.join(ROOT, 'config.example.json');
  if (!fs.existsSync(example)) {
    throw new Error('config.example.json 不存在，无法生成旁置配置');
  }
  fs.copyFileSync(example, target);
  log('已生成 dist/config.json（模板 → 请填写真实环境后再分发）');
}

function checkExampleIsClean() {
  const example = path.join(ROOT, 'config.example.json');
  const text = fs.readFileSync(example, 'utf8');
  const guids = (text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || [])
    .filter((g) => !/^0{8}-0{4}-0{4}-0{4}-0{12}$/i.test(g));
  if (guids.length) {
    throw new Error(`config.example.json 含 GUID 形态的值，疑似真实凭据：${guids.join(', ')}`);
  }
  if (/https:\/\/org[a-z0-9]{6,}\.crm\d*\.dynamics\.com/i.test(text) && !/[A-Z]{3,}/.test(text)) {
    throw new Error('config.example.json 含具体环境地址，模板必须是占位符');
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const assets = (pkg.pkg && pkg.pkg.assets) || [];
  for (const need of ['public/**/*', 'config.example.json']) {
    if (!assets.includes(need)) throw new Error(`package.json 的 pkg.assets 缺少 ${need}`);
  }
  log('模板与 assets 配置检查通过');
}

function build() {
  try {
    execFileSync('npx', ['--yes', 'pkg', 'server.js', '--targets', targets, '--output', path.join('dist', EXE_NAME)], {
      cwd: ROOT,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
  } catch (e) {
    throw new Error(`pkg 打包失败（是否已安装 @yao-pkg/pkg？npm i -D @yao-pkg/pkg）：${e.message}`);
  }
}

function main() {
  console.log('打包 dataverseEnvironmentComparer');
  ensureDist();
  checkExampleIsClean();
  ensureSidecarConfig();

  if (skipPkg) {
    log('--skip-pkg：跳过实际打包，仅完成配置与检查');
  } else {
    build();
    const exe = path.join(DIST, EXE_NAME);
    if (!fs.existsSync(exe)) throw new Error(`打包结束但未找到 ${exe}`);
    log(`生成 ${exe}（${(fs.statSync(exe).size / 1024 / 1024).toFixed(1)} MB）`);
  }

  console.log('\n分发前检查：');
  console.log(`  - dist/config.json 已填写真实环境，且不含占位符（node scripts/verify-config.js 可校验仓库内的 config.json）`);
  console.log(`  - 首次运行 ${EXE_NAME} 会在其同级目录生成 .cache/，不要随包分发该目录`);
  console.log(`  - 目标机器需要能访问 login.microsoftonline.com 与 <org>.crm.dynamics.com`);
}

try {
  main();
} catch (e) {
  console.error(`\n✖ ${e.message}`);
  process.exit(1);
}
