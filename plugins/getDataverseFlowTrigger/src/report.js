'use strict';

/**
 * report.js
 * Failure summary report rendering (HTML + Markdown), zero dependencies.
 *
 * Rules:
 * - Every run in the report links to its Power Automate portal run page.
 * - Sensitive material (tokens, keys, connection strings) is redacted before
 *   it reaches the report, even if it appeared inside an error message.
 * - The report is a triage artefact: clustered failures first, raw payloads
 *   never.
 */

const DEFAULT_PORTAL_BASE = 'https://make.powerautomate.cn';

/** Portal deep link for a run. */
function buildRunUrl({ environment, flowId, runId, portalBase = DEFAULT_PORTAL_BASE }) {
  const base = String(portalBase || DEFAULT_PORTAL_BASE).replace(/\/+$/, '');
  return `${base}/environments/${encodeURIComponent(environment || '')}`
    + `/flows/${encodeURIComponent(flowId || '')}`
    + `/runs/${encodeURIComponent(runId || '')}`;
}

const REDACTION_RULES = [
  // Authorization headers / bearer tokens
  [/(authorization\s*[:=]\s*bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1***'],
  [/\bbearer\s+[A-Za-z0-9._~+/-]{20,}=*/gi, 'Bearer ***'],
  // JWT-ish blobs (three dot-separated base64url segments)
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '***jwt***'],
  // Connection-string / SAS style key-value secrets
  [/((?:AccountKey|SharedAccessKey|SharedAccessSignature|SharedKey|sig|password|pwd|client_secret|clientsecret|secret|api[_-]?key|access[_-]?key)\s*=\s*)[^;&"'\s]+/gi, '$1***'],
  [/((?:AccountKey|SharedAccessKey|SharedAccessKeyName)\s*:\s*)[^;"'\s]+/gi, '$1***'],
];

/** Strip credential-looking material from a string. */
function redact(value) {
  if (value == null) return value;
  let s = String(value);
  for (const [re, replacement] of REDACTION_RULES) s = s.replace(re, replacement);
  return s;
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function escapeMdCell(value) {
  return String(value == null ? '' : value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function formatLocal(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  // Beijing time, explicit — the audience is CN operations staff.
  return d.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
}

/**
 * Assemble the report model from a failure summary.
 *
 * @param {object} opts { summary, meta }
 *   summary: result of failures.collectFailures()
 *   meta:    { flowId, flowName, environment, environmentName, from, to, generatedAt, orderBy, status }
 */
function buildReportData({ summary, meta = {} }) {
  const clusters = (summary.clusters || []).map((c) => ({
    actionName: redact(c.actionName),
    errorCode: redact(c.errorCode),
    errorMessage: redact(c.errorMessage),
    count: c.count,
    firstOccurred: c.firstOccurred,
    lastOccurred: c.lastOccurred,
    runIds: (c.runIds || []).map((r) => ({
      runId: r.runId,
      startTime: r.startTime,
      url: r.url || buildRunUrl({
        environment: meta.environment,
        flowId: meta.flowId,
        runId: r.runId,
        portalBase: meta.portalBase,
      }),
    })),
  }));

  const totalOccurrences = clusters.reduce((n, c) => n + c.count, 0);
  return {
    title: 'Power Automate 失败运行摘要',
    meta: {
      flowId: redact(meta.flowId),
      flowName: redact(meta.flowName),
      environment: redact(meta.environment),
      environmentName: redact(meta.environmentName),
      from: meta.from || null,
      to: meta.to || null,
      status: meta.status || 'Failed',
      orderBy: meta.orderBy || 'desc',
      generatedAt: meta.generatedAt || new Date().toISOString(),
    },
    stats: {
      totalRuns: summary.totalRuns ?? null,
      scanned: summary.scanned ?? null,
      failedRuns: summary.failedRuns ?? null,
      clusters: clusters.length,
      occurrences: totalOccurrences,
    },
    clusters,
    // Why the report may be incomplete — surfaced, never hidden.
    notes: summary.notes || [],
  };
}

function renderMarkdown(report) {
  const { meta, stats, clusters } = report;
  const lines = [];
  lines.push(`# ${report.title}`);
  lines.push('');
  lines.push(`- 生成时间：${formatLocal(meta.generatedAt)}`);
  lines.push(`- Flow：${meta.flowName ? `${meta.flowName}（\`${meta.flowId}\`）` : `\`${meta.flowId || '-'}\``}`);
  lines.push(`- 环境：${meta.environmentName ? `${meta.environmentName}（\`${meta.environment}\`）` : `\`${meta.environment || '-'}\``}`);
  lines.push(`- 时间范围：${meta.from ? formatLocal(meta.from) : '不限'} → ${meta.to ? formatLocal(meta.to) : '不限'}`);
  lines.push(`- 运行状态过滤：${meta.status}`);
  lines.push('');
  lines.push('## 概览');
  lines.push('');
  lines.push('| 指标 | 数值 |');
  lines.push('|---|---|');
  lines.push(`| 拉取 Run 数 | ${stats.totalRuns ?? '-'} |`);
  lines.push(`| 扫描 Run 数 | ${stats.scanned ?? '-'} |`);
  lines.push(`| 失败 Run 数 | ${stats.failedRuns ?? '-'} |`);
  lines.push(`| 错误聚类数 | ${stats.clusters} |`);
  lines.push(`| 失败发生次数 | ${stats.occurrences} |`);
  lines.push('');

  if (report.notes.length) {
    lines.push('## 注意事项');
    lines.push('');
    for (const n of report.notes) lines.push(`- ${n}`);
    lines.push('');
  }

  lines.push('## 失败聚类');
  lines.push('');
  if (!clusters.length) {
    lines.push('_所选范围内没有失败记录。_');
    lines.push('');
    return lines.join('\n');
  }
  lines.push('| # | 失败动作 | 错误码 | 次数 | 最近发生 | 首次发生 | 错误信息 |');
  lines.push('|---|---|---|---|---|---|---|');
  clusters.forEach((c, i) => {
    lines.push(`| ${i + 1} | ${escapeMdCell(c.actionName)} | ${escapeMdCell(c.errorCode)} | ${c.count} | ${formatLocal(c.lastOccurred)} | ${formatLocal(c.firstOccurred)} | ${escapeMdCell(c.errorMessage)} |`);
  });
  lines.push('');

  lines.push('## 相关运行');
  lines.push('');
  clusters.forEach((c, i) => {
    lines.push(`### ${i + 1}. ${c.actionName} · ${c.errorCode}（${c.count} 次）`);
    lines.push('');
    for (const r of c.runIds) {
      lines.push(`- [${r.runId}](${r.url}) — ${formatLocal(r.startTime)}`);
    }
    lines.push('');
  });
  return lines.join('\n');
}

function renderHtml(report) {
  const { meta, stats, clusters } = report;
  const rows = clusters.map((c, i) => {
    const runs = c.runIds
      .map((r) => `<li><a href="${escapeHtml(r.url)}" target="_blank" rel="noopener">${escapeHtml(r.runId)}</a> <span class="muted">${escapeHtml(formatLocal(r.startTime))}</span></li>`)
      .join('');
    return `<tr data-code="${escapeHtml(c.errorCode)}" data-action="${escapeHtml(c.actionName)}">
      <td class="num">${i + 1}</td>
      <td>${escapeHtml(c.actionName)}</td>
      <td><code>${escapeHtml(c.errorCode)}</code></td>
      <td class="num">${c.count}</td>
      <td>${escapeHtml(formatLocal(c.lastOccurred))}</td>
      <td>${escapeHtml(formatLocal(c.firstOccurred))}</td>
      <td class="msg">${escapeHtml(c.errorMessage)}</td>
      <td><details><summary>${c.runIds.length} 个 Run</summary><ul class="runs">${runs}</ul></details></td>
    </tr>`;
  }).join('');

  const notes = report.notes.length
    ? `<div class="notes"><b>注意事项</b><ul>${report.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul></div>`
    : '';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(report.title)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: "Segoe UI", "Microsoft YaHei", sans-serif; margin: 0; padding: 28px 36px; background: #f5f6f8; color: #1a1a1a; }
  h1 { font-size: 21px; margin: 0 0 6px; }
  .sub { color: #666; font-size: 13px; margin-bottom: 20px; line-height: 1.7; }
  .sub code { background: #eceef1; padding: 1px 5px; border-radius: 4px; font-size: 12px; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 20px; }
  .card { background: #fff; border: 1px solid #e0e0e0; border-radius: 8px; padding: 14px 16px; }
  .card .k { font-size: 12px; color: #666; }
  .card .v { font-size: 24px; font-weight: 700; margin-top: 4px; color: #1d4ed8; }
  .card.fail .v { color: #b91c1c; }
  .notes { background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 12px 16px; font-size: 13px; margin-bottom: 18px; }
  .notes ul { margin: 6px 0 0 18px; }
  table { width: 100%; border-collapse: collapse; background: #fff; font-size: 13px; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden; }
  th, td { text-align: left; padding: 9px 11px; border-bottom: 1px solid #eef0f2; vertical-align: top; }
  th { background: #fafbfc; font-size: 12px; color: #555; white-space: nowrap; }
  td.num { text-align: right; font-variant-numeric: tabular-nums; }
  td.msg { max-width: 420px; word-break: break-word; }
  code { font-family: Consolas, monospace; font-size: 12px; background: #f1f3f5; padding: 1px 5px; border-radius: 4px; }
  a { color: #2563eb; text-decoration: none; }
  a:hover { text-decoration: underline; }
  .muted { color: #888; font-size: 12px; }
  ul.runs { margin: 6px 0 0 16px; padding: 0; font-family: Consolas, monospace; font-size: 12px; }
  ul.runs li { margin-bottom: 3px; word-break: break-all; }
  .toolbar { margin-bottom: 10px; display: flex; gap: 10px; align-items: center; }
  .toolbar input { padding: 7px 10px; border: 1px solid #ccc; border-radius: 6px; font-size: 13px; width: 280px; }
  .toolbar span { font-size: 12px; color: #666; }
  .footer { margin-top: 22px; font-size: 12px; color: #888; }
</style>
</head>
<body>
<h1>${escapeHtml(report.title)}</h1>
<div class="sub">
  Flow：${meta.flowName ? `${escapeHtml(meta.flowName)} <code>${escapeHtml(meta.flowId)}</code>` : `<code>${escapeHtml(meta.flowId || '-')}</code>`}<br>
  环境：${meta.environmentName ? `${escapeHtml(meta.environmentName)} <code>${escapeHtml(meta.environment)}</code>` : `<code>${escapeHtml(meta.environment || '-')}</code>`}<br>
  时间范围：${escapeHtml(meta.from ? formatLocal(meta.from) : '不限')} → ${escapeHtml(meta.to ? formatLocal(meta.to) : '不限')}　|　状态过滤：${escapeHtml(meta.status)}<br>
  生成时间：${escapeHtml(formatLocal(meta.generatedAt))}
</div>
<div class="cards">
  <div class="card"><div class="k">拉取 Run 数</div><div class="v">${stats.totalRuns ?? '-'}</div></div>
  <div class="card"><div class="k">扫描 Run 数</div><div class="v">${stats.scanned ?? '-'}</div></div>
  <div class="card fail"><div class="k">失败 Run 数</div><div class="v">${stats.failedRuns ?? '-'}</div></div>
  <div class="card"><div class="k">错误聚类数</div><div class="v">${stats.clusters}</div></div>
  <div class="card"><div class="k">失败发生次数</div><div class="v">${stats.occurrences}</div></div>
</div>
${notes}
<div class="toolbar">
  <input id="filter" placeholder="按动作名 / 错误码 / 错误信息筛选">
  <span id="filterInfo"></span>
</div>
<table id="tbl">
  <thead><tr>
    <th>#</th><th>失败动作</th><th>错误码</th><th>次数</th><th>最近发生</th><th>首次发生</th><th>错误信息</th><th>相关 Run</th>
  </tr></thead>
  <tbody>${rows || '<tr><td colspan="8" style="text-align:center;color:#999;padding:24px">所选范围内没有失败记录</td></tr>'}</tbody>
</table>
<div class="footer">本报告由 getDataverseFlowTrigger 生成，仅包含排障必要信息；原始 payload 不在报告中。所有链接指向 Power Automate 门户对应 Run 详情页。</div>
<script>
(function () {
  var input = document.getElementById('filter');
  var info = document.getElementById('filterInfo');
  var rows = Array.prototype.slice.call(document.querySelectorAll('#tbl tbody tr'));
  function apply() {
    var q = input.value.trim().toLowerCase();
    var shown = 0;
    rows.forEach(function (tr) {
      var text = tr.innerText.toLowerCase();
      var ok = !q || text.indexOf(q) !== -1;
      tr.style.display = ok ? '' : 'none';
      if (ok) shown++;
    });
    info.textContent = q ? ('显示 ' + shown + ' / ' + rows.length) : '';
  }
  input.addEventListener('input', apply);
})();
</script>
</body>
</html>`;
}

module.exports = {
  buildRunUrl,
  redact,
  buildReportData,
  renderMarkdown,
  renderHtml,
  formatLocal,
  escapeHtml,
};
