'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CLI = path.join(__dirname, '..', 'src', 'cli.js');
const FIX = path.join(__dirname, 'fixtures');
const CONFIG = path.join(FIX, 'release-checks.valid.json');
const SNAPSHOT = path.join(FIX, 'snapshot-ready.json');
const MANUAL = path.join(FIX, 'manual-results-all-confirmed.json');

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: path.join(__dirname, '..') });
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'relcheck-'));
}

test('validate 有效配置 -> 退出码 0，不访问环境', () => {
  const r = runCli(['validate', '--config', CONFIG]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /配置校验通过/);
  assert.match(r.stdout, /ContosoClosing/);
  assert.match(r.stdout, /不访问任何外部环境/);
});

test('validate 缺少 --config -> 退出码 3', () => {
  const r = runCli(['validate']);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /MISSING_ARGUMENT/);
});

test('validate 配置不存在 -> 退出码 3', () => {
  const r = runCli(['validate', '--config', path.join(FIX, 'nope.json')]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /CONFIG_NOT_FOUND/);
});

test('validate 未知检查类型 / 重复项 -> 退出码 3 并列出错误', () => {
  const dir = tmpDir();
  const cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  cfg.checks.sqlAudit = { enabled: true, blocking: true };
  cfg.flows.push({ name: 'PE_ClosePeriod' });
  const file = path.join(dir, 'bad.json');
  fs.writeFileSync(file, JSON.stringify(cfg));

  const r = runCli(['validate', '--config', file]);
  assert.equal(r.status, 3);
  assert.match(r.stdout, /UNKNOWN_CHECK_TYPE/);
  assert.match(r.stdout, /DUPLICATE_ITEM/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('run + 全部人工确认 -> 退出码 0（PASS）并生成报告', () => {
  const dir = tmpDir();
  const r = runCli([
    'run',
    '--config', CONFIG,
    '--snapshot', SNAPSHOT,
    '--manual-results', MANUAL,
    '--output-dir', dir,
  ]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /结论: PASS/);

  const html = fs.readdirSync(dir).filter((f) => f.endsWith('.html'));
  const json = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.ok(html.length >= 1);
  assert.ok(json.length >= 1);
  assert.ok(fs.existsSync(path.join(dir, 'latest.html')));

  const htmlText = fs.readFileSync(path.join(dir, html[0]), 'utf8');
  assert.match(htmlText, /通过 PASS/);
  assert.equal(htmlText.includes('https://api.example.com'), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('run 未确认人工事项 -> 退出码 2（PENDING）', () => {
  const dir = tmpDir();
  const r = runCli(['run', '--config', CONFIG, '--snapshot', SNAPSHOT, '--output-dir', dir]);
  assert.equal(r.status, 2, r.stderr + r.stdout);
  assert.match(r.stdout, /结论: PENDING/);
  assert.match(r.stdout, /待确认/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('run Flow 未启用 -> 退出码 1（FAIL）', () => {
  const dir = tmpDir();
  const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
  snapshot.flows[0].state = 'Stopped';
  const snapFile = path.join(dir, 'snapshot-broken.json');
  fs.writeFileSync(snapFile, JSON.stringify(snapshot));

  const r = runCli([
    'run', '--config', CONFIG, '--snapshot', snapFile,
    '--manual-results', MANUAL,
    '--output-dir', path.join(dir, 'report'),
  ]);
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.match(r.stdout, /结论: FAIL/);
  assert.match(r.stdout, /\[阻断\]/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('run 快照不存在 -> 退出码 4（运行期错误）', () => {
  const dir = tmpDir();
  const r = runCli(['run', '--config', CONFIG, '--snapshot', path.join(dir, 'missing.json'), '--output-dir', dir]);
  assert.equal(r.status, 4);
  assert.match(r.stderr, /SNAPSHOT_NOT_FOUND/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('run 未提供快照且未启用 MCP -> PENDING，环境项为 NOT_CHECKED', () => {
  const dir = tmpDir();
  const cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  delete cfg.target.snapshot;
  cfg.output = { dir };
  cfg.testEvidence[0].path = path.join(FIX, 'evidence', 'uat-report.md');
  const cfgFile = path.join(dir, 'no-snapshot.json');
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));

  const r = runCli(['run', '--config', cfgFile, '--output-dir', dir]);
  assert.equal(r.status, 2, r.stderr + r.stdout);
  assert.match(r.stdout, /NOT_CHECKED/);
  assert.match(r.stdout, /未提供环境快照/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('run 配置无效时不访问环境，退出码 3', () => {
  const dir = tmpDir();
  const cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  delete cfg.solution.uniqueName;
  const cfgFile = path.join(dir, 'bad.json');
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  const r = runCli(['run', '--config', cfgFile, '--snapshot', SNAPSHOT, '--output-dir', dir]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /未访问环境/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('manual --list 列出现有人工事项', () => {
  const r = runCli(['manual', '--config', CONFIG, '--list']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /export-managed/);
  assert.match(r.stdout, /backup/);
  assert.match(r.stdout, /待确认/);
});

test('manual 记录确认写入独立结果文件，不改发布配置', () => {
  const dir = tmpDir();
  const cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  cfg.output = { dir };
  const cfgFile = path.join(dir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  const before = fs.readFileSync(cfgFile, 'utf8');

  const r = runCli(['manual', '--config', cfgFile, '--item', 'backup', '--by', 'zdh', '--note', 'BK-1', '--output-dir', dir]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /已记录人工结论/);

  const manualFile = path.join(dir, 'manual-results.json');
  assert.ok(fs.existsSync(manualFile));
  const saved = JSON.parse(fs.readFileSync(manualFile, 'utf8'));
  assert.equal(saved.items.backup.confirmed, true);
  assert.equal(saved.items.backup.confirmedBy, 'zdh');

  assert.equal(fs.readFileSync(cfgFile, 'utf8'), before, '不得修改发布配置');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('manual 未知 id -> 退出码 3 并列出可用 id', () => {
  const r = runCli(['manual', '--config', CONFIG, '--item', 'nope', '--by', 'x']);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /UNKNOWN_MANUAL_ITEM/);
  assert.match(r.stderr, /backup/);
});

test('中文 + 带空格路径可用于配置、快照与输出目录', () => {
  const dir = tmpDir();
  const cn = path.join(dir, '发布 检查');
  fs.mkdirSync(cn);
  const cfgFile = path.join(cn, '发布 配置.json');
  const snapFile = path.join(cn, 'UAT 快照.json');
  const evidenceDir = path.join(cn, 'evidence');
  fs.mkdirSync(evidenceDir);
  fs.copyFileSync(path.join(FIX, 'evidence', 'uat-report.md'), path.join(evidenceDir, 'uat-report.md'));

  const cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  cfg.output = { dir: path.join(cn, '报告 输出') };
  cfg.testEvidence[0].path = './evidence/uat-report.md';
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  fs.copyFileSync(SNAPSHOT, snapFile);

  const r = runCli(['run', '--config', cfgFile, '--snapshot', snapFile, '--manual-results', MANUAL]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(fs.existsSync(path.join(cn, '报告 输出', 'latest.html')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('--json 输出可解析的 JSON 报告', () => {
  const dir = tmpDir();
  const r = runCli([
    'run', '--config', CONFIG, '--snapshot', SNAPSHOT,
    '--manual-results', MANUAL, '--output-dir', dir, '--json',
  ]);
  assert.equal(r.status, 0, r.stderr);
  const doc = JSON.parse(r.stdout);
  assert.equal(doc.summary.verdict, 'PASS');
  assert.ok(Array.isArray(doc.results));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('--help 说明退出码与命令', () => {
  const r = runCli(['--help']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /退出码/);
  assert.match(r.stdout, /validate/);
  assert.match(r.stdout, /run/);
  assert.match(r.stdout, /serve/);
  assert.match(r.stdout, /manual/);
});
