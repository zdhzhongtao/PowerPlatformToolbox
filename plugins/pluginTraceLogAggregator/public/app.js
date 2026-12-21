'use strict';

/* Plugin Trace Log 聚合器 — 原生前端（零构建）。
 * 所有插件自身 API 请求均使用相对路径（api/...），确保在挂载前缀下正确解析。
 */

const $ = (id) => document.getElementById(id);

let cfgData = null;
let connected = false;
let connection = null;
let lastResult = null;
let lastTimeline = [];
let lastTimelineCorrelationId = '';
let lastTimelineSource = '';
let lastTimelineFromEnv = false;
let selectedRecord = null;
let clusterPage = 0;
let recordPage = 0;
let expandedClusterKeys = new Set();
let activeQueryAbort = null;
let lastOfflineFile = null; // { content, filename, size }
let pendingConfirmAction = null;

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// ---- 插件 API 一律走相对路径（禁止硬编码根路径） ----
function apiUrl(name) {
  return `api/${String(name).replace(/^\/+/, '')}`;
}

async function api(name, opts) {
  const res = await fetch(apiUrl(name), opts);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = { error: text.slice(0, 300) }; }
  if (!res.ok) {
    const err = new Error((data && data.error) || `HTTP ${res.status}`);
    err.status = res.status;
    err.kind = data && data.kind;
    err.hint = data && data.hint;
    throw err;
  }
  return data;
}

let toastTimer = null;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
}

// ---- 前端密钥掩码（与后端 redact.js 保持一致；默认开启，可切换） ----
function redactOn() {
  return Boolean($('redactToggle') && $('redactToggle').checked);
}

const SECRET_KEY_NAMES = 'password|passwd|pwd|client[_-]?secret|app[_-]?secret|secret|api[_-]?key|apikey|access[_-]?key|accountkey|sharedaccesskey|sharedaccesssignature|sas|access[_-]?token|refresh[_-]?token|id[_-]?token|token';
const QUOTED_SECRET_RE = new RegExp(`((?:["']?)(?:${SECRET_KEY_NAMES})(?:["']?)\\s*[:=]\\s*)(["'])((?:\\\\.|(?!\\2)[^\\r\\n])+?)\\2`, 'gi');
const UNQUOTED_SECRET_RE = new RegExp(`((?:["']?)(?:${SECRET_KEY_NAMES})(?:["']?)\\s*[:=]\\s*)([^"'\\s;&,}\\r\\n]+)`, 'gi');

function redactSecrets(text, enabled) {
  let out = String(text == null ? '' : text);
  if (!enabled || !out) return out;
  out = out.replace(/(\bBearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1******');
  out = out.replace(/(\bBasic\s+)[A-Za-z0-9+/]+=*/gi, '$1******');
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '******');
  out = out.replace(QUOTED_SECRET_RE, '$1$2******$2');
  out = out.replace(UNQUOTED_SECRET_RE, '$1******');
  return out;
}

function redactDeep(value, enabled) {
  if (!enabled) return value;
  if (typeof value === 'string') return redactSecrets(value, true);
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, true));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v, true);
    return out;
  }
  return value;
}

function normalizeCorrelationId(v) {
  return String(v == null ? '' : v).replace(/^\{/, '').replace(/\}$/, '').trim().toLowerCase();
}

function fmtNum(v, digits = 2) {
  if (v == null || v === '' || !Number.isFinite(Number(v))) return '-';
  const n = Number(v);
  return Number.isInteger(n) ? String(n) : n.toFixed(digits);
}

function fmtTime(v) {
  if (!v) return '-';
  return String(v).replace('T', ' ').replace(/\.\d+Z$/, 'Z');
}

function fmtLabelOrCode(label, code) {
  if (label != null && String(label).trim() !== '') return String(label);
  if (code != null && String(code).trim() !== '') return String(code);
  return '-';
}

function fmtBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function mdFenceFor(text) {
  const runs = String(text || '').match(/`+/g) || [];
  const longest = runs.reduce((m, r) => Math.max(m, r.length), 0);
  return '`'.repeat(Math.max(3, longest + 1));
}

function copyText(text, label) {
  if (!navigator.clipboard || !navigator.clipboard.writeText) {
    toast('当前浏览器环境不支持剪贴板 API，请手动复制');
    return;
  }
  navigator.clipboard.writeText(String(text || ''))
    .then(() => toast(label || '已复制'))
    .catch(() => toast('复制失败'));
}

// ---- 连接状态 ----
function renderConnection() {
  const bar = $('connBar');
  const text = $('connText');
  bar.classList.remove('idle', 'ok', 'bad');
  if (!cfgData) {
    bar.classList.add('idle');
    text.textContent = '正在检查工作台连接状态…';
    return;
  }
  if (!cfgData.hostedInToolbox) {
    bar.classList.add('idle');
    text.textContent = '独立运行模式（未检测到工作台环境）：在线查询不可用，请直接使用「离线导入（JSON/CSV）」。';
    return;
  }
  if (connected && connection) {
    bar.classList.add('ok');
    const details = [connection.organizationName, connection.environmentType, connection.detectedApiVersion]
      .filter((x) => x && String(x).trim());
    const detailPart = details.length ? `（${esc(details.join(' · '))}）` : '';
    const urlPart = connection.orgUrl ? `　<span class="mono">${esc(connection.orgUrl)}</span>` : '';
    text.innerHTML = `已连接工作台环境：<b>${esc(connection.profileName || '当前环境')}</b>${detailPart}${urlPart}　·　只读查询模式`;
    return;
  }
  bar.classList.add('idle');
  text.textContent = '工作台当前尚未连接环境：在线查询需要先在顶部连接栏连接 Online 或 OP 环境；也可以直接切换到「离线导入（JSON/CSV）」完成完整聚合与报告导出。';
}

async function loadConfig({ refresh = false } = {}) {
  try {
    cfgData = await api(refresh ? 'config?refresh=1' : 'config');
    connection = cfgData.connection || null;
    connected = Boolean(cfgData.connected);
    if (cfgData.defaults) {
      if ($('maxRecords') && !$('maxRecords').dataset.touched) {
        $('maxRecords').value = cfgData.defaults.maxRecords || 5000;
      }
      if ($('redactToggle') && !$('redactToggle').dataset.touched) {
        $('redactToggle').checked = cfgData.defaults.defaultRedact !== false;
      }
      if ($('rangePreset') && !$('rangePreset').dataset.touched && cfgData.defaults.defaultWindowHours) {
        const h = Number(cfgData.defaults.defaultWindowHours);
        const opt = Array.from($('rangePreset').options).find((o) => Number(o.value) === h);
        if (opt) $('rangePreset').value = opt.value;
      }
    }
  } catch (e) {
    cfgData = { hostedInToolbox: false };
    connected = false;
    connection = null;
  }
  renderConnection();
  updateTimelineActionButtons();
}

// ---- 筛选参数 ----
function defaultPresetValue() {
  const h = cfgData && cfgData.defaults && Number(cfgData.defaults.defaultWindowHours);
  if (h) {
    const opt = Array.from($('rangePreset').options).find((o) => Number(o.value) === h);
    if (opt) return opt.value;
  }
  return '24';
}

function currentFilters() {
  const preset = $('rangePreset').value;
  const f = {
    maxRecords: $('maxRecords').value.trim() || undefined,
    entity: $('entity').value.trim(),
    message: $('message').value.trim(),
    typenameContains: $('typenameContains').value.trim(),
    correlationId: $('correlationId').value.trim(),
    errorsOnly: $('errorsOnly').checked,
    minDuration: $('minDuration').value.trim(),
    depth: $('depth').value.trim(),
  };
  if (preset === 'custom') {
    f.from = $('from').value.trim();
    f.to = $('to').value.trim();
  } else {
    f.hours = preset;
  }
  return f;
}

function applyFiltersToForm(filters) {
  const f = filters || {};
  $('from').value = '';
  $('to').value = '';
  if (f.from || f.to) {
    $('rangePreset').value = 'custom';
    $('from').value = f.from || '';
    $('to').value = f.to || '';
    $('rangePreset').dataset.touched = '1';
  } else if (f.hours != null && f.hours !== '') {
    const hours = Number(f.hours);
    const opt = Array.from($('rangePreset').options).find((o) => Number(o.value) === hours);
    if (opt) {
      $('rangePreset').value = opt.value;
    } else if (Number.isFinite(hours) && hours > 0) {
      // 模板里保存了非预设小时数时转为自定义 UTC 区间
      const to = new Date();
      const from = new Date(to.getTime() - hours * 3600 * 1000);
      $('rangePreset').value = 'custom';
      $('from').value = from.toISOString().replace(/\.\d{3}Z$/, 'Z');
      $('to').value = to.toISOString().replace(/\.\d{3}Z$/, 'Z');
    } else {
      $('rangePreset').value = defaultPresetValue();
    }
    $('rangePreset').dataset.touched = '1';
  } else {
    $('rangePreset').value = defaultPresetValue();
  }
  $('entity').value = f.entity || '';
  $('message').value = f.message || '';
  $('typenameContains').value = f.typenameContains || '';
  $('correlationId').value = f.correlationId || '';
  $('errorsOnly').checked = Boolean(f.errorsOnly);
  $('minDuration').value = f.minDuration != null ? f.minDuration : '';
  $('depth').value = f.depth != null ? f.depth : '';
  if (f.maxRecords != null && f.maxRecords !== '') {
    $('maxRecords').value = f.maxRecords;
    $('maxRecords').dataset.touched = '1';
  } else {
    $('maxRecords').value = (cfgData && cfgData.defaults && cfgData.defaults.maxRecords) || 5000;
  }
  toggleCustomRange();
}

function toggleCustomRange() {
  const custom = $('rangePreset').value === 'custom';
  document.querySelectorAll('.custom-range').forEach((el) => el.classList.toggle('hidden', !custom));
  if (custom && !$('from').value.trim() && !$('to').value.trim()) {
    const now = new Date();
    const from = new Date(now.getTime() - 24 * 3600 * 1000);
    $('from').value = from.toISOString().replace(/\.\d{3}Z$/, 'Z');
    $('to').value = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
}

function resetForm() {
  $('rangePreset').dataset.touched = '';
  $('rangePreset').value = defaultPresetValue();
  $('from').value = '';
  $('to').value = '';
  $('entity').value = '';
  $('message').value = '';
  $('typenameContains').value = '';
  $('correlationId').value = '';
  $('errorsOnly').checked = false;
  $('minDuration').value = '';
  $('depth').value = '';
  $('maxRecords').value = (cfgData && cfgData.defaults && cfgData.defaults.maxRecords) || 5000;
  $('maxRecords').dataset.touched = '';
  toggleCustomRange();
  showMsg('');
}

function showMsg(text, mode) {
  const el = $('queryMsg');
  if (!text) { el.innerHTML = ''; return; }
  if (mode === 'loading') {
    el.innerHTML = `<span class="muted"><span class="spinner"></span>${esc(text)}</span>`;
  } else if (mode === true || mode === 'error') {
    el.innerHTML = `<span class="err">${esc(text)}</span>`;
  } else {
    el.innerHTML = `<span class="ok">${esc(text)}</span>`;
  }
}

// ---- tabs ----
function switchMainTab(name) {
  document.querySelectorAll('#mainTabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  ['query', 'offline', 'templates'].forEach((n) => $('tab-' + n).classList.toggle('hidden', n !== name));
}
function switchResultTab(name) {
  document.querySelectorAll('#resultTabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.rtab === name));
  ['clusters', 'durations', 'records', 'timeline', 'detail'].forEach((n) => $('rtab-' + n).classList.toggle('hidden', n !== name));
}

// ---- 渲染主结果 ----
function updateTabBadges() {
  if (!lastResult) return;
  $('badge-clusters').textContent = String((lastResult.clusters || []).length);
  $('badge-durations').textContent = String((lastResult.durationRanking || []).length);
  $('badge-records').textContent = String((lastResult.records || []).length);
  const tlBadge = $('badge-timeline');
  if (lastTimeline.length) {
    tlBadge.textContent = String(lastTimeline.length);
    tlBadge.classList.remove('hidden');
  } else {
    tlBadge.classList.add('hidden');
  }
}

function renderAll() {
  if (!lastResult) return;
  $('resultArea').classList.remove('hidden');
  updateTabBadges();
  renderSummary();
  renderClusters();
  renderDurations();
  renderRecords();
  renderTimelineSection();
  renderDetail();
}

function renderSummary() {
  const r = lastResult;
  const s = r.summary || {};
  const total = Number(s.total || 0);
  const withExc = Number(s.withException || 0);
  const errRate = total > 0 ? `${((withExc / total) * 100).toFixed(1)}%` : '0%';
  const clustersCount = Number(s.clusters || 0);

  $('kpiGrid').innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">记录总数</div>
      <div class="kpi-val">${esc(total)}</div>
      <div class="kpi-sub">无异常 ${esc(s.withoutException ?? Math.max(0, total - withExc))} 条</div>
    </div>
    <div class="kpi-card ${withExc > 0 ? 'kpi-bad' : 'kpi-ok'}">
      <div class="kpi-label">含异常记录</div>
      <div class="kpi-val">${esc(withExc)}</div>
      <div class="kpi-sub">异常占比 ${esc(errRate)}</div>
    </div>
    <div class="kpi-card ${clustersCount > 0 ? 'kpi-bad' : ''}">
      <div class="kpi-label">异常聚类</div>
      <div class="kpi-val">${esc(clustersCount)}</div>
      <div class="kpi-sub">${clustersCount > 0 ? '按签名自动归并' : '无异常签名'}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">平均耗时 (ms)</div>
      <div class="kpi-val">${esc(fmtNum(s.avgDurationMs))}</div>
      <div class="kpi-sub">累计 ${esc(fmtNum(s.totalDurationMs))} ms</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">最大耗时 (ms)</div>
      <div class="kpi-val">${esc(fmtNum(s.maxDurationMs))}</div>
      <div class="kpi-sub">单次执行峰值</div>
    </div>
  `;

  const conn = r.meta && r.meta.hostedConnection;
  const metaParts = [
    `来源 <b>${esc(r.source === 'offline' ? '离线导入' : '在线查询')}</b>`,
  ];
  if (r.meta && r.meta.pages) metaParts.push(`分页 <b>${esc(r.meta.pages)}</b> 页`);
  if (r.meta && Number.isFinite(r.meta.elapsedMs)) metaParts.push(`查询用时 <b>${esc(r.meta.elapsedMs)}</b> ms`);
  if (r.meta && r.meta.format) metaParts.push(`格式 <b>${esc(String(r.meta.format).toUpperCase())}</b>`);
  if (r.meta && r.meta.filteredOut > 0) metaParts.push(`已过滤 <b>${esc(r.meta.filteredOut)}</b> 条`);
  if (conn && conn.orgUrl) metaParts.push(`<span class="muted">环境 ${esc(conn.orgUrl)}</span>`);
  if (r.meta && r.meta.usedFallbackSelect) metaParts.push('<span class="badge">已回退最小字段集</span>');
  $('summaryLine').innerHTML = metaParts.join('　·　');

  const trunc = $('truncNotice');
  if (r.truncated) {
    const reasonMap = { max_records: '达到最大记录数上限', time_budget: '达到时间预算', page_limit: '达到分页上限' };
    trunc.textContent = `结果已被截断（${reasonMap[r.truncatedReason] || r.truncatedReason || '上限'}）：请缩小时间范围或增加筛选条件后重试。`;
    trunc.classList.remove('hidden');
  } else {
    trunc.classList.add('hidden');
  }
  $('zeroNotice').classList.toggle('hidden', total > 0);
}

// ---- 异常聚类 ----
function sortedClusters() {
  if (!lastResult) return [];
  const mode = $('clusterSort').value;
  let list = mode === 'recent' ? (lastResult.clustersByRecent || lastResult.clusters || []) : (lastResult.clusters || []);
  const kw = ($('clusterSearch') ? $('clusterSearch').value : '').trim().toLowerCase();
  if (kw) {
    list = list.filter((c) => {
      const hay = [
        c.title, c.normalizedTitle, c.topFrame, c.signature,
        ...(c.entities || []), ...(c.messages || []), ...(c.typenames || []),
      ].join(' ').toLowerCase();
      return hay.includes(kw);
    });
  }
  return list;
}

function renderClusterExpandHtml(c, redact) {
  const sig = redact ? redactSecrets(c.signature || '-', true) : (c.signature || '-');
  const sampleExc = c.sample && c.sample.exceptiondetails ? c.sample.exceptiondetails : '';
  const members = Array.isArray(c.members) ? c.members : [];
  const previewMembers = members.slice(0, 20);
  const memberRows = previewMembers.map((m, idx) => {
    const recIdx = findRecordIndex(m.plugintracelogid, m);
    const openAttr = recIdx >= 0 ? `data-record-index="${recIdx}"` : `data-record-open="${esc(m.plugintracelogid || '')}"`;
    return `<tr>
      <td class="num">${idx + 1}</td>
      <td class="mono">${esc(fmtTime(m.createdon))}</td>
      <td>${esc(m.primaryentity || '-')}</td>
      <td>${esc(m.messagename || '-')}</td>
      <td class="num">${esc(m.depth == null ? '-' : m.depth)}</td>
      <td class="num">${esc(fmtNum(m.performanceexecutionduration))}</td>
      <td class="action-cell">
        <button class="link-btn" ${openAttr}>详情</button>
        ${m.correlationid ? `<button class="link-btn" data-timeline-open="${esc(m.correlationid)}">时间线</button>` : ''}
      </td>
    </tr>`;
  }).join('');

  return `<div class="cluster-expand">
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <div class="muted">归一化签名：<span class="mono">${esc(sig)}</span></div>
      <div class="row">
        <button class="btn btn-secondary btn-sm" data-copy-cluster="${esc(c.key)}">复制代表堆栈</button>
      </div>
    </div>
    ${renderStackHtml(sampleExc, redact)}
    ${members.length ? `<div class="cluster-members">
      <div class="muted" style="margin-bottom:6px">该聚类出现记录（共 ${esc(members.length)} 次${members.length > previewMembers.length ? `，展示最新 ${previewMembers.length} 条` : ''}）：</div>
      <div class="scroll"><table>
        <thead><tr><th class="num">#</th><th>时间 (UTC)</th><th>实体</th><th>消息</th><th class="num">深度</th><th class="num">耗时 (ms)</th><th>操作</th></tr></thead>
        <tbody>${memberRows}</tbody>
      </table></div>
    </div>` : ''}
  </div>`;
}

function renderClusters() {
  const list = sortedClusters();
  const size = Number($('clusterPageSize').value) || 20;
  const pages = Math.max(1, Math.ceil(list.length / size));
  if (clusterPage >= pages) clusterPage = pages - 1;
  if (clusterPage < 0) clusterPage = 0;
  const slice = list.slice(clusterPage * size, clusterPage * size + size);
  const redact = redactOn();
  const body = $('clusterBody');
  if (!list.length) {
    const hasSearch = Boolean($('clusterSearch') && $('clusterSearch').value.trim());
    body.innerHTML = `<tr><td colspan="9" class="empty">${hasSearch ? '没有匹配搜索条件的异常聚类。' : '没有异常聚类（查询结果中没有含 exceptiondetails 的记录）。'}</td></tr>`;
  } else {
    body.innerHTML = slice.map((c, idx) => {
      const i = clusterPage * size + idx;
      const expanded = expandedClusterKeys.has(c.key);
      const titleText = redact ? redactSecrets(c.title || c.normalizedTitle || '-', true) : (c.title || c.normalizedTitle || '-');
      const stackLine = redact ? redactSecrets(c.topFrame || '-', true) : (c.topFrame || '-');
      const sampleIdx = findRecordIndex(c.sampleId, c.sample);
      const sampleBtnAttr = sampleIdx >= 0
        ? `data-record-index="${sampleIdx}"`
        : (c.sampleId ? `data-record-open="${esc(c.sampleId)}"` : `data-cluster-sample="${esc(c.key)}"`);
      return `<tr>
        <td class="num">${i + 1}</td>
        <td class="num"><span class="badge bad">${esc(c.count)}</span></td>
        <td class="cell-wrap">${esc(titleText)}</td>
        <td class="mono cell-wrap">${esc(stackLine)}</td>
        <td class="mono">${esc(fmtTime(c.firstSeen))}</td>
        <td class="mono">${esc(fmtTime(c.lastSeen))}</td>
        <td>${esc((c.entities || []).join(', ') || '-')}</td>
        <td>${esc((c.messages || []).join(', ') || '-')}</td>
        <td class="action-cell">
          <button class="link-btn" data-cluster-toggle="${esc(c.key)}">${expanded ? '收起堆栈' : '展开堆栈'}</button>
          <button class="link-btn" ${sampleBtnAttr}>代表记录</button>
        </td>
      </tr>
      ${expanded ? `<tr class="expand-row"><td colspan="9">${renderClusterExpandHtml(c, redact)}</td></tr>` : ''}`;
    }).join('');
  }
  $('clusterPageInfo').textContent = `第 ${clusterPage + 1} / ${pages} 页 · 共 ${list.length} 个聚类`;
  $('clusterPrevBtn').disabled = clusterPage <= 0;
  $('clusterNextBtn').disabled = clusterPage >= pages - 1;
}

// ---- 慢执行榜 ----
function renderDurations() {
  if (!lastResult) return;
  const metric = $('durationMetric') ? $('durationMetric').value : 'p95';
  const order = $('durationOrder').value;
  const topN = Number($('durationTop').value) || 0;
  const kw = ($('durationSearch') ? $('durationSearch').value : '').trim().toLowerCase();

  let rows = [...(lastResult.durationRanking || [])];
  if (kw) {
    rows = rows.filter((r) => `${r.typename || ''} ${r.messagename || ''}`.toLowerCase().includes(kw));
  }
  rows.sort((a, b) => {
    const av = a[metric];
    const bv = b[metric];
    const aHas = av != null && Number.isFinite(Number(av));
    const bHas = bv != null && Number.isFinite(Number(bv));
    if (aHas !== bHas) return aHas ? -1 : 1;
    if (aHas && bHas && Number(av) !== Number(bv)) {
      return order === 'asc' ? Number(av) - Number(bv) : Number(bv) - Number(av);
    }
    const aMax = a.max != null ? Number(a.max) : -Infinity;
    const bMax = b.max != null ? Number(b.max) : -Infinity;
    if (aMax !== bMax) return order === 'asc' ? aMax - bMax : bMax - aMax;
    if (a.count !== b.count) return b.count - a.count;
    return String(a.key || '').localeCompare(String(b.key || ''));
  });
  if (topN > 0) rows = rows.slice(0, topN);

  const maxP95 = rows.reduce((m, r) => (r.p95 != null && r.p95 > m ? r.p95 : m), 0);
  const body = $('durationBody');
  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="10" class="empty">没有匹配的耗时数据。</td></tr>';
  } else {
    body.innerHTML = rows.map((r, i) => {
      const pct = maxP95 > 0 && r.p95 != null ? Math.max(2, Math.min(100, Math.round((r.p95 / maxP95) * 100))) : 0;
      const barCls = r.p95 >= 5000 ? 'very-slow' : (r.p95 >= 1000 ? 'slow' : '');
      const slowIdx = findRecordIndex(r.slowestRecordId, null);
      const slowBtn = r.slowestRecordId
        ? `<button class="link-btn" ${slowIdx >= 0 ? `data-record-index="${slowIdx}"` : `data-record-open="${esc(r.slowestRecordId)}"`}>${esc(r.slowestRecordId.slice(0, 13))}${r.slowestRecordId.length > 13 ? '…' : ''}</button>`
        : '-';
      return `<tr>
        <td class="num">${i + 1}</td>
        <td class="mono cell-wrap">${esc(r.typename)}</td>
        <td>${esc(r.messagename)}</td>
        <td class="num">${esc(r.count)}</td>
        <td class="num">${esc(fmtNum(r.avg))}</td>
        <td class="num">${esc(fmtNum(r.p50))}</td>
        <td class="num dur-bar-cell">
          <div><b>${esc(fmtNum(r.p95))}</b></div>
          ${pct > 0 ? `<div class="dur-bar-track"><div class="dur-bar-fill ${barCls}" style="width:${pct}%"></div></div>` : ''}
        </td>
        <td class="num">${esc(fmtNum(r.max))}</td>
        <td class="num muted">${esc(fmtNum(r.constructorAvg))}</td>
        <td class="mono" title="${esc(r.slowestRecordId || '')}">${slowBtn}</td>
      </tr>`;
    }).join('');
  }

  const slowest = lastResult.slowest || [];
  $('slowestLine').innerHTML = slowest.length
    ? slowest.slice(0, 5).map((r) => {
      const idx = findRecordIndex(r.plugintracelogid, r);
      const attr = idx >= 0 ? `data-record-index="${idx}"` : `data-record-open="${esc(r.plugintracelogid || '')}"`;
      return `<button class="slow-chip" ${attr}><span>${esc(r.typename || '(未知)')} / ${esc(r.messagename || '-')}</span><b>${esc(fmtNum(r.duration))} ms</b>${r.hasException ? '<span class="badge bad">异常</span>' : ''}</button>`;
    }).join('')
    : '<span class="muted">-</span>';
}

// ---- 记录列表 ----
function indexedRecords() {
  if (!lastResult || !Array.isArray(lastResult.records)) return [];
  return lastResult.records.map((r, idx) => ({ r, idx }));
}

function filteredRecords() {
  let list = indexedRecords();
  if ($('recordErrorsOnly').checked) {
    list = list.filter(({ r }) => r.exceptiondetails && String(r.exceptiondetails).trim());
  }
  const kw = ($('recordSearch') ? $('recordSearch').value : '').trim().toLowerCase();
  if (kw) {
    list = list.filter(({ r }) => {
      const hay = [
        r.plugintracelogid, r.typename, r.messagename, r.primaryentity,
        r.correlationid, r.operationTypeLabel, r.modeLabel, r.exceptiondetails,
      ].join(' ').toLowerCase();
      return hay.includes(kw);
    });
  }
  const sort = $('recordSort').value;
  const t = (r) => {
    const v = Date.parse(r.createdon || '');
    return Number.isFinite(v) ? v : -Infinity;
  };
  if (sort === 'timeAsc') list.sort((a, b) => t(a.r) - t(b.r));
  else if (sort === 'durationDesc') {
    list.sort((a, b) => {
      const av = a.r.performanceexecutionduration;
      const bv = b.r.performanceexecutionduration;
      const aHas = typeof av === 'number' && Number.isFinite(av);
      const bHas = typeof bv === 'number' && Number.isFinite(bv);
      if (aHas !== bHas) return aHas ? -1 : 1;
      return (bv ?? -Infinity) - (av ?? -Infinity);
    });
  } else {
    list.sort((a, b) => t(b.r) - t(a.r));
  }
  return list;
}

function renderRecords() {
  if (!lastResult) return;
  const list = filteredRecords();
  const size = Number($('recordPageSize') ? $('recordPageSize').value : 50) || 50;
  const pages = Math.max(1, Math.ceil(list.length / size));
  if (recordPage >= pages) recordPage = pages - 1;
  if (recordPage < 0) recordPage = 0;
  const slice = list.slice(recordPage * size, recordPage * size + size);
  const body = $('recordBody');
  if (!list.length) {
    body.innerHTML = '<tr><td colspan="10" class="empty">没有匹配的记录。</td></tr>';
  } else {
    body.innerHTML = slice.map(({ r, idx }) => `<tr>
      <td class="mono">${esc(fmtTime(r.createdon))}</td>
      <td class="mono cell-wrap">${esc(r.typename || '-')}</td>
      <td>${esc(r.messagename || '-')}</td>
      <td>${esc(r.primaryentity || '-')}</td>
      <td>${esc(fmtLabelOrCode(r.operationTypeLabel, r.operationtype))}</td>
      <td>${esc(fmtLabelOrCode(r.modeLabel, r.mode))}</td>
      <td class="num">${esc(r.depth == null ? '-' : r.depth)}</td>
      <td class="num">${esc(fmtNum(r.performanceexecutionduration))}</td>
      <td>${r.exceptiondetails && String(r.exceptiondetails).trim() ? '<span class="badge bad">异常</span>' : '<span class="muted">-</span>'}</td>
      <td class="action-cell">
        <button class="link-btn" data-record-index="${idx}">详情</button>
        ${r.correlationid ? `<button class="link-btn" data-timeline-open="${esc(r.correlationid)}">时间线</button>` : ''}
      </td>
    </tr>`).join('');
  }
  $('recordPageInfo').textContent = `第 ${recordPage + 1} / ${pages} 页 · 共 ${list.length} 条`;
  $('recordPrevBtn').disabled = recordPage <= 0;
  $('recordNextBtn').disabled = recordPage >= pages - 1;
}

// ---- 堆栈高亮（支持英文 at ... 与中文 .NET 堆栈 在 ...） ----
const STACK_FRAME_RE = /^\s*(?:at\s+|在\s+)/i;
const STACK_FRAMEWORK_RE = /^\s*(?:at\s+|在\s+)(?:System\.|Microsoft\.|mscorlib\.|netstandard\.|lambda_method\b)/i;

function renderStackHtml(text, redact) {
  const raw = redact ? redactSecrets(text || '', true) : String(text || '');
  if (!raw.trim()) return '<div class="empty">无堆栈内容</div>';
  const lines = raw.split(/\r?\n/).map((line) => {
    const isFrame = STACK_FRAME_RE.test(line);
    const isFramework = isFrame && STACK_FRAMEWORK_RE.test(line);
    const cls = isFrame ? (isFramework ? 'stack-frame framework' : 'stack-frame business') : 'stack-frame';
    return `<pre class="${cls}">${esc(line) || ' '}</pre>`;
  }).join('');
  return `<div class="stack-box">${lines}</div>`;
}

function findRecordIndex(id, hintObj) {
  if (!lastResult || !Array.isArray(lastResult.records)) return -1;
  const records = lastResult.records;
  if (id) {
    const idx = records.findIndex((r) => r.plugintracelogid === id);
    if (idx >= 0) return idx;
  }
  if (hintObj && typeof hintObj === 'object') {
    const idx = records.findIndex((r) => (
      r.createdon === hintObj.createdon
      && r.typename === hintObj.typename
      && r.messagename === hintObj.messagename
      && r.performanceexecutionduration === hintObj.performanceexecutionduration
    ));
    if (idx >= 0) return idx;
  }
  return -1;
}

function findRecordById(id) {
  const idx = findRecordIndex(id, null);
  return idx >= 0 ? lastResult.records[idx] : null;
}

function openDetail(record) {
  selectedRecord = record;
  switchResultTab('detail');
  renderDetail();
}

function renderDetail() {
  const card = $('detailCard');
  if (!selectedRecord) {
    card.innerHTML = '<div class="empty">选择一条记录查看详情</div>';
    return;
  }
  const r = selectedRecord;
  const redact = redactOn();
  const exc = redact ? redactSecrets(r.exceptiondetails || '', true) : String(r.exceptiondetails || '');
  const msg = redact ? redactSecrets(r.messageblock || '', true) : String(r.messageblock || '');
  const rawObj = redactDeep(r.raw || r, redact);
  const rows = [
    ['PlugintraceLogId', r.plugintracelogid, false],
    ['创建时间 (UTC)', r.createdon, false],
    ['插件类型', r.typename, false],
    ['消息', r.messagename, false],
    ['实体', r.primaryentity, false],
    ['操作类型', fmtLabelOrCode(r.operationTypeLabel, r.operationtype), false],
    ['模式', fmtLabelOrCode(r.modeLabel, r.mode), false],
    ['深度', r.depth, false],
    ['执行耗时 (ms)', r.performanceexecutionduration, false],
    ['构造耗时 (ms)', r.performanceconstructorduration, false],
    ['执行开始时间', r.performanceexecutionstarttime, false],
    ['CorrelationId', r.correlationid, true],
    ['PluginStepId', r.pluginstepid, false],
    ['RequestId', r.requestid, false],
    ['PersistenceKey', r.persistencekey, false],
    ['系统创建', r.issystemcreated, false],
    ['Profile', r.profile, false],
  ];
  card.innerHTML = `
    <div class="row" style="justify-content:space-between;margin-bottom:12px">
      <div><b>记录详情</b> <span class="mono muted">${esc(r.plugintracelogid || '(无记录 ID)')}</span></div>
      <div class="row">
        <button class="btn btn-secondary btn-sm" id="detailCopyMdBtn">复制为 Markdown</button>
        ${r.correlationid ? '<button class="btn btn-secondary btn-sm" id="detailTimelineBtn">查看时间线</button>' : ''}
        ${r.recordUrl ? `<a class="btn btn-secondary btn-sm" href="${esc(r.recordUrl)}" target="_blank" rel="noopener">打开记录 ↗</a>` : ''}
      </div>
    </div>
    <dl class="detail-grid">
      ${rows.map(([k, v, copyable]) => {
        const display = v == null || v === '' ? '-' : String(v);
        const copyBtn = copyable && v ? `<button class="link-btn" data-copy-val="${esc(String(v))}">复制</button>` : '';
        return `<dt>${esc(k)}</dt><dd class="mono"><span>${esc(display)}</span>${copyBtn}</dd>`;
      }).join('')}
    </dl>
    <div style="margin-top:14px">
      <div class="detail-section-head">
        <label>ExceptionDetails（堆栈逐帧高亮：紫色为业务栈帧，灰色为框架栈帧）</label>
        ${exc ? '<button class="link-btn" id="detailCopyExcBtn">复制堆栈</button>' : ''}
      </div>
      ${renderStackHtml(r.exceptiondetails || '', redact)}
    </div>
    <div style="margin-top:14px">
      <div class="detail-section-head">
        <label>MessageBlock</label>
        ${msg ? '<button class="link-btn" id="detailCopyMsgBtn">复制 MessageBlock</button>' : ''}
      </div>
      <pre>${esc(msg || '(空)')}</pre>
    </div>
    <div style="margin-top:14px">
      <details class="raw-details">
        <summary>原始字段（JSON${redact ? ' · 已掩码' : ' · 未掩码'}）</summary>
        <pre>${esc(JSON.stringify(rawObj, null, 2))}</pre>
      </details>
    </div>
  `;
  const copyBtn = $('detailCopyMdBtn');
  if (copyBtn) copyBtn.addEventListener('click', () => copyText(recordToMarkdown(r, redact), '已复制记录 Markdown'));
  const tlBtn = $('detailTimelineBtn');
  if (tlBtn) tlBtn.addEventListener('click', () => openTimeline(r.correlationid));
  const copyExcBtn = $('detailCopyExcBtn');
  if (copyExcBtn) copyExcBtn.addEventListener('click', () => copyText(exc, '已复制异常堆栈'));
  const copyMsgBtn = $('detailCopyMsgBtn');
  if (copyMsgBtn) copyMsgBtn.addEventListener('click', () => copyText(msg, '已复制 MessageBlock'));
}

function recordToMarkdown(r, redact) {
  const exc = redact ? redactSecrets(r.exceptiondetails || '', true) : String(r.exceptiondetails || '');
  const msg = redact ? redactSecrets(r.messageblock || '', true) : String(r.messageblock || '');
  const excFence = mdFenceFor(exc);
  const msgFence = mdFenceFor(msg);
  return [
    `### ${r.typename || ''} · ${r.messagename || ''} · ${r.primaryentity || '-'}`,
    '',
    `- 记录 ID：${r.plugintracelogid || '-'}`,
    `- 时间 (UTC)：${r.createdon || '-'}`,
    `- 操作类型：${fmtLabelOrCode(r.operationTypeLabel, r.operationtype)}`,
    `- 模式：${fmtLabelOrCode(r.modeLabel, r.mode)}`,
    `- 深度：${r.depth == null ? '-' : r.depth}`,
    `- 耗时 (ms)：${fmtNum(r.performanceexecutionduration)}`,
    `- CorrelationId：${r.correlationid || '-'}`,
    r.recordUrl ? `- 记录链接：${r.recordUrl}` : null,
    '',
    '#### ExceptionDetails',
    excFence, exc || '(空)', excFence,
    '',
    '#### MessageBlock',
    msgFence, msg || '(空)', msgFence,
  ].filter((x) => x !== null).join('\n');
}

// ---- 时间线 ----
function updateTimelineActionButtons() {
  const fetchEnvBtn = $('timelineFetchEnvBtn');
  const toggleAllBtn = $('timelineToggleAllBtn');
  if (fetchEnvBtn) {
    const showFetchEnv = Boolean(connected && lastTimelineCorrelationId && !lastTimelineFromEnv);
    fetchEnvBtn.classList.toggle('hidden', !showFetchEnv);
  }
  if (toggleAllBtn) {
    toggleAllBtn.classList.toggle('hidden', !lastTimeline.length);
  }
}

function openTimeline(correlationId) {
  const cid = String(correlationId || '').trim();
  if (!cid) return;
  $('timelineInput').value = cid;
  switchResultTab('timeline');
  loadTimeline(cid, { forceEnv: false });
}

async function loadTimeline(correlationId, { forceEnv = false } = {}) {
  const cid = String(correlationId || '').trim();
  const hint = $('timelineHint');
  const body = $('timelineBody');
  if (!cid) {
    hint.textContent = '请输入 CorrelationId（GUID）后再拉取时间线。';
    return;
  }
  const normalizedCid = normalizeCorrelationId(cid);
  const local = !forceEnv && lastResult
    ? (lastResult.records || []).filter((r) => normalizeCorrelationId(r.correlationid) === normalizedCid)
    : [];
  let records = local;
  let source = '当前结果';
  let fromEnv = false;

  if (forceEnv || !local.length) {
    if (!connected) {
      lastTimeline = [];
      lastTimelineCorrelationId = cid;
      lastTimelineSource = '';
      lastTimelineFromEnv = false;
      updateTabBadges();
      updateTimelineActionButtons();
      body.innerHTML = '<div class="empty">当前结果中没有该 CorrelationId 的记录；离线模式下无法向环境追加查询。</div>';
      hint.textContent = `CorrelationId：${cid}（本地无匹配，离线模式不查询环境）`;
      return;
    }
    body.innerHTML = '<div class="empty"><span class="spinner"></span>正在按 CorrelationId 从环境拉取时间线…</div>';
    try {
      const data = await api(`timeline?correlationId=${encodeURIComponent(cid)}`);
      records = data.records || [];
      source = `环境查询（上限 ${data.limit || 200} 条）`;
      fromEnv = true;
    } catch (e) {
      body.innerHTML = `<div class="empty err">${esc(e.kind || 'ERROR')}: ${esc(e.message)}${e.hint ? `（${esc(e.hint)}）` : ''}</div>`;
      return;
    }
  }
  records = records.slice().sort((a, b) => {
    const at = Date.parse(a.createdon || '');
    const bt = Date.parse(b.createdon || '');
    return (Number.isFinite(at) ? at : 0) - (Number.isFinite(bt) ? bt : 0);
  });
  lastTimeline = records;
  lastTimelineCorrelationId = cid;
  lastTimelineSource = source;
  lastTimelineFromEnv = fromEnv;
  updateTabBadges();
  renderTimelineSection();
}

function renderTimelineSection() {
  const body = $('timelineBody');
  const hint = $('timelineHint');
  updateTimelineActionButtons();
  if (!lastTimeline.length) {
    if (lastTimelineCorrelationId) {
      hint.textContent = `CorrelationId：${lastTimelineCorrelationId}${lastTimelineSource ? ` · 来源：${lastTimelineSource}` : ''} · 共 0 条`;
      body.innerHTML = '<div class="empty">没有找到该 CorrelationId 对应的 trace 记录。</div>';
    } else {
      hint.textContent = '在「记录列表」或「异常聚类」中选择一条带 CorrelationId 的记录以展开时间线。';
      body.innerHTML = '<div class="empty">暂无时间线：在「记录列表」点击某条记录的「时间线」，或输入 CorrelationId 拉取。</div>';
    }
    return;
  }
  const cid = lastTimelineCorrelationId;
  const records = lastTimeline;
  const redact = redactOn();
  const minDepth = records.reduce((m, r) => (typeof r.depth === 'number' && r.depth < m ? r.depth : m), Infinity);
  const baseDepth = Number.isFinite(minDepth) ? minDepth : 1;

  body.innerHTML = `<div class="scroll table-wrap"><table>
    <thead><tr>
      <th class="num">#</th>
      <th>时间 (UTC)</th>
      <th>插件类型（按深度缩进）</th>
      <th>消息</th>
      <th>实体</th>
      <th class="num">深度</th>
      <th class="num">耗时 (ms)</th>
      <th>异常</th>
      <th>操作</th>
    </tr></thead>
    <tbody>${records.map((r, i) => {
      const level = typeof r.depth === 'number' ? Math.max(0, Math.min(8, r.depth - baseDepth)) : 0;
      const indentPx = level * 14;
      const prefix = level > 0 ? '<span class="depth-branch">└─</span>' : '';
      return `<tr>
        <td class="num">${i + 1}</td>
        <td class="mono">${esc(fmtTime(r.createdon))}</td>
        <td class="mono cell-wrap"><span class="depth-indent" style="padding-left:${indentPx}px">${prefix}<span>${esc(r.typename || '-')}</span></span></td>
        <td>${esc(r.messagename || '-')}</td>
        <td>${esc(r.primaryentity || '-')}</td>
        <td class="num">${esc(r.depth == null ? '-' : r.depth)}</td>
        <td class="num">${esc(fmtNum(r.performanceexecutionduration))}</td>
        <td>${r.exceptiondetails && String(r.exceptiondetails).trim() ? '<span class="badge bad">异常</span>' : '<span class="muted">否</span>'}</td>
        <td class="action-cell">
          <button class="link-btn" data-timeline-toggle="${i}">展开</button>
          <button class="link-btn" data-timeline-detail="${i}">详情</button>
        </td>
      </tr>
      <tr class="expand-row hidden" id="timeline-detail-${i}"><td colspan="9">
        <div class="mono muted" style="margin-bottom:6px">${esc(r.plugintracelogid || '(无记录 ID)')}</div>
        ${renderStackHtml(r.exceptiondetails || '', redact)}
        ${r.messageblock ? `<pre style="margin-top:8px">${esc(redact ? redactSecrets(r.messageblock, true) : r.messageblock)}</pre>` : ''}
      </td></tr>`;
    }).join('')}</tbody>
  </table></div>`;
  hint.textContent = `CorrelationId：${cid} · 来源：${lastTimelineSource || '当前结果'} · 共 ${records.length} 条（按时间正序）`;
  const toggleAllBtn = $('timelineToggleAllBtn');
  if (toggleAllBtn) toggleAllBtn.textContent = '展开全部';
}

// ---- 查询 ----
async function runQuery() {
  if (activeQueryAbort) {
    activeQueryAbort.abort();
    activeQueryAbort = null;
  }
  const btn = $('queryBtn');
  const cancelBtn = $('cancelQueryBtn');
  if (!connected) {
    await loadConfig({ refresh: true });
    if (!connected) {
      showMsg('当前未连接工作台环境：无法在线查询。请先在顶部连接栏连接环境，或使用「离线导入（JSON/CSV）」。', 'error');
      switchMainTab('offline');
      return;
    }
  }
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  activeQueryAbort = ac;
  btn.disabled = true;
  if (cancelBtn) cancelBtn.classList.remove('hidden');
  showMsg('正在查询 Dataverse plugintracelogs…', 'loading');
  try {
    const data = await api('query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(currentFilters()),
      signal: ac ? ac.signal : undefined,
    });
    lastResult = data;
    lastTimeline = [];
    lastTimelineCorrelationId = '';
    lastTimelineSource = '';
    lastTimelineFromEnv = false;
    selectedRecord = null;
    expandedClusterKeys = new Set();
    clusterPage = 0;
    recordPage = 0;
    renderAll();
    showMsg(`查询完成：${data.count || 0} 条记录，${(data.summary && data.summary.clusters) || 0} 个异常聚类（${(data.meta && data.meta.pages) || 1} 页）`);
  } catch (e) {
    if (e && e.name === 'AbortError') {
      showMsg('查询已取消', 'error');
    } else {
      showMsg(`${e.kind || 'ERROR'}: ${e.message}${e.hint ? `（${e.hint}）` : ''}`, 'error');
    }
  } finally {
    if (activeQueryAbort === ac) activeQueryAbort = null;
    btn.disabled = false;
    if (cancelBtn) cancelBtn.classList.add('hidden');
  }
}

// ---- 离线导入 ----
function updateDropZoneState() {
  const dz = $('dropZone');
  const text = $('dropZoneText');
  if (lastOfflineFile) {
    dz.classList.add('has-file');
    text.textContent = `已加载文件：${lastOfflineFile.filename || '(未命名)'}（${fmtBytes(lastOfflineFile.size)}）——可点击「解析并聚合」重新应用筛选，或拖入新文件替换`;
  } else {
    dz.classList.remove('has-file');
    text.textContent = '点击选择文件，或把 JSON / CSV 文件拖到这里';
  }
}

async function runOffline(content, filename) {
  const msg = $('offlineMsg');
  msg.innerHTML = '<span class="muted"><span class="spinner"></span>正在解析并聚合…</span>';
  try {
    const applyFilters = $('offlineApplyFilters').checked;
    const applyTime = $('offlineApplyTime') ? $('offlineApplyTime').checked : false;
    const filters = applyFilters ? { ...currentFilters(), applyFilters: true, applyTime } : null;
    const data = await api('offline', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, filename, format: 'auto', filters }),
    });
    lastResult = data;
    lastTimeline = [];
    lastTimelineCorrelationId = '';
    lastTimelineSource = '';
    lastTimelineFromEnv = false;
    selectedRecord = null;
    expandedClusterKeys = new Set();
    clusterPage = 0;
    recordPage = 0;
    renderAll();
    const parts = [
      `离线导入完成（${esc(String(data.meta && data.meta.format || '').toUpperCase())}）：${esc(data.count || 0)} 条记录，${esc((data.summary && data.summary.clusters) || 0)} 个异常聚类`,
    ];
    if (data.meta && data.meta.skipped) parts.push(`跳过 ${esc(data.meta.skipped)} 行`);
    if (data.meta && data.meta.filteredOut) parts.push(`按筛选条件过滤 ${esc(data.meta.filteredOut)} 条`);
    msg.innerHTML = `<span class="ok">${parts.join('，')}</span>`;
    switchResultTab((data.clusters && data.clusters.length) ? 'clusters' : 'records');
  } catch (e) {
    msg.innerHTML = `<span class="err">${esc(e.kind || 'ERROR')}: ${esc(e.message)}${e.hint ? `（${e.hint}）` : ''}</span>`;
  }
}

function readFileText(file) {
  if (file && typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsText(file, 'utf-8');
  });
}

async function handleOfflineFile(file) {
  if (!file) return;
  try {
    const content = await readFileText(file);
    lastOfflineFile = { content, filename: file.name || '', size: file.size || content.length };
    updateDropZoneState();
    await runOffline(content, file.name || '');
  } catch (e) {
    $('offlineMsg').innerHTML = `<span class="err">读取文件失败：${esc(e.message)}</span>`;
  }
}

// ---- 报告导出 ----
function strippedRecordsForExport(records) {
  return (records || []).map((r) => {
    const copy = { ...r };
    delete copy.raw;
    return copy;
  });
}

function exportPayload(format) {
  if (!lastResult) return null;
  const payload = {
    redact: redactOn(),
    data: {
      generatedAt: lastResult.generatedAt,
      source: lastResult.source,
      query: lastResult.query,
      truncated: lastResult.truncated,
      truncatedReason: lastResult.truncatedReason,
      summary: lastResult.summary,
      clusters: lastResult.clusters,
      durationRanking: lastResult.durationRanking,
      slowest: lastResult.slowest,
    },
    timeline: lastTimeline,
  };
  if (format === 'json') {
    payload.records = strippedRecordsForExport(lastResult.records);
  }
  return payload;
}

async function exportReport(format) {
  if (!lastResult) { toast('请先查询或离线导入'); return; }
  try {
    const payload = exportPayload(format);
    const res = await api('report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format, ...payload }),
    });
    downloadText(res.filename, res.content, res.mime);
    toast(`已导出 ${res.filename}${payload.redact ? '（已掩码）' : '（未掩码）'}`);
  } catch (e) {
    toast(`导出失败：${e.message}`);
  }
}

function snapshotJson() {
  if (!lastResult) return null;
  const redact = redactOn();
  const value = (lastResult.records || []).map((r) => ({
    plugintracelogid: r.plugintracelogid,
    createdon: r.createdon,
    typename: r.typename,
    messagename: r.messagename,
    primaryentity: r.primaryentity,
    operationtype: r.operationtype,
    mode: r.mode,
    depth: r.depth,
    performanceexecutionduration: r.performanceexecutionduration,
    performanceconstructorduration: r.performanceconstructorduration,
    performanceexecutionstarttime: r.performanceexecutionstarttime,
    exceptiondetails: redact ? redactSecrets(r.exceptiondetails || '', true) : r.exceptiondetails,
    messageblock: redact ? redactSecrets(r.messageblock || '', true) : r.messageblock,
    correlationid: r.correlationid,
    pluginstepid: r.pluginstepid,
    requestid: r.requestid,
    persistencekey: r.persistencekey,
    issystemcreated: r.issystemcreated,
    profile: r.profile,
    'operationtype@OData.Community.Display.V1.FormattedValue': r.operationTypeLabel || undefined,
    'mode@OData.Community.Display.V1.FormattedValue': r.modeLabel || undefined,
  }));
  return JSON.stringify({ value }, null, 2);
}

function downloadText(filename, content, mime) {
  const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---- 模板与模态框 ----
function openTplModal() {
  $('tplNameInput').value = '';
  $('tplDescInput').value = '';
  $('tplModalErr').classList.add('hidden');
  $('tplModalErr').textContent = '';
  $('tplModal').classList.remove('hidden');
  $('tplNameInput').focus();
}

function closeTplModal() {
  $('tplModal').classList.add('hidden');
}

function openConfirmModal(msg, onConfirm) {
  pendingConfirmAction = onConfirm;
  $('confirmModalMsg').textContent = msg;
  $('confirmModal').classList.remove('hidden');
}

function closeConfirmModal() {
  pendingConfirmAction = null;
  $('confirmModal').classList.add('hidden');
}

async function saveTemplateFromModal() {
  const name = $('tplNameInput').value.trim();
  const desc = $('tplDescInput').value.trim();
  const errEl = $('tplModalErr');
  if (!name) {
    errEl.textContent = '请输入模板名称';
    errEl.classList.remove('hidden');
    return;
  }
  const filters = currentFilters();
  delete filters.applyFilters;
  try {
    await api('templates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, description: desc, filters }),
    });
    closeTplModal();
    toast(`模板 ${name} 已保存`);
    loadTemplates();
  } catch (e) {
    errEl.textContent = `保存失败：${e.message}`;
    errEl.classList.remove('hidden');
  }
}

async function loadTemplates() {
  try {
    const data = await api('templates');
    $('tplFile').textContent = `文件: ${data.file}`;
    const badge = $('tplTabBadge');
    if (data.templates.length) {
      badge.textContent = String(data.templates.length);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
    const list = $('tplList');
    if (!data.templates.length) {
      list.innerHTML = '<div class="empty">暂无模板。可在「查询工作台」配好条件后点「保存为模板」。</div>';
      return;
    }
    list.innerHTML = data.templates.map((t) => `
      <div class="card" style="margin-bottom:8px;padding:10px 12px">
        <div class="row" style="justify-content:space-between">
          <div><b>${esc(t.name)}</b> <span class="muted">${esc(t.description || '')}</span></div>
          <div class="row">
            <button class="btn btn-secondary btn-sm" data-tpl-use="${esc(t.name)}">载入</button>
            <button class="btn btn-secondary btn-sm" data-tpl-del="${esc(t.name)}">删除</button>
          </div>
        </div>
        <div class="mono muted" style="margin-top:6px">${esc(JSON.stringify(t.filters || {}))}</div>
      </div>`).join('');
    list.querySelectorAll('[data-tpl-use]').forEach((b) => b.addEventListener('click', () => {
      const t = data.templates.find((x) => x.name === b.dataset.tplUse);
      if (!t) return;
      applyFiltersToForm(t.filters);
      switchMainTab('query');
      toast(`已载入模板 ${t.name}`);
    }));
    list.querySelectorAll('[data-tpl-del]').forEach((b) => b.addEventListener('click', () => {
      const name = b.dataset.tplDel;
      openConfirmModal(`确定要删除本地筛选模板「${name}」吗？`, async () => {
        try {
          await api('templates/' + encodeURIComponent(name), { method: 'DELETE' });
          toast(`已删除模板 ${name}`);
          loadTemplates();
        } catch (e) {
          toast(`删除失败：${e.message}`);
        }
      });
    }));
  } catch (e) {
    $('tplList').innerHTML = `<div class="empty">读取模板失败: ${esc(e.message)}</div>`;
  }
}

// ---- 事件绑定 ----
document.querySelectorAll('#mainTabs .tab').forEach((t) => t.addEventListener('click', () => switchMainTab(t.dataset.tab)));
document.querySelectorAll('#resultTabs .tab').forEach((t) => t.addEventListener('click', () => switchResultTab(t.dataset.rtab)));

$('rangePreset').addEventListener('change', () => {
  $('rangePreset').dataset.touched = '1';
  toggleCustomRange();
});
$('maxRecords').addEventListener('input', () => { $('maxRecords').dataset.touched = '1'; });
$('redactToggle').addEventListener('change', () => {
  $('redactToggle').dataset.touched = '1';
  if (lastResult) renderAll();
  toast(redactOn() ? '已开启密钥掩码' : '已关闭密钥掩码（导出/展示将显示原文）');
});

$('queryBtn').addEventListener('click', runQuery);
$('cancelQueryBtn').addEventListener('click', () => {
  if (activeQueryAbort) activeQueryAbort.abort();
});
$('resetBtn').addEventListener('click', resetForm);
$('offlineJumpBtn').addEventListener('click', () => switchMainTab('offline'));
$('refreshConnBtn').addEventListener('click', () => loadConfig({ refresh: true }).then(() => {
  toast(connected ? '已刷新连接状态（已连接）' : '已刷新连接状态（未连接）');
}));
['entity', 'message', 'typenameContains', 'correlationId', 'from', 'to', 'minDuration', 'depth', 'maxRecords'].forEach((id) => {
  $(id).addEventListener('keydown', (ev) => { if (ev.key === 'Enter') runQuery(); });
});

$('saveTplBtn').addEventListener('click', openTplModal);
$('tplModalClose').addEventListener('click', closeTplModal);
$('tplCancelBtn').addEventListener('click', closeTplModal);
$('tplSaveConfirmBtn').addEventListener('click', saveTemplateFromModal);
$('tplNameInput').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') saveTemplateFromModal(); });
$('tplDescInput').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') saveTemplateFromModal(); });
$('tplModal').addEventListener('click', (ev) => { if (ev.target === $('tplModal')) closeTplModal(); });

$('confirmCancelBtn').addEventListener('click', closeConfirmModal);
$('confirmOkBtn').addEventListener('click', async () => {
  const fn = pendingConfirmAction;
  closeConfirmModal();
  if (fn) await fn();
});
$('confirmModal').addEventListener('click', (ev) => { if (ev.target === $('confirmModal')) closeConfirmModal(); });

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    if (!$('tplModal').classList.contains('hidden')) closeTplModal();
    if (!$('confirmModal').classList.contains('hidden')) closeConfirmModal();
  }
});

$('refreshTplBtn').addEventListener('click', loadTemplates);

$('offlineApplyFilters').addEventListener('change', () => {
  $('offlineApplyTimeWrap').classList.toggle('hidden', !$('offlineApplyFilters').checked);
});
$('offlineBtn').addEventListener('click', () => {
  const file = $('offlineFile').files && $('offlineFile').files[0];
  if (file) {
    handleOfflineFile(file);
  } else if (lastOfflineFile) {
    runOffline(lastOfflineFile.content, lastOfflineFile.filename);
  } else {
    $('offlineMsg').innerHTML = '<span class="err">请选择或拖入 JSON / CSV 文件</span>';
  }
});
$('offlineFile').addEventListener('change', () => {
  const file = $('offlineFile').files && $('offlineFile').files[0];
  if (file) handleOfflineFile(file);
});
const dropZone = $('dropZone');
dropZone.addEventListener('click', () => $('offlineFile').click());
['dragenter', 'dragover'].forEach((ev) => dropZone.addEventListener(ev, (e) => {
  e.preventDefault();
  dropZone.classList.add('dragover');
}));
['dragleave', 'drop'].forEach((ev) => dropZone.addEventListener(ev, (e) => {
  e.preventDefault();
  dropZone.classList.remove('dragover');
}));
dropZone.addEventListener('drop', (e) => {
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) handleOfflineFile(file);
});

$('clusterSearch').addEventListener('input', () => { clusterPage = 0; renderClusters(); });
$('clusterSort').addEventListener('change', () => { clusterPage = 0; renderClusters(); });
$('clusterPageSize').addEventListener('change', () => { clusterPage = 0; renderClusters(); });
$('clusterPrevBtn').addEventListener('click', () => { clusterPage -= 1; renderClusters(); });
$('clusterNextBtn').addEventListener('click', () => { clusterPage += 1; renderClusters(); });

$('durationSearch').addEventListener('input', renderDurations);
$('durationMetric').addEventListener('change', renderDurations);
$('durationOrder').addEventListener('change', renderDurations);
$('durationTop').addEventListener('change', renderDurations);

$('recordSearch').addEventListener('input', () => { recordPage = 0; renderRecords(); });
$('recordSort').addEventListener('change', () => { recordPage = 0; renderRecords(); });
$('recordPageSize').addEventListener('change', () => { recordPage = 0; renderRecords(); });
$('recordErrorsOnly').addEventListener('change', () => { recordPage = 0; renderRecords(); });
$('recordPrevBtn').addEventListener('click', () => { recordPage -= 1; renderRecords(); });
$('recordNextBtn').addEventListener('click', () => { recordPage += 1; renderRecords(); });

$('exportMdBtn').addEventListener('click', () => exportReport('markdown'));
$('exportHtmlBtn').addEventListener('click', () => exportReport('html'));
$('exportJsonBtn').addEventListener('click', () => exportReport('json'));
$('exportSnapshotBtn').addEventListener('click', () => {
  const json = snapshotJson();
  if (!json) { toast('请先查询或离线导入'); return; }
  const redact = redactOn();
  const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
  downloadText(`plugin-trace-snapshot-${ts}.json`, json, 'application/json;charset=utf-8');
  toast(redact ? '已导出结果快照（已掩码）' : '已导出结果快照（未掩码）');
});

$('timelineBtn').addEventListener('click', () => loadTimeline($('timelineInput').value.trim(), { forceEnv: false }));
$('timelineFetchEnvBtn').addEventListener('click', () => {
  const cid = $('timelineInput').value.trim() || lastTimelineCorrelationId;
  if (cid) loadTimeline(cid, { forceEnv: true });
});
$('timelineToggleAllBtn').addEventListener('click', () => {
  const btn = $('timelineToggleAllBtn');
  const expand = btn.textContent === '展开全部';
  document.querySelectorAll('[id^="timeline-detail-"]').forEach((row) => row.classList.toggle('hidden', !expand));
  document.querySelectorAll('[data-timeline-toggle]').forEach((b) => { b.textContent = expand ? '收起' : '展开'; });
  btn.textContent = expand ? '收起全部' : '展开全部';
});
$('timelineInput').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') loadTimeline($('timelineInput').value.trim(), { forceEnv: false });
});

document.addEventListener('click', (e) => {
  const copyValBtn = e.target.closest('[data-copy-val]');
  if (copyValBtn) {
    copyText(copyValBtn.dataset.copyVal, '已复制');
    return;
  }
  const copyClusterBtn = e.target.closest('[data-copy-cluster]');
  if (copyClusterBtn && lastResult) {
    const key = copyClusterBtn.dataset.copyCluster;
    const c = (lastResult.clusters || []).find((x) => x.key === key);
    if (c && c.sample && c.sample.exceptiondetails) {
      copyText(redactOn() ? redactSecrets(c.sample.exceptiondetails, true) : c.sample.exceptiondetails, '已复制代表异常堆栈');
    }
    return;
  }
  const clusterToggle = e.target.closest('[data-cluster-toggle]');
  if (clusterToggle && lastResult) {
    const key = clusterToggle.dataset.clusterToggle;
    if (expandedClusterKeys.has(key)) expandedClusterKeys.delete(key);
    else expandedClusterKeys.add(key);
    renderClusters();
    return;
  }
  const clusterSample = e.target.closest('[data-cluster-sample]');
  if (clusterSample && lastResult) {
    const key = clusterSample.dataset.clusterSample;
    const c = (lastResult.clusters || []).find((x) => x.key === key);
    if (c) {
      const sample = c.sample || {
        plugintracelogid: c.sampleId || '', createdon: c.lastSeen, typename: (c.typenames && c.typenames[0]) || '',
        messagename: (c.messages && c.messages[0]) || '', primaryentity: (c.entities || [])[0] || '', depth: null,
        performanceexecutionduration: null, exceptiondetails: c.sampleStack || '', messageblock: '', correlationid: '',
      };
      openDetail(findRecordById(c.sampleId) || sample);
    }
    return;
  }
  const recIdxBtn = e.target.closest('[data-record-index]');
  if (recIdxBtn && lastResult && Array.isArray(lastResult.records)) {
    const idx = Number(recIdxBtn.dataset.recordIndex);
    if (Number.isInteger(idx) && idx >= 0 && idx < lastResult.records.length) {
      openDetail(lastResult.records[idx]);
      return;
    }
  }
  const recordBtn = e.target.closest('[data-record-open]');
  if (recordBtn) {
    const id = recordBtn.dataset.recordOpen;
    const rec = findRecordById(id);
    if (rec) openDetail(rec);
    else toast('当前结果中没有找到该记录的完整信息');
    return;
  }
  const tlOpen = e.target.closest('[data-timeline-open]');
  if (tlOpen) {
    openTimeline(tlOpen.dataset.timelineOpen);
    return;
  }
  const tlDetail = e.target.closest('[data-timeline-detail]');
  if (tlDetail) {
    const idx = Number(tlDetail.dataset.timelineDetail);
    if (Number.isInteger(idx) && idx >= 0 && idx < lastTimeline.length) {
      openDetail(lastTimeline[idx]);
    }
    return;
  }
  const tlToggle = e.target.closest('[data-timeline-toggle]');
  if (tlToggle) {
    const row = $('timeline-detail-' + tlToggle.dataset.timelineToggle);
    if (row) {
      const hidden = row.classList.toggle('hidden');
      tlToggle.textContent = hidden ? '展开' : '收起';
    }
  }
});

window.addEventListener('message', (ev) => {
  if (ev.origin !== window.location.origin) return;
  if (ev.data && ev.data.type === 'toolbox:connection-changed') {
    loadConfig({ refresh: true });
  }
});

(async () => {
  toggleCustomRange();
  await loadConfig();
  if (window.parent && window.parent !== window) {
    try { window.parent.postMessage({ type: 'toolbox:ready' }, window.location.origin); } catch (e) { /* ignore */ }
  }
  loadTemplates();
})();
