'use strict';

/**
 * report.js — render a comparison result as HTML or Markdown.
 *
 * Design rules:
 *   - Summary counts come first; a reader must be able to answer "how bad is it"
 *     without scrolling.
 *   - Every difference row shows 对象名 / 源值 / 目标值 / 差异类型.
 *   - UNSUPPORTED rows are a first-class section with an explicit reason, so a
 *     reader can never mistake "not checked" for "identical".
 *   - No credentials. Values are redacted and only environment URLs / tenant ids
 *     (which are not secrets) appear as provenance.
 */

const REDACTION_RULES = [
  [/(authorization\s*[:=]\s*bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1***'],
  [/\bbearer\s+[A-Za-z0-9._~+/-]{20,}=*/gi, 'Bearer ***'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '***jwt***'],
  [/((?:AccountKey|SharedAccessKey|SharedAccessSignature|SharedKey|sig|password|pwd|client_secret|clientsecret|secret|api[_-]?key|access[_-]?key)\s*=\s*)[^;&"'\s]+/gi, '$1***'],
];

/** Strip credential-looking material from any string that reaches the report. */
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
  return d.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
}

/** Human-readable value for a single property. */
function formatValue(value) {
  if (value == null) return '(未设置)';
  if (value === '') return '(空)';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (Array.isArray(value)) {
    if (!value.length) return '(空集合)';
    if (value.every((v) => v && typeof v === 'object' && 'value' in v)) {
      // OptionSet options (include description/color/state when present in full depth mode)
      return value.map((o) => {
        const base = `${o.value}=${o.label == null ? '(无显示名)' : o.label}`;
        const extras = [];
        if (o.description != null) extras.push(`desc:${o.description}`);
        if (o.color != null) extras.push(`color:${o.color}`);
        if (o.state != null) extras.push(`state:${o.state}`);
        return extras.length ? `${base} [${extras.join(', ')}]` : base;
      }).join(', ');
    }
    return value.map((v) => (v && typeof v === 'object' ? formatValue(v) : String(v))).join(', ');
  }
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

const PROPERTY_LABELS = {
  attributeType: '数据类型',
  requiredLevel: '必填级别',
  maxLength: '最大长度',
  precision: '精度',
  minValue: '最小值',
  maxValue: '最大值',
  format: '格式',
  isCustomAttribute: '自定义字段',
  targets: '关联表',
  options: '选项值',
  isPrimaryId: '主键',
  isPrimaryName: '主名称字段',
  isValidForCreate: '可用于创建',
  isValidForUpdate: '可用于更新',
  schemaName: '架构名',
  displayName: '显示名',
  isCustom: '自定义表',
};

function propertyLabel(key) {
  return PROPERTY_LABELS[key] || key;
}

/**
 * Classic Dataverse endpoint that opens a table's record list. It authenticates
 * with whatever SSO session the browser already has, so "see the difference →
 * go look at the table" needs no extra configuration.
 */
function tableUrl(environmentUrl, logicalName, environmentId) {
  if (!environmentUrl || !logicalName) return null;
  if (environmentId) {
    return `https://make.powerapps.com/e/${environmentId}/entity/${encodeURIComponent(logicalName)}`;
  }
  return `${environmentUrl}/main.aspx?pagetype=entitylist&etn=${encodeURIComponent(logicalName)}`;
}

/**
 * Build the report model from a compareEnvironments() result.
 * meta: { tool, version, generatedAt, configSummary, tableFilter }
 */
function buildReportData(result, meta = {}) {
  if (!result || !result.summary) throw new Error('buildReportData(): 需要 compareEnvironments() 的结果');

  const srcEnv = result.environments && result.environments.source;
  const tgtEnv = result.environments && result.environments.target;

  const tables = (result.tables || []).map((row) => {
    // Point the link at the side that actually has the object, so "仅源环境有"
    // does not open an empty table in the target environment.
    const useSource = row.status === 'ONLY_SOURCE';
    const env = useSource ? srcEnv : tgtEnv;
    const url = row.logicalName && env ? tableUrl(env.environmentUrl, row.logicalName, env.environmentId) : null;
    return {
      logicalName: row.logicalName,
      displayName: row.displayName ? redact(row.displayName) : null,
      status: row.status,
      reason: row.reason ? redact(row.reason) : null,
      attributeStatus: row.attributeStatus,
      attributeReason: row.attributeReason ? redact(row.attributeReason) : null,
      attributeCount: row.attributeCount || 0,
      attributeChanged: row.attributeChanged || 0,
      attributeUnsupported: row.attributeUnsupported || 0,
      url,
      urlEnv: url ? (useSource ? 'source' : 'target') : null,
      differences: (row.differences || []).map((d) => ({
        property: d.property,
        label: propertyLabel(d.property),
        source: redact(formatValue(d.source)),
        target: redact(formatValue(d.target)),
      })),
    };
  });

  const attributes = (result.attributes || []).map((row) => ({
    table: row.table,
    logicalName: row.logicalName,
    displayName: row.displayName ? redact(row.displayName) : null,
    status: row.status,
    reason: row.reason ? redact(row.reason) : null,
    differences: (row.differences || []).map((d) => ({
      property: d.property,
      label: propertyLabel(d.property),
      source: redact(formatValue(d.source)),
      target: redact(formatValue(d.target)),
    })),
  }));

  return {
    tool: meta.tool || 'dataverseEnvironmentComparer',
    version: meta.version || null,
    generatedAt: meta.generatedAt || result.finishedAt || new Date().toISOString(),
    status: result.status,
    durationMs: result.durationMs || 0,
    source: sanitizeEnv(result.environments && result.environments.source),
    target: sanitizeEnv(result.environments && result.environments.target),
    counts: {
      tables: result.summary.tables,
      attributes: result.summary.attributes,
      totals: result.summary.totals,
    },
    kindLabels: result.kindLabels || {
      ONLY_SOURCE: '仅源环境有', ONLY_TARGET: '仅目标环境有', DIFFERENT: '定义不同',
      MATCH: '一致', UNSUPPORTED: '未检查 / 无法读取',
    },
    tables,
    attributes,
    unsupported: (result.unsupported || []).map((u) => ({
      scope: u.scope, object: u.object, reason: redact(u.reason),
    })),
    skipped: {
      prefixes: (result.skipped && result.skipped.prefixes) || [],
      tables: ((result.skipped && result.skipped.tables) || []).map((t) => ({
        logicalName: t.logicalName, displayName: t.displayName, sides: t.sides || [],
      })),
    },
    configSummary: meta.configSummary || null,
  };
}

function sanitizeEnv(env) {
  if (!env) return null;
  return {
    key: env.key,
    name: redact(env.name || env.key),
    environmentUrl: env.environmentUrl,
    environmentId: env.environmentId || null,
    tenantId: env.tenantId || null,
    mcpEndpoint: env.mcpEndpoint,
    catalogStatus: env.catalogStatus || null,
    catalogReason: env.catalogReason ? redact(env.catalogReason) : null,
    tableCount: env.tableCount == null ? null : env.tableCount,
  };
}

const STATUS_TEXT_EN = {
  OK: '对比完成（两侧均已读取）',
  PARTIAL: '部分完成（存在未检查项）',
  UNSUPPORTED: '无法完成（关键读取失败）',
};

// ------------------------------------------------------------------- CSV

function escapeCsv(value) {
  let s = String(value == null ? '' : value);
  // Neutralize CSV/Excel formula injection (=, +, -, @, tab, CR).
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const CSV_HEADER = '范围,表,字段,显示名,差异类型,类型代码,属性,源值,目标值,说明';

function buildCsvRows(data) {
  const kindOf = (status) => data.kindLabels[status] || status;
  const lineOf = (cells) => cells.map(escapeCsv).join(',');
  const out = [];

  for (const t of data.tables) {
    const lines = t.differences.length
      ? t.differences.map((d) => lineOf(['表', t.logicalName || '', '', t.displayName || '', kindOf(t.status), t.status, d.label, d.source, d.target, t.reason || '']))
      : [lineOf(['表', t.logicalName || '', '', t.displayName || '', kindOf(t.status), t.status, '', '', '', t.reason || t.attributeReason || ''])];
    out.push({
      kind: t.status,
      scope: 'table',
      name: (t.logicalName || '').toLowerCase(),
      table: '',
      lines,
    });
  }
  for (const a of data.attributes) {
    const lines = a.differences.length
      ? a.differences.map((d) => lineOf(['字段', a.table || '', a.logicalName || '', a.displayName || '', kindOf(a.status), a.status, d.label, d.source, d.target, a.reason || '']))
      : [lineOf(['字段', a.table || '', a.logicalName || '', a.displayName || '', kindOf(a.status), a.status, '', '', '', a.reason || ''])];
    out.push({
      kind: a.status,
      scope: 'attribute',
      name: (a.logicalName || '').toLowerCase(),
      table: (a.table || '').toLowerCase(),
      lines,
    });
  }
  return out;
}

/**
 * Flat CSV of every row, one line per (object, differing property).
 * Exports everything including MATCH so the file can be filtered in Excel;
 * the 差异类型 column carries the filtering.
 */
function renderCsv(data) {
  const lines = [CSV_HEADER];
  for (const entry of buildCsvRows(data)) {
    for (const l of entry.lines) lines.push(l);
  }
  return lines.join('\r\n');
}

// ---------------------------------------------------------------- Markdown

function renderMarkdown(data) {
  const lines = [];
  const push = (...l) => lines.push(...l);

  push('# Dataverse 环境元数据对比报告', '');
  push(`- 生成时间：${formatLocal(data.generatedAt)}（北京时间）`);
  push(`- 对比状态：**${data.status}** — ${STATUS_TEXT_EN[data.status] || data.status}`);
  push(`- 源环境：${data.source ? `${data.source.name} — ${data.source.environmentUrl}` : '(未知)'}`);
  push(`- 目标环境：${data.target ? `${data.target.name} — ${data.target.environmentUrl}` : '(未知)'}`);
  push(`- 耗时：${(data.durationMs / 1000).toFixed(1)} 秒`);
  push(`- 说明：只读对比，未对任何环境做写入。表中「未检查 / 无法读取」不等于「一致」。`);
  push('');

  push('## 汇总', '');
  push('| 类型 | 表 | 字段 | 合计 |');
  push('| --- | ---: | ---: | ---: |');
  for (const kind of ['ONLY_SOURCE', 'ONLY_TARGET', 'DIFFERENT', 'MATCH', 'UNSUPPORTED']) {
    push(`| ${data.kindLabels[kind] || kind} (\`${kind}\`) | ${data.counts.tables[kind]} | ${data.counts.attributes[kind]} | ${data.counts.totals[kind]} |`);
  }
  push('');

  const tableBy = (kinds) => data.tables.filter((t) => kinds.includes(t.status));

  push('## 表存在性差异', '');
  for (const kind of ['ONLY_SOURCE', 'ONLY_TARGET']) {
    const rows = tableBy([kind]);
    push(`### ${data.kindLabels[kind]}（${rows.length}）`, '');
    if (!rows.length) { push('无', ''); continue; }
    push('| 表逻辑名 | 显示名 | 字段检查 |');
    push('| --- | --- | --- |');
    for (const r of rows) push(`| \`${escapeMdCell(r.logicalName)}\` | ${escapeMdCell(r.displayName || '-')} | ${escapeMdCell(r.attributeReason || '-')} |`);
    push('');
  }

  const diffTables = tableBy(['DIFFERENT']);
  push(`## 表级定义不同（${diffTables.length}）`, '');
  if (diffTables.length) {
    push('| 表逻辑名 | 属性 | 源值 | 目标值 |');
    push('| --- | --- | --- | --- |');
    for (const r of diffTables) {
      for (const d of r.differences) {
        push(`| \`${escapeMdCell(r.logicalName)}\` | ${escapeMdCell(d.label)} | ${escapeMdCell(d.source)} | ${escapeMdCell(d.target)} |`);
      }
    }
  } else push('无');
  push('');

  const changed = data.attributes.filter((a) => a.status === 'ONLY_SOURCE' || a.status === 'ONLY_TARGET' || a.status === 'DIFFERENT');
  push(`## 字段差异（${changed.length}）`, '');
  if (!changed.length) push('无', '');
  for (const kind of ['ONLY_SOURCE', 'ONLY_TARGET', 'DIFFERENT']) {
    const rows = changed.filter((a) => a.status === kind);
    if (!rows.length) continue;
    push(`### ${data.kindLabels[kind]}（${rows.length}）`, '');
    if (kind === 'DIFFERENT') {
      push('| 表 | 字段逻辑名 | 属性 | 源值 | 目标值 |');
      push('| --- | --- | --- | --- | --- |');
      for (const r of rows) {
        for (const d of r.differences) {
          push(`| \`${escapeMdCell(r.table)}\` | \`${escapeMdCell(r.logicalName)}\` | ${escapeMdCell(d.label)} | ${escapeMdCell(d.source)} | ${escapeMdCell(d.target)} |`);
        }
      }
    } else {
      push('| 表 | 字段逻辑名 | 显示名 |');
      push('| --- | --- | --- |');
      for (const r of rows) push(`| \`${escapeMdCell(r.table)}\` | \`${escapeMdCell(r.logicalName)}\` | ${escapeMdCell(r.displayName || '-')} |`);
    }
    push('');
  }

  push('## 未检查 / 无法读取（UNSUPPORTED）', '');
  if (!data.unsupported.length) push('无', '');
  if (data.unsupported.length) {
    push('| 范围 | 对象 | 原因 |');
    push('| --- | --- | --- |');
    for (const u of data.unsupported) push(`| ${escapeMdCell(u.scope)} | ${escapeMdCell(u.object || '-')} | ${escapeMdCell(u.reason || '-')} |`);
  }
  push('');

  push('## 可追溯信息', '');
  push(`- 工具：${data.tool}${data.version ? ` v${data.version}` : ''}`);
  if (data.skipped && data.skipped.tables.length) {
    push(`- 已跳过系统表（${data.skipped.tables.length}）：前缀 ${data.skipped.prefixes.join(', ')}`
      + ' — 这些表未参与对比，**不代表两侧一致**');
  }
  push(`- 源环境 MCP：${data.source ? data.source.mcpEndpoint : '-'}`);
  push(`- 目标环境 MCP：${data.target ? data.target.mcpEndpoint : '-'}`);
  push(`- 源环境表目录状态：${data.source ? `${data.source.catalogStatus}（${data.source.tableCount} 张表）` : '-'}`);
  push(`- 目标环境表目录状态：${data.target ? `${data.target.catalogStatus}（${data.target.tableCount} 张表）` : '-'}`);
  if (data.configSummary) {
    push(`- 属性白名单：${data.configSummary.attributeWhitelist.join(', ')}`);
    push(`- 忽略字段（${data.configSummary.ignoreAttributes.length}）：${data.configSummary.ignoreAttributes.join(', ')}`);
    const depthText = data.configSummary.optionsCompareDepth === 'full' ? 'full（含描述/颜色/状态）' : 'basic（值+显示名）';
    push(`- OptionSet 比较：${data.configSummary.optionsCompare ? `开启 · 深度 ${depthText}` : '关闭'}`);
  }
  push('');
  push('> 本报告不含访问令牌、连接字符串或密钥；MCP 令牌只存在于本机缓存，不写入报告。');
  push('');

  return lines.join('\n');
}

// ------------------------------------------------------------------- HTML

function chip(kind, labels) {
  return `<span class="chip k-${kind}">${escapeHtml(labels[kind] || kind)}</span>`;
}

function renderHtml(data) {
  const counts = data.counts;
  const summaryCards = ['ONLY_SOURCE', 'ONLY_TARGET', 'DIFFERENT', 'MATCH', 'UNSUPPORTED']
    .map((k) => `<div class="card k-${k}" data-kind="${k}">
      <div class="card-num">${counts.totals[k]}</div>
      <div class="card-label">${escapeHtml(data.kindLabels[k] || k)}</div>
      <div class="card-sub">表 ${counts.tables[k]} · 字段 ${counts.attributes[k]}</div>
    </div>`).join('');

  const tableRows = data.tables.map((r) => {
    const diffRows = r.differences.map((d) => `<tr class="subrow"><td></td><td></td><td class="prop">${escapeHtml(d.label)}</td><td class="mono">${escapeHtml(d.source)}</td><td class="mono">${escapeHtml(d.target)}</td><td></td></tr>`).join('');
    // A table can exist on both sides (MATCH) while its attributes were never
    // read. Show that as a second chip so "一致" cannot be misread as "verified".
    const extraChip = r.attributeStatus === 'UNSUPPORTED'
      ? '<span class="chip k-UNSUPPORTED">字段未检查</span>'
      : (r.attributeChanged > 0 ? '<span class="chip k-DIFFERENT">字段有差异</span>' : '');
    const note = r.attributeStatus === 'UNSUPPORTED'
      ? `字段未检查：${r.attributeReason || '原因未知'}`
      : (r.reason || '');
    const open = r.url
      ? ` <a class="open" href="${escapeHtml(r.url)}" target="_blank" rel="noopener" title="在${r.urlEnv === 'source' ? '源' : '目标'}环境的 Dataverse 中打开">打开</a>`
      : '';
    // MATCH rows are hidden by default: on a real environment they dominate the
    // table and bury the handful of rows a reader actually needs.
    const cls = r.status === 'MATCH' ? 'row hidden' : 'row';
    const stats = r.attributeCount
      ? `${r.attributeCount} 个字段 · 差异 ${r.attributeChanged} · 未检查 ${r.attributeUnsupported}`
      : '';
    return `<tr class="${cls}" data-kind="${r.status}" data-scope="table" data-name="${escapeHtml((r.logicalName || '').toLowerCase())}">
      <td class="mono strong">${escapeHtml(r.logicalName || '(表目录)')}${open}<div class="muted">${escapeHtml(r.displayName || '')}</div></td>
      <td>${chip(r.status, data.kindLabels)}${extraChip ? ` ${extraChip}` : ''}</td>
      <td class="muted">${escapeHtml(note)}${stats ? `<div class="tiny muted">${escapeHtml(stats)}</div>` : ''}</td>
      <td class="muted tiny"></td>
      <td class="muted tiny"></td>
      <td class="muted tiny">${escapeHtml(r.reason || '')}</td>
    </tr>${diffRows}`;
  }).join('');

  const attrRows = data.attributes.map((r) => {
    const diffRows = r.differences.map((d) => `<tr class="subrow"><td></td><td></td><td class="prop">${escapeHtml(d.label)}</td><td class="mono">${escapeHtml(d.source)}</td><td class="mono">${escapeHtml(d.target)}</td><td></td></tr>`).join('');
    const cls = r.status === 'MATCH' ? 'row hidden' : 'row';
    const note = r.reason || (r.differences.length ? `${r.differences.length} 项属性差异` : '');
    return `<tr class="${cls}" data-kind="${r.status}" data-scope="attribute" data-name="${escapeHtml((r.logicalName || '').toLowerCase())}" data-table="${escapeHtml((r.table || '').toLowerCase())}">
      <td class="mono strong">${escapeHtml(r.logicalName || '(整表)')}<div class="muted">${escapeHtml(r.table || '')}${r.displayName ? ` · ${escapeHtml(r.displayName)}` : ''}</div></td>
      <td>${chip(r.status, data.kindLabels)}</td>
      <td class="muted tiny">${escapeHtml(note)}</td>
      <td class="muted tiny"></td>
      <td class="muted tiny"></td>
      <td class="muted tiny"></td>
    </tr>${diffRows}`;
  }).join('');

  const skippedRows = data.skipped.tables.map((t) => `<tr><td class="mono">${escapeHtml(t.logicalName)}</td><td class="muted">${escapeHtml(t.displayName || '-')}</td><td class="muted">${t.sides.map((s) => (s === 'source' ? '源' : '目标')).join(' / ')}</td></tr>`).join('');

  const unsupportedRows = data.unsupported.map((u) => `<tr><td class="mono">${escapeHtml(u.scope)}</td><td class="mono">${escapeHtml(u.object || '-')}</td><td>${escapeHtml(u.reason || '-')}</td></tr>`).join('');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dataverse 环境对比报告 — ${escapeHtml(data.source ? data.source.name : '')} → ${escapeHtml(data.target ? data.target.name : '')}</title>
<style>
  :root {
    --bg:#0f1115; --panel:#171a21; --panel2:#1e222b; --line:#2a2f3a;
    --fg:#e7ebf3; --muted:#98a2b3; --src:#7aa2f7; --tgt:#9ece6a;
    --onlysrc:#f7768e; --onlytgt:#e0af68; --diff:#bb9af7; --match:#7dcfff; --unsup:#8b93a7;
  }
  * { box-sizing:border-box; }
  body { margin:0; padding:28px; background:var(--bg); color:var(--fg);
         font:14px/1.6 "Segoe UI","Microsoft YaHei",system-ui,sans-serif; }
  h1 { font-size:20px; margin:0 0 6px; }
  h2 { font-size:15px; margin:30px 0 10px; text-transform:uppercase; letter-spacing:.06em; color:var(--muted); }
  .meta { color:var(--muted); font-size:13px; }
  .meta b { color:var(--fg); font-weight:600; }
  .banner { margin:16px 0 0; padding:12px 14px; border-radius:8px; background:var(--panel);
            border-left:3px solid var(--diff); font-size:13px; }
  .envs { display:flex; gap:14px; flex-wrap:wrap; margin-top:16px; }
  .env { flex:1 1 320px; background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:12px 14px; }
  .env .tag { font-size:11px; letter-spacing:.08em; text-transform:uppercase; color:var(--muted); }
  .env .url { font-family:ui-monospace,Consolas,monospace; font-size:13px; margin-top:4px; word-break:break-all; }
  .env.src { border-top:2px solid var(--src); }
  .env.tgt { border-top:2px solid var(--tgt); }
  .cards { display:flex; gap:12px; flex-wrap:wrap; margin-top:14px; }
  .card { flex:1 1 150px; background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:12px 14px; }
  .card-num { font-size:26px; font-weight:700; font-variant-numeric:tabular-nums; }
  .card-label { font-size:12px; color:var(--muted); margin-top:2px; }
  .card-sub { font-size:11px; color:var(--muted); opacity:.8; margin-top:4px; }
  .card.k-ONLY_SOURCE .card-num { color:var(--onlysrc); }
  .card.k-ONLY_TARGET .card-num { color:var(--onlytgt); }
  .card.k-DIFFERENT .card-num { color:var(--diff); }
  .card.k-MATCH .card-num { color:var(--match); }
  .card.k-UNSUPPORTED .card-num { color:var(--unsup); }
  .toolbar { display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin:18px 0 10px; }
  .toolbar button { background:var(--panel2); color:var(--fg); border:1px solid var(--line);
                    border-radius:999px; padding:6px 13px; font-size:12px; cursor:pointer; }
  .toolbar button.active { border-color:var(--src); color:var(--src); }
  .toolbar input { flex:1 1 220px; min-width:180px; background:var(--panel2); color:var(--fg);
                   border:1px solid var(--line); border-radius:8px; padding:7px 11px; font-size:13px; }
  .toolbar .count { color:var(--muted); font-size:12px; }
  .toolbar .sep { flex:0 0 1px; align-self:stretch; background:var(--line); margin:0 2px; }
  table { width:100%; border-collapse:collapse; background:var(--panel); border-radius:10px; overflow:hidden; }
  th { text-align:left; font-size:11px; letter-spacing:.07em; text-transform:uppercase; color:var(--muted);
       background:var(--panel2); padding:9px 12px; border-bottom:1px solid var(--line); font-weight:600; }
  td { padding:9px 12px; border-bottom:1px solid var(--line); vertical-align:top; }
  tr.subrow td { background:rgba(255,255,255,.02); padding-top:4px; padding-bottom:4px; }
  tr.subrow .prop { color:var(--muted); font-size:12px; }
  .mono { font-family:ui-monospace,Consolas,monospace; font-size:12.5px; overflow-wrap:anywhere; }
  a.open { color:var(--src); text-decoration:none; font-size:11px; font-weight:400;
           margin-left:6px; border-bottom:1px dotted currentColor; white-space:nowrap; }
  a.open:hover { color:#fff; }
  .strong { font-weight:600; }
  .muted { color:var(--muted); }
  .tiny { font-size:11.5px; }
  .chip { display:inline-block; padding:2px 9px; border-radius:999px; font-size:11px; border:1px solid; white-space:nowrap; }
  .chip.k-ONLY_SOURCE { color:var(--onlysrc); border-color:var(--onlysrc); }
  .chip.k-ONLY_TARGET { color:var(--onlytgt); border-color:var(--onlytgt); }
  .chip.k-DIFFERENT { color:var(--diff); border-color:var(--diff); }
  .chip.k-MATCH { color:var(--match); border-color:var(--match); }
  .chip.k-UNSUPPORTED { color:var(--unsup); border-color:var(--unsup); }
  .hidden { display:none !important; }
  .empty { color:var(--muted); padding:14px 4px; font-size:13px; }
  .note { margin-top:26px; padding:12px 14px; border:1px dashed var(--line); border-radius:8px;
          color:var(--muted); font-size:12px; }
</style>
</head>
<body>
  <h1>Dataverse 环境元数据对比报告</h1>
  <div class="meta">
    生成时间 <b>${escapeHtml(formatLocal(data.generatedAt))}</b>（北京时间） ·
    状态 <b>${escapeHtml(data.status)}</b> — ${escapeHtml(STATUS_TEXT_EN[data.status] || '')} ·
    耗时 <b>${(data.durationMs / 1000).toFixed(1)}s</b> ·
    工具 <b>${escapeHtml(data.tool)}${data.version ? ` v${escapeHtml(data.version)}` : ''}</b>
  </div>

  <div class="envs">
    <div class="env src">
      <div class="tag">源环境 Source</div>
      <div class="url">${escapeHtml(data.source ? data.source.environmentUrl : '-')}</div>
      <div class="muted tiny">${escapeHtml(data.source ? data.source.name : '')} · 表目录 ${escapeHtml(data.source ? String(data.source.catalogStatus) : '-')} · ${data.source ? data.source.tableCount : '-'} 张表</div>
    </div>
    <div class="env tgt">
      <div class="tag">目标环境 Target</div>
      <div class="url">${escapeHtml(data.target ? data.target.environmentUrl : '-')}</div>
      <div class="muted tiny">${escapeHtml(data.target ? data.target.name : '')} · 表目录 ${escapeHtml(data.target ? String(data.target.catalogStatus) : '-')} · ${data.target ? data.target.tableCount : '-'} 张表</div>
    </div>
  </div>

  <div class="banner">
    本报告为<b>只读</b>元数据对比，未对任何环境执行写入或同步。
    「未检查 / 无法读取」表示该对象没有被成功读取，<b>不代表</b>两侧一致；请先解决读取原因再下结论。
  </div>

  <h2>汇总</h2>
  <div class="cards">${summaryCards}</div>

  <h2>差异明细</h2>
  <div class="toolbar">
    <button data-filter="changed" class="active">只看差异</button>
    <button data-filter="all">全部</button>
    <button data-filter="ONLY_SOURCE">仅源环境有</button>
    <button data-filter="ONLY_TARGET">仅目标环境有</button>
    <button data-filter="DIFFERENT">定义不同</button>
    <button data-filter="UNSUPPORTED">未检查</button>
    <button data-filter="MATCH">一致</button>
    <span class="sep"></span>
    <button data-scope="all" class="active">表 + 字段</button>
    <button data-scope="table">只看表</button>
    <button data-scope="attribute">只看字段</button>
    <button id="csv">导出 CSV</button>
    <input id="q" type="search" placeholder="搜索表名 / 字段名…">
    <span class="count" id="count"></span>
  </div>
  <div class="muted tiny" style="margin:-4px 0 10px">默认隐藏「一致」行（当前 <span id="matchCount">0</span> 行），切到「全部」或「一致」可展开。</div>

  <table id="tbl">
    <thead>
      <tr>
        <th style="width:24%">对象</th>
        <th style="width:13%">差异类型</th>
        <th style="width:20%">说明 / 属性</th>
        <th style="width:18%">源值</th>
        <th style="width:18%">目标值</th>
        <th style="width:7%">原因</th>
      </tr>
    </thead>
    <tbody>
      ${tableRows || ''}
      ${attrRows || ''}
    </tbody>
  </table>
  <div class="empty hidden" id="empty">当前筛选条件下没有记录。</div>

  <h2>未检查 / 无法读取（UNSUPPORTED）</h2>
  ${data.unsupported.length
    ? `<table><thead><tr><th style="width:22%">范围</th><th style="width:22%">对象</th><th>原因</th></tr></thead><tbody>${unsupportedRows}</tbody></table>`
    : '<div class="empty">无 —— 本次对比中所有对象都成功读取。</div>'}

  ${data.skipped.tables.length ? `
  <h2>已跳过（${data.skipped.tables.length}）</h2>
  <div class="muted tiny" style="margin:-4px 0 8px">
    以下表匹配 <code>compare.tables.ignoreSystemPrefixes</code>（${escapeHtml(data.skipped.prefixes.join(', '))}），
    默认不参与对比。把它们算作「一致」是错的——它们只是<b>没有检查</b>。需要纳入时把该配置设为 <code>[]</code>。
  </div>
  <table><thead><tr><th style="width:40%">表逻辑名</th><th style="width:32%">显示名</th><th>存在于</th></tr></thead><tbody>${skippedRows}</tbody></table>` : ''}

  <h2>可追溯信息</h2>
  <table>
    <tbody>
      <tr><td class="muted" style="width:22%">源环境 MCP</td><td class="mono">${escapeHtml(data.source ? data.source.mcpEndpoint : '-')}</td></tr>
      <tr><td class="muted">目标环境 MCP</td><td class="mono">${escapeHtml(data.target ? data.target.mcpEndpoint : '-')}</td></tr>
      <tr><td class="muted">源环境租户</td><td class="mono">${escapeHtml(data.source ? data.source.tenantId || '-' : '-')}</td></tr>
      <tr><td class="muted">目标环境租户</td><td class="mono">${escapeHtml(data.target ? data.target.tenantId || '-' : '-')}</td></tr>
      ${data.configSummary ? `
      <tr><td class="muted">属性白名单</td><td class="mono">${escapeHtml(data.configSummary.attributeWhitelist.join(', '))}</td></tr>
      <tr><td class="muted">忽略字段</td><td class="mono">${escapeHtml(data.configSummary.ignoreAttributes.join(', '))}</td></tr>
      <tr><td class="muted">OptionSet 比较</td><td>${data.configSummary.optionsCompare ? `开启（深度：${escapeHtml(data.configSummary.optionsCompareDepth || 'basic')}）` : '关闭'}</td></tr>` : ''}
    </tbody>
  </table>

  <div class="note">
    报告不含访问令牌、连接字符串或密钥；Dataverse MCP 令牌仅保存在本机 .cache 目录，不进入报告正文。
    如某行显示「未检查」，请查看上方原因列——那通常是 MCP 能力缺失、权限不足或网络失败，而不是「两边一样」。
  </div>

<script>
var REPORT_CSV_HEADER = ${JSON.stringify(CSV_HEADER)};
var REPORT_CSV_ROWS = ${JSON.stringify(buildCsvRows(data)).replace(/</g, '\\u003c')};
(function () {
  var rows = Array.prototype.slice.call(document.querySelectorAll('#tbl tbody tr.row'));
  var kind = 'changed';
  var scope = 'all';
  var q = '';

  var matchRows = rows.filter(function (r) { return r.getAttribute('data-kind') === 'MATCH'; }).length;
  document.getElementById('matchCount').textContent = String(matchRows);

  function matchesFilter(k, sc, name, table) {
    var okKind = kind === 'all' || (kind === 'changed' ? k !== 'MATCH' : k === kind);
    var okScope = scope === 'all' || sc === scope;
    var okText = !q || name.indexOf(q) >= 0 || table.indexOf(q) >= 0;
    return okKind && okScope && okText;
  }

  function apply() {
    var shown = 0;
    rows.forEach(function (row) {
      var show = matchesFilter(
        row.getAttribute('data-kind'),
        row.getAttribute('data-scope'),
        row.getAttribute('data-name') || '',
        row.getAttribute('data-table') || ''
      );
      row.classList.toggle('hidden', !show);
      var next = row.nextElementSibling;
      while (next && next.classList.contains('subrow')) {
        next.classList.toggle('hidden', !show);
        next = next.nextElementSibling;
      }
      if (show) shown++;
    });
    document.getElementById('count').textContent = shown + ' / ' + rows.length + ' 行';
    document.getElementById('empty').classList.toggle('hidden', shown !== 0);
  }

  document.querySelectorAll('[data-filter]').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('[data-filter]').forEach(function (x) { x.classList.remove('active'); });
      b.classList.add('active');
      kind = b.getAttribute('data-filter');
      apply();
    });
  });
  document.querySelectorAll('[data-scope]').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('[data-scope]').forEach(function (x) { x.classList.remove('active'); });
      b.classList.add('active');
      scope = b.getAttribute('data-scope');
      apply();
    });
  });
  document.getElementById('q').addEventListener('input', function (e) {
    q = (e.target.value || '').toLowerCase().trim();
    apply();
  });
  document.getElementById('csv').addEventListener('click', function () {
    var out = [REPORT_CSV_HEADER];
    REPORT_CSV_ROWS.forEach(function (entry) {
      if (matchesFilter(entry.kind, entry.scope, entry.name, entry.table)) {
        entry.lines.forEach(function (l) { out.push(l); });
      }
    });
    var blob = new Blob(['\\ufeff' + out.join('\\r\\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'dataverse-compare.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  });
  apply();
})();
</script>
</body>
</html>`;
}

module.exports = {
  redact,
  escapeHtml,
  escapeMdCell,
  formatLocal,
  formatValue,
  propertyLabel,
  buildReportData,
  renderMarkdown,
  renderHtml,
  renderCsv,
  tableUrl,
  PROPERTY_LABELS,
};
