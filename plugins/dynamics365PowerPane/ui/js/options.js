/**
 * Form Workbench for Dataverse - options page (v1.5)
 *
 * Builds the action list from ui/pane.html so the options page always stays in
 * sync with the dock. Supports live per-group counters, one-click section
 * toggles, keyword search, interface language, and user-defined custom commands.
 */
(function () {
    "use strict";

    var api = (typeof browser !== "undefined" && browser.runtime) ? browser : chrome;
    var LANG_KEY = "fw-setting-lang";
    var CUSTOM_KEY = "fw-custom-commands";
    var THEME_KEY = "fw-setting-theme";
    var CLICK_MODE_KEY = "fw-setting-click-mode";
    var ENV_RULES_KEY = "fw-env-rules";
    var PINNED_KEY = "fw-pinned-actions";

    var currentLang = "en";
    var savedSettings = {};
    var savedLangSetting = "auto";

    function OT(enText, zhText) {
        return currentLang === "zh" ? zhText : enText;
    }

    function storageGet(callback) {
        if (api.storage && api.storage.sync) {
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
                    if (api.storage.local) {
                        api.storage.local.get(null, function (localItems) {
                            callback(localItems || items || {});
                        });
                    } else {
                        callback(items || {});
                    }
                });
                return;
            } catch (error) {
                /* sync unavailable: fall back to local */
            }
        }
        api.storage.local.get(null, function (localItems) {
            callback(localItems || {});
        });
    }

    function storageSet(dataToSave, callback) {
        if (api.storage && api.storage.sync) {
            try {
                api.storage.sync.set(dataToSave, function () {
                    if (api.runtime && api.runtime.lastError) {
                        api.storage.local.set(dataToSave, function () {
                            callback(!(api.runtime && api.runtime.lastError));
                        });
                        return;
                    }
                    callback(true);
                });
                return;
            } catch (error) {
                /* sync unavailable: fall back to local */
            }
        }
        api.storage.local.set(dataToSave, function () {
            callback(!(api.runtime && api.runtime.lastError));
        });
    }

    function resolveLang(setting) {
        if (setting === "en" || setting === "zh") {
            return setting;
        }
        var nav = (navigator.language || "en").toLowerCase();
        return nav.indexOf("zh") === 0 ? "zh" : "en";
    }

    function applyThemeSetting(value) {
        var resolved = "light";
        if (value === "dark") {
            resolved = "dark";
        } else if (value !== "light") {
            try {
                resolved = (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light";
            } catch (e) { resolved = "light"; }
        }
        document.documentElement.setAttribute("data-fw-theme", resolved);
        document.documentElement.setAttribute("data-fw-theme-setting", value || "auto");
    }

    /* ------------------------- environment rules ------------------------- */

    function createEnvRuleRow(rule) {
        var row = document.createElement("div");
        row.className = "fw-env-row";

        var pattern = document.createElement("input");
        pattern.type = "text";
        pattern.className = "fw-env-pattern";
        pattern.placeholder = OT("Hostname keyword or /regex/i (e.g. prod, uat|test, /dev\\d/)", "域名关键词或 /正则/i（如 prod、uat|test、/dev\\d/）");
        pattern.value = (rule && rule.pattern) || "";
        pattern.spellcheck = false;

        var label = document.createElement("input");
        label.type = "text";
        label.className = "fw-env-label";
        label.placeholder = "PROD";
        label.value = (rule && rule.label) || "";
        label.maxLength = 12;

        var color = document.createElement("input");
        color.type = "color";
        color.className = "fw-env-color";
        color.value = (rule && rule.color) || "#dc2626";

        var preview = document.createElement("span");
        preview.className = "fw-env-preview";
        var refreshPreview = function () {
            preview.textContent = (label.value || "ENV").toUpperCase();
            preview.style.backgroundColor = color.value || "#64748b";
        };
        pattern.addEventListener("input", refreshPreview);
        label.addEventListener("input", refreshPreview);
        color.addEventListener("input", refreshPreview);

        var remove = document.createElement("button");
        remove.type = "button";
        remove.className = "fw-opt-btn fw-opt-btn-ghost fw-opt-btn-sm fw-env-remove";
        remove.textContent = OT("Remove", "删除");
        remove.addEventListener("click", function () { row.remove(); });

        row.appendChild(pattern);
        row.appendChild(label);
        row.appendChild(color);
        row.appendChild(preview);
        row.appendChild(remove);
        refreshPreview();
        return row;
    }

    function renderEnvRules(rules) {
        var list = document.getElementById("fw-env-rules-list");
        if (!list) {
            return;
        }
        list.innerHTML = "";
        var items = Array.isArray(rules) ? rules : [];
        for (var i = 0; i < items.length; i++) {
            list.appendChild(createEnvRuleRow(items[i]));
        }
    }

    function collectEnvRules() {
        var rows = document.querySelectorAll(".fw-env-row");
        var result = [];
        for (var i = 0; i < rows.length; i++) {
            var pattern = rows[i].querySelector(".fw-env-pattern");
            var label = rows[i].querySelector(".fw-env-label");
            var color = rows[i].querySelector(".fw-env-color");
            var p = pattern ? pattern.value.trim() : "";
            if (!p) {
                continue;
            }
            result.push({
                pattern: p,
                label: (label && label.value.trim() ? label.value.trim() : "ENV").toUpperCase(),
                color: (color && color.value) || "#64748b"
            });
        }
        return result;
    }

    function showStatus(message, isError) {
        var status = document.getElementById("status");
        if (!status) {
            return;
        }
        status.textContent = message;
        status.className = "fw-opt-status" + (isError ? " fw-opt-status-error" : " fw-opt-status-ok");
        window.clearTimeout(showStatus._timer);
        showStatus._timer = setTimeout(function () {
            status.textContent = "";
            status.className = "fw-opt-status";
        }, 2200);
    }

    function setText(id, text) {
        var el = document.getElementById(id);
        if (el) {
            el.textContent = text;
        }
    }

    function applyOptionsLanguage() {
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
        setText("save", OT("Save changes", "保存更改"));
        setText("select-all", OT("Enable all", "全部启用"));
        setText("deselect-all", OT("Disable all", "全部停用"));
        setText("fw-custom-add", OT("+ Add command", "+ 添加命令"));
        setText("fw-env-add", OT("+ Add rule", "+ 添加规则"));
        setText("save", OT("Save changes", "保存更改"));
        document.documentElement.lang = currentLang === "zh" ? "zh-CN" : "en";
        applyStaticAttributeStrings();
    }

    function applyStaticAttributeStrings() {
        var phNodes = document.querySelectorAll("[data-zh-placeholder]");
        for (var i = 0; i < phNodes.length; i++) {
            var node = phNodes[i];
            if (!node.hasAttribute("data-en-placeholder")) {
                node.setAttribute("data-en-placeholder", node.getAttribute("placeholder") || "");
            }
            node.setAttribute("placeholder", currentLang === "zh" ? node.getAttribute("data-zh-placeholder") : node.getAttribute("data-en-placeholder"));
        }
    }

    function getCheckboxes() {
        var form = document.getElementById("options");
        return form ? form.querySelectorAll('input[type="checkbox"]') : [];
    }

    function updateCounters() {
        var groups = document.querySelectorAll(".fw-opt-group");
        var totalAll = 0;
        var checkedAll = 0;
        for (var i = 0; i < groups.length; i++) {
            var group = groups[i];
            var boxes = group.querySelectorAll('input[type="checkbox"]');
            var checked = 0;
            for (var j = 0; j < boxes.length; j++) {
                if (boxes[j].checked) {
                    checked++;
                }
            }
            totalAll += boxes.length;
            checkedAll += checked;
            var countEl = group.querySelector(".fw-opt-group-count");
            if (countEl) {
                countEl.textContent = checked + " / " + boxes.length;
            }
            var toggleEl = group.querySelector(".fw-opt-group-toggle");
            if (toggleEl) {
                toggleEl.textContent = (checked === boxes.length)
                    ? OT("None", "全关")
                    : OT("All", "全开");
            }
        }
        var summary = document.getElementById("fw-opt-summary");
        if (summary) {
            summary.textContent = checkedAll + " / " + totalAll + " " + OT("enabled", "已启用");
        }
    }

    /* ------------------------- custom commands ------------------------- */

    function createCustomRow(command) {
        var row = document.createElement("div");
        row.className = "fw-custom-row";

        var head = document.createElement("div");
        head.className = "fw-custom-row-head";

        var nameInput = document.createElement("input");
        nameInput.type = "text";
        nameInput.className = "fw-custom-name";
        nameInput.placeholder = OT("Command name", "命令名称");
        nameInput.value = (command && command.name) || "";

        var removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "fw-opt-btn fw-opt-btn-ghost fw-opt-btn-sm fw-custom-remove";
        removeBtn.textContent = OT("Remove", "删除");
        removeBtn.addEventListener("click", function () {
            row.remove();
        });

        head.appendChild(nameInput);
        head.appendChild(removeBtn);

        var codeInput = document.createElement("textarea");
        codeInput.className = "fw-custom-code";
        codeInput.spellcheck = false;
        codeInput.placeholder = OT(
            "// Runs in the form context (MAIN world).\n// Available: Xrm, formContext, context\n// Example: formContext.data.entity.getEntityName()\n// Placeholders: {recordId}, {entityName}, {clientUrl}",
            "// 运行在表单上下文（MAIN world）中。\n// 可用：Xrm、formContext、context\n// 示例：formContext.data.entity.getEntityName()\n// 占位符：{recordId}、{entityName}、{clientUrl}"
        );
        codeInput.value = (command && command.code) || "";

        row.appendChild(head);
        row.appendChild(codeInput);
        return row;
    }

    function renderCustomCommands(commands) {
        var list = document.getElementById("fw-custom-list");
        list.innerHTML = "";
        var items = Array.isArray(commands) ? commands : [];
        for (var i = 0; i < items.length; i++) {
            list.appendChild(createCustomRow(items[i]));
        }
    }

    function collectCustomCommands() {
        var rows = document.querySelectorAll(".fw-custom-row");
        var result = [];
        for (var i = 0; i < rows.length; i++) {
            var nameInput = rows[i].querySelector(".fw-custom-name");
            var codeInput = rows[i].querySelector(".fw-custom-code");
            var code = codeInput ? codeInput.value : "";
            if (!code || !code.trim()) {
                continue;
            }
            var name = nameInput && nameInput.value.trim() ? nameInput.value.trim() : (OT("Custom command", "自定义命令") + " " + (result.length + 1));
            result.push({ name: name, code: code });
        }
        return result;
    }

    /* ------------------------- save / load ------------------------- */

    function saveOptions() {
        var dataToSave = {};
        var checkboxes = getCheckboxes();
        for (var i = 0; i < checkboxes.length; i++) {
            if (checkboxes[i].id && checkboxes[i].id.indexOf("fw-action-") === 0) {
                dataToSave[checkboxes[i].id] = checkboxes[i].checked;
            }
        }
        dataToSave[CUSTOM_KEY] = collectCustomCommands();

        var langSelect = document.getElementById("fw-opt-lang");
        var langValue = langSelect ? langSelect.value : "auto";
        dataToSave[LANG_KEY] = langValue;

        var themeSelect = document.getElementById("fw-opt-theme");
        if (themeSelect) {
            dataToSave[THEME_KEY] = themeSelect.value;
            applyThemeSetting(themeSelect.value);
        }
        var clickSelect = document.getElementById("fw-opt-click-mode");
        if (clickSelect) {
            dataToSave[CLICK_MODE_KEY] = clickSelect.value;
        }
        dataToSave[ENV_RULES_KEY] = collectEnvRules();

        storageSet(dataToSave, function (ok) {
            if (!ok) {
                showStatus(OT("Could not save changes", "保存失败"), true);
                return;
            }
            showStatus(OT("Changes saved", "已保存"), false);
            if (langValue !== savedLangSetting) {
                savedLangSetting = langValue;
                setTimeout(function () { window.location.reload(); }, 450);
            }
        });
    }

    function applySavedCheckboxState() {
        for (var option in savedSettings) {
            if (!Object.prototype.hasOwnProperty.call(savedSettings, option)) {
                continue;
            }
            var optionCheckbox = document.getElementById(option);
            if (optionCheckbox && optionCheckbox.type === "checkbox") {
                optionCheckbox.checked = Boolean(savedSettings[option]);
            }
        }
    }

    function filterOptions(rawQuery) {
        var query = String(rawQuery || "").trim().toLowerCase();
        var groups = document.querySelectorAll(".fw-opt-group");
        var visibleRows = 0;

        for (var i = 0; i < groups.length; i++) {
            var group = groups[i];
            var rows = group.querySelectorAll(".fw-opt-row");
            var groupVisible = 0;
            for (var j = 0; j < rows.length; j++) {
                var haystack = (rows[j].textContent + " " + (rows[j].getAttribute("data-keywords") || "")).toLowerCase();
                var hit = !query || haystack.indexOf(query) > -1;
                rows[j].hidden = !hit;
                if (hit) {
                    groupVisible++;
                }
            }
            group.hidden = groupVisible === 0;
            visibleRows += groupVisible;
        }

        var empty = document.getElementById("fw-opt-empty");
        if (empty) {
            empty.hidden = visibleRows !== 0;
        }
    }

    function generateOptionsPage() {
        fetch(api.runtime.getURL("ui/pane.html"))
            .then(function (response) {
                if (!response.ok) {
                    throw new Error("ui/pane.html load failed, HTTP " + response.status);
                }
                return response.text();
            })
            .then(function (html) {
                var parser = new DOMParser();
                var paneDocument = parser.parseFromString(html, "text/html");
                var paneSections = paneDocument.getElementsByClassName("fw-section");
                var options = document.getElementById("options");
                options.innerHTML = "";

                for (var i = 0; i < paneSections.length; i++) {
                    var section = paneSections[i];
                    var titleEl = section.getElementsByClassName("fw-section-title")[0];
                    var paneItems = section.getElementsByClassName("fw-item");

                    if (!paneItems.length) {
                        continue;
                    }

                    var group = document.createElement("section");
                    group.className = "fw-opt-group";
                    if (section.id) {
                        group.setAttribute("data-section-id", section.id);
                    }

                    var groupHead = document.createElement("div");
                    groupHead.className = "fw-opt-group-head";

                    if (titleEl) {
                        var titleText = currentLang === "zh"
                            ? (titleEl.getAttribute("data-zh") || titleEl.textContent.trim())
                            : titleEl.textContent.trim();
                        var groupTitle = document.createElement("h2");
                        groupTitle.className = "fw-opt-group-title";
                        groupTitle.textContent = titleText;
                        groupHead.appendChild(groupTitle);
                    }

                    var meta = document.createElement("div");
                    meta.className = "fw-opt-group-meta";

                    var countSpan = document.createElement("span");
                    countSpan.className = "fw-opt-group-count";
                    meta.appendChild(countSpan);

                    var toggleBtn = document.createElement("button");
                    toggleBtn.type = "button";
                    toggleBtn.className = "fw-opt-group-toggle";
                    (function (targetGroup) {
                        toggleBtn.addEventListener("click", function () {
                            var boxes = targetGroup.querySelectorAll('input[type="checkbox"]');
                            var allChecked = true;
                            for (var k = 0; k < boxes.length; k++) {
                                if (!boxes[k].checked) {
                                    allChecked = false;
                                    break;
                                }
                            }
                            for (var m = 0; m < boxes.length; m++) {
                                boxes[m].checked = !allChecked;
                            }
                            updateCounters();
                        });
                    })(group);
                    meta.appendChild(toggleBtn);

                    groupHead.appendChild(meta);
                    group.appendChild(groupHead);

                    var card = document.createElement("div");
                    card.className = "fw-opt-card";

                    for (var j = 0; j < paneItems.length; j++) {
                        var item = paneItems[j];
                        if (!item.id) {
                            continue;
                        }

                        var textEl = item.getElementsByClassName("fw-txt")[0];
                        var labelText = textEl ? textEl.textContent.trim() : item.textContent.trim();
                        if (textEl && currentLang === "zh" && textEl.getAttribute("data-zh")) {
                            labelText = textEl.getAttribute("data-zh");
                        }
                        var shortKey = item.id.replace(/^fw-action-/, "");

                        var row = document.createElement("label");
                        row.className = "fw-opt-row";
                        row.htmlFor = item.id;
                        row.setAttribute("data-keywords", (item.getAttribute("data-keywords") || "") + " " + (textEl ? textEl.textContent.trim() : ""));

                        var checkbox = document.createElement("input");
                        checkbox.type = "checkbox";
                        checkbox.id = item.id;
                        checkbox.checked = true;
                        checkbox.addEventListener("change", updateCounters);

                        var switchEl = document.createElement("span");
                        switchEl.className = "fw-opt-switch";
                        switchEl.setAttribute("aria-hidden", "true");

                        var nameEl = document.createElement("span");
                        nameEl.className = "fw-opt-name";
                        nameEl.textContent = labelText;

                        var keyEl = document.createElement("code");
                        keyEl.className = "fw-opt-key";
                        keyEl.textContent = shortKey;

                        row.appendChild(checkbox);
                        row.appendChild(switchEl);
                        row.appendChild(nameEl);
                        row.appendChild(keyEl);
                        card.appendChild(row);
                    }

                    group.appendChild(card);
                    options.appendChild(group);
                }

                applySavedCheckboxState();
                updateCounters();
                filterOptions(document.getElementById("fw-opt-filter").value);
            })
            .catch(function (error) {
                console.error("[Form Workbench] Failed to build the options page:", error);
                showStatus(OT("Failed to load actions", "加载动作列表失败"), true);
            });
    }

    function bindButtons() {
        document.getElementById("save").addEventListener("click", saveOptions);

        document.getElementById("select-all").addEventListener("click", function () {
            var checkboxes = getCheckboxes();
            for (var i = 0; i < checkboxes.length; i++) {
                checkboxes[i].checked = true;
            }
            updateCounters();
        });

        document.getElementById("deselect-all").addEventListener("click", function () {
            var checkboxes = getCheckboxes();
            for (var i = 0; i < checkboxes.length; i++) {
                checkboxes[i].checked = false;
            }
            updateCounters();
        });

        var filter = document.getElementById("fw-opt-filter");
        if (filter) {
            filter.addEventListener("input", function () {
                filterOptions(filter.value);
            });
        }

        var envAdd = document.getElementById("fw-env-add");
        if (envAdd) {
            envAdd.addEventListener("click", function () {
                var list = document.getElementById("fw-env-rules-list");
                if (list) {
                    list.appendChild(createEnvRuleRow({ pattern: "", label: "", color: "#dc2626" }));
                }
            });
        }

        document.getElementById("fw-custom-add").addEventListener("click", function () {
            var list = document.getElementById("fw-custom-list");
            var row = createCustomRow({ name: "", code: "" });
            list.appendChild(row);
            var nameInput = row.querySelector(".fw-custom-name");
            if (nameInput) {
                nameInput.focus();
            }
        });
    }

    document.addEventListener("DOMContentLoaded", function () {
        bindButtons();
        storageGet(function (items) {
            savedSettings = items || {};
            savedLangSetting = savedSettings[LANG_KEY] || "auto";
            currentLang = resolveLang(savedLangSetting);
            applyOptionsLanguage();
            var langSelect = document.getElementById("fw-opt-lang");
            if (langSelect) {
                langSelect.value = savedLangSetting;
            }
            var themeSelect = document.getElementById("fw-opt-theme");
            if (themeSelect) {
                themeSelect.value = savedSettings[THEME_KEY] || "auto";
                applyThemeSetting(themeSelect.value);
                themeSelect.addEventListener("change", function () {
                    applyThemeSetting(themeSelect.value);
                });
            }
            var clickSelect = document.getElementById("fw-opt-click-mode");
            if (clickSelect) {
                clickSelect.value = savedSettings[CLICK_MODE_KEY] === "sidepanel" ? "sidepanel" : "dock";
            }
            renderEnvRules(savedSettings[ENV_RULES_KEY]);
            renderCustomCommands(savedSettings[CUSTOM_KEY]);
            generateOptionsPage();
        });
    });
})();
