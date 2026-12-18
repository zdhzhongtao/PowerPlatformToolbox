'use strict';

/* 解决方案发布检查器 - 原生前端，无构建、无外部依赖。 */

const SOURCE_LABELS_FALLBACK = {
  config: '配置',
  snapshot: '快照',
  mcp: 'MCP',
  manual: '人工',
  file: '证据文件',
  none: '无',
};

const state = {
  configPath: '',
  snapshotPath: '',
  outputDir: '',
  manualResultsPath: '',
  live: false,
  doc: null,
  validation: null,
  manualItems: [],
  manualData: null,
  pendingConfirmId: null,
  filters: { category: '', status: '', blocking: '', query: '' },
  busy: false,
  exporting: false,
  // 由 /api/defaults 下发；缺失时回退到英文原始类别，不影响筛选逻辑
  categoryLabels: {},
  sourceLabels: SOURCE_LABELS_FALLBACK,
};

const $ = (id) => document.getElementById(id);

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

/* 表格里按本地时间显示（完整 ISO 值放在 title 上），避免时间列被挤爆。 */
function formatTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

let toastTimer = null;
function toast(message, isError) {
  const el = $('toast');
  el.textContent = message;
  el.className = `show${isError ? ' error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, isError ? 6000 : 2600);
}

const API_BASE = new URL('.', window.location.href).pathname.replace(/\/+$/, '');
function resolveApiUrl(url) {
  if (typeof url === 'string' && url.startsWith('/api/')) return `${API_BASE}${url}`;
  return url;
}

async function api(url, body) {
  const res = await fetch(resolveApiUrl(url), {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok || !data || data.ok === false) {
    const err = (data && data.error) || {};
    const e = new Error(err.message || `HTTP ${res.status}`);
    e.code = err.code || 'HTTP_ERROR';
    e.hint = err.hint || null;
    e.errors = err.errors || null;
    throw e;
  }
  return data;
}

function payload(extra = {}) {
  const body = {
    configPath: $('config-path').value.trim(),
    snapshotPath: $('snapshot-path').value.trim() || null,
    live: $('opt-live').checked,
    ...extra,
  };
  if (state.outputDir && body.outputDir === undefined) body.outputDir = state.outputDir;
  if (state.manualResultsPath && body.manualResultsPath === undefined) body.manualResultsPath = state.manualResultsPath;
  return body;
}

/* ------------------------------ validate ------------------------------ */

async function validateConfig(opts = {}) {
  const configPath = $('config-path').value.trim();
  if (!configPath) { toast('请先填写发布配置路径', true); return false; }
  try {
    const data = await api('/api/validate', { configPath });
    state.validation = data;
    state.configPath = configPath;

    if (!data.valid) {
      $('config-hint').innerHTML = `<span style="color:var(--fail)">${data.errors.length} 处配置错误</span>`;
      $('meta').innerHTML = `<div class="empty">配置无效：${esc(data.errors[0].path)} ${esc(data.errors[0].message)}</div>`;
      $('warnings').innerHTML = data.errors
        .map((e) => `<div class="warn" style="border-left-color:var(--fail);background:var(--fail-bg)"><b>${esc(e.code)}</b>${esc(e.path)}：${esc(e.message)}</div>`)
        .join('');
      $('manual').innerHTML = '<div class="empty">配置无效，先修正后再检查</div>';
      toast('配置校验失败', true);
      return false;
    }

    $('config-hint').innerHTML = `<span style="color:var(--pass)">配置有效</span>`;
    renderMeta(data.summary, null);
    renderWarnings(data.warnings, null);
    if (!opts.skipManual) await loadManual();
    return true;
  } catch (e) {
    $('config-hint').innerHTML = `<span style="color:#b3261e">${esc(e.message)}</span>`;
    toast(e.hint ? `${e.message}（${e.hint}）` : e.message, true);
    return false;
  }
}

function renderMeta(summary, doc) {
  if (!summary) { $('meta').innerHTML = '<div class="empty">尚未校验配置</div>'; return; }
  const env = summary.target && summary.target.environment ? summary.target.environment : {};
  const sol = summary.solution || {};
  const counts = summary.counts || {};
  const ds = doc && doc.dataSource ? doc.dataSource : null;

  const rows = [
    ['解决方案', `${sol.displayName || ''} (${sol.uniqueName || ''})`],
    ['版本', sol.version || '未指定'],
    ['目标环境', env.name || env.id || '(未填写)'],
    ['环境地址', env.url || '未提供'],
    ['Flow 清单', String(counts.flows || 0)],
    ['环境变量', String(counts.environmentVariables || 0)],
    ['连接引用', String(counts.connectionReferences || 0)],
    ['人工事项', String(counts.manualItems || 0)],
  ];
  if (ds) {
    rows.push(['数据来源', `${ds.label || ''}`]);
    if (ds.path) rows.push(['快照', ds.path]);
    if (ds.capability && ds.capability.note) rows.push(['能力', ds.capability.note]);
    rows.push(['生成时间', doc.generatedAt]);
  }
  $('meta').innerHTML = rows
    .map(([k, v]) => `<div class="meta-row"><span>${esc(k)}</span><span>${esc(v)}</span></div>`)
    .join('');

  if (summary.checks) {
    $('rules-panel').hidden = false;
    $('rules-body').innerHTML = Object.entries(summary.checks)
      .map(([k, v]) => `<div class="meta-row"><span>${esc(k)}</span><span>${v.enabled ? '启用' : '禁用'} · ${v.blocking ? '阻断' : '非阻断'}</span></div>`)
      .join('');
  }
}

function renderWarnings(warnings, extra) {
  const all = (warnings || []).concat(extra || []);
  $('warnings').innerHTML = all
    .map((w) => `<div class="warn"><b>${esc(w.code)}</b>${esc(w.path || '')}：${esc(w.message)}</div>`)
    .join('');
}

/* --------------------------------- run -------------------------------- */

async function runChecks() {
  if (state.busy) return;
  const ok = await validateConfig({ skipManual: true });
  if (!ok) return;

  state.busy = true;
  $('btn-run').disabled = true;
  $('btn-run').textContent = '检查中…';
  try {
    const data = await api('/api/run', payload());
    state.doc = data.doc;
    renderResult(data.doc);
    await loadManual();
    $('btn-export-html').disabled = false;
    $('btn-export-json').disabled = false;
    toast(`检查完成：${data.doc.summary.verdict}`);
  } catch (e) {
    state.doc = null;
    $('verdict-wrap').innerHTML = '';
    $('stats').innerHTML = '';
    $('result-count').textContent = '';
    $('btn-export-html').disabled = true;
    $('btn-export-json').disabled = true;
    $('results').innerHTML = `<div class="empty">检查失败：${esc(e.message)}</div>`;
    toast(e.hint ? `${e.message}（${e.hint}）` : e.message, true);
  } finally {
    state.busy = false;
    $('btn-run').disabled = false;
    $('btn-run').textContent = '执行检查';
  }
}

function renderResult(doc) {
  const v = doc.summary.verdict;
  const cls = v === 'PASS' ? 'pass' : v === 'FAIL' ? 'fail' : 'pending';
  const label = v === 'PASS' ? '通过 PASS' : v === 'FAIL' ? '失败 FAIL' : '待确认 PENDING';
  $('verdict-wrap').innerHTML = `<div class="verdict ${cls}">
      <div class="label">${esc(label)}</div>
      <div class="why">${esc(doc.summary.explanation)}</div>
    </div>`;

  const c = doc.summary.counts;
  $('stats').innerHTML = `
    <div class="stat pass"><b>${c.PASS}</b><span>PASS</span></div>
    <div class="stat fail"><b>${c.FAIL}</b><span>FAIL</span></div>
    <div class="stat warn"><b>${c.WARN}</b><span>WARN</span></div>
    <div class="stat manual"><b>${c.MANUAL}</b><span>MANUAL</span></div>
    <div class="stat nc"><b>${c.NOT_CHECKED}</b><span>NOT_CHECKED</span></div>`;

  renderMeta(
    {
      solution: doc.solution,
      target: doc.target,
      counts: {
        flows: doc.results.filter((r) => r.category === 'flows' && r.id.startsWith('flow:')).length,
        environmentVariables: doc.results.filter((r) => r.category === 'environmentVariables' && r.id.startsWith('envvar:')).length,
        connectionReferences: doc.results.filter((r) => r.category === 'connectionReferences' && r.id.startsWith('connref:')).length,
        manualItems: doc.manual.total,
      },
      checks: null,
    },
    doc
  );
  if (state.validation && state.validation.summary && state.validation.summary.checks) {
    $('rules-panel').hidden = false;
    $('rules-body').innerHTML = Object.entries(state.validation.summary.checks)
      .map(([k, v]) => `<div class="meta-row"><span>${esc(k)}</span><span>${v.enabled ? '启用' : '禁用'} · ${v.blocking ? '阻断' : '非阻断'}</span></div>`)
      .join('');
  }
  renderWarnings(doc.validation.warnings, null);
  $('data-source-hint').textContent = `数据来源：${doc.dataSource.label}`;
  renderResults();
}

function filteredResults() {
  const doc = state.doc;
  if (!doc) return [];
  const f = state.filters;
  return doc.results.filter((r) => {
    if (f.category && r.category !== f.category) return false;
    if (f.status && r.status !== f.status) return false;
    if (f.blocking && String(r.blocking ? 1 : 0) !== f.blocking) return false;
    if (f.query) {
      const hay = `${r.title} ${r.id} ${r.message} ${r.evidenceSummary} ${r.error || ''}`.toLowerCase();
      if (!hay.includes(f.query)) return false;
    }
    return true;
  });
}

function renderResults() {
  const rows = filteredResults();
  $('result-count').textContent = state.doc ? `显示 ${rows.length} / ${state.doc.results.length}` : '';
  if (!state.doc) { $('results').innerHTML = '<div class="empty">执行检查后显示结果</div>'; return; }
  if (!rows.length) { $('results').innerHTML = '<div class="empty">当前筛选条件下没有结果</div>'; return; }

  const body = rows
    .map((r) => {
      const link = r.link && /^https?:/i.test(r.link) ? `<a href="${esc(r.link)}" target="_blank" rel="noreferrer">打开</a>` : '<span class="muted">—</span>';
      const catLabel = state.categoryLabels[r.category] || r.category;
      return `<tr>
        <td class="c-nowrap"><span class="badge st-${esc(r.status)}">${esc(r.status)}</span></td>
        <td class="c-nowrap">${r.blocking ? '<span class="blocking-yes">阻断</span>' : '<span class="blocking-no">非阻断</span>'}</td>
        <td class="muted c-nowrap" title="${esc(r.category)}">${esc(catLabel)}</td>
        <td class="c-item"><b>${esc(r.title)}</b><div class="rid">${esc(r.id)}</div></td>
        <td class="c-msg">${esc(r.message)}</td>
        <td class="evidence">${esc(r.evidenceSummary)}</td>
        <td class="muted c-nowrap" title="${esc(r.source)}">${esc(state.sourceLabels[r.source] || r.source)}</td>
        <td class="muted c-time" title="${esc(r.checkedAt)}">${esc(formatTime(r.checkedAt))}</td>
        <td class="c-nowrap" title="${esc(r.error || '')}">${link}${r.error ? `<div class="err" title="${esc(r.error)}">${esc(r.error)}</div>` : ''}</td>
      </tr>`;
    })
    .join('');

  $('results').innerHTML = `<table>
    <colgroup>
      <col style="width:7%"><col style="width:5%"><col style="width:8%"><col style="width:16%">
      <col style="width:19%"><col style="width:25%"><col style="width:5%"><col style="width:9%"><col style="width:6%">
    </colgroup>
    <thead><tr>
      <th class="c-nowrap">状态</th><th class="c-nowrap">阻断</th>
      <th class="c-nowrap">类别</th>
      <th class="c-item">检查项</th><th class="c-msg">说明</th><th class="c-evidence">证据摘要</th>
      <th class="c-nowrap">来源</th><th class="c-nowrap">检查时间</th>
      <th class="c-nowrap">链接</th>
    </tr></thead><tbody>${body}</tbody></table>`;
}

/* -------------------------------- manual ------------------------------ */

async function loadManual() {
  const configPath = $('config-path').value.trim();
  if (!configPath) return;
  try {
    const qs = new URLSearchParams({ configPath });
    if (state.outputDir) qs.set('outputDir', state.outputDir);
    if (state.manualResultsPath) qs.set('manualResultsPath', state.manualResultsPath);
    const data = await api(`/api/manual?${qs.toString()}`);
    state.manualData = data;
    state.manualItems = data.items || [];
    state.pendingConfirmId = null;
    renderManual(data);
  } catch (e) {
    $('manual').innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

function renderManual(data) {
  const items = (data && data.items) || [];
  if (!items.length) {
    $('manual').innerHTML = '<div class="empty">配置中没有人工事项</div>';
    return;
  }
  $('manual-hint').textContent = `结论文件：${data.path}${data.exists ? '' : '（尚未创建）'}`;
  $('manual').innerHTML = items
    .map((item) => {
      const isFileBacked = Boolean(item.evidencePath);
      const isEditing = !isFileBacked && state.pendingConfirmId === item.id;
      const badgeCls = isFileBacked ? 'st-FILE' : item.confirmed ? 'st-PASS' : 'st-MANUAL';
      const badgeText = isFileBacked ? '证据文件' : item.confirmed ? 'PASS' : 'MANUAL';
      const stateText = isFileBacked
        ? `由证据文件自动判定 · ${esc(item.evidencePath)}`
        : item.confirmed
          ? `已确认 · ${esc(item.confirmedBy || '未署名')} · ${esc(item.confirmedAt || '')}${item.note ? ` · ${esc(item.note)}` : ''}`
          : '待确认';
      const opsHtml = isFileBacked
        ? '<button type="button" class="small" disabled title="该项由配置的证据文件存在性自动判定，不通过人工结论文件确认">由证据文件自动判定</button>'
        : item.confirmed
          ? `<button type="button" class="small" data-act="clear" data-id="${esc(item.id)}">撤销确认</button>`
          : `<button type="button" class="small" data-act="open-confirm" data-id="${esc(item.id)}"${isEditing ? ' disabled' : ''}>确认完成</button>`;
      const confirmBar = isEditing
        ? `<div class="manual-confirm-bar" data-confirm-for="${esc(item.id)}">
            <input type="text" class="manual-by" placeholder="确认人（可留空）">
            <input type="text" class="manual-note" placeholder="备注（可留空）">
            <button type="button" class="small primary" data-act="submit-confirm" data-id="${esc(item.id)}">提交确认</button>
            <button type="button" class="small" data-act="cancel-confirm" data-id="${esc(item.id)}">取消</button>
          </div>`
        : '';
      return `<div class="manual-item">
        <div class="t">
          <span class="badge ${badgeCls}">${badgeText}</span>
          ${esc(item.title)}
          <span class="muted" style="font-weight:400">${item.blocking ? '· 阻断' : '· 非阻断'}</span>
          <span class="rid">${esc(item.id)}</span>
        </div>
        <div class="meta">${stateText}</div>
        <div class="ops">${opsHtml}</div>
        ${confirmBar}
      </div>`;
    })
    .join('');

  for (const btn of $('manual').querySelectorAll('button[data-act]')) {
    btn.addEventListener('click', () => {
      const act = btn.dataset.act;
      const id = btn.dataset.id;
      if (act === 'open-confirm') {
        state.pendingConfirmId = id;
        renderManual(state.manualData);
        const input = $('manual').querySelector('.manual-confirm-bar .manual-by');
        if (input) input.focus();
      } else if (act === 'cancel-confirm') {
        state.pendingConfirmId = null;
        renderManual(state.manualData);
      } else if (act === 'submit-confirm') {
        const bar = btn.closest('.manual-confirm-bar');
        const by = bar && bar.querySelector('.manual-by') ? bar.querySelector('.manual-by').value.trim() || null : null;
        const note = bar && bar.querySelector('.manual-note') ? bar.querySelector('.manual-note').value.trim() || null : null;
        submitManual(id, true, by, note);
      } else if (act === 'clear') {
        submitManual(id, false, null, null);
      }
    });
  }
}

async function submitManual(itemId, confirmed, by, note) {
  try {
    await api('/api/manual', payload({ itemId, confirmed, by, note }));
    state.pendingConfirmId = null;
    toast(confirmed ? '已记录人工确认' : '已撤销确认');
    if (state.doc) await runChecks();
    else await loadManual();
  } catch (e) {
    toast(e.message, true);
  }
}

/* -------------------------------- export ------------------------------ */

async function exportReport(format) {
  if (!state.doc || state.exporting) {
    if (!state.doc) toast('先执行一次检查', true);
    return;
  }
  state.exporting = true;
  $('btn-export-html').disabled = true;
  $('btn-export-json').disabled = true;
  try {
    const data = await api('/api/export', payload({ format }));
    const blob = new Blob([data.content], {
      type: format === 'html' ? 'text/html;charset=utf-8' : 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = data.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`已导出 ${data.filename}`);
  } catch (e) {
    toast(`导出失败：${e.message}`, true);
  } finally {
    state.exporting = false;
    const canExport = Boolean(state.doc);
    $('btn-export-html').disabled = !canExport;
    $('btn-export-json').disabled = !canExport;
  }
}

/* -------------------------------- events ------------------------------ */

function resetViewState() {
  state.doc = null;
  state.validation = null;
  state.manualItems = [];
  state.manualData = null;
  state.pendingConfirmId = null;
  state.filters = { category: '', status: '', blocking: '', query: '' };
  $('f-category').value = '';
  $('f-status').value = '';
  $('f-blocking').value = '';
  $('f-search').value = '';
  $('verdict-wrap').innerHTML = '';
  $('stats').innerHTML = '';
  $('warnings').innerHTML = '';
  $('results').innerHTML = '<div class="empty">执行检查后显示结果</div>';
  $('result-count').textContent = '';
  $('meta').innerHTML = '<div class="empty">尚未校验配置</div>';
  $('manual').innerHTML = '<div class="empty">校验配置后列出现有的人工事项</div>';
  $('config-hint').textContent = '填写本地配置文件路径，先校验再执行检查';
  $('data-source-hint').textContent = $('opt-live').checked
    ? '将尝试通过已配置的 MCP 桥接端点执行实时检查'
    : '';
  $('manual-hint').textContent = '结论保存在独立结果文件，不修改发布配置';
  $('rules-panel').hidden = true;
  $('rules-body').innerHTML = '';
  $('btn-export-html').disabled = true;
  $('btn-export-json').disabled = true;
}

function bind() {
  $('btn-validate').addEventListener('click', () => validateConfig());
  $('btn-run').addEventListener('click', runChecks);
  $('btn-export-html').addEventListener('click', () => exportReport('html'));
  $('btn-export-json').addEventListener('click', () => exportReport('json'));
  $('btn-clear').addEventListener('click', resetViewState);

  $('config-path').addEventListener('change', resetViewState);
  $('opt-live').addEventListener('change', () => {
    $('data-source-hint').textContent = $('opt-live').checked
      ? '将尝试通过已配置的 MCP 桥接端点执行实时检查'
      : '';
  });

  $('f-category').addEventListener('change', (e) => { state.filters.category = e.target.value; renderResults(); });
  $('f-status').addEventListener('change', (e) => { state.filters.status = e.target.value; renderResults(); });
  $('f-blocking').addEventListener('change', (e) => { state.filters.blocking = e.target.value; renderResults(); });
  $('f-search').addEventListener('input', (e) => { state.filters.query = e.target.value.trim().toLowerCase(); renderResults(); });
}

async function init() {
  bind();
  try {
    const info = await api('/api/defaults');
    if (info.categoryLabels) state.categoryLabels = info.categoryLabels;
    if (info.sourceLabels) state.sourceLabels = info.sourceLabels;
    let toolName = info.tool || 'solution-release-checklist';
    let version = info.version || '';
    if (!version) {
      try {
        const health = await api('/api/health');
        toolName = health.tool || toolName;
        version = health.version || '';
      } catch {
        /* 健康接口失败不影响主流程 */
      }
    }
    $('version-tag').textContent = version ? `${toolName} v${version}` : toolName;
    if (document.documentElement.classList.contains('in-toolbox')) {
      const resultHead = $('results')?.closest('.panel')?.querySelector('.panel-head');
      if (resultHead) {
        ['btn-export-html', 'btn-export-json'].forEach((id) => {
          const btn = $(id);
          if (btn) {
            btn.classList.add('small');
            resultHead.appendChild(btn);
          }
        });
      }
    }
    if (info.hostedInToolbox) {
      const liveLabel = $('opt-live').parentElement;
      const updateHostedHint = (hc) => {
        if (hc) {
          liveLabel.innerHTML = `<input type="checkbox" id="opt-live" checked> 实时检查（已复用工作台连接：<b>${esc(hc.profileName || hc.organizationName)}</b> · ${esc(hc.environmentType)} · ${esc(hc.detectedApiVersion)}）`;
        } else {
          liveLabel.innerHTML = `<input type="checkbox" id="opt-live"> 实时检查（工作台尚未连接环境，可先在顶部连接或填写离线快照）`;
        }
      };
      updateHostedHint(info.hostedConnection);
      window.addEventListener('message', (ev) => {
        if (ev.origin !== window.location.origin) return;
        if (ev.data && ev.data.type === 'toolbox:connection-changed') {
          updateHostedHint(ev.data.activeConnection || null);
        }
      });
      if (window.parent && window.parent !== window) {
        try { window.parent.postMessage({ type: 'toolbox:ready' }, window.location.origin); } catch {}
      }
    }
    if (info.defaults && info.defaults.configPath) $('config-path').value = info.defaults.configPath;
    if (info.defaults && info.defaults.snapshotPath) $('snapshot-path').value = info.defaults.snapshotPath;
    if (info.defaults && info.defaults.outputDir) state.outputDir = info.defaults.outputDir;

    const params = new URLSearchParams(window.location.search);
    if (params.get('config')) $('config-path').value = params.get('config');
    if (params.get('snapshot')) $('snapshot-path').value = params.get('snapshot');
    if (params.get('outputDir')) state.outputDir = params.get('outputDir');
    if (params.get('manualResults')) state.manualResultsPath = params.get('manualResults');
    if (params.get('live') === '1') $('opt-live').checked = true;

    if ($('config-path').value.trim()) {
      if (params.get('auto') === '1') {
        await runChecks();
      } else {
        await validateConfig();
      }
    }
  } catch (e) {
    toast(`初始化失败：${e.message}`, true);
  }
}

init();
