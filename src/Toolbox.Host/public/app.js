'use strict';

(function () {
  const state = {
    connections: [],
    activeConnectionId: null,
    activeConnection: null,
    pendingDeviceCode: null,
    plugins: [],
    openTabs: [{ id: 'home', title: '首页', accent: '#2563eb', closable: false }],
    activeTabId: 'home',
    editingId: null,
    busyPlugins: {},
    homeCategory: 'all',
    homeQuery: '',
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ---------------- 主题切换与 iframe 同步 ---------------- */
  function getStoredThemeChoice() {
    try {
      const saved = localStorage.getItem('toolbox.theme');
      if (saved === 'dark' || saved === 'light') return saved;
    } catch { /* ignore */ }
    return 'system';
  }

  function getCurrentTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }

  function updateThemeControls() {
    const choice = getStoredThemeChoice();
    const group = $('themeModeGroup');
    if (group) {
      group.querySelectorAll('[data-theme-choice]').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-theme-choice') === choice);
      });
    }
  }

  function broadcastThemeToIframes(theme) {
    for (const t of state.openTabs) {
      if (t.id === 'home') continue;
      const pane = $(`pane-${t.id}`);
      const frame = pane ? pane.querySelector('iframe.plugin-iframe') : null;
      if (frame && frame.contentWindow) {
        try {
          frame.contentWindow.postMessage({ type: 'toolbox:theme-changed', theme }, window.location.origin);
        } catch { /* ignore */ }
      }
    }
  }

  function setThemeChoice(choice) {
    if (choice === 'system') {
      try { localStorage.removeItem('toolbox.theme'); } catch { /* ignore */ }
      const effective = (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', effective);
      updateThemeControls();
      broadcastThemeToIframes(effective);
      return;
    }
    const next = choice === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('toolbox.theme', next); } catch { /* ignore */ }
    updateThemeControls();
    broadcastThemeToIframes(next);
  }

  /* ---------------- 浏览器 / Profile 记忆设置 ---------------- */
  let browserState = null;

  function formatBrowserSummary(st) {
    if (!st || !st.resolved || !st.resolved.profileDir) return '系统默认浏览器';
    const bLabel = st.resolved.browser === 'chrome' ? 'Chrome' : 'Edge';
    const name = st.resolved.name || st.resolved.profileDir;
    return `${bLabel} · ${name}`;
  }

  function renderBrowserPreference(st) {
    browserState = st;
    const summary = formatBrowserSummary(st);
    const footerTxt = $('footerBrowserText');
    if (footerTxt) footerTxt.textContent = summary;

    const btnLabel = $('prefsBtnLabel');
    const prefsBtn = $('prefsBtn');
    if (btnLabel) btnLabel.textContent = (st && st.resolved && st.resolved.profileDir) ? summary : '浏览器偏好';
    if (prefsBtn) prefsBtn.title = `下次启动浏览器：${summary}（点击更改）`;

    const sel = $('browserProfileSelect');
    const status = $('browserPrefStatus');
    if (!sel) return;

    const curVal = (st && st.resolved && st.resolved.profileDir)
      ? `${st.resolved.browser || 'edge'}::${st.resolved.profileDir}`
      : '';

    const profiles = (st && st.profiles) || [];
    const edgeProfiles = profiles.filter((p) => p.browser === 'edge');
    const chromeProfiles = profiles.filter((p) => p.browser === 'chrome');

    const parts = [`<option value=""${!curVal ? ' selected' : ''}>系统默认浏览器（推荐 · 跟随当前浏览器登录态）</option>`];
    const renderOpt = (p) => {
      const val = `${p.browser}::${p.profileDir}`;
      const lbl = p.email ? `${p.name} · ${p.email}` : `${p.name} (${p.profileDir})`;
      return `<option value="${esc(val)}"${val === curVal ? ' selected' : ''}>${esc(lbl)}</option>`;
    };
    if (edgeProfiles.length) {
      parts.push(`<optgroup label="Microsoft Edge 配置文件">${edgeProfiles.map(renderOpt).join('')}</optgroup>`);
    }
    if (chromeProfiles.length) {
      parts.push(`<optgroup label="Google Chrome 配置文件">${chromeProfiles.map(renderOpt).join('')}</optgroup>`);
    }
    sel.innerHTML = parts.join('');

    if (status) {
      status.className = 'prefs-status';
      if (st && st.resolved && st.resolved.profileDir) {
        status.textContent = `当前已记住：下次启动将自动使用「${summary}」打开。`;
      } else {
        const detectedHint = profiles.length
          ? `已探测到 ${profiles.length} 个本机浏览器配置文件，可按需固定。`
          : '未探测到 Edge / Chrome 配置文件，将使用系统默认浏览器。';
        status.textContent = `当前跟随系统默认浏览器。${detectedHint}`;
      }
    }
  }

  async function loadBrowserPreference() {
    try {
      const res = await api('/api/browser');
      if (res && res.ok) renderBrowserPreference(res);
    } catch { /* ignore */ }
  }

  async function saveBrowserPreference(andOpen) {
    const sel = $('browserProfileSelect');
    const status = $('browserPrefStatus');
    const raw = sel ? sel.value : '';
    let browser = 'default';
    let profileDir = '';
    if (raw && raw.includes('::')) {
      const idx = raw.indexOf('::');
      browser = raw.slice(0, idx);
      profileDir = raw.slice(idx + 2);
    }

    const res = await api('/api/browser', {
      method: 'POST',
      body: JSON.stringify({
        browser,
        profileDir: profileDir || null,
        appMode: false,
        open: !!andOpen,
        url: window.location.origin,
      }),
    });

    if (!res || !res.ok) {
      if (status) {
        status.className = 'prefs-status err';
        status.textContent = (res && res.error) || '保存浏览器偏好失败';
      }
      return;
    }

    if (res.state) renderBrowserPreference(res.state);
    const summary = formatBrowserSummary(res.state);
    const msg = andOpen
      ? `已记住并在「${summary}」中打开工作台`
      : (profileDir ? `已记住：下次启动将用「${summary}」打开` : '已恢复：下次启动将用系统默认浏览器打开');
    if (status) {
      status.className = 'prefs-status ok';
      status.textContent = msg;
    }
    showToast(msg, 'ok');
  }

  function openPrefsModal() {
    updateThemeControls();
    $('prefsModal').classList.remove('hidden');
    loadBrowserPreference();
  }

  function closePrefsModal() {
    $('prefsModal').classList.add('hidden');
  }

  /* ---------------- 通用 Toast & 弹窗 ---------------- */
  let toastTimer = null;
  function showToast(text, kind = '') {
    const el = $('hostToast');
    if (!el) return;
    el.textContent = text;
    el.className = `host-toast${kind ? ` ${kind}` : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), kind === 'err' ? 5000 : 2800);
  }

  let dialogResolver = null;
  function showDialog({ title = '提示', html = '', text = '', confirmText = '确定', cancelText = null, danger = false }) {
    return new Promise((resolve) => {
      dialogResolver = resolve;
      $('dialogTitle').textContent = title;
      if (html) $('dialogBody').innerHTML = html;
      else $('dialogBody').textContent = text;

      const cancelBtn = $('dialogCancelBtn');
      const okBtn = $('dialogOkBtn');
      cancelBtn.classList.toggle('hidden', !cancelText);
      if (cancelText) cancelBtn.textContent = cancelText;
      okBtn.textContent = confirmText;
      okBtn.className = danger ? 'btn btn-danger' : 'btn btn-primary';
      $('dialogModal').classList.remove('hidden');
    });
  }

  function closeDialog(result) {
    $('dialogModal').classList.add('hidden');
    if (dialogResolver) {
      const r = dialogResolver;
      dialogResolver = null;
      r(result);
    }
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok && data.ok !== false) data.ok = false;
    return data;
  }

  /* ---------------- 状态加载与实时同步 ---------------- */
  let deviceCodeTimer = null;
  let sseReconnectTimer = null;
  let workbenchDebounceTimer = null;
  let workbenchInFlight = null;
  let workbenchNeedsRerun = false;
  let lastConnectionKey = null;
  const dirtyTabs = new Set();

  function computeConnectionKey() {
    const ac = state.activeConnection;
    const summary = state.connections.map((c) => `${c.id}:${c.isConnected ? 1 : 0}:${c.isActive ? 1 : 0}`).join(',');
    return `${state.activeConnectionId || ''}|${ac ? `${ac.orgUrl}|${ac.connectedAt || ''}|${ac.detectedApiVersion || ''}` : ''}|${summary}`;
  }

  function buildConnectionMessage() {
    return {
      type: 'toolbox:connection-changed',
      activeConnectionId: state.activeConnectionId,
      activeConnection: state.activeConnection,
      connections: state.connections,
    };
  }

  function postConnectionToTab(tabId) {
    const pane = $(`pane-${tabId}`);
    const frame = pane ? pane.querySelector('iframe.plugin-iframe') : null;
    if (!frame || !frame.contentWindow) return false;
    try {
      frame.contentWindow.postMessage(buildConnectionMessage(), window.location.origin);
      frame.contentWindow.postMessage({ type: 'toolbox:theme-changed', theme: getCurrentTheme() }, window.location.origin);
      dirtyTabs.delete(tabId);
      return true;
    } catch {
      return false;
    }
  }

  function notifyIframesConnectionChanged() {
    for (const t of state.openTabs) {
      if (t.id === 'home') continue;
      if (t.id === state.activeTabId) {
        postConnectionToTab(t.id);
      } else {
        dirtyTabs.add(t.id);
      }
    }
  }

  function scheduleLoadWorkbench(delayMs = 80) {
    if (workbenchDebounceTimer) clearTimeout(workbenchDebounceTimer);
    workbenchDebounceTimer = setTimeout(() => {
      workbenchDebounceTimer = null;
      loadWorkbench();
    }, delayMs);
  }

  async function loadWorkbench() {
    if (workbenchDebounceTimer) {
      clearTimeout(workbenchDebounceTimer);
      workbenchDebounceTimer = null;
    }
    if (workbenchInFlight) {
      workbenchNeedsRerun = true;
      return workbenchInFlight;
    }

    workbenchInFlight = (async () => {
      const data = await api('/api/workbench');
      if (!data || !data.ok) return;
      state.connections = data.connections || [];
      state.activeConnectionId = data.activeConnectionId || null;
      state.activeConnection = data.activeConnection || null;
      state.pendingDeviceCode = data.pendingDeviceCode || null;
      state.plugins = data.plugins || [];

      renderTopBar();
      renderDeviceCodeBanner();
      renderHomeGrid();
      renderTabs();
      if (!$('connModal').classList.contains('hidden')) {
        renderSavedConnList();
      }

      const nextConnKey = computeConnectionKey();
      if (nextConnKey !== lastConnectionKey) {
        lastConnectionKey = nextConnKey;
        notifyIframesConnectionChanged();
      }
    })();

    try {
      await workbenchInFlight;
    } finally {
      workbenchInFlight = null;
      if (workbenchNeedsRerun) {
        workbenchNeedsRerun = false;
        scheduleLoadWorkbench(0);
      }
    }
  }

  window.addEventListener('message', (ev) => {
    if (ev.origin !== window.location.origin) return;
    if (ev.data && ev.data.type === 'toolbox:ready') {
      const matchedTab = state.openTabs.find((t) => {
        if (t.id === 'home') return false;
        const pane = $(`pane-${t.id}`);
        const frame = pane ? pane.querySelector('iframe.plugin-iframe') : null;
        return frame && frame.contentWindow === ev.source;
      });
      if (matchedTab) {
        if (matchedTab.id === state.activeTabId) {
          postConnectionToTab(matchedTab.id);
        } else {
          dirtyTabs.add(matchedTab.id);
        }
      } else if (ev.source) {
        try {
          ev.source.postMessage(buildConnectionMessage(), window.location.origin);
          ev.source.postMessage({ type: 'toolbox:theme-changed', theme: getCurrentTheme() }, window.location.origin);
        } catch { /* ignore */ }
      }
    } else if (ev.data && ev.data.type === 'toolbox:open-connection-manager') {
      openConnModal();
    }
  });

  function startSse() {
    if (sseReconnectTimer) {
      clearTimeout(sseReconnectTimer);
      sseReconnectTimer = null;
    }
    try {
      const es = new EventSource('/api/events');
      const refresh = () => scheduleLoadWorkbench(80);
      es.addEventListener('active-connection-changed', refresh);
      es.addEventListener('connections-updated', refresh);
      es.addEventListener('plugins-updated', refresh);
      es.onerror = () => {
        es.close();
        if (!sseReconnectTimer) {
          sseReconnectTimer = setTimeout(() => {
            sseReconnectTimer = null;
            startSse();
          }, 4000);
        }
      };
    } catch { /* ignore */ }
  }

  /* ---------------- 顶部连接栏渲染 ---------------- */
  function renderTopBar() {
    const sel = $('connSelect');
    const dot = $('connStatusDot');
    const tag = $('connTagBadge');
    const meta = $('connMetaText');
    const btnConn = $('quickConnectBtn');
    const btnDisc = $('quickDisconnectBtn');

    const opts = ['<option value="">选择环境连接…</option>'];
    for (const c of state.connections) {
      const mark = c.isConnected ? '● ' : '○ ';
      const env = c.environmentType === 'OnPremises' ? '[OP]' : '[Online]';
      opts.push(`<option value="${esc(c.id)}"${c.id === state.activeConnectionId ? ' selected' : ''}>${mark}[${esc(c.environmentTag)}] ${esc(c.name)} ${env}</option>`);
    }
    opts.push('<option value="__new__">＋ 新建连接…</option>');
    sel.innerHTML = opts.join('');

    const cur = state.connections.find((c) => c.id === state.activeConnectionId) || null;
    if (cur && cur.isConnected && state.activeConnection) {
      dot.className = 'status-dot on';
      tag.classList.remove('hidden');
      tag.textContent = cur.environmentTag;
      tag.style.background = cur.accentColor || '#2563eb';
      meta.textContent = `${state.activeConnection.organizationName} · ${state.activeConnection.userDisplayName} · ${state.activeConnection.detectedApiVersion}`;
      meta.title = `${state.activeConnection.orgUrl} (${state.activeConnection.cloudName})`;
      btnConn.classList.add('hidden');
      btnDisc.classList.remove('hidden');
    } else if (cur) {
      dot.className = 'status-dot off';
      tag.classList.remove('hidden');
      tag.textContent = cur.environmentTag;
      tag.style.background = cur.accentColor || '#64748b';
      meta.textContent = `${cur.name}（未连接）`;
      meta.title = cur.orgUrl;
      btnConn.classList.remove('hidden');
      btnConn.disabled = false;
      btnDisc.classList.add('hidden');
    } else {
      dot.className = 'status-dot off';
      tag.classList.add('hidden');
      meta.textContent = state.connections.length ? '请选择环境' : '未配置连接';
      meta.title = '';
      btnConn.classList.remove('hidden');
      btnConn.disabled = true;
      btnDisc.classList.add('hidden');
    }
  }

  function renderDeviceCodeBanner() {
    const box = $('deviceCodeBanner');
    const dc = state.pendingDeviceCode;
    if (deviceCodeTimer) {
      clearTimeout(deviceCodeTimer);
      deviceCodeTimer = null;
    }
    if (dc && dc.connecting && dc.prompt) {
      box.classList.remove('hidden');
      $('dcUrl').href = dc.prompt.verificationUri;
      $('dcUrl').textContent = dc.prompt.verificationUri;
      $('dcCode').textContent = dc.prompt.userCode;
      $('dcMsg').textContent = '请在浏览器完成授权，完成后自动连接…';
      deviceCodeTimer = setTimeout(() => {
        deviceCodeTimer = null;
        loadWorkbench();
      }, 2500);
    } else {
      box.classList.add('hidden');
    }
  }

  /* ---------------- 左侧导航 + 首页卡片网格 ---------------- */
  function compatTagHtml(p) {
    const targets = (p.connection && p.connection.targets) || [];
    const pills = [];
    if (p.runtime === 'external-extension') {
      pills.push('<span class="pill">浏览器扩展</span>');
    } else if (!targets.length || (p.connection && p.connection.mode === 'none')) {
      pills.push('<span class="pill ok">离线可用</span>');
    } else {
      const hasOnline = targets.some((t) => t.includes('online'));
      const hasOp = targets.includes('dataverse-op');
      if (hasOnline && hasOp) pills.push('<span class="pill ok">Online + OP</span>');
      else if (hasOnline) pills.push('<span class="pill">仅 Online</span>');
      if (p.connection.mode === 'dual') pills.push('<span class="pill">双连接</span>');
      if (p.connection.writeAccess) pills.push('<span class="pill write">受控写入</span>');
      else pills.push('<span class="pill">只读</span>');
    }
    if (p.compatibility === 'incompatible') {
      pills.push(`<span class="pill warn" title="${esc(p.compatibilityNote || '')}">当前连接不适用</span>`);
    }
    return pills.join('');
  }

  function renderPluginRail() {
    const rail = $('pluginRail');
    const runningCount = state.plugins.filter((p) => p.status === 'running' || p.status === 'inproc').length;
    $('railSummary').textContent = `${state.plugins.length} 个工具 · ${runningCount} 就绪`;

    const homeHtml = `
      <div class="rail-item ${state.activeTabId === 'home' ? 'active' : ''}" data-nav-home="1" title="首页总览">
        <span class="rail-home-ico">⊞</span>
        <span class="rail-name">首页总览</span>
      </div>
      <div class="rail-divider"></div>`;

    const pluginsHtml = state.plugins.map((p) => {
      const isActive = state.activeTabId === p.id;
      const dotCls = p.status === 'running' ? 'up' : (p.status === 'inproc' ? 'inproc' : '');
      const statusLabel = p.status === 'inproc' ? '内置就绪' : (p.status === 'running' ? '运行中' : (p.status === 'extension' ? '浏览器扩展' : '按需启动'));
      return `
        <div class="rail-item ${isActive ? 'active' : ''}" data-open="${esc(p.id)}" title="${esc(p.name)} (${statusLabel}) — ${esc(p.ui.tagline || '')}">
          <span class="rail-accent" style="background:${esc(p.ui.accent || '#2563eb')}"></span>
          <span class="rail-name">${esc(p.name)}</span>
          <span class="rail-state-dot ${dotCls}" title="${statusLabel}"></span>
        </div>`;
    }).join('');

    rail.innerHTML = homeHtml + pluginsHtml;

    const homeEl = rail.querySelector('[data-nav-home]');
    if (homeEl) homeEl.addEventListener('click', () => activateTab('home'));
    rail.querySelectorAll('[data-open]').forEach((el) => {
      el.addEventListener('click', () => openPluginTab(el.getAttribute('data-open')));
    });
  }

  function getFilteredPlugins() {
    const cat = state.homeCategory;
    const q = state.homeQuery.trim().toLowerCase();
    return state.plugins.filter((p) => {
      if (cat && cat !== 'all') {
        const allowed = cat.split(',');
        if (!allowed.includes(p.category || '')) return false;
      }
      if (q) {
        const hay = `${p.name} ${p.id} ${p.ui?.tagline || ''} ${p.ui?.detail || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderHomeGrid() {
    const grid = $('homeGrid');
    const runningCount = state.plugins.filter((p) => p.status === 'running' || p.status === 'inproc').length;
    const countMeta = $('homeCountMeta');
    if (countMeta) countMeta.textContent = `${state.plugins.length} 个工具 · ${runningCount} 就绪`;

    const list = getFilteredPlugins();
    if (!list.length) {
      grid.innerHTML = '<div class="grid-empty">没有匹配的工具，试试切换分类或清空筛选关键词。</div>';
      return;
    }

    grid.innerHTML = list.map((p) => {
      const busy = !!state.busyPlugins[p.id];
      const stCls = p.status === 'running' ? 'up' : (p.status === 'inproc' ? 'inproc' : '');
      const stText = busy ? '启动中…'
        : (p.status === 'inproc' ? '内置'
          : (p.status === 'running' ? '运行中'
            : (p.status === 'extension' ? '扩展' : '按需启动')));

      const isExt = p.runtime === 'external-extension';
      return `
        <div class="tool-card" data-card-open="${esc(p.id)}" style="--card-accent:${esc(p.ui.accent || '#2563eb')}">
          <div class="card-head">
            <div class="card-title-wrap">
              <span class="card-accent-dot"></span>
              <h3 class="card-title" title="${esc(p.name)}">${esc(p.name)}</h3>
            </div>
            <span class="card-state ${stCls}">${stText}</span>
          </div>
          <div class="card-desc" title="${esc(p.ui.tagline || '')}">${esc(p.ui.tagline || p.ui.detail || '')}</div>
          <div class="card-tags">${compatTagHtml(p)}</div>
          <div class="card-foot">
            <button type="button" class="card-open" data-open="${esc(p.id)}" ${busy ? 'disabled' : ''}>${isExt ? '安装指引' : (busy ? '启动中…' : '打开')}</button>
            <div class="card-foot-right">
              ${!isExt && p.status !== 'inproc' ? `<button type="button" class="btn btn-ghost btn-xs" data-log="${esc(p.id)}">日志</button>` : ''}
              ${p.status === 'running' ? `<button type="button" class="btn btn-ghost btn-xs" data-stop="${esc(p.id)}">停止</button>` : ''}
            </div>
          </div>
        </div>`;
    }).join('');

    grid.querySelectorAll('[data-card-open]').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        openPluginTab(card.getAttribute('data-card-open'));
      });
    });
    grid.querySelectorAll('[data-open]').forEach((b) => {
      b.addEventListener('click', () => openPluginTab(b.getAttribute('data-open')));
    });
    grid.querySelectorAll('[data-stop]').forEach((b) => {
      b.addEventListener('click', () => stopPlugin(b.getAttribute('data-stop')));
    });
    grid.querySelectorAll('[data-log]').forEach((b) => {
      b.addEventListener('click', () => showPluginLog(b.getAttribute('data-log')));
    });
  }

  /* ---------------- 多标签工作区管理 ---------------- */
  function renderTabs() {
    const bar = $('tabBar');
    bar.innerHTML = state.openTabs.map((t) => `
      <div class="tab ${t.id === state.activeTabId ? 'active' : ''}" data-tab="${esc(t.id)}">
        ${t.id === 'home'
          ? '<span>⊞</span>'
          : `<span class="tab-dot" style="background:${esc(t.accent || '#2563eb')}"></span>`}
        <span>${esc(t.title)}</span>
        ${t.closable ? `<button type="button" class="tab-close" data-close-tab="${esc(t.id)}" title="关闭标签">×</button>` : ''}
      </div>`).join('');

    bar.querySelectorAll('.tab').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('.tab-close')) return;
        activateTab(el.getAttribute('data-tab'));
      });
    });
    bar.querySelectorAll('[data-close-tab]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeTab(btn.getAttribute('data-close-tab'));
      });
    });

    document.querySelectorAll('.tab-pane').forEach((pane) => {
      pane.classList.toggle('active', pane.id === `pane-${state.activeTabId}`);
    });
    renderPluginRail();
  }

  function activateTab(tabId) {
    state.activeTabId = tabId;
    renderTabs();
    if (tabId !== 'home' && dirtyTabs.has(tabId)) {
      postConnectionToTab(tabId);
    }
  }

  function closeTab(tabId) {
    dirtyTabs.delete(tabId);
    state.openTabs = state.openTabs.filter((t) => t.id !== tabId);
    const pane = $(`pane-${tabId}`);
    if (pane) pane.remove();
    if (state.activeTabId === tabId) {
      state.activeTabId = state.openTabs[state.openTabs.length - 1]?.id || 'home';
    }
    renderTabs();
    if (state.activeTabId !== 'home' && dirtyTabs.has(state.activeTabId)) {
      postConnectionToTab(state.activeTabId);
    }
    const plugin = state.plugins.find((p) => p.id === tabId);
    if (plugin && plugin.status === 'running') {
      fetch(`/api/plugins/${encodeURIComponent(tabId)}/tab-closed`, { method: 'POST', keepalive: true }).catch(() => {});
    }
  }

  async function openPluginTab(pluginId) {
    const plugin = state.plugins.find((p) => p.id === pluginId);
    if (!plugin) return;

    if (plugin.runtime === 'external-extension') {
      await showDialog({
        title: `${plugin.name} — 浏览器扩展安装指引`,
        html: `<div style="margin-bottom:10px;">${esc(plugin.ui.tagline)}</div>`
          + `<div><strong>安装步骤：</strong></div>`
          + `<div>1. 在 Edge / Chrome 打开 <code>edge://extensions/</code> 或 <code>chrome://extensions/</code></div>`
          + `<div>2. 开启右上角「开发人员模式」</div>`
          + `<div>3. 点击「加载解压缩的扩展」，选择目录 <code>plugins\\dynamics365PowerPane</code></div>`,
        confirmText: '知道了',
      });
      return;
    }

    const existing = state.openTabs.find((t) => t.id === pluginId);
    if (existing) {
      activateTab(pluginId);
      return;
    }

    if (plugin.status === 'stopped') {
      state.busyPlugins[pluginId] = true;
      renderHomeGrid();
      const res = await api(`/api/plugins/${encodeURIComponent(pluginId)}/start`, { method: 'POST' });
      delete state.busyPlugins[pluginId];
      if (!res || !res.ok) {
        await showDialog({
          title: `启动「${plugin.name}」失败`,
          text: res?.error || '未知错误',
          confirmText: '关闭',
        });
        loadWorkbench();
        return;
      }
      await loadWorkbench();
    }

    const mount = (plugin.mountPath || `/plugins/${plugin.id}`).replace(/\/+$/, '') + '/';
    state.openTabs.push({
      id: plugin.id,
      title: plugin.name,
      accent: plugin.ui.accent || '#2563eb',
      closable: true,
    });

    const pane = document.createElement('section');
    pane.id = `pane-${plugin.id}`;
    pane.className = 'tab-pane';
    const iframe = document.createElement('iframe');
    iframe.className = 'plugin-iframe';
    iframe.src = mount;
    iframe.addEventListener('load', () => {
      if (state.activeTabId === plugin.id) {
        postConnectionToTab(plugin.id);
      } else {
        dirtyTabs.add(plugin.id);
      }
    });
    pane.appendChild(iframe);
    $('tabPanels').appendChild(pane);

    activateTab(plugin.id);
  }

  async function stopPlugin(pluginId) {
    const plugin = state.plugins.find((p) => p.id === pluginId);
    const ok = await showDialog({
      title: '停止后台插件',
      text: `确认停止「${plugin ? plugin.name : pluginId}」的后台进程？已打开的相关标签页将一并关闭。`,
      confirmText: '确认停止',
      cancelText: '取消',
      danger: true,
    });
    if (!ok) return;
    await api(`/api/plugins/${encodeURIComponent(pluginId)}/stop`, { method: 'POST' });
    closeTab(pluginId);
    loadWorkbench();
    showToast('已停止插件进程');
  }

  async function showPluginLog(pluginId) {
    const res = await api(`/api/plugins/${encodeURIComponent(pluginId)}/log`);
    $('logModalTitle').textContent = `插件日志 — ${pluginId}`;
    $('logModalBody').textContent = (res && res.log) ? res.log : '暂无日志输出。';
    $('logModal').classList.remove('hidden');
  }

  /* ---------------- 连接管理中心弹窗 ---------------- */
  function openConnModal(isNew = false) {
    $('connModal').classList.remove('hidden');
    renderSavedConnList();
    if (isNew || !state.connections.length) {
      resetForm();
    } else {
      const target = state.connections.find((c) => c.id === state.activeConnectionId) || state.connections[0];
      fillForm(target);
    }
  }

  function closeConnModal() {
    $('connModal').classList.add('hidden');
  }

  function renderSavedConnList() {
    $('savedConnCount').textContent = String(state.connections.length);
    const host = $('savedConnList');
    if (!state.connections.length) {
      host.innerHTML = '<div class="muted" style="padding:14px 10px;font-size:12px;line-height:1.6;">暂无已保存连接，请在右侧表单填写并保存第一个 Online 或 OP 连接。</div>';
      return;
    }

    host.innerHTML = state.connections.map((c) => `
      <div class="saved-item ${c.id === state.editingId ? 'selected' : ''}" data-edit="${esc(c.id)}" style="--item-accent:${esc(c.accentColor || '#2563eb')}">
        <div class="saved-item-top">
          <span class="status-dot ${c.isConnected ? 'on' : 'off'}"></span>
          <span class="env-tag" style="background:${esc(c.accentColor || '#2563eb')}">${esc(c.environmentTag)}</span>
          <span class="saved-item-name" title="${esc(c.name)}">${esc(c.name)}</span>
        </div>
        <div class="saved-item-url" title="${esc(c.orgUrl)}">${esc(c.orgUrl)}</div>
        <div class="saved-item-meta">${esc(c.authModeLabel)} · ${c.persistSecrets ? 'DPAPI 加密' : '仅内存会话'}</div>
        <div class="saved-item-actions">
          ${c.isConnected
            ? `<button type="button" class="btn btn-primary btn-xs" data-act="${esc(c.id)}" ${c.isActive ? 'disabled' : ''}>${c.isActive ? '当前活跃' : '设为活跃'}</button>
               <button type="button" class="btn btn-outline btn-xs" data-disc="${esc(c.id)}">断开</button>`
            : `<button type="button" class="btn btn-primary btn-xs" data-conn="${esc(c.id)}">连接</button>`}
          <button type="button" class="btn btn-danger btn-xs" data-del="${esc(c.id)}">删除</button>
        </div>
      </div>`).join('');

    host.querySelectorAll('[data-edit]').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        const c = state.connections.find((x) => x.id === el.getAttribute('data-edit'));
        if (c) fillForm(c);
      });
    });
    host.querySelectorAll('[data-conn]').forEach((b) => b.addEventListener('click', () => connectById(b.getAttribute('data-conn'))));
    host.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => activateById(b.getAttribute('data-act'))));
    host.querySelectorAll('[data-disc]').forEach((b) => b.addEventListener('click', () => disconnectById(b.getAttribute('data-disc'))));
    host.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => deleteById(b.getAttribute('data-del'))));
  }

  function updateFormVisibility() {
    const mode = $('fAuthMode').value;
    document.querySelectorAll('#connForm [data-modes]').forEach((el) => {
      const allowed = el.getAttribute('data-modes').split(',');
      el.classList.toggle('hidden', !allowed.includes(mode));
    });
    const disableAdManualCreds = mode === 'ad' && $('fUseDefaultCreds').checked;
    for (const id of ['fDomain', 'fUsername', 'fPassword']) {
      const input = $(id);
      if (input) input.disabled = disableAdManualCreds;
    }
  }

  function resetForm() {
    state.editingId = null;
    $('connForm').reset();
    $('fId').value = '';
    $('fTag').value = 'DEV';
    $('fColor').value = '#2563eb';
    $('fAuthMode').value = 'interactive';
    $('fCloud').value = 'auto';
    $('fPersistSecrets').checked = true;
    $('fUseDefaultCreds').checked = false;
    hideFeedback();
    updateFormVisibility();
    renderSavedConnList();
  }

  function fillForm(c) {
    state.editingId = c.id;
    $('fId').value = c.id || '';
    $('fName').value = c.name || '';
    $('fTag').value = c.environmentTag || 'DEV';
    $('fColor').value = c.accentColor || '#2563eb';
    $('fAuthMode').value = c.authMode || 'interactive';
    $('fCloud').value = c.cloud || 'auto';
    $('fOrgUrl').value = c.orgUrl || '';
    $('fTenantId').value = c.tenantId || '';
    $('fClientId').value = c.clientId || '';
    $('fAdfsAuthority').value = c.adfsAuthority || '';
    $('fAuthority').value = c.authority || '';
    $('fDomain').value = c.domain || '';
    $('fUsername').value = c.username || '';
    $('fCertPath').value = c.certificatePath || '';
    $('fCertThumb').value = c.certificateThumbprint || '';
    $('fPaEnvId').value = c.powerAutomateEnvId || '';
    $('fUseDefaultCreds').checked = !!c.useDefaultCredentials;
    $('fTrustSelfSigned').checked = !!c.trustSelfSignedCert;
    $('fPersistSecrets').checked = c.persistSecrets !== false;
    $('fClientSecret').value = '';
    $('fPassword').value = '';
    $('fConnString').value = '';
    $('fCertPassword').value = '';
    $('fAccessToken').value = '';
    hideFeedback();
    updateFormVisibility();
    renderSavedConnList();
  }

  function collectFormPayload() {
    return {
      id: $('fId').value.trim() || null,
      name: $('fName').value.trim(),
      environmentTag: $('fTag').value,
      accentColor: $('fColor').value,
      authMode: $('fAuthMode').value,
      cloud: $('fCloud').value,
      orgUrl: $('fOrgUrl').value.trim(),
      rawConnectionString: $('fConnString').value.trim() || null,
      tenantId: $('fTenantId').value.trim() || null,
      clientId: $('fClientId').value.trim() || null,
      clientSecret: $('fClientSecret').value || null,
      adfsAuthority: $('fAdfsAuthority').value.trim() || null,
      authority: $('fAuthority').value.trim() || null,
      domain: $('fDomain').value.trim() || null,
      username: $('fUsername').value.trim() || null,
      password: $('fPassword').value || null,
      certificatePath: $('fCertPath').value.trim() || null,
      certificatePassword: $('fCertPassword').value || null,
      certificateThumbprint: $('fCertThumb').value.trim() || null,
      accessToken: $('fAccessToken').value.trim() || null,
      powerAutomateEnvId: $('fPaEnvId').value.trim() || null,
      useDefaultCredentials: $('fUseDefaultCreds').checked,
      trustSelfSignedCert: $('fTrustSelfSigned').checked,
      persistSecrets: $('fPersistSecrets').checked,
    };
  }

  function showFeedback(ok, text) {
    const box = $('formFeedback');
    box.className = `form-feedback ${ok ? 'ok' : 'err'}`;
    box.textContent = text;
  }
  function hideFeedback() {
    $('formFeedback').className = 'form-feedback hidden';
  }

  function setConnFormBusy(busy) {
    for (const id of ['testConnBtn', 'saveConnBtn', 'saveAndConnectBtn']) {
      const btn = $(id);
      if (btn) btn.disabled = busy;
    }
  }

  async function saveProfile(andConnect) {
    const payload = collectFormPayload();
    setConnFormBusy(true);
    showFeedback(true, andConnect ? '正在保存并建立连接…' : '正在保存…');
    try {
      const saved = await api('/api/connections', { method: 'POST', body: JSON.stringify(payload) });
      if (!saved.ok) {
        showFeedback(false, saved.error || '保存失败');
        return;
      }
      state.editingId = saved.connection.id;
      $('fId').value = saved.connection.id;

      if (!andConnect) {
        showFeedback(true, `已保存连接「${saved.connection.name}」`);
        await loadWorkbench();
        return;
      }

      const res = await api(`/api/connections/${encodeURIComponent(saved.connection.id)}/connect`, {
        method: 'POST',
        body: JSON.stringify({
          makeActive: true,
          clientSecret: payload.clientSecret,
          password: payload.password,
          rawConnectionString: payload.rawConnectionString,
          certificatePassword: payload.certificatePassword,
          accessToken: payload.accessToken,
        }),
      });

      if (!res.ok) {
        showFeedback(false, (res.error || '连接失败') + (res.hint ? `\n建议：${res.hint}` : ''));
        await loadWorkbench();
        return;
      }

      if (res.deviceCode) {
        showFeedback(true, `设备码：${res.deviceCode.userCode}\n请前往 ${res.deviceCode.verificationUri} 输入代码完成登录。`);
        await loadWorkbench();
        return;
      }

      showFeedback(true, `连接成功！组织：${res.connectionInfo.organizationName} · API ${res.connectionInfo.detectedApiVersion} · 用户：${res.connectionInfo.userDisplayName}`);
      await loadWorkbench();
      setTimeout(closeConnModal, 550);
    } catch (err) {
      showFeedback(false, `请求失败：${err && err.message ? err.message : String(err)}\n请确认本地宿主服务正在运行后重试。`);
    } finally {
      setConnFormBusy(false);
    }
  }

  async function connectById(id) {
    try {
      const res = await api(`/api/connections/${encodeURIComponent(id)}/connect`, {
        method: 'POST',
        body: JSON.stringify({ makeActive: true }),
      });
      if (!res.ok) {
        await showDialog({
          title: '连接失败',
          text: `${res.error || '未知错误'}${res.hint ? `\n\n建议：${res.hint}` : ''}`,
          confirmText: '关闭',
        });
      } else if (!res.deviceCode) {
        showToast('环境已连接', 'ok');
      }
    } catch (err) {
      await showDialog({
        title: '连接失败',
        text: `请求宿主服务失败：${err && err.message ? err.message : String(err)}`,
        confirmText: '关闭',
      });
    }
    await loadWorkbench();
  }

  async function activateById(id) {
    await api(`/api/connections/${encodeURIComponent(id)}/activate`, { method: 'POST' });
    await loadWorkbench();
  }

  async function disconnectById(id) {
    await api(`/api/connections/${encodeURIComponent(id)}/disconnect`, { method: 'POST', body: JSON.stringify({}) });
    await loadWorkbench();
    showToast('已断开当前环境连接');
  }

  async function deleteById(id) {
    const target = state.connections.find((c) => c.id === id);
    const ok = await showDialog({
      title: '删除连接档案',
      text: `确认删除已保存的连接「${target ? target.name : id}」？`,
      confirmText: '确认删除',
      cancelText: '取消',
      danger: true,
    });
    if (!ok) return;
    await api(`/api/connections/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (state.editingId === id) resetForm();
    await loadWorkbench();
    showToast('连接档案已删除');
  }

  /* ---------------- 事件绑定 ---------------- */
  $('toggleSidebarBtn').addEventListener('click', () => $('sidebar').classList.toggle('collapsed'));
  $('refreshAllBtn').addEventListener('click', () => { loadWorkbench(); showToast('已刷新状态'); });
  $('manageConnBtn').addEventListener('click', () => openConnModal(false));
  $('prefsBtn').addEventListener('click', openPrefsModal);
  $('footerBrowserBtn').addEventListener('click', openPrefsModal);
  $('closePrefsModalBtn').addEventListener('click', closePrefsModal);
  $('browserProfileSelect').addEventListener('change', () => saveBrowserPreference(false));
  $('openInSelectedBrowserBtn').addEventListener('click', () => saveBrowserPreference(true));
  $('themeModeGroup').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-theme-choice]');
    if (!btn) return;
    setThemeChoice(btn.getAttribute('data-theme-choice'));
  });
  $('closeConnModalBtn').addEventListener('click', closeConnModal);
  $('closeLogModalBtn').addEventListener('click', () => $('logModal').classList.add('hidden'));
  $('dialogCloseBtn').addEventListener('click', () => closeDialog(false));
  $('dialogCancelBtn').addEventListener('click', () => closeDialog(false));
  $('dialogOkBtn').addEventListener('click', () => closeDialog(true));
  $('addProfileBtn').addEventListener('click', resetForm);
  $('fAuthMode').addEventListener('change', () => {
    hideFeedback();
    updateFormVisibility();
  });
  $('fUseDefaultCreds').addEventListener('change', updateFormVisibility);

  ['connModal', 'logModal', 'dialogModal', 'prefsModal'].forEach((id) => {
    $(id).addEventListener('click', (e) => {
      if (e.target !== $(id)) return;
      if (id === 'connModal') closeConnModal();
      else if (id === 'prefsModal') closePrefsModal();
      else if (id === 'logModal') $('logModal').classList.add('hidden');
      else closeDialog(false);
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('dialogModal').classList.contains('hidden')) closeDialog(false);
    else if (!$('prefsModal').classList.contains('hidden')) closePrefsModal();
    else if (!$('logModal').classList.contains('hidden')) $('logModal').classList.add('hidden');
    else if (!$('connModal').classList.contains('hidden')) closeConnModal();
  });

  $('homeCategoryChips').addEventListener('click', (e) => {
    const btn = e.target.closest('.cat-chip');
    if (!btn) return;
    state.homeCategory = btn.getAttribute('data-cat') || 'all';
    $('homeCategoryChips').querySelectorAll('.cat-chip').forEach((c) => c.classList.toggle('active', c === btn));
    renderHomeGrid();
  });

  $('homeSearch').addEventListener('input', () => {
    state.homeQuery = $('homeSearch').value || '';
    renderHomeGrid();
  });

  $('fTag').addEventListener('change', () => {
    const map = { DEV: '#2563eb', UAT: '#d97706', PRD: '#dc2626', OP: '#0f766e', CUSTOM: '#7c3aed' };
    if (map[$('fTag').value]) $('fColor').value = map[$('fTag').value];
  });

  $('connSelect').addEventListener('change', async () => {
    const id = $('connSelect').value;
    if (!id) return;
    if (id === '__new__') {
      renderTopBar();
      openConnModal(true);
      return;
    }
    const target = state.connections.find((c) => c.id === id);
    await activateById(id);
    if (target && !target.isConnected) {
      await connectById(id);
    }
  });

  $('quickConnectBtn').addEventListener('click', () => {
    const id = $('connSelect').value;
    if (id && id !== '__new__') connectById(id);
  });

  $('quickDisconnectBtn').addEventListener('click', () => {
    if (state.activeConnectionId) disconnectById(state.activeConnectionId);
  });

  $('dcCopyBtn').addEventListener('click', () => {
    const code = $('dcCode').textContent;
    if (code && navigator.clipboard) {
      navigator.clipboard.writeText(code);
      showToast('已复制设备码', 'ok');
    }
  });

  $('connForm').addEventListener('submit', (e) => {
    e.preventDefault();
    saveProfile(false);
  });

  $('saveAndConnectBtn').addEventListener('click', () => saveProfile(true));

  $('testConnBtn').addEventListener('click', async () => {
    const payload = collectFormPayload();
    setConnFormBusy(true);
    showFeedback(true, '正在测试连接（调用 WhoAmI + 自动探测 Web API 版本）…');
    try {
      const res = await api('/api/connections/test', { method: 'POST', body: JSON.stringify(payload) });
      if (res.ok) {
        const info = res.connectionInfo;
        showFeedback(true, `测试通过！\n组织：${info.organizationName} (${info.environmentType})\n用户：${info.userDisplayName}\nWeb API：${info.detectedApiVersion}`);
      } else {
        showFeedback(false, (res.error || '测试失败') + (res.hint ? `\n建议：${res.hint}` : ''));
      }
    } catch (err) {
      showFeedback(false, `测试请求失败：${err && err.message ? err.message : String(err)}\n请确认本地宿主服务正在运行后重试。`);
    } finally {
      setConnFormBusy(false);
    }
  });

  // 初始化
  updateThemeControls();
  updateFormVisibility();
  loadWorkbench();
  loadBrowserPreference();
  startSse();
})();
