'use strict';

/* ============================================================
 * Dataverse 权限审计 · 前端
 * 只通过 /api/* 与本地服务通信；所有业务逻辑在 .NET 侧。
 * ============================================================ */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const state = {
  status: null,
  snapshots: [],
  snapshot: '',
  reports: [],
  report: null,
  jobTimer: null,
  jobPollSeq: 0,
};

const DEPTH_COLUMNS = new Set(['读', '写', '创建', '删除', '追加', '追加到', '分派', '共享', '深度', '读权限', '创建权限']);
const DEPTH_CLASS = new Map([['组织', 8], ['上下级', 4], ['部门', 2], ['个人', 1]]);

/* ---------------- 基础 ---------------- */

const API_BASE = new URL('.', window.location.href).pathname.replace(/\/+$/, '');
function resolveApiUrl(path) {
  if (typeof path === 'string' && path.startsWith('/api/')) return `${API_BASE}${path}`;
  return path;
}

async function api(path, options = {}) {
  const init = { headers: { 'Content-Type': 'application/json' }, ...options };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);

  const response = await fetch(resolveApiUrl(path), init);
  let json;
  try {
    json = await response.json();
  } catch {
    throw new Error(`HTTP ${response.status} ${response.statusText}`);
  }

  if (!json.ok) {
    const error = new Error(json.error || `HTTP ${response.status}`);
    error.detail = json.detail;
    error.status = response.status;
    throw error;
  }
  return json.data;
}

let toastTimer = null;
function toast(message, kind = '') {
  const box = $('#toast');
  box.textContent = message;
  box.className = 'toast ' + kind;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, kind === 'err' ? 8000 : 3200);
}

function appendLog(text, kind = '') {
  const log = $('#log');
  const line = document.createElement('div');
  line.className = 'log-line ' + kind;
  line.textContent = text;
  log.appendChild(line);
  log.scrollTop = log.scrollHeight;
}

function clearLog() {
  $('#log').innerHTML = '';
}

const fmt = new Intl.NumberFormat('zh-CN');

/* ---------------- 数据网格 ---------------- */

const MULTI_VALUE_SPLIT = /[,，;；]/;
const MULTI_VALUE_NAMES = new Set(['来源角色', '读权限来源']);
const GROUP_LEAF_RENDER_LIMIT = 5000;

class Grid {
  constructor(scrollEl, pagerEl, statusEl, groupBarEl = null) {
    this.scroll = scrollEl;
    this.pager = pagerEl;
    this.statusEl = statusEl;
    this.groupBar = groupBarEl;
    this.columns = [];
    this.allRows = [];
    this.rows = [];
    this.page = 1;
    this.pageSize = 200;
    this.sort = null;
    this.search = '';
    this.note = '';
    this.totalInServer = 0;
    this.elapsed = 0;
    this.groups = [];           // [{ index, split }]：分组层级，按添加顺序逐层下钻
    this.expanded = new Set();  // 已展开分组的路径 key
    this.groupTree = null;
    this.expansionPending = false;
    this.limitHit = false;
    this.menu = null;
    this.menuIndex = null;
    this.numericCols = [];

    scrollEl.addEventListener('click', (event) => {
      const menuBtn = event.target.closest('.col-menu-btn');
      if (menuBtn) {
        const index = Number(menuBtn.dataset.menu);
        this.toggleColumnMenu(index, menuBtn.getBoundingClientRect());
        return;
      }
      const groupRow = event.target.closest('tr.group-row');
      if (groupRow && groupRow.dataset.path !== undefined) {
        this.toggleGroup(groupRow.dataset.path);
        return;
      }
      const th = event.target.closest('th');
      if (!th || th.dataset.col === undefined) return;
      this.toggleSort(Number(th.dataset.col));
    });

    scrollEl.addEventListener('contextmenu', (event) => {
      const th = event.target.closest('th');
      if (!th || th.dataset.col === undefined) return;
      event.preventDefault();
      this.openColumnMenu(Number(th.dataset.col), th.getBoundingClientRect());
    });

    document.addEventListener('mousedown', (event) => {
      if (!this.menu) return;
      if (this.menu.contains(event.target) || event.target.closest('.col-menu-btn')) return;
      this.closeColumnMenu();
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') this.closeColumnMenu();
    });

    scrollEl.addEventListener('scroll', () => this.closeColumnMenu(), { passive: true });
    window.addEventListener('resize', () => this.closeColumnMenu());

    if (groupBarEl) {
      groupBarEl.addEventListener('click', (event) => {
        const removeBtn = event.target.closest('[data-remove]');
        if (removeBtn) {
          this.groups.splice(Number(removeBtn.dataset.remove), 1);
          this.afterGroupsChanged();
          return;
        }
        const splitBtn = event.target.closest('[data-split]');
        if (splitBtn) {
          const group = this.groups[Number(splitBtn.dataset.split)];
          if (group) {
            group.split = !group.split;
            this.afterGroupsChanged();
          }
          return;
        }
        const actionBtn = event.target.closest('[data-gb]');
        if (!actionBtn) return;
        const action = actionBtn.dataset.gb;
        if (action === 'clear') {
          this.groups = [];
          this.afterGroupsChanged();
        } else if (action === 'expand') {
          this.expandAllGroups();
        } else if (action === 'collapse') {
          this.expanded = new Set();
          this.render();
        }
      });
    }
  }

  setData(data, note = '') {
    const columns = data.columns || [];
    const sameColumns = JSON.stringify(columns) === JSON.stringify(this.columns);
    this.columns = columns;
    if (!sameColumns) {
      this.groups = [];
      this.expanded = new Set();
    }
    this.allRows = data.rows || [];
    this.totalInServer = data.total ?? this.allRows.length;
    this.note = note || (data.truncated ? `服务端只回传前 ${fmt.format(data.returned)} 行，导出为全量` : '');
    this.elapsed = data.elapsedMs ?? 0;
    this.page = 1;
    this.sort = null;
    this.search = '';
    this.expansionPending = true;
    this.apply();
  }

  setSearch(text) {
    this.search = (text || '').trim();
    this.page = 1;
    this.apply();
  }

  toggleSort(index) {
    if (!this.columns.length) return;
    if (this.sort && this.sort.index === index) {
      this.sort = this.sort.dir === 'asc' ? { index, dir: 'desc' } : null;
    } else {
      this.sort = { index, dir: 'asc' };
    }
    this.apply();
  }

  setSort(index, dir) {
    this.sort = { index, dir };
    this.apply();
  }

  /* ------- 列菜单 / 分组设置 ------- */

  isMultiValueColumn(index) {
    if (MULTI_VALUE_NAMES.has(this.columns[index])) return true;
    for (const row of this.allRows.slice(0, 500)) {
      const value = row[index];
      if (value === null || value === undefined) continue;
      const parts = String(value).split(MULTI_VALUE_SPLIT).map((part) => part.trim()).filter(Boolean);
      if (parts.length >= 2) return true;
    }
    return false;
  }

  toggleColumnMenu(index, rect) {
    if (this.menu && this.menuIndex === index) {
      this.closeColumnMenu();
      return;
    }
    this.openColumnMenu(index, rect);
  }

  closeColumnMenu() {
    if (!this.menu) return;
    this.menu.remove();
    this.menu = null;
    this.menuIndex = null;
  }

  openColumnMenu(index, rect) {
    this.closeColumnMenu();
    if (!this.columns.length || index < 0 || index >= this.columns.length) return;

    const groupedLevel = this.groups.findIndex((group) => group.index === index);
    const multi = this.isMultiValueColumn(index);
    const sortedAsc = this.sort && this.sort.index === index && this.sort.dir === 'asc';
    const sortedDesc = this.sort && this.sort.index === index && this.sort.dir === 'desc';

    const items = [
      `<button class="col-menu-item${sortedAsc ? ' active' : ''}" data-action="sort-asc"><span class="ico">↑</span>从 A 到 Z</button>`,
      `<button class="col-menu-item${sortedDesc ? ' active' : ''}" data-action="sort-desc"><span class="ico">↓</span>从 Z 到 A</button>`,
      '<div class="col-menu-divider"></div>'
    ];

    if (groupedLevel >= 0) {
      items.push(`<button class="col-menu-item" data-action="ungroup"><span class="ico">▤</span>取消分组<span class="menu-state">第 ${groupedLevel + 1} 级</span></button>`);
      if (multi) {
        const splitOn = this.groups[groupedLevel].split;
        items.push(`<button class="col-menu-item${splitOn ? ' active' : ''}" data-action="toggle-split"><span class="ico">${splitOn ? '☑' : '☐'}</span>拆分多值（按 , / ; 分隔）</button>`);
      }
    } else {
      items.push('<button class="col-menu-item" data-action="group"><span class="ico">▤</span>分组依据</button>');
    }

    if (this.groups.length) {
      items.push('<div class="col-menu-divider"></div>');
      items.push(`<button class="col-menu-item" data-action="clear-groups"><span class="ico">✕</span>清除全部分组${this.groups.length > 1 ? `（${this.groups.length} 级）` : ''}</button>`);
    }

    const menu = document.createElement('div');
    menu.className = 'col-menu';
    menu.setAttribute('role', 'menu');
    menu.innerHTML = items.join('');
    menu.addEventListener('click', (event) => {
      const button = event.target.closest('[data-action]');
      if (button) this.handleMenuAction(button.dataset.action, index);
    });

    document.body.appendChild(menu);
    this.menu = menu;
    this.menuIndex = index;

    // 出现在列头下方；贴近视口边缘时往回挪
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    let left = rect.left;
    let top = rect.bottom + 2;
    if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - width - 8);
    if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 2);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  handleMenuAction(action, index) {
    this.closeColumnMenu();
    if (action === 'sort-asc') { this.setSort(index, 'asc'); return; }
    if (action === 'sort-desc') { this.setSort(index, 'desc'); return; }

    if (action === 'group') {
      if (!this.groups.some((group) => group.index === index)) {
        this.groups.push({ index, split: this.isMultiValueColumn(index) });
      }
      this.afterGroupsChanged();
      return;
    }
    if (action === 'ungroup') {
      const before = this.groups.length;
      this.groups = this.groups.filter((group) => group.index !== index);
      if (this.groups.length !== before) this.afterGroupsChanged();
      return;
    }
    if (action === 'toggle-split') {
      const group = this.groups.find((item) => item.index === index);
      if (group) {
        group.split = !group.split;
        this.afterGroupsChanged();
      }
      return;
    }
    if (action === 'clear-groups') {
      if (this.groups.length) {
        this.groups = [];
        this.afterGroupsChanged();
      }
    }
  }

  afterGroupsChanged() {
    this.page = 1;
    this.expansionPending = true;
    this.apply();
  }

  toggleGroup(path) {
    if (this.expanded.has(path)) this.expanded.delete(path);
    else this.expanded.add(path);
    this.render();
  }

  expandAllGroups() {
    this.expanded = new Set();
    const visit = (nodes) => {
      for (const node of nodes || []) {
        this.expanded.add(node.key);
        if (node.children) visit(node.children);
      }
    };
    visit(this.groupTree);
    this.render();
  }

  /* ------- 分组数据 ------- */

  groupValuesFor(row, index, split) {
    const value = row[index];
    const raw = value === null || value === undefined ? '' : String(value);
    if (!split) return [raw.trim() === '' ? '(空)' : raw];
    const parts = raw.split(MULTI_VALUE_SPLIT).map((part) => part.trim()).filter(Boolean);
    if (!parts.length) return ['(空)'];
    return Array.from(new Set(parts));
  }

  compareGroupValues(a, b, columnIndex) {
    if (a === b) return 0;
    if (a === '(空)') return 1;
    if (b === '(空)') return -1;
    if (this.numericCols[columnIndex]) {
      const diff = Number(a) - Number(b);
      if (!Number.isNaN(diff) && diff !== 0) return diff;
    }
    return a.localeCompare(b, 'zh-CN', { numeric: true });
  }

  buildGroupNodes(rows, level, parentPath) {
    const { index, split } = this.groups[level];
    const buckets = new Map();

    for (const row of rows) {
      for (const token of this.groupValuesFor(row, index, split)) {
        let node = buckets.get(token);
        if (!node) {
          node = {
            value: token,
            key: JSON.stringify(parentPath.concat([String(index), token])),
            rows: []
          };
          buckets.set(token, node);
        }
        node.rows.push(row);
      }
    }

    const nodes = Array.from(buckets.values());
    const descending = !!(this.sort && this.sort.index === index && this.sort.dir === 'desc');
    nodes.sort((a, b) => {
      const result = this.compareGroupValues(a.value, b.value, index);
      if (result === 0) return 0;
      if (a.value === '(空)' || b.value === '(空)') return result;
      return descending ? -result : result;
    });

    if (level + 1 < this.groups.length) {
      const nextPath = parentPath.concat([String(index)]);
      for (const node of nodes) {
        node.children = this.buildGroupNodes(node.rows, level + 1, nextPath.concat([node.value]));
      }
    }
    return nodes;
  }

  apply() {
    let rows = this.allRows;

    if (this.search) {
      const needle = this.search.toLowerCase();
      rows = rows.filter((row) => row.some((value) =>
        value !== null && value !== undefined && String(value).toLowerCase().includes(needle)));
    }

    this.numericCols = this.columns.map((_, i) => this.isNumericColumn(i));

    if (this.sort) {
      const { index, dir } = this.sort;
      const numeric = this.numericCols[index];
      rows = rows.slice().sort((a, b) => {
        const left = a[index], right = b[index];
        if (left === null || left === undefined || left === '') return 1;
        if (right === null || right === undefined || right === '') return -1;
        const result = numeric
          ? Number(left) - Number(right)
          : String(left).localeCompare(String(right), 'zh-CN');
        return dir === 'asc' ? result : -result;
      });
    }

    this.rows = rows;

    if (this.groups.length && this.columns.length) {
      this.groupTree = this.buildGroupNodes(rows, 0, []);
      if (this.expansionPending) {
        this.expanded = new Set();
        // 只有顶层一个分组时自动展开，方便直接往下看
        if (this.groupTree.length === 1) this.expanded.add(this.groupTree[0].key);
        this.expansionPending = false;
      }
    } else {
      this.groupTree = null;
      this.expanded = new Set();
      this.expansionPending = false;
    }

    this.render();
    this.renderGroupBar();
  }

  isNumericColumn(index) {
    let checked = 0, numeric = 0;
    for (const row of this.allRows.slice(0, 200)) {
      const value = row[index];
      if (value === null || value === undefined || value === '') continue;
      checked++;
      if (typeof value === 'number') numeric++;
      else if (!Number.isNaN(Number(value)) && String(value).trim() !== '') numeric++;
    }
    return checked > 0 && numeric / checked > 0.8;
  }

  renderGroupBar() {
    const bar = this.groupBar;
    if (!bar) return;
    if (!this.columns.length || !this.groups.length) {
      bar.hidden = true;
      bar.innerHTML = '';
      return;
    }
    bar.hidden = false;

    const chips = this.groups.map((group, level) => {
      const name = this.columns[group.index] ?? `列 ${group.index + 1}`;
      const multi = this.isMultiValueColumn(group.index);
      const splitBtn = (multi || group.split)
        ? `<button class="gb-split${group.split ? ' on' : ''}" data-split="${level}" title="按逗号/分号把多值单元格拆开后再分组">拆分多值</button>`
        : '';
      return `<span class="gb-chip"><span class="gb-idx">${level + 1}</span>${escapeHtml(name)}${splitBtn}` +
        `<button class="gb-remove" data-remove="${level}" title="取消这一级分组">×</button></span>`;
    }).join('<span class="gb-sep">›</span>');

    bar.innerHTML = `<span class="gb-label">分组依据：</span>${chips}` +
      '<span class="spacer"></span>' +
      '<button class="small gb-btn" data-gb="expand">全部展开</button>' +
      '<button class="small gb-btn" data-gb="collapse">全部折叠</button>' +
      '<button class="small gb-btn" data-gb="clear">清除分组</button>';
  }

  render() {
    if (this.groupBar) this.groupBar.hidden = !this.columns.length || !this.groups.length;
    if (!this.columns.length) {
      this.scroll.innerHTML = '<div class="grid-placeholder">还没有结果。</div>';
      this.pager.innerHTML = '';
      return;
    }

    const total = this.rows.length;
    const numericCols = this.numericCols.length
      ? this.numericCols
      : this.columns.map((_, i) => this.isNumericColumn(i));
    const depthCols = this.columns.map((name) => DEPTH_COLUMNS.has(name));
    const grouped = this.groups.length > 0 && !!this.groupTree;

    const head = this.columns.map((name, i) => {
      const arrow = this.sort && this.sort.index === i ? `<span class="arrow">${this.sort.dir === 'asc' ? '▲' : '▼'}</span>` : '';
      const level = this.groups.findIndex((group) => group.index === i);
      const mark = level >= 0 ? `<span class="gmark" title="分组依据 · 第 ${level + 1} 级">▤</span>` : '';
      return `<th data-col="${i}"><span class="th-label">${escapeHtml(name)}${arrow}${mark}</span>` +
        `<button class="col-menu-btn" data-menu="${i}" title="列菜单：排序 / 分组依据" aria-label="列菜单">▾</button></th>`;
    }).join('');

    const renderLeafRow = (row) => {
      const cells = row.map((value, i) => {
        if (value === null || value === undefined || value === '') {
          return '<td class="empty"></td>';
        }
        const raw = String(value);
        const text = escapeHtml(raw);
        const depth = depthCols[i] ? DEPTH_CLASS.get(raw) : undefined;
        const cls = [];
        if (depth) cls.push(`depth-${depth}`);
        if (numericCols[i]) cls.push('num');
        return cls.length ? `<td class="${cls.join(' ')}">${text}</td>` : `<td>${text}</td>`;
      }).join('');
      return `<tr class="leaf-row">${cells}</tr>`;
    };

    let body = '';
    let pages = 1;
    let start = 0;

    if (grouped) {
      this.limitHit = false;
      let renderedLeaves = 0;

      const renderNode = (node, level) => {
        const open = this.expanded.has(node.key);
        const value = node.value === '(空)'
          ? '<span class="g-empty">(空)</span>'
          : escapeHtml(node.value);
        const colName = level > 0
          ? `<span class="g-col">${escapeHtml(this.columns[this.groups[level].index])}：</span>`
          : '';
        let html = `<tr class="group-row level-${level}" data-path="${escapeHtml(node.key)}">` +
          `<td colspan="${this.columns.length}">` +
          `<span class="g-indent" style="width:${level * 20}px"></span>` +
          `<span class="g-chevron">${open ? '▾' : '▸'}</span>` +
          `${colName}<span class="g-value">${value}</span>` +
          `<span class="g-count">(${fmt.format(node.rows.length)})</span>` +
          `</td></tr>`;
        if (!open) return html;
        if (node.children) {
          for (const child of node.children) html += renderNode(child, level + 1);
        } else {
          for (const row of node.rows) {
            if (renderedLeaves >= GROUP_LEAF_RENDER_LIMIT) { this.limitHit = true; break; }
            renderedLeaves++;
            html += renderLeafRow(row);
          }
        }
        return html;
      };

      body = this.groupTree.map((node) => renderNode(node, 0)).join('');
      if (this.limitHit) {
        body += `<tr class="group-limit"><td colspan="${this.columns.length}">` +
          `展开的行数超过 ${fmt.format(GROUP_LEAF_RENDER_LIMIT)} 行，已截断显示 —— 请折叠部分分组、用搜索收窄，或分批展开查看。` +
          `</td></tr>`;
      }
    } else {
      pages = Math.max(1, Math.ceil(total / this.pageSize));
      if (this.page > pages) this.page = pages;
      start = (this.page - 1) * this.pageSize;
      const slice = this.rows.slice(start, start + this.pageSize);
      body = slice.map(renderLeafRow).join('');
    }

    this.scroll.innerHTML = `<table class="grid${grouped ? ' grouped' : ''}">` +
      `<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;

    const noteParts = [`共 ${fmt.format(total)} 行`];
    if (grouped) {
      const levels = this.groups
        .map((group) => `${this.columns[group.index]}${group.split ? '（拆分多值）' : ''}`)
        .join(' › ');
      noteParts.push(`分组：${levels}`);
      noteParts.push(`顶层 ${fmt.format(this.groupTree.length)} 组`);
      if (this.groups.some((group) => group.split)) noteParts.push('多值拆分：一行可计入多个组');
    } else {
      const from = total === 0 ? 0 : start + 1;
      const to = Math.min(start + this.pageSize, total);
      noteParts.push(`显示 ${fmt.format(from)}–${fmt.format(to)}`);
    }
    if (this.elapsed !== undefined) noteParts.push(`${this.elapsed} ms`);
    if (this.search) noteParts.push(`搜索「${this.search}」`);
    if (this.note) noteParts.push(this.note);
    this.statusEl.textContent = noteParts.join(' · ');

    this.pager.innerHTML = '';
    if (!grouped && pages > 1) {
      const prev = document.createElement('button');
      prev.textContent = '上一页';
      prev.disabled = this.page <= 1;
      prev.onclick = () => { this.page--; this.render(); };

      const label = document.createElement('span');
      label.textContent = `第 ${this.page} / ${pages} 页`;

      const next = document.createElement('button');
      next.textContent = '下一页';
      next.disabled = this.page >= pages;
      next.onclick = () => { this.page++; this.render(); };

      this.pager.append(prev, label, next);
    }
  }
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

const reportGrid = new Grid($('#report-grid'), $('#report-pager'), $('#report-status'), $('#report-groupbar'));
const rawGrid = new Grid($('#raw-grid'), $('#raw-pager'), $('#raw-status'), $('#raw-groupbar'));

/* ---------------- tab 切换 ---------------- */

$$('.tab').forEach((tab) => {
  tab.addEventListener('click', () => switchTab(tab.dataset.tab));
});

function switchTab(name) {
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  $$('.page').forEach((page) => page.classList.toggle('active', page.id === 'page-' + name));
  try {
    if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
  } catch {
    // 某些嵌入式 / 受限环境下 replaceState 会抛 SecurityError，忽略即可
  }
}

window.addEventListener('hashchange', () => {
  const name = location.hash.replace('#', '');
  if (name) switchTab(name);
});

/* ---------------- 顶部「操作顺序」引导 ---------------- */

const guideState = { probe: false, snapshot: false, report: false };

function updateGuide() {
  const steps = document.querySelectorAll('#guide .g-step');
  const order = ['probe', 'snapshot', 'report'];
  let activeSet = false;

  order.forEach((key, index) => {
    const el = steps[index];
    if (!el) return;
    el.classList.toggle('done', !!guideState[key]);
    const isActive = !guideState[key] && !activeSet;
    if (isActive) activeSet = true;
    el.classList.toggle('active', isActive);
  });

  const next = $('#guide-next');
  if (!next) return;
  if (!guideState.probe) {
    next.innerHTML = '下一步：<b>① 点「测试连接」</b>，确认这个账号能读到全组织数据';
  } else if (!guideState.snapshot) {
    next.innerHTML = '连接没问题了 → <b>② 点「开始抽取快照」</b>，把权限落到本地 .db（要跑一会儿）';
  } else if (!guideState.report) {
    next.innerHTML = '快照就绪 → <b>切到「② 查报表」</b>挑一张看，能筛能排序';
  } else {
    next.innerHTML = '报表出来了 → 右上角 <b>导出 Excel</b> 拿去拉透视表';
  }
}

/* ---------------- 快照 ---------------- */

async function loadStatus() {
  try {
    const data = await api('/api/status');
    state.status = data;
    state.snapshots = data.snapshots || [];

    $('#version-tag').textContent = 'v' + String(data.version).split('+')[0];

    const select = $('#snapshot-select');
    const previous = state.snapshot;
    select.innerHTML = '';

    if (!state.snapshots.length) {
      select.innerHTML = '<option value="">（还没有快照）</option>';
      state.snapshot = '';
      $('#org-tag').hidden = true;
    } else {
      for (const snap of state.snapshots) {
        const option = document.createElement('option');
        option.value = snap.path;
        const org = snap.orgName || snap.fileName;
        option.textContent = `${org} · ${snap.modifiedAt}`;
        option.title = snap.path;
        select.appendChild(option);
      }
      const stillThere = state.snapshots.some((s) => s.path === previous);
      state.snapshot = stillThere ? previous : state.snapshots[0].path;
      select.value = state.snapshot;
    }

    updateOrgTag();
    if (!$('#out-dir').value.trim()) {
      $('#out-dir').value = data.paths.snapDir;
    }

    if (state.snapshots.length) guideState.snapshot = true;
    updateGuide();
  } catch (error) {
    toast('读取状态失败：' + error.message, 'err');
  }
}

function updateOrgTag() {
  const snap = state.snapshots.find((s) => s.path === state.snapshot);
  const tag = $('#org-tag');
  if (!snap) { tag.hidden = true; return; }
  const parts = [snap.orgName, snap.orgVersion ? 'v' + snap.orgVersion.split('.').slice(0, 2).join('.') : null,
    `快照 ${snap.modifiedAt}`].filter(Boolean);

  if (snap.roleScope === 'assigned' && snap.rolesCovered) {
    parts.push(`角色权限只含已分配的 ${snap.rolesCovered}/${snap.rolesTotal} 个角色`);
  }

  tag.textContent = parts.join(' · ');
  tag.title = snap.roleScope === 'assigned'
    ? '未分配给任何用户或团队的角色没有抽取权限明细，这是默认行为（重新抽取时可选「全部角色」）。'
    : '';
  tag.hidden = false;
}

$('#snapshot-select').addEventListener('change', (event) => {
  state.snapshot = event.target.value;
  updateOrgTag();
  if (state.rawLoaded) loadTables();
});

$('#btn-refresh').addEventListener('click', async () => {
  await loadStatus();
  toast('已刷新快照列表', 'ok');
});

/* ---------------- 快照文件管理 ---------------- */

const KIND_TEXT = {
  snapshot: { label: '可用', cls: 'ok' },
  demo: { label: '演示', cls: 'demo' },
  incomplete: { label: '未完成', cls: 'bad' },
  sidecar: { label: '伴生', cls: 'side' },
};

let storageData = null;

async function loadStorage() {
  const box = $('#storage-list');
  box.innerHTML = '<div class="log-line muted">读取中…</div>';
  try {
    storageData = await api('/api/storage');
    renderStorage(storageData);
  } catch (error) {
    box.innerHTML = `<div class="log-line err">读取失败：${escapeHtml(error.message)}</div>`;
  }
}

function renderStorage(data) {
  const t = data.totals;
  const parts = [`共 <b>${t.count}</b> 个文件，占用 <b>${t.bytesText}</b>`];
  if (t.snapshotCount) parts.push(`可用快照 ${t.snapshotCount} 份（${t.snapshotBytesText}）`);
  if (t.demoCount) parts.push(`演示 ${t.demoCount} 份（${t.demoBytesText}）`);
  if (t.incompleteCount) parts.push(`失败残留 ${t.incompleteCount} 个（${t.incompleteBytesText}）`);
  // 伴生文件在下一行折叠说明，这里不再重复计数

  const sidecarNote = data.sidecars && data.sidecars.text
    ? `<br><span class="muted">${escapeHtml(data.sidecars.text)}</span>`
    : '';

  $('#storage-summary').innerHTML =
    parts.join(' · ') + `<br>目录 <span class="mono">${escapeHtml(data.dir)}</span>` + sidecarNote;

  const box = $('#storage-list');
  if (!data.files.length) {
    box.innerHTML = '<div class="log-line muted">snap 目录里还没有快照。</div>';
    return;
  }

  box.innerHTML = data.files.map((f) => {
    const kind = KIND_TEXT[f.kind] || KIND_TEXT.snapshot;
    const meta = [f.orgName, f.roleScopeText,
      f.rolesCovered ? `覆盖 ${f.rolesCovered}/${f.rolesTotal} 个角色` : null].filter(Boolean).join(' · ');
    let sub = meta;
    if (!sub) {
      if (f.kind === 'incomplete') sub = '抽取中断留下的半成品，可安全删除';
      else if (f.kind === 'sidecar') sub = f.orphan ? '主库已不在，可以删' : '跟随主库一起删除';
      else sub = '';
    }
    const deletable = f.kind !== 'sidecar' || f.orphan;

    return `<div class="storage-row">
      <span class="kind ${kind.cls}">${kind.label}</span>
      <div class="s-main">
        <div class="s-name">${escapeHtml(f.fileName)}</div>
        <div class="s-sub">${escapeHtml(sub)}</div>
      </div>
      <span class="s-size">${escapeHtml(f.sizeText)}</span>
      <span class="s-time">${escapeHtml(f.modifiedAt || '')}</span>
      ${deletable ? `<button class="small" data-del="${escapeHtml(f.fileName)}">删除</button>` : ''}
    </div>`;
  }).join('');

  box.querySelectorAll('button[data-del]').forEach((button) => {
    button.addEventListener('click', () => deleteSnapshot(button.getAttribute('data-del')));
  });
}

function currentSnapshotName() {
  return state.snapshot ? state.snapshot.split(/[\\/]/).pop() : '';
}

async function deleteSnapshot(fileName) {
  const lines = [`确定删除 ${fileName}？`, '', '会连同伴生文件一起删，不进回收站，无法恢复。'];
  if (fileName === currentSnapshotName()) {
    lines.push('', '这是当前选中的快照，删掉后会自动切到其它快照。');
  }
  if (!window.confirm(lines.join('\n'))) return;

  try {
    const result = await api('/api/storage/delete', { method: 'POST', body: { fileNames: [fileName] } });
    const failed = result.failed || [];
    if (failed.length) {
      toast(`部分文件删不掉：${failed.map((f) => f.fileName).join('、')}`, 'err');
    } else {
      toast(`已删除，释放 ${result.freedText}`, 'ok');
    }
    renderStorage(result.storage);
    await loadStatus();
  } catch (error) {
    toast('删除失败：' + error.message, 'err');
  }
}

function cleanupBody(dryRun) {
  const keepRaw = $('#clean-keep').value.trim();
  const keep = keepRaw === '' ? null : Math.max(0, parseInt(keepRaw, 10) || 0);

  return {
    removeIncomplete: $('#clean-incomplete').checked,
    removeOrphanSidecars: $('#clean-orphan').checked,
    keepRecent: keep,
    dryRun,
  };
}

async function runCleanup() {
  const body = cleanupBody(true);
  if (!body.removeIncomplete && !body.removeOrphanSidecars && body.keepRecent === null) {
    toast('没有勾选任何清理项', 'err');
    return;
  }

  try {
    const preview = await api('/api/storage/cleanup', { method: 'POST', body });
    if (!preview.planned || !preview.planned.length) {
      toast(preview.message || '没有需要清理的文件', 'ok');
      renderStorage(preview.storage);
      return;
    }

    const list = preview.planned.slice(0, 8).join('\n  ');
    const more = preview.planned.length > 8 ? `\n  … 还有 ${preview.planned.length - 8} 个` : '';
    const ask = `将删除 ${preview.planned.length} 个文件，释放 ${preview.plannedText}：\n\n  ${list}${more}\n\n删除后无法恢复，继续？`;
    if (!window.confirm(ask)) return;

    const result = await api('/api/storage/cleanup', { method: 'POST', body: cleanupBody(false) });
    const failed = result.failed || [];
    if (failed.length) {
      toast(`已删 ${result.deleted.length} 个，${failed.length} 个删不掉`, 'err');
    } else {
      toast(`已清理 ${result.deleted.length} 个文件，释放 ${result.freedText}`, 'ok');
    }
    renderStorage(result.storage);
    await loadStatus();
  } catch (error) {
    toast('清理失败：' + error.message, 'err');
  }
}

$('#btn-storage').addEventListener('click', () => {
  $('#storage-modal').hidden = false;
  loadStorage();
});

$('#storage-modal').addEventListener('click', (event) => {
  if (event.target.closest('[data-close]')) $('#storage-modal').hidden = true;
});

$('#btn-cleanup').addEventListener('click', runCleanup);

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('#storage-modal').hidden) $('#storage-modal').hidden = true;
});

/* ---------------- ① 连接 ---------------- */

function applyAuthMode() {
  const mode = $('#auth-mode').value;
  const show = (selector, visible) => { $(selector).hidden = !visible; };

  show('#field-conn', mode === 'connstring');
  show('#field-user', mode === 'interactive');
  show('#field-appid', mode === 'clientsecret' || mode === 'devicecode');
  show('#field-secret', mode === 'clientsecret');

  // 连接字符串模式下，组织地址/云都不需要
  $('#url').closest('.field').hidden = mode === 'connstring';
  $('#cloud').closest('.field').parentElement.hidden = mode === 'connstring';
}

$('#auth-mode').addEventListener('change', applyAuthMode);

function connectionPayload() {
  if (state.status && state.status.hostedInToolbox) {
    return {};
  }
  const mode = $('#auth-mode').value;
  const body = { auth: mode, cloud: $('#cloud').value };

  if (mode === 'connstring') {
    body.conn = $('#conn').value.trim();
    if (!body.conn) throw new Error('请粘贴 connection string');
    body.cloud = 'auto';
    return body;
  }

  body.url = $('#url').value.trim();
  if (!body.url) throw new Error('请填写组织地址，例如 https://yourorg.crm.dynamics.com');

  if (mode === 'interactive') {
    body.username = $('#username').value.trim();
  } else {
    body.clientId = $('#client-id').value.trim();
    body.tenant = $('#tenant').value.trim();
    if (mode === 'clientsecret') {
      if (!body.clientId) throw new Error('请填写 Application ID');
      body.clientSecret = $('#client-secret').value;
      if (!body.clientSecret) throw new Error('请填写 Client Secret');
      if (!body.tenant) throw new Error('应用密钥方式必须填 Tenant ID');
    }
  }
  return body;
}

$('#btn-test').addEventListener('click', async () => {
  const button = $('#btn-test');
  let payload;
  try { payload = connectionPayload(); }
  catch (error) { toast(error.message, 'err'); return; }

  button.disabled = true;
  clearLog();
  appendLog('连接中…' + (payload.auth === 'interactive' || payload.auth === 'devicecode'
    ? '（如弹出登录窗口，请先在窗口里完成登录）' : ''), 'step');

  try {
    const data = await api('/api/test-connection', { method: 'POST', body: payload });
    renderProbe(data);
    toast('连接成功', 'ok');
  } catch (error) {
    appendLog('✗ 连接失败：' + error.message, 'err');
    if (error.detail) appendLog(error.detail, 'err');
  } finally {
    button.disabled = false;
  }
});

function renderProbe(data) {
  const line = (text, kind = '') => appendLog(text, kind);

  guideState.probe = true;
  updateGuide();

  appendLog(`✓ 连接成功（${data.elapsedSeconds}s，${data.authMode} / ${data.cloud}）`, 'ok');
  line(`组织：${data.org.friendlyName || '?'}（${data.org.uniqueName || '?'}）  版本 ${data.org.version || '?'}`);
  line(`当前账号：${data.user.fullName || '?'} <${data.user.domainName || '?'}>`);
  line(`业务部门：${data.user.businessUnit || '?'}${data.user.disabled ? '  ⚠ 账号已禁用' : ''}`);

  const hr = document.createElement('hr');
  $('#log').appendChild(hr);

  line(`直接分配的角色：${data.roles.direct.length} 个`, 'head');
  data.roles.direct.forEach((name) => line('  · ' + name));

  line(`经团队拿到的角色：${data.roles.viaTeams.length} 个`, 'head');
  data.roles.viaTeams.forEach((item) => line(`  · ${item.role}  ←  ${item.team}`));

  line(`去重后有效角色数：${data.roles.distinct}`, 'head');

  const counts = document.createElement('hr');
  $('#log').appendChild(counts);
  line('关键表行数抽查：', 'head');
  for (const c of data.counts) {
    if (c.error) {
      line(`  ${c.entity.padEnd(18)} 读取失败：${c.error}`, 'err');
      continue;
    }
    if (c.count === null || c.count === undefined) {
      line(`  ${c.entity.padEnd(18)} ${'> 50,000'.padStart(10)} 行  ${c.note ? '· ' + c.note : ''}`, 'warn');
      continue;
    }
    line(`  ${c.entity.padEnd(18)} ${fmt.format(c.count).padStart(10)} 行  (${c.ms} ms)`);
  }

  if (data.scale && data.scale.perRole) {
    const s = data.scale;
    const hr2 = document.createElement('hr');
    $('#log').appendChild(hr2);
    line('角色权限表规模预估（决定抽取要不要收范围）：', 'head');
    line(`  单个角色权限行数（样本 ${s.sampleRole || '—'}）：${fmt.format(s.perRole)}`);
    line(`  已分配角色：${s.assignedRoles} 个 → 约 ${fmt.format(s.assignedRows)} 行`);
    line(`  全部角色：${s.allRoles} 个 → 约 ${fmt.format(s.allRows)} 行` +
      (s.allIsHuge ? '   ← 太多，别用全量' : ''), s.allIsHuge ? 'warn' : '');
  }

  const fatal = data.issues.filter((i) => i.fatal !== false);
  const advice = data.issues.filter((i) => i.fatal === false);

  if (fatal.length) {
    line('异常步骤：', 'head');
    fatal.forEach((i) => line(`  ${i.step}：${i.message}`, 'err'));
  }

  if (advice.length) {
    line('提示：', 'head');
    advice.forEach((i) => line(`  ${i.message}`, 'warn'));
  }

  line('角色权限范围默认「已分配角色」，上面这个预估就是它能省掉多少。确认无误后点「② 开始抽取快照」。', 'step');
}

$('#btn-snapshot').addEventListener('click', async () => {
  let payload;
  try { payload = connectionPayload(); }
  catch (error) { toast(error.message, 'err'); return; }

  payload.outDir = $('#out-dir').value.trim() || null;
  payload.roleScope = $('#role-scope').value;

  const button = $('#btn-snapshot');
  button.disabled = true;
  clearLog();
  appendLog('正在启动抽取任务…', 'step');

  try {
    const data = await api('/api/snapshot', { method: 'POST', body: payload });
    if (!data || !data.jobId) throw new Error('服务端没有返回任务号，抽取没有启动。');
    pollJob(data.jobId);
  } catch (error) {
    appendLog('✗ ' + error.message, 'err');
    button.disabled = false;
  }
});

function pollJob(jobId) {
  clearTimeout(state.jobTimer);
  const pollToken = ++state.jobPollSeq;
  $('#job-state').textContent = '抽取中…';

  async function tick() {
    if (pollToken !== state.jobPollSeq) return;
    try {
      const job = await api('/api/snapshot/' + jobId);
      if (pollToken !== state.jobPollSeq) return;

      $('#job-state').textContent = job.state === 'running'
        ? [job.currentStep || '抽取中', job.message, job.elapsedSeconds + 's'].filter(Boolean).join(' · ')
        : (job.state === 'done' ? `完成 · ${job.elapsedSeconds}s` : '失败');

      if (job.state === 'running') {
        renderSteps(job.steps, job.currentStep);
        state.jobTimer = setTimeout(tick, 700);
        return;
      }

      $('#btn-snapshot').disabled = false;

      if (job.state === 'done') {
        clearLog();
        appendLog(`✓ 快照已生成：${job.path}`, 'ok');
        appendLog(`总耗时 ${job.elapsedSeconds}s`, '');
        appendLog('每步行数：');
        job.steps.forEach((s) => appendLog(`  ${String(s.step).padEnd(22)} ${fmt.format(s.rows).padStart(10)} 行  (${s.ms} ms)`));
        toast('快照抽取完成', 'ok');

        await loadStatus();
        const created = state.snapshots.find((s) => s.path === job.path);
        if (created) {
          state.snapshot = created.path;
          $('#snapshot-select').value = created.path;
          updateOrgTag();
        }
        await loadReports();
        switchTab('report');
      } else {
        appendLog('✗ 抽取失败：' + (job.error || '未知错误'), 'err');
        toast('抽取失败，看右侧日志', 'err');
      }
    } catch (error) {
      if (pollToken !== state.jobPollSeq) return;
      $('#btn-snapshot').disabled = false;
      if (error.status === 404) {
        appendLog('✗ 任务丢失：服务进程重启过，任务列表在内存里，重启即丢。重新点「② 开始抽取快照」即可。', 'err');
      } else {
        appendLog('✗ 轮询失败：' + error.message, 'err');
      }
    }
  }

  state.jobTimer = setTimeout(tick, 400);
}

function renderSteps(steps, current) {
  if (!steps || !steps.length) return;
  // 只重画最后几步，避免日志被刷爆：用一个固定区域
  let box = $('#step-box');
  if (!box) {
    box = document.createElement('div');
    box.id = 'step-box';
    box.className = 'log-line muted';
    $('#log').appendChild(box);
  }
  const done = steps.filter((s) => s.done).length;
  box.textContent = `已完成 ${done} 步 / 当前：${current || '…'}  ` +
    steps.map((s) => `${s.step}:${fmt.format(s.rows)}`).join('  ');
}

$('#btn-demo').addEventListener('click', async () => {
  const button = $('#btn-demo');
  button.disabled = true;
  try {
    const data = await api('/api/demo', { method: 'POST', body: {} });
    await loadStatus();
    state.snapshot = data.path;
    $('#snapshot-select').value = data.path;
    updateOrgTag();
    await loadReports();
    toast('演示快照已生成，已切到报表页', 'ok');
    switchTab('report');
  } catch (error) {
    toast('生成演示数据失败：' + error.message, 'err');
  } finally {
    button.disabled = false;
  }
});

/* ---------------- ② 报表 ---------------- */

async function loadReports() {
  if (state.reports.length) return;
  try {
    const data = await api('/api/reports');
    state.reports = data.reports;
    const select = $('#report-select');
    select.innerHTML = '';
    for (const report of state.reports) {
      const option = document.createElement('option');
      option.value = report.name;
      option.textContent = report.title;
      select.appendChild(option);
    }
    selectReport(state.reports[0]);
  } catch (error) {
    toast('读取报表清单失败：' + error.message, 'err');
  }
}

function selectReport(report) {
  state.report = report;
  $('#report-select').value = report.name;
  $('#report-hint').textContent = report.hint || '';

  for (const field of $$('#filters .field')) {
    const key = field.dataset.f;
    const enabled = report.filters && report.filters[key];
    field.classList.toggle('disabled', !enabled);
  }
}

$('#report-select').addEventListener('change', (event) => {
  const report = state.reports.find((r) => r.name === event.target.value);
  if (report) selectReport(report);
});

function filterPayload(report = state.report) {
  const allowed = (report && report.filters) || {};
  const rights = allowed.rights
    ? $$('#filters .rights .checks input:checked')
        .map((c) => Number(c.value))
        .filter((n) => Number.isFinite(n))
    : null;
  return {
    user: allowed.user ? ($('#f-user').value.trim() || null) : null,
    role: allowed.role ? ($('#f-role').value.trim() || null) : null,
    team: allowed.team ? ($('#f-team').value.trim() || null) : null,
    entity: allowed.entity ? ($('#f-entity').value.trim() || null) : null,
    businessUnit: allowed.businessUnit ? ($('#f-bu').value.trim() || null) : null,
    rights: rights && rights.length ? rights : null,
    depthMin: allowed.depth ? (Number($('#f-depth').value) || 0) : 0,
    excludeDefaultTeam: allowed.excludeDefaultTeam ? $('#f-exclude-default').checked : false,
  };
}

$('#btn-query').addEventListener('click', runReport);

async function runReport() {
  if (!requireSnapshot()) return;
  if (!state.report) return;

  const button = $('#btn-query');
  button.disabled = true;
  $('#report-status').textContent = '查询中…';

  try {
    const data = await api('/api/report', {
      method: 'POST',
      body: { snapshot: state.snapshot, report: state.report.name, filter: filterPayload(state.report) },
    });
    const note = data.data.truncated
      ? `只回传前 ${fmt.format(data.data.returned)} 行，导出为全量 ${fmt.format(data.data.total)} 行`
      : '';
    reportGrid.setData(data.data, note);
    $('#quick-filter').disabled = false;
    toast(`${data.title}：${fmt.format(data.data.total)} 行`, 'ok');

    guideState.report = true;
    updateGuide();
  } catch (error) {
    $('#report-status').textContent = '查询失败：' + error.message;
    toast('查询失败：' + error.message, 'err');
  } finally {
    button.disabled = false;
  }
}

$('#quick-filter').addEventListener('input', (event) => reportGrid.setSearch(event.target.value));

$('#btn-export-one').addEventListener('click', async () => {
  if (!requireSnapshot() || !state.report) return;
  await exportReport(state.report.name, 'xlsx');
});

$('#btn-export-all').addEventListener('click', async () => {
  if (!requireSnapshot()) return;
  await exportReport('all', 'xlsx');
});

async function exportReport(reportName, format) {
  const button = reportName === 'all' ? $('#btn-export-all') : $('#btn-export-one');
  button.disabled = true;
  try {
    const filter = reportName === 'all' ? {} : filterPayload(state.report);
    const data = await api('/api/export', {
      method: 'POST',
      body: { snapshot: state.snapshot, report: reportName, filter, format },
    });
    download(data.url, data.fileName);
    toast(`已导出 ${data.fileName}（${fmt.format(data.rows ?? 0)} 行）`, 'ok');
  } catch (error) {
    toast('导出失败：' + error.message, 'err');
  } finally {
    button.disabled = false;
  }
}

function download(url, fileName) {
  const link = document.createElement('a');
  link.href = resolveApiUrl(url);
  if (fileName) link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/* ---------------- ③ 原始数据 ---------------- */

async function loadTables() {
  if (!requireSnapshot()) return;
  try {
    const data = await api('/api/tables?snapshot=' + encodeURIComponent(state.snapshot));
    const select = $('#table-select');
    select.innerHTML = '';
    for (const table of data.tables) {
      const option = document.createElement('option');
      option.value = table.name;
      const kind = table.type === 'view' ? '视图' : '表';
      option.textContent = `${table.name}  ·  ${kind}  ·  ${fmt.format(table.rows ?? 0)} 行`;
      select.appendChild(option);
    }
    state.rawLoaded = true;

    const preferred = data.tables.find((t) => t.name === 'v_user_entity_priv') || data.tables[0];
    if (preferred) {
      select.value = preferred.name;
      $('#sql-input').value = `SELECT * FROM "${preferred.name}" LIMIT 500`;
    }
  } catch (error) {
    toast('读取表清单失败：' + error.message, 'err');
  }
}

$('#btn-load-table').addEventListener('click', async () => {
  const table = $('#table-select').value;
  if (!table) { toast('先选一个表或视图', 'err'); return; }

  $('#sql-input').value = `SELECT * FROM "${table}" LIMIT 500`;
  await runSql();
});

$('#btn-run-sql').addEventListener('click', runSql);

async function runSql() {
  if (!requireSnapshot()) return;

  const sql = $('#sql-input').value.trim();
  if (!sql) { toast('SQL 不能为空', 'err'); return; }

  const button = $('#btn-run-sql');
  button.disabled = true;
  $('#raw-status').textContent = '执行中…';

  try {
    const data = await api('/api/sql', { method: 'POST', body: { snapshot: state.snapshot, sql } });
    rawGrid.setData(data.data);
    $('#raw-quick').disabled = false;
  } catch (error) {
    $('#raw-status').textContent = '执行失败：' + error.message;
    toast('SQL 执行失败：' + error.message, 'err');
  } finally {
    button.disabled = false;
  }
}

$('#raw-quick').addEventListener('input', (event) => rawGrid.setSearch(event.target.value));

$('#btn-export-raw').addEventListener('click', async () => {
  if (!requireSnapshot()) return;
  const sql = $('#sql-input').value.trim();
  if (!sql) { toast('先执行一条查询再导出', 'err'); return; }

  const button = $('#btn-export-raw');
  button.disabled = true;
  try {
    const data = await api('/api/export-query', {
      method: 'POST',
      body: { snapshot: state.snapshot, sql, format: 'csv' },
    });
    download(data.url, data.fileName);
    toast(`已导出 ${data.fileName}（${fmt.format(data.rows)} 行）`, 'ok');
  } catch (error) {
    toast('导出失败：' + error.message, 'err');
  } finally {
    button.disabled = false;
  }
});

/* ---------------- 公共 ---------------- */

function requireSnapshot() {
  if (!state.snapshot) {
    toast('还没有可用快照：先到「① 连接与抽取」抽一次，或点「先看演示数据」', 'err');
    switchTab('connect');
    return false;
  }
  return true;
}

/* ---------------- 启动 ---------------- */

function applyHostedModeUi(statusData) {
  if (!statusData || !statusData.hostedInToolbox) return;

  // 将快照选择器与操作按钮并入 .tabs 右侧，把 3 层顶栏合并为 1 层紧凑栏
  const tabsNav = document.querySelector('nav.tabs');
  if (tabsNav && !tabsNav.querySelector('.tabs-tools')) {
    const toolsWrap = document.createElement('div');
    toolsWrap.className = 'tabs-tools';
    ['.snap-pick', '#btn-refresh', '#btn-storage'].forEach((sel) => {
      const el = document.querySelector(`.topbar ${sel}`);
      if (el) toolsWrap.appendChild(el);
    });
    tabsNav.appendChild(toolsWrap);
  }

  const formCard = document.querySelector('#page-connect .col-form .card');
  if (!formCard) return;

  let banner = document.getElementById('toolbox-hosted-banner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'toolbox-hosted-banner';
    banner.className = 'hosted-banner';
    formCard.insertBefore(banner, formCard.children[1] || null);
    // 隐藏独立的连接输入控件，改为直接复用工作台顶部统一登录态
    formCard.querySelectorAll('.field, .grid2, #field-conn, #field-appid').forEach((el) => {
      if (!el.closest('.role-scope-box') && !el.querySelector('#role-scope')) {
        el.hidden = true;
      }
    });
  }

  const c = statusData.hostedConnection;
  if (c) {
    banner.className = 'hosted-banner';
    banner.innerHTML = `<strong>已复用当前工作台连接（Online / OP）</strong><br>`
      + `环境：<b>${c.profileName || c.organizationName}</b>（${c.environmentType === 'OnPremises' ? 'OP 本地版' : c.cloudName} · ${c.detectedApiVersion}）<br>`
      + `账号：${c.userDisplayName} · <code>${c.orgUrl}</code>`;
  } else {
    banner.className = 'hosted-banner warn';
    banner.innerHTML = `<strong>工作台尚未连接环境</strong><br>`
      + `请先在工作台顶部栏连接一个 Online 或 OP 本地版环境，再执行测试连接或抽取快照。`
      + `<div class="hosted-actions"><button type="button" id="btn-hosted-switch" class="small primary">打开连接管理</button></div>`;
    const sw = document.getElementById('btn-hosted-switch');
    if (sw) sw.onclick = () => { try { window.parent.postMessage({ type: 'toolbox:open-connection-manager' }, window.location.origin); } catch {} };
  }
}

(async function init() {
  applyAuthMode();
  updateGuide();
  await loadStatus();
  applyHostedModeUi(state.status);
  window.addEventListener('message', async (ev) => {
    if (ev.origin !== window.location.origin) return;
    if (ev.data && ev.data.type === 'toolbox:connection-changed') {
      await loadStatus();
      applyHostedModeUi(state.status);
    }
  });
  if (window.parent && window.parent !== window) {
    try { window.parent.postMessage({ type: 'toolbox:ready' }, window.location.origin); } catch {}
  }
  await loadReports();
  await loadTables();

  const hash = location.hash.replace('#', '');
  if (hash && document.getElementById('page-' + hash)) {
    switchTab(hash);
  } else if (state.snapshot) {
    // 有快照就直接进报表页，省一步点击
    switchTab('report');
  }

  // 进报表页时先跑一次默认报表，打开就有数据可看
  if (state.snapshot) {
    if (!state.report && state.reports.length) selectReport(state.reports[0]);
    if (state.report) await runReport();
    if (hash === 'raw') await runSql();
  }

  // ?manage=1 直接展开快照管理，方便把"清理入口"存成书签
  if (new URLSearchParams(location.search).get('manage') === '1') {
    $('#storage-modal').hidden = false;
    await loadStorage();
  }
})().catch((error) => {
  console.error(error);
  toast('页面初始化失败：' + error.message, 'err');
});
