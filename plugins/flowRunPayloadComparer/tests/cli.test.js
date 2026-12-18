'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CLI = path.join(__dirname, '..', 'src', 'cli.js');
const FIX = path.join(__dirname, 'fixtures');

function runCli(args, opts = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    cwd: opts.cwd || path.join(__dirname, '..'),
  });
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'flowdiff-'));
}

test('compare 正常结束，有差异也是退出码 0', () => {
  const r = runCli(['compare', '--base', path.join(FIX, 'standard-base.json'), '--target', path.join(FIX, 'standard-target.json')]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /差异: 新增 \d+ \/ 缺失 \d+ \/ 变化 \d+/);
  assert.match(r.stdout, /Action: 配对 3/);
  assert.match(r.stdout, /退出码 0/);
});

test('compare 输出 HTML 与 JSON 报告文件', () => {
  const dir = tmpDir();
  const html = path.join(dir, 'diff.html');
  const json = path.join(dir, 'diff.json');
  const r = runCli([
    'compare',
    '--base', path.join(FIX, 'standard-base.json'),
    '--target', path.join(FIX, 'standard-target.json'),
    '--output', html,
    '--json-output', json,
  ]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(html));
  assert.ok(fs.existsSync(json));
  const htmlText = fs.readFileSync(html, 'utf8');
  const jsonText = JSON.parse(fs.readFileSync(json, 'utf8'));
  assert.match(htmlText, /Flow 运行对比报告/);
  assert.equal(htmlText.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  assert.equal(jsonText.tool, 'flow-run-payload-comparer');
  assert.ok(jsonText.differences.length > 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('中文 + 带空格路径可用于输入与输出', () => {
  const dir = tmpDir();
  const cnDir = path.join(dir, '对比 报告');
  fs.mkdirSync(cnDir);
  const base = path.join(cnDir, '基准 运行.json');
  const target = path.join(cnDir, '目标 运行.json');
  fs.copyFileSync(path.join(FIX, 'standard-base.json'), base);
  fs.copyFileSync(path.join(FIX, 'standard-target.json'), target);
  const out = path.join(cnDir, '差异 报告.html');

  const r = runCli(['compare', '--base', base, '--target', target, '--output', out]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(out));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('--action 只比较指定 Action', () => {
  const r = runCli([
    'compare',
    '--base', path.join(FIX, 'standard-base.json'),
    '--target', path.join(FIX, 'standard-target.json'),
    '--action', 'List_rows',
  ]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Action: 配对 1/);
});

test('--no-ignore-rules 把忽略项重新计入', () => {
  const withRules = runCli([
    'compare',
    '--base', path.join(FIX, 'standard-base.json'),
    '--target', path.join(FIX, 'standard-target.json'),
    '--quiet',
  ]);
  const without = runCli([
    'compare',
    '--base', path.join(FIX, 'standard-base.json'),
    '--target', path.join(FIX, 'standard-target.json'),
    '--no-ignore-rules',
    '--quiet',
  ]);
  assert.match(withRules.stdout, /ignored [1-9]/);
  assert.match(without.stdout, /ignored 0/);
});

test('缺少 --base 是参数错误（退出码 3）', () => {
  const r = runCli(['compare', '--target', path.join(FIX, 'standard-target.json')]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /MISSING_ARGUMENT/);
});

test('输入文件不存在返回退出码 1 且说明原因', () => {
  const r = runCli(['compare', '--base', path.join(FIX, 'nope.json'), '--target', path.join(FIX, 'standard-target.json')]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /FILE_NOT_FOUND/);
  assert.match(r.stderr, /提示/);
});

test('非法 JSON 返回退出码 1', () => {
  const r = runCli(['compare', '--base', path.join(FIX, 'invalid-json.json'), '--target', path.join(FIX, 'standard-target.json')]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /INVALID_JSON/);
});

test('多运行导出未指定 Run ID 返回退出码 1 并列出可选值', () => {
  const r = runCli(['compare', '--base', path.join(FIX, 'export-multi-run.json'), '--target', path.join(FIX, 'standard-target.json')]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /AMBIGUOUS_RUN/);
  assert.match(r.stderr, /0858400000000000101/);
});

test('多运行导出指定 Run ID 后可以比较', () => {
  const r = runCli([
    'compare',
    '--base', path.join(FIX, 'export-multi-run.json'),
    '--base-run-id', '0858400000000000101',
    '--target', path.join(FIX, 'export-multi-run.json'),
    '--target-run-id', '0858400000000000102',
  ]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /flow-trigger-export/);
});

test('输出路径不可写返回退出码 2', () => {
  const dir = tmpDir();
  const blocker = path.join(dir, 'blocker');
  fs.writeFileSync(blocker, 'x');
  const out = path.join(blocker, 'diff.html'); // blocker 是文件，不能当目录
  const r = runCli([
    'compare',
    '--base', path.join(FIX, 'standard-base.json'),
    '--target', path.join(FIX, 'standard-target.json'),
    '--output', out,
  ]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /OUTPUT_WRITE_FAILED/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('--help 退出码 0 且说明输入格式与退出码', () => {
  const r = runCli(['--help']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /退出码/);
  assert.match(r.stdout, /标准 Run Snapshot/);
  assert.match(r.stdout, /compare/);
  assert.match(r.stdout, /serve/);
});

test('--version 输出版本', () => {
  const r = runCli(['--version']);
  assert.equal(r.status, 0);
  assert.match(r.stdout.trim(), /^\d+\.\d+\.\d+$/);
});
