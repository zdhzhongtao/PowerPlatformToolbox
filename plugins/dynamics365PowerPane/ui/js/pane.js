/**
 * Form Workbench for Dataverse - panel logic
 *
 * Runs in the page's MAIN world (injected on demand by the background worker
 * when the toolbar icon is clicked) so it can access Xrm and jQuery.
 */

(function ($) {
    "use strict";

    // jQuery 不可用时不提前锁死 __FORM_WORKBENCH_LOADED__，避免 jQuery.noConflict() 等场景下永久无法初始化
    if (typeof $ !== "function") {
        console.warn("[Form Workbench] jQuery is not available; skipping initialization.");
        return;
    }

    if (window.__FORM_WORKBENCH_LOADED__) {
        return;
    }

    // 确认 jQuery 可用后再标记已加载，供后台 / 内容脚本避免重复注入
    window.__FORM_WORKBENCH_LOADED__ = true;
    if (document.documentElement) {
        document.documentElement.setAttribute("data-fw-loaded", "1");
    }

    $(function () {
        var rootElement = document.getElementById("fw-root");
        var currentLang = (rootElement && rootElement.getAttribute("data-fw-lang") === "zh") ? "zh" : "en";

        function T(enText, zhText) {
            return currentLang === "zh" ? zhText : enText;
        }

        var ZH_EXACT = {
            "Entity details": "实体信息",
            "Logical name and type code of the current entity.": "当前实体的逻辑名称与类型码。",
            "Record ID": "记录 ID",
            "Primary key (GUID) of the current record.": "当前记录的主键（GUID）。",
            "Record URL": "记录链接",
            "Record Url": "记录链接",
            "Direct link to the current record.": "当前记录的直接链接。",
            "Open record by ID": "按 ID 打开记录",
            "Navigate to a record using its entity logical name and GUID.": "使用实体逻辑名和 GUID 跳转到记录。",
            "Record GUID": "记录 GUID",
            "Entity logical name": "实体逻辑名",
            "Entity logical name (optional)": "实体逻辑名（可选）",
            "Enter both the entity logical name and the record GUID.": "请输入实体逻辑名和记录 GUID。",
            "Could not build the record link.": "无法生成记录链接。",
            "User name": "用户名",
            "User ID": "用户 ID",
            "Roles": "角色",
            "Teams": "团队",
            "Signed-in user details (roles and teams could not be loaded).": "当前登录用户信息（角色和团队加载失败）。",
            "Signed-in user, roles and teams.": "当前登录用户、角色与团队。",
            "Current user": "当前用户",
            "Could not load user information.": "无法加载用户信息。",
            "All fields unlocked.": "已解锁全部字段。",
            "All fields, tabs and sections are now visible.": "已显示全部字段、选项卡和分区。",
            "Required level cleared on all fields.": "已清除全部字段的必填级别。",
            "Labels replaced with schema names.": "标签已替换为 Schema 名。",
            "Original labels restored.": "已恢复原始标签。",
            "Clipboard unavailable. Copy the text manually.": "剪贴板不可用，请手动复制文本。",
            "Click-to-copy enabled: click any field label to copy its schema name.": "点击复制已启用：点击任意字段标签即可复制其 Schema 名。",
            "Click-to-copy mode disabled.": "已关闭点击标签复制模式。",
            "Schema names appended in brackets.": "已为标签追加 [Schema 名]。",
            "Bracketed schema names removed.": "已移除括号中的 Schema 名。",
            "Ribbon refresh requested.": "已请求刷新命令栏。",
            "Form data refresh requested.": "已请求刷新表单数据。",
            "Choice values prefixed on all option sets, e.g. <b>#value#</b>.": "已为所有选项集添加数值前缀，例如 <b>#value#</b>。",
            "Choice value prefixes removed.": "已移除选项集数值前缀。",
            "No choice (option set) dropdowns found on this form.": "当前表单未找到选项集下拉框。",
            "Could not open the diagnostics page from here.": "无法从这里打开诊断页面。",
            "Could not open the mobile client from here.": "无法从这里打开移动客户端。",
            "Performance Center isn't available in this client.": "当前客户端不支持性能中心。",
            "Modified fields highlighted.": "已高亮已修改字段。",
            "Dirty field highlights cleared.": "已清除已修改字段高亮。",
            "No modified fields on this form.": "当前表单没有已修改的字段。",
            "All field notifications cleared.": "已清除所有字段通知。",
            "Open entity editor": "打开实体编辑器",
            "Opens the classic entity editor for the given entity (optional).": "打开指定实体的经典实体编辑器（可选）。",
            "Could not open the entity editor.": "无法打开实体编辑器。",
            "Lookup field is empty.": "查找字段为空。",
            "Peek field value": "查看字段值",
            "Read the value and control type of any field on the form.": "读取表单上任意字段的值与控件类型。",
            "Field logical name": "字段逻辑名",
            "Field not found, or its control type isn't supported.": "未找到该字段，或其控件类型不受支持。",
            "Could not read the field value.": "无法读取字段值。",
            "Find field on form": "在表单中查找字段",
            "Locate and focus a field by its logical name.": "按逻辑名定位并聚焦字段。",
            "Enter a field logical name.": "请输入字段逻辑名。",
            "Control was <b>hidden</b>, changed to visible.": "控件原为<b>隐藏</b>，已改为可见。",
            "Could not locate the field.": "无法定位该字段。",
            "Open create form": "打开新建表单",
            "Open a blank create form for an entity.": "为指定实体打开空白新建表单。",
            "Enter an entity logical name.": "请输入实体逻辑名。",
            "Could not build the create-form link.": "无法生成新建表单链接。",
            "Could not open the solutions page.": "无法打开解决方案页面。",
            "Can't reach the form context on this page.": "无法访问此页面的表单上下文。",
            "Open a record form first to use this action.": "请先打开一条记录表单再使用此操作。",
            "Clipboard access is unavailable. Copy the value manually: ": "剪贴板不可用，请手动复制：",
            "(None)": "（无）",
            "Copy": "复制",
            "Copied": "已复制",
            "Copy failed": "复制失败",
            "Entity Name": "实体名",
            "Entity Type Code": "实体类型码",
            "Record Id": "记录 ID",
            "Field Schema Name": "字段逻辑名",
            "Id": "ID",
            "Name": "名称",
            "Value": "值",
            "Selected Option Text": "选中选项文本",
            "Selected Option Value": "选中选项值"
        };

        var ZH_RULES = [
            [/^Something went wrong: ([\s\S]*)$/, "出错：$1"],
            [/^Copied <b>"([\s\S]*?)"<\/b> to clipboard\.$/, "已复制 <b>\"$1\"</b> 到剪贴板。"],
            [/^Highlighted (\d+) modified field\(s\)\.$/, "已高亮 $1 个已修改字段。"],
            [/^Control <b>([\s\S]*?)<\/b> has type ([\s\S]*?)\. Current values:$/, "控件 <b>$1</b> 的类型为 $2。当前值："],
            [/^Focused on <b>([\s\S]*?)<\/b>\. ([\s\S]*)$/, "已聚焦 <b>$1</b>。$2"],
            [/^Field <b>([\s\S]*?)<\/b> was not found\.$/, "未找到字段 <b>$1</b>。"]
        ];

        function translateMessage(text) {
            if (currentLang !== "zh" || text === null || text === undefined) {
                return text;
            }
            var value = String(text);
            if (Object.prototype.hasOwnProperty.call(ZH_EXACT, value)) {
                return ZH_EXACT[value];
            }
            for (var i = 0; i < ZH_RULES.length; i++) {
                var match = ZH_RULES[i][0].exec(value);
                if (match) {
                    return ZH_RULES[i][1].replace(/\$(\d)/g, function (all, n) {
                        return match[parseInt(n, 10)] || "";
                    });
                }
            }
            return value;
        }

        function applyStaticLanguage() {
            var root = document.getElementById("fw-root");
            if (!root) {
                return;
            }
            var nodes = root.querySelectorAll("[data-zh]");
            for (var i = 0; i < nodes.length; i++) {
                var el = nodes[i];
                if (!el.hasAttribute("data-en")) {
                    el.setAttribute("data-en", el.textContent);
                }
                el.textContent = currentLang === "zh" ? el.getAttribute("data-zh") : el.getAttribute("data-en");
            }
            var phNodes = root.querySelectorAll("[data-zh-placeholder]");
            for (var j = 0; j < phNodes.length; j++) {
                var ph = phNodes[j];
                if (!ph.hasAttribute("data-en-placeholder")) {
                    ph.setAttribute("data-en-placeholder", ph.getAttribute("placeholder") || "");
                }
                ph.setAttribute("placeholder", currentLang === "zh" ? ph.getAttribute("data-zh-placeholder") : ph.getAttribute("data-en-placeholder"));
            }
            var titleNodes = root.querySelectorAll("[data-zh-title]");
            for (var k = 0; k < titleNodes.length; k++) {
                var tn = titleNodes[k];
                if (!tn.hasAttribute("data-en-title")) {
                    tn.setAttribute("data-en-title", tn.getAttribute("title") || "");
                }
                var nextTitle = currentLang === "zh" ? tn.getAttribute("data-zh-title") : tn.getAttribute("data-en-title");
                tn.setAttribute("title", nextTitle);
                tn.setAttribute("aria-label", nextTitle);
            }
        }

        var FormWorkbench = {
            ApplicationType: {
                DynamicsCRM: "Dynamics CRM",
                Dynamics365: "Dynamics 365"
            },
            Constants: {
                SlideTime: 250,
                NotificationClassPrefix: "fw-toast-",
                NotificationTimer: null
            },
            UI: {
                ShowNotification: function (message, type, time) {
                    message = translateMessage(message);
                    window.clearTimeout(FormWorkbench.Constants.NotificationTimer);
                    time = time || 5500;
                    type = type || "info";
                    var className = FormWorkbench.Constants.NotificationClassPrefix + type;
                    var $notification = $("#fw-toast");
                    $notification.find("span").html(message);
                    $notification.attr("class", "");
                    $notification.addClass(className).fadeIn(FormWorkbench.Constants.SlideTime);
                    FormWorkbench.Constants.NotificationTimer = setTimeout(function () {
                        $notification.fadeOut(FormWorkbench.Constants.SlideTime);
                    }, time);
                },
                CloseAllPopups: function () {
                    $("#fw-popup, #fw-fetchxml-popup, #fw-allfields-popup, #fw-processes-popup, .fw-modal").fadeOut(FormWorkbench.Constants.SlideTime);
                    $("#fw-popup-bg").fadeOut(FormWorkbench.Constants.SlideTime);
                },
                ResolveTheme: function (setting) {
                    if (setting === "dark" || setting === "light") {
                        return setting;
                    }
                    try {
                        if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
                            return "dark";
                        }
                    } catch (e) { /* ignore */ }
                    return "light";
                },
                ApplyTheme: function (setting) {
                    var root = document.getElementById("fw-root");
                    if (!root) {
                        return;
                    }
                    var value = (setting === "dark" || setting === "light") ? setting : "auto";
                    root.setAttribute("data-fw-theme-setting", value);
                    root.setAttribute("data-fw-theme", FormWorkbench.UI.ResolveTheme(value));
                    var btn = document.getElementById("fw-theme-toggle");
                    if (btn) {
                        var label = value === "auto" ? T("Theme: Auto", "主题：自动")
                            : value === "dark" ? T("Theme: Dark", "主题：深色")
                                : T("Theme: Light", "主题：浅色");
                        btn.setAttribute("title", label + " — " + T("click to switch", "点击切换"));
                        btn.setAttribute("aria-label", label);
                        btn.setAttribute("data-theme-mode", value);
                    }
                },
                CycleTheme: function () {
                    var root = document.getElementById("fw-root");
                    if (!root) {
                        return;
                    }
                    var current = root.getAttribute("data-fw-theme-setting") || "auto";
                    var next = current === "auto" ? "dark" : current === "dark" ? "light" : "auto";
                    FormWorkbench.UI.ApplyTheme(next);
                    try {
                        document.dispatchEvent(new CustomEvent("form-workbench:set-setting", {
                            detail: { key: "fw-setting-theme", value: next }
                        }));
                    } catch (e) { /* ignore */ }
                    FormWorkbench.UI.ShowNotification(
                        next === "auto" ? T("Theme: Auto (follow system)", "主题：自动（跟随系统）")
                            : next === "dark" ? T("Theme: Dark", "主题：深色")
                                : T("Theme: Light", "主题：浅色"),
                        "info", 1800
                    );
                },
                ApplyEnvBadge: function (rules) {
                    var badge = document.getElementById("fw-env-badge");
                    if (!badge) {
                        return null;
                    }
                    var match = null;
                    try {
                        if (window.FWLib && rules) {
                            match = window.FWLib.matchEnvLabel(window.location.hostname, rules);
                        }
                    } catch (e) { match = null; }
                    if (match) {
                        badge.textContent = match.label;
                        badge.style.backgroundColor = match.color;
                        badge.style.borderColor = "rgba(255,255,255,0.25)";
                        badge.hidden = false;
                    } else {
                        badge.textContent = "";
                        badge.hidden = true;
                    }
                    return match;
                },
                ApplyVisibilityPreferences: function (prefs) {
                    var applyMap = function (map) {
                        if (!map || typeof map !== "object") {
                            return;
                        }
                        var keys = Object.keys(map);
                        for (var i = 0; i < keys.length; i++) {
                            var id = keys[i];
                            var el = document.getElementById(id);
                            if (el && el.classList && el.classList.contains("fw-item")) {
                                el.classList.toggle("fw-dim", map[id] === false);
                            }
                        }
                    };

                    if (prefs && typeof prefs === "object") {
                        applyMap(prefs);
                        return;
                    }

                    // 优先读取内容脚本从 chrome.storage 同步到 DOM 的配置
                    var paneEl = document.getElementById("fw-root");
                    if (paneEl && paneEl.getAttribute("data-fw-visibility")) {
                        try {
                            applyMap(JSON.parse(paneEl.getAttribute("data-fw-visibility")));
                        } catch (e) { /* 忽略损坏属性 */ }
                    }

                    // 若运行在可访问 chrome.storage 的上下文，直接兜底读取
                    try {
                        var extApi = (typeof browser !== "undefined" && browser.storage) ? browser : (typeof chrome !== "undefined" ? chrome : null);
                        if (extApi && extApi.storage) {
                            if (extApi.storage.sync) {
                                extApi.storage.sync.get(null, function (items) {
                                    if (extApi.runtime && extApi.runtime.lastError && extApi.storage.local) {
                                        extApi.storage.local.get(null, function (localItems) {
                                            applyMap(localItems);
                                        });
                                        return;
                                    }
                                    if (items && Object.keys(items).length > 0) {
                                        applyMap(items);
                                    } else if (extApi.storage.local) {
                                        extApi.storage.local.get(null, function (localItems) {
                                            applyMap(localItems);
                                        });
                                    }
                                });
                            } else if (extApi.storage.local) {
                                extApi.storage.local.get(null, function (localItems) {
                                    applyMap(localItems);
                                });
                            }
                        }
                    } catch (e) { /* 主世界无 chrome.storage，忽略 */ }
                },
                BuildInputPopup: function (header, description, parameters, callback, inlineTransition) {
                    inlineTransition = inlineTransition || false;
                    var popup = new FormWorkbench.UI.Popup();
                    for (var i = 0; i < parameters.length; i++) {
                        var p = parameters[i];
                        popup.AddParameter(p.label, p.name, p.defaultValue);
                    }
                    popup.Header = header;
                    popup.Description = description;
                    popup.InlineTransition = inlineTransition;
                    popup.RetreiveData(callback);
                },
                BuildOutputPopup: function (header, description, parameters, callback) {
                    var popup = new FormWorkbench.UI.Popup();
                    for (var i = 0; i < parameters.length; i++) {
                        var p = parameters[i];
                        popup.AddParameter(p.label, i, p.value);
                    }
                    popup.Header = header;
                    popup.Description = description;
                    popup.ShowData(callback);
                },
                Popup: function () {
                    this.Parameters = {};
                    this.Header = null;
                    this.Description = null;
                    this.InlineTransition = null;
                    this.Initialize = function () {
                        var $popup = $("#fw-popup");
                        $popup.find("h1").html(translateMessage(this.Header)).toggle(this.Header != null);
                        $popup.find("p").html(translateMessage(this.Description)).toggle(this.Description != null);
                        $popup.find("ul").empty();

                        $popup.off("keydown.formworkbench keyup.formworkbench").on("keydown.formworkbench", function (event) {
                            if (event.key === "Enter") {
                                var targetTag = event.target && event.target.tagName ? event.target.tagName.toLowerCase() : "";
                                if (targetTag === "button" || targetTag === "a" || targetTag === "textarea") {
                                    return;
                                }
                                event.preventDefault();
                                $("#fw-popup-ok").trigger("click");
                            } else if (event.key === "Escape") {
                                event.preventDefault();
                                FormWorkbench.UI.CloseAllPopups();
                            }
                        });
                        return $popup;
                    };
                    this.AddParameter = function (label, name, value) {
                        this.Parameters[name] = {
                            label: label,
                            value: (value === undefined) ? null : value
                        };
                    };
                    this.RetreiveData = function (callback) {
                        var $popup = this.Initialize();
                        $("#fw-popup-kicker").text(T("Input", "输入"));
                        $("#fw-popup-cancel").text(T("Cancel", "取消")).show();
                        $("#fw-popup-ok").text(T("OK", "确定"));
                        var $popupParameters = $popup.find("ul");
                        var keys = Object.keys(this.Parameters);

                        for (var i = 0; i < keys.length; i++) {
                            var key = keys[i];
                            var p = this.Parameters[key];
                            var defaultValue = (p.value === null || p.value === undefined) ? "" : String(p.value);
                            var $li = $("<li></li>");
                            $("<span class='fw-popup-input-text'></span>").text(translateMessage(p.label) + ":").appendTo($li);
                            $("<input type='text' />").attr("name", key).val(defaultValue).appendTo($li);
                            $popupParameters.append($li);
                        }

                        $popup.fadeIn(FormWorkbench.Constants.SlideTime);
                        $popup.find("input").first().focus();
                        var $popupBg = $("#fw-popup-bg");
                        $popupBg.fadeIn(FormWorkbench.Constants.SlideTime);
                        var transition = this.InlineTransition;
                        $("#fw-popup-ok").off("click.formworkbench").on("click.formworkbench",
                            {
                                $popupList: $popupParameters,
                                popupObj: this
                            }, function (event) {
                                if (transition !== true) {
                                    $popup.fadeOut(FormWorkbench.Constants.SlideTime);
                                    $popupBg.fadeOut(FormWorkbench.Constants.SlideTime);
                                }

                                var popupObj = event.data.popupObj;
                                var params = popupObj.Parameters;
                                var $popupList = event.data.$popupList;
                                var paramKeys = Object.keys(params);

                                for (var j = 0; j < paramKeys.length; j++) {
                                    var k = paramKeys[j];
                                    var param = params[k];
                                    param.value = $popupList.find("input").filter(function () {
                                        return $(this).attr("name") === k;
                                    }).val();
                                }
                                try {
                                    callback(popupObj);
                                } catch (err) {
                                    FormWorkbench.UI.CloseAllPopups();
                                    FormWorkbench.UI.ShowNotification(
                                        "Something went wrong: " + FormWorkbench.Utils.EscapeHtml(err && err.message ? err.message : String(err)),
                                        "error"
                                    );
                                }
                            });
                    };
                    this.ShowData = function () {
                        var $popup = this.Initialize();
                        $("#fw-popup-kicker").text(T("Details", "详情"));
                        $("#fw-popup-cancel").hide();
                        $("#fw-popup-ok").text(T("Close", "关闭"));
                        var $popupParameters = $popup.find("ul");
                        var currentXrm = FormWorkbench.TargetFrame.GetXrm();
                        var clientUrl = "";
                        try {
                            if (currentXrm && currentXrm.Page && currentXrm.Page.context && currentXrm.Page.context.getClientUrl) {
                                clientUrl = currentXrm.Page.context.getClientUrl();
                            } else if (currentXrm && currentXrm.Utility && currentXrm.Utility.getGlobalContext) {
                                clientUrl = currentXrm.Utility.getGlobalContext().getClientUrl();
                            }
                        } catch (e) { /* 忽略 */ }
                        var appId = "";
                        try {
                            appId = new URLSearchParams(window.location.search).get("appid") || "";
                        } catch (e) { /* 忽略 */ }

                        var items = [];
                        if (Array.isArray(this.Parameters)) {
                            for (var a = 0; a < this.Parameters.length; a++) {
                                items.push({ key: String(a), param: this.Parameters[a] });
                            }
                        } else {
                            var keys = Object.keys(this.Parameters);
                            for (var k = 0; k < keys.length; k++) {
                                items.push({ key: keys[k], param: this.Parameters[keys[k]] });
                            }
                        }

                        var copyIconSvg = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="9" y="9" width="11" height="11" rx="2"></rect><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"></path></svg>';

                        for (var i = 0; i < items.length; i++) {
                            var key = items[i].key;
                            var p = items[i].param;
                            if (!p) {
                                continue;
                            }
                            var $li = $("<li></li>");
                            $("<span class='fw-popup-input-text'></span>").text(translateMessage(p.label) + ":").appendTo($li);

                            if (Array.isArray(p.value)) {
                                if (p.value.length === 0) {
                                    $("<span class='fw-empty-list'></span>").text(T("(None)", "（无）")).appendTo($li);
                                } else {
                                    var $subList = $("<ul class='fw-sublist'></ul>");
                                    for (var j = 0; j < p.value.length; j++) {
                                        var item = p.value[j];
                                        if (!item) {
                                            continue;
                                        }
                                        var $subLi = $("<li></li>");
                                        var recordUrl = clientUrl
                                            + "/main.aspx?etn=" + encodeURIComponent(item.entityType || "")
                                            + "&id=" + encodeURIComponent(item.id || "")
                                            + "&pagetype=entityrecord"
                                            + (appId ? "&appid=" + encodeURIComponent(appId) : "");
                                        var $link = $("<a href='#' class='fw-record-link'></a>").text(item.name || item.id || "");
                                        (function (targetUrl) {
                                            $link.on("click", function (ev) {
                                                ev.preventDefault();
                                                window.open(targetUrl, "_blank", "noopener,noreferrer");
                                            });
                                        })(recordUrl);
                                        $subLi.append($link);
                                        $subList.append($subLi);
                                    }
                                    $li.append($subList);
                                }
                            } else {
                                var displayVal = (p.value === null || p.value === undefined) ? "" : String(p.value);
                                var $row = $("<div class='fw-output-row'></div>");
                                var $input = $("<input type='text' readonly />").attr("name", key).val(displayVal);
                                $input.appendTo($row);
                                var $btn = $("<button type='button' class='fw-copy fw-copy-btn'></button>")
                                    .html(copyIconSvg + "<span>" + FormWorkbench.Utils.EscapeHtml(T("Copy", "复制")) + "</span>");
                                $btn.appendTo($row);
                                $li.append($row);
                            }

                            $popupParameters.append($li);
                        }

                        $popup.fadeIn(FormWorkbench.Constants.SlideTime);
                        // Keep long URLs scrolled to the start instead of clipping the left side.
                        $popup.find("input").each(function () {
                            this.scrollLeft = 0;
                            try { this.setSelectionRange(0, 0); } catch (e) { /* ignore */ }
                        });
                        $("#fw-popup-ok").focus();
                        var $popupBg = $("#fw-popup-bg");
                        $popupBg.fadeIn(FormWorkbench.Constants.SlideTime);

                        $("#fw-popup-ok").off("click.formworkbench").on("click.formworkbench", function () {
                            $popup.fadeOut(FormWorkbench.Constants.SlideTime);
                            $popupBg.fadeOut(FormWorkbench.Constants.SlideTime);
                        });
                    };
                }
            },
            Utils: {
                EscapeHtml: function (str) {
                    return String(str == null ? "" : str).replace(/[&<>"']/g, function (c) {
                        return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c];
                    });
                },
                EscapeXml: function (str) {
                    return String(str == null ? "" : str)
                        .replace(/&/g, "&amp;")
                        .replace(/</g, "&lt;")
                        .replace(/>/g, "&gt;")
                        .replace(/"/g, "&quot;")
                        .replace(/'/g, "&apos;");
                },
                CopyText: function (text, fallbackLabel, onSuccess, onFailure) {
                    var value = String(text == null ? "" : text);
                    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
                        navigator.clipboard.writeText(value).then(
                            function () { if (onSuccess) onSuccess(); },
                            function () { FormWorkbench.Utils.CopyTextFallback(value, fallbackLabel, onSuccess, onFailure); }
                        );
                        return;
                    }
                    FormWorkbench.Utils.CopyTextFallback(value, fallbackLabel, onSuccess, onFailure);
                },
                CopyTextFallback: function (value, fallbackLabel, onSuccess, onFailure) {
                    var tempTextArea = document.createElement("textarea");
                    tempTextArea.style.position = "fixed";
                    tempTextArea.style.top = "-9999px";
                    tempTextArea.style.left = "-9999px";
                    tempTextArea.style.width = "2em";
                    tempTextArea.style.height = "2em";
                    tempTextArea.style.padding = "0px";
                    tempTextArea.style.border = "none";
                    tempTextArea.style.outline = "none";
                    tempTextArea.style.boxShadow = "none";
                    tempTextArea.style.background = "transparent";
                    tempTextArea.value = value;
                    document.body.appendChild(tempTextArea);
                    tempTextArea.focus();
                    tempTextArea.select();
                    var copied = false;
                    try {
                        copied = document.execCommand("copy");
                    } catch (err) {
                        copied = false;
                    }
                    tempTextArea.remove();

                    if (copied) {
                        if (onSuccess) onSuccess();
                    } else if (fallbackLabel) {
                        window.prompt("Clipboard access is unavailable. Copy the value manually: " + fallbackLabel, value);
                        if (onFailure) onFailure();
                    } else if (onFailure) {
                        onFailure();
                    }
                },
                PrettifyXmlFallback: function (sourceXml) {
                    var reg = /(>)(<)(\/*)/g;
                    var xml = String(sourceXml || "").replace(reg, "$1\n$2$3");
                    var lines = xml.split("\n");
                    var pad = 0;
                    var out = [];
                    for (var i = 0; i < lines.length; i++) {
                        var line = lines[i].trim();
                        if (!line) {
                            continue;
                        }
                        var indent = 0;
                        if (/^<\/\w/.test(line)) {
                            if (pad > 0) pad -= 1;
                        } else if (/^<\w[^>]*[^/]>.*<\/\w[^>]*>$/.test(line)) {
                            indent = 0;
                        } else if (/^<\w([^>]*[^/])?>/.test(line)) {
                            indent = 1;
                        }
                        out.push(new Array(pad + 1).join("  ") + line);
                        pad += indent;
                    }
                    return out.join("\n");
                },
                PrettifyXml: function (sourceXml) {
                    try {
                        var xmlDoc = new DOMParser().parseFromString(sourceXml, "application/xml");
                        if (!xmlDoc || xmlDoc.getElementsByTagName("parsererror").length > 0) {
                            return FormWorkbench.Utils.PrettifyXmlFallback(sourceXml);
                        }
                        if (typeof XSLTProcessor === "undefined") {
                            return FormWorkbench.Utils.PrettifyXmlFallback(sourceXml);
                        }
                        var xsltDoc = new DOMParser().parseFromString([
                            '<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">',
                            '  <xsl:strip-space elements="*"/>',
                            '  <xsl:template match="para[content-style][not(text())]">',
                            '    <xsl:value-of select="normalize-space(.)"/>',
                            '  </xsl:template>',
                            '  <xsl:template match="node()|@*">',
                            '    <xsl:copy><xsl:apply-templates select="node()|@*"/></xsl:copy>',
                            '  </xsl:template>',
                            '  <xsl:output indent="yes"/>',
                            '</xsl:stylesheet>'
                        ].join("\n"), "application/xml");

                        var xsltProcessor = new XSLTProcessor();
                        xsltProcessor.importStylesheet(xsltDoc);
                        var resultDoc = xsltProcessor.transformToDocument(xmlDoc);
                        if (!resultDoc) {
                            return FormWorkbench.Utils.PrettifyXmlFallback(sourceXml);
                        }
                        return new XMLSerializer().serializeToString(resultDoc);
                    } catch (e) {
                        return FormWorkbench.Utils.PrettifyXmlFallback(sourceXml);
                    }
                }
            },
            WebApi: {
                _cache: {},
                _versions: ["v9.2", "v9.1", "v9.0", "v8.2", "v8.1", "v8.0"],
                _headers: {
                    "Accept": "application/json",
                    "OData-MaxVersion": "4.0",
                    "OData-Version": "4.0"
                },
                _clientUrl: function () {
                    try {
                        var x = window.Xrm;
                        if (x && x.Page && x.Page.context && x.Page.context.getClientUrl) {
                            return x.Page.context.getClientUrl();
                        }
                        if (x && x.Utility && x.Utility.getGlobalContext) {
                            return x.Utility.getGlobalContext().getClientUrl();
                        }
                    } catch (e) { /* ignore */ }
                    return window.location.origin;
                },
                resolveBase: function (clientUrl) {
                    var api = FormWorkbench.WebApi;
                    var key = String(clientUrl || api._clientUrl() || window.location.origin);
                    if (api._cache[key]) {
                        return api._cache[key];
                    }
                    var chain = Promise.reject(new Error("start"));
                    api._versions.forEach(function (version) {
                        chain = chain.catch(function () {
                            var base = key + "/api/data/" + version;
                            return fetch(base + "/WhoAmI", {
                                method: "GET",
                                headers: api._headers,
                                credentials: "same-origin"
                            }).then(function (resp) {
                                if (resp.ok) {
                                    return base;
                                }
                                throw new Error("HTTP " + resp.status);
                            });
                        });
                    });
                    var settled = chain.catch(function () {
                        return key + "/api/data/" + api._versions[0];
                    });
                    api._cache[key] = settled;
                    return settled;
                },
                request: function (url, options) {
                    var api = FormWorkbench.WebApi;
                    var opts = options || {};
                    var headers = {};
                    Object.keys(api._headers).forEach(function (k) { headers[k] = api._headers[k]; });
                    if (opts.annotations) {
                        headers["Prefer"] = 'odata.include-annotations="*"';
                    }
                    if (opts.headers) {
                        Object.keys(opts.headers).forEach(function (k) { headers[k] = opts.headers[k]; });
                    }
                    return fetch(url, {
                        method: opts.method || "GET",
                        headers: headers,
                        credentials: "same-origin",
                        body: opts.body
                    }).then(function (resp) {
                        return resp.text().then(function (text) {
                            if (!resp.ok) {
                                var msg = "HTTP " + resp.status;
                                try {
                                    var parsed = JSON.parse(text);
                                    if (parsed && parsed.error && parsed.error.message) {
                                        msg = parsed.error.message;
                                    }
                                } catch (e) { /* ignore */ }
                                throw new Error(msg);
                            }
                            if (!text) {
                                return null;
                            }
                            try {
                                return JSON.parse(text);
                            } catch (e) {
                                return text;
                            }
                        });
                    });
                },
                fetchJson: function (path, options) {
                    var api = FormWorkbench.WebApi;
                    return api.resolveBase().then(function (base) {
                        return api.request(base + "/" + path, options);
                    });
                },
                requestRaw: function (url, options) {
                    var api = FormWorkbench.WebApi;
                    var opts = options || {};
                    var headers = {};
                    Object.keys(api._headers).forEach(function (k) { headers[k] = api._headers[k]; });
                    if (opts.annotations) {
                        headers["Prefer"] = 'odata.include-annotations="*"';
                    }
                    if (opts.callerId) {
                        headers["MSCRMCallerID"] = opts.callerId;
                    }
                    if (opts.headers) {
                        Object.keys(opts.headers).forEach(function (k) { headers[k] = opts.headers[k]; });
                    }
                    var started = Date.now();
                    return fetch(url, {
                        method: opts.method || "GET",
                        headers: headers,
                        credentials: "same-origin",
                        body: opts.body
                    }).then(function (resp) {
                        return resp.text().then(function (text) {
                            return {
                                ok: resp.ok,
                                status: resp.status,
                                statusText: resp.statusText,
                                text: text,
                                ms: Date.now() - started,
                                headers: resp.headers
                            };
                        });
                    });
                }
            },
            Cloud: {
                Detect: function (urlOrHost) {
                    if (window.FWLib && window.FWLib.detectCloud) {
                        return window.FWLib.detectCloud(urlOrHost);
                    }
                    return { cloud: "On-Premises", cloudKey: "op", isOnline: false, makerUrl: "", adminUrl: "", flowUrl: "", portalUrl: "" };
                }
            },
            RegisterjQueryExtensions: function () {
                $.fn.bindFirst = function (name, fn) {
                    this.on(name, fn);
                    var eventName = name.split(".")[0];
                    this.each(function () {
                        var events = $._data ? $._data(this, "events") : null;
                        var handlers = events ? events[eventName] : null;
                        if (!handlers || !handlers.length) {
                            return;
                        }
                        var handler = handlers.pop();
                        if (!handler) {
                            return;
                        }
                        handlers.splice(0, 0, handler);
                    });
                    return this;
                };
            },
            TargetFrame: {
                /**
                 * CRM 传统界面的表单在 iframe 里，业务代码依赖 Content.$ 操作表单 DOM。
                 * 少数页面(或内嵌 iframe)没有挂 jQuery，这里补一个基于顶层 jQuery 的适配函数，
                 * 让选择器仍然作用于目标文档，行为保持不变。
                 */
                EnsureJQuery: function (targetWindow) {
                    if (!targetWindow) {
                        return targetWindow;
                    }
                    try {
                        if (typeof targetWindow.$ === "function") {
                            return targetWindow;
                        }
                        if (typeof targetWindow.jQuery === "function") {
                            targetWindow.$ = targetWindow.jQuery;
                            return targetWindow;
                        }
                        if (typeof $ === "function") {
                            targetWindow.$ = function (selector, context) {
                                return $(selector, context || targetWindow.document);
                            };
                        }
                    } catch (e) {
                        // 跨域 iframe 无法访问其属性，返回 null 交由调用方提示
                        return null;
                    }
                    return targetWindow;
                },
                GetApplicationType: function () {
                    var mainBody = document.querySelectorAll("body[scroll=no]");
                    var topBar = document.querySelector("div[data-id=topBar]");

                    if (mainBody && mainBody.length > 0) {
                        return FormWorkbench.ApplicationType.DynamicsCRM;
                    } else if (topBar) {
                        return FormWorkbench.ApplicationType.Dynamics365;
                    } else {
                        return null;
                    }
                },
                GetContent: function () {
                    try {
                        var applicationType = FormWorkbench.TargetFrame.GetApplicationType();
                        if (applicationType === FormWorkbench.ApplicationType.DynamicsCRM) {
                            var formFrame = $("iframe").filter(function () {
                                return $(this).css("visibility") === "visible";
                            })[0];
                            if (!formFrame || !formFrame.contentWindow) {
                                return null;
                            }
                            return FormWorkbench.TargetFrame.EnsureJQuery(formFrame.contentWindow);
                        } else if (applicationType === FormWorkbench.ApplicationType.Dynamics365) {
                            return FormWorkbench.TargetFrame.EnsureJQuery(window);
                        } else {
                            return null;
                        }
                    } catch (e) {
                        FormWorkbench.Errors.ExecutionError(e);
                        return null;
                    }
                },
                GetXrm: function () {
                    try {
                        var content = this.GetContent();
                        if (content && content.Xrm) {
                            return content.Xrm;
                        }
                        return typeof window.Xrm !== "undefined" ? window.Xrm : null;
                    } catch (e) {
                        FormWorkbench.Errors.ExecutionError(e);
                        return null;
                    }
                }
            },
            Errors: {
                ExecutionError: function (e) {
                    console.error("[Form Workbench] Could not access the CRM context.", e);
                    FormWorkbench.UI.ShowNotification("Can't reach the form context on this page.", "warning");
                },
                WrongPageWarning: function () {
                    FormWorkbench.UI.ShowNotification("Open a record form first to use this action.", "warning");
                }
            },
            RegisterEvents: function () {
                var Content, Xrm;

                var _getClientUrl = function () {
                    if (Xrm && Xrm.Page && Xrm.Page.context && Xrm.Page.context.getClientUrl) {
                        return Xrm.Page.context.getClientUrl();
                    }
                    if (Xrm && Xrm.Utility && Xrm.Utility.getGlobalContext) {
                        return Xrm.Utility.getGlobalContext().getClientUrl();
                    }
                    if (Content && Content.Xrm && Content.Xrm.Page && Content.Xrm.Page.context) {
                        return Content.Xrm.Page.context.getClientUrl();
                    }
                    return window.location.origin;
                };

                var _getObjectTypeCode = function () {
                    // The `etc` query string parameter is not available in UCI, so only show this
                    // if it's available.
                    var entityName = Xrm.Page.data.entity.getEntityName();
                    var queryParams = (Xrm.Page.context && typeof Xrm.Page.context.getQueryStringParameters === "function")
                        ? (Xrm.Page.context.getQueryStringParameters() || {})
                        : {};
                    var objectTypeCode = queryParams.etc;
                    if (!objectTypeCode) {
                        // UCI - try getting the object type code using the internal API
                        try {
                            objectTypeCode = Xrm.Internal.getEntityCode(entityName);
                        } catch (e) {
                            /* do nothing */
                        }
                    }
                    return objectTypeCode;
                };

                var _getAttributeContainer = function (attributeLogicalName) {
                    if (!Content || !Content.$) {
                        return $();
                    }
                    var $container = Content.$("#" + attributeLogicalName);
                    if (!$container.length) {
                        $container = Content.$('[data-id="' + attributeLogicalName + '-FieldSectionItemContainer"]');
                    }
                    if (!$container.length) {
                        $container = Content.$('[data-id="' + attributeLogicalName + '"]');
                    }
                    if (!$container.length) {
                        $container = Content.$('[data-id="' + attributeLogicalName + '.fieldControl-pcf-container-id"]');
                    }
                    return $container;
                };

                var _getLabelElement = function (attributeLogicalName) {
                    if (!Content || !Content.$) {
                        return null;
                    }
                    var $label = Content.$("#" + attributeLogicalName + "_c");
                    if (!$label.length) {
                        $label = Content.$('[data-id="' + attributeLogicalName + '-FieldSectionItemContainer"] label');
                    }
                    if (!$label.length) {
                        // Try to get the label for UCI
                        $label = Content.$("label", '[data-id="' + attributeLogicalName + '"]');
                    }
                    return $label.length ? Content.$($label[0]) : null;
                };

                var _getSelectElement = function (attributeLogicalName) {
                    if (!Content || !Content.$) {
                        return $();
                    }
                    var $select = Content.$('select.ms-crm-SelectBox[attrname="' + attributeLogicalName + '"]');
                    if (!$select.length) {
                        // Try to get the dropdown for UCI
                        $select = Content.$("select", '[data-id="' + attributeLogicalName + '"]');
                    }
                    return $select;
                };

                $(".fw-item").bindFirst("click", function () {
                    Content = FormWorkbench.TargetFrame.GetContent();
                    Xrm = FormWorkbench.TargetFrame.GetXrm();
                });

                var updateContextPill = function () {
                    var pill = document.getElementById("fw-context-pill");
                    if (pill) {
                        var label = "";
                        try {
                            var currentXrm = FormWorkbench.TargetFrame.GetXrm();
                            var entityName = "";
                            if (currentXrm && currentXrm.Page && currentXrm.Page.data && currentXrm.Page.data.entity && currentXrm.Page.data.entity.getEntityName) {
                                entityName = currentXrm.Page.data.entity.getEntityName() || "";
                            }
                            var pageType = "";
                            try {
                                if (currentXrm && currentXrm.Page && currentXrm.Page.ui && typeof currentXrm.Page.ui.getFormType === "function") {
                                    var ft = currentXrm.Page.ui.getFormType();
                                    pageType = (ft === undefined || ft === null) ? "" : " · Form";
                                }
                            } catch (e) { /* ignore */ }
                            var urlPage = "";
                            try {
                                urlPage = new URLSearchParams(window.location.search).get("pagetype") || "";
                            } catch (e) { /* ignore */ }
                            if (!pageType && /entitylist/i.test(urlPage)) {
                                pageType = " · View";
                            }
                            label = entityName ? (entityName + pageType) : "";
                            if (!label && currentXrm && currentXrm.Utility && currentXrm.Utility.getGlobalContext) {
                                var gs = currentXrm.Utility.getGlobalContext().organizationSettings;
                                label = (gs && gs.uniqueName) || "";
                            }
                        } catch (e) { /* ignore */ }
                        if (label) {
                            pill.textContent = label;
                            pill.hidden = false;
                        } else {
                            pill.textContent = "";
                            pill.hidden = true;
                        }
                    }
                    // Page type for action emphasis: form actions require a form context.
                    var isFormPage = false;
                    try {
                        var cx = FormWorkbench.TargetFrame.GetXrm();
                        isFormPage = !!(cx && cx.Page && cx.Page.data && cx.Page.data.entity && cx.Page.data.entity.getEntityName && cx.Page.data.entity.getEntityName());
                    } catch (e) { isFormPage = false; }
                    var root = document.getElementById("fw-root");
                    if (root) {
                        root.setAttribute("data-fw-page-type", isFormPage ? "form" : "other");
                        var formOnly = ["fw-action-enable-all-fields", "fw-action-show-all-fields", "fw-action-disable-field-requirement",
                            "fw-action-god-mode", "fw-action-schema-names-as-desc", "fw-action-schema-names-in-brackets",
                            "fw-action-show-optionset-values", "fw-action-optionset-viewer", "fw-action-smart-fill",
                            "fw-action-show-dirty-fields", "fw-action-toggle-tabs", "fw-action-clone-record", "fw-action-refresh-form",
                            "fw-action-form-events", "fw-action-find-field-in-form", "fw-action-refresh-no-save",
                            "fw-action-record-diff"];
                        formOnly.forEach(function (id) {
                            var el = document.getElementById(id);
                            if (el) {
                                el.classList.toggle("fw-dim-page", !isFormPage);
                            }
                        });
                        try {
                            var clientUrl = "";
                            var cx2 = FormWorkbench.TargetFrame.GetXrm();
                            if (cx2 && cx2.Utility && cx2.Utility.getGlobalContext) { clientUrl = cx2.Utility.getGlobalContext().getClientUrl(); }
                            var cloud = FormWorkbench.Cloud.Detect(clientUrl || window.location.hostname);
                            ["fw-action-open-form-editor", "fw-action-cloud-portal"].forEach(function (id) {
                                var el = document.getElementById(id);
                                if (el) { el.classList.toggle("fw-dim-page", !cloud.isOnline); }
                            });
                        } catch (e2) { /* ignore */ }
                    }
                };

                var filterWorkbenchItems = function (rawQuery) {
                    var query = String(rawQuery || "").trim().toLowerCase();
                    $(".fw-scroller").toggleClass("fw-filtering", query.length > 0);
                    $(".fw-section").each(function () {
                        var $section = $(this);
                        var matches = 0;
                        $section.find(".fw-item").each(function () {
                            var $item = $(this);
                            var haystack = ($item.text() + " " + ($item.attr("data-keywords") || "")).toLowerCase();
                            var hit = !query || haystack.indexOf(query) > -1;
                            $item.toggleClass("fw-filtered", !hit);
                            if (hit) {
                                matches++;
                            }
                        });
                        $section.toggleClass("fw-section-empty", matches === 0);
                    });
                    $("#fw-no-results").toggle(query.length > 0 && $(".fw-item:not(.fw-filtered)").length === 0);
                };

                var activeItemIndex = -1;

                var getNavigableItems = function () {
                    return $(".fw-item:not(.fw-filtered):not(.fw-dim)");
                };

                var setActiveItem = function (index) {
                    var $items = getNavigableItems();
                    $(".fw-item").removeClass("fw-active");
                    if (!$items.length) {
                        activeItemIndex = -1;
                        return;
                    }
                    activeItemIndex = (index + $items.length) % $items.length;
                    $items.eq(activeItemIndex).addClass("fw-active");
                    var el = $items.get(activeItemIndex);
                    if (el && el.scrollIntoView) {
                        try { el.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch (err) { /* ignore */ }
                    }
                };

                var closeWorkbenchDock = function () {
                    $(".fw-dock").stop(true, true).slideUp(FormWorkbench.Constants.SlideTime);
                    $("#fw-search").val("");
                    activeItemIndex = -1;
                    $(".fw-item").removeClass("fw-active");
                    filterWorkbenchItems("");
                };

                // Hide the pane immediately if it is open and the user clicked outside.
                $(document).on("click.formworkbench-outside", function () {
                    if ($(".fw-dock").is(":visible")) {
                        closeWorkbenchDock();
                    }
                });

                // Note: do not auto-close the dock on window blur. Clicking the
                // browser toolbar icon blurs the page; closing there raced with
                // the toolbar toggle and made the dock flash open then vanish.

                $(".fw-dock").click(function (e) {
                    e.stopPropagation();
                });

                $("#fw-open-options").on("click", function (e) {
                    e.stopPropagation();
                    try {
                        document.dispatchEvent(new Event("form-workbench:open-options"));
                    } catch (err) { /* ignore */ }
                });

                $("#fw-close").on("click", function (e) {
                    e.stopPropagation();
                    closeWorkbenchDock();
                });

                $("#fw-search").on("input", function () {
                    activeItemIndex = -1;
                    $(".fw-item").removeClass("fw-active");
                    filterWorkbenchItems(this.value);
                    if (String(this.value || "").trim().length > 0) {
                        setActiveItem(0);
                    }
                }).on("keydown", function (e) {
                    if (e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                        var $items = getNavigableItems();
                        var $target = activeItemIndex > -1 ? $items.eq(activeItemIndex) : $items.first();
                        if ($target.length) {
                            $target.trigger("click");
                        }
                    } else if (e.key === "ArrowDown") {
                        e.preventDefault();
                        setActiveItem(activeItemIndex + 1);
                    } else if (e.key === "ArrowUp") {
                        e.preventDefault();
                        setActiveItem(activeItemIndex - 1);
                    } else if (e.key === "Escape") {
                        e.stopPropagation();
                        closeWorkbenchDock();
                    }
                });

                // 点击遮罩层或按 Escape 关闭所有弹窗与面板
                $("#fw-popup-bg").on("click.formworkbench", function () {
                    FormWorkbench.UI.CloseAllPopups();
                });

                $(document).on("keydown.formworkbench", function (event) {
                    if (event.key === "Escape") {
                        FormWorkbench.UI.CloseAllPopups();
                        closeWorkbenchDock();
                    }
                });

                document.addEventListener("form-workbench:dock-opened", function () {
                    try {
                        Content = FormWorkbench.TargetFrame.GetContent();
                        Xrm = FormWorkbench.TargetFrame.GetXrm();
                    } catch (e) { /* ignore */ }
                    applySettingsAttributes();
                    updateContextPill();
                });

                document.addEventListener("form-workbench:visibility", function (ev) {
                    if (ev && ev.detail) {
                        FormWorkbench.UI.ApplyVisibilityPreferences(ev.detail);
                    }
                });

                document.addEventListener("form-workbench:settings-updated", function () {
                    var el = document.getElementById("fw-root");
                    if (!el) {
                        return;
                    }
                    currentLang = el.getAttribute("data-fw-lang") === "zh" ? "zh" : "en";
                    applyStaticLanguage();
                    FormWorkbench.UI.ApplyVisibilityPreferences();
                    renderCustomCommands();
                    applySettingsAttributes();
                    updateWorkingSolutionPill();
                });

                var applySettingsAttributes = function () {
                    var el = document.getElementById("fw-root");
                    if (!el) {
                        return;
                    }
                    FormWorkbench.UI.ApplyTheme(el.getAttribute("data-fw-theme-pref") || "auto");
                    var envRules = null;
                    try { envRules = JSON.parse(el.getAttribute("data-fw-env-rules") || "[]"); } catch (e) { envRules = []; }
                    FormWorkbench.UI.ApplyEnvBadge(envRules);
                };

                $("#fw-theme-toggle").on("click", function (e) {
                    e.stopPropagation();
                    FormWorkbench.UI.CycleTheme();
                });

                try {
                    if (window.matchMedia) {
                        var mq = window.matchMedia("(prefers-color-scheme: dark)");
                        var onScheme = function () {
                            var root = document.getElementById("fw-root");
                            if (root && (root.getAttribute("data-fw-theme-setting") || "auto") === "auto") {
                                FormWorkbench.UI.ApplyTheme("auto");
                            }
                        };
                        if (mq.addEventListener) { mq.addEventListener("change", onScheme); }
                        else if (mq.addListener) { mq.addListener(onScheme); }
                    }
                } catch (e) { /* ignore */ }

                applySettingsAttributes();
                updateContextPill();

                $("#fw-action-entity-name").click(function () {
                    try {
                        var entityName = Xrm.Page.data.entity.getEntityName();
                        var values = [
                            {
                                label: "Entity Name",
                                value: entityName
                            }
                        ];

                        var objectTypeCode = _getObjectTypeCode();
                        if (objectTypeCode) {
                            values.push({
                                label: "Entity Type Code",
                                value: objectTypeCode
                            });
                        }

                        FormWorkbench.UI.BuildOutputPopup(
                            "Entity details",
                            "Logical name and type code of the current entity.",
                            values
                        );
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-record-id").click(function () {
                    try {
                        FormWorkbench.UI.BuildOutputPopup(
                            "Record ID",
                            "Primary key (GUID) of the current record.",
                            [{
                                label: "Record GUID",
                                value: Xrm.Page.data.entity.getId()
                            }]
                        );
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-record-url").click(function () {
                    try {
                        var appId = getAppIdFromUrl();
                        var params = [_getClientUrl() + "/main.aspx"];
                        params.push("?etn=" + encodeURIComponent(Xrm.Page.data.entity.getEntityName()));
                        params.push("&id=" + encodeURIComponent(Xrm.Page.data.entity.getId()));
                        params.push("&pagetype=entityrecord");
                        if (appId) {
                            params.push("&appid=" + encodeURIComponent(appId));
                        }

                        FormWorkbench.UI.BuildOutputPopup(
                            "Record URL",
                            "Direct link to the current record.",
                            [{
                                label: "Record URL",
                                value: params.join("")
                            }]
                        );
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-record-properties").click(function () {
                    try {
                        var id = Xrm.Page.data.entity.getId();
                        var etc = _getObjectTypeCode();

                        if (Content && Content.Mscrm && Content.Mscrm.RibbonActions && Content.Mscrm.RibbonActions.openFormProperties) {
                            Content.Mscrm.RibbonActions.openFormProperties(id, etc);
                        } else {
                            var recordPropertiesUrl = _getClientUrl() + "/_forms/properties/properties.aspx?dType=1&id=" + encodeURIComponent(id) + "&objTypeCode=" + encodeURIComponent(etc);
                            var options = {
                                width: 420,
                                height: 505
                            };

                            if (Xrm.Internal && Xrm.Internal.getAllowLegacyDialogsEmbedding && Xrm.Internal.getAllowLegacyDialogsEmbedding()) {
                                Xrm.Internal.openLegacyWebDialog(recordPropertiesUrl, options);
                            } else if (Xrm.Navigation && Xrm.Navigation.openUrl) {
                                Xrm.Navigation.openUrl(recordPropertiesUrl, options);
                            } else {
                                window.open(recordPropertiesUrl, "_blank", "noopener,noreferrer");
                            }
                        }
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-go-to-record").click(function () {
                    try {
                        FormWorkbench.UI.BuildInputPopup(
                            "Open record by ID",
                            "Navigate to a record using its entity logical name and GUID.",
                            [
                                {
                                    label: "Entity logical name",
                                    name: "entityname"
                                },
                                {
                                    label: "Record GUID",
                                    name: "recordid"
                                }
                            ],
                            function (popupObj) {
                                try {
                                    var params = popupObj.Parameters;
                                    if (params.entityname.value && params.recordid.value) {
                                        var appId = getAppIdFromUrl();
                                        var linkProps = [_getClientUrl() + "/main.aspx"];
                                        linkProps.push("?etn=" + encodeURIComponent(params.entityname.value.trim().toLowerCase()));
                                        linkProps.push("&id=" + encodeURIComponent(params.recordid.value.trim()));
                                        linkProps.push("&pagetype=entityrecord");
                                        if (appId) {
                                            linkProps.push("&appid=" + encodeURIComponent(appId));
                                        }
                                        window.open(linkProps.join(""), "_blank", "noopener,noreferrer");
                                    } else {
                                        FormWorkbench.UI.ShowNotification("Enter both the entity logical name and the record GUID.", "warning");
                                    }
                                } catch (err) {
                                    FormWorkbench.UI.ShowNotification("Could not build the record link.", "error");
                                }
                            }
                        );
                    } catch (e) {
                        FormWorkbench.UI.ShowNotification("Could not build the record link.", "error");
                    }
                });

                $("#fw-action-user-info").click(function () {
                    try {
                        var userContext = (Xrm && Xrm.Utility && Xrm.Utility.getGlobalContext)
                            ? Xrm.Utility.getGlobalContext().userSettings
                            : null;
                        var userId = (userContext && userContext.userId)
                            ? userContext.userId
                            : Xrm.Page.context.getUserId();
                        var userName = (userContext && userContext.userName)
                            ? userContext.userName
                            : Xrm.Page.context.getUserName();
                        var serverUrl = _getClientUrl();
                        var cleanUserId = String(userId || "").replace(/[{}]/g, "");

                        var fetchWebApi = function (path) {
                            return FormWorkbench.WebApi.fetchJson(path);
                        };

                        var getUserRoles = function () {
                            return fetchWebApi("systemusers(" + encodeURIComponent(cleanUserId) + ")/systemuserroles_association?$select=name,roleid")
                                .then(function (data) {
                                    var list = (data && Array.isArray(data.value)) ? data.value : [];
                                    return list.map(function (r) {
                                        return {
                                            name: r.name,
                                            id: r.roleid,
                                            entityType: "role"
                                        };
                                    });
                                });
                        };

                        var getUserTeams = function () {
                            return fetchWebApi("systemusers(" + encodeURIComponent(cleanUserId) + ")/teammembership_association?$select=name,teamid")
                                .then(function (data) {
                                    var list = (data && Array.isArray(data.value)) ? data.value : [];
                                    return list.map(function (t) {
                                        return {
                                            name: t.name,
                                            id: t.teamid,
                                            entityType: "team"
                                        };
                                    });
                                });
                        };

                        Promise.all([
                            getUserRoles().catch(function () { return null; }),
                            getUserTeams().catch(function () { return null; })
                        ]).then(function (results) {
                            var roles = results[0];
                            var teams = results[1];
                            var fields = [
                                { label: "User name", value: userName },
                                { label: "User ID", value: userId }
                            ];
                            if (roles !== null) {
                                fields.push({ label: "Roles", value: roles });
                            }
                            if (teams !== null) {
                                fields.push({ label: "Teams", value: teams });
                            }

                            var desc = (roles === null || teams === null)
                                ? "Signed-in user details (roles and teams could not be loaded)."
                                : "Signed-in user, roles and teams.";

                            FormWorkbench.UI.BuildOutputPopup("Current user", desc, fields);
                        });
                    } catch (e) {
                        FormWorkbench.UI.ShowNotification("Could not load user information.", "error");
                    }
                });

                $("#fw-action-enable-all-fields").click(function () {
                    try {
                        Xrm.Page.ui.controls.forEach(function (c) {
                            try {
                                c.setDisabled(false);
                            } catch (e) { }
                        });
                        FormWorkbench.UI.ShowNotification("All fields unlocked.");
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-show-all-fields").click(function () {
                    try {
                        Xrm.Page.ui.controls.forEach(function (c) {
                            try {
                                c.setVisible(true);
                            } catch (e) { }
                        });

                        Xrm.Page.ui.tabs.forEach(function (t) {
                            try {
                                if (t.setVisible) {
                                    t.setVisible(true);
                                }

                                if (t.sections && t.sections.getAll) {
                                    t.sections.getAll().forEach(function (s) {
                                        try {
                                            if (s && s.setVisible) {
                                                s.setVisible(true);
                                            }
                                        } catch (e) { }
                                    });
                                }
                            } catch (e) { }
                        });

                        FormWorkbench.UI.ShowNotification("All fields, tabs and sections are now visible.");
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-disable-field-requirement").click(function () {
                    try {
                        Xrm.Page.ui.controls.forEach(function (c) {
                            try {
                                if (c && c.getAttribute && c.getAttribute().setRequiredLevel) {
                                    c.getAttribute().setRequiredLevel("none");
                                }
                            } catch (e) { }
                        });
                        FormWorkbench.UI.ShowNotification("Required level cleared on all fields.");
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-schema-names-as-desc").click(function () {
                    try {
                        var responsibleControls = ["standard", "optionset", "lookup"];
                        var disable = !!FormWorkbench._clickCopyActive;
                        FormWorkbench._clickCopyActive = !disable;
                        Xrm.Page.ui.controls.forEach(function (control) {
                            if (control.getControlType && responsibleControls.indexOf(control.getControlType()) > -1) {
                                var attributeLogicalName = control.getName();
                                var attributeLabel = control.getLabel();
                                var $label = _getLabelElement(attributeLogicalName);
                                if (!$label) {
                                    return;
                                }
                                if (disable) {
                                    $label.off("click.formworkbench");
                                    if ($label.attr("data-fw-orig-title") !== undefined) {
                                        $label.attr("title", $label.attr("data-fw-orig-title")).removeAttr("data-fw-orig-title");
                                    } else {
                                        $label.removeAttr("title");
                                    }
                                    $label.css({ cursor: "", textDecoration: "" });
                                    return;
                                }
                                if ($label.attr("data-fw-orig-title") === undefined) {
                                    $label.attr("data-fw-orig-title", $label.attr("title") || "");
                                }
                                $label.attr("title", attributeLogicalName);
                                $label.css({ cursor: "copy", textDecoration: "underline dotted" });
                                $label.off("click.formworkbench").on("click.formworkbench", function () {
                                    FormWorkbench.Utils.CopyText(
                                        attributeLogicalName,
                                        attributeLabel,
                                        function () {
                                            FormWorkbench.UI.ShowNotification(
                                                "Copied <b>\"" + FormWorkbench.Utils.EscapeHtml(attributeLogicalName) + "\"</b> to clipboard.",
                                                "success"
                                            );
                                        },
                                        function () {
                                            FormWorkbench.UI.ShowNotification("Clipboard unavailable. Copy the text manually.", "error");
                                        }
                                    );
                                });
                            }
                        });
                        FormWorkbench.UI.ShowNotification(
                            disable
                                ? "Click-to-copy mode disabled."
                                : "Click-to-copy enabled: click any field label to copy its schema name."
                        );
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-schema-names-in-brackets").click(function () {
                    try {
                        var updateStatus = null;
                        Xrm.Page.ui.controls.forEach(function (a) {
                            try {
                                if (a && a.setLabel && a.getName) {
                                    if (!a._$originalLabel) {
                                        a._$originalLabel = a.getLabel();
                                    }
                                    if (a._$labelMode === "brackets") {
                                        a.setLabel(a._$originalLabel);
                                        a._$labelMode = null;
                                        a._$originalLabel = null;
                                        updateStatus = "rollback";
                                    } else {
                                        a.setLabel(a._$originalLabel + " [" + a.getName() + "]");
                                        a._$labelMode = "brackets";
                                        updateStatus = "update";
                                    }
                                }
                            } catch (e) { }
                        });
                        if (updateStatus === "update") {
                            FormWorkbench.UI.ShowNotification("Schema names appended in brackets.");
                        } else if (updateStatus === "rollback") {
                            FormWorkbench.UI.ShowNotification("Bracketed schema names removed.");
                        }
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-refresh-form").click(function () {
                    try {
                        Xrm.Page.data.refresh();
                        FormWorkbench.UI.ShowNotification("Form data refresh requested.", "info");
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-toggle-lookup-links").click(function () {
                    try {
                        if (!Content || !Content.$ || !Xrm || !Xrm.Page || !Xrm.Page.ui) {
                            FormWorkbench.Errors.WrongPageWarning();
                            return;
                        }
                        var $existingLinks = Content.$(".fw-lookup-link");
                        if ($existingLinks.length !== 0) {
                            $existingLinks.remove();
                            return;
                        }
                        Xrm.Page.ui.controls.forEach(function (control) {
                            try {
                                if (control.getControlType && control.getControlType() === "lookup") {
                                    var linkId = control.getName() + "-lookup-link";
                                    var externalIcon = '<svg class="fw-external-icon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v4a2 2 0 01-2 2H6a2 2 0 01-2-2V8a2 2 0 012-2h4"/></svg>';
                                    var $openInNewWindowLink = $('<a class="fw-lookup-link" title="Open this record in a new window" style="cursor:pointer;margin-left:5px;display:inline-flex;align-items:center;vertical-align:middle;color:#4f46e5">' + externalIcon + "</a>")
                                        .attr("id", linkId);
                                    var $container = _getAttributeContainer(control.getName());
                                    if (!$container.length) {
                                        return;
                                    }
                                    $container.append($openInNewWindowLink);
                                    $openInNewWindowLink.on("click", function (ev) {
                                        ev.preventDefault();
                                        try {
                                            var val = control.getAttribute().getValue();
                                            if (!val || !val.length) {
                                                FormWorkbench.UI.ShowNotification("Lookup field is empty.", "warning");
                                                return;
                                            }
                                            var attribute = val[0];
                                            var appId = getAppIdFromUrl();
                                            var url = _getClientUrl()
                                                + "/main.aspx?etn=" + encodeURIComponent(attribute.entityType)
                                                + "&id=" + encodeURIComponent(attribute.id)
                                                + "&pagetype=entityrecord"
                                                + (appId ? "&appid=" + encodeURIComponent(appId) : "");
                                            window.open(url, "_blank", "noopener,noreferrer");
                                        } catch (e) { }
                                    });
                                }
                            } catch (e) { }
                        });
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-refresh-ribbon").click(function () {
                    try {
                        Xrm.Page.ui.refreshRibbon();
                        FormWorkbench.UI.ShowNotification("Ribbon refresh requested.");
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                var applyChoicePrefix = function (prefixOn) {
                    var changedOrReverted = null;
                    Xrm.Page.ui.controls.forEach(function (control) {
                        if (!control.getControlType || control.getControlType() !== "optionset") {
                            return;
                        }
                        var name = control.getName();
                        var $selectBox = _getSelectElement(name);
                        var $options = $selectBox ? $selectBox.find("option") : null;

                        if ($options && $options.length > 0) {
                            for (var i = 0; i < $options.length; i++) {
                                var opt = $options[i];
                                if (opt.text !== "" && opt.value !== "") {
                                    var exp = "#" + opt.value + "# ";
                                    if (opt.text.indexOf(exp) > -1) {
                                        opt.text = opt.text.replace(exp, "");
                                        opt.title = (opt.title || "").replace(exp, "");
                                        changedOrReverted = "reverted";
                                    } else if (prefixOn) {
                                        opt.text = exp + opt.text;
                                        opt.title = exp + (opt.title || "");
                                        changedOrReverted = "changed";
                                    }
                                }
                            }
                            return;
                        }

                        // Modern UCI Fluent dropdowns do not expose a native <select>; use the Xrm control API.
                        if (typeof control.getOptions === "function" && typeof control.removeOption === "function" && typeof control.addOption === "function") {
                            try {
                                var attr = control.getAttribute ? control.getAttribute() : null;
                                var currentVal = (attr && typeof attr.getValue === "function") ? attr.getValue() : null;
                                var uciOpts = control.getOptions() || [];
                                if (!uciOpts.length) {
                                    return;
                                }
                                var nextOpts = [];
                                uciOpts.forEach(function (opt) {
                                    if (!opt || opt.value === null || opt.value === undefined || opt.value === -1 || opt.text === "") {
                                        return;
                                    }
                                    var prefix = "#" + opt.value + "# ";
                                    var text = String(opt.text || "");
                                    if (text.indexOf(prefix) === 0) {
                                        nextOpts.push({ value: opt.value, text: text.slice(prefix.length) });
                                        changedOrReverted = "reverted";
                                    } else if (prefixOn) {
                                        nextOpts.push({ value: opt.value, text: prefix + text });
                                        changedOrReverted = "changed";
                                    } else {
                                        nextOpts.push({ value: opt.value, text: text });
                                    }
                                });
                                if (!nextOpts.length) {
                                    return;
                                }
                                nextOpts.forEach(function (o) {
                                    control.removeOption(o.value);
                                });
                                nextOpts.forEach(function (o) {
                                    control.addOption(o);
                                });
                                if (attr && typeof attr.setValue === "function" && currentVal !== null && currentVal !== undefined) {
                                    try { attr.setValue(currentVal); } catch (e) { /* ignore */ }
                                }
                            } catch (e) { /* ignore single control */ }
                        }
                    });
                    return changedOrReverted;
                };

                $("#fw-action-show-optionset-values").click(function () {
                    try {
                        var changedOrReverted = applyChoicePrefix(true);
                        if (changedOrReverted === "changed") {
                            FormWorkbench.UI.ShowNotification("Choice values prefixed on all option sets, e.g. <b>#value#</b>.");
                        } else if (changedOrReverted === "reverted") {
                            FormWorkbench.UI.ShowNotification("Choice value prefixes removed.", "info");
                        } else {
                            FormWorkbench.UI.ShowNotification("No choice (option set) dropdowns found on this form.", "warning");
                        }
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-crm-diagnostics").click(function () {
                    try {
                        window.open(_getClientUrl() + "/tools/diagnostics/diag.aspx", "_blank", "noopener,noreferrer");
                    } catch (e) {
                        FormWorkbench.UI.ShowNotification("Could not open the diagnostics page from here.", "warning");
                    }
                });

                $("#fw-action-mobile-client").click(function () {
                    try {
                        var url = _getClientUrl();
                        var orgName = (Xrm && Xrm.Page && Xrm.Page.context && Xrm.Page.context.getOrgUniqueName)
                            ? Xrm.Page.context.getOrgUniqueName()
                            : (Xrm && Xrm.Utility && Xrm.Utility.getGlobalContext ? Xrm.Utility.getGlobalContext().organizationSettings.uniqueName : "");
                        window.open(
                            url + "/nga/main.htm?org=" + encodeURIComponent(orgName) + "&server=" + encodeURIComponent(url),
                            "_blank",
                            "noopener,noreferrer"
                        );
                    } catch (e) {
                        FormWorkbench.UI.ShowNotification("Could not open the mobile client from here.", "warning");
                    }
                });

                $("#fw-action-show-dirty-fields").click(function () {
                    try {
                        var $existing = Content && Content.$ ? Content.$('[data-fw-dirty-hl="1"]') : $();
                        if ($existing.length > 0) {
                            $existing.each(function () {
                                var $el = Content.$(this);
                                $el.css({
                                    background: $el.attr("data-fw-orig-bg") || "",
                                    boxShadow: $el.attr("data-fw-orig-shadow") || "",
                                    borderRadius: $el.attr("data-fw-orig-radius") || ""
                                }).removeAttr("data-fw-dirty-hl data-fw-orig-bg data-fw-orig-shadow data-fw-orig-radius");
                            });
                            FormWorkbench.UI.ShowNotification("Dirty field highlights cleared.", "info");
                            return;
                        }
                        var dirtyCount = 0;
                        Xrm.Page.ui.controls.forEach(function (control) {
                            var attr = (control && control.getAttribute) ? control.getAttribute() : undefined;
                            if (attr && attr.getIsDirty && attr.getIsDirty()) {
                                dirtyCount++;
                                var name = control.getName();
                                var $c = _getAttributeContainer(name);
                                if ($c.length) {
                                    $c.each(function () {
                                        var $el = Content.$(this);
                                        if ($el.attr("data-fw-dirty-hl") !== "1") {
                                            $el.attr("data-fw-orig-bg", this.style.background || "")
                                                .attr("data-fw-orig-shadow", this.style.boxShadow || "")
                                                .attr("data-fw-orig-radius", this.style.borderRadius || "")
                                                .attr("data-fw-dirty-hl", "1");
                                        }
                                        $el.css({
                                            background: "rgba(245, 158, 11, 0.16)",
                                            boxShadow: "inset 3px 0 0 #f59e0b",
                                            borderRadius: "4px"
                                        });
                                    });
                                }
                            }
                        });
                        if (dirtyCount > 0) {
                            FormWorkbench.UI.ShowNotification("Highlighted " + dirtyCount + " modified field(s).", "info");
                        } else {
                            FormWorkbench.UI.ShowNotification("No modified fields on this form.", "info");
                        }
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-clear-all-notifications").click(function () {
                    try {
                        Xrm.Page.ui.controls.forEach(function (c) {
                            try {
                                c.clearNotification();
                            } catch (e) { }
                        });
                        FormWorkbench.UI.ShowNotification("All field notifications cleared.");
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-open-entity-editor").click(function () {
                    try {
                        FormWorkbench.UI.BuildInputPopup(
                            "Open entity editor",
                            "Opens the classic entity editor for the given entity (optional).",
                            [
                                {
                                    label: "Entity logical name (optional)",
                                    name: "entityname",
                                    defaultValue: (Xrm && Xrm.Page
                                        && Xrm.Page.data
                                        && Xrm.Page.data.entity
                                        && Xrm.Page.data.entity.getEntityName) ? Xrm.Page.data.entity.getEntityName() : null
                                }
                            ],
                            function (popupObj) {
                                try {
                                    var entityDetail = "";
                                    var entityName = popupObj.Parameters.entityname.value;
                                    if (entityName && entityName.trim() !== "") {
                                        var entityTypeCode = Xrm.Internal.getEntityCode(entityName.trim());
                                        var entitiesCategoryCode = 9801; // undocumented
                                        entityDetail = "&def_category=" + entitiesCategoryCode + "&def_type=" + encodeURIComponent(entityTypeCode);
                                    }

                                    // ref https://docs.microsoft.com/en-us/previous-versions/dynamicscrm-2016/developers-guide/gg328257(v=crm.8)
                                    var defaultSolutionId = "{FD140AAF-4DF4-11DD-BD17-0019B9312238}";
                                    window.open(_getClientUrl() + "/tools/solution/edit.aspx?id=" + defaultSolutionId + entityDetail, "_blank", "noopener,noreferrer");
                                } catch (err) {
                                    FormWorkbench.UI.ShowNotification("Could not open the entity editor.", "error");
                                }
                            }
                        );
                    } catch (e) {
                        FormWorkbench.UI.ShowNotification("Could not open the entity editor.", "error");
                    }
                });

                $("#fw-action-show-field-value").click(function () {
                    try {
                        if (Xrm.Page.ui.getFormType() !== 0) {
                            FormWorkbench.UI.BuildInputPopup(
                                "Peek field value",
                                "Read the value and control type of any field on the form.",
                                [
                                    {
                                        label: "Field logical name",
                                        name: "fieldname"
                                    }
                                ],
                                function (popupObj) {
                                    try {
                                        var params = popupObj.Parameters;
                                        var fieldName = params.fieldname.value ? params.fieldname.value.trim() : "";
                                        var control = null;
                                        var controlType = null;
                                        var outputParams = null;

                                        if (fieldName) {
                                            control = Xrm.Page.getControl(fieldName);
                                            if (control && control.getControlType) {
                                                controlType = control.getControlType();

                                                if (controlType === "optionset") {
                                                    outputParams = [
                                                        {
                                                            label: "Selected Option Text",
                                                            value: control.getAttribute().getText()
                                                        },
                                                        {
                                                            label: "Selected Option Value",
                                                            value: control.getAttribute().getValue()
                                                        }
                                                    ];
                                                } else if (controlType === "lookup") {
                                                    var controlValue = control.getAttribute().getValue();
                                                    controlValue = (controlValue && controlValue.length > 0) ? controlValue[0] : null;

                                                    if (controlValue != null) {
                                                        outputParams = [
                                                            { label: "Name", value: controlValue.name },
                                                            { label: "Id", value: controlValue.id },
                                                            { label: "Entity Name", value: controlValue.entityType },
                                                            { label: "Entity Type Code", value: controlValue.type }
                                                        ];
                                                    } else {
                                                        outputParams = [
                                                            { label: "Name", value: null },
                                                            { label: "Id", value: null },
                                                            { label: "Entity Name", value: null },
                                                            { label: "Entity Type Code", value: null }
                                                        ];
                                                    }
                                                } else if (controlType === "standard") {
                                                    outputParams = [
                                                        {
                                                            label: "Value",
                                                            value: control.getAttribute().getValue()
                                                        }
                                                    ];
                                                }
                                            }
                                        }

                                        if (outputParams) {
                                            popupObj.Description = "Control <b>"
                                                + FormWorkbench.Utils.EscapeHtml(control.getLabel())
                                                + " (" + FormWorkbench.Utils.EscapeHtml(fieldName) + ")</b> has type "
                                                + FormWorkbench.Utils.EscapeHtml(controlType) + ". Current values:";
                                            popupObj.Parameters = outputParams;
                                            popupObj.ShowData();
                                        } else {
                                            FormWorkbench.UI.CloseAllPopups();
                                            FormWorkbench.UI.ShowNotification("Field not found, or its control type isn't supported.", "warning");
                                        }
                                    } catch (err) {
                                        FormWorkbench.UI.CloseAllPopups();
                                        FormWorkbench.UI.ShowNotification("Could not read the field value.", "error");
                                    }
                                },
                                true
                            );
                        }
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-find-field-in-form").click(function () {
                    try {
                        if (Xrm.Page.ui.getFormType() !== 0) {
                            FormWorkbench.UI.BuildInputPopup(
                                "Find field on form",
                                "Locate and focus a field by its logical name.",
                                [
                                    {
                                        label: "Field logical name",
                                        name: "fieldname"
                                    }
                                ],
                                function (popupObj) {
                                    try {
                                        var fieldName = popupObj.Parameters.fieldname.value ? popupObj.Parameters.fieldname.value.trim() : "";
                                        var escapedName = FormWorkbench.Utils.EscapeHtml(fieldName);
                                        if (!fieldName) {
                                            FormWorkbench.UI.ShowNotification("Enter a field logical name.", "warning");
                                            return;
                                        }
                                        var control = Xrm.Page.getControl(fieldName);
                                        if (control && control.setFocus) {
                                            var hiddenMessage = "";
                                            try {
                                                var section = control.getParent ? control.getParent() : null;
                                                if (section && section.getVisible && section.getVisible() === false && section.setVisible) {
                                                    section.setVisible(true);
                                                    hiddenMessage = "Control was <b>hidden</b>, changed to visible.";
                                                }
                                                var tab = section && section.getParent ? section.getParent() : null;
                                                if (tab && tab.getVisible && tab.getVisible() === false && tab.setVisible) {
                                                    tab.setVisible(true);
                                                    hiddenMessage = "Control was <b>hidden</b>, changed to visible.";
                                                }
                                            } catch (e) { /* ignore */ }
                                            if (control.getVisible && control.getVisible() === false) {
                                                hiddenMessage = "Control was <b>hidden</b>, changed to visible.";
                                                control.setVisible(true);
                                            }
                                            control.setFocus();
                                            FormWorkbench.UI.ShowNotification("Focused on <b>" + escapedName + "</b>. " + hiddenMessage);
                                            var $container = _getAttributeContainer(control.getName());
                                            if ($container.length) {
                                                var origBg = $container.get(0).style.background || "";
                                                var origShadow = $container.get(0).style.boxShadow || "";
                                                $container.css({
                                                    background: "rgba(245, 158, 11, 0.2)",
                                                    boxShadow: "0 0 0 2px #f59e0b"
                                                });
                                                setTimeout(function () {
                                                    $container.css({ background: origBg, boxShadow: origShadow });
                                                }, 3500);
                                            }
                                        } else {
                                            FormWorkbench.UI.ShowNotification("Field <b>" + escapedName + "</b> was not found.", "warning");
                                        }
                                    } catch (err) {
                                        FormWorkbench.UI.ShowNotification("Could not locate the field.", "error");
                                    }
                                }
                            );
                        }
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-clone-record").click(function () {
                    try {
                        var excludedFields = ["createdon", "createdby", "modifiedon", "modifiedby", "ownerid"];
                        var collectedFields = [];

                        Xrm.Page.data.entity.attributes.forEach(function (a) {
                            var name = a.getName();
                            var value = a.getValue();

                            if (value === null || value === undefined || value === "") {
                                return;
                            }

                            if (excludedFields.indexOf(name) > -1) {
                                return;
                            }

                            switch (a.getAttributeType()) {
                                case "lookup":
                                    if (Array.isArray(value) && value.length > 0 && value[0]) {
                                        var lookupTypes = a.getLookupTypes ? a.getLookupTypes() : null;
                                        collectedFields.push(encodeURIComponent(name) + "=" + encodeURIComponent(value[0].id || ""));
                                        collectedFields.push(encodeURIComponent(name + "name") + "=" + encodeURIComponent(value[0].name || ""));

                                        if (lookupTypes && lookupTypes.length > 1) {
                                            collectedFields.push(encodeURIComponent(name + "type") + "=" + encodeURIComponent(value[0].entityType || ""));
                                        }
                                    }
                                    break;
                                case "datetime":
                                    var isoVal = (value instanceof Date) ? value.toISOString() : String(value);
                                    collectedFields.push(encodeURIComponent(name) + "=" + encodeURIComponent(isoVal));
                                    break;
                                default:
                                    collectedFields.push(encodeURIComponent(name) + "=" + encodeURIComponent(String(value)));
                                    break;
                            }
                        });

                        var appId = getAppIdFromUrl();
                        var createUrl = _getClientUrl()
                            + "/main.aspx?etn=" + encodeURIComponent(Xrm.Page.data.entity.getEntityName())
                            + "&pagetype=entityrecord"
                            + (appId ? "&appid=" + encodeURIComponent(appId) : "")
                            + "&extraqs=" + encodeURIComponent("?" + collectedFields.join("&"));

                        window.open(createUrl, "_blank", "noopener,noreferrer");
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $(".fw-item").click(function () {
                    closeWorkbenchDock();
                });

                $("#fw-root").on("click", ".fw-copy", function () {
                    var $copyBtn = $(this);
                    var copyLabel = T("Copy", "复制");
                    $(".fw-copy").removeClass("fw-copied").each(function () {
                        var $b = $(this);
                        var $s = $b.find("span");
                        if ($s.length) { $s.text(copyLabel); } else { $b.text(copyLabel); }
                    });
                    var $input = $copyBtn.closest("li").find("input");
                    var textVal = $input.val();
                    $input.trigger("select");
                    var setBtnText = function (label) {
                        var $s = $copyBtn.find("span");
                        if ($s.length) { $s.text(label); } else { $copyBtn.text(label); }
                    };
                    FormWorkbench.Utils.CopyText(
                        textVal,
                        null,
                        function () {
                            $copyBtn.addClass("fw-copied");
                            setBtnText(T("Copied", "已复制"));
                        },
                        function () {
                            setBtnText(T("Copy failed", "复制失败"));
                        }
                    );
                });

                $("#fw-popup-cancel, #fw-popup-close").click(function () {
                    $("#fw-popup").fadeOut(FormWorkbench.Constants.SlideTime);
                    $("#fw-popup-bg").fadeOut(FormWorkbench.Constants.SlideTime);
                });

                var activateFetchXmlTab = function (index) {
                    $("#fw-fetchxml-tabs > .fw-fetchxml-bar .fw-tab").removeClass("fw-tab-active").eq(index).addClass("fw-tab-active");
                    $("#fw-fetchxml-tabs > .fw-fetchxml-tab").hide().eq(index).show();
                };

                var fxView = "tree";
                var fxResultData = null;
                var fxResultRows = [];

                var setFxView = function (view) {
                    fxView = view;
                    $("#fw-fetchxml-view-tabs .fw-view-tab").removeClass("fw-view-tab-active").filter(function () {
                        return $(this).attr("data-view") === view;
                    }).addClass("fw-view-tab-active");
                    var $tree = $("#fw-fetchxml-result-tree");
                    var $raw = $("#fw-fetchxml-result");
                    if (view === "tree") {
                        $tree.show();
                        $raw.hide();
                    } else if (view === "raw") {
                        $tree.hide();
                        $raw.show();
                    } else {
                        $tree.hide();
                        $raw.hide();
                        renderFetchXmlTable();
                    }
                };

                var renderFetchXmlTable = function () {
                    var host = document.getElementById("fw-fetchxml-result-table");
                    if (!host) {
                        host = document.createElement("div");
                        host.id = "fw-fetchxml-result-table";
                        host.className = "fw-table-wrap";
                        host.style.maxHeight = "310px";
                        $("#fw-fetchxml-result").before(host);
                    }
                    host.style.display = fxView === "table" ? "" : "none";
                    if (!fxResultRows.length) {
                        host.innerHTML = "";
                        var empty = document.createElement("div");
                        empty.className = "fw-note";
                        empty.style.padding = "12px";
                        empty.textContent = T("No tabular rows in this result (use JSON Tree or Raw).", "该结果没有可展示为表格的行（请使用 JSON 树或原始文本）。");
                        host.appendChild(empty);
                        return;
                    }
                    var cols = [];
                    fxResultRows.forEach(function (row) {
                        Object.keys(row).forEach(function (k) {
                            if (cols.indexOf(k) === -1) cols.push(k);
                        });
                    });
                    var table = document.createElement("table");
                    table.className = "fw-table";
                    var thead = document.createElement("thead");
                    var trh = document.createElement("tr");
                    cols.forEach(function (c) {
                        var th = document.createElement("th");
                        th.className = "fw-th-plain";
                        th.textContent = c;
                        trh.appendChild(th);
                    });
                    thead.appendChild(trh);
                    table.appendChild(thead);
                    var tbody = document.createElement("tbody");
                    fxResultRows.forEach(function (row) {
                        var tr = document.createElement("tr");
                        cols.forEach(function (c) {
                            var td = document.createElement("td");
                            var v = row[c];
                            td.textContent = v === null || v === undefined ? "" : (typeof v === "object" ? JSON.stringify(v) : String(v));
                            tr.appendChild(td);
                        });
                        tbody.appendChild(tr);
                    });
                    table.appendChild(tbody);
                    host.innerHTML = "";
                    host.appendChild(table);
                };

                var fxJsonViewer = null;
                var setFetchXmlResult = function (data, text, isError) {
                    fxResultData = data;
                    var rows = [];
                    if (data && Array.isArray(data.value)) {
                        rows = data.value.map(function (item) {
                            var flat = {};
                            if (item && typeof item === "object") {
                                Object.keys(item).forEach(function (k) {
                                    if (k.indexOf("@") === -1) {
                                        flat[k] = item[k];
                                    }
                                });
                                Object.keys(item).forEach(function (k) {
                                    if (k.indexOf("@OData.Community.Display.V1.FormattedValue") > -1) {
                                        var base = k.split("@")[0];
                                        flat[base] = flat[base] === undefined || flat[base] === null ? item[k] : (item[k] + (flat[base] !== "" ? " (" + flat[base] + ")" : ""));
                                    }
                                });
                            }
                            return flat;
                        });
                    }
                    fxResultRows = rows;
                    var host = document.getElementById("fw-fetchxml-result-tree");
                    if (!host) {
                        return;
                    }
                    var lib = window.FWLib;
                    host.className = isError ? "fw-code fw-code-err" : "";
                    host.style.maxHeight = "";
                    host.innerHTML = "";
                    fxJsonViewer = null;
                    if (isError) {
                        host.textContent = text;
                    } else if (lib && lib.createJsonViewer) {
                        fxJsonViewer = lib.createJsonViewer(host, { toolbar: true, height: "290px" });
                        fxJsonViewer.setData(data !== null && data !== undefined ? data : text);
                    } else {
                        host.textContent = text;
                    }
                    var tableHost = document.getElementById("fw-fetchxml-result-table");
                    if (tableHost) {
                        tableHost.style.display = "none";
                    }
                    setFxView(isError ? "raw" : fxView);
                };

                var closeFetchXmlPopup = function () {
                    $("#fw-fetchxml-popup").fadeOut(FormWorkbench.Constants.SlideTime);
                    $("#fw-popup-bg").fadeOut(FormWorkbench.Constants.SlideTime);
                };

                var getFetchXmlHistoryKey = function () {
                    var org = "";
                    try {
                        var x = FormWorkbench.TargetFrame.GetXrm();
                        if (x && x.Utility && x.Utility.getGlobalContext) {
                            var settings = x.Utility.getGlobalContext().organizationSettings;
                            org = (settings && (settings.uniqueName || settings.organizationId)) || "";
                        }
                    } catch (e) { /* ignore */ }
                    if (!org) {
                        org = window.location.hostname || "default";
                    }
                    return "fw.fetchxml.history." + org;
                };

                var readFetchXmlHistory = function () {
                    try {
                        var raw = window.localStorage.getItem(getFetchXmlHistoryKey());
                        var parsed = raw ? JSON.parse(raw) : [];
                        return Array.isArray(parsed) ? parsed : [];
                    } catch (e) {
                        return [];
                    }
                };

                var writeFetchXmlHistory = function (list) {
                    try {
                        window.localStorage.setItem(getFetchXmlHistoryKey(), JSON.stringify(list.slice(0, 12)));
                    } catch (e) { /* ignore */ }
                };

                var fillFetchXmlHistory = function () {
                    var $select = $("#fw-fetchxml-history");
                    var list = readFetchXmlHistory();
                    $select.empty();
                    $select.append($("<option></option>").val("").text(list.length ? T("Recent queries…", "最近查询…") : T("No history yet", "暂无历史")));
                    list.forEach(function (item, index) {
                        var preview = item.replace(/\s+/g, " ").trim();
                        if (preview.length > 70) {
                            preview = preview.slice(0, 70) + "…";
                        }
                        $select.append($("<option></option>").val(String(index)).text(preview));
                    });
                    $select.data("history", list);
                };

                var rememberFetchXmlQuery = function (query) {
                    var text = String(query || "").trim();
                    if (!text) {
                        return;
                    }
                    var list = readFetchXmlHistory().filter(function (item) { return item !== text; });
                    list.unshift(text);
                    writeFetchXmlHistory(list);
                    fillFetchXmlHistory();
                };

                $("#fw-fetchxml-history").on("change", function () {
                    var value = $(this).val();
                    if (value === "" || value === null) {
                        return;
                    }
                    var list = $(this).data("history") || [];
                    var index = parseInt(value, 10);
                    if (list[index]) {
                        $("#fw-fetchxml-input").val(list[index]).trigger("focus");
                    }
                });

                $("#fw-fetchxml-format").on("click", function () {
                    var $input = $("#fw-fetchxml-input");
                    var raw = $input.val();
                    if (!raw || !raw.trim()) {
                        return;
                    }
                    $input.val(FormWorkbench.Utils.PrettifyXml(raw));
                });

                $("#fw-fetchxml-copy-result").on("click", function () {
                    var text = $("#fw-fetchxml-result").val();
                    if (!text) {
                        return;
                    }
                    FormWorkbench.Utils.CopyText(text, null,
                        function () { FormWorkbench.UI.ShowNotification(T("Result copied to clipboard.", "结果已复制到剪贴板。"), "success"); },
                        function () { FormWorkbench.UI.ShowNotification(T("Copy failed.", "复制失败。"), "error"); }
                    );
                });

                $("#fw-action-fetch-xml").click(function () {
                    $("#fw-popup-bg").fadeIn(FormWorkbench.Constants.SlideTime);
                    $("#fw-fetchxml-popup").fadeIn(FormWorkbench.Constants.SlideTime);
                    fillFetchXmlHistory();
                    fillImpersonationSelect("#fw-fetchxml-impersonate", "fw-impersonate");
                    $("#fw-fetchxml-tabs > .fw-fetchxml-bar .fw-tab").eq(1).text(T("Result", "结果"));
                    activateFetchXmlTab(0);
                });

                $("#fw-fetchxml-tabs > .fw-fetchxml-bar .fw-tab").click(function () {
                    activateFetchXmlTab($(this).index());
                });

                $("#fw-fetchxml-view-tabs").on("click", ".fw-view-tab", function () {
                    setFxView($(this).attr("data-view"));
                });

                $("#fw-fetchxml-export-csv").on("click", function () {
                    if (!fxResultRows.length) {
                        FormWorkbench.UI.ShowNotification(T("Nothing to export yet.", "暂无可导出的数据。"), "warning");
                        return;
                    }
                    var lib = window.FWLib;
                    var csv = lib ? lib.toCsv(fxResultRows) : "";
                    if (lib && lib.download) {
                        lib.download("fetchxml-result.csv", csv, "text/csv;charset=utf-8");
                        FormWorkbench.UI.ShowNotification(T("Exported CSV.", "已导出 CSV。"), "success");
                    }
                });

                $("#fw-fetchxml-copy-md").on("click", function () {
                    if (!fxResultRows.length) {
                        FormWorkbench.UI.ShowNotification(T("Nothing to export yet.", "暂无可导出的数据。"), "warning");
                        return;
                    }
                    var lib = window.FWLib;
                    FormWorkbench.Utils.CopyText(lib ? lib.toMarkdownTable(fxResultRows) : "", null,
                        function () { FormWorkbench.UI.ShowNotification(T("Markdown table copied.", "已复制 Markdown 表格。"), "success"); },
                        function () { FormWorkbench.UI.ShowNotification(T("Copy failed.", "复制失败。"), "error"); }
                    );
                });

                $("#fw-popup-cancel-fetch, #fw-fetchxml-close").click(closeFetchXmlPopup);

                $("#fw-fetchxml-input").on("keydown", function (e) {
                    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                        e.preventDefault();
                        $("#fw-popup-ok-fetch").trigger("click");
                    }
                });

                $("#fw-popup-ok-fetch").click(function () {
                    var xml = $("#fw-fetchxml-tab-input textarea").val();
                    if (!xml || xml.trim() === "") {
                        return;
                    }

                    var $resultArea = $("#fw-fetchxml-result");
                    var resultTab = $("#fw-fetchxml-tabs > .fw-fetchxml-bar .fw-tab").eq(1);
                    var showResult = function (text, isError) {
                        $resultArea.val(text);
                        $resultArea.css("color", isError ? "#fca5a5" : "");
                        if (isError) {
                            $resultArea.css("color", "");
                        }
                        var parsedData = null;
                        if (!isError) {
                            rememberFetchXmlQuery(xml);
                            try {
                                parsedData = JSON.parse(text);
                            } catch (e) { parsedData = null; }
                            var count = (parsedData && Array.isArray(parsedData.value)) ? parsedData.value.length : null;
                            resultTab.text(count === null ? T("Result", "结果") : T("Result (" + count + ")", "结果（" + count + "）"));
                        } else {
                            resultTab.text(T("Result", "结果"));
                        }
                        if (isError) {
                            setFxView("raw");
                            setFetchXmlResult(null, text, true);
                        } else {
                            setFetchXmlResult(parsedData !== null ? parsedData : null, text, parsedData === null);
                        }
                        activateFetchXmlTab(1);
                    };

                    $resultArea.val("");
                    $resultArea.css("color", "");
                    resultTab.text(T("Result", "结果"));

                    var clientUrl;
                    try {
                        clientUrl = _getClientUrl();
                    } catch (e) {
                        showResult("Couldn't determine the organization URL on this page.", true);
                        return;
                    }
                    var callerId = getSelectedImpersonation("#fw-fetchxml-impersonate");

                    // 优先尝试 Web API（现代 UCI / Dataverse 推荐，不依赖已弃用的 2011 SOAP 端点）
                    var executeViaWebApi = function () {
                        var match = /<entity\s+[^>]*name\s*=\s*["']([^"']+)["']/i.exec(xml);
                        if (!match || !match[1]) {
                            return Promise.reject(new Error("Could not find <entity name=\"...\"> in FetchXML."));
                        }
                        var logicalName = match[1];
                        return FormWorkbench.WebApi.fetchJson(
                            "EntityDefinitions(LogicalName='" + encodeURIComponent(logicalName) + "')?$select=EntitySetName",
                            { annotations: true }
                        ).then(function (meta) {
                            var entitySetName = meta && meta.EntitySetName;
                            if (!entitySetName) {
                                throw new Error("EntitySetName not found for " + logicalName);
                            }
                            return FormWorkbench.WebApi.resolveBase().then(function (base) {
                                return FormWorkbench.WebApi.requestRaw(
                                    base + "/" + encodeURIComponent(entitySetName) + "?fetchXml=" + encodeURIComponent(xml),
                                    { annotations: true, callerId: callerId }
                                );
                            });
                        }).then(function (resp) {
                            if (!resp.ok) {
                                var msg = "HTTP " + resp.status;
                                try {
                                    var parsed = JSON.parse(resp.text);
                                    if (parsed && parsed.error && parsed.error.message) {
                                        msg = parsed.error.message;
                                    }
                                } catch (e) { /* ignore */ }
                                throw new Error(msg);
                            }
                            if (!resp.text) {
                                return "{}";
                            }
                            try {
                                return JSON.stringify(JSON.parse(resp.text), null, 2);
                            } catch (e) {
                                return resp.text;
                            }
                        });
                    };

                    var executeViaSoap = function () {
                        var request = '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>'
                            + '<Execute xmlns="http://schemas.microsoft.com/xrm/2011/Contracts/Services">'
                            + '<request i:type="b:RetrieveMultipleRequest" xmlns:b="http://schemas.microsoft.com/xrm/2011/Contracts" xmlns:i="http://www.w3.org/2001/XMLSchema-instance">'
                            + '<b:Parameters xmlns:c="http://schemas.datacontract.org/2004/07/System.Collections.Generic">'
                            + '<b:KeyValuePairOfstringanyType>'
                            + '<c:key>Query</c:key>'
                            + '<c:value i:type="b:FetchExpression"><b:Query>'
                            + FormWorkbench.Utils.EscapeXml(xml)
                            + "</b:Query></c:value>"
                            + "</b:KeyValuePairOfstringanyType>"
                            + "</b:Parameters>"
                            + '<b:RequestId i:nil="true"/>'
                            + "<b:RequestName>RetrieveMultiple</b:RequestName>"
                            + "</request></Execute></s:Body></s:Envelope>";

                        return fetch(clientUrl + "/XRMServices/2011/Organization.svc/web", {
                            method: "POST",
                            headers: {
                                "Accept": "application/xml, text/xml, */*",
                                "Content-Type": "text/xml; charset=utf-8",
                                "SoapAction": "http://schemas.microsoft.com/xrm/2011/Contracts/Services/IOrganizationService/Execute"
                            },
                            credentials: "same-origin",
                            body: request
                        }).then(function (resp) {
                            return resp.text().then(function (text) {
                                if (!resp.ok) {
                                    throw new Error(resp.status + " " + resp.statusText + "\n" + text);
                                }
                                return FormWorkbench.Utils.PrettifyXml(text);
                            });
                        });
                    };

                    // 现代 UCI 环境优先 Web API，若失败回退传统 SOAP（CRM 8.2 本地部署支持）
                    if (FormWorkbench.TargetFrame.GetApplicationType() === FormWorkbench.ApplicationType.Dynamics365) {
                        executeViaWebApi()
                            .then(function (formatted) {
                                showResult(formatted, false);
                            })
                            .catch(function (webApiErr) {
                                executeViaSoap()
                                    .then(function (formattedXml) {
                                        showResult(formattedXml, false);
                                    })
                                    .catch(function (soapErr) {
                                        showResult(
                                            "Web API error:\n" + (webApiErr && webApiErr.message ? webApiErr.message : String(webApiErr))
                                            + "\n\nSOAP fallback error:\n" + (soapErr && soapErr.message ? soapErr.message : String(soapErr)),
                                            true
                                        );
                                    });
                            });
                    } else {
                        executeViaSoap()
                            .then(function (formattedXml) {
                                showResult(formattedXml, false);
                            })
                            .catch(function (soapErr) {
                                executeViaWebApi()
                                    .then(function (formatted) {
                                        showResult(formatted, false);
                                    })
                                    .catch(function (webApiErr) {
                                        showResult(
                                            "SOAP error:\n" + (soapErr && soapErr.message ? soapErr.message : String(soapErr))
                                            + "\n\nWeb API fallback error:\n" + (webApiErr && webApiErr.message ? webApiErr.message : String(webApiErr)),
                                            true
                                        );
                                    });
                            });
                    }
                });

                var openSolutionsPicker = function () {
                    if (window.__fwSolutionsPicker) {
                        window.__fwSolutionsPicker();
                    } else {
                        FormWorkbench.UI.ShowNotification("Could not open the solutions page.", "warning");
                    }
                };

                $("#fw-action-solutions").click(function () {
                    try {
                        openSolutionsPicker();
                    } catch (e) {
                        FormWorkbench.UI.ShowNotification("Could not open the solutions page.", "warning");
                    }
                });
                $("#fw-action-go-to-create-form").click(function () {
                    try {
                        FormWorkbench.UI.BuildInputPopup(
                            "Open create form",
                            "Open a blank create form for an entity.",
                            [
                                {
                                    label: "Entity logical name",
                                    name: "entityname"
                                }
                            ],
                            function (popupObj) {
                                try {
                                    var appId = getAppIdFromUrl();
                                    var params = popupObj.Parameters;
                                    if (params.entityname.value && params.entityname.value.trim()) {
                                        var linkProps = [_getClientUrl() + "/main.aspx"];
                                        linkProps.push("?etn=" + encodeURIComponent(params.entityname.value.trim().toLowerCase()));
                                        linkProps.push("&newWindow=true");
                                        linkProps.push("&pagetype=entityrecord");
                                        if (appId) {
                                            linkProps.push("&appid=" + encodeURIComponent(appId));
                                        }
                                        window.open(linkProps.join(""), "_blank", "noopener,noreferrer");
                                    } else {
                                        FormWorkbench.UI.ShowNotification("Enter an entity logical name.", "warning");
                                    }
                                } catch (err) {
                                    FormWorkbench.UI.ShowNotification("Could not build the create-form link.", "error");
                                }
                            }
                        );
                    } catch (e) {
                        FormWorkbench.UI.ShowNotification("Could not build the create-form link.", "error");
                    }
                });

                /* ---------------- v1.1 actions ---------------- */

                var openAdvancedModal = function (selector) {
                    $("#fw-popup-bg").fadeIn(FormWorkbench.Constants.SlideTime);
                    $(selector).fadeIn(FormWorkbench.Constants.SlideTime);
                };

                var closeAdvancedModal = function (selector) {
                    $(selector).fadeOut(FormWorkbench.Constants.SlideTime);
                    $("#fw-popup-bg").fadeOut(FormWorkbench.Constants.SlideTime);
                };

                var updateCountPill = function (selector, visible, total) {
                    var el = document.querySelector(selector);
                    if (!el) {
                        return;
                    }
                    el.textContent = (visible === total) ? String(total) : (visible + " / " + total);
                };

                var bindTableSearch = function (modalSelector, inputSelector, tbodySelector, countSelector) {
                    $(modalSelector).on("input", inputSelector, function () {
                        var query = String(this.value || "").trim().toLowerCase();
                        var $rows = $(tbodySelector + " tr");
                        var total = 0;
                        var visible = 0;
                        $rows.each(function () {
                            if ($(this).find("td[colspan]").length) {
                                return;
                            }
                            total++;
                            var rowText = $(this).text().toLowerCase();
                            var match = !query || rowText.indexOf(query) !== -1;
                            $(this).toggleClass("fw-row-hidden", !match);
                            if (match) {
                                visible++;
                            }
                        });
                        if (countSelector) {
                            updateCountPill(countSelector, visible, total);
                        }
                    });
                };
                bindTableSearch("#fw-allfields-popup", "#fw-allfields-filter", "#fw-allfields-body", "#fw-allfields-count");
                bindTableSearch("#fw-processes-popup", "#fw-processes-filter", "#fw-processes-body", "#fw-processes-count");

                var bindTableSort = function (modalSelector, tbodySelector) {
                    $(modalSelector).on("click", ".fw-table th[data-sort-col]", function () {
                        var $th = $(this);
                        var colIndex = parseInt($th.attr("data-sort-col"), 10);
                        if (isNaN(colIndex)) {
                            return;
                        }
                        var isAsc = !$th.hasClass("fw-sort-asc");
                        $th.closest("tr").find("th").removeClass("fw-sort-asc fw-sort-desc");
                        $th.addClass(isAsc ? "fw-sort-asc" : "fw-sort-desc");

                        var $tbody = $(tbodySelector);
                        var rows = $tbody.find("tr").get();
                        if (rows.length <= 1) {
                            return;
                        }
                        rows.sort(function (a, b) {
                            var aText = $(a).children("td").eq(colIndex).text().trim().toLowerCase();
                            var bText = $(b).children("td").eq(colIndex).text().trim().toLowerCase();
                            return isAsc ? aText.localeCompare(bText) : bText.localeCompare(aText);
                        });
                        $.each(rows, function (_, row) {
                            $tbody.append(row);
                        });
                    });
                };
                bindTableSort("#fw-allfields-popup", "#fw-allfields-body");
                bindTableSort("#fw-processes-popup", "#fw-processes-body");

                $("#fw-popup-cancel-allfields, #fw-allfields-close").on("click", function () {
                    closeAdvancedModal("#fw-allfields-popup");
                });
                $("#fw-popup-cancel-processes, #fw-processes-close").on("click", function () {
                    closeAdvancedModal("#fw-processes-popup");
                });

                var normalizeAttributeValue = function (value) {
                    if (value === null || value === undefined) {
                        return "";
                    }
                    if (value instanceof Date) {
                        return value.toISOString();
                    }
                    if (Array.isArray(value)) {
                        return value.map(function (v) {
                            if (v && typeof v === "object") {
                                return v.name || v.id || JSON.stringify(v);
                            }
                            return String(v);
                        }).join("; ");
                    }
                    if (typeof value === "object") {
                        try {
                            return JSON.stringify(value);
                        } catch (e) {
                            return String(value);
                        }
                    }
                    return String(value);
                };

                var ALLFIELDS_PREFIX_KEY = "fw.allfields.prefix";
                var allFieldsRows = [];
                var allFieldsContext = { entityName: "", recordId: "" };

                var readAllFieldsPrefix = function () {
                    try { return window.localStorage.getItem(ALLFIELDS_PREFIX_KEY) || ""; } catch (e) { return ""; }
                };
                var writeAllFieldsPrefix = function (val) {
                    try { window.localStorage.setItem(ALLFIELDS_PREFIX_KEY, String(val || "")); } catch (e) { /* ignore */ }
                };

                var allFieldsFilterFn = function (row) {
                    var q = String($("#fw-allfields-filter").val() || "").trim().toLowerCase();
                    var hay = (row.label + " " + row.logical + " " + row.value + " " + row.type).toLowerCase();
                    if (q && hay.indexOf(q) === -1) { return false; }
                    if ($("#fw-allfields-only-nonempty").prop("checked") && row.value === "") { return false; }
                    if ($("#fw-allfields-only-dirty").prop("checked") && !row.isDirty) { return false; }
                    if ($("#fw-allfields-only-offform").prop("checked") && row.onForm) { return false; }
                    if ($("#fw-allfields-only-custom").prop("checked")) {
                        var prefix = ($("#fw-allfields-prefix").val() || "").trim().toLowerCase();
                        if (prefix && row.logical.toLowerCase().indexOf(prefix) !== 0) { return false; }
                    }
                    return true;
                };

                var applyAllFieldsFilter = function () {
                    var $rows = $("#fw-allfields-body tr");
                    var visible = 0;
                    var total = 0;
                    $rows.each(function () {
                        if ($(this).find("td[colspan]").length) { return; }
                        total++;
                        var idx = parseInt($(this).attr("data-row-index"), 10);
                        var row = allFieldsRows[idx];
                        var match = row ? allFieldsFilterFn(row) : true;
                        $(this).toggleClass("fw-row-hidden", !match);
                        if (match) { visible++; }
                    });
                    updateCountPill("#fw-allfields-count", visible, total);
                };

                var getAllFieldsAction = function () {
                    var entityName = fwGetEntityName();
                    var recordId = fwGetRecordId();
                    allFieldsContext = { entityName: entityName, recordId: recordId };
                    var formLabels = {};
                    var formTypes = {};
                    var formDirty = {};
                    try {
                        Xrm.Page.ui.controls.forEach(function (c) {
                            if (c && c.getName && c.getAttribute) {
                                try {
                                    if (c.getLabel) { formLabels[c.getName()] = c.getLabel(); }
                                    var a = c.getAttribute();
                                    if (a && a.getIsDirty && a.getIsDirty()) { formDirty[c.getName()] = true; }
                                } catch (e) { /* ignore */ }
                            }
                        });
                    } catch (e) { /* ignore */ }
                    try {
                        Xrm.Page.data.entity.attributes.forEach(function (a) {
                            formTypes[a.getName()] = a.getAttributeType ? a.getAttributeType() : "";
                            try { if (a.getIsDirty && a.getIsDirty()) { formDirty[a.getName()] = true; } } catch (e) { /* ignore */ }
                        });
                    } catch (e) { /* ignore */ }

                    var fallbackRows = function () {
                        var rows = [];
                        try {
                            Xrm.Page.data.entity.attributes.forEach(function (a) {
                                rows.push({
                                    label: formLabels[a.getName()] || "",
                                    logical: a.getName(),
                                    value: normalizeAttributeValue(a.getValue()),
                                    type: a.getAttributeType ? a.getAttributeType() : "",
                                    isDirty: !!formDirty[a.getName()]
                                });
                            });
                        } catch (e) { /* ignore */ }
                        rows.sort(function (a, b) { return a.logical.localeCompare(b.logical); });
                        return rows;
                    };

                    var showRows = function (rows, sourceLabel) {
                        if (!rows.length) {
                            FormWorkbench.UI.ShowNotification(T("No fields were returned for this record.", "未能读取到该记录的字段。"), "warning");
                            return;
                        }
                        renderAllFieldsTable(rows);
                        $("#fw-allfields-filter").val("");
                        $("#fw-allfields-only-nonempty").prop("checked", false);
                        $("#fw-allfields-only-dirty").prop("checked", false);
                        $("#fw-allfields-only-offform").prop("checked", false);
                        $("#fw-allfields-only-custom").prop("checked", false);
                        var rememberedPrefix = readAllFieldsPrefix();
                        $("#fw-allfields-prefix").val(rememberedPrefix);
                        // Default to the solution publisher prefix when none was remembered.
                        if (!rememberedPrefix) {
                            var ws = readWorkingSolution();
                            var pubPrefix = "";
                            try { pubPrefix = (ws && ws.uniquename && ws.uniquename.indexOf("_") > 0) ? ws.uniquename.split("_")[0] + "_" : ""; } catch (e) { pubPrefix = ""; }
                            if (pubPrefix) { $("#fw-allfields-prefix").val(pubPrefix); }
                        }
                        $("#fw-allfields-desc").text(T("Every column of the current record: display name, logical name, value and type.", "当前记录的全部列：显示名称、逻辑名称、值与类型。") + " " + sourceLabel);
                        applyAllFieldsFilter();
                        openAdvancedModal("#fw-allfields-popup");
                    };

                    var loadFromWebApi = function () {
                        return FormWorkbench.WebApi.fetchJson(
                            "EntityDefinitions(LogicalName='" + encodeURIComponent(entityName) + "')?$select=EntitySetName",
                            { annotations: true }
                        ).then(function (meta) {
                            var entitySetName = meta && meta.EntitySetName;
                            if (!entitySetName) {
                                throw new Error("EntitySetName not found");
                            }
                            return Promise.all([
                                FormWorkbench.WebApi.fetchJson("EntityDefinitions(LogicalName='" + encodeURIComponent(entityName) + "')/Attributes?$select=LogicalName,DisplayName,AttributeType,IsPrimaryId,IsLogical,IsValidForRead&$filter=IsValidForRead eq true", { annotations: true }),
                                FormWorkbench.WebApi.fetchJson(encodeURIComponent(entitySetName) + "(" + encodeURIComponent(recordId) + ")", { annotations: true }),
                                fwFetchAttributeOptionSets(entityName)
                            ]);
                        }).then(function (results) {
                            var attributes = (results[0] && results[0].value) || [];
                            var record = results[1] || {};
                            var optionSetMap = results[2] || {};
                            var rows = attributes.map(function (attr) {
                                var logical = attr.LogicalName || "";
                                var label = formLabels[logical] || "";
                                try {
                                    if (attr.DisplayName && attr.DisplayName.UserLocalizedLabel && attr.DisplayName.UserLocalizedLabel.Label) {
                                        label = attr.DisplayName.UserLocalizedLabel.Label;
                                    }
                                } catch (e) { /* ignore */ }
                                var lookupKey = "_" + logical + "_value";
                                var hasDirect = Object.prototype.hasOwnProperty.call(record, logical);
                                var raw = hasDirect ? record[logical] : record[lookupKey];
                                var formatted = record[logical + "@OData.Community.Display.V1.FormattedValue"];
                                if (formatted === undefined || formatted === null) {
                                    formatted = record[lookupKey + "@OData.Community.Display.V1.FormattedValue"];
                                }
                                var valueText;
                                if (formatted !== undefined && formatted !== null) {
                                    valueText = String(formatted);
                                } else {
                                    valueText = normalizeAttributeValue(raw);
                                }
                                var attrType = attr.AttributeType || formTypes[logical] || "";
                                var rawKey = hasDirect ? logical : (record[lookupKey] !== undefined ? lookupKey : logical);
                                var options = null;
                                var osMeta = optionSetMap[logical];
                                if (osMeta) {
                                    options = fwNormalizeOptionSet(osMeta, attrType === "Boolean");
                                } else if (attrType === "Boolean") {
                                    options = [{ value: true, label: "Yes" }, { value: false, label: "No" }];
                                }
                                // Multi-select picklist values are stored as comma-separated integers.
                                if (options && (attrType === "MultiSelectPicklist" || Array.isArray(raw))) {
                                    var currentText = String(valueText || "").trim();
                                    if (currentText !== "" && !isNaN(Number(currentText))) {
                                        var list = currentText.split(",").map(function (v) { return Number(v.trim()); });
                                        valueText = list.map(function (v) {
                                            var hit = options.filter(function (o) { return Number(o.value) === v; })[0];
                                            return hit ? hit.label : String(v);
                                        }).join("; ");
                                    }
                                }
                                return {
                                    label: label,
                                    logical: logical,
                                    value: valueText === null || valueText === undefined ? "" : String(valueText),
                                    type: attrType,
                                    onForm: Object.prototype.hasOwnProperty.call(formLabels, logical) || Object.prototype.hasOwnProperty.call(formTypes, logical),
                                    isDirty: !!formDirty[logical],
                                    rawValue: raw === undefined ? null : raw,
                                    rawKey: rawKey,
                                    hasValue: raw !== undefined && raw !== null && raw !== "",
                                    options: options,
                                    lookupTarget: (attrType === "Lookup" || /Lookup|Owner|Customer|PartyList/i.test(attrType)) ? lookupKey : null,
                                    readOnlyAttr: !!attr.IsLogical
                                };
                            });
                            rows.sort(function (a, b) { return a.logical.localeCompare(b.logical); });
                            return rows;
                        });
                    };

                    loadFromWebApi()
                        .then(function (rows) {
                            showRows(rows, T("(via Web API)", "（来自 Web API）"));
                        })
                        .catch(function () {
                            showRows(fallbackRows(), T("(from the form; Web API unavailable)", "（来自表单；Web API 不可用）"));
                        });
                };

                var renderAllFieldsTable = function (rows) {
                    allFieldsRows = rows;
                    $("#fw-allfields-popup .fw-table th").removeClass("fw-sort-asc fw-sort-desc");
                    var $body = $("#fw-allfields-body").empty();
                    rows.forEach(function (row, rowIndex) {
                        var $tr = $("<tr></tr>").attr("data-row-index", String(rowIndex)).attr("data-logical", row.logical);
                        var $labelCell = $("<td></td>").attr("title", row.label || "").text(row.label || "");
                        if (row.onForm === false) {
                            $labelCell.append(" ").append($("<span class='fw-type-badge'></span>").text(T("Off-form", "表单外")));
                        }
                        $labelCell.appendTo($tr);
                        var $code = $("<code class='fw-copyable'></code>")
                            .attr("title", row.logical + " — " + T("Click to copy", "点击复制"))
                            .text(row.logical)
                            .on("click", function () {
                                var name = row.logical;
                                FormWorkbench.Utils.CopyText(name, null, function () {
                                    FormWorkbench.UI.ShowNotification(
                                        "Copied <b>\"" + FormWorkbench.Utils.EscapeHtml(name) + "\"</b> to clipboard.",
                                        "success",
                                        2600
                                    );
                                });
                            });
                        $("<td></td>").append($code).appendTo($tr);
                        var $valCell = $("<td class='fw-cell-wrap'></td>");
                        if (row.value === "") {
                            $("<span class='fw-muted-empty'></span>").text(T("(empty)", "（空）")).appendTo($valCell);
                        } else {
                            $valCell.attr("title", row.value).text(row.value);
                        }
                        $valCell.appendTo($tr);
                        $("<td></td>").append($("<span class='fw-type-badge'></span>").text(row.type || "")).appendTo($tr);
                        var $actCell = $("<td class='fw-td-actions'></td>");
                        if (row.logical !== "createdon" && row.logical !== "modifiedon") {
                            var $editBtn = $("<button type='button' class='fw-link-btn fw-af-edit'></button>")
                                .attr("title", T("Edit via Web API PATCH", "通过 Web API PATCH 修改"))
                                .text(T("Edit", "编辑"))
                                .on("click", function (ev) {
                                    ev.stopPropagation();
                                    beginInlineEdit($(this).closest("tr"), row);
                                });
                            $actCell.append($editBtn);
                        } else {
                            $actCell.append("<span class='fw-muted-empty'>—</span>");
                        }
                        $actCell.appendTo($tr);
                        $body.append($tr);
                    });
                    updateCountPill("#fw-allfields-count", rows.length, rows.length);
                };

                var toLocalInput = function (val, type) {
                    if (val === null || val === undefined || val === "") { return ""; }
                    if (/datetime/i.test(type || "")) {
                        try {
                            var d = new Date(val);
                            if (!isNaN(d.getTime())) {
                                var pad = function (n) { return n < 10 ? "0" + n : String(n); };
                                return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
                            }
                        } catch (e) { /* ignore */ }
                    }
                    return String(val);
                };

                var buildPatchValue = function (inputVal, row) {
                    var type = String(row.type || "").toLowerCase();
                    var trimmed = String(inputVal == null ? "" : inputVal);
                    if (trimmed === "" || trimmed === "__NULL__") {
                        return null;
                    }
                    if (type === "boolean") {
                        return trimmed === "__YES__" || trimmed === "true" || trimmed === "1";
                    }
                    if (type === "integer" || type === "bigint" || type === "picklist" || type === "state" || type === "status" || type === "optionset") {
                        var n = parseInt(trimmed, 10);
                        if (isNaN(n)) { throw new Error("Expected an integer for " + row.logical); }
                        return n;
                    }
                    if (type === "decimal" || type === "double" || type === "money") {
                        var f = parseFloat(trimmed);
                        if (isNaN(f)) { throw new Error("Expected a number for " + row.logical); }
                        return f;
                    }
                    if (type === "datetime") {
                        try {
                            return new Date(trimmed).toISOString();
                        } catch (e) {
                            throw new Error("Invalid date for " + row.logical);
                        }
                    }
                    return trimmed;
                };

                var beginInlineEdit = function ($tr, row) {
                    var $valCell = $tr.children("td").eq(2);
                    if ($tr.data("editing")) { return; }
                    $tr.data("editing", true);
                    $valCell.empty();
                    var $wrap = $("<span class='fw-inline-edit'></span>");
                    var $input;
                    var type = String(row.type || "").toLowerCase();
                    if (row.options && row.options.length) {
                        $input = $("<select></select>");
                        $input.append($("<option></option>").val("__NULL__").text(T("Set null", "设为 null")));
                        row.options.forEach(function (o) {
                            $input.append($("<option></option>").val(String(o.value)).text(o.value + " — " + o.label));
                        });
                        if (row.rawValue !== null && row.rawValue !== undefined) {
                            $input.val(String(row.rawValue));
                        }
                    } else if (type === "boolean") {
                        $input = $("<select></select>");
                        $input.append($("<option></option>").val("__NULL__").text(T("Set null", "设为 null")));
                        $input.append($("<option></option>").val("true").text("true / Yes"));
                        $input.append($("<option></option>").val("false").text("false / No"));
                        if (row.rawValue !== null && row.rawValue !== undefined) {
                            $input.val(String(!!row.rawValue));
                        }
                    } else if (/Lookup|Owner|Customer|PartyList/i.test(row.type || "")) {
                        $input = $("<input type='text'/>").attr("placeholder", "GUID").val(row.hasValue ? String(row.rawValue) : "");
                    } else if (/datetime/i.test(type)) {
                        $input = $("<input type='datetime-local'/>").val(toLocalInput(row.rawValue, row.type));
                    } else {
                        $input = $("<input type='text'/>").val(row.hasValue ? String(row.rawValue) : "");
                    }
                    $wrap.append($input);
                    var $ok = $("<button type='button' class='fw-link-btn fw-link-danger fw-af-save'></button>").text(T("PATCH", "保存")).attr("title", T("Send PATCH to Web API", "通过 Web API PATCH 保存"));
                    var $cancel = $("<button type='button' class='fw-link-btn fw-af-cancel'></button>").text(T("Cancel", "取消"));
                    $wrap.append($ok).append($cancel);
                    $valCell.append($wrap);
                    $input.trigger("focus");

                    var resetEdit = function () {
                        $tr.removeData("editing");
                        renderAllFieldsTableKeepFilter();
                    };
                    $cancel.on("click", function (ev) {
                        ev.stopPropagation();
                        resetEdit();
                    });
                    $ok.on("click", function (ev) {
                        ev.stopPropagation();
                        var patch;
                        try {
                            patch = buildPatchValue($input.val(), row);
                        } catch (err) {
                            FormWorkbench.UI.ShowNotification(T("Invalid value: ", "无效值：") + fwEscape(err.message), "error");
                            return;
                        }
                        var payload = {};
                        var applyPayload = function () {
                            if (/Lookup|Owner|Customer|PartyList/i.test(row.type || "")) {
                                if (patch !== null) {
                                    var guid = String(patch).replace(/[{}]/g, "");
                                    if (!/^[0-9a-fA-F-]{36}$/.test(guid)) {
                                        FormWorkbench.UI.ShowNotification(T("Lookup value must be a GUID.", "查找字段的值必须是 GUID。"), "warning");
                                        return Promise.resolve(null);
                                    }
                                    return fwResolveLookupBinding(allFieldsContext.entityName, row.logical, row.type).then(function (binding) {
                                        return fwGetEntitySetName(binding.targetEntity || binding.navProp.replace(/id$/i, "")).then(function (setName) {
                                            var set = binding.targetSet || setName || (binding.navProp.replace(/id$/i, "") + "s");
                                            payload[binding.navProp + "@odata.bind"] = "/" + set + "(" + guid + ")";
                                            return payload;
                                        });
                                    });
                                }
                                return fwResolveLookupBinding(allFieldsContext.entityName, row.logical, row.type).then(function (binding) {
                                    payload[binding.navProp] = null;
                                    return payload;
                                });
                            }
                            payload[row.logical] = patch;
                            return Promise.resolve(payload);
                        };
                        var envMatch = null;
                        var envRules = [];
                        try { envRules = JSON.parse((document.getElementById("fw-root") || { getAttribute: function () { return "[]"; } }).getAttribute("data-fw-env-rules") || "[]"); } catch (e) { envRules = []; }
                        envMatch = fwGetLib() && fwGetLib().matchEnvLabel ? fwGetLib().matchEnvLabel(window.location.hostname, envRules) : null;
                        var summary = row.label + " (" + row.logical + ") = " + (patch === null ? "null" : JSON.stringify(patch));
                        var message = T("PATCH this field via Web API?\n\n", "确定通过 Web API PATCH 修改该字段？\n\n") + summary +
                            (envMatch ? "\n\n[" + envMatch.label + "]" : "");
                        if (!window.confirm(message)) { return; }
                        $ok.prop("disabled", true).text("…");
                        applyPayload().then(function (readyPayload) {
                            if (!readyPayload) {
                                $ok.prop("disabled", false).text(T("PATCH", "保存"));
                                return null;
                            }
                            return fwGetEntitySetName(allFieldsContext.entityName).then(function (entitySetName) {
                                var path = encodeURIComponent(entitySetName) + "(" + encodeURIComponent(allFieldsContext.recordId) + ")";
                                return FormWorkbench.WebApi.fetchJson(path, {
                                    method: "PATCH",
                                    headers: { "Content-Type": "application/json", "If-Match": "*" },
                                    body: JSON.stringify(readyPayload)
                                });
                            });
                        }).then(function (done) {
                            if (done === null) { return; }
                            FormWorkbench.UI.ShowNotification(T("Field updated via PATCH.", "已通过 PATCH 更新字段。"), "success");
                            try {
                                if (Xrm && Xrm.Page && Xrm.Page.data && Xrm.Page.data.refresh) {
                                    Xrm.Page.data.refresh(true).catch(function () { });
                                }
                            } catch (e) { /* ignore */ }
                            closeAdvancedModal("#fw-allfields-popup");
                        }).catch(function (err) {
                            $ok.prop("disabled", false).text(T("PATCH", "保存"));
                            FormWorkbench.UI.ShowNotification(T("PATCH failed: ", "PATCH 失败：") + fwEscape(err && err.message ? err.message : err), "error", 7000);
                        });
                    });
                };

                var renderAllFieldsTableKeepFilter = function () {
                    var $tbody = $("#fw-allfields-body");
                    var $rows = $tbody.find("tr");
                    var byIndex = {};
                    $rows.each(function () {
                        var idx = parseInt($(this).attr("data-row-index"), 10);
                        if (!isNaN(idx) && allFieldsRows[idx]) { byIndex[idx] = $(this); }
                    });
                    renderAllFieldsTable(allFieldsRows);
                    applyAllFieldsFilter();
                };

                $("#fw-action-all-fields").click(function () {
                    try {
                        getAllFieldsAction();
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-allfields-filter, #fw-allfields-only-nonempty, #fw-allfields-only-dirty, #fw-allfields-only-offform, #fw-allfields-only-custom, #fw-allfields-prefix").on("input change", function () {
                    if (this.id === "fw-allfields-prefix") {
                        writeAllFieldsPrefix(this.value);
                    }
                    applyAllFieldsFilter();
                });

                $("#fw-allfields-open-maker").on("click", function () {
                    var entityName = allFieldsContext.entityName || fwGetEntityName();
                    if (!entityName) {
                        FormWorkbench.UI.ShowNotification(T("Open a record form first.", "请先打开一条记录表单。"), "warning");
                        return;
                    }
                    fwMakerEntityUrl(entityName, "columns").then(function (url) {
                        fwOpenUrl(url, T("Edit in Maker is only available in Power Apps online environments.", "在 Maker 中编辑仅在 Power Apps 在线环境中可用。"));
                    });
                });

                $("#fw-allfields-export-csv").on("click", function () {
                    var lib = fwGetLib();
                    var rows = allFieldsRows.filter(allFieldsFilterFn).map(function (r) {
                        return { DisplayName: r.label, LogicalName: r.logical, Value: r.value, Type: r.type };
                    });
                    if (!rows.length || !lib) {
                        FormWorkbench.UI.ShowNotification(T("Nothing to export.", "暂无可导出的数据。"), "warning");
                        return;
                    }
                    lib.download("all-fields.csv", lib.toCsv(rows), "text/csv;charset=utf-8");
                    FormWorkbench.UI.ShowNotification(T("Exported CSV.", "已导出 CSV。"), "success");
                });

                $("#fw-allfields-copy-md").on("click", function () {
                    var lib = fwGetLib();
                    var rows = allFieldsRows.filter(allFieldsFilterFn).map(function (r) {
                        return { DisplayName: r.label, LogicalName: r.logical, Value: r.value, Type: r.type };
                    });
                    if (!rows.length || !lib) {
                        FormWorkbench.UI.ShowNotification(T("Nothing to copy.", "暂无可复制的数据。"), "warning");
                        return;
                    }
                    fwCopy(lib.toMarkdownTable(rows), T("Markdown table", "Markdown 表格"));
                });

                $("#fw-allfields-copy-json").on("click", function () {
                    var payload = allFieldsRows.map(function (r) {
                        return { displayName: r.label, logicalName: r.logical, value: r.value, type: r.type };
                    });
                    FormWorkbench.Utils.CopyText(JSON.stringify(payload, null, 2), null,
                        function () { FormWorkbench.UI.ShowNotification(T("Field values copied as JSON.", "字段值已作为 JSON 复制。"), "success"); },
                        function () { FormWorkbench.UI.ShowNotification(T("Copy failed.", "复制失败。"), "error"); }
                    );
                });

                $("#fw-action-web-api").click(function () {
                    try {
                        var entityName = Xrm.Page.data.entity.getEntityName();
                        var recordId = String(Xrm.Page.data.entity.getId() || "").replace(/[{}]/g, "");
                        FormWorkbench.WebApi.fetchJson(
                            "EntityDefinitions(LogicalName='" + encodeURIComponent(entityName) + "')?$select=EntitySetName",
                            { annotations: true }
                        ).then(function (meta) {
                            var entitySetName = (meta && meta.EntitySetName) || (entityName + "s");
                            return FormWorkbench.WebApi.resolveBase().then(function (base) {
                                var url = base + "/" + encodeURIComponent(entitySetName) + "(" + encodeURIComponent(recordId) + ")";
                                FormWorkbench.UI.BuildOutputPopup(
                                    T("Web API endpoint", "Web API 地址"),
                                    T("OData endpoint of the current record.", "当前记录的 OData 接口地址。"),
                                    [{ label: "URL", value: url }]
                                );
                            });
                        }).catch(function (err) {
                            FormWorkbench.UI.ShowNotification(T("Could not resolve the entity set name: ", "无法解析实体集合名：") + (err && err.message ? err.message : err), "error");
                        });
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                var processTypeLabel = function (item) {
                    if (item.kind === "customapi") return T("Custom API", "自定义 API");
                    if (item.category === 0 && item.mode === 1) return T("Realtime Workflow", "实时工作流");
                    if (item.category === 0 && item.mode === 0) return T("Background Workflow", "后台工作流");
                    if (item.category === 2) return T("Business Rule", "业务规则");
                    if (item.category === 3) return T("Action", "操作");
                    if (item.category === 4) return T("Business Process Flow", "业务流程");
                    if (item.category === 5) return T("Cloud Flow", "云流");
                    return T("Process", "流程");
                };

                var processUrl = function (item) {
                    var base = "";
                    try { base = _getClientUrl(); } catch (e) { base = ""; }
                    if (!base) {
                        return "";
                    }
                    if (item.kind === "customapi") {
                        var appId = getAppIdFromUrl();
                        return base + "/main.aspx" + (appId ? "?appid=" + encodeURIComponent(appId) + "&" : "?")
                            + "forceUCI=1&newWindow=true&pagetype=entityrecord&etn=customapi&id=" + encodeURIComponent(item.id);
                    }
                    if (item.category === 2) {
                        return base + "/tools/systemcustomization/businessrules/businessRulesDesigner.aspx?BRlaunchpoint=BRGrid&id=%7B" + encodeURIComponent(item.id) + "%7D";
                    }
                    return base + "/sfa/workflow/edit.aspx?id=%7B" + encodeURIComponent(item.id) + "%7D";
                };

                var renderProcessesTable = function (items) {
                    processesState.rows = (items || []).map(function (it) {
                        return { Type: processTypeLabel(it), Name: it.name || it.id || "", Description: it.description || "", Status: it.status || "" };
                    });
                    $("#fw-processes-popup .fw-table th").removeClass("fw-sort-asc fw-sort-desc");
                    var $body = $("#fw-processes-body").empty();
                    if (!items.length) {
                        $("<tr></tr>").append($("<td colspan='4' class='fw-muted-empty'></td>").text(T("No processes found for this table.", "该实体未找到任何流程。"))).appendTo($body);
                        updateCountPill("#fw-processes-count", 0, 0);
                        return;
                    }
                    items.forEach(function (item) {
                        var $tr = $("<tr></tr>");
                        $("<td></td>").append($("<span class='fw-type-badge'></span>").text(processTypeLabel(item))).appendTo($tr);
                        var $nameCell = $("<td></td>");
                        var url = processUrl(item);
                        if (url) {
                            $("<a class='fw-link' target='_blank' rel='noopener noreferrer'></a>").attr("href", url).text(item.name || item.id).appendTo($nameCell);
                        } else {
                            $nameCell.text(item.name || item.id);
                        }
                        $tr.append($nameCell);
                        $("<td class='fw-cell-wrap'></td>").text(item.description || "").appendTo($tr);
                        var statusText = item.status || "";
                        var isActive = /activ|启用|激活/i.test(statusText);
                        var $statusCell = $("<td></td>");
                        if (statusText) {
                            $("<span class='fw-status-pill'></span>")
                                .addClass(isActive ? "fw-status-active" : "fw-status-neutral")
                                .text(statusText)
                                .appendTo($statusCell);
                        }
                        $tr.append($statusCell);
                        $body.append($tr);
                    });
                    updateCountPill("#fw-processes-count", items.length, items.length);
                };

                $("#fw-action-table-processes").click(function () {
                    try {
                        var entityName = Xrm.Page.data.entity.getEntityName();
                        var workflowRequest = FormWorkbench.WebApi.fetchJson(
                            "workflows?$select=workflowid,name,description,category,mode,statecode,statuscode,type&$filter=primaryentity eq '" + encodeURIComponent(entityName) + "' and statecode eq 1&$orderby=name",
                            { annotations: true }
                        ).then(function (data) {
                            return ((data && data.value) || []).map(function (w) {
                                return {
                                    kind: "workflow",
                                    id: w.workflowid,
                                    name: w.name,
                                    description: w.description || "",
                                    category: w.category,
                                    mode: w.mode,
                                    status: w["statecode@OData.Community.Display.V1.FormattedValue"]
                                        || w["statuscode@OData.Community.Display.V1.FormattedValue"]
                                        || w.statecode_Formatted
                                        || w.statuscode_Formatted
                                        || (w.statecode === 1 ? T("Activated", "已激活") : w.statecode === 0 ? T("Draft", "草稿") : "")
                                };
                            });
                        });
                        var customApiRequest = FormWorkbench.WebApi.fetchJson(
                            "customapis?$select=customapiid,uniquename,displayname,description,bindingtype&$filter=bindingtype eq 1 and boundentitylogicalname eq '" + encodeURIComponent(entityName) + "'&$orderby=uniquename",
                            { annotations: true }
                        ).then(function (data) {
                            return ((data && data.value) || []).map(function (a) {
                                return {
                                    kind: "customapi",
                                    id: a.customapiid,
                                    name: a.uniquename || a.displayname || a.customapiid,
                                    description: a.description || "",
                                    status: T("Active", "已启用")
                                };
                            });
                        }).catch(function () { return []; });

                        Promise.all([workflowRequest, customApiRequest]).then(function (groups) {
                            var items = groups[0].concat(groups[1]);
                            renderProcessesTable(items);
                            $("#fw-processes-filter").val("");
                            $("#fw-processes-desc").text(T("Workflows, business rules, cloud flows and custom APIs bound to this table.", "绑定到当前实体的工作流、业务规则、云流与自定义 API。") + " · " + entityName + " · " + items.length);
                            openAdvancedModal("#fw-processes-popup");
                        }).catch(function (err) {
                            FormWorkbench.UI.ShowNotification(T("Could not load processes: ", "无法加载实体流程：") + (err && err.message ? err.message : err), "error");
                        });
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-fill-min-values").click(function () {
                    try {
                        var filled = 0;
                        var skipped = 0;
                        var seen = {};
                        Xrm.Page.ui.controls.forEach(function (control) {
                            try {
                                var attr = control && control.getAttribute ? control.getAttribute() : null;
                                if (!attr || !attr.getRequiredLevel || typeof attr.getName !== "function") {
                                    return;
                                }
                                var name = attr.getName();
                                if (seen[name]) {
                                    return;
                                }
                                seen[name] = true;
                                var required = attr.getRequiredLevel ? attr.getRequiredLevel() : "none";
                                if (required !== "required" && required !== "recommended") {
                                    return;
                                }
                                var current = attr.getValue ? attr.getValue() : null;
                                if (current !== null && current !== undefined && current !== "" && !(Array.isArray(current) && current.length === 0)) {
                                    return;
                                }
                                var type = attr.getAttributeType ? attr.getAttributeType() : "string";
                                var newValue;
                                if (type === "optionset") {
                                    var options = control.getOptions ? control.getOptions() : [];
                                    var picked = null;
                                    for (var i = 0; i < options.length; i++) {
                                        if (options[i] && options[i].value !== null && options[i].value !== undefined && options[i].value !== -1) {
                                            picked = options[i].value;
                                            break;
                                        }
                                    }
                                    if (picked === null) {
                                        skipped++;
                                        return;
                                    }
                                    newValue = picked;
                                } else if (type === "boolean") {
                                    newValue = true;
                                } else if (type === "datetime") {
                                    newValue = new Date();
                                } else if (type === "integer" || type === "bigint" || type === "double" || type === "decimal" || type === "money") {
                                    newValue = 1;
                                } else if (type === "string" || type === "memo") {
                                    var sample = T("Test value", "测试值");
                                    var maxLen = (typeof attr.getMaxLength === "function") ? attr.getMaxLength() : 0;
                                    newValue = (maxLen && maxLen > 0 && sample.length > maxLen) ? sample.slice(0, maxLen) : sample;
                                } else {
                                    skipped++;
                                    return;
                                }
                                attr.setValue(newValue);
                                filled++;
                            } catch (e) { /* ignore single field */ }
                        });
                        if (filled > 0) {
                            FormWorkbench.UI.ShowNotification(
                                T("Filled " + filled + " required field(s).", "已填充 " + filled + " 个必填字段。") +
                                (skipped ? T(" Skipped " + skipped + " field(s) that need manual input.", " 跳过 " + skipped + " 个需手工填写的字段。") : ""),
                                "success"
                            );
                        } else if (skipped > 0) {
                            FormWorkbench.UI.ShowNotification(T("Could not fill " + skipped + " required field(s) automatically.", "有 " + skipped + " 个必填字段无法自动填充。"), "warning");
                        } else {
                            FormWorkbench.UI.ShowNotification(T("No empty required fields found.", "没有空的必填字段。"), "info");
                        }
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-refresh-subgrids").click(function () {
                    try {
                        var count = 0;
                        Xrm.Page.ui.controls.forEach(function (control) {
                            try {
                                if (control && control.getControlType && control.getControlType() === "subgrid" && control.refresh) {
                                    control.refresh();
                                    count++;
                                }
                            } catch (e) { /* ignore */ }
                        });
                        FormWorkbench.UI.ShowNotification(
                            count > 0 ? T("Refreshed " + count + " subgrid(s).", "已刷新 " + count + " 个子网格。") : T("No subgrids found on this form.", "当前表单没有子网格。"),
                            count > 0 ? "success" : "info"
                        );
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-refresh-no-save").click(function () {
                    try {
                        Xrm.Page.data.refresh(false);
                        if (!FormWorkbench._noSaveHookAdded) {
                            FormWorkbench._noSaveHookAdded = true;
                            try {
                                Xrm.Page.data.entity.addOnSave(function (econtext) {
                                    try {
                                        var args = econtext.getEventArgs();
                                        var mode = args.getSaveMode();
                                        if (mode === 70 || mode === 2) {
                                            args.preventDefault();
                                        }
                                    } catch (e) { /* ignore */ }
                                });
                            } catch (e) { /* ignore */ }
                        }
                        FormWorkbench.UI.ShowNotification(T("Form refreshed without saving. Auto-save is disabled for this page.", "已无保存刷新表单，当前页面自动保存已禁用。"), "success");
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                var getAppIdFromUrl = function () {
                    return fwGetAppIdFromUrl();
                };


                var openUciEntityList = function (entityName) {
                    var appId = getAppIdFromUrl();
                    var url = _getClientUrl() + "/main.aspx?" + (appId ? "appid=" + encodeURIComponent(appId) + "&" : "")
                        + "pagetype=entitylist&etn=" + encodeURIComponent(entityName);
                    window.open(url, "_blank", "noopener,noreferrer");
                };

                $("#fw-action-open-entity-list").click(function () {
                    try {
                        var defaultEntity = "";
                        try { defaultEntity = Xrm.Page.data.entity.getEntityName(); } catch (e) { defaultEntity = ""; }
                        FormWorkbench.UI.BuildInputPopup(
                            T("Open entity list", "打开实体列表"),
                            T("Open the list view of an entity by its logical name.", "按实体逻辑名打开列表视图。"),
                            [{ label: "Entity logical name", name: "entityname", defaultValue: defaultEntity }],
                            function (popupObj) {
                                var entityName = popupObj.Parameters.entityname.value ? popupObj.Parameters.entityname.value.trim().toLowerCase() : "";
                                if (!entityName) {
                                    FormWorkbench.UI.ShowNotification(T("Enter an entity logical name.", "请输入实体逻辑名。"), "warning");
                                    return;
                                }
                                openUciEntityList(entityName);
                            }
                        );
                    } catch (e) {
                        FormWorkbench.UI.ShowNotification(T("Could not open the entity list.", "无法打开实体列表。"), "error");
                    }
                });

                $("#fw-action-open-advanced-find").click(function () {
                    try {
                        window.open(_getClientUrl() + "/main.aspx?pagetype=advancedfind", "_blank", "noopener,noreferrer");
                    } catch (e) {
                        FormWorkbench.UI.ShowNotification(T("Could not open Advanced Find.", "无法打开高级查找。"), "warning");
                    }
                });

                $("#fw-action-open-form-editor").click(function () {
                    try {
                        var globalContext = Xrm.Utility && Xrm.Utility.getGlobalContext ? Xrm.Utility.getGlobalContext() : null;
                        var envId = "";
                        try { envId = globalContext.organizationSettings.bapEnvironmentId || ""; } catch (e) { envId = ""; }
                        var formId = "";
                        try { formId = Xrm.Page.ui.formSelector.getCurrentItem().getId(); } catch (e) { formId = ""; }
                        if (!envId || !formId) {
                            FormWorkbench.UI.ShowNotification(T("Form editor is only available in Power Apps online environments.", "表单设计器仅在 Power Apps 在线环境中可用。"), "warning");
                            return;
                        }
                        var cloud = FormWorkbench.Cloud.Detect(_getClientUrl());
                        if (!cloud.isOnline) {
                            FormWorkbench.UI.ShowNotification(T("Form editor is only available in Power Apps online environments (On-Premises does not have a maker portal).", "表单设计器仅在 Power Apps 在线环境中可用（本地部署环境没有 Maker 门户）。"), "warning");
                            return;
                        }
                        var entityName = Xrm.Page.data.entity.getEntityName();
                        fwResolveSolutionId().then(function (sol) {
                            var solId = sol.id || "Default";
                            var url = cloud.makerUrl + "/e/" + encodeURIComponent(envId) + "/s/" + encodeURIComponent(solId) + "/entity/" + encodeURIComponent(entityName) + "/form/edit/" + encodeURIComponent(formId);
                            window.open(url, "_blank", "noopener,noreferrer");
                        }).catch(function (err) {
                            FormWorkbench.UI.ShowNotification(T("Could not resolve the default solution: ", "无法解析默认解决方案：") + (err && err.message ? err.message : err), "error");
                        });
                    } catch (e) {
                        FormWorkbench.UI.ShowNotification(T("Could not open the form editor.", "无法打开表单设计器。"), "error");
                    }
                });

                $("#fw-action-system-jobs").click(function () {
                    try { openUciEntityList("asyncoperation"); } catch (e) { FormWorkbench.UI.ShowNotification(T("Could not open System Jobs.", "无法打开系统作业。"), "warning"); }
                });

                $("#fw-action-security").click(function () {
                    try { openUciEntityList("systemuser"); } catch (e) { FormWorkbench.UI.ShowNotification(T("Could not open the users list.", "无法打开用户列表。"), "warning"); }
                });

                $("#fw-action-mailboxes").click(function () {
                    try { openUciEntityList("mailbox"); } catch (e) { FormWorkbench.UI.ShowNotification(T("Could not open Mailboxes.", "无法打开邮箱列表。"), "warning"); }
                });

                $("#fw-action-home").click(function () {
                    try { window.open(_getClientUrl() + "/main.aspx", "_blank", "noopener,noreferrer"); } catch (e) { FormWorkbench.UI.ShowNotification(T("Could not open the home page.", "无法打开主页。"), "warning"); }
                });

                var addUrlParamAndNavigate = function (param, value) {
                    var url = new URL(window.location.href);
                    var existing = url.searchParams.getAll(param);
                    if (existing.indexOf(value) === -1) {
                        url.searchParams.append(param, value);
                    }
                    window.location.href = url.toString();
                };

                $("#fw-action-forms-monitor").click(function () { addUrlParamAndNavigate("monitor", "true"); });
                $("#fw-action-command-checker").click(function () { addUrlParamAndNavigate("ribbondebug", "true"); });
                $("#fw-action-disable-form-handlers").click(function () { addUrlParamAndNavigate("flags", "DisableFormHandlers=true"); });
                $("#fw-action-disable-business-rules").click(function () { addUrlParamAndNavigate("flags", "DisableFormHandlers=businessrule"); });
                $("#fw-action-disable-form-libraries").click(function () { addUrlParamAndNavigate("flags", "DisableFormLibraries=true"); });
                $("#fw-action-dark-mode").click(function () { addUrlParamAndNavigate("flags", "themeoption=darkmode"); });
                $("#fw-action-new-look").click(function () {
                    try {
                        var url = new URL(window.location.href);
                        var flags = url.searchParams.getAll("flags");
                        var hasNewLook = flags.some(function (f) { return /themeoption\s*=\s*newlook/i.test(f); });
                        if (hasNewLook) {
                            var remaining = flags.filter(function (f) { return !/themeoption\s*=\s*newlook/i.test(f); });
                            url.searchParams.delete("flags");
                            remaining.forEach(function (f) { url.searchParams.append("flags", f); });
                            FormWorkbench.UI.ShowNotification(T("New Look flag removed. Reloading…", "已移除现代外观参数，正在重载…"), "info");
                        } else {
                            url.searchParams.append("flags", "themeoption=newlook");
                            FormWorkbench.UI.ShowNotification(T("New Look flag added. Reloading…", "已添加现代外观参数，正在重载…"), "info");
                        }
                        window.location.href = url.toString();
                    } catch (e) {
                        FormWorkbench.UI.ShowNotification(T("Could not update the URL.", "无法更新 URL。"), "error");
                    }
                });
                $("#fw-action-page-checker").click(function () {
                    try {
                        var url = new URL(window.location.href);
                        var flags = url.searchParams.getAll("flags");
                        var hasChecker = flags.some(function (f) { return /pagechecker\s*=\s*true/i.test(f); });
                        if (!hasChecker) {
                            url.searchParams.append("flags", "pagechecker=true");
                        }
                        window.location.href = url.toString();
                    } catch (e) {
                        FormWorkbench.UI.ShowNotification(T("Could not update the URL.", "无法更新 URL。"), "error");
                    }
                });
                $("#fw-action-performance-center").off("click").on("click", function () {
                    try {
                        var performanceCenter = (typeof Mscrm !== "undefined" && Mscrm && Mscrm.Performance)
                            ? Mscrm.Performance.PerformanceCenter
                            : (Content && Content.Mscrm && Content.Mscrm.Performance ? Content.Mscrm.Performance.PerformanceCenter : null);
                        if (performanceCenter && typeof performanceCenter.get_instance === "function") {
                            performanceCenter.get_instance().TogglePerformanceResultsVisibility();
                            return;
                        }
                        // Fallback: reload the page with perf=true so the built-in Performance Center appears.
                        var url = new URL(window.location.href);
                        url.searchParams.set("perf", "true");
                        window.location.href = url.toString();
                    } catch (e) {
                        FormWorkbench.UI.ShowNotification("Performance Center isn't available in this client.", "warning");
                    }
                });

                $("#fw-action-clear-debug-flags").click(function () {
                    try {
                        var url = new URL(window.location.href);
                        var changed = false;
                        ["flags", "monitor", "ribbondebug", "perf"].forEach(function (key) {
                            if (url.searchParams.has(key)) {
                                url.searchParams.delete(key);
                                changed = true;
                            }
                        });
                        if (changed) {
                            window.location.href = url.toString();
                        } else {
                            FormWorkbench.UI.ShowNotification(T("No debug URL parameters to clear.", "没有需要清除的调试参数。"), "info");
                        }
                    } catch (e) {
                        FormWorkbench.UI.ShowNotification(T("Could not update the URL.", "无法更新 URL。"), "error");
                    }
                });

                var renderCustomCommands = function () {
                    $("#fw-section-custom").remove();
                    var root = document.getElementById("fw-root");
                    var raw = root ? root.getAttribute("data-fw-custom") : "";
                    var commands = [];
                    try { commands = raw ? JSON.parse(raw) : []; } catch (e) { commands = []; }
                    if (!Array.isArray(commands) || !commands.length) {
                        return;
                    }
                    var $scroller = $(".fw-dock .fw-scroller");
                    var $section = $("<ul class='fw-section' id='fw-section-custom'></ul>");
                    $("<li class='fw-section-title'></li>").text(T("Custom", "自定义")).appendTo($section);
                    var icon = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" focusable="false"><path d="M6 8l4 4-4 4"></path><path d="M12 16h6"></path></svg>';
                    commands.forEach(function (cmd, index) {
                        var $item = $("<li class='fw-item'></li>")
                            .attr("id", "fw-action-custom-" + index)
                            .attr("data-keywords", "custom command " + (cmd.name || ""))
                            .attr("title", T("Run custom command", "运行自定义命令") + ": " + (cmd.name || ""));
                        $("<span class='fw-ico' aria-hidden='true'></span>").html(icon).appendTo($item);
                        $("<span class='fw-txt'></span>").text(cmd.name || T("Custom command", "自定义命令")).appendTo($item);
                        $section.append($item);
                    });
                    $scroller.append($section);

                    $section.on("click", ".fw-item", function () {
                        var index = parseInt(String(this.id).replace("fw-action-custom-", ""), 10);
                        if (isNaN(index)) {
                            return;
                        }
                        Content = FormWorkbench.TargetFrame.GetContent();
                        Xrm = FormWorkbench.TargetFrame.GetXrm();
                        var context = { recordId: "", entityName: "", clientUrl: "" };
                        try {
                            if (Xrm && Xrm.Page && Xrm.Page.data && Xrm.Page.data.entity) {
                                context.entityName = Xrm.Page.data.entity.getEntityName() || "";
                                context.recordId = String(Xrm.Page.data.entity.getId() || "").replace(/[{}]/g, "");
                            }
                        } catch (e) { /* ignore */ }
                        try { context.clientUrl = _getClientUrl(); } catch (e) { /* ignore */ }
                        try {
                            var requestRoot = document.getElementById("fw-root");
                            if (requestRoot) {
                                requestRoot.setAttribute("data-fw-custom-request", JSON.stringify({ index: index, context: context }));
                            }
                            document.dispatchEvent(new Event("form-workbench:run-custom"));
                        } catch (e) {
                            FormWorkbench.UI.ShowNotification(T("Could not start the custom command.", "无法启动自定义命令。"), "error");
                        }
                        closeWorkbenchDock();
                    });
                };

                document.addEventListener("form-workbench:custom-result", function () {
                    var resultRoot = document.getElementById("fw-root");
                    var rawResponse = resultRoot ? resultRoot.getAttribute("data-fw-custom-response") : "";
                    if (resultRoot) {
                        resultRoot.removeAttribute("data-fw-custom-response");
                    }
                    var detail = {};
                    try {
                        detail = rawResponse ? JSON.parse(rawResponse) : {};
                    } catch (e) {
                        detail = { ok: false, error: "invalid response" };
                    }
                    if (detail.ok) {
                        var suffix = "";
                        if (detail.result !== null && detail.result !== undefined && detail.result !== "") {
                            suffix = ": <code>" + FormWorkbench.Utils.EscapeHtml(String(detail.result)) + "</code>";
                        }
                        FormWorkbench.UI.ShowNotification(T("Custom command finished", "自定义命令执行完成") + suffix, "success");
                    } else {
                        FormWorkbench.UI.ShowNotification(T("Custom command failed: ", "自定义命令执行失败：") + FormWorkbench.Utils.EscapeHtml(String(detail.error || T("unknown error", "未知错误"))), "error", 8000);
                    }
                });

                renderCustomCommands();

                /* ---------------- B6. Record Access ---------------- */

                var accessState = { entityName: "", recordId: "" };

                var accessPermissionBits = [
                    [1048576, "ReadAccess"], [2, "WriteAccess"], [16, "AppendAccess"], [32, "AppendToAccess"],
                    [32, "CreateAccess"], [65536, "DeleteAccess"], [262144, "ShareAccess"], [524288, "AssignAccess"]
                ];
                var ACCESS_MASK_LABELS = [
                    { bit: 1, label: "Read Access" },
                    { bit: 2, label: "Write Access" },
                    { bit: 4, label: "Assign Access" },
                    { bit: 16, label: "Share Access" }
                ];
                var accessMaskToText = function (mask) {
                    if (mask === null || mask === undefined) { return "None"; }
                    var text = String(mask).trim();
                    if (!text) { return "None"; }
                    // Dataverse returns AccessRights either as an integer bitmask or as a
                    // comma-separated enum string such as "ReadAccess, WriteAccess".
                    if (/[A-Za-z]/.test(text)) {
                        return text.split(",").map(function (part) {
                            return part.trim().replace(/Access$/, "") || part.trim();
                        }).filter(Boolean).join(" / ");
                    }
                    var m = Number(text) || 0;
                    var names = [];
                    // Dataverse AccessRights enum values: ReadAccess=1, WriteAccess=2, AppendAccess=4, AppendToAccess=16, CreateAccess=32, DeleteAccess=65536, ShareAccess=262144, AssignAccess=524288
                    var map = [
                        [1, "Read"], [2, "Write"], [4, "Append"], [16, "AppendTo"], [32, "Create"],
                        [65536, "Delete"], [262144, "Share"], [524288, "Assign"]
                    ];
                    map.forEach(function (p) {
                        if ((m & p[0]) === p[0]) { names.push(p[1]); }
                    });
                    return names.length ? names.join(" / ") : "None";
                };

                var renderAccess = function (data) {
                    var host = document.getElementById("fw-access-body");
                    if (!host) { return; }
                    var userAccess = data.UserAccess || {};
                    var accessMask = userAccess.AccessRights != null ? userAccess.AccessRights : userAccess.AccessMask;
                    var html = "<div class='fw-kv' style='margin-bottom:12px;'>";
                    html += "<div class='fw-kv-item'><span class='fw-kv-k'>" + fwEscape(T("User", "用户")) + "</span><span class='fw-kv-v'>" + fwEscape(data.UserName || data.UserId || "") + "</span></div>";
                    html += "<div class='fw-kv-item'><span class='fw-kv-k'>" + fwEscape(T("Privileges", "权限位")) + "</span><span class='fw-kv-v'>" + fwEscape(accessMaskToText(accessMask)) + " (mask " + fwEscape(accessMask == null ? "?" : String(accessMask)) + ")</span></div>";
                    html += "<div class='fw-kv-item'><span class='fw-kv-k'>" + fwEscape(T("Record", "记录")) + "</span><span class='fw-kv-v'>" + fwEscape((data.EntityName || accessState.entityName) + " " + (data.RecordId || accessState.recordId)) + "</span></div>";
                    html += "</div>";
                    html += "<p class='fw-panel-title'>" + fwEscape(T("Owner & Business Unit", "归属与业务部门")) + "</p>";
                    html += "<div class='fw-kv' style='margin-bottom:12px;'>";
                    html += "<div class='fw-kv-item'><span class='fw-kv-k'>" + fwEscape(T("Owner", "负责人")) + "</span><span class='fw-kv-v'>" + fwEscape(data.Owner || "(hidden or not readable)") + "</span></div>";
                    html += "<div class='fw-kv-item'><span class='fw-kv-k'>" + fwEscape(T("Owning Business Unit", "所属业务部门")) + "</span><span class='fw-kv-v'>" + fwEscape(data.OwningBusinessUnit || "(hidden or not readable)") + "</span></div>";
                    html += "</div>";
                    html += "<p class='fw-panel-title'>" + fwEscape(T("Sharing (principalobjectaccess)", "共享记录（principalobjectaccess）")) + "</p>";
                    var shares = data.Shares || [];
                    if (!shares.length) {
                        html += "<p class='fw-note'>" + fwEscape(T("No explicit sharing records found (or you cannot read principalobjectaccess).", "未找到显式共享记录（或无权读取 principalobjectaccess）。")) + "</p>";
                    } else {
                        html += "<div class='fw-table-wrap' style='max-height:180px;'><table class='fw-table'><thead><tr><th class='fw-th-plain'>" + fwEscape(T("Principal", "被共享主体")) + "</th><th class='fw-th-plain'>" + fwEscape(T("Access", "权限")) + "</th><th class='fw-th-plain'>" + fwEscape(T("Inherited", "继承")) + "</th></tr></thead><tbody>";
                        shares.forEach(function (s) {
                            html += "<tr><td>" + fwEscape(s.Principal || s.PrincipalId || "") + "</td><td>" + fwEscape(s.AccessText || accessMaskToText(s.AccessRightsMask)) + "</td><td>" + fwEscape(s.InheritedAccessRightsMask != null ? String(s.InheritedAccessRightsMask) : "") + "</td></tr>";
                        });
                        html += "</tbody></table></div>";
                    }
                    html += "<p class='fw-panel-title' style='margin-top:12px;'>" + fwEscape(T("Raw response", "原始响应")) + "</p>";
                    html += "<pre class='fw-code' style='max-height:150px;'>" + fwEscape(JSON.stringify(data.Raw, null, 2)) + "</pre>";
                    host.innerHTML = html;
                };

                var runRecordAccess = function () {
                    var entityName = accessState.entityName || fwGetEntityName();
                    var recordId = accessState.recordId || fwGetRecordId();
                    var manualUser = String($("#fw-access-user").val() || "").trim().replace(/[{}]/g, "");
                    var selected = getSelectedImpersonation("#fw-access-impersonate");
                    var targetUser = manualUser || selected || getCurrentUserId();
                    if (!entityName || !recordId) {
                        FormWorkbench.UI.ShowNotification(T("Open a record form first.", "请先打开一条记录表单。"), "warning");
                        return;
                    }
                    var host = document.getElementById("fw-access-body");
                    host.innerHTML = "<p class='fw-note'>" + fwEscape(T("Loading…", "加载中…")) + "</p>";
                    var callerHeader = {};
                    if (manualUser || selected) { callerHeader.MSCRMCallerID = targetUser; }
                    var request = function (path, useCaller) {
                        var opts = { annotations: true, headers: useCaller ? callerHeader : {} };
                        return FormWorkbench.WebApi.fetchJson(path, opts);
                    };
                    var userPath = "systemusers(" + encodeURIComponent(targetUser) + ")";
                    // RetrievePrincipalAccess is bound to systemuser and accepts Target as an @odata.id reference.
                    var targetParam = encodeURIComponent(JSON.stringify({ "@odata.id": "__ENTITYSET__(" + recordId + ")" }));
                    var boundAccessPromise = fwGetEntitySetName(entityName).then(function (entitySetName) {
                        var boundTarget = encodeURIComponent(JSON.stringify({ "@odata.id": entitySetName + "(" + recordId + ")" }));
                        return request(userPath + "/Microsoft.Dynamics.CRM.RetrievePrincipalAccess(Target=@p)?@p=" + boundTarget).catch(function () {
                            return request(userPath + "/Microsoft.Dynamics.CRM.RetrievePrincipalAccess(Target=@p)?@p=" + targetParam.replace("__ENTITYSET__", entitySetName));
                        });
                    });
                    var sharesPromise = fwGetEntitySetName(entityName).then(function (entitySetName) {
                        var sharedTarget = encodeURIComponent(JSON.stringify({ "@odata.id": entitySetName + "(" + recordId + ")" }));
                        return request("principalobjectaccessset?$select=principalid,accessrightsmask,inheritedaccessrightsmask,objectid,objecttypecode,principaltypecode&$filter=objectid eq " + recordId + " and objecttypecode eq '" + entityName + "'", false)
                            .catch(function () {
                                // RetrieveSharedPrincipalsAndAccess is an UNBOUND function (no Microsoft.Dynamics.CRM. prefix).
                                return request("RetrieveSharedPrincipalsAndAccess(Target=@p)?@p=" + sharedTarget, true);
                            })
                            .then(function (d) {
                                if (d && Array.isArray(d.value)) { return d.value; }
                                if (d && Array.isArray(d.PrincipalAccesses)) { return d.PrincipalAccesses.map(function (s) { var p = s.Principal || {}; return { principalid: p.Name || p.Id || "", accessrightsmask: s.AccessRights, inheritedaccessrightsmask: s.InheritedAccessRightsMask }; }); }
                                return null;
                            });
                    }).catch(function () { return null; });
                    var sharedPrincipalsPromise = fwGetEntitySetName(entityName).then(function (entitySetName) {
                        var sharedTarget = encodeURIComponent(JSON.stringify({ "@odata.id": entitySetName + "(" + recordId + ")" }));
                        return request("RetrieveSharedPrincipalsAndAccess(Target=@p)?@p=" + sharedTarget, true)
                            .then(function (d) { return (d && d.PrincipalAccesses) || []; })
                            .catch(function () { return []; });
                    }).catch(function () { return []; });
                    Promise.all([
                        boundAccessPromise.catch(function (err) { return { __err: err.message }; }),
                        fwGetEntitySetName(entityName).then(function (entitySetName) {
                            return request(encodeURIComponent(entitySetName) + "(" + encodeURIComponent(recordId) + ")?$select=_ownerid_value,_owningbusinessunit_value", true).catch(function () { return {}; });
                        }),
                        sharesPromise,
                        sharedPrincipalsPromise
                    ]).then(function (results) {
                        var rawAccess = results[0];
                        var record = results[1] || {};
                        var poa = results[2];
                        var sharedAccess = results[3] || [];
                        var mergedUserAccess = rawAccess && rawAccess.__err ? {} : rawAccess;
                        var shares = [];
                        if (Array.isArray(poa)) {
                            shares = poa.map(function (p) {
                                return { Principal: p.principalid, PrincipalId: p.principalid, AccessRightsMask: p.accessrightsmask, AccessText: accessMaskToText(p.accessrightsmask), InheritedAccessRightsMask: p.inheritedaccessrightsmask };
                            });
                        }
                        if (!shares.length && sharedAccess.length) {
                            shares = sharedAccess.map(function (s) {
                                var principal = s.Principal || {};
                                return {
                                    Principal: principal.Name || principal.LogicalName || principal.Id || "",
                                    PrincipalId: principal.Id || "",
                                    AccessRightsMask: s.AccessRights,
                                    AccessText: accessMaskToText(s.AccessRights),
                                    InheritedAccessRightsMask: s.InheritedAccessRightsMask
                                };
                            });
                        }
                        renderAccess({
                            UserName: targetUser,
                            UserId: targetUser,
                            EntityName: entityName,
                            RecordId: recordId,
                            UserAccess: mergedUserAccess,
                            Owner: record["_ownerid_value@OData.Community.Display.V1.FormattedValue"] || record._ownerid_value || "",
                            OwningBusinessUnit: record["_owningbusinessunit_value@OData.Community.Display.V1.FormattedValue"] || record._owningbusinessunit_value || "",
                            Shares: shares,
                            Raw: { RetrievePrincipalAccess: rawAccess, record: record, principalobjectaccess: poa, sharedPrincipals: sharedAccess }
                        });
                    }).catch(function (err) {
                        host.innerHTML = "<pre class='fw-code fw-code-err'></pre>";
                        host.firstChild.textContent = T("Could not load record access: ", "无法加载记录权限：") + (err && err.message ? err.message : err);
                    });
                };

                $("#fw-action-record-access").click(function () {
                    try {
                        if (!Xrm || !Xrm.Page || !Xrm.Page.data || !Xrm.Page.data.entity) {
                            FormWorkbench.Errors.WrongPageWarning();
                            return;
                        }
                        accessState = { entityName: fwGetEntityName(), recordId: fwGetRecordId() };
                        $("#fw-access-user").val(getCurrentUserId());
                        $("#fw-access-desc").text(T("Inspect the permissions, sharing and ownership of the current record for the current or a specified user.", "查看当前用户（或指定用户）对当前记录的权限、共享情况与归属。") + " · " + accessState.entityName);
                        var sel = document.getElementById("fw-access-impersonate");
                        if (sel) {
                            sel.innerHTML = "<option value=''>" + fwEscape(T("Signed-in user", "当前登录用户")) + "</option>";
                            readImpersonationUsers().forEach(function (u) {
                                sel.innerHTML += "<option value='" + fwEscape(u.id) + "'>" + fwEscape((u.name || u.id) + " (" + u.id + ")") + "</option>";
                            });
                        }
                        openAdvancedModal("#fw-access-popup");
                        runRecordAccess();
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });
                $("#fw-access-run").on("click", runRecordAccess);
                $("#fw-access-impersonate").on("change", function () {
                    if (this.value) { $("#fw-access-user").val(this.value); }
                });

                /* ---------------- B7. Environment & Context ---------------- */

                var contextSnapshot = null;

                var buildContextSnapshot = function () {
                    var snapshot = { environment: {}, context: {}, user: {}, roles: [], teams: [] };
                    var gs = {};
                    try {
                        if (Xrm && Xrm.Utility && Xrm.Utility.getGlobalContext) {
                            gs = Xrm.Utility.getGlobalContext().organizationSettings || {};
                        }
                    } catch (e) { gs = {}; }
                    var us = {};
                    try {
                        if (Xrm && Xrm.Utility && Xrm.Utility.getGlobalContext) {
                            us = Xrm.Utility.getGlobalContext().userSettings || {};
                        }
                    } catch (e) { us = {}; }
                    var clientUrl = fwGetClientUrl();
                    var cloud = fwGetCloud();
                    var envId = gs.bapEnvironmentId || "";
                    snapshot.environment = {
                        "Org Unique Name": gs.uniqueName || "",
                        "Org ID": gs.organizationId || "",
                        "BAP Environment ID": envId,
                        "Dynamics Version": gs.version || "",
                        "Client URL": clientUrl,
                        "Tenant ID": gs.tenantId || "",
                        "Cloud": cloud.cloud,
                        "Is Online": cloud.isOnline ? "Yes" : "No",
                        "Maker URL": cloud.makerUrl
                    };
                    var appId = getAppIdFromUrl();
                    var appName = "";
                    try {
                        if (gs.organizationSettings) { appName = gs.organizationSettings.appName || ""; }
                    } catch (e) { appName = ""; }
                    var formName = "";
                    try {
                        if (Xrm && Xrm.Page && Xrm.Page.ui && Xrm.Page.ui.formSelector && Xrm.Page.ui.formSelector.getCurrentItem) {
                            formName = Xrm.Page.ui.formSelector.getCurrentItem().getLabel ? Xrm.Page.ui.formSelector.getCurrentItem().getLabel() : "";
                        }
                    } catch (e) { formName = ""; }
                    var entityName = fwGetEntityName();
                    var etc = "";
                    try {
                        var qp = Xrm.Page.context && Xrm.Page.context.getQueryStringParameters ? Xrm.Page.context.getQueryStringParameters() : {};
                        etc = (qp && qp.etc) || "";
                        if (!etc && Xrm.Internal && Xrm.Internal.getEntityCode && entityName) { etc = Xrm.Internal.getEntityCode(entityName) || ""; }
                    } catch (e) { etc = ""; }
                    var formType = "";
                    try {
                        var ft = Xrm.Page.ui.getFormType ? Xrm.Page.ui.getFormType() : undefined;
                        formType = ft !== undefined && ft !== null ? String(ft) : "";
                    } catch (e) { formType = ""; }
                    snapshot.context = {
                        "App ID": appId,
                        "App Name": appName,
                        "Form ID": fwGetFormId(),
                        "Form Name": formName,
                        "Form Type": formType,
                        "Entity Logical Name": entityName,
                        "EntitySetName": "",
                        "Object Type Code": String(etc || ""),
                        "Record GUID": fwGetRecordId()
                    };
                    snapshot.user = {
                        "User ID": us.userId || getCurrentUserId(),
                        "User Name": us.userName || ""
                    };
                    return snapshot;
                };

                var contextJsonViewer = null;
                var contextView = "cards";

                var renderContextView = function () {
                    var host = document.getElementById("fw-context-body");
                    if (!host || !contextSnapshot) { return; }
                    if (contextView === "json") {
                        host.innerHTML = "";
                        contextJsonViewer = fwRenderJsonInto(host, contextSnapshot);
                        return;
                    }
                    var html = "<div class='fw-kv'>";
                    var groups = [
                        ["environment", T("Environment", "环境信息")],
                        ["context", T("Context", "当前上下文")],
                        ["user", T("User", "用户信息")]
                    ];
                    groups.forEach(function (g) {
                        var obj = contextSnapshot[g[0]] || {};
                        html += "<div class='fw-kv-group'>" + fwEscape(g[1]) + "</div>";
                        Object.keys(obj).forEach(function (k) {
                            html += "<div class='fw-kv-item fw-ctx-item' data-key='" + fwEscape(g[0] + "." + k) + "' data-value='" + fwEscape(obj[k]) + "' title='" + fwEscape(T("Double-click to copy", "双击复制")) + "'><span class='fw-kv-k'>" + fwEscape(k) + "</span><span class='fw-kv-v'>" + fwEscape(obj[k] || "(empty)") + "</span></div>";
                        });
                    });
                    html += "<div class='fw-kv-group'>" + fwEscape(T("Security Roles", "安全角色")) + "</div>";
                    if (contextSnapshot.roles.length) {
                        contextSnapshot.roles.forEach(function (r) {
                            html += "<div class='fw-kv-item fw-ctx-item' data-key='role' data-value='" + fwEscape(r.name || r.id) + "' data-role-id='" + fwEscape(r.id || "") + "' title='" + fwEscape(T("Double-click to copy; click to open the role record", "双击复制；单击打开角色记录")) + "'><span class='fw-kv-k'>Role</span><span class='fw-kv-v'>" + fwEscape(r.name || r.id) + "</span></div>";
                        });
                    } else {
                        html += "<div class='fw-kv-item'><span class='fw-kv-v'>(none / not loaded)</span></div>";
                    }
                    html += "<div class='fw-kv-group'>" + fwEscape(T("Teams", "团队")) + "</div>";
                    if (contextSnapshot.teams.length) {
                        contextSnapshot.teams.forEach(function (t) {
                            html += "<div class='fw-kv-item fw-ctx-item' data-key='team' data-value='" + fwEscape(t.name || t.id) + "'><span class='fw-kv-k'>Team</span><span class='fw-kv-v'>" + fwEscape(t.name || t.id) + "</span></div>";
                        });
                    } else {
                        html += "<div class='fw-kv-item'><span class='fw-kv-v'>(none / not loaded)</span></div>";
                    }
                    html += "</div>";
                    host.innerHTML = html;
                    host.querySelectorAll(".fw-ctx-item").forEach(function (node) {
                        node.addEventListener("dblclick", function () {
                            var val = node.getAttribute("data-value") || "";
                            fwCopy(val, val);
                            node.classList.add("fw-kv-copied");
                            setTimeout(function () { node.classList.remove("fw-kv-copied"); }, 700);
                        });
                        var roleId = node.getAttribute("data-role-id");
                        if (roleId) {
                            node.style.cursor = "pointer";
                            node.addEventListener("click", function () {
                                var appId = getAppIdFromUrl();
                                var url = fwGetClientUrl() + "/main.aspx?" + (appId ? "appid=" + encodeURIComponent(appId) + "&" : "") + "pagetype=entityrecord&etn=role&id=%7B" + encodeURIComponent(String(roleId).replace(/[{}]/g, "")) + "%7D";
                                window.open(url, "_blank", "noopener,noreferrer");
                            });
                        }
                    });
                };

                $("#fw-action-env-context").click(function () {
                    try {
                        contextSnapshot = buildContextSnapshot();
                        contextView = "cards";
                        $("#fw-context-tabs .fw-subtab").removeClass("fw-subtab-active").first().addClass("fw-subtab-active");
                        renderContextView();
                        openAdvancedModal("#fw-context-popup");
                        var uid = contextSnapshot.user["User ID"];
                        if (uid) {
                            fwGetEntitySetName(contextSnapshot.context["Entity Logical Name"] || "account").then(function (set) {
                                contextSnapshot.context["EntitySetName"] = set;
                                renderContextView();
                            }).catch(function () { /* ignore */ });
                            Promise.all([
                                FormWorkbench.WebApi.fetchJson("systemusers(" + encodeURIComponent(uid) + ")/systemuserroles_association?$select=name,roleid").then(function (d) { return (d && d.value) || []; }).catch(function () { return []; }),
                                FormWorkbench.WebApi.fetchJson("systemusers(" + encodeURIComponent(uid) + ")/teammembership_association?$select=name,teamid").then(function (d) { return (d && d.value) || []; }).catch(function () { return []; })
                            ]).then(function (res) {
                                contextSnapshot.roles = res[0];
                                contextSnapshot.teams = res[1];
                                if (contextView === "cards") { renderContextView(); }
                            });
                        }
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });
                $("#fw-context-tabs").on("click", ".fw-subtab", function () {
                    contextView = this.getAttribute("data-view");
                    $("#fw-context-tabs .fw-subtab").removeClass("fw-subtab-active");
                    $(this).addClass("fw-subtab-active");
                    renderContextView();
                });
                $("#fw-context-copy-json").on("click", function () {
                    fwCopy(JSON.stringify(contextSnapshot, null, 2), T("Context JSON", "上下文 JSON"));
                });

                /* ---------------- C2. Environment Variables ---------------- */

                var envVarsState = { list: [] };

                var envVarTypeLabel = function (t) {
                    var map = { "String": "Text", "Decimal": "Decimal", "Number": "Number", "Boolean": "Two options", "JSON": "JSON", "100000000": "Text", "100000001": "Decimal", "100000002": "Number", "100000003": "Two options", "100000006": "JSON" };
                    return map[t] || map[String(t)] || String(t == null ? "" : t);
                };

                var envVarsRender = function () {
                    var q = String($("#fw-envvars-filter").val() || "").trim().toLowerCase();
                    var rows = envVarsState.list.filter(function (v) {
                        if (!q) { return true; }
                        return (v.schemaname + " " + v.displayname + " " + v.type + " " + v.defaultValue + " " + v.currentValue).toLowerCase().indexOf(q) > -1;
                    });
                    var $body = $("#fw-envvars-body").empty();
                    if (!rows.length) {
                        $("<tr></tr>").append($("<td colspan='5' class='fw-muted-empty'></td>").text(T("No environment variables found.", "未找到环境变量。"))).appendTo($body);
                    }
                    rows.forEach(function (v) {
                        var $tr = $("<tr></tr>").attr("data-schema", v.schemaname);
                        $("<td></td>").append($("<code class='fw-copyable'></code>").text(v.schemaname).on("click", function () { fwCopy(v.schemaname, v.schemaname); })).appendTo($tr);
                        $("<td></td>").text(v.displayname || "").appendTo($tr);
                        $("<td></td>").append($("<span class='fw-type-badge'></span>").text(v.type)).appendTo($tr);
                        $("<td class='fw-cell-wrap'></td>").text(v.defaultValue).appendTo($tr);
                        var $cur = $("<td class='fw-cell-wrap'></td>");
                        $cur.append($("<span></span>").text(v.currentValue || T("(not set)", "（未设置）")));
                        var $edit = $("<button type='button' class='fw-link-btn'></button>").text(T("Edit", "修改")).css("margin-left", "6px").on("click", (function (envVar) {
                            return function () { beginEnvVarEdit(envVar, $cur); };
                        })(v));
                        $cur.append($edit);
                        $tr.append($cur);
                        $body.append($tr);
                    });
                    var countEl = document.getElementById("fw-envvars-count");
                    if (countEl) { countEl.textContent = rows.length + " / " + envVarsState.list.length; }
                };

                var beginEnvVarEdit = function (v, $cell) {
                    var envMatch = null;
                    try {
                        var rules = JSON.parse((document.getElementById("fw-root") || { getAttribute: function () { return "[]"; } }).getAttribute("data-fw-env-rules") || "[]");
                        if (fwGetLib() && fwGetLib().matchEnvLabel) { envMatch = fwGetLib().matchEnvLabel(window.location.hostname, rules); }
                    } catch (e) { envMatch = null; }
                    var currentText = v.currentRaw !== undefined && v.currentRaw !== null ? v.currentRaw : "";
                    if (envMatch) {
                        $("#fw-envvars-warn").text("⚠ " + T("You are about to change an environment variable in a " + envMatch.label + " environment.", "你正在修改环境变量：当前环境为 " + envMatch.label + "。")).removeClass("fw-hidden");
                    }
                    $cell.empty();
                    var $wrap = $("<span class='fw-inline-edit'></span>");
                    var $input;
                    if (v.rawType === "Boolean") {
                        $input = $("<select></select>").append($("<option value=''></option>").text(T("(not set)", "（未设置）"))).append("<option value='true'>true</option>").append("<option value='false'>false</option>");
                        $input.val(currentText === true || currentText === "true" ? "true" : currentText === false || currentText === "false" ? "false" : "");
                    } else {
                        $input = $("<input type='text'/>").val(currentText === null || currentText === undefined ? "" : String(currentText));
                    }
                    var $save = $("<button type='button' class='fw-link-btn fw-link-danger'></button>").text(T("Save", "保存"));
                    var $cancel = $("<button type='button' class='fw-link-btn'></button>").text(T("Cancel", "取消"));
                    $wrap.append($input).append($save).append($cancel);
                    $cell.append($wrap);
                    $input.trigger("focus");
                    $cancel.on("click", function () { envVarsRender(); });
                    $save.on("click", function () {
                        var raw = $input.val();
                        if (raw === "" && v.rawType !== "String") {
                            raw = null;
                        }
                        if (v.rawType === "Boolean" && raw !== null) {
                            raw = raw === "true";
                        }
                        if (v.rawType === "Number" || v.rawType === "Decimal") {
                            var num = parseFloat(raw);
                            if (isNaN(num)) {
                                FormWorkbench.UI.ShowNotification(T("Enter a valid number.", "请输入有效的数字。"), "warning");
                                return;
                            }
                            raw = num;
                        }
                        if (!window.confirm(T("Update the environment variable value for ", "确定更新环境变量当前值：") + v.schemaname + " ?" + (envMatch ? " [" + envMatch.label + "]" : ""))) {
                            return;
                        }
                        $save.prop("disabled", true).text("…");
                        var saveVar;
                        if (v.valueId) {
                            saveVar = FormWorkbench.WebApi.fetchJson("environmentvariablevalues(" + encodeURIComponent(v.valueId) + ")", {
                                method: "PATCH",
                                headers: { "Content-Type": "application/json", "If-Match": "*" },
                                body: JSON.stringify({ value: raw })
                            });
                        } else {
                            // No environmentvariablevalue row yet: create one linked to the definition.
                            var bind = { "environmentvariabledefinitionid@odata.bind": "/environmentvariabledefinitions(" + v.definitionId + ")" };
                            bind["@odata.type"] = "Microsoft.Dynamics.CRM.environmentvariablevalue";
                            bind.value = raw;
                            saveVar = FormWorkbench.WebApi.fetchJson("environmentvariablevalues", {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify(bind)
                            });
                        }
                        saveVar.then(function () {
                            FormWorkbench.UI.ShowNotification(T("Environment variable updated.", "环境变量已更新。"), "success");
                            loadEnvVars();
                        }).catch(function (err) {
                            $save.prop("disabled", false).text(T("Save", "保存"));
                            FormWorkbench.UI.ShowNotification(T("Update failed: ", "更新失败：") + fwEscape(err && err.message ? err.message : err), "error", 7000);
                        });
                    });
                };

                var loadEnvVars = function () {
                    $("#fw-envvars-body").empty().append("<tr><td colspan='5' class='fw-muted-empty'>" + fwEscape(T("Loading environment variables…", "正在加载环境变量…")) + "</td></tr>");
                    $("#fw-envvars-warn").addClass("fw-hidden");
                    Promise.all([
                        FormWorkbench.WebApi.fetchJson("environmentvariabledefinitions?$select=environmentvariabledefinitionid,schemaname,displayname,type,defaultvalue,description,isrequired&$orderby=schemaname&$top=500", { annotations: true }),
                        FormWorkbench.WebApi.fetchJson("environmentvariablevalues?$select=environmentvariablevalueid,schemaname,value,_environmentvariabledefinitionid_value&$top=500", { annotations: true })
                    ]).then(function (results) {
                        var defs = (results[0] && results[0].value) || [];
                        var vals = (results[1] && results[1].value) || [];
                        var valMap = {};
                        vals.forEach(function (v) {
                            var key = v._environmentvariabledefinitionid_value;
                            if (key) { valMap[key] = v; }
                        });
                        envVarsState.list = defs.map(function (d) {
                            var vv = valMap[d.environmentvariabledefinitionid];
                            var rawType = d["type@OData.Community.Display.V1.FormattedValue"] || d.type;
                            var typeLabel = envVarTypeLabel(d.type);
                            if (d["type@OData.Community.Display.V1.FormattedValue"]) { typeLabel = d["type@OData.Community.Display.V1.FormattedValue"]; }
                            return {
                                schemaKey: "fw.env." + d.schemaname,
                                definitionId: d.environmentvariabledefinitionid,
                                valueId: vv ? vv.environmentvariablevalueid : "",
                                schemaname: d.schemaname || "",
                                displayname: d.displayname || "",
                                type: typeLabel,
                                rawType: rawType,
                                defaultValue: d.defaultvalue === null || d.defaultvalue === undefined || d.defaultvalue === "" ? T("(none)", "（无）") : String(d.defaultvalue),
                                currentValue: vv && vv.value !== null && vv.value !== undefined && vv.value !== "" ? String(vv.value) : "",
                                currentRaw: vv ? vv.value : null,
                                valueType: "Microsoft.Dynamics.CRM.EnvironmentVariableValue"
                            };
                        });
                        // Filter to variables visible to the current solution context; keep all if none has values.
                        envVarsState.list = envVarsState.list.filter(function (v) { return v.definitionId; });
                        envVarsRender();
                    }).catch(function (err) {
                        $("#fw-envvars-body").empty().append("<tr><td colspan='5' class='fw-muted-empty fw-err-text'>" + fwEscape(T("Could not load environment variables: ", "无法加载环境变量：") + (err && err.message ? err.message : err)) + "</td></tr>");
                    });
                };

                $("#fw-action-env-vars").click(function () {
                    try {
                        envVarsState.list = [];
                        $("#fw-envvars-filter").val("");
                        $("#fw-envvars-desc").text(T("List every environment variable with schema name, type, default and current value; current values can be updated inline.", "列出所有环境变量的结构名称、类型、默认值与当前值，可直接修改当前值。"));
                        openAdvancedModal("#fw-envvars-popup");
                        loadEnvVars();
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });
                $("#fw-envvars-filter").on("input", envVarsRender);
                $("#fw-envvars-refresh").on("click", loadEnvVars);

                /* ---------------- C3. Solution Layers ---------------- */

                var layersState = { scope: "form", entityName: "", formId: "" };

                var renderLayers = function (items) {
                    var host = document.getElementById("fw-layers-body");
                    if (!host) { return; }
                    if (!items.length) {
                        host.innerHTML = "<p class='fw-note'>" + fwEscape(T("No component layers found. Component layers (msdyn_componentlayer) are a Power Platform online feature.", "未找到解决方案层。解决方案层（msdyn_componentlayer）是 Power Platform 在线环境特性。")) + "</p>";
                        return;
                    }
                    var html = "";
                    items.forEach(function (l, i) {
                        var cls = l.IsManaged ? "fw-layer-managed" : "fw-layer-unmanaged";
                        if (l.IsActive) { cls += " fw-layer-active"; }
                        html += "<div class='fw-layer-card " + cls + "'>";
                        html += "<span class='fw-layer-rank'>#" + (i + 1) + "</span>";
                        html += "<div style='flex:1 1 auto;min-width:0;'>";
                        html += "<div style='display:flex;gap:6px;align-items:center;flex-wrap:wrap;'>";
                        html += "<strong>" + fwEscape(l.SolutionName || l.SolutionId || "(Unknown solution)") + "</strong>";
                        html += "<span class='fw-type-badge'>" + fwEscape(l.IsManaged ? "Managed" : "Unmanaged") + "</span>";
                        if (l.IsActive) { html += "<span class='fw-status-pill fw-status-active'>Active Layer</span>"; }
                        if (l.ComponentName) { html += "<span class='fw-type-badge'>" + fwEscape(l.ComponentName) + "</span>"; }
                        html += "</div>";
                        html += "<div class='fw-note'>" + fwEscape([l.ComponentTypeName || l.ComponentType, l.LayerDescription || "", l.ModifiedOn ? fwFmtTime(l.ModifiedOn) : ""].filter(Boolean).join(" · ")) + "</div>";
                        html += "<div class='fw-note'>" + fwEscape((l.EntityName || "") + (l.ObjectId ? " · " + l.ObjectId : "")) + "</div>";
                        if (l.SolutionVersion) {
                            html += "<div class='fw-note'>" + fwEscape(T("Version: ", "版本：") + l.SolutionVersion) + "</div>";
                        }
                        html += "</div></div>";
                    });
                    host.innerHTML = html;
                };

                var loadLayers = function (scope) {
                    layersState.scope = scope;
                    $("#fw-layers-tabs .fw-subtab").removeClass("fw-subtab-active").filter(function () {
                        return $(this).attr("data-scope") === scope;
                    }).addClass("fw-subtab-active");
                    var host = document.getElementById("fw-layers-body");
                    host.innerHTML = "<p class='fw-note'>" + fwEscape(T("Loading solution layers…", "正在加载解决方案层…")) + "</p>";
                    var entityName = layersState.entityName;
                    // msdyn_componentlayers is a Virtual Table whose real columns are:
                    // msdyn_componentlayerid, msdyn_name, msdyn_solutioncomponentname, msdyn_solutionname,
                    // msdyn_publishername, msdyn_componentid, msdyn_order, msdyn_overwritetime.
                    var layerCols = "msdyn_componentlayerid,msdyn_name,msdyn_solutioncomponentname,msdyn_solutionname,msdyn_publishername,msdyn_componentid,msdyn_order,msdyn_overwritetime";
                    var buildLayerQuery = function (compName, compId) {
                        var flt = "msdyn_solutioncomponentname eq '" + compName + "'" + (compId ? " and msdyn_componentid eq '" + compId + "'" : "");
                        return "msdyn_componentlayers?$select=" + layerCols + "&$filter=" + flt;
                    };
                    var queries = [];
                    if (scope === "form" && layersState.formId) {
                        queries.push(buildLayerQuery("SystemForm", layersState.formId));
                    }
                    if (scope === "table") {
                        queries.push(buildLayerQuery("Entity", layersState.tableMetadataId || ""));
                    }
                    if (scope === "attribute" && layersState.attributeMetadataId) {
                        queries.push(buildLayerQuery("Attribute", layersState.attributeMetadataId));
                    }
                    var run = function (q) {
                        return FormWorkbench.WebApi.fetchJson(q, { annotations: true })
                            .catch(function () {
                                return FormWorkbench.WebApi.fetchJson(q.replace(/\$select=[^&]+&/, ""), { annotations: true });
                            })
                            .then(function (d) { return (d && d.value) || []; });
                    };
                    var fetchTableMeta = (scope === "table" && !layersState.tableMetadataId)
                        ? FormWorkbench.WebApi.fetchJson("EntityDefinitions(LogicalName='" + encodeURIComponent(entityName) + "')?$select=MetadataId", { annotations: true })
                            .then(function (meta) { return meta && meta.MetadataId ? meta.MetadataId : ""; }).catch(function () { return ""; })
                        : Promise.resolve(layersState.tableMetadataId || "");
                    fetchTableMeta.then(function (tableMetaId) {
                        if (tableMetaId) {
                            layersState.tableMetadataId = tableMetaId;
                            if (scope === "table") {
                                queries = [buildLayerQuery("Entity", tableMetaId)];
                            }
                        }
                        return Promise.all(queries.map(run));
                    }).then(function (groups) {
                        var raw = groups[0] || [];
                        var items = raw.map(function (l, idx) {
                            var solName = l["msdyn_solutionname@OData.Community.Display.V1.FormattedValue"] || l.msdyn_solutionname || "";
                            var isActive = solName === "Active";
                            var orderNum = l.msdyn_order == null ? (raw.length - idx) : l.msdyn_order;
                            return {
                                SolutionName: solName || (isActive ? "Active" : "(Unknown)"),
                                SolutionId: "",
                                SolutionVersion: "",
                                ComponentName: l.msdyn_name || l.msdyn_solutioncomponentname || l.msdyn_componentid || "",
                                ComponentTypeName: l.msdyn_solutioncomponentname || "",
                                IsManaged: !isActive && String(solName).toLowerCase() !== "default",
                                IsActive: isActive,
                                LayerDescription: l.msdyn_publishername || "",
                                ModifiedOn: l.msdyn_overwritetime || "",
                                EntityName: entityName,
                                ObjectId: l.msdyn_componentid || "",
                                Order: orderNum
                            };
                        });
                        items.sort(function (a, b) { return (Number(b.Order) || 0) - (Number(a.Order) || 0); });
                        renderLayers(items);
                    }).catch(function (err) {
                        host.innerHTML = "<pre class='fw-code fw-code-err'></pre>";
                        host.firstChild.textContent = T("Could not load solution layers: ", "无法加载解决方案层：") + (err && err.message ? err.message : err);
                    });
                };

                $("#fw-action-solution-layers").click(function () {
                    try {
                        layersState.entityName = fwGetEntityName();
                        layersState.formId = fwGetFormId();
                        layersState.tableMetadataId = "";
                        layersState.attributeMetadataId = "";
                        $("#fw-layers-desc").text(T("Managed / unmanaged layer stack and owning solutions for the current table or form.", "查看托管/非托管层堆叠顺序与所属解决方案。") + (layersState.entityName ? " · " + layersState.entityName : ""));
                        openAdvancedModal("#fw-layers-popup");
                        var scope = layersState.formId ? "form" : "table";
                        $("#fw-layers-tabs .fw-subtab").removeClass("fw-subtab-active").filter(function () {
                            return $(this).attr("data-scope") === scope;
                        }).addClass("fw-subtab-active");
                        loadLayers(scope);
                        // Resolve metadata ids lazily so table/attribute layers filter correctly.
                        FormWorkbench.WebApi.fetchJson("EntityDefinitions(LogicalName='" + encodeURIComponent(layersState.entityName) + "')?$select=MetadataId", { annotations: true })
                            .then(function (meta) { if (meta && meta.MetadataId) { layersState.tableMetadataId = meta.MetadataId; } })
                            .catch(function () { /* ignore */ });
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });
                $("#fw-layers-tabs").on("click", ".fw-subtab", function () {
                    var scope = this.getAttribute("data-scope");
                    if (scope === "attribute" && !layersState.attributeMetadataId) {
                        var host = document.getElementById("fw-layers-body");
                        host.innerHTML = "<p class='fw-note'>" + fwEscape(T("Enter a field logical name to inspect its layers.", "输入字段逻辑名以查看该字段的解决方案层。")) + "</p>" +
                            "<div class='fw-imp-row'><input id='fw-layers-field' class='fw-input fw-input-sm' placeholder='e.g. name' style='max-width:260px;'/><button type='button' class='fw-btn fw-btn-primary fw-btn-sm' id='fw-layers-attr-run'>" + fwEscape(T("Load layers", "加载层")) + "</button></div>";
                        $("#fw-layers-tabs .fw-subtab").removeClass("fw-subtab-active");
                        $(this).addClass("fw-subtab-active");
                        $("#fw-layers-attr-run").on("click", function () {
                            var field = String($("#fw-layers-field").val() || "").trim();
                            if (!field) { return; }
                            FormWorkbench.WebApi.fetchJson("EntityDefinitions(LogicalName='" + encodeURIComponent(layersState.entityName) + "')/Attributes(LogicalName='" + encodeURIComponent(field) + "')?$select=MetadataId", { annotations: true })
                                .then(function (meta) {
                                    if (!meta || !meta.MetadataId) { throw new Error(T("Field not found: ", "未找到字段：") + field); }
                                    layersState.attributeMetadataId = meta.MetadataId;
                                    loadLayers("attribute");
                                }).catch(function (err) {
                                    host.innerHTML = "<pre class='fw-code fw-code-err'></pre>";
                                    host.firstChild.textContent = err && err.message ? err.message : String(err);
                                });
                        });
                        return;
                    }
                    loadLayers(scope);
                });

                /* ---------------- C4. Table Metadata ---------------- */

                var metadataState = { entityName: "", tab: "relationships", cache: {} };

                var renderMetadata = function (tab, payload) {
                    var host = document.getElementById("fw-metadata-body");
                    if (!host) { return; }
                    if (typeof payload === "string") {
                        host.innerHTML = "<p class='fw-note'>" + fwEscape(payload) + "</p>";
                        return;
                    }
                    if (payload.error) {
                        host.innerHTML = "<pre class='fw-code fw-code-err'></pre>";
                        host.firstChild.textContent = payload.error;
                        return;
                    }
                    if (tab === "relationships") {
                        var rows = (payload.rows || []).slice();
                        var sortBy = metadataState.sort || { col: "name", asc: true };
                        rows.sort(function (a, b) {
                            var av = String(a[sortBy.col] || "").toLowerCase(), bv = String(b[sortBy.col] || "").toLowerCase();
                            var r = av.localeCompare(bv);
                            return sortBy.asc ? r : -r;
                        });
                        var sortCls = function (col) { return sortBy.col === col ? (sortBy.asc ? " fw-sort-asc" : " fw-sort-desc") : ""; };
                        var scopeHtml = "<div class='fw-chip-row fw-meta-sort'>" +
                            "<button type='button' class='fw-chip' data-sort='kind'>" + fwEscape(T("Type", "类型")) + "</button>" +
                            "<button type='button' class='fw-chip' data-sort='name'>" + fwEscape(T("Name", "关系名")) + "</button>" +
                            "<button type='button' class='fw-chip' data-sort='related'>" + fwEscape(T("Related Table", "关联表")) + "</button>" +
                            "<button type='button' class='fw-chip' data-sort='lookup'>" + fwEscape(T("Lookup / Intersect", "查找字段 / 交叉表")) + "</button>" +
                            "</div>";
                        if (!rows.length) { host.innerHTML = "<p class='fw-note'>" + fwEscape(T("No relationships found.", "未找到关系。")) + "</p>"; return; }
                        var html = scopeHtml + "<div class='fw-table-wrap fw-table-tall'><table class='fw-table'><thead><tr><th class='fw-th-plain'>" + fwEscape(T("Type", "类型")) + "</th><th class='fw-th-plain" + sortCls("name") + "'>" + fwEscape(T("Name", "关系名")) + "</th><th class='fw-th-plain'>" + fwEscape(T("Related Table", "关联表")) + "</th><th class='fw-th-plain'>" + fwEscape(T("Lookup / Intersect", "查找字段 / 交叉表")) + "</th><th class='fw-th-plain'>" + fwEscape(T("Cascade", "级联行为")) + "</th></tr></thead><tbody>";
                        rows.forEach(function (r) {
                            html += "<tr><td><span class='fw-type-badge'>" + fwEscape(r.kind) + "</span></td><td><code class='fw-copyable' title='" + fwEscape(T("Click to copy", "点击复制")) + "'>" + fwEscape(r.name) + "</code></td><td>" + fwEscape(r.related) + "</td><td>" + fwEscape(r.lookup) + "</td><td class='fw-cell-wrap'>" + fwEscape(r.cascade) + "</td></tr>";
                        });
                        html += "</tbody></table></div>";
                        host.innerHTML = html;
                        host.querySelectorAll(".fw-copyable").forEach(function (c) { c.addEventListener("click", function () { fwCopy(c.textContent, c.textContent); }); });
                        return;
                    }
                    if (tab === "keys") {
                        var keys = payload.rows || [];
                        if (!keys.length) { host.innerHTML = "<p class='fw-note'>" + fwEscape(T("No alternate keys defined on this table.", "该表未定义替代键。")) + "</p>"; return; }
                        var html2 = "<div class='fw-table-wrap fw-table-tall'><table class='fw-table'><thead><tr><th class='fw-th-plain'>" + fwEscape(T("Key Name", "键名称")) + "</th><th class='fw-th-plain'>" + fwEscape(T("Display Name", "显示名称")) + "</th><th class='fw-th-plain'>" + fwEscape(T("Attributes", "组成字段")) + "</th><th class='fw-th-plain'>" + fwEscape(T("Status", "状态")) + "</th></tr></thead><tbody>";
                        keys.forEach(function (k) {
                            html2 += "<tr><td>" + fwEscape(k.name) + "</td><td>" + fwEscape(k.display) + "</td><td><code>" + fwEscape(k.attributes) + "</code></td><td>" + fwEscape(k.status) + "</td></tr>";
                        });
                        html2 += "</tbody></table></div>";
                        host.innerHTML = html2;
                        return;
                    }
                    if (tab === "calculated") {
                        var cols = payload.rows || [];
                        if (!cols.length) { host.innerHTML = "<p class='fw-note'>" + fwEscape(T("No calculated, rollup or formula columns found on this table.", "该表没有找到计算列、汇总列或 Formula 列。")) + "</p>"; return; }
                        var htmlCalc = "<div class='fw-table-wrap fw-table-tall'><table class='fw-table'><thead><tr><th class='fw-th-plain'>" + fwEscape(T("Logical Name", "逻辑名")) + "</th><th class='fw-th-plain'>" + fwEscape(T("Type", "类型")) + "</th><th class='fw-th-plain'>" + fwEscape(T("Definition", "定义")) + "</th></tr></thead><tbody>";
                        cols.forEach(function (c) {
                            htmlCalc += "<tr><td><code class='fw-copyable'>" + fwEscape(c.logical) + "</code></td><td><span class='fw-type-badge'>" + fwEscape(c.kind) + "</span></td><td class='fw-cell-wrap'><pre class='fw-code' style='max-height:120px;margin:0;'>" + fwEscape(c.definition || "(empty)") + "</pre></td></tr>";
                        });
                        htmlCalc += "</tbody></table></div>";
                        host.innerHTML = htmlCalc;
                        host.querySelectorAll(".fw-copyable").forEach(function (c) { c.addEventListener("click", function () { fwCopy(c.textContent, c.textContent); }); });
                        return;
                    }
                    if (tab === "dependencies") {
                        var deps = payload.rows || [];
                        if (!deps.length) { host.innerHTML = "<p class='fw-note'>" + fwEscape(T("No dependencies found for this field.", "未找到该字段的依赖项。")) + "</p>"; return; }
                        var html4 = "<div class='fw-table-wrap fw-table-tall'><table class='fw-table'><thead><tr><th class='fw-th-plain'>" + fwEscape(T("Type", "类型")) + "</th><th class='fw-th-plain'>" + fwEscape(T("Component", "组件")) + "</th><th class='fw-th-plain'>" + fwEscape(T("Solution", "解决方案")) + "</th></tr></thead><tbody>";
                        deps.forEach(function (d) {
                            html4 += "<tr><td><span class='fw-type-badge'>" + fwEscape(d.kind) + "</span></td><td><code>" + fwEscape(d.component) + "</code></td><td>" + fwEscape(d.solution) + "</td></tr>";
                        });
                        html4 += "</tbody></table></div>";
                        host.innerHTML = html4;
                        return;
                    }
                };

                var loadMetadataTab = function (tab) {
                    metadataState.tab = tab;
                    $("#fw-metadata-tabs .fw-subtab").removeClass("fw-subtab-active").filter(function () {
                        return $(this).attr("data-tab") === tab;
                    }).addClass("fw-subtab-active");
                    var entityName = metadataState.entityName;
                    var host = document.getElementById("fw-metadata-body");
                    var hint = document.getElementById("fw-metadata-hint");
                    if (hint) { hint.textContent = ""; }
                    if (metadataState.cache[tab]) {
                        renderMetadata(tab, metadataState.cache[tab]);
                        return;
                    }
                    host.innerHTML = "<p class='fw-note'>" + fwEscape(T("Loading…", "加载中…")) + "</p>";
                    var enc = encodeURIComponent(entityName);
                    if (tab === "relationships") {
                        Promise.all([
                            FormWorkbench.WebApi.fetchJson("EntityDefinitions(LogicalName='" + enc + "')/OneToManyRelationships?$select=SchemaName,ReferencingEntity,ReferencingEntityNavigationPropertyName,ReferencingAttribute,ReferencedEntity,CascadeConfiguration,IsCustomRelationship", { annotations: true }),
                            FormWorkbench.WebApi.fetchJson("EntityDefinitions(LogicalName='" + enc + "')/ManyToOneRelationships?$select=SchemaName,ReferencingEntity,ReferencingEntityNavigationPropertyName,ReferencingAttribute,ReferencedEntity,CascadeConfiguration,IsCustomRelationship", { annotations: true }),
                            FormWorkbench.WebApi.fetchJson("EntityDefinitions(LogicalName='" + enc + "')/ManyToManyRelationships?$select=SchemaName,Entity1LogicalName,Entity2LogicalName,IntersectEntityName,IsCustomRelationship", { annotations: true }).catch(function () { return {}; })
                        ]).then(function (res) {
                            var rows = [];
                            var cascadeText = function (c) {
                                if (!c) { return ""; }
                                return ["Assign", "Delete", "Merge", "Reparent", "Share", "Unshare"].map(function (k) {
                                    return k + ":" + String(c[k] || "").replace(/Cascade$/, "").replace(/^No/, "No");
                                }).join(" / ");
                            };
                            ((res[0] && res[0].value) || []).forEach(function (r) {
                                rows.push({ kind: "1:N", name: r.SchemaName || "", related: r.ReferencingEntity || "", lookup: r.ReferencingAttribute || "", cascade: cascadeText(r.CascadeConfiguration) });
                            });
                            ((res[1] && res[1].value) || []).forEach(function (r) {
                                rows.push({ kind: "N:1", name: r.SchemaName || "", related: r.ReferencedEntity || "", lookup: r.ReferencingAttribute || "", cascade: cascadeText(r.CascadeConfiguration) });
                            });
                            ((res[2] && res[2].value) || []).forEach(function (r) {
                                rows.push({ kind: "N:N", name: r.SchemaName || "", related: [r.Entity1LogicalName, r.Entity2LogicalName].filter(Boolean).join(" ↔ "), lookup: r.IntersectEntityName || "", cascade: "" });
                            });
                            rows.sort(function (a, b) { return a.name.localeCompare(b.name); });
                            metadataState.cache[tab] = { rows: rows };
                            renderMetadata(tab, metadataState.cache[tab]);
                        }).catch(function (err) {
                            metadataState.cache[tab] = { error: T("Could not load relationships: ", "无法加载关系：") + (err && err.message ? err.message : err) };
                            renderMetadata(tab, metadataState.cache[tab]);
                        });
                        return;
                    }
                    if (tab === "keys") {
                        FormWorkbench.WebApi.fetchJson("EntityDefinitions(LogicalName='" + enc + "')/Keys?$select=LogicalName,DisplayName,EntityKeyIndexStatus,SchemaName,KeyAttributes", { annotations: true }).then(function (data) {
                            var rows = ((data && data.value) || []).map(function (k) {
                                return {
                                    name: k.SchemaName || k.LogicalName || "",
                                    display: (k.DisplayName && k.DisplayName.UserLocalizedLabel && k.DisplayName.UserLocalizedLabel.Label) || "",
                                    attributes: (k.KeyAttributes || []).join(", "),
                                    status: k["EntityKeyIndexStatus@OData.Community.Display.V1.FormattedValue"] || k.EntityKeyIndexStatus || ""
                                };
                            });
                            metadataState.cache[tab] = { rows: rows };
                            renderMetadata(tab, metadataState.cache[tab]);
                        }).catch(function (err) {
                            metadataState.cache[tab] = { error: T("Could not load alternate keys: ", "无法加载替代键：") + (err && err.message ? err.message : err) };
                            renderMetadata(tab, metadataState.cache[tab]);
                        });
                        return;
                    }
                    if (tab === "calculated") {
                        fwFetchCalculatedAttributes(metadataState.entityName).then(function (rows) {
                            metadataState.cache[tab] = { rows: rows };
                            renderMetadata(tab, metadataState.cache[tab]);
                        }).catch(function (err) {
                            metadataState.cache[tab] = { error: T("Could not load calculated columns: ", "无法加载计算列：") + (err && err.message ? err.message : err) };
                            renderMetadata(tab, metadataState.cache[tab]);
                        });
                        return;
                    }
                    if (tab === "dependencies") {
                        host.innerHTML = "<p class='fw-note'>" + fwEscape(T("Enter a field logical name to query RetrieveDependenciesForDelete.", "输入字段逻辑名以调用 RetrieveDependenciesForDelete 查询依赖项。")) + "</p>" +
                            "<div class='fw-imp-row'><input id='fw-metadata-field' class='fw-input fw-input-sm' placeholder='e.g. name' style='max-width:260px;'/><button type='button' class='fw-btn fw-btn-primary fw-btn-sm' id='fw-metadata-run-dep'>" + fwEscape(T("Find dependencies", "查询依赖")) + "</button></div><div id='fw-metadata-dep-result'></div>";
                        var input = document.getElementById("fw-metadata-field");
                        if (hint) { hint.textContent = "RetrieveDependenciesForDelete"; }
                        document.getElementById("fw-metadata-run-dep").addEventListener("click", function () {
                            var field = String(input.value || "").trim();
                            if (!field) { return; }
                            var resultHost = document.getElementById("fw-metadata-dep-result");
                            resultHost.innerHTML = "<p class='fw-note'>" + fwEscape(T("Loading…", "加载中…")) + "</p>";
                            var payload = { ObjectId: { "@odata.type": "Microsoft.Dynamics.CRM.EntityMetadata", "MetadataId": "", "LogicalName": entityName }, ComponentType: 2 };
                            // RetrieveDependenciesForDelete requires the attribute's metadata id; resolve it first.
                            FormWorkbench.WebApi.fetchJson("EntityDefinitions(LogicalName='" + enc + "')/Attributes(LogicalName='" + encodeURIComponent(field) + "')?$select=MetadataId,LogicalName", { annotations: true }).then(function (attr) {
                                if (!attr || !attr.MetadataId) { throw new Error("Field not found: " + field); }
                                // RetrieveDependenciesForDelete is an UNBOUND function (no Microsoft.Dynamics.CRM. prefix).
                                return FormWorkbench.WebApi.fetchJson("RetrieveDependenciesForDelete(ObjectId=@p1,ComponentType=@p2)?@p1=" + encodeURIComponent(attr.MetadataId) + "&@p2=2");
                            }).then(function (res) {
                                var deps = (res && res.EntityCollection && res.EntityCollection.Entities) || (res && res.value) || [];
                                var rows = deps.map(function (d) {
                                    var typeName = d.DependentComponentType === 1 ? "Entity" : d.DependentComponentType === 2 ? "Attribute" : d.DependentComponentType === 10 ? "View" : d.DependentComponentType === 60 ? "Form" : d.DependentComponentType === 24 ? "Workflow" : d.DependentComponentType === 92 ? "WebResource" : d.DependentComponentType === 300 ? "CanvasApp" : "Component(" + d.DependentComponentType + ")";
                                    return {
                                        kind: typeName,
                                        component: d.DependentComponentObjectId || "",
                                        solution: (d.RequiredSolutionName || d.DependentSolutionId || "")
                                    };
                                });
                                metadataState.cache[tab] = { rows: rows };
                                renderMetadata(tab, metadataState.cache[tab]);
                            }).catch(function (err) {
                                resultHost.innerHTML = "<pre class='fw-code fw-code-err'></pre>";
                                resultHost.firstChild.textContent = (err && err.message ? err.message : String(err));
                            });
                        });
                        return;
                    }
                };

                $("#fw-action-table-metadata").click(function () {
                    try {
                        if (!Xrm || !Xrm.Page || !Xrm.Page.data || !Xrm.Page.data.entity) {
                            FormWorkbench.Errors.WrongPageWarning();
                            return;
                        }
                        metadataState.entityName = fwGetEntityName();
                        metadataState.cache = {};
                        $("#fw-metadata-desc").text(T("Relationships, alternate keys, calculated / rollup / formula columns and field dependencies.", "关系、替代键、计算/汇总/公式列与字段依赖。") + " · " + metadataState.entityName);
                        openAdvancedModal("#fw-metadata-popup");
                        loadMetadataTab("relationships");
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });
                $("#fw-metadata-tabs").on("click", ".fw-subtab", function () {
                    var tab = this.getAttribute("data-tab");
                    if (tab === "tableinfo") { return; } // handled by pane-features.js
                    loadMetadataTab(tab);
                });
                $("#fw-metadata-body").on("click", ".fw-meta-sort .fw-chip", function () {
                    var col = this.getAttribute("data-sort");
                    if (!metadataState.sort || metadataState.sort.col !== col) {
                        metadataState.sort = { col: col, asc: true };
                    } else {
                        metadataState.sort.asc = !metadataState.sort.asc;
                    }
                    renderMetadata("relationships", metadataState.cache.relationships);
                });

                /* ---------------- C5. Code Snippets ---------------- */

                var snippetsState = { lang: "csharp", attrs: [], entityName: "", entitySetName: "" };

                var genCSharpConstants = function () {
                    var cls = String(snippetsState.entityName || "entity").split("_").map(function (p) { return p.charAt(0).toUpperCase() + p.slice(1); }).join("");
                    var lines = ["// Generated by Form Workbench for Dataverse", "public static class " + cls + "Constants", "{", "    public const string EntityLogicalName = \"" + snippetsState.entityName + "\";", "    public const string EntitySetName = \"" + snippetsState.entitySetName + "\";", ""];
                    snippetsState.attrs.forEach(function (a) {
                        var prop = String(a.logical).replace(/_([a-z0-9])/g, function (_, c) { return c.toUpperCase(); });
                        lines.push("    public const string " + prop.charAt(0).toUpperCase() + prop.slice(1) + " = \"" + a.logical + "\";");
                    });
                    lines.push("}");
                    return lines.join("\n");
                };

                var genCSharpEnums = function () {
                    var lines = ["// Generated by Form Workbench for Dataverse", "namespace Generated.Enums", "{"];
                    snippetsState.attrs.filter(function (a) { return a.options && a.options.length; }).forEach(function (a) {
                        var name = String(a.logical).split("_").map(function (p) { return p.charAt(0).toUpperCase() + p.slice(1); }).join("");
                        lines.push("    public enum " + name);
                        lines.push("    {");
                        var seen = {};
                        a.options.forEach(function (o) {
                            var member = toEnumMember(o.label) || ("Value" + o.value);
                            if (seen[member]) { member = member + "_" + String(o.value); }
                            seen[member] = true;
                            lines.push("        " + member + " = " + o.value + ",");
                        });
                        lines.push("    }");
                    });
                    lines.push("}");
                    return lines.join("\n");
                };

                var genTypeScript = function () {
                    var iface = String(snippetsState.entityName || "entity").split("_").map(function (p) { return p.charAt(0).toUpperCase() + p.slice(1); }).join("");
                    var lines = ["// Generated by Form Workbench for Dataverse", "export interface I" + iface + " {"];
                    var tsType = function (t) {
                        if (/String|Memo|Lookup|Uniqueidentifier|DateTime/i.test(t || "")) { return "string"; }
                        if (/Integer|BigInt|Picklist|State|Status/i.test(t || "")) { return "number"; }
                        if (/Decimal|Double|Money/i.test(t || "")) { return "number"; }
                        if (/Boolean/i.test(t || "")) { return "boolean"; }
                        return "unknown";
                    };
                    snippetsState.attrs.forEach(function (a) {
                        lines.push("    " + a.logical + "?: " + tsType(a.type) + ";");
                    });
                    lines.push("}");
                    lines.push("");
                    snippetsState.attrs.filter(function (a) { return a.options && a.options.length; }).forEach(function (a) {
                        var name = String(a.logical).split("_").map(function (p) { return p.charAt(0).toUpperCase() + p.slice(1); }).join("");
                        lines.push("export enum " + name + " {");
                        var seen = {};
                        a.options.forEach(function (o) {
                            var member = toEnumMember(o.label) || ("Value" + o.value);
                            if (seen[member]) { member = member + "_" + String(o.value); }
                            seen[member] = true;
                            var num = Number(o.value);
                            lines.push("    " + member + " = " + (isNaN(num) ? JSON.stringify(o.value) : num) + ",");
                        });
                        lines.push("}");
                        lines.push("");
                    });
                    return lines.join("\n");
                };

                var genWebApi = function () {
                    var select = snippetsState.attrs.slice(0, 12).map(function (a) { return a.logical; }).join(",");
                    var entitySet = snippetsState.entitySetName || "accounts";
                    var recordId = fwGetRecordId() || "00000000-0000-0000-0000-000000000000";
                    return [
                        "// Generated by Form Workbench for Dataverse",
                        "// 1) Xrm.WebApi.retrieveRecord",
                        "Xrm.WebApi.retrieveRecord(\"" + snippetsState.entityName + "\", \"<recordId>\", \"?$select=" + select + "\")",
                        "    .then(result => console.log(result));",
                        "",
                        "// 2) Xrm.WebApi.updateRecord",
                        "Xrm.WebApi.updateRecord(\"" + snippetsState.entityName + "\", \"<recordId>\", {",
                        "    // \"fieldname\": \"value\"",
                        "}).then(result => console.log(result));",
                        "",
                        "// 3) fetch / OData query",
                        "const base = Xrm.Utility.getGlobalContext().getClientUrl();",
                        "fetch(base + \"/api/data/v9.2/" + entitySet + "?$select=" + select + "&$top=10\", {",
                        "    headers: { \"OData-MaxVersion\": \"4.0\", \"OData-Version\": \"4.0\", \"Accept\": \"application/json\", \"Prefer\": \"odata.include-annotations=\\\"*\\\"\" }",
                        "}).then(r => r.json()).then(console.log);",
                        "",
                        "// 4) Current record endpoint: " + entitySet + "(" + recordId + ")"
                    ].join("\n");
                };

                var snippetsRender = function () {
                    var code = "";
                    if (snippetsState.lang === "csharp") { code = genCSharpConstants(); }
                    else if (snippetsState.lang === "csharp-enum") { code = genCSharpEnums(); }
                    else if (snippetsState.lang === "ts") { code = genTypeScript(); }
                    else { code = genWebApi(); }
                    var pre = document.getElementById("fw-snippets-code");
                    if (pre) { pre.textContent = code; }
                };

                $("#fw-action-code-snippets").click(function () {
                    try {
                        if (!Xrm || !Xrm.Page || !Xrm.Page.data || !Xrm.Page.data.entity) {
                            FormWorkbench.Errors.WrongPageWarning();
                            return;
                        }
                        var entityName = fwGetEntityName();
                        snippetsState = { lang: "csharp", attrs: [], entityName: entityName, entitySetName: "" };
                        $("#fw-snippets-tabs .fw-subtab").removeClass("fw-subtab-active").first().addClass("fw-subtab-active");
                        $("#fw-snippets-code").text(T("Loading metadata…", "正在加载元数据…"));
                        $("#fw-snippets-desc").text(T("Generate C#, TypeScript and Web API snippets from the current table, fields and option sets.", "基于当前表、字段与选项集生成 C# / TypeScript / Web API 代码。") + " · " + entityName);
                        openAdvancedModal("#fw-snippets-popup");
                        Promise.all([
                            FormWorkbench.WebApi.fetchJson("EntityDefinitions(LogicalName='" + encodeURIComponent(entityName) + "')/Attributes?$select=LogicalName,AttributeType,IsValidForRead&$filter=IsValidForRead eq true", { annotations: true }),
                            fwGetEntitySetName(entityName),
                            fwFetchAttributeOptionSets(entityName)
                        ]).then(function (res) {
                            var attrs = (res[0] && res[0].value) || [];
                            snippetsState.entitySetName = res[1] || "";
                            var optionSetMap = res[2] || {};
                            snippetsState.attrs = attrs.map(function (a) {
                                var options = fwNormalizeOptionSet(optionSetMap[a.LogicalName], a.AttributeType === "Boolean");
                                return { logical: a.LogicalName, type: a.AttributeType, options: options };
                            });
                            snippetsRender();
                        }).catch(function (err) {
                            $("#fw-snippets-code").text(T("Could not load metadata: ", "无法加载元数据：") + (err && err.message ? err.message : err));
                        });
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });
                $("#fw-snippets-tabs").on("click", ".fw-subtab", function () {
                    snippetsState.lang = this.getAttribute("data-lang");
                    $("#fw-snippets-tabs .fw-subtab").removeClass("fw-subtab-active");
                    $(this).addClass("fw-subtab-active");
                    snippetsRender();
                });
                $("#fw-snippets-copy").on("click", function () {
                    var pre = document.getElementById("fw-snippets-code");
                    fwCopy(pre ? pre.textContent : "", T("Code snippet", "代码片段"));
                });

                /* ---------------- D1. Grid / View Tools ---------------- */

                var viewToolsState = { entityName: "", views: [] };

                var viewToolsStatus = function (text, isError) {
                    var el = document.getElementById("fw-viewtools-status");
                    if (el) {
                        el.textContent = text || "";
                        el.className = isError ? "fw-note fw-err-text" : "fw-note";
                    }
                };

                var viewToolsLoadViews = function () {
                    var entityName = String($("#fw-viewtools-entity-name").val() || "").trim().toLowerCase();
                    if (!entityName) {
                        viewToolsStatus(T("Enter an entity logical name first.", "请先输入实体逻辑名。"), true);
                        return Promise.resolve([]);
                    }
                    viewToolsState.entityName = entityName;
                    viewToolsStatus(T("Loading views…", "正在加载视图…"), false);
                    return Promise.all([
                        FormWorkbench.WebApi.fetchJson("savedqueries?$select=savedqueryid,name,querytype,isdefault,layoutxml,fetchxml&$filter=returnedtypecode eq '" + entityName + "' and statecode eq 0 and querytype ne 8192&$orderby=name&$top=200", { annotations: true }).catch(function () { return { value: [] }; }),
                        FormWorkbench.WebApi.fetchJson("userqueries?$select=userqueryid,name,querytype,layoutxml,fetchxml&$filter=returnedtypecode eq '" + entityName + "'&$orderby=name&$top=200", { annotations: true }).catch(function () { return { value: [] }; })
                    ]).then(function (res) {
                        var views = [];
                        ((res[0] && res[0].value) || []).forEach(function (v) {
                            views.push({ id: v.savedqueryid, name: v.name || "", kind: "savedquery", isDefault: v.isdefault, fetchxml: v.fetchxml || "", layoutxml: v.layoutxml || "" });
                        });
                        ((res[1] && res[1].value) || []).forEach(function (v) {
                            views.push({ id: v.userqueryid, name: v.name || "", kind: "userquery", isDefault: false, fetchxml: v.fetchxml || "", layoutxml: v.layoutxml || "" });
                        });
                        viewToolsState.views = views;
                        var $sel = $("#fw-viewtools-view");
                        $sel.empty();
                        views.forEach(function (v, i) {
                            $sel.append($("<option></option>").val(String(i)).text((v.isDefault ? "★ " : "") + v.name + " [" + v.kind + "]"));
                        });
                        viewToolsStatus(T("Loaded ", "已加载 ") + views.length + T(" view(s).", " 个视图。"), false);
                        return views;
                    }).catch(function (err) {
                        viewToolsStatus(T("Could not load views: ", "无法加载视图：") + (err && err.message ? err.message : err), true);
                        return [];
                    });
                };

                var viewToolsExtract = function () {
                    var idx = parseInt($("#fw-viewtools-view").val(), 10);
                    var view = viewToolsState.views[idx];
                    if (!view) {
                        viewToolsStatus(T("Load and select a view first.", "请先加载并选择一个视图。"), true);
                        return;
                    }
                    var fetchXml = view.fetchxml || "";
                    $("#fw-viewtools-fetchxml").text(view.fetchxml ? FormWorkbench.Utils.PrettifyXml(view.fetchxml) : T("(no fetchxml)", "（无 fetchxml）"));
                    viewToolsState.currentFetch = fetchXml;
                    viewToolsState.currentView = view;
                    $("#fw-viewtools-quickfind-wrap").removeClass("fw-hidden");
                    var qfHost = document.getElementById("fw-viewtools-quickfind");
                    var quickFind = "";
                    try {
                        if (view.layoutxml) {
                            var doc = new DOMParser().parseFromString(view.layoutxml, "application/xml");
                            var rows = doc.getElementsByTagName("row");
                            var cells = rows.length ? rows[0].getElementsByTagName("cell") : [];
                            var cols = [];
                            for (var i = 0; i < cells.length; i++) {
                                var name = cells[i].getAttribute("name") || "";
                                var disable = cells[i].getAttribute("disableQuickFind");
                                if (name && disable !== "1" && disable !== "true") { cols.push(name); }
                            }
                            quickFind = cols.join(", ");
                        }
                    } catch (e) { quickFind = ""; }
                    if (quickFind) {
                        qfHost.innerHTML = "<div class='fw-chip-row'>" + quickFind.split(", ").map(function (c) {
                            return "<span class='fw-type-badge'>" + fwEscape(c) + "</span>";
                        }).join(" ") + "</div>";
                    } else {
                        qfHost.innerHTML = "<p class='fw-note'>" + fwEscape(T("No Quick Find columns found in this view's layout.", "此视图布局中未找到 Quick Find 搜索列。")) + "</p>";
                    }
                    viewToolsStatus(T("FetchXML extracted: ", "已提取 FetchXML：") + view.name, false);
                };

                var viewToolsOpen = function () {
                    var entityName = String($("#fw-viewtools-entity-name").val() || "").trim().toLowerCase();
                    if (!entityName) { return; }
                    var appId = getAppIdFromUrl();
                    var idx = parseInt($("#fw-viewtools-view").val(), 10);
                    var view = viewToolsState.views[idx];
                    var url = fwGetClientUrl() + "/main.aspx?" + (appId ? "appid=" + encodeURIComponent(appId) + "&" : "") + "pagetype=entitylist&etn=" + encodeURIComponent(entityName);
                    if (view && view.id) { url += "&viewid=" + encodeURIComponent(view.id); }
                    window.open(url, "_blank", "noopener,noreferrer");
                };

                $("#fw-action-view-tools").click(function () {
                    try {
                        var entityName = fwGetEntityName();
                        viewToolsState = { entityName: entityName, views: [], currentFetch: "", currentView: null };
                        $("#fw-viewtools-entity-name").val(entityName || "");
                        $("#fw-viewtools-fetchxml").text("");
                        $("#fw-viewtools-quickfind-wrap").addClass("fw-hidden");
                        $("#fw-viewtools-view").empty();
                        viewToolsStatus("", false);
                        openAdvancedModal("#fw-viewtools-popup");
                        if (entityName) {
                            viewToolsLoadViews().then(function (views) {
                                if (views && views.length) {
                                    var defIdx = views.findIndex(function (v) { return v.isDefault; });
                                    $("#fw-viewtools-view").val(String(defIdx > -1 ? defIdx : 0));
                                    viewToolsExtract();
                                }
                            });
                        }
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });
                $("#fw-viewtools-entity-name").on("change", function () { viewToolsLoadViews(); });
                $("#fw-viewtools-loadviews").on("click", function () { viewToolsLoadViews(); });
                $("#fw-viewtools-loadfetch").on("click", viewToolsExtract);
                $("#fw-viewtools-entity").on("click", function () {
                    if (!viewToolsState.views.length) { viewToolsLoadViews(); } else { viewToolsExtract(); }
                });
                $("#fw-viewtools-btn-quickfind").on("click", function () {
                    var idx = parseInt($("#fw-viewtools-view").val(), 10);
                    var view = viewToolsState.views[idx];
                    if (!view) {
                        viewToolsStatus(T("Load and select a view first.", "请先加载并选择一个视图。"), true);
                        return;
                    }
                    var wrap = document.getElementById("fw-viewtools-quickfind-wrap");
                    if (wrap) { wrap.classList.remove("fw-hidden"); }
                    if (!viewToolsState.currentFetch || viewToolsState.currentView !== view) {
                        viewToolsExtract();
                    } else if (wrap) {
                        wrap.scrollIntoView({ block: "nearest" });
                    }
                });
                $("#fw-viewtools-open").on("click", viewToolsOpen);
                $("#fw-viewtools-copy").on("click", function () {
                    var text = viewToolsState.currentFetch || "";
                    if (text) { fwCopy(FormWorkbench.Utils.PrettifyXml(text), "FetchXML"); }
                });
                $("#fw-viewtools-run").on("click", function () {
                    var text = viewToolsState.currentFetch;
                    if (!text) {
                        viewToolsStatus(T("Nothing to send yet: extract a view FetchXML first.", "还没有可发送的内容：请先提取视图 FetchXML。"), true);
                        return;
                    }
                    var pretty = FormWorkbench.Utils.PrettifyXml(text);
                    closeAdvancedModal("#fw-viewtools-popup");
                    $("#fw-popup-bg").fadeIn(FormWorkbench.Constants.SlideTime);
                    $("#fw-fetchxml-popup").fadeIn(FormWorkbench.Constants.SlideTime);
                    fillFetchXmlHistory();
                    $("#fw-fetchxml-input").val(pretty);
                    $("#fw-fetchxml-tabs > .fw-fetchxml-bar .fw-tab").eq(1).text(T("Result", "结果"));
                    activateFetchXmlTab(0);
                });

                /* ---------------- D2. Smart Mock Fill ---------------- */

                var fillSmartField = function (attr, control) {
                    var type = attr.getAttributeType ? attr.getAttributeType() : "string";
                    var name = attr.getName ? attr.getName() : "";
                    if (type === "optionset") {
                        var options = control && control.getOptions ? control.getOptions() : [];
                        var picked = null;
                        for (var i = 0; i < options.length; i++) {
                            if (options[i] && options[i].value !== null && options[i].value !== undefined && options[i].value !== -1) {
                                picked = options[i].value;
                                break;
                            }
                        }
                        return picked === null ? { skip: true } : { value: picked };
                    }
                    if (type === "boolean") { return { value: true }; }
                    if (type === "datetime") { return { value: new Date() }; }
                    if (type === "integer" || type === "bigint" || type === "double" || type === "decimal" || type === "money") {
                        var min = attr.getMin ? attr.getMin() : NaN;
                        var max = attr.getMax ? attr.getMax() : NaN;
                        var precision = attr.getPrecision ? attr.getPrecision() : 0;
                        var num = 1;
                        if (!isNaN(min) && min > num) { num = min; }
                        if (!isNaN(max) && num > max) { num = max; }
                        if (precision > 0) { num = Math.round(num * Math.pow(10, precision)) / Math.pow(10, precision); }
                        return { value: num };
                    }
                    if (type === "string" || type === "memo") {
                        var maxLen = (typeof attr.getMaxLength === "function") ? attr.getMaxLength() : 0;
                        var format = attr.getFormat ? attr.getFormat() : "";
                        var label = "";
                        try { label = control && control.getLabel ? String(control.getLabel()).toLowerCase() : ""; } catch (e) { label = ""; }
                        var sample = T("Test value", "测试值");
                        if (format === "email" || /email|e-mail|mail/i.test(name)) {
                            sample = "test_" + Math.floor(Math.random() * 1e6) + "@example.com";
                        } else if (format === "url" || /url|website|web/i.test(name)) {
                            sample = "https://example.com";
                        } else if (format === "phone" || /phone|mobile|tel/i.test(name)) {
                            sample = "+1 425-555-0100";
                        } else if (format === "textarea" || type === "memo") {
                            sample = T("Automated test note", "自动化测试备注");
                        }
                        return { value: (maxLen && maxLen > 0 && sample.length > maxLen) ? sample.slice(0, maxLen) : sample };
                    }
                    return { skip: true };
                };

                $("#fw-action-smart-fill").click(function () {
                    try {
                        if (!Xrm || !Xrm.Page || !Xrm.Page.ui) {
                            FormWorkbench.Errors.WrongPageWarning();
                            return;
                        }
                        var filled = 0;
                        var skipped = 0;
                        var seen = {};
                        var pendingLookups = [];
                        var controls = [];
                        var includeRecommended = false;
                        try {
                            includeRecommended = window.confirm(T("Also fill empty recommended fields?\n\nOK = Yes (recommended + required)\nCancel = Required fields only", "同时填充空的推荐字段？\n\n确定 = 是（推荐 + 必填）\n取消 = 仅填充必填字段"));
                        } catch (e) { includeRecommended = false; }
                        Xrm.Page.ui.controls.forEach(function (c) {
                            try { controls.push(c); } catch (e) { /* ignore */ }
                        });
                        controls.forEach(function (control) {
                            try {
                                var attr = control && control.getAttribute ? control.getAttribute() : null;
                                if (!attr || !attr.getRequiredLevel || typeof attr.getName !== "function") {
                                    return;
                                }
                                var name = attr.getName();
                                if (seen[name]) { return; }
                                seen[name] = true;
                                var required = attr.getRequiredLevel ? attr.getRequiredLevel() : "none";
                                if (required !== "required" && !(includeRecommended && required === "recommended")) {
                                    return;
                                }
                                var current = attr.getValue ? attr.getValue() : null;
                                if (current !== null && current !== undefined && current !== "" && !(Array.isArray(current) && current.length === 0)) {
                                    return;
                                }
                                var type = attr.getAttributeType ? attr.getAttributeType() : "string";
                                if (type === "lookup") {
                                    var lookupTypes = attr.getLookupTypes ? (attr.getLookupTypes() || []) : [];
                                    if (!lookupTypes.length) { skipped++; return; }
                                    pendingLookups.push({ attr: attr, name: name, types: lookupTypes });
                                    return;
                                }
                                var result = fillSmartField(attr, control);
                                if (result.skip) {
                                    skipped++;
                                    return;
                                }
                                attr.setValue(result.value);
                                filled++;
                            } catch (e) { /* ignore single field */ }
                        });

                        var finish = function (lookupFilled, lookupSkipped) {
                            var total = filled + lookupFilled;
                            var skipTotal = skipped + lookupSkipped;
                            if (total > 0) {
                                FormWorkbench.UI.ShowNotification(
                                    T("Smart fill: filled " + total + " field(s).", "智能填充：已填充 " + total + " 个字段。") +
                                    (skipTotal ? T(" Skipped " + skipTotal + " field(s).", " 跳过 " + skipTotal + " 个字段。") : ""),
                                    "success"
                                );
                            } else if (skipTotal > 0) {
                                FormWorkbench.UI.ShowNotification(T("Could not fill " + skipTotal + " field(s) automatically.", "有 " + skipTotal + " 个字段无法自动填充。"), "warning");
                            } else {
                                FormWorkbench.UI.ShowNotification(T("No empty required fields found.", "没有空的必填字段。"), "info");
                            }
                        };

                        if (!pendingLookups.length) {
                            finish(0, 0);
                            return;
                        }
                        var lookupPromises = pendingLookups.map(function (l) {
                            var target = l.types[0];
                            return Promise.all([fwGetEntitySetName(target), fwGetPrimaryNameAttribute(target)]).then(function (meta) {
                                var set = meta[0];
                                var primaryName = meta[1];
                                var select = primaryName ? primaryName : target + "id";
                                return FormWorkbench.WebApi.fetchJson(encodeURIComponent(set) + "?$select=" + encodeURIComponent(select) + "&$top=1").then(function (data) {
                                    var rec = data && data.value && data.value[0];
                                    if (!rec) { return false; }
                                    var id = rec[target + "id"] || Object.keys(rec).map(function (k) { return rec[k]; })[0];
                                    if (!id) { return false; }
                                    var label = (primaryName && rec[primaryName]) || rec.name || rec.fullname || rec.title || (target + " " + String(id).slice(0, 8));
                                    l.attr.setValue([{ id: "{" + String(id).replace(/[{}]/g, "") + "}", name: label, entityType: target }]);
                                    return true;
                                });
                            }).catch(function () { return false; });
                        });
                        Promise.all(lookupPromises).then(function (results) {
                            var ok = results.filter(Boolean).length;
                            finish(ok, pendingLookups.length - ok);
                        });
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                /* ---------------- Table Processes export helpers ---------------- */

                var processesState = { rows: [] };
                $("#fw-processes-export-csv").on("click", function () {
                    var lib = fwGetLib();
                    if (!processesState.rows.length || !lib) {
                        FormWorkbench.UI.ShowNotification(T("Nothing to export.", "暂无可导出的数据。"), "warning");
                        return;
                    }
                    lib.download("table-processes.csv", lib.toCsv(processesState.rows), "text/csv;charset=utf-8");
                    FormWorkbench.UI.ShowNotification(T("Exported CSV.", "已导出 CSV。"), "success");
                });
                $("#fw-processes-copy-md").on("click", function () {
                    var lib = fwGetLib();
                    if (!processesState.rows.length || !lib) {
                        FormWorkbench.UI.ShowNotification(T("Nothing to copy.", "暂无可复制的数据。"), "warning");
                        return;
                    }
                    fwCopy(lib.toMarkdownTable(processesState.rows), T("Markdown table", "Markdown 表格"));
                });

                /* ---------------- Custom events bridge ---------------- */

                document.addEventListener("form-workbench:set-setting", function (ev) {
                    var detail = ev && ev.detail ? ev.detail : {};
                    var root = document.getElementById("fw-root");
                    if (root && detail.key === "fw-setting-theme") {
                        root.setAttribute("data-fw-theme-pref", detail.value || "auto");
                        FormWorkbench.UI.ApplyTheme(detail.value || "auto");
                    }
                });


                /* ---------------- v1.3 shared helpers ---------------- */

                var fwGetLib = function () { return window.FWLib || null; };

                var fwNotifyCopied = function (label) {
                    FormWorkbench.UI.ShowNotification(T("Copied: ", "已复制：") + FormWorkbench.Utils.EscapeHtml(String(label)), "success", 2200);
                };

                var fwCopy = function (value, label) {
                    FormWorkbench.Utils.CopyText(String(value == null ? "" : value), null,
                        function () { if (label) { fwNotifyCopied(label); } },
                        function () { FormWorkbench.UI.ShowNotification(T("Copy failed.", "复制失败。"), "error"); }
                    );
                };

                var fwEscape = function (s) { return FormWorkbench.Utils.EscapeHtml(s); };

                var fwGetClientUrl = function () {
                    try { return _getClientUrl(); } catch (e) { return window.location.origin; }
                };

                var fwGetCloud = function () {
                    return FormWorkbench.Cloud.Detect(fwGetClientUrl() || window.location.hostname);
                };

                var fwGetEntityName = function () {
                    try {
                        var name = Xrm.Page.data.entity.getEntityName();
                        if (name) { return name; }
                    } catch (e) { /* ignore */ }
                    try {
                        var etn = new URLSearchParams(window.location.search).get("etn");
                        if (etn) { return etn; }
                    } catch (e2) { /* ignore */ }
                    return "";
                };

                var fwGetRecordId = function () {
                    try { return String(Xrm.Page.data.entity.getId() || "").replace(/[{}]/g, ""); } catch (e) { return ""; }
                };

                var fwGetFormId = function () {
                    try {
                        var item = Xrm.Page.ui.formSelector && Xrm.Page.ui.formSelector.getCurrentItem ? Xrm.Page.ui.formSelector.getCurrentItem() : null;
                        return item && item.getId ? String(item.getId()).replace(/[{}]/g, "") : "";
                    } catch (e) { return ""; }
                };

                var fwGetEntitySetName = function (entityName) {
                    var cacheKey = "fw.entityset." + entityName;
                    try {
                        var cached = window.sessionStorage.getItem(cacheKey);
                        if (cached) { return Promise.resolve(cached); }
                    } catch (e) { /* ignore */ }
                    return FormWorkbench.WebApi.fetchJson(
                        "EntityDefinitions(LogicalName='" + encodeURIComponent(entityName) + "')?$select=EntitySetName",
                        { annotations: true }
                    ).then(function (meta) {
                        var set = (meta && meta.EntitySetName) || (entityName + "s");
                        try { window.sessionStorage.setItem(cacheKey, set); } catch (e) { /* ignore */ }
                        return set;
                    });
                };

                var fwGetBase = function () {
                    return FormWorkbench.WebApi.resolveBase();
                };

                /* ---------------- Metadata & Web API compatibility helpers ---------------- */

                // Dataverse rejects $select on OptionSet for base Attributes; option data must be
                // fetched through the typed attribute casts with $expand=OptionSet.
                // Cached per entity for the page session so OptionSet Inspector, All Fields and
                // Code Snippets do not repeat 5 parallel metadata calls on the same table.
                var attributeOptionSetsCache = {};
                var fwFetchAttributeOptionSets = function (entityName) {
                    if (attributeOptionSetsCache[entityName]) {
                        return attributeOptionSetsCache[entityName];
                    }
                    var base = "EntityDefinitions(LogicalName='" + encodeURIComponent(entityName) + "')/Attributes";
                    var casts = [
                        "PicklistAttributeMetadata",
                        "StateAttributeMetadata",
                        "StatusAttributeMetadata",
                        "MultiSelectPicklistAttributeMetadata",
                        "BooleanAttributeMetadata"
                    ];
                    var req = Promise.all(casts.map(function (cast) {
                        return FormWorkbench.WebApi.fetchJson(
                            base + "/Microsoft.Dynamics.CRM." + cast + "?$select=LogicalName&$expand=OptionSet",
                            { annotations: true }
                        ).then(function (data) {
                            return (data && data.value) || [];
                        }).catch(function () { return []; });
                    })).then(function (groups) {
                        var map = {};
                        groups.forEach(function (list) {
                            list.forEach(function (attr) {
                                if (attr && attr.LogicalName && attr.OptionSet) {
                                    map[attr.LogicalName] = attr.OptionSet;
                                }
                            });
                        });
                        return map;
                    }).catch(function (err) {
                        delete attributeOptionSetsCache[entityName];
                        throw err;
                    });
                    attributeOptionSetsCache[entityName] = req;
                    return req;
                };

                // FormulaDefinition is NOT on base AttributeMetadata; query base Attributes for SourceType
                // first, then query only the needed derived attribute casts for FormulaDefinition.
                var fwFetchCalculatedAttributes = function (entityName) {
                    var enc = encodeURIComponent(entityName);
                    var castForType = {
                        String: "StringAttributeMetadata",
                        Memo: "MemoAttributeMetadata",
                        Integer: "IntegerAttributeMetadata",
                        BigInt: "BigIntAttributeMetadata",
                        Decimal: "DecimalAttributeMetadata",
                        Double: "DoubleAttributeMetadata",
                        Money: "MoneyAttributeMetadata",
                        DateTime: "DateTimeAttributeMetadata",
                        Boolean: "BooleanAttributeMetadata",
                        Picklist: "PicklistAttributeMetadata"
                    };
                    var sourceTypeLabel = function (st, attrType) {
                        if (/Prompt/i.test(String(attrType || ""))) { return "AI Prompt"; }
                        var n = st === null || st === undefined ? 0 : Number(st);
                        if (n === 1) { return "Calculated"; }
                        if (n === 2) { return "Rollup"; }
                        if (n === 3) { return "Formula"; }
                        return "";
                    };
                    return FormWorkbench.WebApi.fetchJson(
                        "EntityDefinitions(LogicalName='" + enc + "')/Attributes?$select=LogicalName,AttributeType,SourceType&$filter=IsValidForRead eq true",
                        { annotations: true }
                    ).then(function (data) {
                        var attrs = (data && data.value) || [];
                        var matched = [];
                        var neededCasts = {};
                        attrs.forEach(function (a) {
                            var kind = sourceTypeLabel(a.SourceType, a.AttributeType);
                            if (!kind) { return; }
                            matched.push({ logical: a.LogicalName, type: a.AttributeType || "", kind: kind, definition: "" });
                            var cast = castForType[a.AttributeType];
                            if (cast) { neededCasts[cast] = true; }
                        });
                        var castList = Object.keys(neededCasts);
                        if (!matched.length || !castList.length) {
                            matched.sort(function (a, b) { return a.logical.localeCompare(b.logical); });
                            return matched;
                        }
                        var base = "EntityDefinitions(LogicalName='" + enc + "')/Attributes";
                        return Promise.all(castList.map(function (cast) {
                            return FormWorkbench.WebApi.fetchJson(
                                base + "/Microsoft.Dynamics.CRM." + cast + "?$select=LogicalName,SourceType,FormulaDefinition&$filter=SourceType ne 0",
                                { annotations: true }
                            ).then(function (res) { return (res && res.value) || []; })
                                .catch(function () { return []; });
                        })).then(function (groups) {
                            var formulaMap = {};
                            groups.forEach(function (list) {
                                list.forEach(function (item) {
                                    if (item && item.LogicalName && item.FormulaDefinition) {
                                        formulaMap[item.LogicalName] = item.FormulaDefinition;
                                    }
                                });
                            });
                            matched.forEach(function (m) {
                                m.definition = formulaMap[m.logical] || T("(formula definition not exposed by this environment)", "（当前环境未返回公式定义）");
                            });
                            matched.sort(function (a, b) { return a.logical.localeCompare(b.logical); });
                            return matched;
                        });
                    });
                };

                // Converts a Dataverse OptionSet metadata payload (picklist / state / status /
                // multiselect / boolean TrueOption+FalseOption) into [{ value, label, color }].
                var fwNormalizeOptionSet = function (optionSet, isBoolean) {
                    if (!optionSet) { return null; }
                    var toOpt = function (o, flagValue) {
                        var lbl = "";
                        try {
                            lbl = o.Label && o.Label.UserLocalizedLabel && o.Label.UserLocalizedLabel.Label;
                        } catch (e) { lbl = ""; }
                        if (!lbl && o.Label && o.Label.LocalizedLabels && o.Label.LocalizedLabels[0]) {
                            lbl = o.Label.LocalizedLabels[0].Label || "";
                        }
                        return {
                            value: flagValue !== undefined ? flagValue : o.Value,
                            label: lbl || String(flagValue !== undefined ? flagValue : o.Value),
                            color: o.Color || null
                        };
                    };
                    if (Array.isArray(optionSet.Options) && optionSet.Options.length) {
                        return optionSet.Options.map(function (o) { return toOpt(o); });
                    }
                    if (optionSet.TrueOption || optionSet.FalseOption) {
                        var list = [];
                        if (optionSet.TrueOption) { list.push(toOpt(optionSet.TrueOption, true)); } else { list.push({ value: true, label: "Yes", color: null }); }
                        if (optionSet.FalseOption) { list.push(toOpt(optionSet.FalseOption, false)); } else { list.push({ value: false, label: "No", color: null }); }
                        return list;
                    }
                    if (optionSet.Options && Array.isArray(optionSet.Options.LocalizedLabels)) {
                        return [];
                    }
                    return isBoolean ? [{ value: true, label: "Yes", color: null }, { value: false, label: "No", color: null }] : null;
                };

                // Resolves the real navigation property (for @odata.bind) of a lookup attribute
                // through ManyToOneRelationships, falling back to LookupAttributeMetadata.Targets.
                var lookupRelCache = {};
                var fwFetchManyToOneRelationships = function (entityName) {
                    if (lookupRelCache[entityName]) {
                        return Promise.resolve(lookupRelCache[entityName]);
                    }
                    return FormWorkbench.WebApi.fetchJson(
                        "EntityDefinitions(LogicalName='" + encodeURIComponent(entityName) + "')/ManyToOneRelationships?$select=ReferencingAttribute,ReferencingEntity,ReferencingEntityNavigationPropertyName",
                        { annotations: true }
                    ).then(function (data) {
                        lookupRelCache[entityName] = (data && data.value) || [];
                        return lookupRelCache[entityName];
                    }).catch(function () {
                        lookupRelCache[entityName] = [];
                        return [];
                    });
                };

                var fwResolveLookupBinding = function (entityName, logical, attrType) {
                    return fwFetchManyToOneRelationships(entityName).then(function (rels) {
                        var match = rels.filter(function (r) {
                            return String(r.ReferencingAttribute || "").toLowerCase() === String(logical).toLowerCase();
                        });
                        if (match.length) {
                            var rel = match[0];
                            return {
                                navProp: rel.ReferencingEntityNavigationPropertyName || logical,
                                targetEntity: rel.ReferencedEntity || "",
                                targetSet: null
                            };
                        }
                        var type = String(attrType || "");
                        if (type === "Owner") {
                            return { navProp: "ownerid", targetEntity: "systemuser", targetSet: "systemusers" };
                        }
                        if (type === "Customer") {
                            return { navProp: logical, targetEntity: "account", targetSet: "accounts" };
                        }
                        return FormWorkbench.WebApi.fetchJson(
                            "EntityDefinitions(LogicalName='" + encodeURIComponent(entityName) + "')/Attributes(LogicalName='" + encodeURIComponent(logical) + "')/Microsoft.Dynamics.CRM.LookupAttributeMetadata?$select=LogicalName,Targets&$expand=OptionSet($select=LogicalName)",
                            { annotations: true }
                        ).catch(function () {
                            return FormWorkbench.WebApi.fetchJson(
                                "EntityDefinitions(LogicalName='" + encodeURIComponent(entityName) + "')/Attributes(LogicalName='" + encodeURIComponent(logical) + "')/Microsoft.Dynamics.CRM.LookupAttributeMetadata?$select=LogicalName,Targets",
                                { annotations: true }
                            ).catch(function () { return {}; });
                        }).then(function (meta) {
                            var targets = (meta && meta.Targets) || [];
                            return {
                                navProp: logical,
                                targetEntity: targets[0] || logical.replace(/id$/i, ""),
                                targetSet: null
                            };
                        });
                    });
                };

                var primaryNameCache = {};
                var fwGetPrimaryNameAttribute = function (entityName) {
                    if (primaryNameCache[entityName] !== undefined) {
                        return Promise.resolve(primaryNameCache[entityName]);
                    }
                    return FormWorkbench.WebApi.fetchJson(
                        "EntityDefinitions(LogicalName='" + encodeURIComponent(entityName) + "')?$select=PrimaryNameAttribute",
                        { annotations: true }
                    ).then(function (meta) {
                        primaryNameCache[entityName] = (meta && meta.PrimaryNameAttribute) || "";
                        return primaryNameCache[entityName];
                    }).catch(function () {
                        primaryNameCache[entityName] = "";
                        return "";
                    });
                };

                var fwGetRecordIdFromUrl = function () {
                    try {
                        var qs = new URLSearchParams(window.location.search);
                        return String(qs.get("id") || "").replace(/[{}]/g, "");
                    } catch (e) { return ""; }
                };

                var fwGetAppIdFromUrl = function () {
                    try {
                        return new URLSearchParams(window.location.search).get("appid") || "";
                    } catch (e) { return ""; }
                };

                var fwGetEnvId = function () {
                    try {
                        if (Xrm && Xrm.Utility && Xrm.Utility.getGlobalContext) {
                            var gs = Xrm.Utility.getGlobalContext().organizationSettings || {};
                            return gs.bapEnvironmentId || "";
                        }
                    } catch (e) { /* ignore */ }
                    return "";
                };

                var fwSavedThemeKey = function () { return "fw-setting-theme"; };

                // Working Solution (per environment host) -------------------------------
                var WS_KEY = "fw.working-solution.";
                var readWorkingSolution = function () {
                    try {
                        var raw = window.localStorage.getItem(WS_KEY + (window.location.hostname || "default"));
                        if (!raw) { return null; }
                        var parsed = JSON.parse(raw);
                        return parsed && parsed.solutionid ? parsed : null;
                    } catch (e) { return null; }
                };
                var writeWorkingSolution = function (sol) {
                    try {
                        if (!sol) {
                            window.localStorage.removeItem(WS_KEY + (window.location.hostname || "default"));
                        } else {
                            window.localStorage.setItem(WS_KEY + (window.location.hostname || "default"), JSON.stringify({
                                solutionid: String(sol.solutionid || "").replace(/[{}]/g, ""),
                                uniquename: sol.uniquename || "",
                                friendlyname: sol.friendlyname || ""
                            }));
                        }
                    } catch (e) { /* ignore */ }
                    updateWorkingSolutionPill();
                };
                var updateWorkingSolutionPill = function () {
                    var pill = document.getElementById("fw-ws-pill");
                    if (!pill) { return; }
                    var ws = readWorkingSolution();
                    var nameEl = document.getElementById("fw-ws-pill-name");
                    if (ws && ws.solutionid) {
                        if (nameEl) { nameEl.textContent = ws.friendlyname || ws.uniquename || ws.solutionid; }
                        pill.hidden = false;
                    } else {
                        if (nameEl) { nameEl.textContent = T("Select", "选择"); }
                        pill.hidden = false;
                    }
                };
                // Returns the working solution id or the default solution id.
                var fwResolveSolutionId = function () {
                    var ws = readWorkingSolution();
                    if (ws && ws.solutionid) {
                        return Promise.resolve({ id: ws.solutionid, isWorking: true, name: ws.friendlyname || ws.uniquename || "" });
                    }
                    return FormWorkbench.WebApi.fetchJson(
                        "solutions?$select=solutionid,uniquename,friendlyname&$filter=isdefault eq true&$top=1",
                        { annotations: true }
                    ).then(function (data) {
                        var sol = (data && data.value && data.value[0]) || null;
                        return { id: sol ? String(sol.solutionid).replace(/[{}]/g, "") : "Default", isWorking: false, name: sol ? (sol.friendlyname || sol.uniquename || "") : "" };
                    }).catch(function () {
                        return { id: "Default", isWorking: false, name: "" };
                    });
                };
                var fwMakerEntityUrl = function (entityName, surface, extra) {
                    var cloud = fwGetCloud();
                    if (!cloud.isOnline) { return ""; }
                    var envId = fwGetEnvId();
                    if (!envId) { return ""; }
                    return fwResolveSolutionId().then(function (sol) {
                        return cloud.makerUrl + "/e/" + encodeURIComponent(envId) + "/s/" + encodeURIComponent(sol.id)
                            + "/entity/" + encodeURIComponent(entityName) + "/" + surface + (extra ? "/" + extra : "");
                    });
                };
                var fwOpenUrl = function (url, warnMsg) {
                    if (!url) {
                        FormWorkbench.UI.ShowNotification(warnMsg || T("This link requires an online environment with an environment id.", "该链接仅在带环境 ID 的在线环境中可用。"), "warning");
                        return false;
                    }
                    window.open(url, "_blank", "noopener,noreferrer");
                    return true;
                };

                var fwRenderJsonInto = function (host, data, opts) {
                    var lib = fwGetLib();
                    host.innerHTML = "";
                    if (lib && lib.createJsonViewer) {
                        var options = Object.assign({ toolbar: true }, opts || {});
                        var viewer = lib.createJsonViewer(host, options);
                        viewer.setData(data);
                        return viewer;
                    }
                    host.textContent = JSON.stringify(data, null, 2);
                    return null;
                };

                /* Impersonation (MSCRMCallerID) favourites stored in localStorage */
                var getImpersonationKey = function () { return "fw.impersonation.users." + (window.location.hostname || "default"); };
                var readImpersonationUsers = function () {
                    try {
                        var parsed = JSON.parse(window.localStorage.getItem(getImpersonationKey()) || "[]");
                        return Array.isArray(parsed) ? parsed : [];
                    } catch (e) { return []; }
                };
                var writeImpersonationUsers = function (list) {
                    try { window.localStorage.setItem(getImpersonationKey(), JSON.stringify(list.slice(0, 30))); } catch (e) { /* ignore */ }
                };
                var getCurrentUserId = function () {
                    try {
                        if (Xrm && Xrm.Utility && Xrm.Utility.getGlobalContext) {
                            var us = Xrm.Utility.getGlobalContext().userSettings;
                            if (us && us.userId) { return String(us.userId).replace(/[{}]/g, ""); }
                        }
                        return String(Xrm.Page.context.getUserId() || "").replace(/[{}]/g, "");
                    } catch (e) { return ""; }
                };
                var fillImpersonationSelect = function (selector) {
                    var sel = document.querySelector(selector);
                    if (!sel) { return; }
                    var list = readImpersonationUsers();
                    var html = "<option value=\"\">" + fwEscape(T("Run as signed-in user", "以当前登录用户身份执行")) + "</option>";
                    list.forEach(function (u) {
                        html += "<option value=\"" + fwEscape(u.id) + "\">" + fwEscape((u.name || u.id) + " (" + u.id + ")") + "</option>";
                    });
                    sel.innerHTML = html;
                };
                var getSelectedImpersonation = function (selector) {
                    var sel = document.querySelector(selector);
                    return (sel && sel.value) ? sel.value : "";
                };
                $("#fw-fetchxml-imp-add").on("click", function () {
                    var id = getCurrentUserId();
                    if (!id) { return; }
                    var name = "";
                    try { name = Xrm.Utility.getGlobalContext().userSettings.userName || ""; } catch (e) { name = ""; }
                    var list = readImpersonationUsers().filter(function (u) { return u.id !== id; });
                    list.unshift({ id: id, name: name });
                    writeImpersonationUsers(list);
                    fillImpersonationSelect("#fw-fetchxml-impersonate");
                    FormWorkbench.UI.ShowNotification(T("Pinned the current user for impersonation.", "已收藏当前用户用于模拟执行。"), "success");
                });
                $("#fw-fetchxml-imp-remove").on("click", function () {
                    var sel = document.querySelector("#fw-fetchxml-impersonate");
                    var id = sel ? sel.value : "";
                    if (!id) { return; }
                    writeImpersonationUsers(readImpersonationUsers().filter(function (u) { return u.id !== id; }));
                    fillImpersonationSelect("#fw-fetchxml-impersonate");
                });

                /* Shared modal close wiring — only explicit .fw-modal-close buttons, never primary action buttons */
                $(document).on("click", ".fw-modal .fw-modal-close", function () {
                    var $modal = $(this).closest(".fw-modal");
                    if ($modal.length) {
                        $modal.fadeOut(FormWorkbench.Constants.SlideTime);
                        $("#fw-popup-bg").fadeOut(FormWorkbench.Constants.SlideTime);
                    }
                });

                $("#fw-solutions-close, #fw-solutions-close-btn").on("click", function () { closeAdvancedModal("#fw-solutions-popup"); });
                $("#fw-appdesigner-close, #fw-appdesigner-close-btn").on("click", function () { closeAdvancedModal("#fw-appdesigner-popup"); });
                $("#fw-tabledesign-close, #fw-tabledesign-close-btn").on("click", function () { closeAdvancedModal("#fw-tabledesign-popup"); });
                $("#fw-securityhub-close, #fw-securityhub-close-btn").on("click", function () { closeAdvancedModal("#fw-securityhub-popup"); });
                $("#fw-flows-close, #fw-flows-close-btn").on("click", function () { closeAdvancedModal("#fw-flows-popup"); });
                $("#fw-steps-close, #fw-steps-close-btn").on("click", function () { closeAdvancedModal("#fw-steps-popup"); });
                $("#fw-commands-close, #fw-commands-close-btn").on("click", function () { closeAdvancedModal("#fw-commands-popup"); });
                $("#fw-recycle-close, #fw-recycle-close-btn").on("click", function () { closeAdvancedModal("#fw-recycle-popup"); });
                $("#fw-customapi-close, #fw-customapi-close-btn").on("click", function () { closeAdvancedModal("#fw-customapi-popup"); });
                $("#fw-diff-close, #fw-diff-close-btn").on("click", function () { closeAdvancedModal("#fw-diff-popup"); });
                $("#fw-alm-close, #fw-alm-close-btn").on("click", function () { closeAdvancedModal("#fw-alm-popup"); });

                /* Shared table sort for data tables (th[data-sort-col]) */
                $(document).on("click", ".fw-modal .fw-table th[data-sort-col]", function () {
                    var $th = $(this);
                    var $table = $th.closest("table");
                    var colIndex = parseInt($th.attr("data-sort-col"), 10);
                    if (isNaN(colIndex)) { return; }
                    var isAsc = !$th.hasClass("fw-sort-asc");
                    $th.closest("tr").find("th").removeClass("fw-sort-asc fw-sort-desc");
                    $th.addClass(isAsc ? "fw-sort-asc" : "fw-sort-desc");
                    var $tbody = $table.find("tbody");
                    var rows = $tbody.find("tr").get();
                    if (rows.length <= 1) { return; }
                    rows.sort(function (a, b) {
                        var at = $(a).children("td").eq(colIndex).text().trim().toLowerCase();
                        var bt = $(b).children("td").eq(colIndex).text().trim().toLowerCase();
                        var an = parseFloat(at), bn = parseFloat(bt);
                        if (!isNaN(an) && !isNaN(bn) && /^-?\d/.test(at) && /^-?\d/.test(bt)) {
                            return isAsc ? an - bn : bn - an;
                        }
                        return isAsc ? at.localeCompare(bt) : bt.localeCompare(at);
                    });
                    $.each(rows, function (_, row) { $tbody.append(row); });
                });

                /* ---------------- A1. OptionSet Inspector ---------------- */

                var OPTION_TYPE_LABELS = {
                    0: "OptionSet", 1: "Boolean", 2: "State", 3: "Status", 11: "MultiSelect",
                    "Picklist": "OptionSet", "State": "State", "Status": "Status", "Virtual": "Virtual"
                };
                var optionsetState = { allEntity: false, formData: null, entityData: null, filter: "" };

                var renderOptionsetView = function () {
                    var host = document.getElementById("fw-optionset-list");
                    if (!host) { return; }
                    var data = optionsetState.allEntity ? optionsetState.entityData : optionsetState.formData;
                    if (!data) {
                        host.innerHTML = "<p class='fw-note'>" + fwEscape(T("Loading…", "加载中…")) + "</p>";
                        return;
                    }
                    var q = String(optionsetState.filter || "").trim().toLowerCase();
                    var fields = data.fields || [];
                    var shownFields = 0;
                    var html = "";
                    fields.forEach(function (f) {
                        var fieldHit = !q || String(f.label || "").toLowerCase().indexOf(q) > -1 || String(f.logical || "").toLowerCase().indexOf(q) > -1 || String(f.type || "").toLowerCase().indexOf(q) > -1;
                        var optHit = false;
                        var optsHtml = "";
                        (f.options || []).forEach(function (o) {
                            var hit = fieldHit || String(o.label || "").toLowerCase().indexOf(q) > -1 || String(o.value).toLowerCase().indexOf(q) > -1;
                            if (hit) { optHit = true; }
                            var selected = false;
                            if (Array.isArray(f.current)) {
                                selected = f.current.map(String).indexOf(String(o.value)) > -1;
                            } else {
                                selected = f.current !== null && f.current !== undefined && String(f.current) === String(o.value);
                            }
                            var color = o.color ? String(o.color) : "#94a3b8";
                            optsHtml += "<div class='fw-os-opt" + (selected ? " fw-os-selected" : "") + (q && hit ? " fw-os-match" : "") + "' data-val='" + fwEscape(o.value) + "' data-label='" + fwEscape(o.label) + "' title='" + fwEscape(T("Click to copy value — label", "点击复制 value — label")) + "'>"
                                + "<span class='fw-os-swatch' style='background:" + fwEscape(color) + "'></span>"
                                + "<span class='fw-os-val'>" + fwEscape(o.value) + "</span>"
                                + "<span class='fw-os-label'>" + fwEscape(o.label || "") + "</span>"
                                + (selected ? "<span class='fw-os-badge'>" + fwEscape(T("selected", "当前")) + "</span>" : "")
                                + "</div>";
                        });
                        if (!q || fieldHit || optHit) {
                            shownFields++;
                            var optionCount = (f.options || []).length;
                            var copyAllHint = T("Click to copy all options (value — label)", "点击复制该选项集全部选项（value — label）");
                            html += "<div class='fw-os-card" + (q && !fieldHit ? " fw-os-dim" : "") + "' data-logical='" + fwEscape(f.logical) + "'>"
                                + "<h4><span class='fw-os-field-name' title='" + fwEscape(copyAllHint) + "'>" + fwEscape(f.label || f.logical) + "</span> <code data-copy='" + fwEscape(f.logical) + "' title='" + fwEscape(T("Click to copy", "点击复制")) + "'>" + fwEscape(f.logical) + "</code>"
                                + "<span class='fw-os-type'>" + fwEscape(f.typeLabel || f.type || "") + (f.globalSet ? " · global" : "") + "</span>"
                                + (optionCount ? "<button type='button' class='fw-os-copy-all' data-logical='" + fwEscape(f.logical) + "' title='" + fwEscape(copyAllHint) + "'>" + fwEscape(T("Copy all", "复制全部")) + " (" + optionCount + ")</button>" : "")
                                + "</h4>"
                                + optsHtml + "</div>";
                        }
                    });
                    host.innerHTML = html || "<p class='fw-note'>" + fwEscape(T("No option sets match.", "没有匹配的选项集。")) + "</p>";
                    var countEl = document.getElementById("fw-optionset-count");
                    if (countEl) { countEl.textContent = String(shownFields); }
                };

                var collectOptionsetFieldsFromMetadata = function (attrs, record, formLabels, optionSetMap) {
                    var fields = [];
                    (attrs || []).forEach(function (attr) {
                        var logical = attr.LogicalName || "";
                        var type = attr.AttributeType || "";
                        var rawOptions = null;
                        var typeLabel = OPTION_TYPE_LABELS[type] || type;
                        var osMeta = (optionSetMap && optionSetMap[logical]) || attr.OptionSet || null;
                        var normalized = fwNormalizeOptionSet(osMeta, type === "Boolean");
                        if (normalized && normalized.length) {
                            rawOptions = normalized.map(function (o) {
                                return { Value: o.value, Label: { UserLocalizedLabel: { Label: o.label } }, Color: o.color };
                            });
                            if (type === "Boolean") { typeLabel = "Two Options"; }
                        } else if (attr.OptionSet && Array.isArray(attr.OptionSet.Options) && attr.OptionSet.Options.length) {
                            rawOptions = attr.OptionSet.Options;
                        } else if (type === "Boolean") {
                            typeLabel = "Two Options";
                            rawOptions = [
                                { Value: 1, Label: { UserLocalizedLabel: { Label: "Yes" } }, Color: null },
                                { Value: 0, Label: { UserLocalizedLabel: { Label: "No" } }, Color: null }
                            ];
                        } else if (type === "Picklist" || type === "MultiSelectPicklist" || type === "State" || type === "Status") {
                            rawOptions = [];
                        }
                        if (!rawOptions) { return; }
                        var options = rawOptions.map(function (o) {
                            var lbl = "";
                            try { lbl = o.Label && o.Label.UserLocalizedLabel && o.Label.UserLocalizedLabel.Label; } catch (e) { lbl = ""; }
                            if (!lbl && o.Label && o.Label.LocalizedLabels && o.Label.LocalizedLabels[0]) {
                                lbl = o.Label.LocalizedLabels[0].Label || "";
                            }
                            return { value: String(o.Value), label: lbl || "", color: o.Color || null };
                        });
                        var label = formLabels[logical] || "";
                        if (!label) {
                            try { label = attr.DisplayName && attr.DisplayName.UserLocalizedLabel && attr.DisplayName.UserLocalizedLabel.Label; } catch (e) { label = ""; }
                        }
                        var current = null;
                        if (record && Object.prototype.hasOwnProperty.call(record, logical)) { current = record[logical]; }
                        fields.push({
                            logical: logical,
                            label: label || logical,
                            type: type,
                            typeLabel: typeLabel,
                            globalSet: !!(osMeta && osMeta.IsGlobal),
                            current: current,
                            options: options
                        });
                    });
                    fields.sort(function (a, b) { return a.logical.localeCompare(b.logical); });
                    return fields;
                };

                var loadFormOptionsets = function () {
                    var entityName = fwGetEntityName();
                    var recordId = fwGetRecordId();
                    var formFields = [];
                    try {
                        Xrm.Page.ui.controls.forEach(function (control) {
                            try {
                                if (!control || !control.getControlType) { return; }
                                var ct = control.getControlType();
                                if (ct !== "optionset" && ct !== "multiselectoptionset" && ct !== "boolean") { return; }
                                var name = control.getName();
                                if (!name) { return; }
                                if (formFields.some(function (x) { return x.logical === name; })) { return; }
                                var attr = control.getAttribute ? control.getAttribute() : null;
                                var attrType = attr && attr.getAttributeType ? attr.getAttributeType() : (ct === "boolean" ? "boolean" : "optionset");
                                var opts = [];
                                if (control.getOptions) {
                                    (control.getOptions() || []).forEach(function (o) {
                                        if (!o || o.value === null || o.value === undefined) { return; }
                                        opts.push({ value: String(o.value), label: String(o.text || ""), color: null });
                                    });
                                }
                                var current = attr && attr.getValue ? attr.getValue() : null;
                                formFields.push({
                                    logical: name,
                                    label: control.getLabel ? control.getLabel() : name,
                                    type: attrType,
                                    typeLabel: ct === "boolean" ? "Two Options" : ct === "multiselectoptionset" ? "MultiSelect" : "OptionSet",
                                    current: current,
                                    options: opts
                                });
                            } catch (e) { /* ignore single control */ }
                        });
                    } catch (e) { /* ignore */ }

                    return fwGetEntitySetName(entityName).then(function (entitySetName) {
                        return Promise.all([
                            FormWorkbench.WebApi.fetchJson(
                                "EntityDefinitions(LogicalName='" + encodeURIComponent(entityName) + "')/Attributes?$select=LogicalName,DisplayName,AttributeType,IsPrimaryId,IsLogical&$filter=IsValidForRead eq true",
                                { annotations: true }
                            ),
                            FormWorkbench.WebApi.fetchJson(encodeURIComponent(entitySetName) + "(" + encodeURIComponent(recordId) + ")", { annotations: true }).catch(function () { return null; }),
                            fwFetchAttributeOptionSets(entityName)
                        ]);
                    }).then(function (results) {
                        var attrs = (results[0] && results[0].value) || [];
                        var record = results[1];
                        var optionSetMap = results[2] || {};
                        var formLabels = {};
                        formFields.forEach(function (f) { formLabels[f.logical] = f.label; });
                        var metaFields = collectOptionsetFieldsFromMetadata(attrs, record, formLabels, optionSetMap);
                        var merged = metaFields.map(function (mf) {
                            var ff = formFields.filter(function (f) { return f.logical === mf.logical; })[0];
                            if (ff) {
                                mf.current = ff.current;
                                if (ff.options.length) { mf.options = ff.options; }
                                mf.label = ff.label || mf.label;
                            }
                            return mf;
                        });
                        formFields.forEach(function (ff) {
                            if (!merged.some(function (m) { return m.logical === ff.logical; })) {
                                merged.push(ff);
                            }
                        });
                        merged.sort(function (a, b) { return a.logical.localeCompare(b.logical); });
                        optionsetState.formData = { fields: merged };
                        optionsetState.entityData = { fields: metaFields };
                        renderOptionsetView();
                    });
                };

                var buildOptionsetExports = function () {
                    var data = optionsetState.allEntity ? optionsetState.entityData : optionsetState.formData;
                    return (data && data.fields) || [];
                };

                var toEnumMember = function (label) {
                    var clean = String(label || "").replace(/[^A-Za-z0-9\u4e00-\u9fff]+/g, " ").trim();
                    if (!clean) { return "Value"; }
                    var out = clean.split(/\s+/).map(function (p) { return p.charAt(0).toUpperCase() + p.slice(1); }).join("");
                    if (/^[0-9]/.test(out)) { out = "_" + out; }
                    return out;
                };

                var exportOptionsetsJson = function () {
                    var fields = buildOptionsetExports();
                    var out = {};
                    fields.forEach(function (f) {
                        out[f.logical] = (f.options || []).map(function (o) { return { value: Number(o.value) || o.value, label: o.label }; });
                    });
                    fwCopy(JSON.stringify(out, null, 2), T("OptionSet JSON", "OptionSet JSON"));
                };

                var exportOptionsetsCs = function () {
                    var fields = buildOptionsetExports().filter(function (f) { return (f.options || []).length; });
                    var lines = ["// Generated by Form Workbench for Dataverse", "namespace Generated.Enums", "{"];
                    fields.forEach(function (f) {
                        var name = String(f.logical || "").split("_").map(function (p) { return p.charAt(0).toUpperCase() + p.slice(1); }).join("");
                        lines.push("    public enum " + name);
                        lines.push("    {");
                        var seen = {};
                        (f.options || []).forEach(function (o) {
                            var member = toEnumMember(o.label) || ("Value" + o.value);
                            if (seen[member]) { member = member + "_" + String(o.value).replace(/-/g, "Minus"); }
                            seen[member] = true;
                            lines.push("        " + member + " = " + o.value + ",");
                        });
                        lines.push("    }");
                        lines.push("");
                    });
                    lines.push("}");
                    fwCopy(lines.join("\n"), T("C# enums", "C# 枚举"));
                };

                var exportOptionsetsTs = function () {
                    var fields = buildOptionsetExports().filter(function (f) { return (f.options || []).length; });
                    var lines = ["// Generated by Form Workbench for Dataverse"];
                    fields.forEach(function (f) {
                        var name = String(f.logical || "").split("_").map(function (p) { return p.charAt(0).toUpperCase() + p.slice(1); }).join("");
                        lines.push("export enum " + name + " {");
                        var seen = {};
                        (f.options || []).forEach(function (o) {
                            var member = toEnumMember(o.label) || ("Value" + o.value);
                            if (seen[member]) { member = member + "_" + String(o.value).replace(/-/g, "Minus"); }
                            seen[member] = true;
                            var num = Number(o.value);
                            lines.push("    " + member + " = " + (isNaN(num) ? JSON.stringify(o.value) : num) + ",");
                        });
                        lines.push("}");
                        lines.push("");
                    });
                    fwCopy(lines.join("\n"), T("TypeScript enums", "TypeScript 枚举"));
                };

                $("#fw-action-optionset-viewer").click(function () {
                    try {
                        if (!Xrm || !Xrm.Page || !Xrm.Page.data || !Xrm.Page.data.entity) {
                            FormWorkbench.Errors.WrongPageWarning();
                            return;
                        }
                        optionsetState.allEntity = false;
                        optionsetState.formData = null;
                        optionsetState.entityData = null;
                        optionsetState.filter = "";
                        $("#fw-optionset-filter").val("");
                        $("#fw-optionset-all-entity").prop("checked", false);
                        renderOptionsetView();
                        openAdvancedModal("#fw-optionset-popup");
                        loadFormOptionsets().catch(function (err) {
                            FormWorkbench.UI.ShowNotification(T("Could not load option sets: ", "无法加载选项集：") + (err && err.message ? err.message : err), "error");
                        });
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-optionset-filter").on("input", function () {
                    optionsetState.filter = this.value || "";
                    renderOptionsetView();
                });
                $("#fw-optionset-all-entity").on("change", function () {
                    optionsetState.allEntity = this.checked;
                    if (this.checked && !optionsetState.entityData && optionsetState.formData) {
                        var entityName = fwGetEntityName();
                        var encEntity = encodeURIComponent(entityName);
                        var formLabels = {};
                        (optionsetState.formData.fields || []).forEach(function (f) { formLabels[f.logical] = f.label; });
                        FormWorkbench.WebApi.fetchJson(
                            "EntityDefinitions(LogicalName='" + encEntity + "')/Attributes?$select=LogicalName,DisplayName,AttributeType,IsPrimaryId,IsLogical&$filter=IsValidForRead eq true",
                            { annotations: true }
                        ).then(function (data) {
                            var attrs = (data && data.value) || [];
                            return fwFetchAttributeOptionSets(entityName).then(function (optionSetMap) {
                                optionsetState.entityData = { fields: collectOptionsetFieldsFromMetadata(attrs, null, formLabels, optionSetMap) };
                                renderOptionsetView();
                            });
                        }).catch(function () { optionsetState.allEntity = false; renderOptionsetView(); });
                        return;
                    }
                    renderOptionsetView();
                });
                var optionsetOptionLine = function (val, lbl) {
                    val = String(val === null || val === undefined ? "" : val);
                    lbl = String(lbl === null || lbl === undefined ? "" : lbl);
                    return lbl ? (val + " — " + lbl) : val;
                };
                var copyOptionsetAllOptions = function (logical) {
                    var data = optionsetState.allEntity ? optionsetState.entityData : optionsetState.formData;
                    var field = null;
                    ((data && data.fields) || []).some(function (f) {
                        if (String(f.logical) === String(logical)) { field = f; return true; }
                        return false;
                    });
                    if (!field) { return; }
                    var lines = (field.options || []).map(function (o) { return optionsetOptionLine(o.value, o.label); }).filter(function (line) { return line !== ""; });
                    if (!lines.length) {
                        FormWorkbench.UI.ShowNotification(T("No options to copy.", "该选项集没有可复制的选项。"), "warning");
                        return;
                    }
                    fwCopy(lines.join("\n"), T("All " + lines.length + " options of ", "全部 " + lines.length + " 个选项：") + field.logical);
                };
                $("#fw-optionset-list").on("click", ".fw-os-opt", function (ev) {
                    ev.stopPropagation();
                    var val = this.getAttribute("data-val");
                    var lbl = this.getAttribute("data-label") || "";
                    var line = optionsetOptionLine(val, lbl);
                    fwCopy(line, line);
                });
                $("#fw-optionset-list").on("click", ".fw-os-copy-all", function (ev) {
                    ev.stopPropagation();
                    copyOptionsetAllOptions(this.getAttribute("data-logical") || "");
                });
                $("#fw-optionset-list").on("click", ".fw-os-field-name", function (ev) {
                    ev.stopPropagation();
                    var card = this.closest ? this.closest(".fw-os-card") : null;
                    var logical = card ? (card.getAttribute("data-logical") || "") : "";
                    if (logical) { copyOptionsetAllOptions(logical); }
                });
                $("#fw-optionset-list").on("click", ".fw-os-card h4 code", function (ev) {
                    ev.stopPropagation();
                    fwCopy(this.getAttribute("data-copy") || this.textContent, this.textContent);
                });
                var optionsetFlatRows = function () {
                    var rows = [];
                    buildOptionsetExports().forEach(function (f) {
                        (f.options || []).forEach(function (o) {
                            rows.push({ Field: f.logical, DisplayName: f.label, Type: f.typeLabel || f.type, Value: o.value, Label: o.label, Color: o.color || "", Selected: (Array.isArray(f.current) ? f.current.map(String).indexOf(String(o.value)) > -1 : String(f.current) === String(o.value)) ? "Yes" : "" });
                        });
                    });
                    return rows;
                };
                $("#fw-optionset-export-csv").on("click", function () {
                    var lib = fwGetLib();
                    var rows = optionsetFlatRows();
                    if (!rows.length || !lib) {
                        FormWorkbench.UI.ShowNotification(T("Nothing to export.", "暂无可导出的数据。"), "warning");
                        return;
                    }
                    lib.download("optionsets.csv", lib.toCsv(rows), "text/csv;charset=utf-8");
                    FormWorkbench.UI.ShowNotification(T("Exported CSV.", "已导出 CSV。"), "success");
                });
                $("#fw-optionset-copy-md").on("click", function () {
                    var lib = fwGetLib();
                    var rows = optionsetFlatRows();
                    if (!rows.length || !lib) {
                        FormWorkbench.UI.ShowNotification(T("Nothing to copy.", "暂无可复制的数据。"), "warning");
                        return;
                    }
                    fwCopy(lib.toMarkdownTable(rows), T("Markdown table", "Markdown 表格"));
                });
                $("#fw-optionset-export-json").on("click", exportOptionsetsJson);
                $("#fw-optionset-export-cs").on("click", exportOptionsetsCs);
                $("#fw-optionset-export-ts").on("click", exportOptionsetsTs);

                /* ---------------- A2. Record JSON ---------------- */

                var jsonViewerInstance = null;

                $("#fw-action-record-json").click(function () {
                    try {
                        if (!Xrm || !Xrm.Page || !Xrm.Page.data || !Xrm.Page.data.entity) {
                            FormWorkbench.Errors.WrongPageWarning();
                            return;
                        }
                        var entityName = fwGetEntityName();
                        var recordId = fwGetRecordId();
                        $("#fw-json-desc").text(T("Loading record JSON…", "正在加载记录 JSON…"));
                        var host = document.getElementById("fw-json-body");
                        host.innerHTML = "<p class='fw-note'>" + fwEscape(T("Loading…", "加载中…")) + "</p>";
                        openAdvancedModal("#fw-json-popup");
                        fwGetEntitySetName(entityName).then(function (entitySetName) {
                            return fwGetBase().then(function (base) {
                                var url = base + "/" + encodeURIComponent(entitySetName) + "(" + encodeURIComponent(recordId) + ")";
                                return FormWorkbench.WebApi.fetchJson(encodeURIComponent(entitySetName) + "(" + encodeURIComponent(recordId) + ")", { annotations: true }).then(function (data) {
                                    $("#fw-json-desc").text(T("Full Web API JSON response of the current record.", "当前记录完整的 Web API JSON 响应。") + " · " + url);
                                    jsonViewerInstance = fwRenderJsonInto(host, data);
                                });
                            });
                        }).catch(function (err) {
                            host.innerHTML = "<pre class='fw-code fw-code-err'></pre>";
                            host.firstChild.textContent = T("Could not load record JSON: ", "无法加载记录 JSON：") + (err && err.message ? err.message : err);
                            $("#fw-json-desc").text(T("Full Web API JSON response of the current record.", "当前记录完整的 Web API JSON 响应。"));
                        });
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                /* ---------------- A5. God Mode ---------------- */

                var godModeState = null;

                var applyGodMode = function (on) {
                    var controls = Xrm.Page.ui.controls;
                    if (!godModeState) {
                        godModeState = { controls: {}, sections: {}, tabs: {} };
                    }
                    if (on) {
                        controls.forEach(function (c) {
                            try {
                                if (c.getVisible) { godModeState.controls[c.getName() + ".visible"] = c.getVisible(); }
                                if (c.getDisabled) { godModeState.controls[c.getName() + ".disabled"] = c.getDisabled(); }
                                if (c.setVisible) { c.setVisible(true); }
                                if (c.setDisabled) { c.setDisabled(false); }
                            } catch (e) { /* ignore */ }
                            try {
                                var attr = c.getAttribute ? c.getAttribute() : null;
                                if (attr && attr.getRequiredLevel && attr.setRequiredLevel) {
                                    godModeState.controls[attr.getName() + ".required"] = attr.getRequiredLevel();
                                    attr.setRequiredLevel("none");
                                }
                            } catch (e) { /* ignore */ }
                        });
                        try {
                            Xrm.Page.ui.tabs.forEach(function (t) {
                                try {
                                    if (t.getVisible) { godModeState.tabs[(t.getName ? t.getName() : "") + ".visible"] = t.getVisible(); }
                                    if (t.setVisible) { t.setVisible(true); }
                                    if (t.sections && t.sections.getAll) {
                                        t.sections.getAll().forEach(function (s) {
                                            try {
                                                if (s && s.getVisible) { godModeState.sections[(s.getName ? s.getName() : "") + ".visible"] = s.getVisible(); }
                                                if (s && s.setVisible) { s.setVisible(true); }
                                            } catch (e) { /* ignore */ }
                                        });
                                    }
                                } catch (e) { /* ignore */ }
                            });
                        } catch (e) { /* ignore */ }
                    } else {
                        controls.forEach(function (c) {
                            try {
                                if (c.getName && godModeState.controls[c.getName() + ".visible"] !== undefined && c.setVisible) {
                                    c.setVisible(godModeState.controls[c.getName() + ".visible"]);
                                }
                                if (c.getName && godModeState.controls[c.getName() + ".disabled"] !== undefined && c.setDisabled) {
                                    c.setDisabled(godModeState.controls[c.getName() + ".disabled"]);
                                }
                            } catch (e) { /* ignore */ }
                            try {
                                var attr = c.getAttribute ? c.getAttribute() : null;
                                if (attr && attr.getName && attr.setRequiredLevel) {
                                    var prev = godModeState.controls[attr.getName() + ".required"];
                                    if (prev !== undefined) { attr.setRequiredLevel(prev); }
                                }
                            } catch (e) { /* ignore */ }
                        });
                        try {
                            Xrm.Page.ui.tabs.forEach(function (t) {
                                try {
                                    var prev = godModeState.tabs[(t.getName ? t.getName() : "") + ".visible"];
                                    if (prev !== undefined && t.setVisible) { t.setVisible(prev); }
                                    if (t.sections && t.sections.getAll) {
                                        t.sections.getAll().forEach(function (s) {
                                            try {
                                                var sp = godModeState.sections[(s.getName ? s.getName() : "") + ".visible"];
                                                if (sp !== undefined && s.setVisible) { s.setVisible(sp); }
                                            } catch (e) { /* ignore */ }
                                        });
                                    }
                                } catch (e) { /* ignore */ }
                            });
                        } catch (e) { /* ignore */ }
                    }
                };

                $("#fw-action-god-mode").click(function () {
                    try {
                        if (!Xrm || !Xrm.Page || !Xrm.Page.ui) {
                            FormWorkbench.Errors.WrongPageWarning();
                            return;
                        }
                        if (!FormWorkbench._godModeOn) {
                            applyGodMode(true);
                            FormWorkbench._godModeOn = true;
                            $("#fw-action-god-mode").addClass("fw-item-on");
                            FormWorkbench.UI.ShowNotification(T("God Mode ON: fields unlocked, hidden fields/tabs/sections revealed, required cleared. Click again to restore.", "上帝模式已开启：已解锁全部字段、显示隐藏字段/选项卡/分区并清除必填。再次点击可尽量还原。"), "success");
                        } else {
                            applyGodMode(false);
                            FormWorkbench._godModeOn = false;
                            $("#fw-action-god-mode").removeClass("fw-item-on");
                            FormWorkbench.UI.ShowNotification(T("God Mode OFF: previous field states restored where possible.", "上帝模式已关闭：已尽量还原字段初始状态。"), "info");
                        }
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                /* ---------------- D3. Expand All Tabs on One Page ---------------- */

                var allTabsState = {
                    active: false,
                    busy: false,
                    runId: 0,
                    mode: null,
                    doc: null,
                    origTabBtn: null,
                    injectedNodes: [],
                    styleEl: null,
                    pillEl: null
                };

                var getFormTabsList = function () {
                    var tabs = [];
                    if (Xrm && Xrm.Page && Xrm.Page.ui && Xrm.Page.ui.tabs && Xrm.Page.ui.tabs.getAll) {
                        try { tabs = Xrm.Page.ui.tabs.getAll() || []; } catch (e) { tabs = []; }
                    } else if (Xrm && Xrm.Page && Xrm.Page.ui && Xrm.Page.ui.tabs && Xrm.Page.ui.tabs.forEach) {
                        try { Xrm.Page.ui.tabs.forEach(function (t) { tabs.push(t); }); } catch (e) { tabs = []; }
                    }
                    return tabs;
                };

                var allTabsWait = function (ms) {
                    return new Promise(function (resolve) { setTimeout(resolve, ms); });
                };

                var updateToggleTabsButton = function () {
                    var el = document.getElementById("fw-action-toggle-tabs");
                    if (!el) { return; }
                    var txt = el.querySelector(".fw-txt");
                    if (allTabsState.busy) {
                        el.classList.add("fw-item-on");
                        if (txt) { txt.textContent = T("Loading all tabs…", "正在展开全部 Tab…"); }
                    } else if (allTabsState.active) {
                        el.classList.add("fw-item-on");
                        if (txt) { txt.textContent = T("All Tabs Expanded (Restore)", "已单页展开 Tab（点此还原）"); }
                    } else if (FormWorkbench._tabsCollapsed) {
                        el.classList.add("fw-item-on");
                        if (txt) { txt.textContent = T("All Tabs Collapsed (Expand)", "原生 Tab 已折叠（点此展开）"); }
                    } else {
                        el.classList.remove("fw-item-on");
                        if (txt) { txt.textContent = T("Expand All Tabs (1 Page)", "单页展开全部 Tab"); }
                    }
                };

                var allTabsSafe = function (obj, fn, fallback) {
                    try {
                        if (obj && typeof obj[fn] === "function") {
                            var value = obj[fn]();
                            return value === null || value === undefined ? fallback : value;
                        }
                    } catch (e) { /* ignore */ }
                    return fallback;
                };

                var allTabsInOwnUi = function (node) {
                    try {
                        if (!node || !node.closest) { return false; }
                        return !!(node.closest("#fw-root") || node.closest("#fw-alltabs-stack") || node.closest(".fw-alltabs-divider") || node.closest(".fw-alltabs-clone-wrap"));
                    } catch (e) { return false; }
                };

                var allTabsIsVisible = function (el) {
                    if (!el || !el.isConnected) { return false; }
                    try {
                        if (el.hasAttribute("hidden")) { return false; }
                        var view = (el.ownerDocument && el.ownerDocument.defaultView) || window;
                        var cs = view.getComputedStyle(el);
                        if (cs && (cs.display === "none" || cs.visibility === "hidden")) { return false; }
                        if (el.getClientRects && el.getClientRects().length === 0) { return false; }
                    } catch (e) { /* ignore */ }
                    return true;
                };

                var allTabsNorm = function (value) {
                    return String(value === null || value === undefined ? "" : value)
                        .replace(/[_\-]+/g, " ")
                        .replace(/\s+/g, " ")
                        .trim()
                        .toLowerCase();
                };

                var allTabsKey = function (value) {
                    return String(value === null || value === undefined ? "" : value).toLowerCase().replace(/[^a-z0-9]/g, "");
                };

                var allTabsTabLabel = function (btn) {
                    if (!btn) { return ""; }
                    return String(btn.getAttribute("title") || btn.getAttribute("aria-label") || btn.textContent || "").trim();
                };

                var allTabsCommonAncestor = function (els) {
                    if (!els || !els.length) { return null; }
                    var ancestor = els[0];
                    while (ancestor && !els.every(function (el) { return ancestor === el || (ancestor.contains && ancestor.contains(el)); })) {
                        ancestor = ancestor.parentElement;
                    }
                    return ancestor;
                };

                var getFormTargetDoc = function () {
                    try {
                        var cw = FormWorkbench.TargetFrame.GetContent();
                        if (cw && cw.document && (cw.document.querySelector('[role="tablist"]') || cw.document.querySelector('ul[id^="tablist_"]'))) {
                            return cw.document;
                        }
                    } catch (e) { /* ignore */ }
                    return document;
                };

                var findFormTabButtons = function (doc) {
                    var lists = [];
                    Array.prototype.forEach.call(doc.querySelectorAll('[role="tablist"], ul[id^="tablist_"]'), function (list) {
                        if (!allTabsInOwnUi(list) && lists.indexOf(list) === -1) { lists.push(list); }
                    });
                    var best = [];
                    var bestScore = -1;
                    lists.forEach(function (list) {
                        var raw = Array.prototype.slice.call(list.querySelectorAll('[role="tab"], li[data-id^="tablist-"], [data-lp-id^="form-tab-"]'));
                        var tabs = [];
                        raw.forEach(function (btn) {
                            if (tabs.indexOf(btn) > -1 || allTabsInOwnUi(btn)) { return; }
                            if (btn.getAttribute("aria-disabled") === "true" || btn.disabled) { return; }
                            if (btn.getAttribute("aria-haspopup") === "menu") { return; }
                            var did = String(btn.getAttribute("data-id") || "").toLowerCase();
                            if (/more_button|overflow|related/.test(did)) { return; }
                            var lbl = allTabsTabLabel(btn).toLowerCase();
                            if (!lbl || lbl === "related" || lbl === "相关" || lbl === "related records" || lbl === "相关记录") { return; }
                            tabs.push(btn);
                        });
                        if (!tabs.length) { return; }
                        var nestedInSection = !!(list.closest && list.closest("section[data-id]"));
                        var score = tabs.length + (nestedInSection ? -1000 : 0);
                        if (tabs.some(function (b) { return /form-tab-/i.test(b.getAttribute("data-lp-id") || ""); })) { score += 50; }
                        if (tabs.some(function (b) { return /^tablist-/i.test(b.getAttribute("data-id") || ""); })) { score += 20; }
                        if (score > bestScore) { bestScore = score; best = tabs; }
                    });
                    return best;
                };

                var findTabButtonFor = function (tabBtns, tabName, tabLabel) {
                    var labelNorm = allTabsNorm(tabLabel);
                    var nameNorm = allTabsNorm(tabName);
                    var nameKey = allTabsKey(tabName);
                    var i;
                    if (labelNorm) {
                        for (i = 0; i < tabBtns.length; i++) {
                            if (allTabsNorm(allTabsTabLabel(tabBtns[i])) === labelNorm) { return tabBtns[i]; }
                        }
                    }
                    if (nameNorm) {
                        for (i = 0; i < tabBtns.length; i++) {
                            var did = String(tabBtns[i].getAttribute("data-id") || "").toLowerCase();
                            var stripped = did.replace(/^tablist-/, "").replace(/_tab$/, "");
                            var didNorm = allTabsNorm(stripped);
                            var didKey = allTabsKey(stripped);
                            if (didNorm === nameNorm || (didKey && didKey === nameKey) || (nameKey && didKey && didKey.indexOf(nameKey) === 0)) { return tabBtns[i]; }
                        }
                    }
                    if (nameKey) {
                        for (i = 0; i < tabBtns.length; i++) {
                            var idKey = allTabsKey((tabBtns[i].id || "") + " " + (tabBtns[i].getAttribute("data-id") || ""));
                            if (idKey && idKey.indexOf(nameKey) > -1) { return tabBtns[i]; }
                        }
                    }
                    return null;
                };

                var getTabSections = function (tab) {
                    var sections = [];
                    if (!tab) { return sections; }
                    try {
                        if (tab.sections && typeof tab.sections.getAll === "function") {
                            sections = tab.sections.getAll() || [];
                        } else if (tab.sections && typeof tab.sections.forEach === "function") {
                            tab.sections.forEach(function (s) { sections.push(s); });
                        }
                    } catch (e) { sections = []; }
                    return sections;
                };

                var getTabSectionNames = function (tab) {
                    var names = [];
                    getTabSections(tab).forEach(function (s) {
                        var n = allTabsSafe(s, "getName", "");
                        if (n) { names.push(String(n)); }
                    });
                    return names;
                };

                var getTabControlNames = function (tab) {
                    var names = [];
                    getTabSections(tab).forEach(function (s) {
                        var ctrls = [];
                        try {
                            if (s && s.controls && typeof s.controls.getAll === "function") { ctrls = s.controls.getAll() || []; }
                            else if (s && s.controls && typeof s.controls.forEach === "function") { s.controls.forEach(function (c) { ctrls.push(c); }); }
                        } catch (e) { ctrls = []; }
                        ctrls.forEach(function (c) {
                            var n = allTabsSafe(c, "getName", "");
                            if (n) { names.push(String(n)); }
                        });
                    });
                    return names;
                };

                var getTabDescriptors = function (doc, tabBtns) {
                    var descriptors = [];
                    var usedButtons = [];
                    var xrmTabs = getFormTabsList();
                    xrmTabs.forEach(function (tab, idx) {
                        var name = String(allTabsSafe(tab, "getName", "") || "");
                        var label = String(allTabsSafe(tab, "getLabel", "") || "");
                        var visible = true;
                        try { if (tab && typeof tab.getVisible === "function" && tab.getVisible() === false) { visible = false; } } catch (e) { /* ignore */ }
                        var btn = findTabButtonFor(tabBtns, name, label);
                        if (btn) { usedButtons.push(btn); }
                        if (!visible && !btn) { return; }
                        descriptors.push({
                            tab: tab,
                            name: name,
                            label: label || (btn ? allTabsTabLabel(btn) : ("Tab " + (idx + 1))),
                            btn: btn || null,
                            index: idx
                        });
                    });
                    if (!descriptors.length) {
                        tabBtns.forEach(function (btn, idx) {
                            descriptors.push({
                                tab: null,
                                name: "",
                                label: allTabsTabLabel(btn) || ("Tab " + (idx + 1)),
                                btn: btn,
                                index: idx
                            });
                        });
                    } else {
                        tabBtns.forEach(function (btn, idx) {
                            if (usedButtons.indexOf(btn) > -1) { return; }
                            var label = allTabsTabLabel(btn);
                            var exists = descriptors.some(function (d) { return allTabsNorm(d.label) === allTabsNorm(label); });
                            if (exists) { return; }
                            descriptors.push({
                                tab: null,
                                name: "",
                                label: label || ("Tab " + (idx + 1)),
                                btn: btn,
                                index: descriptors.length
                            });
                        });
                    }
                    return descriptors;
                };

                var findTabSectionsInDom = function (doc, desc) {
                    var allSections = Array.prototype.slice.call(doc.querySelectorAll("section[data-id], [data-id][role='region']")).filter(function (s) {
                        return !allTabsInOwnUi(s);
                    });
                    var names = desc && desc.tab ? getTabSectionNames(desc.tab) : [];
                    if (!names.length) { return []; }
                    var wanted = {};
                    names.forEach(function (n) { wanted[allTabsKey(n)] = true; });
                    return allSections.filter(function (s) {
                        var did = s.getAttribute("data-id") || "";
                        var candidates = [did, did.replace(/^section[-_]/i, ""), s.id || ""];
                        return candidates.some(function (c) {
                            var key = allTabsKey(c);
                            return !!key && !!wanted[key];
                        });
                    });
                };

                var findVisibleSectionCandidates = function (doc) {
                    return Array.prototype.slice.call(doc.querySelectorAll("section[data-id]")).filter(function (s) {
                        return !allTabsInOwnUi(s) && allTabsIsVisible(s);
                    });
                };

                var findVisibleFieldContainers = function (doc, desc) {
                    var names = desc && desc.tab ? getTabControlNames(desc.tab) : [];
                    var wanted = {};
                    names.forEach(function (n) { wanted[allTabsKey(n)] = true; });
                    return Array.prototype.slice.call(doc.querySelectorAll('[data-id$="-FieldSectionItemContainer"]')).filter(function (el) {
                        if (allTabsInOwnUi(el) || !allTabsIsVisible(el)) { return false; }
                        if (!names.length) { return true; }
                        var did = String(el.getAttribute("data-id") || "").replace(/-FieldSectionItemContainer$/i, "");
                        return !!wanted[allTabsKey(did)];
                    });
                };

                var findTabContentRoot = function (doc, desc) {
                    var btn = desc ? desc.btn : null;
                    var ctrlId = btn ? btn.getAttribute("aria-controls") : "";
                    if (ctrlId) {
                        var byCtrl = doc.getElementById(ctrlId);
                        if (byCtrl && !allTabsInOwnUi(byCtrl)) { return byCtrl; }
                    }
                    var panels = Array.prototype.slice.call(doc.querySelectorAll('[role="tabpanel"]')).filter(function (p) {
                        return !allTabsInOwnUi(p) && allTabsIsVisible(p);
                    });
                    if (panels.length) {
                        var sections = findTabSectionsInDom(doc, desc).filter(allTabsIsVisible);
                        if (sections.length) {
                            var hit = panels.filter(function (p) { return p.contains(sections[0]); });
                            if (hit.length) { return hit[0]; }
                        }
                        if (panels.length === 1) { return panels[0]; }
                    }
                    var matched = findTabSectionsInDom(doc, desc).filter(allTabsIsVisible);
                    if (matched.length) {
                        var root = allTabsCommonAncestor(matched);
                        if (root && root.tagName !== "BODY" && root.tagName !== "HTML") { return root; }
                    }
                    var containers = findVisibleFieldContainers(doc, desc);
                    if (containers.length) {
                        var fieldRoot = allTabsCommonAncestor(containers);
                        if (fieldRoot && fieldRoot.tagName !== "BODY" && fieldRoot.tagName !== "HTML") { return fieldRoot; }
                    }
                    return null;
                };

                var isDescActive = function (desc) {
                    if (!desc || !desc.btn || !desc.btn.isConnected) { return false; }
                    var sel = desc.btn.getAttribute("aria-selected");
                    if (sel === "true") { return true; }
                    if (sel === "false") { return false; }
                    if (desc.btn.getAttribute("aria-current") === "true") { return true; }
                    return /\b(active|selected|is-selected)\b/i.test(String(desc.btn.className || ""));
                };

                var waitForActive = function (desc, timeoutMs) {
                    var start = Date.now();
                    return new Promise(function (resolve) {
                        var check = function () {
                            if (isDescActive(desc)) { resolve(true); return; }
                            if (Date.now() - start >= timeoutMs) { resolve(false); return; }
                            setTimeout(check, 40);
                        };
                        check();
                    });
                };

                var clickTabButton = function (btn) {
                    if (!btn || !btn.isConnected) { return; }
                    try { btn.click(); } catch (e) { /* ignore */ }
                    if (isDescActive({ btn: btn })) { return; }
                    try {
                        var inner = btn.querySelector ? btn.querySelector("button, a") : null;
                        if (inner && inner !== btn) { inner.click(); }
                    } catch (e) { /* ignore */ }
                };

                var switchToTab = function (desc) {
                    var hasSelectState = !!(desc.btn && desc.btn.hasAttribute && desc.btn.hasAttribute("aria-selected"));
                    if (desc.btn && desc.btn.isConnected) {
                        clickTabButton(desc.btn);
                    } else if (desc.tab && typeof desc.tab.setFocus === "function") {
                        try { desc.tab.setFocus(); } catch (e) { /* ignore */ }
                    }
                    if (!hasSelectState) { return Promise.resolve(true); }
                    return waitForActive(desc, 320).then(function (ok) {
                        if (ok) { return true; }
                        if (desc.btn && desc.btn.isConnected) {
                            try {
                                ["mousedown", "mouseup", "click"].forEach(function (type) {
                                    desc.btn.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: desc.btn.ownerDocument.defaultView }));
                                });
                            } catch (e) { /* ignore */ }
                        }
                        if (desc.tab && typeof desc.tab.setFocus === "function") {
                            try { desc.tab.setFocus(); } catch (e) { /* ignore */ }
                        }
                        return waitForActive(desc, 700);
                    });
                };

                var contentSignatureOf = function (els) {
                    return (els || []).map(function (s) {
                        var text = (s.textContent || "").replace(/\s+/g, " ").trim().slice(0, 160);
                        var did = s.getAttribute ? (s.getAttribute("data-id") || "") : "";
                        return did + ":" + text.length + ":" + String(s.innerHTML || "").length + ":" + text;
                    }).join("|");
                };

                var activeContentSignature = function (doc) {
                    var sections = findVisibleSectionCandidates(doc);
                    if (sections.length) { return contentSignatureOf(sections); }
                    var panels = Array.prototype.slice.call(doc.querySelectorAll("[role=\"tabpanel\"]")).filter(function (p) {
                        return !allTabsInOwnUi(p) && allTabsIsVisible(p);
                    });
                    return contentSignatureOf(panels);
                };

                var waitForTabRendered = function (doc, desc, previousSignature, timeoutMs) {
                    var hasNames = !!(desc && desc.tab && getTabSectionNames(desc.tab).length);
                    var start = Date.now();
                    return new Promise(function (resolve) {
                        var check = function () {
                            var matched = findTabSectionsInDom(doc, desc).filter(allTabsIsVisible);
                            if (matched.length) { resolve(matched); return; }
                            var rootCandidate = findTabContentRoot(doc, desc);
                            if (rootCandidate && rootCandidate !== doc.body && rootCandidate !== doc.documentElement) {
                                var rootText = String(rootCandidate.textContent || "").trim();
                                var rootSig = contentSignatureOf([rootCandidate]);
                                if (rootText && (!previousSignature || rootSig !== previousSignature)) {
                                    resolve([rootCandidate]);
                                    return;
                                }
                                if (!hasNames) {
                                    var visibleNow = findVisibleSectionCandidates(doc);
                                    if (visibleNow.length) {
                                        var visSig = contentSignatureOf(visibleNow);
                                        if (!previousSignature || visSig !== previousSignature) {
                                            resolve(visibleNow);
                                            return;
                                        }
                                    }
                                }
                            }
                            if (Date.now() - start >= timeoutMs) {
                                var fallback = hasNames ? findTabSectionsInDom(doc, desc) : [];
                                if (fallback.length) { resolve(fallback); return; }
                                var vis = findVisibleSectionCandidates(doc);
                                if (vis.length) {
                                    var vsig = contentSignatureOf(vis);
                                    if (!previousSignature || vsig !== previousSignature) { resolve(vis); return; }
                                }
                                var rootFallback = findTabContentRoot(doc, desc);
                                if (rootFallback) {
                                    var rsig = contentSignatureOf([rootFallback]);
                                    if (!previousSignature || rsig !== previousSignature) { resolve([rootFallback]); return; }
                                }
                                resolve(null);
                                return;
                            }
                            setTimeout(check, 60);
                        };
                        check();
                    });
                };

                var allTabsIsVisiblyRendered = function (el) {
                    if (!allTabsIsVisible(el)) { return false; }
                    try {
                        var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                        if (!rect || rect.width < 2 || rect.height < 2) { return false; }
                        var view = (el.ownerDocument && el.ownerDocument.defaultView) || window;
                        var cs = view.getComputedStyle(el);
                        if (cs && (parseFloat(cs.opacity) === 0 || cs.visibility === "hidden" || cs.display === "none")) { return false; }
                    } catch (e) { /* ignore */ }
                    return true;
                };

                var getIframeState = function (iframe) {
                    var state = { sameOrigin: false, ready: true, doc: null };
                    try {
                        var doc = null;
                        try { doc = iframe.contentDocument; } catch (e) { doc = null; }
                        if (!doc) { state.sameOrigin = false; state.ready = true; return state; }
                        state.sameOrigin = true;
                        state.doc = doc;
                        var srcAttr = "";
                        try { srcAttr = iframe.getAttribute("src") || ""; } catch (e) { srcAttr = ""; }
                        var srcdocAttr = "";
                        try { srcdocAttr = iframe.getAttribute("srcdoc") || ""; } catch (e) { srcdocAttr = ""; }
                        var href = "";
                        try { href = (doc.location && doc.location.href) || ""; } catch (e) { href = ""; }
                        var readyState = doc.readyState || "complete";
                        var body = doc.body;
                        var hasContent = !!(body && (String(body.innerHTML || "").trim().length > 0 || String(body.textContent || "").trim().length > 0));
                        var isAboutBlank = /^about:blank/i.test(srcAttr) || /^about:blank/i.test(href);
                        var isAboutSrcdoc = !srcAttr && !!srcdocAttr;
                        if (!srcAttr && !srcdocAttr && !hasContent) { state.ready = true; return state; }
                        if (isAboutBlank && !hasContent) { state.ready = false; return state; }
                        if (isAboutSrcdoc) { state.ready = readyState === "complete" && hasContent; return state; }
                        state.ready = readyState === "complete" && (hasContent || iframe.__fwAllTabsLoaded === true);
                        return state;
                    } catch (e) {
                        state.sameOrigin = false;
                        state.ready = true;
                        return state;
                    }
                };

                var serializeIframeDocument = function (iframe) {
                    try {
                        var cdoc = null;
                        try { cdoc = iframe.contentDocument; } catch (e) { cdoc = null; }
                        if (!cdoc || !cdoc.documentElement) { return null; }
                        var rootClone = cdoc.documentElement.cloneNode(true);
                        if (!rootClone) { return null; }
                        Array.prototype.forEach.call(rootClone.querySelectorAll("script"), function (s) {
                            if (s.parentNode) { s.parentNode.removeChild(s); }
                        });
                        Array.prototype.forEach.call(rootClone.querySelectorAll("*"), function (el) {
                            Array.prototype.slice.call(el.attributes || []).forEach(function (attr) {
                                var n = attr.name.toLowerCase();
                                if (n.indexOf("on") === 0 || n === "integrity") { el.removeAttribute(attr.name); }
                            });
                        });
                        Array.prototype.forEach.call(rootClone.querySelectorAll("meta[http-equiv]"), function (m) {
                            if (String(m.getAttribute("http-equiv") || "").toLowerCase() === "refresh" && m.parentNode) {
                                m.parentNode.removeChild(m);
                            }
                        });
                        var baseHref = "";
                        try {
                            var src = iframe.src || "";
                            if (src && !/^about:/i.test(src)) { baseHref = src; }
                            else { baseHref = cdoc.baseURI || (cdoc.location && cdoc.location.href) || ""; }
                        } catch (e) { baseHref = ""; }
                        var head = rootClone.querySelector("head");
                        if (!head) {
                            head = cdoc.createElement("head");
                            if (rootClone.firstChild) { rootClone.insertBefore(head, rootClone.firstChild); } else { rootClone.appendChild(head); }
                        }
                        if (baseHref && !/^about:/i.test(baseHref)) {
                            var baseEl = head.querySelector("base");
                            if (!baseEl) {
                                baseEl = cdoc.createElement("base");
                                if (head.firstChild) { head.insertBefore(baseEl, head.firstChild); } else { head.appendChild(baseEl); }
                            }
                            baseEl.setAttribute("href", baseHref);
                        }
                        return "<!DOCTYPE html>" + rootClone.outerHTML;
                    } catch (e) {
                        return null;
                    }
                };

                var hookTabIframes = function (sections, onLoad) {
                    sections.forEach(function (sec) {
                        if (!sec || !sec.querySelectorAll) { return; }
                        Array.prototype.forEach.call(sec.querySelectorAll("iframe"), function (fr) {
                            if (fr.__fwAllTabsHooked) { return; }
                            try {
                                fr.__fwAllTabsHooked = true;
                                fr.addEventListener("load", function () {
                                    fr.__fwAllTabsLoaded = true;
                                    onLoad();
                                });
                                var st = getIframeState(fr);
                                if (st.ready && st.doc && fr.getAttribute("src")) { fr.__fwAllTabsLoaded = true; }
                            } catch (e) { /* ignore */ }
                        });
                    });
                };

                var waitForTabContentReady = function (doc, desc, found, timeoutMs) {
                    var maxWait = timeoutMs || 5000;
                    var quietMs = 450;
                    var minWait = 220;
                    var start = Date.now();
                    var lastChange = Date.now();
                    var observers = [];
                    var observedRoots = [];
                    var markChange = function () { lastChange = Date.now(); };
                    var getCurrentSections = function () {
                        var matched = (desc && desc.tab) ? findTabSectionsInDom(doc, desc).filter(allTabsIsVisible) : [];
                        if (matched.length) { return matched; }
                        var visible = findVisibleSectionCandidates(doc);
                        if (visible.length) { return visible; }
                        return found || [];
                    };
                    var observeRoot = function (root) {
                        if (!root || observedRoots.indexOf(root) > -1) { return; }
                        observedRoots.push(root);
                        try {
                            var view = (root.ownerDocument && root.ownerDocument.defaultView) || window;
                            var MO = view.MutationObserver || window.MutationObserver;
                            if (!MO) { return; }
                            var mo = new MO(markChange);
                            mo.observe(root, {
                                childList: true,
                                subtree: true,
                                characterData: true,
                                attributes: true,
                                attributeFilter: ["hidden", "aria-hidden", "aria-busy", "style", "class", "src", "srcdoc"]
                            });
                            observers.push(mo);
                        } catch (e) { /* ignore */ }
                    };
                    var observeIframeDocs = function (sections) {
                        sections.forEach(function (sec) {
                            if (!sec || !sec.querySelectorAll) { return; }
                            Array.prototype.forEach.call(sec.querySelectorAll("iframe"), function (fr) {
                                var st = getIframeState(fr);
                                if (!st.doc) { return; }
                                observeRoot(st.doc.body || st.doc.documentElement);
                            });
                        });
                    };
                    var initialSections = getCurrentSections();
                    initialSections.forEach(observeRoot);
                    hookTabIframes(initialSections, markChange);
                    return new Promise(function (resolve) {
                        var finished = false;
                        var finish = function () {
                            if (finished) { return; }
                            finished = true;
                            observers.forEach(function (mo) { try { mo.disconnect(); } catch (e) { /* ignore */ } });
                            var finalSections = getCurrentSections();
                            if (!finalSections.length && found && found.length) { finalSections = found; }
                            resolve(finalSections);
                        };
                        var check = function () {
                            if (finished) { return; }
                            var now = Date.now();
                            var elapsed = now - start;
                            var current = getCurrentSections();
                            current.forEach(observeRoot);
                            hookTabIframes(current, markChange);
                            observeIframeDocs(current);
                            var iframesReady = true;
                            var busy = false;
                            current.forEach(function (sec) {
                                if (!sec || !sec.querySelectorAll) { return; }
                                Array.prototype.forEach.call(sec.querySelectorAll("iframe"), function (fr) {
                                    if (!allTabsIsVisible(fr) && fr.getClientRects && fr.getClientRects().length === 0) { return; }
                                    var st = getIframeState(fr);
                                    if (!st.ready) { iframesReady = false; }
                                });
                                Array.prototype.forEach.call(sec.querySelectorAll('[aria-busy="true"], [role="progressbar"], [class*="spinner" i], [class*="loading" i], [class*="shimmer" i], [class*="skeleton" i]'), function (ind) {
                                    if (ind.__fwAllTabsOwnIndicator) { return; }
                                    if (!allTabsIsVisiblyRendered(ind)) { return; }
                                    var cls = String((ind.className && ind.className.baseVal !== undefined) ? ind.className.baseVal : (ind.className || ""));
                                    if (ind.getAttribute("aria-busy") === "true" || ind.getAttribute("role") === "progressbar" || /spinner|loading|shimmer|skeleton/i.test(cls)) {
                                        busy = true;
                                    }
                                });
                            });
                            var quiet = (now - lastChange) >= quietMs;
                            if ((elapsed >= minWait && quiet && iframesReady && !busy) || elapsed >= maxWait) {
                                finish();
                                return;
                            }
                            setTimeout(check, 120);
                        };
                        check();
                    });
                };

                var cloneNodeWithFormState = function (node) {
                    var liveControls = node.querySelectorAll ? node.querySelectorAll("input,textarea,select") : [];
                    var states = [];
                    Array.prototype.forEach.call(liveControls, function (el) {
                        states.push({
                            value: el.value,
                            checked: !!el.checked,
                            selectedIndex: el.tagName === "SELECT" ? el.selectedIndex : -1
                        });
                    });
                    var liveIframes = node.querySelectorAll ? node.querySelectorAll("iframe") : [];
                    var iframeSnapshots = [];
                    Array.prototype.forEach.call(liveIframes, function (fr) {
                        iframeSnapshots.push(serializeIframeDocument(fr));
                    });
                    var liveCanvases = node.querySelectorAll ? node.querySelectorAll("canvas") : [];
                    var canvasImages = [];
                    Array.prototype.forEach.call(liveCanvases, function (cv) {
                        var dataUrl = null;
                        try { dataUrl = cv.toDataURL("image/png"); } catch (e) { dataUrl = null; }
                        canvasImages.push(dataUrl);
                    });
                    var clone = node.cloneNode(true);
                    if (clone.removeAttribute) { clone.removeAttribute("id"); }
                    if (clone.querySelectorAll) {
                        Array.prototype.forEach.call(clone.querySelectorAll("[id]"), function (n) { n.removeAttribute("id"); });
                        Array.prototype.forEach.call(clone.querySelectorAll("input,textarea,select"), function (el) { el.removeAttribute("name"); el.removeAttribute("autofocus"); });
                    }
                    var cloneControls = clone.querySelectorAll ? clone.querySelectorAll("input,textarea,select") : [];
                    Array.prototype.forEach.call(cloneControls, function (el, idx) {
                        var st = states[idx];
                        if (!st) { return; }
                        if (el.tagName === "SELECT") {
                            if (st.selectedIndex >= 0 && el.options && el.options.length > st.selectedIndex) { el.selectedIndex = st.selectedIndex; }
                            Array.prototype.forEach.call(el.options || [], function (opt, oi) {
                                if (oi === st.selectedIndex) { opt.setAttribute("selected", "selected"); } else { opt.removeAttribute("selected"); }
                            });
                        } else if (el.tagName === "TEXTAREA") {
                            el.textContent = st.value === null || st.value === undefined ? "" : String(st.value);
                        } else if (el.type === "checkbox" || el.type === "radio") {
                            if (st.checked) { el.setAttribute("checked", "checked"); } else { el.removeAttribute("checked"); }
                            el.checked = st.checked;
                        } else {
                            el.setAttribute("value", st.value === null || st.value === undefined ? "" : String(st.value));
                        }
                        el.setAttribute("tabindex", "-1");
                    });
                    var cloneIframes = clone.querySelectorAll ? clone.querySelectorAll("iframe") : [];
                    Array.prototype.forEach.call(cloneIframes, function (fr, idx) {
                        var html = iframeSnapshots[idx];
                        if (html) {
                            fr.removeAttribute("src");
                            fr.removeAttribute("loading");
                            fr.setAttribute("srcdoc", html);
                        } else {
                            var srcVal = fr.getAttribute("src");
                            if (srcVal) { fr.setAttribute("src", srcVal); }
                        }
                        fr.setAttribute("tabindex", "-1");
                    });
                    var cloneCanvases = clone.querySelectorAll ? clone.querySelectorAll("canvas") : [];
                    Array.prototype.forEach.call(cloneCanvases, function (cv, idx) {
                        var dataUrl = canvasImages[idx];
                        if (!dataUrl) { return; }
                        try {
                            var img = cv.ownerDocument.createElement("img");
                            Array.prototype.forEach.call(cv.attributes || [], function (attr) {
                                if (attr.name === "id") { return; }
                                try { img.setAttribute(attr.name, attr.value); } catch (e) { /* ignore */ }
                            });
                            img.setAttribute("src", dataUrl);
                            img.setAttribute("alt", "");
                            img.style.pointerEvents = "none";
                            if (cv.parentNode) { cv.parentNode.replaceChild(img, cv); }
                        } catch (e) { /* ignore */ }
                    });
                    if (clone.removeAttribute) {
                        clone.removeAttribute("hidden");
                        clone.removeAttribute("aria-hidden");
                    }
                    if (clone.classList) { clone.classList.add("fw-alltabs-clone"); }
                    return clone;
                };

                var captureTabSnapshot = function (doc, desc, previousSignature) {
                    return waitForTabRendered(doc, desc, previousSignature, 1500).then(function (found) {
                        if (!found || !found.length) { return null; }
                        return waitForTabContentReady(doc, desc, found, 8000).then(function (sections) {
                            if (!sections || !sections.length) { sections = found; }
                            var label = desc.label || ("Tab " + ((desc.index || 0) + 1));
                            var clones = sections.map(function (s) { return cloneNodeWithFormState(s); });
                            return {
                                label: label,
                                nodes: clones,
                                btn: desc.btn || null,
                                tab: desc.tab || null,
                                index: desc.index || 0
                            };
                        });
                    });
                };

                var showAllTabsPill = function (count) {
                    if (allTabsState.pillEl && allTabsState.pillEl.parentNode) {
                        allTabsState.pillEl.parentNode.removeChild(allTabsState.pillEl);
                    }
                    var root = document.getElementById("fw-root") || document.body;
                    var pill = document.createElement("div");
                    pill.id = "fw-alltabs-pill";
                    var dot = document.createElement("span");
                    dot.className = "fw-pill-dot";
                    pill.appendChild(dot);
                    var label = document.createElement("span");
                    label.textContent = T("All " + count + " tabs shown on one page", "已单页展开全部 " + count + " 个 Tab");
                    pill.appendChild(label);
                    var btn = document.createElement("button");
                    btn.type = "button";
                    btn.textContent = T("Restore Tabs", "还原分页");
                    btn.addEventListener("click", function () { restoreAllTabsInPage(false); });
                    pill.appendChild(btn);
                    root.appendChild(pill);
                    allTabsState.pillEl = pill;
                };

                var restoreAllTabsInPage = function (silent) {
                    allTabsState.runId += 1;
                    allTabsState.busy = false;
                    if (allTabsState.styleEl && allTabsState.styleEl.parentNode) {
                        allTabsState.styleEl.parentNode.removeChild(allTabsState.styleEl);
                    }
                    allTabsState.styleEl = null;
                    allTabsState.injectedNodes.forEach(function (n) {
                        try { if (n && n.parentNode) { n.parentNode.removeChild(n); } } catch (e) { /* ignore */ }
                    });
                    allTabsState.injectedNodes = [];
                    if (allTabsState.pillEl && allTabsState.pillEl.parentNode) {
                        allTabsState.pillEl.parentNode.removeChild(allTabsState.pillEl);
                    }
                    allTabsState.pillEl = null;
                    var origBtn = allTabsState.origTabBtn;
                    var wasActive = allTabsState.active;
                    allTabsState.active = false;
                    allTabsState.mode = null;
                    allTabsState.origTabBtn = null;
                    allTabsState.doc = null;
                    updateToggleTabsButton();
                    if (origBtn && origBtn.isConnected && origBtn.getAttribute && origBtn.getAttribute("aria-selected") !== "true") {
                        try { origBtn.click(); } catch (e) { /* ignore */ }
                    }
                    if (!silent && wasActive) {
                        FormWorkbench.UI.ShowNotification(T("Restored default tabbed layout.", "已还原表单默认分页视图。"), "info");
                    }
                };

                var injectAllTabsStyle = function (doc) {
                    var existing = doc.getElementById("fw-alltabs-style");
                    if (existing && existing.parentNode) { existing.parentNode.removeChild(existing); }
                    var st = doc.createElement("style");
                    st.id = "fw-alltabs-style";
                    st.textContent =
                        ".fw-alltabs-clone{display:block!important;visibility:visible!important;opacity:1!important;height:auto!important;max-height:none!important;overflow:visible!important;position:relative!important;width:100%!important;box-sizing:border-box!important;}" +
                        ".fw-alltabs-divider{display:flex!important;align-items:center;justify-content:space-between;gap:10px;width:100%!important;box-sizing:border-box!important;grid-column:1/-1!important;flex:0 0 100%!important;margin:14px 0 8px!important;padding:7px 12px!important;border-radius:8px!important;border-left:4px solid #4f46e5!important;background:rgba(79,70,229,0.09)!important;color:#312e81!important;font:600 13px/1.3 'Segoe UI',system-ui,sans-serif!important;text-align:left!important;}" +
                        ".fw-alltabs-divider > span{min-width:0;overflow-wrap:anywhere;}" +
                        ".fw-alltabs-divider button{border:1px solid #4f46e5;background:#fff;color:#4f46e5;border-radius:6px;padding:3px 10px;font:600 11.5px/1.3 'Segoe UI',system-ui,sans-serif;cursor:pointer;white-space:nowrap;}" +
                        ".fw-alltabs-divider button:hover{background:#eef2ff;}" +
                        "#fw-alltabs-stack{display:block!important;width:100%!important;box-sizing:border-box!important;margin-top:12px!important;grid-column:1/-1!important;flex:0 0 100%!important;}" +
                        ".fw-alltabs-item{display:block!important;width:100%!important;box-sizing:border-box!important;}" +
                        ".fw-alltabs-clone-wrap{display:block!important;width:100%!important;box-sizing:border-box!important;margin:0 0 18px!important;padding:10px 12px 14px!important;border:1px dashed rgba(79,70,229,0.35)!important;border-radius:8px!important;background:transparent!important;overflow:visible!important;}" +
                        ".fw-alltabs-clone-wrap input,.fw-alltabs-clone-wrap textarea,.fw-alltabs-clone-wrap select,.fw-alltabs-clone-wrap button,.fw-alltabs-clone-wrap a,.fw-alltabs-clone-wrap [role='button'],.fw-alltabs-clone-wrap iframe{pointer-events:none!important;}" +
                        ".fw-alltabs-clone-wrap iframe{display:block!important;max-width:100%!important;}" +
                        ".fw-alltabs-clone-wrap section{display:block!important;width:100%!important;max-width:100%!important;height:auto!important;max-height:none!important;overflow:visible!important;visibility:visible!important;opacity:1!important;box-sizing:border-box!important;}";
                    (doc.head || doc.documentElement).appendChild(st);
                    allTabsState.styleEl = st;
                };

                var buildAllTabsStack = function (doc, snapshots) {
                    var stack = doc.createElement("div");
                    stack.id = "fw-alltabs-stack";
                    snapshots.forEach(function (snap) {
                        var item = doc.createElement("div");
                        item.className = "fw-alltabs-item";
                        var divider = doc.createElement("div");
                        divider.className = "fw-alltabs-divider";
                        var titleSpan = doc.createElement("span");
                        titleSpan.textContent = snap.label;
                        divider.appendChild(titleSpan);
                        if (snap.btn || snap.tab) {
                            var swBtn = doc.createElement("button");
                            swBtn.type = "button";
                            swBtn.textContent = T("Switch to Edit", "切换到此 Tab 编辑");
                            swBtn.addEventListener("click", function () {
                                var targetBtn = snap.btn;
                                var targetTab = snap.tab;
                                restoreAllTabsInPage(true);
                                try {
                                    if (targetBtn && targetBtn.isConnected) {
                                        if (targetBtn.getAttribute("aria-selected") !== "true") { clickTabButton(targetBtn); }
                                    } else if (targetTab && typeof targetTab.setFocus === "function") {
                                        targetTab.setFocus();
                                    }
                                } catch (e) { /* ignore */ }
                            });
                            divider.appendChild(swBtn);
                        }
                        var wrap = doc.createElement("div");
                        wrap.className = "fw-alltabs-clone-wrap";
                        wrap.setAttribute("data-tab-label", snap.label);
                        snap.nodes.forEach(function (n) { wrap.appendChild(n); });
                        item.appendChild(divider);
                        item.appendChild(wrap);
                        stack.appendChild(item);
                    });
                    return stack;
                };

                var findLiveAnchor = function (doc, desc) {
                    var sections = findTabSectionsInDom(doc, desc).filter(allTabsIsVisible);
                    if (sections.length) {
                        var anchor = allTabsCommonAncestor(sections);
                        if (anchor && anchor.tagName !== "BODY" && anchor.tagName !== "HTML") {
                            return { anchor: anchor, sections: sections, kind: "sections" };
                        }
                    }
                    var visibleSections = findVisibleSectionCandidates(doc);
                    if (visibleSections.length) {
                        var visAnchor = allTabsCommonAncestor(visibleSections);
                        if (visAnchor && visAnchor.tagName !== "BODY" && visAnchor.tagName !== "HTML") {
                            return { anchor: visAnchor, sections: visibleSections, kind: "sections" };
                        }
                    }
                    var root = findTabContentRoot(doc, desc);
                    if (root && root.parentNode) {
                        return { anchor: root, sections: [root], kind: "panel" };
                    }
                    return null;
                };

                var placeAllTabsStack = function (doc, live, stack, origLabel) {
                    var anchor = live.anchor;
                    if (!anchor || !anchor.parentNode) { return false; }
                    var activeDiv = doc.createElement("div");
                    activeDiv.className = "fw-alltabs-divider fw-alltabs-divider-live";
                    var activeTitle = doc.createElement("span");
                    activeTitle.textContent = origLabel + " (" + T("Active / Editable", "当前激活 · 可编辑") + ")";
                    activeDiv.appendChild(activeTitle);
                    if (live.kind === "sections" && live.sections.length === 1 && anchor.tagName === "SECTION") {
                        var host = anchor.parentNode;
                        host.insertBefore(activeDiv, anchor);
                        host.insertBefore(stack, anchor.nextSibling);
                    } else {
                        if (anchor.firstChild) {
                            anchor.insertBefore(activeDiv, anchor.firstChild);
                        } else {
                            anchor.appendChild(activeDiv);
                        }
                        anchor.appendChild(stack);
                    }
                    allTabsState.injectedNodes.push(activeDiv);
                    allTabsState.injectedNodes.push(stack);
                    return true;
                };

                var expandAllTabsInPage = function () {
                    if (allTabsState.busy) { return; }
                    if (allTabsState.active) {
                        restoreAllTabsInPage(false);
                        return;
                    }
                    var xrmTabs = getFormTabsList();
                    var doc = getFormTargetDoc();
                    var tabBtns = findFormTabButtons(doc);

                    // Classic / accordion form without a UCI horizontal tablist
                    if (tabBtns.length < 2) {
                        if (!xrmTabs.length) {
                            FormWorkbench.UI.ShowNotification(T("No tabs found on this form.", "当前表单没有选项卡。"), "warning");
                            return;
                        }
                        var canToggle = xrmTabs.some(function (t) { return t && typeof t.setDisplayState === "function"; });
                        if (!canToggle) {
                            FormWorkbench.UI.ShowNotification(T("This form does not expose tab display state (setDisplayState).", "当前表单不支持控制选项卡展开状态（setDisplayState）。"), "warning");
                            return;
                        }
                        if (FormWorkbench._tabsCollapsed) {
                            xrmTabs.forEach(function (t) { try { if (t && t.setDisplayState) { t.setDisplayState("expanded"); } } catch (e) { /* ignore */ } });
                            FormWorkbench._tabsCollapsed = false;
                            updateToggleTabsButton();
                            FormWorkbench.UI.ShowNotification(T("Expanded all " + xrmTabs.length + " form tabs.", "已展开全部 " + xrmTabs.length + " 个表单选项卡。"), "success");
                        } else {
                            xrmTabs.forEach(function (t) { try { if (t && t.setDisplayState) { t.setDisplayState("collapsed"); } } catch (e) { /* ignore */ } });
                            FormWorkbench._tabsCollapsed = true;
                            updateToggleTabsButton();
                            FormWorkbench.UI.ShowNotification(T("Collapsed all " + xrmTabs.length + " form tabs.", "已折叠全部 " + xrmTabs.length + " 个表单选项卡。"), "info");
                        }
                        return;
                    }

                    var descriptors = getTabDescriptors(doc, tabBtns);
                    if (descriptors.length < 2) {
                        FormWorkbench.UI.ShowNotification(T("Only one tab was found on this form.", "当前表单只有一个选项卡。"), "warning");
                        return;
                    }

                    var origIdx = -1;
                    for (var i = 0; i < descriptors.length; i++) {
                        if (isDescActive(descriptors[i])) { origIdx = i; break; }
                    }
                    if (origIdx === -1) {
                        for (var j = 0; j < descriptors.length; j++) {
                            if (findTabSectionsInDom(doc, descriptors[j]).filter(allTabsIsVisible).length) { origIdx = j; break; }
                        }
                    }
                    if (origIdx === -1) { origIdx = 0; }
                    var origDesc = descriptors[origIdx];

                    allTabsState.busy = true;
                    allTabsState.runId += 1;
                    var runId = allTabsState.runId;
                    updateToggleTabsButton();
                    FormWorkbench.UI.ShowNotification(T("Loading all " + descriptors.length + " tabs onto one page…", "正在加载全部 " + descriptors.length + " 个 Tab 到当前页…"), "info", 8000);

                    var snapshots = [];
                    var failures = 0;
                    var seq = Promise.resolve();

                    descriptors.forEach(function (desc, idx) {
                        if (idx === origIdx) { return; }
                        seq = seq.then(function () {
                            if (allTabsState.runId !== runId || !doc.documentElement || !doc.documentElement.isConnected) {
                                throw new Error("aborted");
                            }
                            var prevSig = activeContentSignature(doc);
                            FormWorkbench.UI.ShowNotification(
                                T("Loading tab " + (idx + 1) + " / " + descriptors.length + ": ", "正在加载 Tab " + (idx + 1) + " / " + descriptors.length + "：") + fwEscape(desc.label),
                                "info", 8000
                            );
                            return switchToTab(desc).then(function (switched) {
                                if (!switched) { failures += 1; return null; }
                                return captureTabSnapshot(doc, desc, prevSig);
                            }).then(function (snap) {
                                if (!snap || !snap.nodes.length) { failures += 1; return; }
                                snap.index = idx;
                                snapshots.push(snap);
                            });
                        });
                    });

                    seq.then(function () {
                        if (allTabsState.runId !== runId) { return null; }
                        if (origDesc.btn && origDesc.btn.isConnected) {
                            if (!isDescActive(origDesc)) { clickTabButton(origDesc.btn); }
                        } else if (origDesc.tab && typeof origDesc.tab.setFocus === "function") {
                            try { origDesc.tab.setFocus(); } catch (e) { /* ignore */ }
                        }
                        return waitForActive(origDesc, 900).then(function () { return allTabsWait(300); });
                    }).then(function () {
                        if (allTabsState.runId !== runId) { return; }
                        allTabsState.busy = false;
                        if (!snapshots.length) {
                            updateToggleTabsButton();
                            FormWorkbench.UI.ShowNotification(T("Could not expand additional tabs on this page.", "当前页面未能展开其他选项卡。"), "warning");
                            return;
                        }
                        var live = findLiveAnchor(doc, origDesc);
                        if (!live) {
                            updateToggleTabsButton();
                            FormWorkbench.UI.ShowNotification(T("Could not locate the active tab content to expand.", "未能定位当前激活 Tab 的内容区域。"), "warning");
                            return;
                        }
                        injectAllTabsStyle(doc);
                        var stack = buildAllTabsStack(doc, snapshots);
                        if (!placeAllTabsStack(doc, live, stack, origDesc.label)) {
                            updateToggleTabsButton();
                            FormWorkbench.UI.ShowNotification(T("Could not expand additional tabs on this page.", "当前页面未能展开其他选项卡。"), "warning");
                            return;
                        }
                        allTabsState.active = true;
                        allTabsState.mode = "uci-live";
                        allTabsState.doc = doc;
                        allTabsState.origTabBtn = origDesc.btn || null;
                        updateToggleTabsButton();
                        showAllTabsPill(snapshots.length + 1);
                        var total = snapshots.length + 1;
                        if (failures) {
                            FormWorkbench.UI.ShowNotification(
                                T("Shown " + total + " of " + descriptors.length + " tabs on one page (" + failures + " could not be captured). Click 'Restore Tabs' to revert.", "已单页展开 " + total + " / " + descriptors.length + " 个 Tab（" + failures + " 个未能捕获）。点击「还原分页」可恢复。"),
                                "warning"
                            );
                        } else {
                            FormWorkbench.UI.ShowNotification(
                                T("Shown all " + total + " tabs on one page. Click 'Restore Tabs' to revert.", "已单页展开全部 " + total + " 个 Tab。点击「还原分页」可恢复。"),
                                "success"
                            );
                        }
                    }).catch(function () {
                        if (allTabsState.runId !== runId) { return; }
                        allTabsState.busy = false;
                        updateToggleTabsButton();
                        FormWorkbench.UI.ShowNotification(T("Could not expand additional tabs on this page.", "当前页面未能展开其他选项卡。"), "warning");
                    });
                };

                $("#fw-action-toggle-tabs").click(function () {
                    try {
                        expandAllTabsInPage();
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                /* ---------------- B1. Plugin Trace Log ---------------- */

                var traceState = { logs: [], selectedId: null };

                var fwFmtTime = function (val) {
                    if (!val) { return ""; }
                    try {
                        var d = new Date(val);
                        if (isNaN(d.getTime())) { return String(val); }
                        var pad = function (n) { return n < 10 ? "0" + n : String(n); };
                        return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
                    } catch (e) { return String(val); }
                };

                var traceRenderDetail = function (log) {
                    var host = document.getElementById("fw-trace-detail");
                    if (!host) { return; }
                    if (!log) {
                        host.innerHTML = "<p class='fw-note'>" + fwEscape(T("Select a log on the left to inspect its details.", "选择左侧记录查看详情。")) + "</p>";
                        return;
                    }
                    var mode = log.mode === 1 ? T("Synchronous", "同步") : log.mode === 0 ? T("Asynchronous", "异步") : String(log.mode);
                    var html = "<div class='fw-row-actions' style='margin-bottom:8px;flex-wrap:wrap;'>";
                    html += "<span class='fw-status-pill " + (log.exceptiondetails ? "fw-status-error" : "fw-status-active") + "'>" + (log.exceptiondetails ? fwEscape(T("Exception", "异常")) : fwEscape(T("Success", "成功"))) + "</span>";
                    html += "<span class='fw-type-badge'>" + fwEscape(log.messagename || "") + "</span>";
                    html += "<span class='fw-type-badge' title='" + fwEscape(log.typename || "") + "'>" + fwEscape(log.typename || "") + "</span>";
                    html += "<span class='fw-type-badge'>" + fwEscape(mode) + " · depth " + fwEscape(log.depth) + "</span>";
                    html += "<span class='fw-type-badge'>" + fwEscape(String(log.performanceexecutionduration == null ? "?" : log.performanceexecutionduration)) + " ms</span>";
                    html += "<button type='button' class='fw-link-btn' id='fw-trace-copy-stack'>" + fwEscape(T("Copy stack", "复制堆栈")) + "</button>";
                    html += "<button type='button' class='fw-link-btn' id='fw-trace-copy-json'>" + fwEscape(T("Copy JSON", "复制 JSON")) + "</button>";
                    html += "</div>";
                    html += "<p class='fw-note'>" + fwEscape(fwFmtTime(log.createdon)) + " · " + fwEscape(log.primaryentity || "") + " · " + fwEscape(log.operationtype == null ? "" : String(log.operationtype)) + " · " + fwEscape(log.pluginstepid || "") + "</p>";
                    html += "<p class='fw-panel-title'>" + fwEscape(T("Message Block", "Message Block")) + "</p>";
                    html += "<pre class='fw-code'>" + fwEscape(log.messageblock || T("(empty)", "（空）")) + "</pre>";
                    if (log.exceptiondetails) {
                        html += "<p class='fw-panel-title' style='margin-top:10px;'>" + fwEscape(T("Exception Details", "异常详情")) + "</p>";
                        html += "<pre class='fw-code fw-code-err'>" + fwEscape(log.exceptiondetails) + "</pre>";
                    }
                    host.innerHTML = html;
                    var copyStack = document.getElementById("fw-trace-copy-stack");
                    if (copyStack) {
                        copyStack.addEventListener("click", function () {
                            fwCopy(log.exceptiondetails || log.messageblock || "", T("Trace log content", "跟踪日志内容"));
                        });
                    }
                    var copyJson = document.getElementById("fw-trace-copy-json");
                    if (copyJson) {
                        copyJson.addEventListener("click", function () {
                            fwCopy(JSON.stringify(log, null, 2), T("Trace log JSON", "跟踪日志 JSON"));
                        });
                    }
                };

                var traceFiltered = function () {
                    var onlyExc = $("#fw-trace-exceptions").prop("checked");
                    var message = String($("#fw-trace-message").val() || "").trim().toLowerCase();
                    var typeVal = String($("#fw-trace-type").val() || "");
                    return traceState.logs.filter(function (l) {
                        if (onlyExc && !l.exceptiondetails) { return false; }
                        if (message && String(l.messagename || "").toLowerCase().indexOf(message) === -1) { return false; }
                        if (typeVal && String(l.typename || "") !== typeVal) { return false; }
                        return true;
                    });
                };

                var traceRenderList = function () {
                    var list = traceFiltered();
                    var $body = $("#fw-trace-body").empty();
                    if (!list.length) {
                        $("<tr></tr>").append($("<td colspan='4' class='fw-muted-empty'></td>").text(T("No plugin trace logs match the filters.", "没有符合筛选条件的插件跟踪日志。"))).appendTo($body);
                    } else {
                        list.forEach(function (l) {
                            var $tr = $("<tr></tr>").attr("data-log-id", l.plugintracelogid).css("cursor", "pointer");
                            if (l.plugintracelogid === traceState.selectedId) { $tr.addClass("fw-row-selected"); }
                            $("<td></td>").text(fwFmtTime(l.createdon)).appendTo($tr);
                            var $msg = $("<td></td>");
                            $("<span class='fw-type-badge'></span>").text(l.messagename || "").appendTo($msg);
                            if (l.exceptiondetails) {
                                $("<span class='fw-status-pill fw-status-error' style='margin-left:4px;'>!</span>").appendTo($msg);
                            }
                            $msg.appendTo($tr);
                            $("<td></td>").text(l.primaryentity || "").appendTo($tr);
                            $("<td></td>").text(l.performanceexecutionduration == null ? "" : String(l.performanceexecutionduration)).appendTo($tr);
                            $tr.on("click", function () {
                                traceState.selectedId = l.plugintracelogid;
                                $("#fw-trace-body tr").removeClass("fw-row-selected");
                                $tr.addClass("fw-row-selected");
                                traceRenderDetail(l);
                            });
                            $body.append($tr);
                        });
                    }
                    var countEl = document.getElementById("fw-trace-count");
                    if (countEl) { countEl.textContent = list.length + " / " + traceState.logs.length; }
                };

                var traceQuery = function () {
                    var entityName = fwGetEntityName();
                    var entityOnly = $("#fw-trace-entity-only").prop("checked") && entityName;
                    var hours = $("#fw-trace-hours").val();
                    var filters = [];
                    if (entityOnly) {
                        filters.push("primaryentity eq '" + entityName + "'");
                    }
                    if (hours) {
                        var since = new Date(Date.now() - parseInt(hours, 10) * 3600 * 1000).toISOString();
                        filters.push("createdon ge " + since);
                    }
                    // plugintracelog has `primaryentity` (table name) but no `primaryentityid` column.
                    var query = "plugintracelogs?$select=plugintracelogid,typename,messagename,primaryentity,createdon,mode,operationtype,depth,performanceexecutionduration,messageblock,exceptiondetails,pluginstepid,correlationid&$orderby=createdon desc&$top=50";
                    if (filters.length) {
                        query += "&$filter=" + encodeURIComponent(filters.join(" and "));
                    }
                    traceState.logs = [];
                    traceState.selectedId = null;
                    $("#fw-trace-body").empty().append("<tr><td colspan='4' class='fw-muted-empty'>" + fwEscape(T("Loading…", "加载中…")) + "</td></tr>");
                    traceRenderDetail(null);
                    return FormWorkbench.WebApi.fetchJson(query, { annotations: true }).then(function (data) {
                        traceState.logs = (data && data.value) || [];
                        var types = {};
                        traceState.logs.forEach(function (l) { if (l.typename) { types[l.typename] = true; } });
                        var $sel = $("#fw-trace-type");
                        var prev = $sel.val() || "";
                        $sel.empty().append("<option value=''>" + fwEscape(T("All plugin types", "全部插件类型")) + "</option>");
                        Object.keys(types).sort().forEach(function (t) {
                            $sel.append($("<option></option>").val(t).text(t));
                        });
                        if (prev && types[prev]) { $sel.val(prev); }
                        traceRenderList();
                    }).catch(function (err) {
                        $("#fw-trace-body").empty().append("<tr><td colspan='4' class='fw-muted-empty fw-err-text'>" + fwEscape(T("Could not query plugin trace logs: ", "无法查询插件跟踪日志：") + (err && err.message ? err.message : err)) + "</td></tr>");
                    });
                };

                $("#fw-action-plugin-trace").click(function () {
                    try {
                        if (!Xrm || !Xrm.Page) {
                            FormWorkbench.Errors.WrongPageWarning();
                            return;
                        }
                        $("#fw-trace-message").val("");
                        $("#fw-trace-exceptions").prop("checked", false);
                        $("#fw-trace-hours").val("");
                        var entityName = fwGetEntityName();
                        var hasEntity = !!entityName;
                        $("#fw-trace-entity-only").prop("checked", hasEntity).prop("disabled", !hasEntity);
                        $("#fw-trace-desc").text(T("Query plugintracelogs and inspect the message block, exception details and duration.", "查询 plugintracelogs 并查看 Message Block、异常堆栈与耗时。") + (hasEntity ? " · " + entityName : ""));
                        openAdvancedModal("#fw-trace-popup");
                        traceQuery();
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });
                $("#fw-trace-run").on("click", traceQuery);
                $("#fw-trace-exceptions, #fw-trace-type").on("change", traceRenderList);
                $("#fw-trace-hours").on("change", traceQuery);
                $("#fw-trace-message").on("input", traceRenderList);
                $("#fw-trace-export-csv").on("click", function () {
                    var lib = fwGetLib();
                    var rows = traceFiltered().map(function (l) {
                        return {
                            Time: fwFmtTime(l.createdon), Message: l.messagename || "", Entity: l.primaryentity || "",
                            Type: l.typename || "", Mode: l.mode === 1 ? "Sync" : "Async", Depth: l.depth,
                            DurationMs: l.performanceexecutionduration, HasException: l.exceptiondetails ? "Yes" : "No"
                        };
                    });
                    if (!rows.length || !lib) {
                        FormWorkbench.UI.ShowNotification(T("Nothing to export.", "暂无可导出的数据。"), "warning");
                        return;
                    }
                    lib.download("plugin-trace-logs.csv", lib.toCsv(rows), "text/csv;charset=utf-8");
                    FormWorkbench.UI.ShowNotification(T("Exported CSV.", "已导出 CSV。"), "success");
                });
                $("#fw-trace-copy-md").on("click", function () {
                    var lib = fwGetLib();
                    var rows = traceFiltered().map(function (l) {
                        return {
                            Time: fwFmtTime(l.createdon), Message: l.messagename || "", Entity: l.primaryentity || "",
                            Type: l.typename || "", DurationMs: l.performanceexecutionduration, Exception: l.exceptiondetails ? "Yes" : "No"
                        };
                    });
                    if (!rows.length || !lib) {
                        FormWorkbench.UI.ShowNotification(T("Nothing to export.", "暂无可导出的数据。"), "warning");
                        return;
                    }
                    fwCopy(lib.toMarkdownTable(rows), T("Markdown table", "Markdown 表格"));
                });


                /* ---------------- B4. Form Events & JS Libraries ---------------- */

                var parseFormXml = function (xmlText) {
                    var doc = new DOMParser().parseFromString(xmlText, "application/xml");
                    if (!doc || doc.getElementsByTagName("parsererror").length) {
                        throw new Error("Invalid formxml");
                    }
                    var libraries = [];
                    var events = { onload: [], onsave: [], onchange: [], tabStateChange: [] };
                    var libNodes = doc.getElementsByTagName("Library");
                    for (var i = 0; i < libNodes.length; i++) {
                        var ln = libNodes[i].getAttribute("name");
                        if (ln && libraries.indexOf(ln) === -1) { libraries.push(ln); }
                    }
                    // Field controls referencing attributes (id -> datafieldname)
                    var controlCtx = {};
                    var ctrlNodes = doc.getElementsByTagName("control");
                    for (var c = 0; c < ctrlNodes.length; c++) {
                        var ctrl = ctrlNodes[c];
                        var cid = ctrl.getAttribute("id") || "";
                        var attrName = ctrl.getAttribute("datafieldname") || "";
                        if (attrName && cid) { controlCtx[cid] = attrName; }
                    }
                    var handlerNodes = doc.getElementsByTagName("Handler");
                    for (var h = 0; h < handlerNodes.length; h++) {
                        var hn = handlerNodes[h];
                        var functionName = hn.getAttribute("functionName") || "";
                        var libName = hn.getAttribute("libraryName") || "";
                        var enabled = hn.getAttribute("enabled") !== "false";
                        var passExec = hn.getAttribute("passExecutionContext") === "true";
                        var params = [];
                        var pNodes = hn.getElementsByTagName("HandlerParameter");
                        for (var p = 0; p < pNodes.length; p++) {
                            params.push({ key: pNodes[p].getAttribute("keyName") || "", value: pNodes[p].getAttribute("value") || "" });
                        }
                        // The owning <event name="..."> determines the event type; fall back to the handler function name.
                        var eventName = "";
                        var owner = "";
                        var ctrlId = "";
                        var node = hn.parentNode;
                        while (node && node.nodeType === 1) {
                            var tag = node.tagName || "";
                            if (!eventName && /^event$/i.test(tag) && node.getAttribute("name")) {
                                eventName = String(node.getAttribute("name"));
                            }
                            if (!ctrlId && /^(control|Control)$/i.test(tag)) {
                                ctrlId = node.getAttribute("id") || "";
                                owner = ctrlId;
                            }
                            node = node.parentNode;
                        }
                        if (ctrlId && controlCtx[ctrlId]) { owner = controlCtx[ctrlId]; }
                        if (!owner && ctrlId) { owner = ctrlId; }
                        var eventType = eventName || functionName.replace(/^Mscrm\./, "").toLowerCase();
                        var normalized = String(eventType).toLowerCase();
                        var entry = {
                            event: normalized, functionName: functionName, libraryName: libName,
                            enabled: enabled, passExecutionContext: passExec, parameters: params, context: owner || ""
                        };
                        if (normalized === "onload") { events.onload.push(entry); }
                        else if (normalized === "onsave") { events.onsave.push(entry); }
                        else if (normalized === "onchange") { events.onchange.push(entry); }
                        else if (normalized === "tabstatechange") { events.tabStateChange.push(entry); }
                        else {
                            if (!events[normalized]) { events[normalized] = []; }
                            events[normalized].push(entry);
                        }
                    }
                    return { libraries: libraries, events: events, controlCtx: controlCtx };
                };

                var formEventsState = { parsed: null, jsCache: {} };

                var renderFormEventsView = function () {
                    var host = document.getElementById("fw-formevents-body");
                    if (!host) { return; }
                    var p = formEventsState.parsed;
                    if (!p) { return; }
                    var sections = [
                        { key: "onload", label: T("Form OnLoad", "表单 OnLoad") },
                        { key: "onsave", label: T("Form OnSave", "表单 OnSave") },
                        { key: "onchange", label: T("Field OnChange", "字段 OnChange") },
                        { key: "tabStateChange", label: T("TabStateChange", "选项卡状态变化") }
                    ];
                    var html = "<div class='fw-split'>";
                    html += "<div><p class='fw-panel-title'>" + fwEscape(T("Event handlers", "事件处理器")) + "</p>";
                    var any = false;
                    sections.forEach(function (s) {
                        var list = p.events[s.key] || [];
                        if (!list.length) { return; }
                        any = true;
                        html += "<div class='fw-event-group'><p class='fw-panel-title'>" + fwEscape(s.label) + " (" + list.length + ")</p>";
                        list.forEach(function (e) {
                            html += "<div class='fw-event-row" + (e.enabled ? "" : " fw-event-disabled") + "'>";
                            html += "<span class='fw-event-fn'>" + fwEscape(e.functionName || "?") + "</span>";
                            if (e.context) { html += "<span class='fw-type-badge'>" + fwEscape(e.context) + "</span>"; }
                            if (e.libraryName) {
                                html += "<button type='button' class='fw-link-btn fw-open-js' data-lib='" + fwEscape(e.libraryName) + "'>" + fwEscape(e.libraryName) + "</button>";
                            }
                            if (e.passExecutionContext) { html += "<span class='fw-type-badge'>executionContext</span>"; }
                            if (e.parameters && e.parameters.length) {
                                html += "<span class='fw-note'>" + fwEscape(e.parameters.map(function (pp) { return pp.key + "=" + pp.value; }).join(", ")) + "</span>";
                            }
                            if (!e.enabled) { html += "<span class='fw-status-pill fw-status-neutral'>disabled</span>"; }
                            html += "</div>";
                        });
                        html += "</div>";
                    });
                    if (!any) {
                        html += "<p class='fw-note'>" + fwEscape(T("No event handlers registered on this form.", "该表单未注册任何事件处理器。")) + "</p>";
                    }
                    html += "</div>";
                    html += "<div><p class='fw-panel-title'>" + fwEscape(T("Form libraries", "表单脚本库")) + "</p>";
                    if (!p.libraries.length) {
                        html += "<p class='fw-note'>" + fwEscape(T("No JS libraries attached.", "没有挂载脚本库。")) + "</p>";
                    } else {
                        p.libraries.forEach(function (lib) {
                            html += "<div class='fw-event-row'><button type='button' class='fw-link-btn fw-open-js' data-lib='" + fwEscape(lib) + "'>" + fwEscape(lib) + "</button></div>";
                        });
                    }
                    html += "<p class='fw-panel-title' style='margin-top:12px;'>" + fwEscape(T("JS source preview", "JS 源码预览")) + "</p>";
                    html += "<pre class='fw-code' id='fw-formevents-js' style='max-height:360px;'>" + fwEscape(T("Click a library name above to load its source.", "点击上方的脚本库名称加载源码。")) + "</pre>";
                    html += "</div></div>";
                    host.innerHTML = html;
                };

                var loadJsLibrary = function (libName) {
                    var pre = document.getElementById("fw-formevents-js");
                    if (!pre) { return; }
                    var name = String(libName || "").trim();
                    if (!name) { return; }
                    pre.textContent = T("Loading source of ", "正在加载源码：") + name + "…";
                    FormWorkbench.WebApi.fetchJson("webresourceset?$select=name,webresourcetype,content&$filter=name eq '" + name.replace(/'/g, "''") + "'")
                        .then(function (data) {
                            var wr = data && data.value && data.value[0];
                            if (!wr) { throw new Error("Web resource not found: " + name); }
                            var content = wr.content || "";
                            try {
                                var decoded = atob(content);
                                content = decodeURIComponent(escape(decoded));
                            } catch (e) { /* fallback raw */ }
                            pre.textContent = content || "(empty)";
                        }).catch(function (err) {
                            pre.textContent = T("Could not load source: ", "无法加载源码：") + (err && err.message ? err.message : err);
                        });
                };

                $("#fw-action-form-events").click(function () {
                    try {
                        if (!Xrm || !Xrm.Page || !Xrm.Page.data || !Xrm.Page.data.entity) {
                            FormWorkbench.Errors.WrongPageWarning();
                            return;
                        }
                        var entityName = fwGetEntityName();
                        var formId = fwGetFormId();
                        var host = document.getElementById("fw-formevents-body");
                        if (!host) {
                            // Static markup is shipped in pane.html; if it is missing, reload it from the extension package.
                            host = document.createElement("div");
                            host.id = "fw-formevents-body";
                        }
                        var modal = document.getElementById("fw-formevents-popup");
                        if (!modal) {
                            var $modal = $("<div id='fw-formevents-popup' class='fw-modal fw-modal-wide' role='dialog' aria-modal='true'>" +
                                "<div class='fw-modal-head'><div><span class='fw-modal-kicker'>" + fwEscape(T("Developer", "开发者")) + "</span><h1 class='fw-popup-header'>" + fwEscape(T("Form Events & JS Libraries", "表单事件与脚本库")) + "</h1><p class='fw-popup-description'>" + fwEscape(T("Event handlers and script libraries attached to the current form.", "当前表单挂载的事件处理器与脚本库。")) + "</p></div><button type='button' class='fw-close' id='fw-formevents-close' aria-label='Close'>✕</button></div>" +
                                "<div id='fw-formevents-body'></div>" +
                                "<div class='fw-modal-actions'><button type='button' class='fw-btn fw-btn-primary' id='fw-formevents-close-btn'>" + fwEscape(T("Close", "关闭")) + "</button></div></div>");
                            $("#fw-root").append($modal);
                            host = document.getElementById("fw-formevents-body");
                            $("#fw-formevents-close, #fw-formevents-close-btn").on("click", function () {
                                closeAdvancedModal("#fw-formevents-popup");
                            });
                        }
                        host.innerHTML = "<p class='fw-note'>" + fwEscape(T("Resolving the current form definition…", "正在解析当前表单定义…")) + "</p>";
                        openAdvancedModal("#fw-formevents-popup");
                        var query = "systemforms?$select=formid,name,type,formxml&$filter=";
                        if (formId) {
                            query += "formid eq " + formId + "&$top=1";
                        } else {
                            query += "objecttypecode eq '" + entityName + "'&$top=5";
                        }
                        FormWorkbench.WebApi.fetchJson(query).then(function (data) {
                            var forms = (data && data.value) || [];
                            var form = forms[0];
                            if (!form) { throw new Error(T("No systemform found for this form.", "未找到该表单的 systemform 记录。")); }
                            var xml = form.formxml || "";
                            formEventsState.parsed = parseFormXml(xml);
                            formEventsState.parsed.formName = form.name || "";
                            renderFormEventsView();
                            $("#fw-formevents-body").off("click.fwjs").on("click.fwjs", ".fw-open-js", function () {
                                loadJsLibrary(this.getAttribute("data-lib"));
                            });
                        }).catch(function (err) {
                            host.innerHTML = "<pre class='fw-code fw-code-err'></pre>";
                            host.firstChild.textContent = T("Could not load form events: ", "无法加载表单事件：") + (err && err.message ? err.message : err);
                        });
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                /* ---------------- B5. Record Audit History ---------------- */

                var auditState = { rows: [], raw: [] };

                var auditRender = function () {
                    var q = String($("#fw-audit-filter").val() || "").trim().toLowerCase();
                    var onlyChanges = $("#fw-audit-only-changes").prop("checked");
                    var rows = auditState.rows.filter(function (r) {
                        if (onlyChanges && !(r.oldValue || r.newValue)) { return false; }
                        if (!q) { return true; }
                        return (r.field + " " + r.oldValue + " " + r.newValue + " " + r.user + " " + r.action).toLowerCase().indexOf(q) > -1;
                    });
                    var $body = $("#fw-audit-body").empty();
                    if (!rows.length) {
                        $("<tr></tr>").append($("<td colspan='6' class='fw-muted-empty'></td>").text(T("No audit records found. Auditing may be disabled for this table or record.", "未找到审计记录。该实体或记录可能未启用审计。"))).appendTo($body);
                    }
                    rows.forEach(function (r) {
                        var $tr = $("<tr></tr>");
                        $("<td></td>").text(fwFmtTime(r.time)).appendTo($tr);
                        $("<td></td>").text(r.user).appendTo($tr);
                        $("<td></td>").append($("<span class='fw-type-badge'></span>").text(r.action)).appendTo($tr);
                        $("<td></td>").append($("<code class='fw-copyable'></code>").text(r.field).attr("title", T("Click to copy", "点击复制")).on("click", function () { fwCopy(r.field, r.field); })).appendTo($tr);
                        $("<td class='fw-cell-wrap'></td>").text(r.oldValue).appendTo($tr);
                        $("<td class='fw-cell-wrap'></td>").text(r.newValue).appendTo($tr);
                        $body.append($tr);
                    });
                    var countEl = document.getElementById("fw-audit-count");
                    if (countEl) { countEl.textContent = rows.length + " / " + auditState.rows.length; }
                };

                $("#fw-action-audit").click(function () {
                    try {
                        if (!Xrm || !Xrm.Page || !Xrm.Page.data || !Xrm.Page.data.entity) {
                            FormWorkbench.Errors.WrongPageWarning();
                            return;
                        }
                        var entityName = fwGetEntityName();
                        var recordId = fwGetRecordId();
                        auditState.rows = [];
                        auditState.raw = [];
                        $("#fw-audit-filter").val("");
                        $("#fw-audit-only-changes").prop("checked", false);
                        $("#fw-audit-body").empty().append("<tr><td colspan='6' class='fw-muted-empty'>" + fwEscape(T("Loading audit history…", "正在加载审计历史…")) + "</td></tr>");
                        openAdvancedModal("#fw-audit-popup");
                        // RetrieveRecordChangeHistory is an UNBOUND function (no Microsoft.Dynamics.CRM. prefix);
                        // passing Target=@p as a record reference is the only shape accepted by Dataverse.
                        fwGetEntitySetName(entityName).then(function (entitySetName) {
                            var target = encodeURIComponent(JSON.stringify({ "@odata.id": entitySetName + "(" + recordId + ")" }));
                            return FormWorkbench.WebApi.fetchJson("RetrieveRecordChangeHistory(Target=@p)?@p=" + target, { annotations: true });
                        }).then(function (data) {
                            var details = (data && data.AuditDetailCollection && data.AuditDetailCollection.AuditDetails) || [];
                            auditState.raw = details;
                            var rows = [];
                            var opLabel = function (op) {
                                return op === 1 ? T("Create", "创建") : op === 2 ? T("Update", "更新") : op === 3 ? T("Delete", "删除") : op === 4 ? T("Access", "访问") : op === 5 ? T("Extend", "扩展") : op === 6 ? T("Upsert", "新增或更新") : op === 7 ? T("Share", "共享") : op === 8 ? T("Assign", "分配") : op === 9 ? T("Disassociate", "取消关联") : op === 10 ? T("Delete", "删除") : String(op == null ? "" : op);
                            };
                            var valueOf = function (dict, key, side, detail, allowFormatted) {
                                var raw = dict && Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : undefined;
                                var formatted = allowFormatted && detail ? detail[side + "value@OData.Community.Display.V1.FormattedValue"] : undefined;
                                if (formatted === undefined && dict) {
                                    formatted = dict[key + "@OData.Community.Display.V1.FormattedValue"];
                                }
                                if (formatted !== undefined && formatted !== null && formatted !== "") { return String(formatted); }
                                if (raw === undefined || raw === null) { return ""; }
                                return typeof raw === "object" ? JSON.stringify(raw) : String(raw);
                            };
                            details.forEach(function (d) {
                                var audit = d.AuditRecord || d;
                                var time = audit.CreatedOn || audit.createdon || "";
                                var user = "";
                                try {
                                    user = audit["_userid_value@OData.Community.Display.V1.FormattedValue"]
                                        || audit["userid@OData.Community.Display.V1.FormattedValue"]
                                        || (audit.UserId && audit.UserId.Name)
                                        || (audit.UserId && audit.UserId.Id)
                                        || audit._userid_value
                                        || "";
                                } catch (e) { user = ""; }
                                var opVal = audit.Operation !== undefined ? audit.Operation : audit.operation;
                                var action = audit["operation@OData.Community.Display.V1.FormattedValue"] || opLabel(opVal);
                                var maskFields = [];
                                if (typeof d.AttributeMask === "string") { maskFields = d.AttributeMask.split(",").map(function (s) { return s.trim(); }).filter(Boolean); }
                                else if (Array.isArray(d.AttributeMask)) { maskFields = d.AttributeMask; }
                                var oldDict = d.OldValue && typeof d.OldValue === "object" ? d.OldValue : {};
                                var newDict = d.NewValue && typeof d.NewValue === "object" ? d.NewValue : {};
                                var keys = {};
                                maskFields.forEach(function (k) { keys[k] = true; });
                                Object.keys(oldDict).forEach(function (k) { if (k.indexOf("@") === -1) { keys[k] = true; } });
                                Object.keys(newDict).forEach(function (k) { if (k.indexOf("@") === -1) { keys[k] = true; } });
                                var fieldKeys = Object.keys(keys);
                                if (fieldKeys.length) {
                                    fieldKeys.forEach(function (k) {
                                        var allowFormatted = maskFields.length === 1 ? maskFields[0] === k : fieldKeys.length === 1;
                                        rows.push({ time: time, user: user, action: action, field: k, oldValue: valueOf(oldDict, k, "old", d, allowFormatted), newValue: valueOf(newDict, k, "new", d, allowFormatted), raw: d });
                                    });
                                } else {
                                    rows.push({ time: time, user: user, action: action, field: "(record)", oldValue: "", newValue: "", raw: d });
                                }
                            });
                            rows.sort(function (a, b) { return new Date(b.time || 0) - new Date(a.time || 0); });
                            auditState.rows = rows;
                            auditRender();
                        }).catch(function (err) {
                            $("#fw-audit-body").empty().append("<tr><td colspan='6' class='fw-muted-empty fw-err-text'>" + fwEscape(T("Could not load audit history: ", "无法加载审计历史：") + (err && err.message ? err.message : err)) + "</td></tr>");
                        });
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });
                $("#fw-audit-filter, #fw-audit-only-changes").on("input change", auditRender);
                $("#fw-audit-export-csv").on("click", function () {
                    var lib = fwGetLib();
                    var rows = auditState.rows.map(function (r) {
                        return { Time: fwFmtTime(r.time), User: r.user, Action: r.action, Field: r.field, OldValue: r.oldValue, NewValue: r.newValue };
                    });
                    if (!rows.length || !lib) {
                        FormWorkbench.UI.ShowNotification(T("Nothing to export.", "暂无可导出的数据。"), "warning");
                        return;
                    }
                    lib.download("record-audit-history.csv", lib.toCsv(rows), "text/csv;charset=utf-8");
                    FormWorkbench.UI.ShowNotification(T("Exported CSV.", "已导出 CSV。"), "success");
                });
                $("#fw-audit-copy-json").on("click", function () {
                    fwCopy(JSON.stringify(auditState.raw, null, 2), T("Audit JSON", "审计 JSON"));
                });

                /* ---------------- B2. OData Playground ---------------- */

                var odataState = { history: [], last: null, view: "tree", treeViewer: null, rawViewer: null };

                var odataHistoryKey = function () { return "fw.odata.history." + (window.location.hostname || "default"); };
                var odataReadHistory = function () {
                    try {
                        var parsed = JSON.parse(window.localStorage.getItem(odataHistoryKey()) || "[]");
                        return Array.isArray(parsed) ? parsed : [];
                    } catch (e) { return []; }
                };
                var odataWriteHistory = function (list) {
                    try { window.localStorage.setItem(odataHistoryKey(), JSON.stringify(list.slice(0, 20))); } catch (e) { /* ignore */ }
                };
                var odataFillHistory = function () {
                    var $sel = $("#fw-odata-history");
                    $sel.empty().append("<option value=''>" + fwEscape(odataState.history.length ? T("Recent requests…", "最近请求…") : T("No history yet", "暂无历史")) + "</option>");
                    odataState.history.forEach(function (h, i) {
                        var short = h.method + " " + (h.url || "").replace(/^https?:\/\/[^/]+/i, "");
                        if (short.length > 70) { short = short.slice(0, 70) + "…"; }
                        $sel.append($("<option></option>").val(String(i)).text(short));
                    });
                };
                var odataPathFromUrl = function (rawUrl, base) {
                    var u = String(rawUrl || "").trim();
                    if (!u) { return ""; }
                    if (base && u.indexOf(base) === 0) { return u.slice(base.length); }
                    return u;
                };
                var odataBuildPresets = function () {
                    var entityName = fwGetEntityName();
                    var recordId = fwGetRecordId();
                    var list = [
                        { label: "WhoAmI", method: "GET", path: "WhoAmI" },
                        { label: "My roles", method: "GET", path: "systemusers(" + getCurrentUserId() + ")/systemuserroles_association?$select=name,roleid" },
                        { label: "Solutions (top 20)", method: "GET", path: "solutions?$select=solutionid,friendlyname,uniquename,ismanaged,version&$top=20&$orderby=friendlyname" },
                        { label: "EntityDefinitions (top 20 custom)", method: "GET", path: "EntityDefinitions?$select=LogicalName,EntitySetName,DisplayName&$filter=IsCustomEntity eq true&$top=20" },
                        { label: "Audit enabled entities", method: "GET", path: "EntityDefinitions?$select=LogicalName,IsAuditEnabled&$filter=IsAuditEnabled eq true&$top=50" }
                    ];
                    if (entityName && recordId) {
                        list.unshift({ label: "Current record (GET)", method: "GET", path: "__ENTITYSET__(" + recordId + ")" });
                        list.unshift({ label: "Current record (PATCH template)", method: "PATCH", path: "__ENTITYSET__(" + recordId + ")", body: "{\n  \n}" });
                        list.unshift({
                            label: "Current record links", method: "GET",
                            path: "__ENTITYSET__(" + recordId + ")?$expand=__RELATED__"
                        });
                    }
                    if (entityName) {
                        list.push({ label: "Entity attributes (current table)", method: "GET", path: "EntityDefinitions(LogicalName='" + entityName + "')/Attributes?$select=LogicalName,AttributeType,IsCustomAttribute&$top=50" });
                    }
                    return list;
                };
                var odataResolvePath = function (path, entitySetName) {
                    return String(path || "").replace(/__ENTITYSET__/g, encodeURIComponent(entitySetName || "accounts"))
                        .replace(/__RELATED__/g, "");
                };

                var odataFillPresets = function () {
                    var $sel = $("#fw-odata-presets");
                    $sel.empty();
                    odataBuildPresets().forEach(function (p, i) {
                        $sel.append($("<option></option>").val(String(i)).text(p.label));
                    });
                    $sel.data("presets", odataBuildPresets());
                };

                var odataUpdateWriteWarn = function () {
                    var method = $("#fw-odata-method").val();
                    var warn = document.getElementById("fw-odata-write-warn");
                    if (!warn) { return; }
                    if (method === "POST" || method === "PATCH" || method === "PUT" || method === "DELETE") {
                        var envMatch = null;
                        try {
                            var rules = JSON.parse((document.getElementById("fw-root") || { getAttribute: function () { return "[]"; } }).getAttribute("data-fw-env-rules") || "[]");
                            if (fwGetLib() && fwGetLib().matchEnvLabel) { envMatch = fwGetLib().matchEnvLabel(window.location.hostname, rules); }
                        } catch (e) { envMatch = null; }
                        warn.textContent = "⚠ " + T("Write request (" + method + ") — this modifies data in the current environment.", "写请求（" + method + "）— 会修改当前环境的数据。") + (envMatch ? " [" + envMatch.label + "]" : "");
                        warn.classList.remove("fw-hidden");
                    } else {
                        warn.classList.add("fw-hidden");
                    }
                    var isWrite = method === "POST" || method === "PATCH" || method === "PUT";
                    $("#fw-odata-body-wrap").toggle(isWrite);
                };

                var odataSetView = function (view) {
                    odataState.view = view;
                    $("#fw-odata-view-tabs .fw-view-tab").removeClass("fw-view-tab-active").filter(function () {
                        return $(this).attr("data-view") === view;
                    }).addClass("fw-view-tab-active");
                    if (view === "tree") {
                        $("#fw-odata-result-tree").removeClass("fw-hidden");
                        $("#fw-odata-result-raw").addClass("fw-hidden");
                    } else {
                        $("#fw-odata-result-tree").addClass("fw-hidden");
                        $("#fw-odata-result-raw").removeClass("fw-hidden");
                    }
                };

                var odataShowResult = function (res) {
                    odataState.last = res;
                    var statusEl = document.getElementById("fw-odata-status");
                    if (statusEl) {
                        statusEl.textContent = res.status + (res.statusText ? " " + res.statusText : "");
                        statusEl.className = "fw-status-pill " + (res.ok ? "fw-status-active" : "fw-status-error");
                    }
                    var timeEl = document.getElementById("fw-odata-time");
                    if (timeEl) { timeEl.textContent = res.ms + " ms"; }
                    var rawEl = document.getElementById("fw-odata-result-raw");
                    var treeEl = document.getElementById("fw-odata-result-tree");
                    var pretty = res.text;
                    var parsed = null;
                    try {
                        parsed = res.text ? JSON.parse(res.text) : null;
                        if (parsed !== null) { pretty = JSON.stringify(parsed, null, 2); }
                    } catch (e) { parsed = null; }
                    rawEl.textContent = pretty || T("(empty response)", "（空响应）");
                    treeEl.innerHTML = "";
                    if (parsed !== null && parsed !== undefined) {
                        odataState.treeViewer = fwRenderJsonInto(treeEl, parsed, { height: "300px" });
                    } else {
                        odataState.treeViewer = null;
                        treeEl.textContent = pretty || T("(empty response)", "（空响应）");
                    }
                };

                var odataSend = function () {
                    var method = String($("#fw-odata-method").val() || "GET").toUpperCase();
                    var rawUrl = String($("#fw-odata-url").val() || "").trim();
                    if (!rawUrl) {
                        FormWorkbench.UI.ShowNotification(T("Enter a Web API path or URL.", "请输入 Web API 路径或 URL。"), "warning");
                        return;
                    }
                    var headers = {};
                    if ($("#fw-odata-hdr-ann").prop("checked")) {
                        headers["Prefer"] = 'odata.include-annotations="*"';
                    }
                    if ($("#fw-odata-hdr-page").prop("checked")) {
                        headers["Prefer"] = (headers["Prefer"] ? headers["Prefer"] + "," : "") + "odata.maxpagesize=50";
                    }
                    var callerId = getSelectedImpersonation("#fw-odata-impersonate");
                    if (callerId) { headers["MSCRMCallerID"] = callerId; }
                    var body = null;
                    if (method === "POST" || method === "PATCH" || method === "PUT") {
                        body = String($("#fw-odata-body").val() || "").trim();
                        if (body) {
                            try { JSON.parse(body); } catch (e) {
                                FormWorkbench.UI.ShowNotification(T("Request body is not valid JSON.", "请求体不是有效的 JSON。"), "error");
                                return;
                            }
                            headers["Content-Type"] = "application/json";
                            if (method === "PATCH" || method === "PUT") { headers["If-Match"] = "*"; }
                        }
                    }
                    var runWithBase = function (base) {
                        var fullUrl;
                        if (/^https?:\/\//i.test(rawUrl)) {
                            fullUrl = rawUrl;
                        } else if (rawUrl.indexOf("/api/data/") === 0) {
                            fullUrl = fwGetClientUrl() + rawUrl;
                        } else {
                            fullUrl = base + "/" + rawUrl.replace(/^\/+/, "");
                        }
                        var statusEl = document.getElementById("fw-odata-status");
                        if (statusEl) {
                            statusEl.textContent = T("Sending…", "发送中…");
                            statusEl.className = "fw-status-pill fw-status-neutral";
                        }
                        return FormWorkbench.WebApi.requestRaw(fullUrl, {
                            method: method, headers: headers, body: body || undefined
                        }).then(function (res) {
                            res.url = fullUrl;
                            res.method = method;
                            res.reqHeaders = headers;
                            res.reqBody = body;
                            odataShowResult(res);
                            var hist = odataState.history.filter(function (h) { return !(h.method === method && h.url === fullUrl && h.body === (body || "")); });
                            hist.unshift({ method: method, url: fullUrl, headers: headers, body: body || "", at: Date.now() });
                            odataState.history = hist.slice(0, 20);
                            odataWriteHistory(odataState.history);
                            odataFillHistory();
                        }).catch(function (err) {
                            if (statusEl) {
                                statusEl.textContent = T("Request failed", "请求失败");
                                statusEl.className = "fw-status-pill fw-status-error";
                            }
                            document.getElementById("fw-odata-result-raw").textContent = String(err && err.message ? err.message : err);
                        });
                    };
                    fwGetBase().then(runWithBase).catch(function () {
                        runWithBase(fwGetClientUrl() + "/api/data/v9.2");
                    });
                };

                $("#fw-action-odata").click(function () {
                    odataState.history = odataReadHistory();
                    odataFillHistory();
                    fillImpersonationSelect("#fw-odata-impersonate");
                    odataFillPresets();
                    var urlInput = document.getElementById("fw-odata-url");
                    var entityName = fwGetEntityName();
                    var recordId = fwGetRecordId();
                    if (urlInput && !urlInput.value) {
                        if (entityName && recordId) {
                            fwGetEntitySetName(entityName).then(function (setName) {
                                urlInput.value = "/api/data/v9.2/" + encodeURIComponent(setName) + "(" + recordId + ")";
                            }).catch(function () {
                                urlInput.value = "/api/data/v9.2/WhoAmI";
                            });
                        } else {
                            urlInput.value = "/api/data/v9.2/WhoAmI";
                        }
                    }
                    odataUpdateWriteWarn();
                    odataSetView("tree");
                    openAdvancedModal("#fw-odata-popup");
                });

                $("#fw-odata-method").on("change", odataUpdateWriteWarn);
                $("#fw-odata-send").on("click", odataSend);
                $("#fw-odata-url").on("keydown", function (e) {
                    if (e.key === "Enter") { e.preventDefault(); odataSend(); }
                });
                $("#fw-odata-view-tabs").on("click", ".fw-view-tab", function () {
                    odataSetView($(this).attr("data-view"));
                });
                $("#fw-odata-presets").on("change", function () {
                    var presets = $(this).data("presets") || odataBuildPresets();
                    var p = presets[parseInt(this.value, 10)];
                    if (!p) { return; }
                    $("#fw-odata-method").val(p.method || "GET");
                    if (p.body !== undefined) { $("#fw-odata-body").val(p.body); }
                    var setUrl = function (base, entitySetName) {
                        var path = odataResolvePath(p.path, entitySetName);
                        $("#fw-odata-url").val(base + "/" + path.replace(/^\/+/, ""));
                        odataUpdateWriteWarn();
                    };
                    if (p.path.indexOf("__ENTITYSET__") > -1 && fwGetEntityName()) {
                        Promise.all([fwGetBase(), fwGetEntitySetName(fwGetEntityName())]).then(function (r) { setUrl(r[0], r[1]); }).catch(function () { setUrl(fwGetClientUrl() + "/api/data/v9.2", "accounts"); });
                    } else {
                        fwGetBase().then(function (base) { setUrl(base, "accounts"); });
                    }
                });
                $("#fw-odata-history").on("change", function () {
                    var item = odataState.history[parseInt(this.value, 10)];
                    if (!item) { return; }
                    $("#fw-odata-method").val(item.method || "GET");
                    $("#fw-odata-url").val(item.url || "");
                    $("#fw-odata-body").val(item.body || "");
                    odataUpdateWriteWarn();
                });

                var odataBuildCode = function () {
                    var last = odataState.last;
                    if (!last) {
                        FormWorkbench.UI.ShowNotification(T("Send a request first.", "请先发送一次请求。"), "warning");
                        return null;
                    }
                    return last;
                };

                $("#fw-odata-copy-curl").on("click", function () {
                    var last = odataBuildCode();
                    if (!last) { return; }
                    var lib = fwGetLib();
                    if (lib && lib.buildCurl) {
                        fwCopy(lib.buildCurl(last.method, last.url, last.reqHeaders, last.reqBody), "cURL");
                    }
                });
                $("#fw-odata-copy-fetch").on("click", function () {
                    var last = odataBuildCode();
                    if (!last) { return; }
                    var lib = fwGetLib();
                    if (lib && lib.buildFetchSnippet) {
                        fwCopy(lib.buildFetchSnippet(last.method, last.url, last.reqHeaders, last.reqBody ? JSON.parse(last.reqBody) : null), "JS fetch");
                    }
                });
                $("#fw-odata-copy-xrm").on("click", function () {
                    var last = odataBuildCode();
                    if (!last) { return; }
                    var entityName = fwGetEntityName() || "account";
                    var recordId = fwGetRecordId();
                    var snippet = "// Xrm.WebApi example using the current table and record\n"
                        + "const entityLogicalName = \"" + entityName + "\";\n"
                        + "const recordId = \"" + recordId + "\";\n"
                        + (last.method === "GET"
                            ? "Xrm.WebApi.retrieveRecord(entityLogicalName, recordId, \"?$select=name\")\n    .then(r => console.log(r));\n"
                            : "Xrm.WebApi.updateRecord(entityLogicalName, recordId, {\n    // \"fieldname\": \"value\"\n}).then(r => console.log(r));\n");
                    fwCopy(snippet, "Xrm.WebApi");
                });

                /* ---------------- C1. Cloud-aware portals ---------------- */

                var cloudPortalAction = function () {
                    var cloud = fwGetCloud();
                    if (!cloud.isOnline) {
                        FormWorkbench.UI.ShowNotification(T("On-Premises environment: cloud portals are not available.", "本地部署环境：无云端门户入口。"), "info");
                        return;
                    }
                    var envId = "";
                    try { envId = Xrm.Utility.getGlobalContext().organizationSettings.bapEnvironmentId || ""; } catch (e) { envId = ""; }
                    var entityName = fwGetEntityName();
                    var envPart = envId ? ("/e/" + encodeURIComponent(envId)) : "";
                    var items = [
                        { label: T("Maker Portal", "Maker 门户"), url: cloud.makerUrl + envPart, copy: cloud.makerUrl },
                        { label: T("Tables (Maker)", "表列表（Maker）"), url: cloud.makerUrl + envPart + "/entities", copy: cloud.makerUrl + "/entities" },
                        { label: T("Power Platform Admin Center", "Power Platform 管理中心"), url: cloud.adminUrl, copy: cloud.adminUrl },
                        { label: T("Power Automate", "Power Automate 云流"), url: cloud.flowUrl + envPart, copy: cloud.flowUrl },
                        { label: T("Solutions (Maker)", "解决方案（Maker）"), url: cloud.makerUrl + envPart + "/solutions", copy: cloud.makerUrl + "/solutions" },
                        { label: T("Environment Variables (Maker)", "环境变量（Maker）"), url: cloud.makerUrl + envPart + "/entities/environmentvariabledefinition", copy: cloud.makerUrl + "/entities/environmentvariabledefinition" },
                        { label: T("Audit Summary (Maker)", "审计摘要（Maker）"), url: cloud.makerUrl + envPart + "/entities/audit", copy: cloud.makerUrl + "/entities/audit" },
                        { label: T("Plugin Trace Logs (native list)", "插件跟踪日志（原生列表）"), url: cloud.makerUrl + envPart + "/entities/plugintracelog", copy: cloud.makerUrl + "/entities/plugintracelog" }
                    ];
                    if (entityName) {
                        items.splice(3, 0,
                            { label: T("Table columns", "表列"), url: cloud.makerUrl + envPart + "/entities/" + encodeURIComponent(entityName) + "/columns", copy: "" },
                            { label: T("Table views", "表视图"), url: cloud.makerUrl + envPart + "/entities/" + encodeURIComponent(entityName) + "/views", copy: "" },
                            { label: T("Table forms", "表窗体"), url: cloud.makerUrl + envPart + "/entities/" + encodeURIComponent(entityName) + "/forms", copy: "" },
                            { label: T("Table relationships", "表关系"), url: cloud.makerUrl + envPart + "/entities/" + encodeURIComponent(entityName) + "/relationships", copy: "" },
                            { label: T("Table keys", "表键"), url: cloud.makerUrl + envPart + "/entities/" + encodeURIComponent(entityName) + "/keys", copy: "" }
                        );
                    }
                    // Render into the generic output popup as clickable links
                    var $popup = $("#fw-popup");
                    FormWorkbench.UI.BuildOutputPopup(
                        T("Cloud navigation — " + cloud.cloud, "云端导航 — " + cloud.cloud),
                        T("Links open in a new window and use the cloud endpoints for this environment.", "链接将在新窗口打开，并自动使用当前环境对应的云区域端点。"),
                        [{ label: T("Environment", "环境"), value: cloud.makerUrl + (envId ? " · " + envId : "") }]
                    );
                    var $ul = $popup.find("ul");
                    var $li = $("<li></li>");
                    $("<span class='fw-popup-input-text'></span>").text(T("Portals", "门户")).appendTo($li);
                    var $list = $("<ul class='fw-sublist'></ul>").css("max-height", "220px");
                    items.forEach(function (it) {
                        var $sub = $("<li></li>");
                        $("<a href='#' class='fw-record-link'></a>").text(it.label).on("click", function (ev) {
                            ev.preventDefault();
                            window.open(it.url, "_blank", "noopener,noreferrer");
                        }).appendTo($sub);
                        $list.append($sub);
                    });
                    $li.append($list);
                    $ul.append($li);
                };
                $("#fw-action-cloud-portal").click(cloudPortalAction);

                $("#fw-action-solution-by-name").click(function () {
                    try {
                        FormWorkbench.UI.BuildInputPopup(
                            T("Open solution by unique name", "按唯一名称打开解决方案"),
                            T("Type a solution unique name, or leave empty to load all solutions and pick one.", "输入解决方案唯一名称，或留空以加载全部解决方案供选择。"),
                            [{ label: T("Solution unique name", "解决方案唯一名称"), name: "solname" }],
                            function (popupObj) {
                                var raw = String(popupObj.Parameters.solname.value || "").trim();
                                var openByUnique = function (uniqueName) {
                                    FormWorkbench.WebApi.fetchJson("solutions?$select=solutionid,uniquename,friendlyname&$filter=uniquename eq '" + encodeURIComponent(uniqueName.replace(/'/g, "''")) + "'&$top=1")
                                        .then(function (data) {
                                            var sol = data && data.value && data.value[0];
                                            if (!sol) {
                                                FormWorkbench.UI.ShowNotification(T("Solution not found: ", "未找到解决方案：") + fwEscape(uniqueName), "warning");
                                                return;
                                            }
                                            window.open(fwGetClientUrl() + "/tools/solution/edit.aspx?id=%7B" + encodeURIComponent(sol.solutionid) + "%7D", "_blank", "noopener,noreferrer");
                                        }).catch(function (err) {
                                            FormWorkbench.UI.ShowNotification(T("Could not open the solution: ", "无法打开解决方案：") + fwEscape(err && err.message ? err.message : err), "error");
                                        });
                                };
                                if (raw) {
                                    openByUnique(raw);
                                } else {
                                    FormWorkbench.WebApi.fetchJson("solutions?$select=solutionid,uniquename,friendlyname,ismanaged,version&$orderby=friendlyname&$top=200")
                                        .then(function (data) {
                                            var list = (data && data.value) || [];
                                            if (!list.length) { return; }
                                            var $popup = $("#fw-popup");
                                            FormWorkbench.UI.BuildInputPopup(
                                                T("Pick a solution", "选择解决方案"),
                                                T("Enter a unique name from the list below and press OK.", "在下方列表中选择唯一名称填写后按确定。"),
                                                [{ label: T("Solution unique name", "解决方案唯一名称"), name: "solname", defaultValue: list[0].uniquename }],
                                                function (inner) {
                                                    openByUnique(String(inner.Parameters.solname.value || "").trim());
                                                }
                                            );
                                            var $ul = $("#fw-popup ul");
                                            var $li = $("<li></li>");
                                            $("<span class='fw-popup-input-text'></span>").text(T("Available solutions", "可用解决方案")).appendTo($li);
                                            var $list = $("<ul class='fw-sublist'></ul>").css("max-height", "220px");
                                            list.forEach(function (s) {
                                                var $sub = $("<li></li>");
                                                $("<a href='#' class='fw-record-link'></a>").text(s.uniquename + (s.friendlyname ? " — " + s.friendlyname : "") + (s.ismanaged ? " [managed]" : "")).on("click", function (ev) {
                                                    ev.preventDefault();
                                                    $("#fw-popup input[name='solname']").val(s.uniquename);
                                                }).appendTo($sub);
                                                $list.append($sub);
                                            });
                                            $li.append($list);
                                            $ul.append($li);
                                        }).catch(function (err) {
                                            FormWorkbench.UI.ShowNotification(T("Could not load solutions: ", "无法加载解决方案：") + fwEscape(err && err.message ? err.message : err), "error");
                                        });
                                }
                            }
                        );
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-solution-history").click(function () {
                    try { openUciEntityList("msdyn_solutionhistory"); } catch (e) { FormWorkbench.UI.ShowNotification(T("Could not open Solution History.", "无法打开解决方案历史。"), "warning"); }
                });

                updateWorkingSolutionPill();
                $("#fw-ws-pill").on("click", function (ev) {
                    ev.stopPropagation();
                    if (window.__fwSolutionsPicker) {
                        window.__fwSolutionsPicker();
                    }
                });

                /* ---------------- v1.4 / v1.5 features module ---------------- */
                if (window.FWFeatures && typeof window.FWFeatures.init === "function") {
                    window.FWFeatures.init({
                        T: T,
                        FormWorkbench: FormWorkbench,
                        fwEscape: fwEscape,
                        fwCopy: fwCopy,
                        fwGetLib: fwGetLib,
                        fwGetClientUrl: fwGetClientUrl,
                        fwGetCloud: fwGetCloud,
                        fwGetEntityName: fwGetEntityName,
                        fwGetRecordId: fwGetRecordId,
                        fwGetFormId: fwGetFormId,
                        fwGetEntitySetName: fwGetEntitySetName,
                        fwGetBase: fwGetBase,
                        fwFetchCalculatedAttributes: fwFetchCalculatedAttributes,
                        fwRenderJsonInto: fwRenderJsonInto,
                        fwFmtTime: fwFmtTime,
                        fwFetchAttributeOptionSets: fwFetchAttributeOptionSets,
                        fwNormalizeOptionSet: fwNormalizeOptionSet,
                        fwResolveSolutionId: fwResolveSolutionId,
                        fwMakerEntityUrl: fwMakerEntityUrl,
                        fwOpenUrl: fwOpenUrl,
                        fwGetEnvId: fwGetEnvId,
                        fwGetAppIdFromUrl: fwGetAppIdFromUrl,
                        readWorkingSolution: readWorkingSolution,
                        writeWorkingSolution: writeWorkingSolution,
                        updateWorkingSolutionPill: updateWorkingSolutionPill,
                        openAdvancedModal: openAdvancedModal,
                        closeAdvancedModal: closeAdvancedModal,
                        openUciEntityList: openUciEntityList,
                        getAppIdFromUrl: getAppIdFromUrl,
                        addUrlParamAndNavigate: addUrlParamAndNavigate,
                        openSolutionsPicker: openSolutionsPicker
                    });
                }

            }
        };

        applyStaticLanguage();
        FormWorkbench.UI.ApplyVisibilityPreferences();
        FormWorkbench.RegisterjQueryExtensions();
        FormWorkbench.RegisterEvents();
        if (document.documentElement) {
            document.documentElement.setAttribute("data-fw-ready", "1");
        }
    });
})(window.jQuery || window.$);
