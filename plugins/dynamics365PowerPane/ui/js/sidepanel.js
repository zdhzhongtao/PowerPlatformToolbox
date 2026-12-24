/**
 * Form Workbench for Dataverse - side panel (v1.3)
 *
 * High-density compact sidebar hosting the full action catalog (same catalog as
 * the in-page dock) with:
 *   - Dual-column compact grid / single-line list layout toggle (persisted)
 *   - Pinned favourites (star any action, pinned at the top)
 *   - Collapsible sections (state persisted)
 *   - Context header with environment warning badge + entity + page type
 *   - Dark / Light / Auto theme toggle (shared with the dock and options page)
 */
(function () {
    "use strict";

    var api = chrome;
    var LANG_KEY = "fw-setting-lang";
    var CUSTOM_KEY = "fw-custom-commands";
    var THEME_KEY = "fw-setting-theme";
    var PINNED_KEY = "fw-pinned-actions";
    var COLLAPSED_KEY = "fw-collapsed-sections";
    var LAYOUT_KEY = "fw-setting-sp-layout";
    var ENV_RULES_KEY = "fw-env-rules";

    var FORM_ONLY_IDS = ["fw-action-enable-all-fields", "fw-action-show-all-fields", "fw-action-disable-field-requirement",
        "fw-action-god-mode", "fw-action-schema-names", "fw-action-schema-names-as-desc", "fw-action-schema-names-in-brackets",
        "fw-action-show-optionset-values", "fw-action-optionset-viewer", "fw-action-fill-min-values", "fw-action-smart-fill",
        "fw-action-show-dirty-fields", "fw-action-toggle-tabs", "fw-action-clone-record", "fw-action-refresh-form",
        "fw-action-form-events", "fw-action-show-field-value", "fw-action-find-field-in-form", "fw-action-refresh-no-save",
        "fw-action-record-diff"];

    var targetTabId = null;
    try {
        var rawTarget = new URLSearchParams(window.location.search).get("targetTabId");
        if (rawTarget) {
            var parsedTarget = parseInt(rawTarget, 10);
            if (!isNaN(parsedTarget)) {
                targetTabId = parsedTarget;
            }
        }
    } catch (e) { /* ignore */ }

    var currentLang = "en";
    var settings = {};
    var catalog = [];
    var activeIndex = -1;
    var pinned = [];
    var collapsed = {};
    var layout = "grid";
    var pageInfo = { entityName: "", pageType: "other" };

    function T(enText, zhText) {
        return currentLang === "zh" ? zhText : enText;
    }

    function resolveLang(setting) {
        if (setting === "en" || setting === "zh") {
            return setting;
        }
        var nav = (navigator.language || "en").toLowerCase();
        return nav.indexOf("zh") === 0 ? "zh" : "en";
    }

    function storageGet(callback) {
        try {
            api.storage.sync.get(null, function (items) {
                if (api.runtime && api.runtime.lastError) {
                    api.storage.local.get(null, function (localItems) {
                        callback(localItems || {});
                    });
                    return;
                }
                if (items && Object.keys(items).length > 0) {
                    callback(items);
                    return;
                }
                api.storage.local.get(null, function (localItems) {
                    callback(localItems || items || {});
                });
            });
        } catch (e) {
            api.storage.local.get(null, function (localItems) {
                callback(localItems || {});
            });
        }
    }

    function storageSet(key, value) {
        var payload = {};
        payload[key] = value;
        try {
            api.storage.sync.set(payload, function () {
                if (api.runtime && api.runtime.lastError && api.storage.local) {
                    api.storage.local.set(payload, function () { void (api.runtime && api.runtime.lastError); });
                }
            });
        } catch (e) {
            try { api.storage.local.set(payload, function () { }); } catch (e2) { /* ignore */ }
        }
    }

    function applyTheme(setting) {
        var resolved = "light";
        if (setting === "dark") {
            resolved = "dark";
        } else if (setting !== "light") {
            try {
                resolved = (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light";
            } catch (e) { resolved = "light"; }
        }
        document.documentElement.setAttribute("data-fw-theme", resolved);
        document.documentElement.setAttribute("data-fw-theme-setting", setting || "auto");
        var btn = document.getElementById("fw-sp-theme");
        if (btn) {
            btn.setAttribute("data-theme-mode", setting || "auto");
            btn.title = T("Theme: ", "主题：") + (setting === "dark" ? T("Dark", "深色") : setting === "light" ? T("Light", "浅色") : T("Auto", "自动"));
        }
    }

    var targetHost = window.location.hostname || "";

    function applyEnvBadge(host) {
        if (host !== undefined) {
            targetHost = host || "";
        }
        var badge = document.getElementById("fw-sp-env-badge");
        if (!badge) {
            return;
        }
        var rules = Array.isArray(settings[ENV_RULES_KEY]) ? settings[ENV_RULES_KEY] : [];
        var match = null;
        try {
            if (window.FWLib && window.FWLib.matchEnvLabel) {
                match = window.FWLib.matchEnvLabel(targetHost || window.location.hostname, rules);
            }
        } catch (e) { match = null; }
        if (match) {
            badge.textContent = match.label;
            badge.style.backgroundColor = match.color;
            badge.hidden = false;
        } else {
            badge.textContent = "";
            badge.hidden = true;
        }
    }

    function setStatus(text, kind) {
        var el = document.getElementById("fw-sp-status");
        if (!el) {
            return;
        }
        el.textContent = text || "";
        el.className = "fw-sp-status" + (kind ? " fw-sp-" + kind : "");
    }

    function applyStaticStrings() {
        document.documentElement.lang = currentLang === "zh" ? "zh-CN" : "en";

        var nodes = document.querySelectorAll("[data-zh]");
        for (var i = 0; i < nodes.length; i++) {
            var el = nodes[i];
            if (!el.hasAttribute("data-en")) {
                el.setAttribute("data-en", el.textContent);
            }
            el.textContent = currentLang === "zh" ? el.getAttribute("data-zh") : el.getAttribute("data-en");
        }
        var phNodes = document.querySelectorAll("[data-zh-placeholder]");
        for (var j = 0; j < phNodes.length; j++) {
            var ph = phNodes[j];
            if (!ph.hasAttribute("data-en-placeholder")) {
                ph.setAttribute("data-en-placeholder", ph.getAttribute("placeholder") || "");
            }
            ph.setAttribute("placeholder", currentLang === "zh" ? ph.getAttribute("data-zh-placeholder") : ph.getAttribute("data-en-placeholder"));
        }
        var titleNodes = document.querySelectorAll("[data-zh-title]");
        for (var k = 0; k < titleNodes.length; k++) {
            var tn = titleNodes[k];
            if (!tn.hasAttribute("data-en-title")) {
                tn.setAttribute("data-en-title", tn.getAttribute("title") || "");
            }
            var t = currentLang === "zh" ? tn.getAttribute("data-zh-title") : tn.getAttribute("data-en-title");
            tn.setAttribute("title", t);
            tn.setAttribute("aria-label", t);
        }

        var toggle = document.getElementById("fw-sp-toggle");
        if (toggle) {
            toggle.textContent = T("Show / hide in-page dock", "显示 / 隐藏页面浮层");
        }
        var hint = document.getElementById("fw-sp-hint");
        if (hint) {
            hint.textContent = T(
                "Actions run on the CRM page of the active tab; dialogs appear on that page. If access is denied, click the toolbar icon once.",
                "动作会在当前标签页的 CRM 页面上执行，弹窗显示在页面上。若提示无权限，请先点击一次工具栏图标。"
            );
        }
        var layoutBtn = document.getElementById("fw-sp-layout");
        if (layoutBtn) {
            layoutBtn.title = layout === "grid" ? T("Switch to single-column list", "切换为单列列表") : T("Switch to compact 2-column grid", "切换为紧凑双列");
        }
    }

    function describeError(err) {
        var text = String(err || "");
        if (/not a Dynamics/i.test(text)) {
            return T("This tab is not a Dynamics 365 / Dataverse page.", "当前标签页不是 Dynamics 365 / Dataverse 页面。");
        }
        if (/no active tab/i.test(text)) {
            return T("No active tab found.", "未找到当前标签页。");
        }
        if (/Cannot access|permission|activeTab|not been granted|Missing host/i.test(text)) {
            return T(
                "No access to this tab yet. Click the Form Workbench toolbar icon on this page once, then try again.",
                "尚未获得当前页面的访问权限：请先在当前页面点击一次工具栏上的 Form Workbench 图标，然后再试。"
            );
        }
        return T("Action failed: ", "执行失败：") + text;
    }

    /* ------------------------- catalog rendering ------------------------- */

    function loadCatalog() {
        return fetch(api.runtime.getURL("ui/pane.html"))
            .then(function (response) {
                if (!response.ok) {
                    throw new Error("pane.html load failed, HTTP " + response.status);
                }
                return response.text();
            })
            .then(function (html) {
                var doc = new DOMParser().parseFromString(html, "text/html");
                var sections = [];
                var sectionNodes = doc.querySelectorAll(".fw-dock .fw-section");

                for (var i = 0; i < sectionNodes.length; i++) {
                    var section = sectionNodes[i];
                    var titleEl = section.querySelector(".fw-section-title");
                    var items = [];
                    var itemNodes = section.querySelectorAll(".fw-item");

                    for (var j = 0; j < itemNodes.length; j++) {
                        var item = itemNodes[j];
                        var id = item.id;
                        if (!id || settings[id] === false) {
                            continue;
                        }
                        var textEl = item.querySelector(".fw-txt");
                        var icoEl = item.querySelector(".fw-ico");
                        var enLabel = textEl ? textEl.textContent.trim() : item.textContent.trim();
                        var zhLabel = textEl && textEl.getAttribute("data-zh") ? textEl.getAttribute("data-zh") : enLabel;
                        items.push({
                            id: id,
                            en: enLabel,
                            zh: zhLabel,
                            icon: icoEl ? icoEl.innerHTML : "",
                            iconClass: icoEl ? icoEl.className : "",
                            keywords: item.getAttribute("data-keywords") || ""
                        });
                    }

                    if (!items.length) {
                        continue;
                    }
                    var titleEn = titleEl ? titleEl.textContent.trim() : "";
                    var titleZh = titleEl && titleEl.getAttribute("data-zh") ? titleEl.getAttribute("data-zh") : titleEn;
                    sections.push({ id: section.id || "", en: titleEn, zh: titleZh, items: items });
                }

                var commands = Array.isArray(settings[CUSTOM_KEY]) ? settings[CUSTOM_KEY].filter(function (c) {
                    return c && typeof c.code === "string" && c.code.trim() !== "";
                }) : [];
                if (commands.length) {
                    var customIcon = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" focusable="false"><path d="M6 8l4 4-4 4"></path><path d="M12 16h6"></path></svg>';
                    sections.push({
                        id: "fw-section-custom",
                        en: "Custom",
                        zh: "自定义",
                        items: commands.map(function (cmd, index) {
                            var name = (cmd.name || "").trim() || ("Custom command " + (index + 1));
                            return {
                                id: "fw-action-custom-" + index,
                                en: name,
                                zh: name,
                                icon: customIcon,
                                iconClass: "fw-ico",
                                keywords: "custom command"
                            };
                        })
                    });
                }

                catalog = sections;
                renderCatalog();
            });
    }

    function findItem(itemId) {
        for (var i = 0; i < catalog.length; i++) {
            for (var j = 0; j < catalog[i].items.length; j++) {
                if (catalog[i].items[j].id === itemId) {
                    return catalog[i].items[j];
                }
            }
        }
        return null;
    }

    function togglePin(itemId) {
        var idx = pinned.indexOf(itemId);
        if (idx > -1) {
            pinned.splice(idx, 1);
        } else {
            pinned.push(itemId);
        }
        storageSet(PINNED_KEY, pinned.slice());
        renderCatalog();
    }

    function toggleCollapse(sectionId) {
        if (!sectionId) {
            return;
        }
        collapsed[sectionId] = !collapsed[sectionId];
        storageSet(COLLAPSED_KEY, collapsed);
        renderCatalog();
    }

    function createItemButton(item, sectionId) {
        var label = currentLang === "zh" ? item.zh : item.en;
        var button = document.createElement("div");
        button.className = "fw-sp-item";
        if (FORM_ONLY_IDS.indexOf(item.id) > -1 && pageInfo.pageType === "view") {
            button.classList.add("fw-sp-dim-page");
        }
        button.setAttribute("data-action-id", item.id);
        button.setAttribute("data-keywords", (item.keywords || "") + " " + item.en);
        button.title = label;

        var main = document.createElement("button");
        main.type = "button";
        main.className = "fw-sp-item-main";
        main.title = label;

        var ico = document.createElement("span");
        ico.className = (item.iconClass || "fw-sp-ico").replace(/\bfw-ico\b/g, "fw-sp-ico");
        ico.setAttribute("aria-hidden", "true");
        ico.innerHTML = item.icon;

        var text = document.createElement("span");
        text.className = "fw-sp-txt";
        text.textContent = label;

        main.appendChild(ico);
        main.appendChild(text);
        main.addEventListener("click", function () {
            runAction(item);
        });

        var star = document.createElement("button");
        star.type = "button";
        star.className = "fw-sp-star" + (pinned.indexOf(item.id) > -1 ? " fw-sp-star-on" : "");
        star.setAttribute("aria-label", T("Pin / unpin", "置顶 / 取消置顶"));
        star.title = T("Pin / unpin", "置顶 / 取消置顶");
        star.textContent = pinned.indexOf(item.id) > -1 ? "★" : "☆";

        star.addEventListener("click", function (ev) {
            ev.stopPropagation();
            togglePin(item.id);
        });

        button.appendChild(main);
        button.appendChild(star);
        return button;
    }

    function appendSection(container, sectionObj) {
        var sectionEl = document.createElement("section");
        sectionEl.className = "fw-sp-section";
        if (sectionObj.id) {
            sectionEl.setAttribute("data-section-id", sectionObj.id);
            if (collapsed[sectionObj.id]) {
                sectionEl.classList.add("fw-sp-collapsed");
            }
        }

        var title = document.createElement("button");
        title.type = "button";
        title.className = "fw-sp-section-title";
        var caret = document.createElement("span");
        caret.className = "fw-sp-caret";
        caret.setAttribute("aria-hidden", "true");
        caret.textContent = collapsed[sectionObj.id] ? "▸" : "▾";
        title.appendChild(caret);
        var titleText = document.createElement("span");
        titleText.className = "fw-sp-title-text";
        titleText.textContent = currentLang === "zh" ? sectionObj.zh : sectionObj.en;
        title.appendChild(titleText);
        var count = document.createElement("span");
        count.className = "fw-sp-count";
        count.textContent = String(sectionObj.items.length);
        title.appendChild(count);
        title.addEventListener("click", function () {
            toggleCollapse(sectionObj.id);
        });
        sectionEl.appendChild(title);

        var bodyEl = document.createElement("div");
        bodyEl.className = "fw-sp-section-body";
        sectionObj.items.forEach(function (item) {
            bodyEl.appendChild(createItemButton(item, sectionObj.id));
        });
        sectionEl.appendChild(bodyEl);
        container.appendChild(sectionEl);
    }

    function renderCatalog() {
        var container = document.getElementById("fw-sp-sections");
        container.innerHTML = "";

        var pinnedItems = pinned.map(findItem).filter(Boolean);
        if (pinnedItems.length) {
            appendSection(container, { id: "fw-section-pinned", en: "Pinned", zh: "已置顶", items: pinnedItems });
        }
        catalog.forEach(function (section) {
            appendSection(container, section);
        });

        applyFilter();
    }

    function getVisibleItems() {
        return document.querySelectorAll(".fw-sp-item:not(.fw-sp-hidden)");
    }

    function setActiveItem(idx) {
        var items = document.querySelectorAll(".fw-sp-item");
        for (var i = 0; i < items.length; i++) {
            items[i].classList.remove("fw-sp-active");
        }
        var visible = getVisibleItems();
        if (!visible.length) {
            activeIndex = -1;
            return;
        }
        activeIndex = (idx + visible.length) % visible.length;
        var target = visible[activeIndex];
        target.classList.add("fw-sp-active");
        try {
            target.scrollIntoView({ block: "nearest" });
        } catch (e) { /* ignore */ }
    }

    function applyFilter() {
        var input = document.getElementById("fw-sp-search");
        var query = String((input && input.value) || "").trim().toLowerCase();
        var sections = document.querySelectorAll(".fw-sp-section");
        var visibleRows = 0;

        for (var i = 0; i < sections.length; i++) {
            var rows = sections[i].querySelectorAll(".fw-sp-item");
            var shown = 0;
            for (var j = 0; j < rows.length; j++) {
                var haystack = (rows[j].textContent + " " + (rows[j].getAttribute("data-keywords") || "")).toLowerCase();
                var hit = !query || haystack.indexOf(query) > -1;
                rows[j].classList.toggle("fw-sp-hidden", !hit);
                if (hit) {
                    shown++;
                }
            }
            sections[i].classList.toggle("fw-sp-hidden", shown === 0);
            var sid = sections[i].getAttribute("data-section-id") || "";
            sections[i].classList.toggle("fw-sp-collapsed", query ? false : !!collapsed[sid]);
            visibleRows += shown;
        }

        var empty = document.getElementById("fw-sp-empty");
        if (empty) {
            empty.hidden = visibleRows !== 0;
        }
        if (query && visibleRows > 0) {
            setActiveItem(0);
        } else {
            var all = document.querySelectorAll(".fw-sp-item.fw-sp-active");
            for (var k = 0; k < all.length; k++) {
                all[k].classList.remove("fw-sp-active");
            }
            activeIndex = -1;
        }
    }

    /* ------------------------- actions ------------------------- */

    function runAction(item) {
        var label = currentLang === "zh" ? item.zh : item.en;
        setStatus(T("Running… ", "执行中… ") + label, "");
        var payload = { type: "form-workbench:sidepanel-action", actionId: item.id };
        if (targetTabId !== null) {
            payload.tabId = targetTabId;
        }
        try {
            api.runtime.sendMessage(payload, function (response) {
                var lastError = api.runtime.lastError;
                if (lastError) {
                    setStatus(describeError(lastError.message), "error");
                    return;
                }
                if (response && response.ok) {
                    setStatus(T("Done: ", "已执行：") + label + T(" — shown on the page.", "（结果已显示在 CRM 页面上）"), "success");
                } else {
                    setStatus(describeError(response && response.error), "error");
                }
            });
        } catch (e) {
            setStatus(describeError(String(e)), "error");
        }
    }

    function toggleDock() {
        var payload = { type: "form-workbench:toggle-active-tab" };
        if (targetTabId !== null) {
            payload.tabId = targetTabId;
        }
        api.runtime.sendMessage(payload, function (response) {
            var lastError = api.runtime.lastError;
            if (lastError) {
                setStatus(describeError(lastError.message), "error");
                return;
            }
            if (response && response.ok) {
                setStatus(T("Toggled the in-page dock.", "已切换页面上的浮层。"), "success");
            } else {
                setStatus(describeError(response && response.error), "error");
            }
        });
    }

    /* ------------------------- page info ------------------------- */

    function getTargetTab(callback) {
        if (targetTabId !== null) {
            api.tabs.get(targetTabId, function (tab) {
                callback(tab || null);
            });
            return;
        }
        api.tabs.query({ active: true, currentWindow: true }, function (tabs) {
            callback(tabs && tabs[0] ? tabs[0] : null);
        });
    }

    function refreshPageInfo() {
        getTargetTab(function (tab) {
            var textEl = document.getElementById("fw-sp-page-text");
            var dot = document.getElementById("fw-sp-dot");
            if (!tab) {
                if (textEl) {
                    textEl.textContent = T("No active tab", "未找到当前标签页");
                }
                return;
            }
            var url = tab.url || "";
            var isWeb = /^https?:\/\//i.test(url);
            if (dot) {
                dot.className = "fw-sp-dot" + (isWeb ? " fw-ok" : "");
            }
            var text = url;
            var host = "";
            if (isWeb) {
                try { host = new URL(url).hostname; } catch (e) { host = ""; }
                text = host || url;
            }
            if (textEl) {
                textEl.textContent = text || tab.title || T("Current tab", "当前标签页");
            }
            applyEnvBadge(host);

            // Probe entity / page type on the target tab
            var payload = { type: "form-workbench:probe-page" };
            if (targetTabId !== null) {
                payload.tabId = targetTabId;
            }
            try {
                api.runtime.sendMessage(payload, function (response) {
                    var lastError = api.runtime.lastError;
                    if (lastError || !response || !response.ok || !response.info) {
                        return;
                    }
                    pageInfo = response.info;
                    var parts = [];
                    if (pageInfo.entityName) { parts.push(pageInfo.entityName); }
                    if (pageInfo.pageType === "form") { parts.push(T("Form", "表单")); }
                    else if (pageInfo.pageType === "view") { parts.push(T("View", "视图")); }
                    if (pageInfo.orgName) { parts.push(pageInfo.orgName); }
                    if (textEl && parts.length) {
                        textEl.textContent = parts.join(" · ");
                    }
                    // re-render to apply the non-form dimming
                    renderCatalog();
                });
            } catch (e) { /* ignore */ }
        });
    }

    function loadEverything() {
        storageGet(function (items) {
            settings = items || {};
            currentLang = resolveLang(settings[LANG_KEY] || "auto");
            pinned = Array.isArray(settings[PINNED_KEY]) ? settings[PINNED_KEY].slice() : [];
            collapsed = (settings[COLLAPSED_KEY] && typeof settings[COLLAPSED_KEY] === "object") ? settings[COLLAPSED_KEY] : {};
            layout = settings[LAYOUT_KEY] === "list" ? "list" : "grid";
            document.documentElement.setAttribute("data-fw-layout", layout);
            applyTheme(settings[THEME_KEY] || "auto");
            applyStaticStrings();
            applyEnvBadge();
            refreshPageInfo();
            loadCatalog().catch(function (error) {
                setStatus(T("Failed to load actions: ", "加载动作列表失败：") + (error && error.message ? error.message : error), "error");
            });
        });
    }

    document.addEventListener("DOMContentLoaded", function () {
        var search = document.getElementById("fw-sp-search");
        search.addEventListener("input", applyFilter);
        search.addEventListener("keydown", function (e) {
            if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveItem(activeIndex + 1);
            } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveItem(activeIndex - 1);
            } else if (e.key === "Enter") {
                var visible = getVisibleItems();
                var target = activeIndex > -1 ? visible[activeIndex] : visible[0];
                if (target) {
                    e.preventDefault();
                    var mainBtn = target.querySelector(".fw-sp-item-main");
                    (mainBtn || target).click();
                }
            } else if (e.key === "Escape") {
                search.value = "";
                applyFilter();
            }
        });
        document.getElementById("fw-sp-toggle").addEventListener("click", toggleDock);
        document.getElementById("fw-sp-options").addEventListener("click", function () {
            if (api.runtime && api.runtime.openOptionsPage) {
                api.runtime.openOptionsPage();
            }
        });
        document.getElementById("fw-sp-theme").addEventListener("click", function () {
            var current = document.documentElement.getAttribute("data-fw-theme-setting") || "auto";
            var next = current === "auto" ? "dark" : current === "dark" ? "light" : "auto";
            settings[THEME_KEY] = next;
            applyTheme(next);
            storageSet(THEME_KEY, next);
            // propagate to all open CRM tabs with the dock
            var payload = { type: "form-workbench:save-setting", key: THEME_KEY, value: next };
            try {
                api.runtime.sendMessage(payload, function () { void (api.runtime && api.runtime.lastError); });
            } catch (e) { /* ignore */ }
        });
        document.getElementById("fw-sp-layout").addEventListener("click", function () {
            layout = layout === "grid" ? "list" : "grid";
            document.documentElement.setAttribute("data-fw-layout", layout);
            settings[LAYOUT_KEY] = layout;
            storageSet(LAYOUT_KEY, layout);
            applyStaticStrings();
        });
        loadEverything();

        if (api.storage && api.storage.onChanged) {
            api.storage.onChanged.addListener(function (changes) {
                if (!changes) { return; }
                var relevant = Object.keys(changes).some(function (k) {
                    return k === LANG_KEY || k === CUSTOM_KEY || k === ENV_RULES_KEY || k === THEME_KEY ||
                        k === PINNED_KEY || k === COLLAPSED_KEY || k === LAYOUT_KEY || k.indexOf("fw-action-") === 0;
                });
                if (relevant) {
                    loadEverything();
                }
            });
        }
        window.addEventListener("focus", refreshPageInfo);
        document.addEventListener("visibilitychange", function () {
            if (!document.hidden) {
                refreshPageInfo();
            }
        });
        if (api.tabs && api.tabs.onActivated) {
            api.tabs.onActivated.addListener(function () {
                if (targetTabId === null) {
                    refreshPageInfo();
                }
            });
        }
    });
})();
