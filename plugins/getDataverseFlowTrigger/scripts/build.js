#!/usr/bin/env node
'use strict';

/**
 * build.js — reproducible EXE build.
 *
 *   node scripts/build.js              # build + write dist/config.json + verify
 *   node scripts/build.js --skip-pkg   # only sync + verify the side-car config
 *   node scripts/build.js --target node24-win-x64
 *
 * Steps
 *   1. load + validate the SOURCE config.json (single source of truth)
 *   2. bundle server.js with @yao-pkg/pkg into dist/pa-debugger.exe
 *   3. regenerate dist/config.json from the source config (never hand-edited)
 *   4. re-read dist/config.json and fail if it drifted
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const cfgTools = require('./config-sync');

function parseArgs(argv) {
  const args = { skipPkg: false, target: 'node24-win-x64', out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--skip-pkg') args.skipPkg = true;
    else if (a === '--target') args.target = argv[++i];
    else if (a === '--out') args.out = argv[++i];
  }
  return args;
}

function fail(msg) {
  console.error(`\n[build] FAILED: ${msg}`);
  process.exit(1);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = cfgTools.PROJECT_ROOT;

  console.log('[build] 1/4 reading source config.json (single source of truth)');
  let cfg;
  try {
    cfg = cfgTools.loadSourceConfig();
  } catch (e) {
    fail(e.message);
  }
  const errors = cfgTools.validateConfig(cfg);
  if (errors.length) fail(`config.json invalid:\n  - ${errors.join('\n  - ')}`);

  const out = args.out || path.join(cfgTools.DIST_DIR, 'pa-debugger.exe');

  if (!args.skipPkg) {
    console.log(`[build] 2/4 bundling server.js -> ${path.relative(root, out)} (${args.target})`);
    const pkgBin = path.join(root, 'node_modules', '@yao-pkg', 'pkg', 'lib-es5', 'bin.js');
    if (!fs.existsSync(pkgBin)) fail('@yao-pkg/pkg not installed. Run: npm i -D @yao-pkg/pkg');
    if (!fs.existsSync(cfgTools.DIST_DIR)) fs.mkdirSync(cfgTools.DIST_DIR, { recursive: true });
    try {
      execFileSync(process.execPath, [pkgBin, 'server.js', '--targets', args.target, '--output', out], {
        cwd: root, stdio: 'inherit',
      });
    } catch (e) {
      fail(`pkg failed: ${e.message}`);
    }
  } else {
    console.log('[build] 2/4 skipped packaging (--skip-pkg)');
  }

  console.log('[build] 3/4 regenerating dist/config.json from source config');
  const distFile = cfgTools.writeDistConfig(cfg);

  console.log('[build] 4/4 verifying side-car config matches source');
  const written = cfgTools.readJson(distFile);
  const diffs = cfgTools.diffConfigs(cfg, written);
  if (diffs.length) {
    fail(`dist config drifted:\n${diffs.map((d) => `  ${d.key}: source=${JSON.stringify(d.source)} dist=${JSON.stringify(d.dist)}`).join('\n')}`);
  }

  console.log('\n[build] OK');
  console.log(`  exe    : ${args.skipPkg ? '(skipped)' : path.relative(root, out)}`);
  console.log(`  config : ${path.relative(root, distFile)}`);
  console.log('  提示   : dist/config.json 由构建生成，请勿手工编辑；改动请改源码目录 config.json 后重新构建。');
}

main();
