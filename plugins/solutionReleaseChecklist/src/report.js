'use strict';

/**
 * report.js
 * 自包含 HTML 报告 + JSON 报告。
 *
 * HTML 不引用任何外部资源（无 CDN、无字体、无图片），可直接作为发布附件存档。
 */

const { redactDeep } = require('./redact');
const { CATEGORY_LABELS, SOURCE_LABELS } = require('./checks/result');

const VERDICT_META = {
  PASS: { label: '通过 PASS', cls: 'pass', text: '所有阻断检查项均通过。' },
  FAIL: { label: '失败 FAIL', cls: 'fail', text: '存在阻断性失败，不得发布。' },
  PENDING: { label: '待确认 PENDING', cls: 'pending', text: '没有阻断失败，但仍有必填人工事项或未检查项。' },
};

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

function safeLink(link) {
  if (typeof link !== 'string') return null;
  try {
    const url = new URL(link);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

function statusClass(status) {
  return `st-${String(status || '').toLowerCase().replace('_', '-')}`;
}

/** 表格里用紧凑本地时间（完整 ISO 放 title），避免窄列溢出。 */
function formatTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** JSON report (redacted). Use this for machines; HTML for humans. */
function buildJsonReport(doc, opts = {}) {
  const redacted = redactDeep(doc, {
    enabled: opts.redaction === false ? false : true,
    extraKeys: opts.extraKeys || [],
  });
  return {
    ...redacted,
    generatedAt: doc.generatedAt,
    tool: doc.tool,
    version: doc.version,
  };
}

function renderResultsTable(results) {
  return results
    .map((r) => {
      const link = safeLink(r.link);
      return `<tr data-category="${escapeHtml(r.category)}" data-status="${escapeHtml(r.status)}" data-blocking="${r.blocking ? '1' : '0'}">
        <td><span class="badge ${statusClass(r.status)}">${escapeHtml(r.status)}</span></td>
        <td>${r.blocking ? '<span class="blocking-yes">阻断</span>' : '<span class="blocking-no">非阻断</span>'}</td>
        <td>${escapeHtml(CATEGORY_LABELS[r.category] || r.category)}</td>
        <td class="title-cell"><b>${escapeHtml(r.title)}</b><div class="rid">${escapeHtml(r.id)}</div></td>
        <td class="msg-cell">${escapeHtml(r.message)}</td>
        <td class="evidence">${escapeHtml(r.evidenceSummary)}</td>
        <td class="src" title="${escapeHtml(r.source)}">${escapeHtml(SOURCE_LABELS[r.source] || r.source)}</td>
        <td class="time" title="${escapeHtml(r.checkedAt)}">${escapeHtml(formatTime(r.checkedAt))}</td>
        <td title="${escapeHtml(r.error || '')}">${link ? `<a href="${escapeHtml(link)}" target="_blank" rel="noreferrer">打开</a>` : '<span class="muted">—</span>'}${r.error ? `<div class="err" title="${escapeHtml(r.error)}">${escapeHtml(r.error)}</div>` : ''}</td>
      </tr>`;
    })
    .join('\n');
}

function buildHtmlReport(doc, opts = {}) {
  const safeDoc = redactDeep(doc, {
    enabled: opts.redaction === false ? false : true,
    extraKeys: opts.extraKeys || [],
  });
  const verdict = safeDoc.summary.verdict;
  const meta = VERDICT_META[verdict] || VERDICT_META.PENDING;
  const counts = safeDoc.summary.counts;
  const ds = safeDoc.dataSource || {};
  const env = (safeDoc.target && safeDoc.target.environment) || {};
  const solution = safeDoc.solution || {};

  const warnings = (safeDoc.validation && safeDoc.validation.warnings) || [];

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>解决方案发布检查 · ${escapeHtml(verdict)}</title>
<style>
  :root {
    --bg: #f5f6f8; --panel: #fff; --line: #dfe3e8; --text: #1f2328; --muted: #5c6670;
    --pass: #0b7a3b; --pass-bg: #e8f6ee;
    --fail: #b3261e; --fail-bg: #fdecea;
    --warn: #8a5300; --warn-bg: #fff5e5;
    --manual: #0b5cad; --manual-bg: #e8f0fa;
    --nc: #5b4b8a; --nc-bg: #f1eefb;
  }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 22px 28px 56px; background: var(--bg); color: var(--text);
         font: 14px/1.55 "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; }
  h1 { font-size: 21px; margin: 0 0 3px; }
  h2 { font-size: 15px; margin: 26px 0 10px; }
  .sub { color: var(--muted); font-size: 12.5px; }
  .verdict { display: flex; gap: 18px; align-items: center; margin-top: 16px; padding: 16px 20px;
             border-radius: 12px; border: 1px solid var(--line); background: var(--panel); }
  .verdict .label { font-size: 22px; font-weight: 700; white-space: nowrap; }
  .verdict.pass .label { color: var(--pass); }
  .verdict.fail .label { color: var(--fail); }
  .verdict.pending .label { color: var(--warn); }
  .verdict .why { font-size: 13px; color: var(--muted); }
  .verdict.pass { border-left: 6px solid var(--pass); }
  .verdict.fail { border-left: 6px solid var(--fail); }
  .verdict.pending { border-left: 6px solid #d9a300; }
  .counts { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 14px; }
  .count { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 8px 14px; min-width: 92px; }
  .count b { display: block; font-size: 19px; line-height: 1.2; }
  .count span { font-size: 11.5px; color: var(--muted); }
  .count.pass b { color: var(--pass); } .count.fail b { color: var(--fail); }
  .count.warn b { color: var(--warn); } .count.manual b { color: var(--manual); }
  .count.nc b { color: var(--nc); }
  .cards { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 14px; }
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 13px 16px; }
  .card h3 { font-size: 12px; color: var(--muted); margin: 0 0 8px; text-transform: uppercase; letter-spacing: .04em; }
  .kv { display: grid; grid-template-columns: 108px 1fr; gap: 3px 10px; font-size: 13px; margin: 0; }
  .kv dt { color: var(--muted); } .kv dd { margin: 0; word-break: break-all; }
  .filters { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin: 10px 0; font-size: 12.5px; color: var(--muted); }
  select, input[type=search] { font: inherit; font-size: 12.5px; padding: 4px 8px; border: 1px solid var(--line); border-radius: 6px; background: #fff; }
  table { width: 100%; border-collapse: collapse; background: var(--panel); font-size: 12.5px; table-layout: fixed; }
  .table-wrap { overflow-x: auto; }
  th, td { border-bottom: 1px solid var(--line); padding: 7px 9px; text-align: left; vertical-align: top; }
  th { background: #eef1f4; font-weight: 600; position: sticky; top: 0; }
  .badge { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; white-space: nowrap; }
  .st-pass { background: var(--pass-bg); color: var(--pass); }
  .st-fail { background: var(--fail-bg); color: var(--fail); }
  .st-warn { background: var(--warn-bg); color: var(--warn); }
  .st-manual { background: var(--manual-bg); color: var(--manual); }
  .st-not-checked { background: var(--nc-bg); color: var(--nc); }
  .blocking-yes { color: var(--fail); font-weight: 600; }
  .blocking-no { color: var(--muted); }
  .rid { color: var(--muted); font-size: 11px; font-family: ui-monospace, Consolas, monospace; }
  .title-cell { min-width: 200px; }
  .msg-cell { min-width: 220px; word-break: break-word; }
  .evidence { color: #33383d; min-width: 300px; max-width: 460px; word-break: break-word; }
  .src, .time { color: var(--muted); font-size: 11.5px; white-space: nowrap; }
  .err { color: var(--fail); font-size: 11px; font-family: ui-monospace, Consolas, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .muted { color: var(--muted); }
  .warnbox { border-left: 3px solid #d9a300; background: #fffaf0; padding: 7px 12px; margin: 6px 0; font-size: 12.5px; }
  .rules { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 12px 16px; font-size: 13px; }
  .rules ul { margin: 6px 0 0; padding-left: 18px; }
  footer { margin-top: 26px; color: var(--muted); font-size: 12px; }
  @media (max-width: 1000px) { .cards { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<header>
  <h1>解决方案发布检查报告</h1>
  <div class="sub">生成时间 ${escapeHtml(safeDoc.generatedAt)} · ${escapeHtml(safeDoc.tool)} v${escapeHtml(safeDoc.version)} · 只读检查，未对任何环境执行写操作</div>
</header>

<div class="verdict ${meta.cls}">
  <div class="label">${escapeHtml(meta.label)}</div>
  <div class="why">
    <div>${escapeHtml(meta.text)}</div>
    <div style="margin-top:4px">${escapeHtml(safeDoc.summary.explanation)}</div>
  </div>
</div>

<div class="counts">
  <div class="count pass"><b>${counts.PASS}</b><span>PASS</span></div>
  <div class="count fail"><b>${counts.FAIL}</b><span>FAIL</span></div>
  <div class="count warn"><b>${counts.WARN}</b><span>WARN</span></div>
  <div class="count manual"><b>${counts.MANUAL}</b><span>MANUAL</span></div>
  <div class="count nc"><b>${counts.NOT_CHECKED}</b><span>NOT_CHECKED</span></div>
</div>

<div class="cards">
  <div class="card">
    <h3>发布对象</h3>
    <dl class="kv">
      <dt>解决方案</dt><dd>${escapeHtml(solution.displayName || '')} (${escapeHtml(solution.uniqueName || '')})</dd>
      <dt>版本</dt><dd>${escapeHtml(solution.version || '未指定')}</dd>
      <dt>目标环境</dt><dd>${escapeHtml(env.name || env.id || '')}</dd>
      <dt>环境地址</dt><dd>${escapeHtml(env.url || '未提供')}</dd>
      <dt>发布配置</dt><dd>${escapeHtml(safeDoc.configPath || '')}</dd>
    </dl>
  </div>
  <div class="card">
    <h3>数据来源</h3>
    <dl class="kv">
      <dt>来源类型</dt><dd>${escapeHtml(ds.label || '')} (${escapeHtml(ds.kind || '')})</dd>
      <dt>快照路径</dt><dd>${escapeHtml(ds.path || '—')}</dd>
      <dt>快照时间</dt><dd>${escapeHtml(ds.capturedAt || '未提供')}</dd>
      <dt>能力说明</dt><dd>${escapeHtml((ds.capability && ds.capability.note) || '—')}</dd>
      <dt>人工确认</dt><dd>${safeDoc.manual.confirmed} / ${safeDoc.manual.total} 已确认，${safeDoc.manual.pending} 待确认</dd>
    </dl>
  </div>
</div>

<h2>结论计算依据</h2>
<div class="rules">
  <b>规则</b>
  <ul>
    <li>任一阻断项为 FAIL → 总体 FAIL。</li>
    <li>无阻断失败，但存在必填 MANUAL、阻断项 NOT_CHECKED 或阻断项 WARN → 总体 PENDING。</li>
    <li>所有阻断项通过 → 总体 PASS。</li>
    <li>非阻断 FAIL / WARN 单独统计，不作为通过依据，也不会掩盖失败。</li>
  </ul>
  <div style="margin-top:8px" class="sub">本次计算结果：${escapeHtml(safeDoc.summary.explanation)}</div>
</div>

<h2>检查结果（${safeDoc.results.length} 项）</h2>
<div class="filters">
  <label>类别 <select id="f-category"><option value="">全部</option>${Object.entries(CATEGORY_LABELS)
    .map(([k, v]) => `<option value="${escapeHtml(k)}">${escapeHtml(v)}</option>`)
    .join('')}</select></label>
  <label>状态 <select id="f-status"><option value="">全部</option>
    <option>PASS</option><option>WARN</option><option>FAIL</option><option>MANUAL</option><option>NOT_CHECKED</option>
  </select></label>
  <label>阻断性 <select id="f-blocking"><option value="">全部</option><option value="1">仅阻断</option><option value="0">仅非阻断</option></select></label>
  <label>搜索 <input type="search" id="f-search" placeholder="标题 / 证据 / 错误码"></label>
  <span id="f-count"></span>
</div>
<div class="table-wrap">
<table id="results">
  <colgroup>
    <col style="width:8%"><col style="width:5%"><col style="width:8%"><col style="width:15%">
    <col style="width:18%"><col style="width:24%"><col style="width:6%"><col style="width:9%"><col style="width:7%">
  </colgroup>
  <thead><tr>
    <th>状态</th><th>阻断</th><th>类别</th>
    <th>检查项</th><th>说明</th><th>证据摘要</th><th>来源</th><th>检查时间</th><th>链接/错误</th>
  </tr></thead>
  <tbody>
${renderResultsTable(safeDoc.results)}
  </tbody>
</table>
</div>

${
  warnings.length
    ? `<h2>配置提示（${warnings.length}）</h2>${warnings
        .map((w) => `<div class="warnbox"><b>${escapeHtml(w.code)}</b> · ${escapeHtml(w.path)}：${escapeHtml(w.message)}</div>`)
        .join('')}`
    : ''
}

<footer>
  本报告由 solutionReleaseChecklist 生成。工具全程只读：不激活 Flow、不绑定连接、不修改环境变量、不导入解决方案、不修复依赖。<br>
  环境变量值不会出现在报告中（仅"已配置/未配置"）。人工事项只有在结论文件中被显式确认后才计为通过。
</footer>

<script>
(function () {
  var rows = Array.prototype.slice.call(document.querySelectorAll('#results tbody tr'));
  var fCategory = document.getElementById('f-category');
  var fStatus = document.getElementById('f-status');
  var fBlocking = document.getElementById('f-blocking');
  var fSearch = document.getElementById('f-search');
  var fCount = document.getElementById('f-count');

  function apply() {
    var cat = fCategory.value, st = fStatus.value, bl = fBlocking.value;
    var q = (fSearch.value || '').toLowerCase();
    var shown = 0;
    rows.forEach(function (row) {
      var ok = true;
      if (cat && row.dataset.category !== cat) ok = false;
      if (st && row.dataset.status !== st) ok = false;
      if (bl && row.dataset.blocking !== bl) ok = false;
      if (q && row.textContent.toLowerCase().indexOf(q) === -1) ok = false;
      row.style.display = ok ? '' : 'none';
      if (ok) shown++;
    });
    fCount.textContent = '显示 ' + shown + ' / ' + rows.length;
  }

  [fCategory, fStatus, fBlocking].forEach(function (el) { el.addEventListener('change', apply); });
  fSearch.addEventListener('input', apply);
  apply();
})();
</script>
</body>
</html>`;
}

module.exports = { buildHtmlReport, buildJsonReport, escapeHtml };
