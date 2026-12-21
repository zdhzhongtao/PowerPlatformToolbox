'use strict';

/**
 * guardrails.test.js — 只读零风险护栏：
 *  - plugin.json 声明必须符合约束（writeAccess=false 等）；
 *  - 插件源码（不含 tests）不得包含对 Dataverse 的写方法调用；
 *  - 测试只读取 GET + /_host 网关 path；
 *  - 日志不落 exceptiondetails / messageblock 全文；
 *  - 前端不得硬编码系统盘根路径 /api/...；
 *  - 零第三方依赖（package.json 无 dependencies）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'src');
const PUBLIC_DIR = path.join(ROOT, 'public');

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function listFiles(dir, exts) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, exts));
    else if (!exts || exts.includes(path.extname(entry.name).toLowerCase())) out.push(full);
  }
  return out;
}

test('plugin.json 满足全部清单约束', () => {
  const manifest = JSON.parse(read(path.join(ROOT, 'plugin.json')));
  assert.equal(manifest.id, 'plugin-trace-log-aggregator');
  assert.equal(manifest.category, 'data');
  assert.equal(manifest.runtime, 'node-worker');
  assert.equal(manifest.order, 90);
  assert.equal(manifest.connection.mode, 'single');
  assert.deepEqual(manifest.connection.targets, ['dataverse-online', 'dataverse-op']);
  assert.equal(manifest.connection.writeAccess, false);
  assert.equal(manifest.entry.mountPath, '/plugins/plugin-trace-log-aggregator');
  assert.equal(manifest.entry.legacyPort, 3475);
  assert.equal(manifest.entry.healthPath, '/api/health');
  assert.deepEqual(manifest.entry.args, ['server.js']);
});

test('package.json 零第三方依赖', () => {
  const pkg = JSON.parse(read(path.join(ROOT, 'package.json')));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
});

test('插件源码不包含任何 Dataverse 写请求方法（POST/PATCH/PUT/DELETE）', () => {
  const files = [
    ...listFiles(SRC_DIR, ['.js']),
    path.join(ROOT, 'server.js'),
  ];
  for (const file of files) {
    const text = read(file);
    const rel = path.relative(ROOT, file);
    // 不得发起写请求：查找 method: 'POST' 等调用（服务器自身接收 HTTP 请求的 req.method 比较除外，仅允许统一导出的 router 判定）
    assert.ok(!/dataverseFetch\s*\([^)]*method\s*:\s*['"`](POST|PATCH|PUT|DELETE)['"`]/i.test(text), `${rel} 不得向 Dataverse 发起写请求`);
    assert.ok(!/\b(method)\s*:\s*['"`](POST|PATCH|PUT|DELETE)['"`][\s\S]{0,120}dataverseFetch/i.test(text), `${rel} 不得向 Dataverse 发起写请求`);
    // 不得出现直接调用 fetch 的写方法（toolbox-client 的 dataverseFetch 在 dataverseClient 中显式 GET）
    assert.ok(!/fetch\s*\([\s\S]{0,200}method\s*:\s*['"`](POST|PATCH|PUT|DELETE)['"`]/i.test(text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')), `${rel} 不得直接发起写请求`);
  }
  // dataverseClient 显式只读 GET
  const client = read(path.join(SRC_DIR, 'dataverseClient.js'));
  assert.ok(/dataverseFetch\([^)]*\{[\s\S]*?method:\s*'GET'/.test(client), 'dataverseClient 必须显式使用 method: GET');
  assert.ok(!/['"]POST['"]|['"]PATCH['"]|['"]DELETE['"]/.test(client), 'dataverseClient 不应出现写方法字面量');
  // 不存在清空/删除 trace log 的入口
  const allSrc = files.map(read).join('\n');
  assert.ok(!/plugintracelogs?\([^)]*\)\s*\{[\s\S]{0,40}DELETE/.test(allSrc));
});

test('日志仅记录条数/耗时/错误摘要，不落 exceptiondetails / messageblock 全文', () => {
  const files = [...listFiles(SRC_DIR, ['.js']), path.join(ROOT, 'server.js')];
  for (const file of files) {
    const text = read(file);
    const rel = path.relative(ROOT, file);
    // runlog.event 调用参数中不得直接传 exceptiondetails / messageblock 字段
    const calls = text.match(/runlog\.event\([\s\S]*?\);/g) || [];
    for (const call of calls) {
      assert.ok(!/\b(exceptiondetails|messageblock|stack|exception)\b/i.test(call), `${rel} runlog.event 不得记录异常/消息全文: ${call.slice(0, 80)}`);
    }
  }
  const runlog = read(path.join(SRC_DIR, 'runlog.js'));
  assert.ok(runlog.includes('NEVER writes exceptiondetails / messageblock'));
});

test('前端请求一律使用相对路径，禁止硬编码根路径 /api/...', () => {
  const app = read(path.join(PUBLIC_DIR, 'app.js'));
  assert.ok(app.includes('api/'));
  assert.ok(!/['"`]\/api\//.test(app), 'app.js 不应出现绝对 /api/ 路径');
  assert.ok(!/['"`]\/plugins\//.test(app), 'app.js 不应出现绝对 /plugins/ 路径');
  const html = read(path.join(PUBLIC_DIR, 'index.html'));
  assert.ok(html.includes('/toolbox-embed.js'));
  assert.ok(html.includes('/toolbox-theme.css'));
  // 脚本/样式引用应为相对路径
  assert.ok(html.includes('src="app.js"'));
  assert.ok(html.includes('href="styles.css"'));
});

test('server.js 仅使用 Node 18+ 内置模块（无第三方 require）', () => {
  const files = [...listFiles(SRC_DIR, ['.js']), path.join(ROOT, 'server.js')];
  const builtins = new Set([
    'http', 'https', 'fs', 'path', 'url', 'util', 'node:test', 'node:assert', 'node:assert/strict',
    'node:http', 'node:fs', 'node:path', 'node:url', 'node:util', 'node:tls', 'node:fs', 'node:path',
    'node:child_process', 'node:os', 'crypto', 'node:crypto', 'net', 'node:net', 'stream',
  ]);
  for (const file of files) {
    const text = read(file);
    const rel = path.relative(ROOT, file);
    const requires = text.match(/require\(\s*['"]([^'"]+)['"]\s*\)/g) || [];
    for (const r of requires) {
      const mod = r.match(/require\(\s*['"]([^'"]+)['"]\s*\)/)[1];
      if (mod.startsWith('.')) continue;
      assert.ok(builtins.has(mod) || mod === 'tls', `${rel} 引入了非内置模块: ${mod}`);
    }
  }
});

test('目录交付文件齐全', () => {
  const expected = [
    'plugin.json', 'server.js', 'package.json', 'config.example.json', 'README.md',
    'src/cli.js', 'src/queryBuilder.js', 'src/dataverseClient.js', 'src/offlineImport.js',
    'src/normalizer.js', 'src/cluster.js', 'src/durations.js', 'src/report.js', 'src/redact.js',
    'src/runlog.js', 'src/errors.js', 'src/tls.js', 'src/records.js', 'src/aggregator.js',
    'src/config.js', 'src/templates.js',
    'public/index.html', 'public/styles.css', 'public/app.js',
  ];
  for (const rel of expected) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `缺少文件: ${rel}`);
  }
});
