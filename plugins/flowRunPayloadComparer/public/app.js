'use strict';

/* Flow 运行内容对比器 - 纯原生前端，无构建步骤、无外部依赖。 */

const state = {
  base: { path: '', content: null, name: null },
  target: { path: '', content: null, name: null },
  result: null,
  rows: [],
  scope: { type: 'all' },
  statuses: new Set(['ADDED', 'REMOVED', 'CHANGED', 'IGNORED']),
  query: '',
  lastRequest: null,
  busy: false,
  exporting: false,
};

const $ = (id) => document.getElementById(id);

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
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
    throw e;
  }
  return data;
}

/* ---------------- inputs ---------------- */

function sideOf(id) {
  return id === 'base' ? state.base : state.target;
}

function readFileInto(side, file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const s = sideOf(side);
    s.content = String(reader.result || '');
    s.name = file.name;
    s.path = '';
    $(`${side}-path`).value = '';
    setMeta(side, { pending: `已载入文件 ${file.name}（${Math.round(file.size / 1024)} KB）` });
  };
  reader.onerror = () => toast('读取本地文件失败', true);
  reader.readAsText(file, 'utf-8');
}

function setMeta(side, info) {
  const el = $(`${side}-meta`);
  if (info.error) {
    el.innerHTML = `<span class="bad">${esc(info.error)}</span>`;
    return;
  }
  if (info.pending) {
    el.innerHTML = `<span>${esc(info.pending)}</span>`;
    return;
  }
  const snap = info.snapshot;
  const wrap = $(`${side}-runid-wrap`);
  if (!snap) {
    el.innerHTML = '<span>未加载</span>';
    if (wrap) wrap.hidden = true;
    return;
  }
  const parts = [];
  parts.push(`<span class="ok">Run ${esc(snap.runId || '(未知)')}</span>`);
  if (snap.status) parts.push(`<span>状态 ${esc(snap.status)}</span>`);
  if (snap.format) parts.push(`<span>格式 ${esc(snap.format)}</span>`);
  const warningCount = (snap.warnings || []).length;
  if (warningCount) parts.push(`<span class="bad">${warningCount} 条解析警告</span>`);
  el.innerHTML = parts.join('');
  if (wrap) wrap.hidden = !snap.runId || snap.runId === '(未知)';
}

function buildSideRequest(side) {
  const s = sideOf(side);
  if (s.content !== null) return { content: s.content, name: s.name || `${side}.json` };
  const path = $(`${side}-path`).value.trim();
  if (!path) return null;
  return { path };
}

function clearResultsForError(errorMessage) {
  state.result = null;
  state.rows = [];
  state.lastRequest = null;
  state.scope = { type: 'all' };
  $('stats').innerHTML = '';
  $('warnings').innerHTML = '';
  $('rules-panel').hidden = true;
  $('rules-body').innerHTML = '';
  $('ignore-summary').textContent = '';
  $('scope-count').textContent = '';
  $('detail-title').textContent = '差异明细';
  $('detail-count').textContent = '';
  $('btn-export-html').disabled = true;
  $('btn-export-json').disabled = true;
  const baseWrap = $('base-runid-wrap');
  const targetWrap = $('target-runid-wrap');
  if (baseWrap) baseWrap.hidden = true;
  if (targetWrap) targetWrap.hidden = true;
  renderTree();
  $('detail').innerHTML = `<div class="empty">对比失败：${esc(errorMessage)}</div>`;
}

/* ---------------- compare ---------------- */

async function doCompare() {
  if (state.busy) return;
  const base = buildSideRequest('base');
  const target = buildSideRequest('target');
  if (!base || !target) {
    toast('请为两侧都提供快照文件（路径或选择文件）', true);
    return;
  }
  const actionsRaw = $('opt-action').value.trim();
  const extraIgnoreEl = $('opt-extra-ignore');
  const extraIgnoreRaw = extraIgnoreEl ? extraIgnoreEl.value.trim() : '';
  const baseRunIdEl = $('base-run-id');
  const targetRunIdEl = $('target-run-id');
  const baseRunId = baseRunIdEl ? baseRunIdEl.value.trim() : '';
  const targetRunId = targetRunIdEl ? targetRunIdEl.value.trim() : '';

  const options = {
    useIgnoreRules: $('opt-ignore').checked,
    redact: $('opt-redact').checked,
    actions: actionsRaw ? actionsRaw.split(',').map((s) => s.trim()).filter(Boolean) : null,
    extraIgnorePatterns: extraIgnoreRaw ? extraIgnoreRaw.split(',').map((s) => s.trim()).filter(Boolean) : [],
    baseRunId: baseRunId || undefined,
    targetRunId: targetRunId || undefined,
  };

  state.busy = true;
  $('btn-compare').disabled = true;
  $('btn-compare').textContent = '对比中…';
  try {
    const request = { base, target, options };
    const data = await api('/api/compare', request);
    state.lastRequest = request;
    applyResult(data.result);
    setMeta('base', { snapshot: data.result.base });
    setMeta('target', { snapshot: data.result.target });
    $('btn-export-html').disabled = false;
    $('btn-export-json').disabled = false;
    toast(`对比完成：差异 ${data.result.stats.diffTotal} 处，忽略 ${data.result.stats.ignored} 处`);
  } catch (e) {
    clearResultsForError(e.message);
    toast(e.hint ? `${e.message}（${e.hint}）` : e.message, true);
  } finally {
    state.busy = false;
    $('btn-compare').disabled = false;
    $('btn-compare').textContent = '开始对比';
  }
}

/* ---------------- result model ---------------- */

function collectRows(result) {
  const rows = [];
  const walk = (node, meta) => {
    if (!node) return;
    if (node.status === 'IGNORED') {
      rows.push({
        ...meta,
        path: node.path,
        status: node.status,
        baseType: node.baseType,
        targetType: node.targetType,
        baseValue: node.baseValue,
        targetValue: node.targetValue,
        ignoredBy: node.ignoredBy,
        ignoredLeafCount: node.ignoredLeafCount || 0,
      });
      return;
    }
    if (node.children && node.children.length) {
      for (const child of node.children) walk(child, meta);
      return;
    }
    if (node.status === 'UNCHANGED') return;
    rows.push({
      ...meta,
      path: node.path,
      status: node.status,
      baseType: node.baseType,
      targetType: node.targetType,
      baseValue: node.baseValue,
      targetValue: node.targetValue,
      ignoredBy: null,
    });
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

function applyResult(result) {
  state.result = result;
  state.rows = collectRows(result);
  state.scope = { type: 'all' };
  renderStats();
  renderWarnings();
  renderIgnoreSummary();
  renderTree();
  renderDetail();
}

function renderStats() {
  const r = state.result;
  const el = $('stats');
  if (!r) { el.innerHTML = ''; return; }
  const s = r.stats;
  el.innerHTML = `
    <div class="stat added"><b>${s.added}</b><span>新增 ADDED</span></div>
    <div class="stat removed"><b>${s.removed}</b><span>缺失 REMOVED</span></div>
    <div class="stat changed"><b>${s.changed}</b><span>变化 CHANGED</span></div>
    <div class="stat ignored"><b>${s.ignored}</b><span>已忽略 IGNORED</span></div>
    <div class="stat"><b>${s.unchanged}</b><span>一致 UNCHANGED</span></div>
    <div class="stat"><b>${r.actions.matched.length}</b><span>已配对 Action</span></div>`;
}

function renderWarnings() {
  const el = $('warnings');
  const r = state.result;
  if (!r) { el.innerHTML = ''; return; }
  const pairAlign = ((r.actions && r.actions.matched) || []).flatMap((a) => a.alignmentWarnings || []);
  const all = [
    ...(r.warnings || []),
    ...((r.actions && r.actions.warnings) || []),
    ...pairAlign,
  ];
  if (!all.length) { el.innerHTML = ''; return; }
  const MAX_SHOWN = 12;
  const list = all.slice(0, MAX_SHOWN);
  const html = list
    .map((w) => `<div class="warn ${w.level === 'info' ? 'info' : ''}"><b>${esc(w.code || 'WARNING')}</b>${w.side ? `（${w.side === 'base' ? '基准' : '目标'}）` : ''}${esc(w.message)}</div>`);
  if (all.length > MAX_SHOWN) {
    html.push(`<div class="warn info">… 还有 ${all.length - MAX_SHOWN} 条提示，请导出 HTML/JSON 报告查看完整列表</div>`);
  }
  el.innerHTML = html.join('');
}

function renderIgnoreSummary() {
  const r = state.result;
  if (!r) return;
  const matched = (r.ignoreRules || []).reduce((n, rule) => n + rule.matched, 0);
  const enabled = r.options.ignoreRulesEnabled;
  $('ignore-summary').textContent = enabled
    ? `忽略规则命中 ${matched} 处`
    : '忽略规则已临时关闭（所有差异均计入）';
  $('opt-ignore').checked = enabled;
  $('rules-panel').hidden = false;
  $('rules-body').innerHTML = (r.ignoreRules || [])
    .map((rule) => `<tr><td>${esc(rule.id)}</td><td class="mono">${esc(rule.pattern)}</td><td>${rule.matched}</td></tr>`)
    .join('') || '<tr><td colspan="3">未配置规则</td></tr>';
}

function scopeStats(entry) {
  const s = entry.stats || { added: 0, removed: 0, changed: 0, ignored: 0 };
  return `<span class="counts"><span class="a">+${s.added}</span><span class="r">-${s.removed}</span><span class="c">~${s.changed}</span>${s.ignored ? `<span class="i">⊘${s.ignored}</span>` : ''}</span>`;
}

function isSameScope(a, b) {
  if (!a || !b || a.type !== b.type) return false;
  if (a.type !== 'action') return true;
  return a.name === b.name && Number(a.occurrence) === Number(b.occurrence);
}

function renderTree() {
  const r = state.result;
  const el = $('tree');
  if (!r) { el.innerHTML = '<div class="empty">加载两份快照后显示差异树</div>'; return; }

  const items = [];
  items.push(`<div class="tree-item ${state.scope.type === 'all' ? 'active' : ''}" data-scope-type="all">
      <span class="name">全部差异</span>${scopeStats({ stats: r.stats })}</div>`);
  items.push('<div class="tree-group">Trigger</div>');
  items.push(`<div class="tree-item ${state.scope.type === 'trigger' ? 'active' : ''}" data-scope-type="trigger">
      <span class="name">${esc(r.trigger.name || 'trigger')}</span>${scopeStats({ stats: r.trigger.stats })}</div>`);

  items.push('<div class="tree-group">Action</div>');
  if (!r.actions.matched.length) items.push('<div class="unmatched">没有可配对的 Action</div>');
  for (const a of r.actions.matched) {
    const active = isSameScope(state.scope, { type: 'action', name: a.name, occurrence: a.occurrence });
    const warnCount = (a.alignmentWarnings || []).length;
    const warnTitle = warnCount ? `（${a.alignmentWarnings.map((w) => w.message).join('；')}）` : '';
    items.push(`<div class="tree-item ${active ? 'active' : ''}" data-scope-type="action" data-action-name="${esc(a.name)}" data-action-occ="${esc(a.occurrence)}">
        <span class="name" title="${esc(a.name + warnTitle)}">${esc(a.name)}${a.occurrence > 1 ? ` #${a.occurrence}` : ''}${warnCount ? `<span class="align-badge" title="${esc(warnTitle)}">⚠${warnCount}</span>` : ''}</span>
        ${scopeStats(a)}</div>`);
  }

  if (r.actions.baseOnly.length || r.actions.targetOnly.length) {
    items.push('<div class="tree-group">未匹配 Action</div>');
    for (const a of r.actions.baseOnly) items.push(`<div class="unmatched">仅基准：${esc(a.name)}（#${a.index + 1}）</div>`);
    for (const a of r.actions.targetOnly) items.push(`<div class="unmatched">仅目标：${esc(a.name)}（#${a.index + 1}）</div>`);
  }
  if (r.actions.renameCandidates.length) {
    items.push('<div class="tree-group">疑似改名</div>');
    for (const c of r.actions.renameCandidates) {
      items.push(`<div class="unmatched">${esc(c.baseName)} → ${esc(c.targetName)}（置信度 ${c.confidence}，未自动对齐）</div>`);
    }
  }

  el.innerHTML = items.join('');
  for (const node of el.querySelectorAll('[data-scope-type]')) {
    node.addEventListener('click', () => {
      const type = node.dataset.scopeType;
      if (type === 'action') {
        state.scope = {
          type: 'action',
          name: node.dataset.actionName,
          occurrence: Number(node.dataset.actionOcc || 1),
        };
      } else {
        state.scope = { type };
      }
      renderTree();
      renderDetail();
    });
  }
}

function visibleRows() {
  const scope = state.scope;
  return state.rows.filter((row) => {
    if (!state.statuses.has(row.status)) return false;
    if (state.query && !row.path.toLowerCase().includes(state.query)) return false;
    if (scope.type === 'all') return true;
    if (scope.type === 'trigger') return row.scope === 'trigger';
    return row.scope === 'action' && row.action === scope.name && Number(row.occurrence) === Number(scope.occurrence);
  });
}

function valueCell(value, type) {
  if (type === 'absent') return '<span class="absent">（字段不存在）</span>';
  if (value === null) return '<span class="nullv">null</span>';
  let text;
  if (typeof value === 'string') text = value;
  else {
    try { text = JSON.stringify(value); } catch { text = String(value); }
  }
  if (text === undefined) text = String(value);
  const long = text.length > 280;
  return `<div class="val-wrap${long ? ' collapsible' : ''}"><div class="val-cell${long ? ' clamped' : ''}" data-expanded="false">${esc(text)}</div>${long ? '<button type="button" class="expand-hint">点击展开</button>' : ''}</div>`;
}

function renderDetail() {
  const r = state.result;
  const el = $('detail');
  if (!r) { el.innerHTML = '<div class="empty">还没有对比结果</div>'; return; }

  const rows = visibleRows();
  let title = '全部差异';
  let activeAction = null;
  if (state.scope.type === 'trigger') {
    title = `Trigger · ${r.trigger.name || 'trigger'}`;
  } else if (state.scope.type === 'action') {
    title = `Action · ${state.scope.name}${state.scope.occurrence > 1 ? ` #${state.scope.occurrence}` : ''}`;
    activeAction = r.actions.matched.find(
      (a) => a.name === state.scope.name && Number(a.occurrence) === Number(state.scope.occurrence)
    ) || null;
  }
  $('detail-title').textContent = title;
  $('detail-count').textContent = `${rows.length} 行`;
  $('scope-count').textContent = `${state.rows.length} 处差异`;

  const actionWarnHtml = activeAction && activeAction.alignmentWarnings && activeAction.alignmentWarnings.length
    ? `<div class="detail-warns">${activeAction.alignmentWarnings
      .map((w) => `<div class="warn"><b>${esc(w.code || 'WARNING')}</b>${esc(w.message)}</div>`)
      .join('')}</div>`
    : '';

  if (!rows.length) {
    el.innerHTML = `${actionWarnHtml}<div class="empty">当前筛选条件下没有差异行。</div>`;
    return;
  }

  const body = rows
    .map((row) => {
      const ignoreInfo = row.status === 'IGNORED' && row.ignoredBy
        ? `<span class="ignore-meta" title="${esc(row.ignoredBy.pattern || '')}">规则: ${esc(row.ignoredBy.id || row.ignoredBy.pattern)}${row.ignoredLeafCount > 1 ? ` (${row.ignoredLeafCount} 项)` : ''}</span>`
        : '';
      return `<tr>
      <td class="path">${esc(row.path)}</td>
      <td><span class="badge st-${esc(row.status)}">${esc(row.status)}</span>${ignoreInfo}</td>
      <td class="val">${valueCell(row.baseValue, row.baseType)}</td>
      <td class="val">${valueCell(row.targetValue, row.targetType)}</td>
      <td class="mono" style="white-space:nowrap">${esc(row.baseType)} → ${esc(row.targetType)}</td>
    </tr>`;
    })
    .join('');

  el.innerHTML = `${actionWarnHtml}<table class="detail-table">
    <thead><tr><th>字段路径</th><th style="width:116px">差异</th><th>基准值</th><th>目标值</th><th style="width:130px">类型</th></tr></thead>
    <tbody>${body}</tbody></table>`;

  for (const wrap of el.querySelectorAll('.val-wrap.collapsible')) {
    const cell = wrap.querySelector('.val-cell');
    const hint = wrap.querySelector('.expand-hint');
    const toggle = () => {
      if (!cell) return;
      cell.classList.toggle('clamped');
      const expanded = !cell.classList.contains('clamped');
      cell.dataset.expanded = String(expanded);
      if (hint) hint.textContent = expanded ? '点击收起' : '点击展开';
    };
    if (cell) cell.addEventListener('click', toggle);
    if (hint) hint.addEventListener('click', toggle);
  }
}

/* ---------------- export ---------------- */

async function exportReport(format) {
  if (!state.lastRequest || state.exporting) return;
  state.exporting = true;
  $('btn-export-html').disabled = true;
  $('btn-export-json').disabled = true;
  try {
    const data = await api('/api/export', { ...state.lastRequest, format });
    const blob = new Blob([data.content], { type: format === 'html' ? 'text/html;charset=utf-8' : 'application/json;charset=utf-8' });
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
    const canExport = Boolean(state.lastRequest);
    $('btn-export-html').disabled = !canExport;
    $('btn-export-json').disabled = !canExport;
  }
}

/* ---------------- events ---------------- */

function bind() {
  $('base-browse').addEventListener('click', () => $('base-file').click());
  $('target-browse').addEventListener('click', () => $('target-file').click());
  $('base-file').addEventListener('change', (e) => readFileInto('base', e.target.files[0]));
  $('target-file').addEventListener('change', (e) => readFileInto('target', e.target.files[0]));

  $('base-path').addEventListener('input', () => { state.base.content = null; state.base.name = null; });
  $('target-path').addEventListener('input', () => { state.target.content = null; state.target.name = null; });

  $('btn-compare').addEventListener('click', doCompare);
  $('btn-reset').addEventListener('click', () => {
    state.base = { path: '', content: null, name: null };
    state.target = { path: '', content: null, name: null };
    state.result = null;
    state.rows = [];
    state.lastRequest = null;
    state.scope = { type: 'all' };
    state.statuses = new Set(['ADDED', 'REMOVED', 'CHANGED', 'IGNORED']);
    state.query = '';
    $('base-path').value = '';
    $('target-path').value = '';
    $('base-file').value = '';
    $('target-file').value = '';
    if ($('base-run-id')) $('base-run-id').value = '';
    if ($('target-run-id')) $('target-run-id').value = '';
    $('opt-action').value = '';
    if ($('opt-extra-ignore')) $('opt-extra-ignore').value = '';
    $('opt-ignore').checked = true;
    $('opt-redact').checked = true;
    $('path-filter').value = '';
    for (const chip of document.querySelectorAll('#status-chips .chip')) {
      chip.classList.add('on');
    }
    setMeta('base', {});
    setMeta('target', {});
    renderStats();
    renderWarnings();
    renderTree();
    renderDetail();
    $('stats').innerHTML = '';
    $('warnings').innerHTML = '';
    $('rules-panel').hidden = true;
    $('rules-body').innerHTML = '';
    $('ignore-summary').textContent = '';
    $('scope-count').textContent = '';
    $('detail-title').textContent = '差异明细';
    $('detail-count').textContent = '';
    $('btn-export-html').disabled = true;
    $('btn-export-json').disabled = true;
  });

  $('btn-export-html').addEventListener('click', () => exportReport('html'));
  $('btn-export-json').addEventListener('click', () => exportReport('json'));

  $('opt-ignore').addEventListener('change', () => {
    if (state.result) doCompare();
  });
  $('opt-redact').addEventListener('change', () => {
    if (state.result) doCompare();
  });

  $('path-filter').addEventListener('input', (e) => {
    state.query = e.target.value.trim().toLowerCase();
    renderDetail();
  });

  for (const chip of document.querySelectorAll('#status-chips .chip')) {
    chip.addEventListener('click', () => {
      const status = chip.dataset.status;
      if (state.statuses.has(status)) state.statuses.delete(status);
      else state.statuses.add(status);
      chip.classList.toggle('on');
      renderDetail();
    });
  }

  const copy = async (side) => {
    const runId = side === 'base' ? state.result?.base?.runId : state.result?.target?.runId;
    if (!runId || runId === '(未知)') return;
    try {
      await navigator.clipboard.writeText(runId);
      toast(`已复制 Run ID: ${runId}`);
    } catch {
      toast('浏览器拒绝剪贴板访问，请手动选择复制', true);
    }
  };
  $('btn-copy-base').addEventListener('click', () => copy('base'));
  $('btn-copy-target').addEventListener('click', () => copy('target'));
}

async function init() {
  bind();
  try {
    const cfg = await api('/api/config');
    $('version-tag').textContent = `${cfg.tool} v${cfg.version}`;
  } catch {
    /* 配置读取失败不影响主流程 */
  }
  if (document.documentElement.classList.contains('in-toolbox')) {
    const detailHead = $('detail')?.closest('.panel')?.querySelector('.panel-head');
    if (detailHead) {
      ['btn-export-html', 'btn-export-json'].forEach((id) => {
        const btn = $(id);
        if (btn) {
          btn.classList.add('small');
          detailHead.appendChild(btn);
        }
      });
    }
  }
  applyQueryParams();
}

/**
 * 支持用 URL 预填并自动对比，便于排查时直接分享/收藏一条链接：
 *   /?base=C:\a.json&target=C:\b.json&auto=1
 */
function applyQueryParams() {
  const params = new URLSearchParams(window.location.search);
  const base = params.get('base');
  const target = params.get('target');
  const baseRunId = params.get('baseRunId');
  const targetRunId = params.get('targetRunId');
  const action = params.get('action');
  const ignore = params.get('ignore');
  if (base) $('base-path').value = base;
  if (target) $('target-path').value = target;
  if (baseRunId && $('base-run-id')) $('base-run-id').value = baseRunId;
  if (targetRunId && $('target-run-id')) $('target-run-id').value = targetRunId;
  if (action) $('opt-action').value = action;
  if (ignore && $('opt-extra-ignore')) $('opt-extra-ignore').value = ignore;
  if (params.get('auto') === '1' && base && target) doCompare();
}

init();
