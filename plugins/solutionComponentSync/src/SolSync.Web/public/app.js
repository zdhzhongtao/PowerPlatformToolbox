(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const state = {
    connected: false,
    demoMode: false,
    connectionInfo: null,
    targetSolution: null,
    sourceSolutions: [], // SolutionInfo[]
    history: [],
    diff: null,          // DiffResult
    selectedKeys: new Set(),
    viewMode: 'actionable', // actionable | command | upgrade | covered
    syncJobId: null,
    syncItemStatuses: new Map(), // key -> SyncItemResult
    syncBusy: false,
    devicePollTimer: null,
    jobPollTimer: null,
  };

  /* ------------------------------------------------------------- Utils */
  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  let toastTimer = null;
  function showToast(msg, kind = '') {
    const el = $('toast');
    el.textContent = msg;
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3800);
  }

  const API_BASE = new URL('.', window.location.href).pathname.replace(/\/+$/, '');
  function resolveApiUrl(url) {
    if (typeof url === 'string' && url.startsWith('/api/')) return `${API_BASE}${url}`;
    return url;
  }

  async function apiFetch(url, options = {}) {
    const opts = { ...options };
    if (opts.body && typeof opts.body !== 'string') {
      opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
      opts.body = JSON.stringify(opts.body);
    }
    const resp = await fetch(resolveApiUrl(url), opts);
    let payload;
    try {
      payload = await resp.json();
    } catch {
      payload = { ok: false, error: `HTTP ${resp.status}` };
    }
    if (!resp.ok || !payload.ok) {
      const err = new Error(payload.error || `请求失败 (${resp.status})`);
      err.hint = payload.hint || null;
      err.detail = payload.detail || null;
      err.status = resp.status;
      throw err;
    }
    return payload.data;
  }

  function looksLikeUrlOrGuid(raw) {
    if (!raw) return false;
    const t = raw.trim();
    if (/^https?:\/\//i.test(t)) return true;
    if (/\/solutions\//i.test(t) || /edit\.aspx/i.test(t) || /main\.aspx/i.test(t) || /\/solutions\(/i.test(t)) return true;
    if (/^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/i.test(t)) return true;
    return false;
  }

  function updateStepper() {
    let active = 1;
    if (state.connected || state.demoMode) active = 2;
    if (state.diff) active = 3;
    if (state.syncJobId) active = 4;

    document.querySelectorAll('#stepper .step').forEach((el) => {
      const s = Number(el.dataset.step);
      el.classList.remove('active', 'done');
      if (s < active) el.classList.add('done');
      else if (s === active) el.classList.add('active');
    });
  }

  /* ---------------------------------------------------- Auth Form Logic */
  function updateAuthFormVisibility() {
    const mode = $('auth-mode').value;
    const isConnStr = mode === 'connstring';
    const isOnlineOAuth = mode === 'interactive' || mode === 'clientsecret' || mode === 'devicecode';
    const isAd = mode === 'ad';
    const isIfd = mode === 'ifd';
    const isToken = mode === 'accesstoken';

    $('field-conn').hidden = !isConnStr;
    $('field-url').hidden = isConnStr;
    $('row-cloud-user').hidden = !(mode === 'interactive' || mode === 'clientsecret' || mode === 'devicecode');
    $('field-cloud').hidden = !isOnlineOAuth;
    $('field-username').hidden = !(mode === 'interactive' || mode === 'ifd');

    if (mode === 'ifd') {
      $('row-cloud-user').hidden = false;
      $('field-cloud').hidden = true;
      $('field-username').hidden = false;
      $('username-label').textContent = 'Username（ADFS 账号，或留空改用 Token）';
      $('username').placeholder = 'alice@corp.com 或 alice';
    } else {
      $('username-label').textContent = '登录提示 UPN（可留空）';
      $('username').placeholder = 'user@contoso.com';
    }

    $('row-app-tenant').hidden = !(mode === 'clientsecret' || mode === 'devicecode' || mode === 'ifd');
    $('field-tenant-id').hidden = mode === 'ifd';
    $('field-client-secret').hidden = !(mode === 'clientsecret' || mode === 'ifd');
    $('row-op-ad').hidden = !isAd;
    $('field-adfs-authority').hidden = !isIfd;
    $('field-access-token').hidden = !(isToken || isIfd);
    $('field-self-signed').hidden = !(isAd || isIfd || isConnStr || isToken);

    if (isAd) {
      const useDef = $('use-default-creds').checked;
      $('row-domain-user-pwd').hidden = useDef;
    } else if (isIfd) {
      $('row-op-ad').hidden = false;
      $('use-default-creds').closest('.check-row').hidden = true;
      $('row-domain-user-pwd').hidden = false;
    } else {
      $('use-default-creds').closest('.check-row').hidden = false;
    }
  }

  function showConnectFeedback(html, kind = '') {
    const box = $('connect-feedback');
    box.className = 'feedback-box' + (kind ? ' ' + kind : '');
    box.innerHTML = html;
  }

  function applyConnectedState(connInfo, isDemo) {
    state.connected = !isDemo;
    state.demoMode = isDemo;
    state.connectionInfo = connInfo;

    const badge = $('env-type-badge');
    if (isDemo) {
      badge.textContent = '演示模式';
      badge.className = 'env-badge demo';
    } else if (connInfo.environmentType === 'OnPremises') {
      badge.textContent = 'OP 本地版';
      badge.className = 'env-badge op';
    } else {
      badge.textContent = 'Online';
      badge.className = 'env-badge';
    }

    $('env-url-text').textContent = connInfo.orgUrl;
    $('env-org-name').textContent = connInfo.organizationName ? `(${connInfo.organizationName})` : '';
    $('env-api-ver').textContent = `Web API ${connInfo.apiVersion}`;
    $('env-user-text').textContent = connInfo.userFullName || connInfo.userDomainName || '';

    $('env-bar').hidden = false;
    // 连接成功后自动折叠连接面板，留出主要视口给左右选包与差异表
    $('connect-section').hidden = true;
    $('btn-toggle-connect').textContent = '切换环境 / 展开连接';
    $('device-code-box').hidden = true;

    loadHistory();
    updateCompareButton();
    updateStepper();
  }

  async function doConnect() {
    const mode = $('auth-mode').value;
    const body = {
      auth: mode,
      url: $('org-url').value.trim() || null,
      connString: $('conn-string').value.trim() || null,
      cloud: $('cloud-select').value,
      username: mode === 'ad' ? ($('ad-username').value.trim() || null) : ($('username').value.trim() || $('ad-username').value.trim() || null),
      password: $('ad-password').value || null,
      domain: $('ad-domain').value.trim() || null,
      useDefaultCredentials: mode === 'ad' ? $('use-default-creds').checked : false,
      clientId: $('client-id').value.trim() || null,
      tenantId: $('tenant-id').value.trim() || null,
      clientSecret: $('client-secret').value || null,
      authority: mode === 'ifd' ? ($('adfs-authority').value.trim() || null) : null,
      accessToken: $('access-token').value.trim() || null,
      trustSelfSignedCert: $('trust-self-signed').checked,
    };

    $('btn-connect').disabled = true;
    $('connect-spinner').hidden = false;
    $('device-code-box').hidden = true;
    showConnectFeedback('<div class="muted">正在建立连接、执行 WhoAmI 并探测 Web API 版本…</div>');

    try {
      const res = await apiFetch('/api/connect/test', { method: 'POST', body });
      if (res.pendingDeviceCode && res.deviceCode) {
        showDeviceCodePrompt(res.deviceCode);
        startDeviceCodePolling();
        return;
      }

      if (res.connected && res.connectionInfo) {
        const info = res.connectionInfo;
        showConnectFeedback(
          `<div><strong>连接成功！</strong></div>`
          + `<div>组织：<code>${esc(info.orgUrl)}</code> · 版本：<code>${esc(info.apiVersion)}</code></div>`
          + `<div>用户：${esc(info.userFullName || info.userDomainName || info.userId)}</div>`,
          'ok'
        );
        applyConnectedState(info, false);
        showToast(`已连接 ${info.organizationName || info.orgUrl} (${info.apiVersion})`, 'ok');
      }
    } catch (err) {
      let html = `<div><strong>连接失败：</strong>${esc(err.message)}</div>`;
      if (err.hint) html += `<div class="diag-hint">${esc(err.hint)}</div>`;
      showConnectFeedback(html, 'err');
      showToast('连接测试失败，请查看右侧排查建议', 'err');
    } finally {
      $('btn-connect').disabled = false;
      $('connect-spinner').hidden = true;
    }
  }

  function showDeviceCodePrompt(dc) {
    $('device-user-code').textContent = dc.userCode;
    $('device-verify-link').href = dc.verificationUri;
    $('device-message').textContent = dc.message || '';
    $('device-code-box').hidden = false;
    showConnectFeedback('<div class="muted">等待在浏览器输入设备码并完成微软账号授权…</div>');
  }

  function startDeviceCodePolling() {
    clearInterval(state.devicePollTimer);
    state.devicePollTimer = setInterval(async () => {
      try {
        const st = await apiFetch('/api/connect/status');
        if (st.connected && st.connectionInfo) {
          clearInterval(state.devicePollTimer);
          applyConnectedState(st.connectionInfo, false);
          showToast(`设备码登录成功：${st.connectionInfo.orgUrl}`, 'ok');
        } else if (!st.connecting && st.connectError) {
          clearInterval(state.devicePollTimer);
          $('device-code-box').hidden = true;
          let html = `<div><strong>设备码登录失败：</strong>${esc(st.connectError)}</div>`;
          if (st.diagnosticHint) html += `<div class="diag-hint">${esc(st.diagnosticHint)}</div>`;
          showConnectFeedback(html, 'err');
        }
      } catch {
        clearInterval(state.devicePollTimer);
      }
    }, 1500);
  }

  async function doDisconnect() {
    clearInterval(state.devicePollTimer);
    try { await apiFetch('/api/connect/disconnect', { method: 'POST', body: {} }); } catch { /* ignore */ }
    state.connected = false;
    state.demoMode = false;
    state.connectionInfo = null;
    state.targetSolution = null;
    state.sourceSolutions = [];
    state.diff = null;
    state.syncJobId = null;
    state.syncItemStatuses.clear();

    $('env-bar').hidden = true;
    $('connect-section').hidden = false;
    $('diff-section').hidden = true;
    renderTargetSelection();
    renderSourceList();
    renderHistory([]);
    updateCompareButton();
    updateStepper();
    showToast('已断开连接并清理内存会话');
  }

  async function loadDemoData() {
    try {
      const data = await apiFetch('/api/demo');
      applyConnectedState(data.connectionInfo, true);

      // 填充左右 Solution 卡片与差异结果
      state.targetSolution = data.diff.targetSolution;
      state.sourceSolutions = data.diff.sourceSolutions.slice();
      $('target-input').value = state.targetSolution.uniqueName;
      renderTargetSelection();
      renderSourceList();
      updateCompareButton();

      applyDiffResult(data.diff);
      showToast('已载入演示数据（含 Online Command 按钮防漏、经典 Ribbon 与传统子组件折叠示例）', 'ok');
    } catch (err) {
      showToast('载入演示数据失败：' + err.message, 'err');
    }
  }

  /* ---------------------------------------------------- History Top 5 */
  async function loadHistory() {
    if (!state.connectionInfo) return;
    try {
      const data = await apiFetch('/api/history?orgUrl=' + encodeURIComponent(state.connectionInfo.orgUrl));
      state.history = data.items || [];
      renderHistory(state.history);
    } catch {
      renderHistory([]);
    }
  }

  function renderHistory(items) {
    const wrap = $('history-chips');
    if (!items || items.length === 0) {
      wrap.innerHTML = '<span class="muted small">暂无历史记录，完成一次比对后自动记住（每环境 Top 5）。</span>';
      return;
    }

    wrap.innerHTML = items.map((h) => {
      const hasSources = h.lastSourceSolutions && h.lastSourceSolutions.length > 0;
      return `
        <span class="h-chip ${h.pinned ? 'pinned' : ''}">
          <button class="h-chip-btn" data-act="fill" data-name="${esc(h.uniqueName)}" title="点击填充全量包：${esc(h.friendlyName)} (${esc(h.uniqueName)})">
            ${esc(h.friendlyName || h.uniqueName)} <span class="mono muted small">(${esc(h.uniqueName)})</span>
          </button>
          ${hasSources ? `<button class="h-icon" data-act="fill-all" data-name="${esc(h.uniqueName)}" title="同时回填上次搭配的 ${h.lastSourceSolutions.length} 个来源子包">⇄</button>` : ''}
          <button class="h-icon ${h.pinned ? 'pin-on' : ''}" data-act="pin" data-name="${esc(h.uniqueName)}" title="${h.pinned ? '取消置顶' : '置顶'}">${h.pinned ? '★' : '☆'}</button>
          <button class="h-icon" data-act="del" data-name="${esc(h.uniqueName)}" title="删除该历史">×</button>
        </span>`;
    }).join('');
  }

  async function handleHistoryClick(e) {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const uniqueName = btn.dataset.name;
    const orgUrl = state.connectionInfo?.orgUrl;

    if (act === 'pin') {
      const res = await apiFetch('/api/history/pin', { method: 'POST', body: { orgUrl, uniqueName } });
      state.history = res.items || [];
      renderHistory(state.history);
      return;
    }
    if (act === 'del') {
      const res = await apiFetch('/api/history/delete', { method: 'POST', body: { orgUrl, uniqueName } });
      state.history = res.items || [];
      renderHistory(state.history);
      return;
    }
    if (act === 'fill' || act === 'fill-all') {
      await resolveAndSetTarget(uniqueName);
      if (act === 'fill-all') {
        const entry = state.history.find((x) => x.uniqueName.toLowerCase() === uniqueName.toLowerCase());
        if (entry && entry.lastSourceSolutions?.length) {
          await resolveAndAddSources(entry.lastSourceSolutions);
        }
      }
    }
  }

  /* ------------------------------------ Autocomplete + URL Resolution */
  function setupAutocomplete(inputEl, dropdownEl, { unmanagedOnly, onSelect, onUrlOrEnter }) {
    let debounceTimer = null;
    let items = [];
    let activeIdx = -1;

    function close() {
      dropdownEl.hidden = true;
      items = [];
      activeIdx = -1;
    }

    function renderDropdown() {
      if (!items.length) {
        dropdownEl.innerHTML = '<div class="dd-empty">当前环境未匹配到 Solution</div>';
        dropdownEl.hidden = false;
        return;
      }
      dropdownEl.innerHTML = items.map((s, idx) => `
        <div class="dd-item ${idx === activeIdx ? 'active' : ''}" data-idx="${idx}">
          <div class="dd-main">
            <div class="dd-title">${esc(s.friendlyName)}</div>
            <div class="dd-sub mono">${esc(s.uniqueName)} · v${esc(s.version || '-')}</div>
          </div>
          <span class="tag ${s.isManaged ? 'warn' : 'ok'}">${s.isManaged ? '托管' : '非托管'}</span>
        </div>`).join('');
      dropdownEl.hidden = false;
    }

    async function search(q) {
      if (!state.connected && !state.demoMode) {
        close();
        return;
      }
      try {
        const qs = new URLSearchParams({
          q: q || '',
          unmanagedOnly: String(unmanagedOnly),
          top: '25',
          demo: String(state.demoMode),
        });
        const data = await apiFetch('/api/solutions/search?' + qs.toString());
        items = data.items || [];
        activeIdx = items.length > 0 ? 0 : -1;
        renderDropdown();
      } catch {
        close();
      }
    }

    inputEl.addEventListener('input', () => {
      const val = inputEl.value.trim();
      clearTimeout(debounceTimer);
      if (!val) {
        close();
        return;
      }
      if (looksLikeUrlOrGuid(val)) {
        close();
        debounceTimer = setTimeout(() => onUrlOrEnter(val), 120);
        return;
      }
      debounceTimer = setTimeout(() => search(val), 250);
    });

    inputEl.addEventListener('paste', () => {
      setTimeout(() => {
        const val = inputEl.value.trim();
        if (looksLikeUrlOrGuid(val)) {
          close();
          onUrlOrEnter(val);
        }
      }, 20);
    });

    inputEl.addEventListener('focus', () => {
      if ((state.connected || state.demoMode) && !inputEl.value.trim()) {
        search('');
      }
    });

    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        close();
        return;
      }
      if (!dropdownEl.hidden && items.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          activeIdx = (activeIdx + 1) % items.length;
          renderDropdown();
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          activeIdx = (activeIdx - 1 + items.length) % items.length;
          renderDropdown();
          return;
        }
        if (e.key === 'Enter' && activeIdx >= 0) {
          e.preventDefault();
          const chosen = items[activeIdx];
          close();
          onSelect(chosen);
          return;
        }
      }
      if (e.key === 'Enter') {
        const val = inputEl.value.trim();
        if (val) {
          e.preventDefault();
          close();
          onUrlOrEnter(val);
        }
      }
    });

    dropdownEl.addEventListener('mousedown', (e) => {
      const row = e.target.closest('.dd-item');
      if (!row) return;
      e.preventDefault();
      const chosen = items[Number(row.dataset.idx)];
      close();
      if (chosen) onSelect(chosen);
    });

    document.addEventListener('click', (e) => {
      if (!inputEl.contains(e.target) && !dropdownEl.contains(e.target)) close();
    });
  }

  function setParseStatus(elId, text, kind = '') {
    const el = $(elId);
    if (!text) {
      el.hidden = true;
      return;
    }
    el.className = 'parse-status' + (kind ? ' ' + kind : '');
    el.innerHTML = text;
    el.hidden = false;
  }

  async function resolveAndSetTarget(rawInput) {
    if (!rawInput) return;
    setParseStatus('target-parse-status', '解析中… 正在识别 Solution 标识并校验非托管状态', 'loading');
    try {
      const res = await apiFetch('/api/solutions/resolve', {
        method: 'POST',
        body: { items: [rawInput], requireUnmanaged: true, demo: state.demoMode },
      });
      const item = res.items?.[0];
      if (!item || !item.found || !item.solution) {
        setParseStatus('target-parse-status', esc(item?.error || '未能解析该目标全量包'), 'err');
        return;
      }
      selectTargetSolution(item.solution, item.sourcePattern);
    } catch (err) {
      setParseStatus('target-parse-status', esc(err.message), 'err');
    }
  }

  function selectTargetSolution(sol, pattern = null) {
    if (sol.isManaged) {
      setParseStatus('target-parse-status', `「${esc(sol.friendlyName)}」是托管解决方案，不能作为目标全量包。`, 'err');
      return;
    }
    state.targetSolution = sol;
    $('target-input').value = sol.uniqueName;
    const patNote = pattern && pattern !== 'Name' ? `（已自动解析 ${esc(pattern)}）` : '';
    setParseStatus(
      'target-parse-status',
      `已识别目标全量包：<strong>${esc(sol.friendlyName)}</strong> (<code>${esc(sol.uniqueName)}</code>) ${patNote}`,
      'ok'
    );
    renderTargetSelection();
    updateCompareButton();
  }

  function renderTargetSelection() {
    const sol = state.targetSolution;
    if (!sol) {
      $('selected-target-box').hidden = true;
      return;
    }
    $('st-friendly').textContent = sol.friendlyName;
    $('st-unique').textContent = sol.uniqueName;
    $('st-version').textContent = 'v' + (sol.version || '-');
    $('st-id').textContent = 'SolutionId: ' + sol.solutionId;
    $('selected-target-box').hidden = false;
  }

  async function resolveAndAddSources(rawItems, batchText = null) {
    setParseStatus('source-parse-status', '解析中… 正在识别来源子包', 'loading');
    try {
      const res = await apiFetch('/api/solutions/resolve', {
        method: 'POST',
        body: { items: rawItems || null, batchText: batchText || null, requireUnmanaged: false, demo: state.demoMode },
      });
      const resolved = res.items || [];
      let added = 0;
      let dup = 0;
      const errors = [];

      for (const r of resolved) {
        if (r.found && r.solution) {
          if (state.targetSolution && r.solution.solutionId === state.targetSolution.solutionId) {
            errors.push(`${r.rawInput}：与左侧目标全量包相同，已跳过`);
            continue;
          }
          if (state.sourceSolutions.some((s) => s.solutionId === r.solution.solutionId)) {
            dup++;
            continue;
          }
          state.sourceSolutions.push(r.solution);
          added++;
        } else {
          errors.push(`${r.rawInput}：${r.error || '未找到'}`);
        }
      }

      renderSourceList();
      updateCompareButton();

      if (added > 0) {
        $('source-input').value = '';
        const extra = dup > 0 ? `（去重跳过 ${dup} 个）` : '';
        setParseStatus('source-parse-status', `已加入 ${added} 个来源子包${extra}，可继续粘贴下一个 URL。`, 'ok');
      } else if (dup > 0 && errors.length === 0) {
        $('source-input').value = '';
        setParseStatus('source-parse-status', `该来源子包已在列表中（自动去重）。`, 'ok');
      } else if (errors.length > 0) {
        setParseStatus('source-parse-status', esc(errors[0]), 'err');
      }

      const errBox = $('batch-errors');
      if (errors.length > 0 && batchText) {
        errBox.innerHTML = errors.map((e) => `<div>• ${esc(e)}</div>`).join('');
        errBox.hidden = false;
      } else {
        errBox.hidden = true;
      }
    } catch (err) {
      setParseStatus('source-parse-status', esc(err.message), 'err');
    }
  }

  function addSingleSourceSolution(sol) {
    if (state.targetSolution && sol.solutionId === state.targetSolution.solutionId) {
      setParseStatus('source-parse-status', '该包已是左侧目标全量包，无需加入右侧来源列表。', 'err');
      return;
    }
    if (state.sourceSolutions.some((s) => s.solutionId === sol.solutionId)) {
      $('source-input').value = '';
      setParseStatus('source-parse-status', `「${esc(sol.uniqueName)}」已在来源列表中。`, 'ok');
      return;
    }
    state.sourceSolutions.push(sol);
    $('source-input').value = '';
    setParseStatus('source-parse-status', `已添加来源子包：<strong>${esc(sol.friendlyName)}</strong> (<code>${esc(sol.uniqueName)}</code>)`, 'ok');
    renderSourceList();
    updateCompareButton();
  }

  function renderSourceList() {
    const list = $('source-list');
    $('source-count-pill').textContent = String(state.sourceSolutions.length);
    $('btn-clear-sources').disabled = state.sourceSolutions.length === 0;

    if (state.sourceSolutions.length === 0) {
      list.innerHTML = '<div class="empty-hint muted small">尚未添加来源子包。可在上方连续粘贴 Solution URL 或关键字下拉选择。</div>';
      return;
    }

    list.innerHTML = state.sourceSolutions.map((s) => `
      <div class="source-item">
        <div class="source-item-main">
          <div class="source-item-name">${esc(s.friendlyName)}</div>
          <div class="source-item-sub">
            <code>${esc(s.uniqueName)}</code>
            <span>v${esc(s.version || '-')}</span>
            <span class="tag ${s.isManaged ? 'warn' : 'ok'}">${s.isManaged ? '托管' : '非托管'}</span>
          </div>
        </div>
        <button class="small ghost" data-remove-src="${esc(s.solutionId)}" title="移除">×</button>
      </div>`).join('');
  }

  function updateCompareButton() {
    const ready = (state.connected || state.demoMode) && !!state.targetSolution && state.sourceSolutions.length > 0;
    $('btn-compare').disabled = !ready;

    if (!state.connected && !state.demoMode) {
      $('compare-summary').textContent = '请先连接环境（或点击右上角「先看演示数据」），再选定左侧全量包与右侧来源子包。';
    } else if (!state.targetSolution) {
      $('compare-summary').textContent = '请在左侧选定或粘贴目标全量包（必须是非托管 Solution）。';
    } else if (state.sourceSolutions.length === 0) {
      $('compare-summary').innerHTML = `目标全量包已选定 <b>${esc(state.targetSolution.uniqueName)}</b>，请在右侧至少添加 1 个来源子包。`;
    } else {
      $('compare-summary').innerHTML =
        `将从右侧 <b>${state.sourceSolutions.length}</b> 个来源子包比对缺失组件，补齐到左侧全量包 <b>${esc(state.targetSolution.uniqueName)}</b>。`;
    }
  }

  /* --------------------------------------------------- Diff Execution */
  async function runDiff() {
    if (!state.targetSolution || state.sourceSolutions.length === 0) return;

    $('btn-compare').disabled = true;
    $('btn-compare').textContent = '正在拉取组件并解析名称…';
    try {
      const diff = await apiFetch('/api/diff', {
        method: 'POST',
        body: {
          targetUniqueName: state.targetSolution.uniqueName,
          targetSolutionId: state.targetSolution.solutionId,
          sourceUniqueNames: state.sourceSolutions.map((s) => s.uniqueName),
          sourceSolutionIds: state.sourceSolutions.map((s) => s.solutionId),
        },
      });
      applyDiffResult(diff);
      loadHistory();
      showToast(`比对完成：缺失 ${diff.missingItems.length} 项（含 ${diff.commandOrRibbonCount} 个 Command/Ribbon 按钮）`, 'ok');
    } catch (err) {
      showToast('比对失败：' + err.message, 'err');
    } finally {
      $('btn-compare').textContent = '开始查漏比对';
      updateCompareButton();
    }
  }

  function applyDiffResult(diff) {
    state.diff = diff;
    state.selectedKeys.clear();
    state.syncItemStatuses.clear();
    state.syncJobId = null;
    state.viewMode = 'actionable';

    // 默认勾选所有 Missing 与 BehaviorUpgrade（含全部 Command/Ribbon 按钮）；CoveredByRoot 默认不勾选
    for (const item of [...diff.missingItems, ...diff.behaviorUpgradeItems]) {
      if (item.defaultSelected) state.selectedKeys.add(item.key);
    }

    $('diff-section').hidden = false;
    $('sync-progress-box').hidden = true;
    $('btn-retry-failed').hidden = true;
    $('btn-recompare').hidden = true;

    // 更新 KPI
    $('kpi-missing').textContent = String(diff.missingItems.length);
    $('kpi-cmd').textContent = String(diff.commandOrRibbonCount);
    $('kpi-upgrade').textContent = String(diff.behaviorUpgradeItems.length);
    $('kpi-covered').textContent = String(diff.coveredByRootItems.length);
    $('kpi-totals').textContent = `${diff.targetComponentCount} / ${diff.sourceUnionComponentCount}`;

    // 芯片计数
    $('chip-cnt-actionable').textContent = String(diff.missingItems.length + diff.behaviorUpgradeItems.length);
    $('chip-cnt-cmd').textContent = String(diff.commandOrRibbonCount);
    $('chip-cnt-upgrade').textContent = String(diff.behaviorUpgradeItems.length);
    $('chip-cnt-covered').textContent = String(diff.coveredByRootItems.length);

    document.querySelectorAll('#filter-chips .chip').forEach((c) => {
      c.classList.toggle('active', c.dataset.view === 'actionable');
    });

    // 告警条
    const warnBar = $('warnings-bar');
    if (diff.warnings && diff.warnings.length > 0) {
      warnBar.innerHTML = diff.warnings.map((w) => `<div>⚠ ${esc(w)}</div>`).join('');
      warnBar.hidden = false;
    } else {
      warnBar.hidden = true;
    }

    // 填充筛选下拉
    const allItems = [...diff.missingItems, ...diff.behaviorUpgradeItems, ...diff.coveredByRootItems];
    const typeMap = new Map();
    const srcSet = new Set();
    for (const it of allItems) {
      typeMap.set(String(it.componentType), it.componentTypeName);
      for (const s of it.sourceSolutions || []) srcSet.add(s);
    }

    const typeSel = $('filter-type');
    typeSel.innerHTML = '<option value="">全部组件类型</option>'
      + [...typeMap.entries()]
        .sort((a, b) => a[1].localeCompare(b[1], 'zh-CN'))
        .map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join('');

    const srcSel = $('filter-source');
    srcSel.innerHTML = '<option value="">全部来源子包</option>'
      + [...srcSet].sort().map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('');

    $('filter-keyword').value = '';
    renderDiffTable();
    updateStepper();
    $('diff-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function getAllDiffItems() {
    if (!state.diff) return [];
    return [
      ...state.diff.missingItems,
      ...state.diff.behaviorUpgradeItems,
      ...state.diff.coveredByRootItems,
    ];
  }

  function getVisibleItems() {
    if (!state.diff) return [];
    let list;
    if (state.viewMode === 'actionable') {
      list = [...state.diff.missingItems, ...state.diff.behaviorUpgradeItems];
    } else if (state.viewMode === 'command') {
      list = state.diff.missingItems.filter((x) => x.isCommandOrRibbon);
    } else if (state.viewMode === 'upgrade') {
      list = state.diff.behaviorUpgradeItems;
    } else {
      list = state.diff.coveredByRootItems;
    }

    const fType = $('filter-type').value;
    const fSrc = $('filter-source').value;
    const fKw = $('filter-keyword').value.trim().toLowerCase();

    return list.filter((it) => {
      if (fType && String(it.componentType) !== fType) return false;
      if (fSrc && !(it.sourceSolutions || []).includes(fSrc)) return false;
      if (fKw) {
        const hay = [
          it.displayName, it.schemaName, it.componentTypeName,
          it.componentLogicalName, it.objectId,
          it.parentEntityDisplayName, it.parentEntityLogicalName,
          it.extraDetail, ...(it.sourceSolutions || []),
        ].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(fKw)) return false;
      }
      return true;
    });
  }

  function renderDiffTable() {
    const tbody = $('diff-tbody');
    const items = getVisibleItems();
    $('covered-notice').hidden = state.viewMode !== 'covered';
    $('table-count-label').textContent = `当前视图显示 ${items.length} 项`;

    if (items.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:28px;" class="muted">当前筛选条件下没有组件记录。</td></tr>`;
      $('chk-header').checked = false;
      updateSelectedStat();
      return;
    }

    tbody.innerHTML = items.map((it) => {
      const checked = state.selectedKeys.has(it.key);
      const syncSt = state.syncItemStatuses.get(it.key);
      const rowClasses = [];
      if (it.isCommandOrRibbon) rowClasses.push('row-cmd');
      if (it.category === 'behaviorUpgrade') rowClasses.push('row-upgrade');
      if (syncSt?.status === 'ADDED') rowClasses.push('row-added');
      if (syncSt?.status === 'FAILED') rowClasses.push('row-failed');

      let badgeHtml = '';
      if (it.specialBadge) {
        const cls = it.isCommandOrRibbon ? 'cmd' : (it.category === 'behaviorUpgrade' ? 'warn' : 'ok');
        badgeHtml = `<div style="margin-top:4px;"><span class="tag ${cls}">${esc(it.specialBadge)}</span></div>`;
      }

      const reasonCls = it.category === 'behaviorUpgrade' ? 'warn' : (it.category === 'coveredByRoot' ? 'muted' : '');
      const statusHtml = renderStatusCell(syncSt);

      const metaPills = [];
      if (it.schemaName) {
        metaPills.push(`<span class="comp-meta-chip">逻辑名: <code class="mono">${esc(it.schemaName)}</code></span>`);
      }
      if (it.componentType !== 1 && (it.parentEntityDisplayName || it.parentEntityLogicalName)) {
        const parentText = it.parentEntityDisplayName && it.parentEntityLogicalName
          ? `${it.parentEntityDisplayName} (${it.parentEntityLogicalName})`
          : (it.parentEntityDisplayName || it.parentEntityLogicalName);
        metaPills.push(`<span class="comp-meta-chip comp-meta-entity">所属表: <span>${esc(parentText)}</span></span>`);
      }

      return `
        <tr class="${rowClasses.join(' ')}" data-key="${esc(it.key)}">
          <td class="col-chk"><input type="checkbox" class="row-chk" data-key="${esc(it.key)}" ${checked ? 'checked' : ''} ${state.syncBusy ? 'disabled' : ''}></td>
          <td class="col-type">
            <div><strong>${esc(it.componentTypeName)}</strong></div>
            <div class="mono muted small">type=${it.componentType}${it.componentLogicalName ? ' · ' + esc(it.componentLogicalName) : ''}</div>
            ${badgeHtml}
          </td>
          <td class="col-name">
            <div class="comp-title">${esc(it.displayName)}</div>
            ${metaPills.length > 0 ? `<div class="comp-meta-row">${metaPills.join('')}</div>` : ''}
            ${it.extraDetail ? `<div class="comp-sub comp-detail">${esc(it.extraDetail)}</div>` : ''}
            <div class="comp-sub mono muted">ID: ${esc(it.objectId)}</div>
            ${it.reason ? `<div class="comp-reason ${reasonCls}">${esc(it.reason)}</div>` : ''}
          </td>
          <td class="col-src">
            <div class="src-tags">${(it.sourceSolutions || []).map((s) => `<span class="src-tag mono">${esc(s)}</span>`).join('')}</div>
          </td>
          <td class="col-status">${statusHtml}</td>
        </tr>`;
    }).join('');

    const allVisibleChecked = items.length > 0 && items.every((i) => state.selectedKeys.has(i.key));
    $('chk-header').checked = allVisibleChecked;
    updateSelectedStat();
  }

  function renderStatusCell(st) {
    if (!st) return '<span class="status-pill idle">待操作</span>';
    const map = {
      PENDING: ['pending', '排队中…'],
      RUNNING: ['running', '添加中…'],
      ADDED: ['added', '✓ 已添加'],
      FAILED: ['failed', '✗ 失败'],
    };
    const [cls, label] = map[st.status] || ['idle', st.status];
    let html = `<span class="status-pill ${cls}">${label}</span>`;
    if (st.phaseName && st.status === 'RUNNING') {
      html += `<div class="small muted" style="margin-top:3px;">${esc(st.phaseName)}</div>`;
    }
    if (st.error) {
      html += `<div class="err-detail" title="${esc(st.diagnosticHint || st.error)}">${esc(st.error)}</div>`;
    }
    return html;
  }

  function updateSelectedStat() {
    const all = getAllDiffItems();
    const selected = all.filter((i) => state.selectedKeys.has(i.key));
    const cmdCount = selected.filter((i) => i.isCommandOrRibbon).length;

    $('selected-stat').innerHTML = cmdCount > 0
      ? `已勾选 <b>${selected.length}</b> 项（含 <b style="color:var(--cmd);">${cmdCount}</b> 个 Command / Ribbon 按钮）`
      : `已勾选 <b>${selected.length}</b> 项`;

    $('btn-open-confirm').disabled = selected.length === 0 || state.syncBusy;
    $('btn-open-confirm').textContent = selected.length > 0
      ? `一键添加到全量包 (${selected.length} 项)`
      : '一键添加到全量包';
  }

  /* --------------------------------------------------- Export CSV / JSON */
  function exportDiff(format) {
    if (!state.diff) return;
    const items = getVisibleItems();
    const target = state.diff.targetSolution.uniqueName;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

    if (format === 'json') {
      const blob = new Blob([JSON.stringify(state.diff, null, 2)], { type: 'application/json;charset=utf-8' });
      downloadBlob(blob, `solsync_${target}_${stamp}.json`);
      return;
    }

    const headers = ['Category', 'ComponentType', 'ComponentTypeName', 'ComponentLogicalName', 'DisplayName', 'SchemaName', 'ParentEntityDisplayName', 'ParentEntityLogicalName', 'ExtraDetail', 'ObjectId', 'IsCommandOrRibbon', 'SpecialBadge', 'SourceSolutions', 'Reason'];
    const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [
      headers.join(','),
      ...items.map((it) => [
        it.category,
        it.componentType,
        it.componentTypeName,
        it.componentLogicalName,
        it.displayName,
        it.schemaName,
        it.parentEntityDisplayName,
        it.parentEntityLogicalName,
        it.extraDetail,
        it.objectId,
        it.isCommandOrRibbon,
        it.specialBadge,
        (it.sourceSolutions || []).join('; '),
        it.reason,
      ].map(csvCell).join(',')),
    ];
    const blob = new Blob(['\uFEFF' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    downloadBlob(blob, `solsync_${target}_${stamp}.csv`);
  }

  function downloadBlob(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ------------------------------------------- Confirm Modal & Sync Run */
  let pendingSyncItems = [];

  function openConfirmModal(itemsToRun) {
    if (!state.diff || !itemsToRun.length) return;
    pendingSyncItems = itemsToRun;

    const addReq = $('chk-add-required').checked;
    const cmdCount = itemsToRun.filter((i) => i.isCommandOrRibbon).length;

    $('confirm-meta').innerHTML = `
      <div><strong>目标环境：</strong><code>${esc(state.diff.orgUrl)}</code> ${state.diff.isDemo ? '<span class="tag cmd">演示模拟</span>' : ''}</div>
      <div><strong>目标全量包：</strong>${esc(state.diff.targetSolution.friendlyName)} (<code>${esc(state.diff.targetSolution.uniqueName)}</code>)</div>
      <div><strong>待添加总数：</strong><strong>${itemsToRun.length}</strong> 项 · <code>AddRequiredComponents = ${addReq ? 'true（包含必需依赖）' : 'false（仅添加勾选项）'}</code></div>
    `;

    const cmdCallout = $('confirm-cmd-callout');
    if (cmdCount > 0) {
      cmdCallout.textContent = `⚡ 本次包含 ${cmdCount} 个 Command / Ribbon 按钮组件，将在实体、WebResource 与组件库入包后的第 4 阶段自动添加。`;
      cmdCallout.hidden = false;
    } else {
      cmdCallout.hidden = true;
    }

    const byType = new Map();
    for (const it of itemsToRun) {
      byType.set(it.componentTypeName, (byType.get(it.componentTypeName) || 0) + 1);
    }
    $('confirm-type-tbody').innerHTML = [...byType.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, cnt]) => `<tr><td>${esc(name)}</td><td style="text-align:right;" class="mono"><strong>${cnt}</strong></td></tr>`)
      .join('');

    $('confirm-modal').hidden = false;
  }

  function closeConfirmModal() {
    $('confirm-modal').hidden = true;
  }

  async function executeSync(itemsToRun) {
    closeConfirmModal();
    if (!state.diff || !itemsToRun.length) return;

    const addReq = $('chk-add-required').checked;
    state.syncBusy = true;
    $('btn-retry-failed').hidden = true;
    $('btn-recompare').hidden = true;
    $('sync-progress-box').hidden = false;
    $('sync-progress-text').textContent = '正在提交批量添加任务…';
    $('sync-progress-fill').style.width = '0%';
    renderDiffTable();

    try {
      const payload = {
        targetUniqueName: state.diff.targetSolution.uniqueName,
        targetSolutionId: state.diff.targetSolution.solutionId,
        addRequiredComponents: addReq,
        isDemo: !!state.diff.isDemo,
        items: itemsToRun.map((it) => ({
          objectId: it.objectId,
          componentType: it.componentType,
          componentTypeName: it.componentTypeName,
          displayName: it.displayName,
          componentLogicalName: it.componentLogicalName,
          isCommandOrRibbon: it.isCommandOrRibbon,
          recommendedBehavior: it.recommendedBehavior,
        })),
      };

      const res = await apiFetch('/api/sync', { method: 'POST', body: payload });
      state.syncJobId = res.jobId;
      updateStepper();
      pollSyncJob(res.jobId);
    } catch (err) {
      state.syncBusy = false;
      $('sync-progress-box').hidden = true;
      renderDiffTable();
      showToast('启动同步失败：' + err.message, 'err');
    }
  }

  function pollSyncJob(jobId) {
    clearInterval(state.jobPollTimer);
    const tick = async () => {
      try {
        const job = await apiFetch('/api/jobs/' + encodeURIComponent(jobId));
        for (const it of job.items || []) {
          state.syncItemStatuses.set(it.key, it);
        }

        const pct = job.totalCount > 0 ? Math.round((job.completedCount / job.totalCount) * 100) : 0;
        $('sync-progress-fill').style.width = pct + '%';
        $('sync-progress-counts').textContent = `${job.completedCount}/${job.totalCount}（成功 ${job.addedCount} · 失败 ${job.failedCount}）`;

        if (job.state === 'running') {
          $('sync-progress-text').textContent = job.currentPhaseName
            ? `正在执行：${job.currentPhaseName}`
            : '正在按依赖顺序写入全量包…';
          renderDiffTable();
          return;
        }

        clearInterval(state.jobPollTimer);
        state.syncBusy = false;
        $('sync-progress-text').textContent = job.failedCount > 0
          ? `执行结束：成功 ${job.addedCount} 项，失败 ${job.failedCount} 项（耗时 ${job.elapsedSeconds}s）`
          : `全部添加完成：成功 ${job.addedCount} 项（耗时 ${job.elapsedSeconds}s）`;

        if (job.failedCount > 0) {
          $('failed-count-btn').textContent = String(job.failedCount);
          $('btn-retry-failed').hidden = false;
          showToast(`完成，但有 ${job.failedCount} 项失败，可点「仅重试失败项」`, 'err');
        } else {
          $('btn-retry-failed').hidden = true;
          showToast(`成功添加 ${job.addedCount} 项组件到全量包！`, 'ok');
        }
        $('btn-recompare').hidden = false;
        renderDiffTable();
      } catch (err) {
        clearInterval(state.jobPollTimer);
        state.syncBusy = false;
        renderDiffTable();
        showToast('查询任务进度失败：' + err.message, 'err');
      }
    };

    tick();
    state.jobPollTimer = setInterval(tick, 500);
  }

  /* --------------------------------------------------- Event Wiring */
  function init() {
    updateAuthFormVisibility();

    $('auth-mode').addEventListener('change', updateAuthFormVisibility);
    $('use-default-creds').addEventListener('change', updateAuthFormVisibility);

    $('btn-connect').addEventListener('click', doConnect);
    $('btn-demo').addEventListener('click', loadDemoData);
    $('btn-demo-inline').addEventListener('click', loadDemoData);
    $('btn-disconnect').addEventListener('click', doDisconnect);

    $('btn-toggle-connect').addEventListener('click', () => {
      const hidden = $('connect-section').hidden;
      $('connect-section').hidden = !hidden;
      $('btn-toggle-connect').textContent = hidden ? '收起连接面板' : '切换环境 / 展开连接';
    });

    $('btn-refresh-cache').addEventListener('click', async () => {
      try {
        await apiFetch('/api/cache/refresh', { method: 'POST', body: {} });
        showToast('已清除会话级元数据缓存，下次比对将重新拉取最新元数据', 'ok');
      } catch (err) {
        showToast('刷新缓存失败：' + err.message, 'err');
      }
    });

    $('btn-copy-code').addEventListener('click', () => {
      const code = $('device-user-code').textContent;
      if (code && navigator.clipboard) {
        navigator.clipboard.writeText(code);
        showToast('设备码已复制：' + code, 'ok');
      }
    });

    // 左右 Solution 模糊搜索下拉 + URL 自动识别填充
    setupAutocomplete($('target-input'), $('target-dropdown'), {
      unmanagedOnly: true,
      onSelect: (sol) => selectTargetSolution(sol),
      onUrlOrEnter: (raw) => resolveAndSetTarget(raw),
    });

    setupAutocomplete($('source-input'), $('source-dropdown'), {
      unmanagedOnly: false,
      onSelect: (sol) => addSingleSourceSolution(sol),
      onUrlOrEnter: (raw) => resolveAndAddSources([raw]),
    });

    $('btn-clear-target').addEventListener('click', () => {
      state.targetSolution = null;
      $('target-input').value = '';
      setParseStatus('target-parse-status', '');
      renderTargetSelection();
      updateCompareButton();
    });

    $('history-chips').addEventListener('click', handleHistoryClick);

    $('btn-toggle-batch').addEventListener('click', () => {
      $('batch-box').hidden = !$('batch-box').hidden;
    });
    $('btn-batch-close').addEventListener('click', () => { $('batch-box').hidden = true; });
    $('btn-batch-resolve').addEventListener('click', () => {
      const txt = $('batch-textarea').value.trim();
      if (!txt) return;
      resolveAndAddSources(null, txt);
    });

    $('btn-clear-sources').addEventListener('click', () => {
      state.sourceSolutions = [];
      setParseStatus('source-parse-status', '');
      renderSourceList();
      updateCompareButton();
    });

    $('source-list').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-remove-src]');
      if (!btn) return;
      const id = btn.dataset.removeSrc;
      state.sourceSolutions = state.sourceSolutions.filter((s) => s.solutionId !== id);
      renderSourceList();
      updateCompareButton();
    });

    $('btn-compare').addEventListener('click', runDiff);

    // 差异表筛选芯片
    $('filter-chips').addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      state.viewMode = chip.dataset.view;
      document.querySelectorAll('#filter-chips .chip').forEach((c) => c.classList.toggle('active', c === chip));
      renderDiffTable();
    });

    $('filter-type').addEventListener('change', renderDiffTable);
    $('filter-source').addEventListener('change', renderDiffTable);
    $('filter-keyword').addEventListener('input', renderDiffTable);

    $('chk-header').addEventListener('change', () => {
      const checked = $('chk-header').checked;
      for (const it of getVisibleItems()) {
        if (checked) state.selectedKeys.add(it.key);
        else state.selectedKeys.delete(it.key);
      }
      renderDiffTable();
    });

    $('btn-select-all').addEventListener('click', () => {
      for (const it of getVisibleItems()) state.selectedKeys.add(it.key);
      renderDiffTable();
    });
    $('btn-invert-select').addEventListener('click', () => {
      for (const it of getVisibleItems()) {
        if (state.selectedKeys.has(it.key)) state.selectedKeys.delete(it.key);
        else state.selectedKeys.add(it.key);
      }
      renderDiffTable();
    });
    $('btn-clear-select').addEventListener('click', () => {
      for (const it of getVisibleItems()) state.selectedKeys.delete(it.key);
      renderDiffTable();
    });

    $('diff-tbody').addEventListener('change', (e) => {
      const chk = e.target.closest('.row-chk');
      if (!chk) return;
      const key = chk.dataset.key;
      if (chk.checked) state.selectedKeys.add(key);
      else state.selectedKeys.delete(key);
      updateSelectedStat();
    });

    $('btn-export-csv').addEventListener('click', () => exportDiff('csv'));
    $('btn-export-json').addEventListener('click', () => exportDiff('json'));

    $('btn-open-confirm').addEventListener('click', () => {
      const selected = getAllDiffItems().filter((i) => state.selectedKeys.has(i.key));
      openConfirmModal(selected);
    });

    $('btn-retry-failed').addEventListener('click', () => {
      const failedKeys = new Set(
        [...state.syncItemStatuses.values()].filter((s) => s.status === 'FAILED').map((s) => s.key)
      );
      const retryItems = getAllDiffItems().filter((i) => failedKeys.has(i.key));
      if (retryItems.length > 0) openConfirmModal(retryItems);
    });

    $('btn-recompare').addEventListener('click', runDiff);

    $('confirm-modal').addEventListener('click', (e) => {
      if (e.target.dataset.close) closeConfirmModal();
    });
    $('btn-confirm-sync').addEventListener('click', () => executeSync(pendingSyncItems));

    // 启动时检查健康状态和现有内存会话
    apiFetch('/api/health').then((h) => {
      $('version-tag').textContent = `solsync-web v${h.version}`;
    }).catch(() => {});

    const openConnBtn = $('btn-hosted-open-conn');
    if (openConnBtn) {
      openConnBtn.addEventListener('click', () => {
        try { window.parent.postMessage({ type: 'toolbox:open-connection-manager' }, window.location.origin); } catch {}
      });
    }

    const syncHostedStatus = () => {
      apiFetch('/api/connect/status').then((st) => {
        if (st.hostedInToolbox) {
          // 将「刷新元数据缓存」移至顶部精简操作栏，避免显示冗余的独立 env-bar
          const refreshBtn = $('btn-refresh-cache');
          const topActions = document.querySelector('.topbar-actions');
          if (refreshBtn && topActions && refreshBtn.parentElement !== topActions) {
            topActions.insertBefore(refreshBtn, topActions.firstChild);
          }
          if (refreshBtn) refreshBtn.hidden = !(st.connected && !st.demoMode);
          const standaloneGrid = $('standalone-connect-grid');
          const hostedCard = $('hosted-connect-card');
          if (standaloneGrid) standaloneGrid.hidden = true;
          if (hostedCard) hostedCard.hidden = false;
        }
        if ((st.connected || st.demoMode) && st.connectionInfo) {
          applyConnectedState(st.connectionInfo, !!st.demoMode);
        } else if (st.hostedInToolbox) {
          state.connected = false;
          state.demoMode = false;
          state.connectionInfo = null;
          $('env-bar').hidden = true;
          $('connect-section').hidden = false;
          updateStepper();
        }
      }).catch(() => {});
    };

    syncHostedStatus();
    window.addEventListener('message', (ev) => {
      if (ev.origin !== window.location.origin) return;
      if (ev.data && ev.data.type === 'toolbox:connection-changed') {
        syncHostedStatus();
      }
    });
    if (window.parent && window.parent !== window) {
      try { window.parent.postMessage({ type: 'toolbox:ready' }, window.location.origin); } catch {}
    }
  }

  init();
})();
