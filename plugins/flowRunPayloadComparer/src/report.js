'use strict';

/**
 * report.js
 * Self-contained HTML report + machine readable JSON summary.
 *
 * The HTML file must open from disk with no network at all: no CDN, no web
 * font, no remote image. Everything is inline CSS and one tiny inline script
 * for the copy buttons.
 */

const pkg = require('../package.json');
const { STATUS } = require('./jsonDiff');

const MAX_VALUE_CHARS = 400;

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

/** Format a JSON value for display, truncating long content and flagging it. */
function formatValue(value, opts = {}) {
  const maxLen = Number.isFinite(opts.maxLen) ? opts.maxLen : MAX_VALUE_CHARS;
  if (value === undefined) return { text: '（字段不存在）', truncated: false };
  let text;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (text === undefined) text = String(value);
  if (text.length > maxLen) {
    return { text: `${text.slice(0, maxLen)}…`, truncated: true, fullLength: text.length };
  }
  return { text, truncated: false };
}

function statusClass(status) {
  return `st-${String(status || 'UNKNOWN').toLowerCase()}`;
}

/**
 * Flatten a comparison result into one row per differing field.
 * @returns {Array<object>}
 */
function collectRows(result, opts = {}) {
  const includeUnchanged = opts.includeUnchanged === true;
  const rows = [];

  const walk = (node, meta) => {
    if (!node) return;
    if (node.status === STATUS.IGNORED) {
      rows.push({
        ...meta,
        path: node.path,
        status: node.status,
        baseType: node.baseType,
        targetType: node.targetType,
        baseValue: node.baseValue,
        targetValue: node.targetValue,
        ignoredBy: node.ignoredBy,
        ignoredLeafCount: node.ignoredLeafCount,
      });
      return;
    }
    if (node.children && node.children.length) {
      if (includeUnchanged || node.status !== STATUS.UNCHANGED) {
        for (const child of node.children) walk(child, meta);
      }
      return;
    }
    if (includeUnchanged || node.status !== STATUS.UNCHANGED) {
      rows.push({
        ...meta,
        path: node.path,
        status: node.status,
        baseType: node.baseType,
        targetType: node.targetType,
        baseValue: node.baseValue,
        targetValue: node.targetValue,
        ignoredBy: null,
        ignoredLeafCount: 0,
      });
    }
  };

  walk(result.trigger.inputs, { scope: 'trigger', action: null, occurrence: null, section: 'inputs' });
  walk(result.trigger.outputs, { scope: 'trigger', action: null, occurrence: null, section: 'outputs' });
  for (const entry of result.actions.matched) {
    const meta = { scope: 'action', action: entry.name, occurrence: entry.occurrence };
    walk(entry.inputs, { ...meta, section: 'inputs' });
    walk(entry.outputs, { ...meta, section: 'outputs' });
  }
  return rows;
}

/** Machine readable summary (small, diff-oriented, redacted already). */
function buildJsonSummary(result) {
  const rows = collectRows(result);
  return {
    tool: result.tool,
    version: result.version,
    generatedAt: result.generatedAt,
    base: result.base && {
      label: result.base.label,
      path: result.base.path,
      format: result.base.format,
      runId: result.base.runId,
      status: result.base.status,
      startTime: result.base.startTime,
      flowId: result.base.flowId,
      environmentId: result.base.environmentId,
      portalLink: result.base.portalLink,
    },
    target: result.target && {
      label: result.target.label,
      path: result.target.path,
      format: result.target.format,
      runId: result.target.runId,
      status: result.target.status,
      startTime: result.target.startTime,
      flowId: result.target.flowId,
      environmentId: result.target.environmentId,
      portalLink: result.target.portalLink,
    },
    stats: result.stats,
    options: result.options,
    ignoreRules: result.ignoreRules,
    warnings: result.warnings,
    alignment: {
      warnings: result.actions.warnings,
      renameCandidates: result.actions.renameCandidates,
      baseOnly: result.actions.baseOnly.map((a) => ({ name: a.name, occurrence: a.occurrence, index: a.index })),
      targetOnly: result.actions.targetOnly.map((a) => ({ name: a.name, occurrence: a.occurrence, index: a.index })),
      matched: result.actions.matched.map((a) => ({
        name: a.name,
        occurrence: a.occurrence,
        baseIndex: a.baseIndex,
        targetIndex: a.targetIndex,
        baseType: a.baseType || null,
        targetType: a.targetType || null,
        baseStatus: a.baseStatus,
        targetStatus: a.targetStatus,
        alignmentWarnings: a.alignmentWarnings || [],
        stats: a.stats,
      })),
    },
    differences: rows.map((r) => ({
      scope: r.scope,
      action: r.action,
      occurrence: r.occurrence,
      section: r.section,
      path: r.path,
      status: r.status,
      baseType: r.baseType,
      targetType: r.targetType,
      baseValue: r.baseValue === undefined ? null : r.baseValue,
      targetValue: r.targetValue === undefined ? null : r.targetValue,
      basePresent: r.baseType !== 'absent',
      targetPresent: r.targetType !== 'absent',
      ignoredBy: r.ignoredBy,
      ignoredLeafCount: r.ignoredLeafCount || 0,
    })),
    limits: result.limits,
  };
}

function renderValueCell(value, type) {
  if (type === 'absent') return '<span class="absent">（字段不存在）</span>';
  const { text, truncated, fullLength } = formatValue(value);
  if (value === null) return '<span class="nullv">null</span>';
  if (truncated) {
    let rawText;
    try {
      rawText = typeof value === 'string' ? value : JSON.stringify(value);
    } catch {
      rawText = String(value);
    }
    const maxTitle = 2000;
    const tooltip = rawText.length > maxTitle
      ? `${rawText.slice(0, maxTitle)}…（共 ${rawText.length} 字符）`
      : rawText;
    return `<span class="trunc" title="${escapeHtml(tooltip)}">${escapeHtml(text)}</span><span class="truncnote">已截断 ${fullLength} 字符</span>`;
  }
  return `<code>${escapeHtml(text)}</code>`;
}

function htmlHead(title) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root {
    --bg: #f6f7f9;
    --panel: #ffffff;
    --line: #dfe3e8;
    --text: #1f2328;
    --muted: #5c6670;
    --added: #0b7a3b;
    --added-bg: #e8f6ee;
    --removed: #b3261e;
    --removed-bg: #fdecea;
    --changed: #8a5300;
    --changed-bg: #fff5e5;
    --unchanged: #5c6670;
    --ignored: #5b4b8a;
    --ignored-bg: #f1eefb;
    --accent: #0b5cad;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 24px 32px 64px;
    background: var(--bg); color: var(--text);
    font: 14px/1.55 "Segoe UI", "Microsoft YaHei", system-ui, sans-serif;
  }
  h1 { font-size: 22px; margin: 0 0 4px; }
  h2 { font-size: 16px; margin: 28px 0 10px; }
  h3 { font-size: 14px; margin: 0; }
  a { color: var(--accent); }
  .sub { color: var(--muted); font-size: 12.5px; }
  .panel { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 16px 18px; margin-top: 12px; }
  .cards { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 14px; }
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; }
  .card h3 { font-size: 13px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: .04em; }
  .kv { display: grid; grid-template-columns: 132px 1fr; gap: 4px 10px; margin-top: 8px; font-size: 13px; }
  .kv dt { color: var(--muted); }
  .kv dd { margin: 0; word-break: break-all; }
  .stats { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
  .stat { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 10px 14px; min-width: 104px; }
  .stat b { display: block; font-size: 20px; line-height: 1.2; }
  .stat span { color: var(--muted); font-size: 12px; }
  table { width: 100%; border-collapse: collapse; background: var(--panel); font-size: 13px; }
  th, td { border-bottom: 1px solid var(--line); padding: 7px 9px; text-align: left; vertical-align: top; }
  th { background: #eef1f4; font-weight: 600; position: sticky; top: 0; }
  td.path { font-family: ui-monospace, Consolas, "Courier New", monospace; font-size: 12.5px; word-break: break-all; min-width: 260px; }
  code { font-family: ui-monospace, Consolas, "Courier New", monospace; font-size: 12.5px; word-break: break-all; white-space: pre-wrap; }
  .badge { display: inline-block; padding: 1px 7px; border-radius: 999px; font-size: 11.5px; font-weight: 600; border: 1px solid transparent; }
  .st-added { background: var(--added-bg); color: var(--added); border-color: #b7e0c6; }
  .st-removed { background: var(--removed-bg); color: var(--removed); border-color: #f3c2bd; }
  .st-changed { background: var(--changed-bg); color: var(--changed); border-color: #f0d5a8; }
  .st-unchanged { color: var(--unchanged); }
  .st-ignored { background: var(--ignored-bg); color: var(--ignored); border-color: #d5ccef; }
  .absent { color: var(--muted); font-style: italic; }
  .nullv { color: var(--muted); font-family: ui-monospace, Consolas, monospace; }
  .truncnote { display: block; color: var(--muted); font-size: 11px; margin-top: 2px; }
  .ignore-meta { display: block; color: var(--ignored); font-size: 11px; margin-top: 2px; word-break: break-all; }
  .warn { border-left: 3px solid #d9a300; background: #fffaf0; padding: 8px 12px; margin: 6px 0; font-size: 13px; }
  .warn.info { border-left-color: #6b8fbf; background: #f4f8fd; }
  .warn.err { border-left-color: var(--removed); background: #fdf1f0; }
  details { margin-top: 10px; }
  summary { cursor: pointer; padding: 6px 0; font-weight: 600; }
  .empty { color: var(--muted); font-style: italic; padding: 10px 0; }
  .toolbar { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
  button { font: inherit; padding: 4px 10px; border-radius: 6px; border: 1px solid var(--line); background: #fff; cursor: pointer; }
  button:hover { border-color: #b9c2cc; }
  footer { margin-top: 28px; color: var(--muted); font-size: 12px; }
  @media print { body { background: #fff; padding: 0; } }
</style>
</head>
<body>`;
}

function renderWarnings(warnings) {
  if (!warnings || !warnings.length) return '<div class="empty">没有解析或引擎警告（Action 对齐警告见下一节）。</div>';
  return warnings
    .map((w) => {
      const cls = w.level === 'info' ? 'warn info' : w.level === 'error' ? 'warn err' : 'warn';
      const side = w.side ? `（${w.side === 'base' ? '基准' : '目标'}）` : '';
      return `<div class="${cls}"><b>${escapeHtml(w.code || 'WARNING')}</b>${escapeHtml(side)}：${escapeHtml(w.message)}</div>`;
    })
    .join('\n');
}

function renderIgnoreRules(rules) {
  if (!rules || !rules.length) return '<div class="empty">未配置忽略规则。</div>';
  const rows = rules
    .map(
      (r) => `<tr>
        <td>${escapeHtml(r.id)}</td>
        <td class="path">${escapeHtml(r.pattern)}</td>
        <td>${r.enabled ? '启用' : '关闭'}</td>
        <td>${r.matched}</td>
        <td>${escapeHtml(r.note || '')}</td>
      </tr>`
    )
    .join('\n');
  return `<table><thead><tr><th>规则</th><th>路径模式</th><th>状态</th><th>忽略的差异</th><th>说明</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function renderRows(rows) {
  if (!rows.length) return '<div class="empty">没有差异。</div>';
  const body = rows
    .map(
      (r) => {
        const ignoreInfo = r.status === STATUS.IGNORED && r.ignoredBy
          ? `<span class="ignore-meta" title="${escapeHtml(r.ignoredBy.pattern || '')}">规则: ${escapeHtml(r.ignoredBy.id || r.ignoredBy.pattern)}${r.ignoredLeafCount > 1 ? ` (${r.ignoredLeafCount} 项)` : ''}</span>`
          : '';
        return `<tr>
      <td class="path">${escapeHtml(r.path)}</td>
      <td><span class="badge ${statusClass(r.status)}">${escapeHtml(r.status)}</span>${ignoreInfo}</td>
      <td>${renderValueCell(r.baseValue, r.baseType)}</td>
      <td>${renderValueCell(r.targetValue, r.targetType)}</td>
      <td>${escapeHtml(r.baseType)} → ${escapeHtml(r.targetType)}</td>
    </tr>`;
      }
    )
    .join('\n');
  return `<table>
    <thead><tr><th style="width:34%">字段路径</th><th style="width:120px">差异</th><th>基准值</th><th>目标值</th><th style="width:150px">类型</th></tr></thead>
    <tbody>${body}</tbody>
  </table>`;
}

function actionRowsFor(rows) {
  return rows.filter((r) => r.scope === 'action');
}

/**
 * Build the standalone HTML report.
 * @param {object} result comparison result
 */
function buildHtmlReport(result) {
  const rows = collectRows(result);
  const triggerRows = rows.filter((r) => r.scope === 'trigger');
  const actionRows = actionRowsFor(rows);
  const base = result.base || {};
  const target = result.target || {};
  const stats = result.stats;

  const actionSections = result.actions.matched
    .map((entry) => {
      const entryRows = actionRows.filter((r) => r.action === entry.name && r.occurrence === entry.occurrence);
      const s = entry.stats;
      const changedCount = s.added + s.removed + s.changed;
      const alignNotes = Array.isArray(entry.alignmentWarnings) && entry.alignmentWarnings.length
        ? renderWarnings(entry.alignmentWarnings)
        : '';
      const alignBadge = Array.isArray(entry.alignmentWarnings) && entry.alignmentWarnings.length
        ? ` · 对齐提示 ${entry.alignmentWarnings.length} 条`
        : '';
      if (changedCount === 0 && s.ignored === 0) {
        return `<details${alignNotes ? ' open' : ''}><summary>${escapeHtml(entry.name)}${entry.occurrence > 1 ? ` #${entry.occurrence}` : ''} — 无差异${alignBadge}</summary>${alignNotes}<div class="empty">该 Action 的 inputs/outputs 完全一致。</div></details>`;
      }
      return `<details open><summary>${escapeHtml(entry.name)}${entry.occurrence > 1 ? ` #${entry.occurrence}` : ''}
        — 新增 ${s.added} / 缺失 ${s.removed} / 变化 ${s.changed} / 忽略 ${s.ignored}${alignBadge}
        （${escapeHtml(entry.baseStatus || '?')} → ${escapeHtml(entry.targetStatus || '?')}）</summary>
        ${alignNotes}
        ${renderRows(entryRows)}
      </details>`;
    })
    .join('\n');

  const allAlignmentWarnings = [
    ...(result.actions.warnings || []),
    ...result.actions.matched.flatMap((a) => a.alignmentWarnings || []),
  ];

  const unmatched = []
    .concat(result.actions.baseOnly.map((a) => ({ ...a, side: '仅基准' })))
    .concat(result.actions.targetOnly.map((a) => ({ ...a, side: '仅目标' })))
    .map(
      (a) => `<tr><td>${escapeHtml(a.side)}</td><td>${escapeHtml(a.name)}${a.occurrence > 1 ? ` #${a.occurrence}` : ''}</td><td>#${a.index + 1}</td></tr>`
    )
    .join('\n');

  const link = (snap) => (snap.portalLink ? `<a href="${escapeHtml(snap.portalLink)}" target="_blank" rel="noreferrer">打开运行</a>` : '<span class="absent">输入未包含链接</span>');

  return `${htmlHead('Flow 运行对比报告')}
<header>
  <h1>Flow 运行对比报告</h1>
  <div class="sub">生成时间 ${escapeHtml(result.generatedAt)} · ${escapeHtml(result.tool)} v${escapeHtml(result.version)} · 本地离线生成，无外部请求</div>
</header>

<div class="stats">
  <div class="stat"><b>${stats.added}</b><span>新增 ADDED</span></div>
  <div class="stat"><b>${stats.removed}</b><span>缺失 REMOVED</span></div>
  <div class="stat"><b>${stats.changed}</b><span>变化 CHANGED</span></div>
  <div class="stat"><b>${stats.ignored}</b><span>已忽略 IGNORED</span></div>
  <div class="stat"><b>${stats.unchanged}</b><span>一致 UNCHANGED</span></div>
  <div class="stat"><b>${result.actions.matched.length}</b><span>已配对 Action</span></div>
</div>

<div class="cards">
  <div class="card">
    <h3>基准运行（base）</h3>
    <dl class="kv">
      <dt>文件</dt><dd>${escapeHtml(base.path || base.label || '')}</dd>
      <dt>Run ID</dt><dd>${escapeHtml(base.runId || '')}</dd>
      <dt>状态</dt><dd>${escapeHtml(base.status || '')}</dd>
      <dt>开始时间</dt><dd>${escapeHtml(base.startTime || '')}</dd>
      <dt>Flow</dt><dd>${escapeHtml(base.flowId || '')}</dd>
      <dt>格式</dt><dd>${escapeHtml(base.format || '')}</dd>
      <dt>门户</dt><dd>${link(base)}</dd>
    </dl>
  </div>
  <div class="card">
    <h3>目标运行（target）</h3>
    <dl class="kv">
      <dt>文件</dt><dd>${escapeHtml(target.path || target.label || '')}</dd>
      <dt>Run ID</dt><dd>${escapeHtml(target.runId || '')}</dd>
      <dt>状态</dt><dd>${escapeHtml(target.status || '')}</dd>
      <dt>开始时间</dt><dd>${escapeHtml(target.startTime || '')}</dd>
      <dt>Flow</dt><dd>${escapeHtml(target.flowId || '')}</dd>
      <dt>格式</dt><dd>${escapeHtml(target.format || '')}</dd>
      <dt>门户</dt><dd>${link(target)}</dd>
    </dl>
  </div>
</div>

<h2>解析与引擎警告</h2>
<div class="panel">${renderWarnings(result.warnings)}</div>

<h2>Action 对齐</h2>
<div class="panel">
  ${renderWarnings(allAlignmentWarnings)}
  ${unmatched ? `<table><thead><tr><th style="width:90px">侧</th><th>Action</th><th style="width:90px">原位置</th></tr></thead><tbody>${unmatched}</tbody></table>` : '<div class="empty">两侧 Action 均已配对。</div>'}
</div>

<h2>忽略规则</h2>
<div class="panel">
  <div class="sub">忽略规则只影响统计与展示，输入文件从未被修改。当前状态：${result.options.ignoreRulesEnabled ? '启用' : '临时关闭'}。命中规则会抑制差异但保留计数。</div>
  <div style="margin-top:8px">${renderIgnoreRules(result.ignoreRules)}</div>
</div>

<h2>Trigger 差异</h2>
<div class="panel">${renderRows(triggerRows)}</div>

<h2>Action 差异</h2>
<div class="panel">${actionSections || '<div class="empty">没有可比较的 Action。</div>'}</div>

<footer>
  报告由 flowRunPayloadComparer 生成。差异属于正常业务结果，不代表程序错误。<br>
  敏感字段（Token / Authorization / 密码 / Secret 等）已脱敏显示：${result.options.redacted ? '是' : '<b>否（--no-redact）</b>'}；原始输入文件未被修改。
</footer>
</body>
</html>`;
}

module.exports = {
  MAX_VALUE_CHARS,
  buildHtmlReport,
  buildJsonSummary,
  collectRows,
  formatValue,
  escapeHtml,
};
