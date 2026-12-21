'use strict';

/**
 * report.js — Markdown / 自包含 HTML / JSON 报告导出。
 *
 * 所有字段严格转义；默认对常见密钥形态做掩码（redact 开关可关闭）。
 * HTML 内联样式、无外部资源，可离线打开。
 */

const { redactSecrets, redactDeep } = require('./redact');
const { representativeStacks } = require('./aggregator');

function escHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

/** Markdown 行内文本转义：表格竖线、换行。 */
function escMdCell(value) {
  return String(value == null ? '' : value)
    .replace(/\r\n?/g, '\n')
    .replace(/\|/g, '\\|')
    .replace(/\n/g, '<br>');
}

/** 代码围栏自动使用比内容里最长反引号串多一个反引号。 */
function fenceFor(text, lang = '') {
  const content = String(text == null ? '' : text);
  const runs = content.match(/`+/g) || [];
  const longest = runs.reduce((m, r) => Math.max(m, r.length), 0);
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return { fence, open: `${fence}${lang}`, close: fence };
}

function mdCodeBlock(text, lang = '') {
  const content = String(text == null ? '' : text);
  if (!content) return '';
  const { open, close } = fenceFor(content, lang);
  const body = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return `${open}\n${body}\n${close}`;
}

function fmtNum(v, digits = 2) {
  if (v == null || !Number.isFinite(Number(v))) return '-';
  const n = Number(v);
  return Number.isInteger(n) ? String(n) : n.toFixed(digits);
}

function fmtTime(v) {
  return v ? String(v) : '-';
}

function queryLines(query) {
  if (!query || typeof query !== 'object') return [];
  const lines = [];
  if (query.from) lines.push(`时间范围：${query.from} ~ ${query.to || ''}`);
  if (query.entity) lines.push(`实体：${query.entity}`);
  if (query.message) lines.push(`消息：${query.message}`);
  if (query.typenameContains) lines.push(`类型名包含：${query.typenameContains}`);
  if (query.correlationId) lines.push(`CorrelationId：${query.correlationId}`);
  if (query.errorsOnly) lines.push('仅异常：是');
  if (query.minDuration != null) lines.push(`最小耗时：${query.minDuration} ms`);
  if (query.depth != null) lines.push(`深度：${query.depth}`);
  return lines;
}

function buildReportModel(data, opts = {}) {
  const redact = opts.redact !== false;
  const timeline = Array.isArray(opts.timeline) ? opts.timeline : [];
  const clusters = Array.isArray(data.clusters) ? data.clusters : [];
  const ranking = Array.isArray(data.durationRanking) ? data.durationRanking : [];
  const stacks = representativeStacks(clusters, { limit: opts.stackLimit || 10, redact });
  return {
    redact,
    generatedAt: data.generatedAt || new Date().toISOString(),
    source: data.source || 'online',
    query: data.query || null,
    truncated: Boolean(data.truncated),
    truncatedReason: data.truncatedReason || null,
    summary: data.summary || {},
    stacks,
    clusters: clusters.map((c) => ({
      key: c.key,
      count: c.count,
      title: redactSecrets(c.title || '', redact),
      signature: redactSecrets(c.signature || '', redact),
      topFrame: redactSecrets(c.topFrame || '', redact),
      firstSeen: c.firstSeen,
      lastSeen: c.lastSeen,
      entities: c.entities || [],
      messages: c.messages || [],
      sampleId: c.sampleId || '',
      sampleStack: c.sample && c.sample.exceptiondetails
        ? redactSecrets(c.sample.exceptiondetails, redact)
        : '',
    })),
    ranking: ranking.map((r) => ({
      typename: r.typename,
      messagename: r.messagename,
      count: r.count,
      avg: r.avg,
      p50: r.p50,
      p95: r.p95,
      max: r.max,
      min: r.min,
      slowestRecordId: r.slowestRecordId || '',
    })),
    timeline: timeline.map((r) => ({
      plugintracelogid: r.plugintracelogid || '',
      createdon: r.createdon || '',
      typename: r.typename || '',
      messagename: r.messagename || '',
      primaryentity: r.primaryentity || '',
      depth: r.depth,
      duration: r.performanceexecutionduration,
      hasException: Boolean(r.exceptiondetails && String(r.exceptiondetails).trim()),
      correlationid: r.correlationid || '',
      exceptiondetails: redactSecrets(r.exceptiondetails || '', redact),
    })),
  };
}

function buildMarkdown(data, opts = {}) {
  const model = buildReportModel(data, opts);
  const out = [];
  out.push('# Plugin Trace Log 诊断报告');
  out.push('');
  out.push(`- 生成时间：${fmtTime(model.generatedAt)}`);
  out.push(`- 数据来源：${model.source === 'offline' ? '离线导入' : '在线查询'}`);
  if (model.truncated) {
    out.push(`- 截断提示：已达到记录上限或时间预算（${model.truncatedReason || 'unknown'}），结果可能不完整`);
  }
  if (model.redact) out.push('- 脱敏：已默认掩码常见密钥形态');
  for (const line of queryLines(model.query)) out.push(`- ${line}`);
  out.push('');

  out.push('## 概览');
  out.push('');
  out.push('| 指标 | 数值 |');
  out.push('| --- | --- |');
  out.push(`| 记录总数 | ${model.summary.total ?? 0} |`);
  out.push(`| 含异常记录 | ${model.summary.withException ?? 0} |`);
  out.push(`| 异常聚类数 | ${model.summary.clusters ?? 0} |`);
  out.push(`| 平均耗时 (ms) | ${fmtNum(model.summary.avgDurationMs)} |`);
  out.push(`| 最大耗时 (ms) | ${fmtNum(model.summary.maxDurationMs)} |`);
  out.push('');

  out.push(`## 异常聚类（${model.clusters.length}）`);
  out.push('');
  if (!model.clusters.length) {
    out.push('没有异常记录。');
  } else {
    out.push('| # | 次数 | 异常类型 | 首个业务栈帧 | 首次出现 | 最近出现 | 涉及实体 | 涉及消息 | 代表记录 |');
    out.push('| ---: | ---: | --- | --- | --- | --- | --- | --- | --- |');
    model.clusters.forEach((c, i) => {
      out.push(`| ${i + 1} | ${c.count} | ${escMdCell(c.title)} | ${escMdCell(c.topFrame || '-')} | ${escMdCell(fmtTime(c.firstSeen))} | ${escMdCell(fmtTime(c.lastSeen))} | ${escMdCell((c.entities || []).join(', ') || '-')} | ${escMdCell((c.messages || []).join(', ') || '-')} | ${escMdCell(c.sampleId || '-')} |`);
    });
  }
  out.push('');

  out.push('## 慢执行榜（按类型 + 消息）');
  out.push('');
  if (!model.ranking.length) {
    out.push('没有耗时数据。');
  } else {
    out.push('| # | 插件类型 | 消息 | 次数 | 平均 (ms) | P50 (ms) | P95 (ms) | 最大 (ms) | 最慢记录 |');
    out.push('| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |');
    model.ranking.forEach((r, i) => {
      out.push(`| ${i + 1} | ${escMdCell(r.typename)} | ${escMdCell(r.messagename)} | ${r.count} | ${fmtNum(r.avg)} | ${fmtNum(r.p50)} | ${fmtNum(r.p95)} | ${fmtNum(r.max)} | ${escMdCell(r.slowestRecordId || '-')} |`);
    });
  }
  out.push('');

  out.push('## 代表异常堆栈');
  out.push('');
  if (!model.stacks.length) {
    out.push('没有异常堆栈。');
  } else {
    model.stacks.forEach((s, i) => {
      const headingTitle = String(s.title || '未知异常').replace(/[\r\n]+/g, ' ');
      out.push(`### ${i + 1}. ${headingTitle}（${s.count} 次）`);
      out.push('');
      if (s.signature) out.push(`- 签名：\`${String(s.signature).replace(/`/g, "'")}\``);
      if (s.lastSeen) out.push(`- 最近出现：${fmtTime(s.lastSeen)}`);
      if (s.sampleId) out.push(`- 代表记录：${s.sampleId}`);
      out.push('');
      out.push(mdCodeBlock(s.stack, 'text'));
      out.push('');
    });
  }

  if (model.timeline.length) {
    out.push('## CorrelationId 时间线');
    out.push('');
    out.push(`CorrelationId：${escMdCell(model.timeline[0].correlationid || '-')}`);
    out.push('');
    out.push('| # | 时间 (UTC) | 插件类型 | 消息 | 实体 | 深度 | 耗时 (ms) | 异常 | 记录 ID |');
    out.push('| ---: | --- | --- | --- | --- | ---: | ---: | --- | --- |');
    model.timeline.forEach((r, i) => {
      out.push(`| ${i + 1} | ${escMdCell(r.createdon)} | ${escMdCell(r.typename)} | ${escMdCell(r.messagename)} | ${escMdCell(r.primaryentity || '-')} | ${r.depth ?? '-'} | ${fmtNum(r.duration)} | ${r.hasException ? '是' : '否'} | ${escMdCell(r.plugintracelogid || '-')} |`);
    });
    out.push('');
    const withException = model.timeline.filter((r) => r.hasException);
    if (withException.length) {
      out.push('### 时间线异常堆栈');
      out.push('');
      withException.forEach((r, i) => {
        out.push(`#### ${i + 1}. ${escMdCell(r.plugintracelogid || '')}（${escMdCell(r.createdon)}）`);
        out.push('');
        out.push(mdCodeBlock(r.exceptiondetails, 'text'));
        out.push('');
      });
    }
  }

  return `${out.join('\n')}\n`;
}

function buildHtml(data, opts = {}) {
  const model = buildReportModel(data, opts);
  const css = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; font-family: "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; font-size: 13.5px; color: #0f172a; background: #f4f6f9; line-height: 1.55; }
  .wrap { max-width: 1280px; margin: 0 auto; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  h2 { font-size: 16px; margin: 24px 0 10px; padding-bottom: 6px; border-bottom: 1px solid #e2e8f0; }
  h3 { font-size: 14px; margin: 16px 0 6px; }
  .meta { color: #64748b; font-size: 12.5px; margin: 4px 0; }
  .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 16px; margin-bottom: 14px; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th, td { padding: 7px 9px; border-bottom: 1px solid #eef2f6; text-align: left; vertical-align: top; }
  th { background: #f8fafc; font-weight: 600; color: #334155; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .mono { font-family: Consolas, "Courier New", monospace; font-size: 12px; word-break: break-all; }
  pre { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 10px; font-family: Consolas, "Courier New", monospace; font-size: 11.5px; white-space: pre-wrap; word-break: break-all; max-height: 420px; overflow: auto; }
  .warn { background: #fffbeb; border: 1px solid #fde68a; color: #b45309; border-radius: 8px; padding: 8px 12px; margin: 10px 0; }
  .badge { display: inline-block; padding: 1px 7px; border-radius: 4px; font-size: 11.5px; background: #eff6ff; border: 1px solid #bfdbfe; color: #1d4ed8; }
  .badge.bad { background: #fef2f2; border-color: #fecaca; color: #b91c1c; }
  .scroll { overflow-x: auto; }
  `;
  const q = queryLines(model.query);
  const clusterRows = model.clusters.length
    ? model.clusters.map((c, i) => `<tr>
      <td class="num">${i + 1}</td>
      <td class="num"><b>${c.count}</b></td>
      <td>${escHtml(c.title)}</td>
      <td class="mono">${escHtml(c.topFrame || '-')}</td>
      <td class="mono">${escHtml(fmtTime(c.firstSeen))}</td>
      <td class="mono">${escHtml(fmtTime(c.lastSeen))}</td>
      <td>${escHtml((c.entities || []).join(', ') || '-')}</td>
      <td>${escHtml((c.messages || []).join(', ') || '-')}</td>
      <td class="mono">${escHtml(c.sampleId || '-')}</td>
    </tr>`).join('')
    : '<tr><td colspan="9">没有异常记录。</td></tr>';
  const rankRows = model.ranking.length
    ? model.ranking.map((r, i) => `<tr>
      <td class="num">${i + 1}</td>
      <td class="mono">${escHtml(r.typename)}</td>
      <td>${escHtml(r.messagename)}</td>
      <td class="num">${r.count}</td>
      <td class="num">${escHtml(fmtNum(r.avg))}</td>
      <td class="num">${escHtml(fmtNum(r.p50))}</td>
      <td class="num">${escHtml(fmtNum(r.p95))}</td>
      <td class="num">${escHtml(fmtNum(r.max))}</td>
      <td class="mono">${escHtml(r.slowestRecordId || '-')}</td>
    </tr>`).join('')
    : '<tr><td colspan="9">没有耗时数据。</td></tr>';
  const stackBlocks = model.stacks.length
    ? model.stacks.map((s, i) => `<div class="card">
      <h3>${i + 1}. ${escHtml(s.title || '未知异常')}（${s.count} 次）</h3>
      <div class="meta">签名：<span class="mono">${escHtml(s.signature || '-')}</span>　最近出现：${escHtml(fmtTime(s.lastSeen))}　代表记录：<span class="mono">${escHtml(s.sampleId || '-')}</span></div>
      <pre>${escHtml(s.stack)}</pre>
    </div>`).join('')
    : '<div class="card">没有异常堆栈。</div>';
  const timelineHtml = model.timeline.length
    ? `<h2>CorrelationId 时间线</h2>
    <div class="card">
      <div class="meta">CorrelationId：<span class="mono">${escHtml(model.timeline[0].correlationid || '-')}</span></div>
      <div class="scroll"><table>
        <thead><tr><th class="num">#</th><th>时间 (UTC)</th><th>插件类型</th><th>消息</th><th>实体</th><th class="num">深度</th><th class="num">耗时 (ms)</th><th>异常</th><th>记录 ID</th></tr></thead>
        <tbody>${model.timeline.map((r, i) => `<tr>
          <td class="num">${i + 1}</td>
          <td class="mono">${escHtml(r.createdon)}</td>
          <td class="mono">${escHtml(r.typename)}</td>
          <td>${escHtml(r.messagename)}</td>
          <td>${escHtml(r.primaryentity || '-')}</td>
          <td class="num">${escHtml(r.depth == null ? '-' : r.depth)}</td>
          <td class="num">${escHtml(fmtNum(r.duration))}</td>
          <td>${r.hasException ? '<span class="badge bad">是</span>' : '否'}</td>
          <td class="mono">${escHtml(r.plugintracelogid || '-')}</td>
        </tr>`).join('')}</tbody>
      </table></div>
      ${model.timeline.filter((r) => r.hasException).map((r, i) => `<h3>${i + 1}. ${escHtml(r.plugintracelogid || '')}（${escHtml(r.createdon)}）</h3><pre>${escHtml(r.exceptiondetails)}</pre>`).join('')}
    </div>`
    : '';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Plugin Trace Log 诊断报告</title>
<style>${css}</style>
</head>
<body>
<div class="wrap">
  <h1>Plugin Trace Log 诊断报告</h1>
  <div class="meta">生成时间：${escHtml(fmtTime(model.generatedAt))}　·　数据来源：${model.source === 'offline' ? '离线导入' : '在线查询'}${model.redact ? '　·　已默认掩码常见密钥形态' : '　·　未启用掩码'}</div>
  ${q.length ? `<div class="card">${q.map((line) => `<div class="meta">${escHtml(line)}</div>`).join('')}</div>` : ''}
  ${model.truncated ? `<div class="warn">截断提示：已达到记录上限或时间预算（${escHtml(model.truncatedReason || 'unknown')}），结果可能不完整。</div>` : ''}
  <h2>概览</h2>
  <div class="card scroll"><table>
    <thead><tr><th>记录总数</th><th>含异常记录</th><th>异常聚类数</th><th>平均耗时 (ms)</th><th>最大耗时 (ms)</th></tr></thead>
    <tbody><tr><td class="num">${escHtml(model.summary.total ?? 0)}</td><td class="num">${escHtml(model.summary.withException ?? 0)}</td><td class="num">${escHtml(model.summary.clusters ?? 0)}</td><td class="num">${escHtml(fmtNum(model.summary.avgDurationMs))}</td><td class="num">${escHtml(fmtNum(model.summary.maxDurationMs))}</td></tr></tbody>
  </table></div>
  <h2>异常聚类（${model.clusters.length}）</h2>
  <div class="card scroll"><table>
    <thead><tr><th class="num">#</th><th class="num">次数</th><th>异常类型</th><th>首个业务栈帧</th><th>首次出现</th><th>最近出现</th><th>涉及实体</th><th>涉及消息</th><th>代表记录</th></tr></thead>
    <tbody>${clusterRows}</tbody>
  </table></div>
  <h2>慢执行榜（按类型 + 消息）</h2>
  <div class="card scroll"><table>
    <thead><tr><th class="num">#</th><th>插件类型</th><th>消息</th><th class="num">次数</th><th class="num">平均 (ms)</th><th class="num">P50 (ms)</th><th class="num">P95 (ms)</th><th class="num">最大 (ms)</th><th>最慢记录</th></tr></thead>
    <tbody>${rankRows}</tbody>
  </table></div>
  <h2>代表异常堆栈</h2>
  ${stackBlocks}
  ${timelineHtml}
</div>
</body>
</html>
`;
}

function buildJson(data, opts = {}) {
  const redact = opts.redact !== false;
  const payload = {
    generatedAt: data.generatedAt || new Date().toISOString(),
    source: data.source || 'online',
    query: data.query || null,
    truncated: Boolean(data.truncated),
    truncatedReason: data.truncatedReason || null,
    redacted: redact,
    summary: data.summary || {},
    clusters: Array.isArray(data.clusters) ? data.clusters : [],
    durationRanking: Array.isArray(data.durationRanking) ? data.durationRanking : [],
    slowest: Array.isArray(data.slowest) ? data.slowest : [],
    timeline: Array.isArray(opts.timeline) ? opts.timeline.map((r) => ({
      plugintracelogid: r.plugintracelogid || '',
      createdon: r.createdon || '',
      typename: r.typename || '',
      messagename: r.messagename || '',
      primaryentity: r.primaryentity || '',
      operationtype: r.operationtype,
      operationTypeLabel: r.operationTypeLabel || '',
      mode: r.mode,
      modeLabel: r.modeLabel || '',
      depth: r.depth,
      performanceexecutionduration: r.performanceexecutionduration,
      performanceconstructorduration: r.performanceconstructorduration,
      performanceexecutionstarttime: r.performanceexecutionstarttime || '',
      exceptiondetails: r.exceptiondetails || '',
      messageblock: r.messageblock || '',
      correlationid: r.correlationid || '',
      pluginstepid: r.pluginstepid || '',
      requestid: r.requestid || '',
      persistencekey: r.persistencekey || '',
      issystemcreated: r.issystemcreated,
      profile: r.profile || '',
    })) : [],
    records: Array.isArray(opts.records) ? opts.records : (Array.isArray(data.records) ? data.records : []),
  };
  // 不把内部 raw 字段（可能含大量注解）写入报告
  const cleaned = JSON.parse(JSON.stringify(payload, (key, value) => (key === 'raw' ? undefined : value)));
  return JSON.stringify(redactDeep(cleaned, redact), null, 2);
}

module.exports = {
  escHtml,
  escMdCell,
  mdCodeBlock,
  fenceFor,
  buildReportModel,
  buildMarkdown,
  buildHtml,
  buildJson,
};
