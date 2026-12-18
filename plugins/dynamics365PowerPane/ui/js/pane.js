/**
 * Dynamics 365 Power Pane - 面板逻辑
 *
 * 本文件运行在页面的主世界(MAIN world)，因此可以直接访问 Xrm / jQuery。
 * 由后台通过 chrome.scripting.executeScript({ world: "MAIN" }) 注入，
 * 或由内容脚本插入 <script> 标签兜底加载。
 */

(function ($) {
    "use strict";

    // jQuery 不可用时不提前锁死 __CRM_POWER_PANE_LOADED__，避免 jQuery.noConflict() 等场景下永久无法初始化
    if (typeof $ !== "function") {
        console.warn("[Power Pane] jQuery is not available; skipping initialization.");
        return;
    }

    if (window.__CRM_POWER_PANE_LOADED__) {
        return;
    }

    // 确认 jQuery 可用后再标记已加载，供后台 / 内容脚本避免重复注入
    window.__CRM_POWER_PANE_LOADED__ = true;
    if (document.documentElement) {
        document.documentElement.setAttribute("data-crm-power-pane-loaded", "1");
    }

    $(function () {
        var CrmPowerPane = {
            ApplicationType: {
                DynamicsCRM: "Dynamics CRM",
                Dynamics365: "Dynamics 365"
            },
            Constants: {
                SlideTime: 250,
                NotificationClassPrefix: "crm-power-pane-",
                NotificationTimer: null
            },
            UI: {
                ShowNotification: function (message, type, time) {
                    window.clearTimeout(CrmPowerPane.Constants.NotificationTimer);
                    time = time || 5500;
                    type = type || "info";
                    var className = CrmPowerPane.Constants.NotificationClassPrefix + type;
                    var $notification = $("#crm-power-pane-notification");
                    $notification.find("span").html(message);
                    $notification.attr("class", "");
                    $notification.addClass(className).fadeIn(CrmPowerPane.Constants.SlideTime);
                    CrmPowerPane.Constants.NotificationTimer = setTimeout(function () {
                        $notification.fadeOut(CrmPowerPane.Constants.SlideTime);
                    }, time);
                },
                CloseAllPopups: function () {
                    $("#crm-power-pane-popup").fadeOut(CrmPowerPane.Constants.SlideTime);
                    $("#crm-power-pane-fetchxml-popup").fadeOut(CrmPowerPane.Constants.SlideTime);
                    $("#crm-power-pane-solutions-popup").fadeOut(CrmPowerPane.Constants.SlideTime);
                    $("#crm-power-pane-popup-bg").fadeOut(CrmPowerPane.Constants.SlideTime);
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
                            if (el && el.classList && el.classList.contains("crm-power-pane-subgroup")) {
                                el.style.display = map[id] === false ? "none" : "";
                            }
                        }
                    };

                    if (prefs && typeof prefs === "object") {
                        applyMap(prefs);
                        return;
                    }

                    // 优先读取内容脚本从 chrome.storage 同步到 DOM 的配置
                    var paneEl = document.getElementById("crm-power-pane");
                    if (paneEl && paneEl.getAttribute("data-visibility")) {
                        try {
                            applyMap(JSON.parse(paneEl.getAttribute("data-visibility")));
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
                    var popup = new CrmPowerPane.UI.Popup();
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
                    var popup = new CrmPowerPane.UI.Popup();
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
                        var $popup = $("#crm-power-pane-popup");
                        $popup.find("h1").html(this.Header).toggle(this.Header != null);
                        $popup.find("p").html(this.Description).toggle(this.Description != null);
                        $popup.find("ul").empty();

                        $popup.off("keyup.powerpane").on("keyup.powerpane", function (event) {
                            if (event.key === "Enter") {
                                $("#crm-power-pane-popup-ok").trigger("click");
                            } else if (event.key === "Escape") {
                                $("#crm-power-pane-popup-cancel").trigger("click");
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
                        var $popupParameters = $popup.find("ul");
                        var keys = Object.keys(this.Parameters);

                        for (var i = 0; i < keys.length; i++) {
                            var key = keys[i];
                            var p = this.Parameters[key];
                            var defaultValue = (p.value === null || p.value === undefined) ? "" : String(p.value);
                            var $li = $("<li></li>");
                            $("<span class='crm-power-pane-popup-input-text'></span>").text(p.label + ":").appendTo($li);
                            $("<input type='text' />").attr("name", key).val(defaultValue).appendTo($li);
                            $popupParameters.append($li);
                        }

                        $popup.fadeIn(CrmPowerPane.Constants.SlideTime);
                        $popup.find("input").first().focus();
                        var $popupBg = $("#crm-power-pane-popup-bg");
                        $popupBg.fadeIn(CrmPowerPane.Constants.SlideTime);
                        var transition = this.InlineTransition;
                        $("#crm-power-pane-popup-ok").off("click.powerpane").on("click.powerpane",
                            {
                                $popupList: $popupParameters,
                                popupObj: this
                            }, function (event) {
                                if (transition !== true) {
                                    $popup.fadeOut(CrmPowerPane.Constants.SlideTime);
                                    $popupBg.fadeOut(CrmPowerPane.Constants.SlideTime);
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
                                    CrmPowerPane.UI.CloseAllPopups();
                                    CrmPowerPane.UI.ShowNotification(
                                        "Action failed: " + CrmPowerPane.Utils.EscapeHtml(err && err.message ? err.message : String(err)),
                                        "error"
                                    );
                                }
                            });
                    };
                    this.ShowData = function () {
                        var $popup = this.Initialize();
                        var $popupParameters = $popup.find("ul");
                        var currentXrm = CrmPowerPane.TargetFrame.GetXrm();
                        var clientUrl = "";
                        try {
                            if (currentXrm && currentXrm.Page && currentXrm.Page.context && currentXrm.Page.context.getClientUrl) {
                                clientUrl = currentXrm.Page.context.getClientUrl();
                            } else if (currentXrm && currentXrm.Utility && currentXrm.Utility.getGlobalContext) {
                                clientUrl = currentXrm.Utility.getGlobalContext().getClientUrl();
                            }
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

                        for (var i = 0; i < items.length; i++) {
                            var key = items[i].key;
                            var p = items[i].param;
                            if (!p) {
                                continue;
                            }
                            var $li = $("<li></li>");
                            $("<span class='crm-power-pane-popup-input-text'></span>").text(p.label + ":").appendTo($li);

                            if (Array.isArray(p.value)) {
                                if (p.value.length === 0) {
                                    $("<span class='crm-power-pane-empty-list'></span>").text("(None)").appendTo($li);
                                } else {
                                    var $subList = $("<ul class='crm-power-pane-sublist'></ul>");
                                    for (var j = 0; j < p.value.length; j++) {
                                        var item = p.value[j];
                                        if (!item) {
                                            continue;
                                        }
                                        var $subLi = $("<li></li>");
                                        var recordUrl = clientUrl
                                            + "/main.aspx?etn=" + encodeURIComponent(item.entityType || "")
                                            + "&id=" + encodeURIComponent(item.id || "")
                                            + "&pagetype=entityrecord";
                                        var $link = $("<a href='#' class='crm-power-pane-record-link'></a>").text(item.name || item.id || "");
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
                                $("<input type='text' />").attr("name", key).val(displayVal).appendTo($li);
                                $("<span class='crm-power-pane-copy'>Copy it!</span>").appendTo($li);
                            }

                            $popupParameters.append($li);
                        }

                        $popup.fadeIn(CrmPowerPane.Constants.SlideTime);
                        $popup.find("input").first().focus();
                        var $popupBg = $("#crm-power-pane-popup-bg");
                        $popupBg.fadeIn(CrmPowerPane.Constants.SlideTime);

                        $("#crm-power-pane-popup-ok").off("click.powerpane").on("click.powerpane", function () {
                            $popup.fadeOut(CrmPowerPane.Constants.SlideTime);
                            $popupBg.fadeOut(CrmPowerPane.Constants.SlideTime);
                        });
                    };
                },
                SetButtonBackgrounds: function () {
                    var color = "#001ca5";
                    if (CrmPowerPane.TargetFrame.GetApplicationType() === CrmPowerPane.ApplicationType.DynamicsCRM) {
                        color = $("#crmMasthead").css("background-color") || color;
                    } else if (CrmPowerPane.TargetFrame.GetApplicationType() === CrmPowerPane.ApplicationType.Dynamics365) {
                        color = $("div[data-id=topBar]").css("background-color") || color;
                    }

                    color = (color === "rgb(0, 32, 80)" || color === "rgb(0, 20, 51)") ? "#001ca5" : color;

                    $(".crm-power-pane-subgroup .icon").css("background-color", color);
                    $(".crm-power-pane-header").css("color", color);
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
                            function () { CrmPowerPane.Utils.CopyTextFallback(value, fallbackLabel, onSuccess, onFailure); }
                        );
                        return;
                    }
                    CrmPowerPane.Utils.CopyTextFallback(value, fallbackLabel, onSuccess, onFailure);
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
                        window.prompt("Copying is not supported. Please copy it yourself. " + fallbackLabel, value);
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
                            return CrmPowerPane.Utils.PrettifyXmlFallback(sourceXml);
                        }
                        if (typeof XSLTProcessor === "undefined") {
                            return CrmPowerPane.Utils.PrettifyXmlFallback(sourceXml);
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
                            return CrmPowerPane.Utils.PrettifyXmlFallback(sourceXml);
                        }
                        return new XMLSerializer().serializeToString(resultDoc);
                    } catch (e) {
                        return CrmPowerPane.Utils.PrettifyXmlFallback(sourceXml);
                    }
                }
            },
            ServiceOperations: {
                ExecuteQuery: function (query, isAsync, successCallback, errorCallback) {
                    var currentXrm = CrmPowerPane.TargetFrame.GetXrm();
                    if (!currentXrm || !currentXrm.Page || !currentXrm.Page.context) {
                        if (errorCallback) errorCallback({ message: "Xrm context is unavailable." });
                        return;
                    }
                    var req = new XMLHttpRequest();
                    req.open("GET", currentXrm.Page.context.getClientUrl() + "/api/data/v9.2/" + query, isAsync);
                    req.setRequestHeader("Accept", "application/json");
                    req.setRequestHeader("Content-Type", "application/json; charset=utf-8");
                    req.setRequestHeader("OData-MaxVersion", "4.0");
                    req.setRequestHeader("OData-Version", "4.0");
                    req.setRequestHeader("Prefer", "odata.include-annotations=*");
                    req.onreadystatechange = function () {
                        if (this.readyState === 4) {
                            req.onreadystatechange = null;
                            if (this.status === 200) {
                                try {
                                    var data = JSON.parse(this.response);
                                    if (data != null && data.value != null && successCallback) {
                                        successCallback(data);
                                    }
                                } catch (parseErr) {
                                    if (errorCallback) errorCallback(parseErr);
                                }
                            } else if (errorCallback) {
                                try {
                                    errorCallback(JSON.parse(this.response).error);
                                } catch (parseErr) {
                                    errorCallback({ message: this.statusText || "Request failed" });
                                }
                            }
                        }
                    };
                    req.send();
                },
                RetrieveEntities: function () {
                    CrmPowerPane.ServiceOperations.ExecuteQuery(
                        "EntityDefinitions?$select=LogicalName,ObjectTypeCode,DisplayName&$filter=IsValidForAdvancedFind eq true",
                        true,
                        function (data) {
                            console.log(data.value);
                        },
                        function () { }
                    );
                },
                RetrieveEntityMetadata: function (entityMetadataId) {
                    CrmPowerPane.ServiceOperations.ExecuteQuery(
                        "EntityDefinitions(" + entityMetadataId + ")?$select=LogicalName&$expand=Attributes($select=LogicalName,DisplayName)",
                        true,
                        function (data) {
                            console.log(data.value);
                        },
                        function () { }
                    );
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
                        return CrmPowerPane.ApplicationType.DynamicsCRM;
                    } else if (topBar) {
                        return CrmPowerPane.ApplicationType.Dynamics365;
                    } else {
                        return null;
                    }
                },
                GetContent: function () {
                    try {
                        var applicationType = CrmPowerPane.TargetFrame.GetApplicationType();
                        if (applicationType === CrmPowerPane.ApplicationType.DynamicsCRM) {
                            var formFrame = $("iframe").filter(function () {
                                return $(this).css("visibility") === "visible";
                            })[0];
                            if (!formFrame || !formFrame.contentWindow) {
                                return null;
                            }
                            return CrmPowerPane.TargetFrame.EnsureJQuery(formFrame.contentWindow);
                        } else if (applicationType === CrmPowerPane.ApplicationType.Dynamics365) {
                            return CrmPowerPane.TargetFrame.EnsureJQuery(window);
                        } else {
                            return null;
                        }
                    } catch (e) {
                        CrmPowerPane.Errors.ExecutionError(e);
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
                        CrmPowerPane.Errors.ExecutionError(e);
                        return null;
                    }
                }
            },
            Errors: {
                ExecutionError: function (e) {
                    console.error("[Power Pane] An error occurred while accessing CRM context.", e);
                    CrmPowerPane.UI.ShowNotification("Unable to access CRM frame/context on this page.", "warning");
                },
                WrongPageWarning: function () {
                    CrmPowerPane.UI.ShowNotification("You need to open a record form to use this action.", "warning");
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
                    var objectTypeCode = Xrm.Page.context.getQueryStringParameters().etc;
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
                        $container = Content.$('[data-id="' + attributeLogicalName + '"]');
                    }
                    return $container;
                };

                var _getLabelElement = function (attributeLogicalName) {
                    if (!Content || !Content.$) {
                        return null;
                    }
                    var $label = Content.$("#" + attributeLogicalName + "_c");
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

                $(".crm-power-pane-subgroup").bindFirst("click", function () {
                    Content = CrmPowerPane.TargetFrame.GetContent();
                    Xrm = CrmPowerPane.TargetFrame.GetXrm();
                });

                $(document).on("click", "#crm-power-pane-button", function (e) {
                    $(".crm-power-pane-sections").stop(true, true).slideToggle(CrmPowerPane.Constants.SlideTime);
                    e.stopPropagation();
                });

                // Hide the pane if it is already open and the user clicked somewhere else.
                $(document).on("click", function () {
                    $(".crm-power-pane-sections").delay(100).slideUp(CrmPowerPane.Constants.SlideTime);
                });

                $(window).on("blur", function () {
                    $(".crm-power-pane-sections").delay(100).slideUp(CrmPowerPane.Constants.SlideTime);
                });

                $(".crm-power-pane-sections").click(function (e) {
                    e.stopPropagation();
                });

                // 点击遮罩层或按 Escape 关闭所有弹窗与面板
                $("#crm-power-pane-popup-bg").on("click.powerpane", function () {
                    CrmPowerPane.UI.CloseAllPopups();
                });

                $(document).on("keydown.powerpane", function (event) {
                    if (event.key === "Escape") {
                        CrmPowerPane.UI.CloseAllPopups();
                        $(".crm-power-pane-sections").slideUp(CrmPowerPane.Constants.SlideTime);
                    }
                });

                document.addEventListener("crm-power-pane:visibility", function (ev) {
                    if (ev && ev.detail) {
                        CrmPowerPane.UI.ApplyVisibilityPreferences(ev.detail);
                    }
                });

                $("#entity-name").click(function () {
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

                        CrmPowerPane.UI.BuildOutputPopup(
                            "Entity info",
                            "Entity schema name of current record.",
                            values
                        );
                    } catch (e) {
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $("#record-id").click(function () {
                    try {
                        CrmPowerPane.UI.BuildOutputPopup(
                            "Record id",
                            "Guid of current record.",
                            [{
                                label: "Record Id",
                                value: Xrm.Page.data.entity.getId()
                            }]
                        );
                    } catch (e) {
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $("#record-url").click(function () {
                    try {
                        var params = [_getClientUrl() + "/main.aspx"];
                        params.push("?etn=" + encodeURIComponent(Xrm.Page.data.entity.getEntityName()));
                        params.push("&id=" + encodeURIComponent(Xrm.Page.data.entity.getId()));
                        params.push("&pagetype=entityrecord");

                        CrmPowerPane.UI.BuildOutputPopup(
                            "Record url",
                            "Url of current record.",
                            [{
                                label: "Record Url",
                                value: params.join("")
                            }]
                        );
                    } catch (e) {
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $("#record-properties").click(function () {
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
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $("#go-to-record").click(function () {
                    try {
                        CrmPowerPane.UI.BuildInputPopup(
                            "Go to record",
                            "Redirects you to specific record by id.",
                            [
                                {
                                    label: "Entity Schema Name",
                                    name: "entityname"
                                },
                                {
                                    label: "Record Id",
                                    name: "recordid"
                                }
                            ],
                            function (popupObj) {
                                try {
                                    var params = popupObj.Parameters;
                                    if (params.entityname.value && params.recordid.value) {
                                        var linkProps = [_getClientUrl() + "/main.aspx"];
                                        linkProps.push("?etn=" + encodeURIComponent(params.entityname.value.trim().toLowerCase()));
                                        linkProps.push("&id=" + encodeURIComponent(params.recordid.value.trim()));
                                        linkProps.push("&pagetype=entityrecord");
                                        window.open(linkProps.join(""), "_blank", "noopener,noreferrer");
                                    } else {
                                        CrmPowerPane.UI.ShowNotification("Entity name and record guid are required. Please fill them and try again.", "warning");
                                    }
                                } catch (err) {
                                    CrmPowerPane.UI.ShowNotification("An error occurred while redirecting to specified record.", "error");
                                }
                            }
                        );
                    } catch (e) {
                        CrmPowerPane.UI.ShowNotification("An error occurred while redirecting to specified record.", "error");
                    }
                });

                $("#user-info").click(function () {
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
                            var headers = {
                                "Accept": "application/json",
                                "OData-MaxVersion": "4.0",
                                "OData-Version": "4.0"
                            };
                            return fetch(serverUrl + "/api/data/v9.2/" + path, {
                                method: "GET",
                                headers: headers,
                                credentials: "same-origin"
                            }).then(function (resp) {
                                if (resp.status === 404) {
                                    return fetch(serverUrl + "/api/data/v8.2/" + path, {
                                        method: "GET",
                                        headers: headers,
                                        credentials: "same-origin"
                                    });
                                }
                                return resp;
                            }).then(function (resp) {
                                if (!resp.ok) {
                                    throw new Error("HTTP " + resp.status);
                                }
                                return resp.text().then(function (txt) {
                                    return JSON.parse(txt);
                                });
                            });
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
                                { label: "User id", value: userId }
                            ];
                            if (roles !== null) {
                                fields.push({ label: "User Roles", value: roles });
                            }
                            if (teams !== null) {
                                fields.push({ label: "User Teams", value: teams });
                            }

                            var desc = (roles === null || teams === null)
                                ? "Current user information (roles/teams query unavailable)."
                                : "Current user information";

                            CrmPowerPane.UI.BuildOutputPopup("User Info", desc, fields);
                        });
                    } catch (e) {
                        CrmPowerPane.UI.ShowNotification("An error occurred while getting the user information.", "error");
                    }
                });

                $("#enable-all-fields").click(function () {
                    try {
                        Xrm.Page.ui.controls.forEach(function (c) {
                            try {
                                c.setDisabled(false);
                            } catch (e) { }
                        });
                        CrmPowerPane.UI.ShowNotification("All fields are enabled.");
                    } catch (e) {
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $("#show-all-fields").click(function () {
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

                        CrmPowerPane.UI.ShowNotification("Visibility of all fields updated to visible.");
                    } catch (e) {
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $("#disable-field-requirement").click(function () {
                    try {
                        Xrm.Page.ui.controls.forEach(function (c) {
                            try {
                                if (c && c.getAttribute && c.getAttribute().setRequiredLevel) {
                                    c.getAttribute().setRequiredLevel("none");
                                }
                            } catch (e) { }
                        });
                        CrmPowerPane.UI.ShowNotification("Required level of all fields updated to none.");
                    } catch (e) {
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $("#schema-names").click(function () {
                    try {
                        var updateStatus;
                        Xrm.Page.ui.controls.forEach(function (a) {
                            try {
                                if (a && a.setLabel && a.getName) {
                                    if (!a._$originalLabel) {
                                        a._$originalLabel = a.getLabel();
                                        a.setLabel(a.getName());
                                        updateStatus = "update";
                                    } else {
                                        updateStatus = "rollback";
                                        a.setLabel(a._$originalLabel);
                                        a._$originalLabel = null;
                                    }
                                }
                            } catch (e) { }
                        });
                        if (updateStatus === "update") {
                            CrmPowerPane.UI.ShowNotification("All labels updated to schema name.");
                        } else if (updateStatus === "rollback") {
                            CrmPowerPane.UI.ShowNotification("Schema name updates rolled back.");
                        }
                        updateStatus = null;
                    } catch (e) {
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $("#schema-names-as-desc").click(function () {
                    try {
                        var responsibleControls = ["standard", "optionset", "lookup"];
                        Xrm.Page.ui.controls.forEach(function (control) {
                            if (control.getControlType && responsibleControls.indexOf(control.getControlType()) > -1) {
                                var attributeLogicalName = control.getName();
                                var attributeLabel = control.getLabel();
                                var $label = _getLabelElement(attributeLogicalName);
                                if ($label) {
                                    $label.attr("title", attributeLogicalName);
                                    $label.off("click.powerpane").on("click.powerpane", function () {
                                        CrmPowerPane.Utils.CopyText(
                                            attributeLogicalName,
                                            attributeLabel,
                                            function () {
                                                CrmPowerPane.UI.ShowNotification(
                                                    "Copied <b>\"" + CrmPowerPane.Utils.EscapeHtml(attributeLogicalName) + "\"</b> to clipboard.",
                                                    "success"
                                                );
                                            },
                                            function () {
                                                CrmPowerPane.UI.ShowNotification("Copying failed. Please copy it yourself.", "error");
                                            }
                                        );
                                    });
                                }
                            }
                        });
                        CrmPowerPane.UI.ShowNotification("Schema name mode is activated for descriptions. You can copy it with label click.");
                    } catch (e) {
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $("#schema-names-in-brackets").click(function () {
                    try {
                        var updateStatus;
                        Xrm.Page.ui.controls.forEach(function (a) {
                            try {
                                if (a && a.setLabel && a.getName) {
                                    if (!a._$originalLabel) {
                                        a._$originalLabel = a.getLabel();
                                        var newLabel = a.getLabel() + " [" + a.getName() + "]";
                                        a.setLabel(newLabel);
                                        updateStatus = "update";
                                    } else {
                                        updateStatus = "rollback";
                                        a.setLabel(a._$originalLabel);
                                        a._$originalLabel = null;
                                    }
                                }
                            } catch (e) { }
                        });
                        if (updateStatus === "update") {
                            CrmPowerPane.UI.ShowNotification("Added schema names in brackets.");
                        } else if (updateStatus === "rollback") {
                            CrmPowerPane.UI.ShowNotification("Removed schema names in brackets.");
                        }
                        updateStatus = null;
                    } catch (e) {
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $("#refresh-form").click(function () {
                    try {
                        Xrm.Page.data.refresh();
                    } catch (e) {
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $("#toggle-lookup-links").click(function () {
                    try {
                        if (!Content || !Content.$ || !Xrm || !Xrm.Page || !Xrm.Page.ui) {
                            CrmPowerPane.Errors.WrongPageWarning();
                            return;
                        }
                        var $existingLinks = Content.$(".crm-power-pane-lookup-link");
                        if ($existingLinks.length !== 0) {
                            $existingLinks.remove();
                            return;
                        }
                        Xrm.Page.ui.controls.forEach(function (control) {
                            try {
                                if (control.getControlType && control.getControlType() === "lookup") {
                                    var linkId = control.getName() + "-lookup-link";
                                    var externalIcon = '<svg class="crm-power-pane-external-icon" viewBox="0 0 32 32" width="16" height="16" fill="none" stroke="currentcolor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M14 9 L3 9 3 29 23 29 23 18 M18 4 L28 4 28 14 M28 4 L14 18" /></svg>';
                                    var $openInNewWindowLink = $('<a class="crm-power-pane-lookup-link" title="Open this record in a new window" style="cursor: pointer;margin-left: 5px">' + externalIcon + "</a>")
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
                                                CrmPowerPane.UI.ShowNotification("Lookup field is empty.", "warning");
                                                return;
                                            }
                                            var attribute = val[0];
                                            var url = _getClientUrl()
                                                + "/main.aspx?etn=" + encodeURIComponent(attribute.entityType)
                                                + "&id=" + encodeURIComponent(attribute.id)
                                                + "&pagetype=entityrecord";
                                            window.open(url, "_blank", "noopener,noreferrer");
                                        } catch (e) { }
                                    });
                                }
                            } catch (e) { }
                        });
                    } catch (e) {
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $("#refresh-ribbon").click(function () {
                    try {
                        Xrm.Page.ui.refreshRibbon();
                        CrmPowerPane.UI.ShowNotification("Ribbon refreshing.");
                    } catch (e) {
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $("#show-optionset-values").click(function () {
                    try {
                        var changedOrReverted = null;
                        Xrm.Page.ui.controls.forEach(function (control) {
                            if (control.getControlType && control.getControlType() === "optionset") {
                                var name = control.getName();
                                var $selectBox = _getSelectElement(name);
                                var $options = ($selectBox) ? $selectBox.find("option") : null;

                                if ($options && $options.length > 0) {
                                    for (var i = 0; i < $options.length; i++) {
                                        var opt = $options[i];
                                        if (opt.text !== "" && opt.value !== "") {
                                            var exp = "#" + opt.value + "# ";
                                            if (opt.text.indexOf(exp) > -1) {
                                                opt.text = opt.text.replace(exp, "");
                                                opt.title = opt.title.replace(exp, "");
                                                changedOrReverted = "reverted";
                                            } else {
                                                opt.text = "#" + opt.value + "# " + opt.text;
                                                opt.title = "#" + opt.value + "# " + opt.title;
                                                changedOrReverted = "changed";
                                            }
                                        }
                                    }
                                }
                            }
                        });

                        if (changedOrReverted === "changed") {
                            CrmPowerPane.UI.ShowNotification("Added value property to the option labels for all optionset. Like that <b>#value#</b>");
                        } else if (changedOrReverted === "reverted") {
                            CrmPowerPane.UI.ShowNotification("Removed value property from the option labels for all optionset.", "error");
                        } else {
                            CrmPowerPane.UI.ShowNotification("No optionset dropdowns found on the form.", "warning");
                        }
                    } catch (e) {
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $("#crm-diagnostics").click(function () {
                    try {
                        window.open(_getClientUrl() + "/tools/diagnostics/diag.aspx", "_blank", "noopener,noreferrer");
                    } catch (e) {
                        CrmPowerPane.UI.ShowNotification("Unable to open CRM Diagnostics on this page.", "warning");
                    }
                });

                $("#mobile-client").click(function () {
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
                        CrmPowerPane.UI.ShowNotification("Unable to open Mobile Client on this page.", "warning");
                    }
                });

                $("#performance-center").click(function () {
                    try {
                        var performanceCenter = (typeof Mscrm !== "undefined" && Mscrm && Mscrm.Performance)
                            ? Mscrm.Performance.PerformanceCenter
                            : (Content && Content.Mscrm && Content.Mscrm.Performance ? Content.Mscrm.Performance.PerformanceCenter : null);

                        if (!performanceCenter || typeof performanceCenter.get_instance !== "function") {
                            CrmPowerPane.UI.ShowNotification("Performance Center is not available in this client.", "warning");
                            return;
                        }

                        performanceCenter.get_instance().TogglePerformanceResultsVisibility();
                    } catch (e) {
                        CrmPowerPane.UI.ShowNotification("Performance Center is not available in this client.", "warning");
                    }
                });

                $("#show-dirty-fields").click(function () {
                    try {
                        Xrm.Page.ui.controls.forEach(function (control) {
                            var attr = (control && control.getAttribute) ? control.getAttribute() : undefined;
                            if (attr && attr.getIsDirty && attr.getIsDirty()) {
                                var name = control.getName();
                                _getAttributeContainer(name).css("background", "#FFFF00");
                            }
                        });
                        CrmPowerPane.UI.ShowNotification("Dirty fields were highlighted.");
                    } catch (e) {
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $("#clear-all-notifications").click(function () {
                    try {
                        Xrm.Page.ui.controls.forEach(function (c) {
                            try {
                                c.clearNotification();
                            } catch (e) { }
                        });
                        CrmPowerPane.UI.ShowNotification("Notifications of all fields have been cleared.");
                    } catch (e) {
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $("#open-entity-editor").click(function () {
                    try {
                        CrmPowerPane.UI.BuildInputPopup(
                            "Open entity editor",
                            "Opens entity editor according the specified entity.",
                            [
                                {
                                    label: "Entity Schema Name (optional)",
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
                                    CrmPowerPane.UI.ShowNotification("An error occurred while redirecting to entity editor.", "error");
                                }
                            }
                        );
                    } catch (e) {
                        CrmPowerPane.UI.ShowNotification("An error occurred while redirecting to entity editor.", "error");
                    }
                });

                $("#show-field-value").click(function () {
                    try {
                        if (Xrm.Page.ui.getFormType() !== 0) {
                            CrmPowerPane.UI.BuildInputPopup(
                                "Show Field Value",
                                "Shows the field value on the form.",
                                [
                                    {
                                        label: "Field Schema Name",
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
                                            popupObj.Description = "Control type of <b>"
                                                + CrmPowerPane.Utils.EscapeHtml(control.getLabel())
                                                + "(" + CrmPowerPane.Utils.EscapeHtml(fieldName) + ")</b> is "
                                                + CrmPowerPane.Utils.EscapeHtml(controlType) + ". The values are below.";
                                            popupObj.Parameters = outputParams;
                                            popupObj.ShowData();
                                        } else {
                                            CrmPowerPane.UI.CloseAllPopups();
                                            CrmPowerPane.UI.ShowNotification("The field was not found or its control type is not recognized.", "warning");
                                        }
                                    } catch (err) {
                                        CrmPowerPane.UI.CloseAllPopups();
                                        CrmPowerPane.UI.ShowNotification("An error occurred while reading the field value.", "error");
                                    }
                                },
                                true
                            );
                        }
                    } catch (e) {
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $("#find-field-in-form").click(function () {
                    try {
                        if (Xrm.Page.ui.getFormType() !== 0) {
                            CrmPowerPane.UI.BuildInputPopup(
                                "Find Field On Form",
                                "Finds and focuses specified field.",
                                [
                                    {
                                        label: "Field Schema Name",
                                        name: "fieldname"
                                    }
                                ],
                                function (popupObj) {
                                    try {
                                        var fieldName = popupObj.Parameters.fieldname.value ? popupObj.Parameters.fieldname.value.trim() : "";
                                        var escapedName = CrmPowerPane.Utils.EscapeHtml(fieldName);
                                        if (!fieldName) {
                                            CrmPowerPane.UI.ShowNotification("Please enter a field schema name.", "warning");
                                            return;
                                        }
                                        var control = Xrm.Page.getControl(fieldName);
                                        if (control && control.setFocus) {
                                            var hiddenMessage = "";
                                            if (control.getVisible && control.getVisible() === false) {
                                                hiddenMessage = "Control was <b>hidden</b>, changed to visible.";
                                                control.setVisible(true);
                                            }
                                            control.setFocus();
                                            CrmPowerPane.UI.ShowNotification("Focused on the <b>" + escapedName + "</b> field. " + hiddenMessage);
                                            _getAttributeContainer(control.getName()).css("background", "#FFFF00");
                                        } else {
                                            CrmPowerPane.UI.ShowNotification("<b>" + escapedName + "</b> field could not be found.", "warning");
                                        }
                                    } catch (err) {
                                        CrmPowerPane.UI.ShowNotification("An error occurred while locating the field.", "error");
                                    }
                                }
                            );
                        }
                    } catch (e) {
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $("#clone-record").click(function () {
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

                        var createUrl = _getClientUrl()
                            + "/main.aspx?etn=" + encodeURIComponent(Xrm.Page.data.entity.getEntityName())
                            + "&pagetype=entityrecord"
                            + "&extraqs=" + encodeURIComponent("?" + collectedFields.join("&"));

                        window.open(createUrl, "_blank", "location=no,menubar=no,status=no,toolbar=no,noopener,noreferrer");
                    } catch (e) {
                        CrmPowerPane.Errors.WrongPageWarning();
                    }
                });

                $(".crm-power-pane-subgroup").click(function () {
                    $(".crm-power-pane-sections").slideUp(CrmPowerPane.Constants.SlideTime);
                });

                $("#crm-power-pane").on("click", ".crm-power-pane-copy", function () {
                    var $copyBtn = $(this);
                    $(".crm-power-pane-copy").removeClass("crm-power-pane-copied").text("Copy it!");
                    var $input = $copyBtn.parent().find("input");
                    var textVal = $input.val();
                    $input.trigger("select");
                    CrmPowerPane.Utils.CopyText(
                        textVal,
                        null,
                        function () {
                            $copyBtn.addClass("crm-power-pane-copied").text("Copied to clipboard!");
                        },
                        function () {
                            $copyBtn.text("Copy failed");
                        }
                    );
                });

                $("#crm-power-pane-popup-cancel").click(function () {
                    $("#crm-power-pane-popup").fadeOut(CrmPowerPane.Constants.SlideTime);
                    $("#crm-power-pane-popup-bg").fadeOut(CrmPowerPane.Constants.SlideTime);
                });

                $("#crm-power-pane-popup-cancel-solutions, #crm-power-pane-popup-ok-solutions").click(function () {
                    $("#crm-power-pane-solutions-popup").fadeOut(CrmPowerPane.Constants.SlideTime);
                    $("#crm-power-pane-popup-bg").fadeOut(CrmPowerPane.Constants.SlideTime);
                });

                $("#fetch-xml").click(function () {
                    var $popupBg = $("#crm-power-pane-popup-bg");
                    $popupBg.fadeIn(CrmPowerPane.Constants.SlideTime);
                    var $fetchPopup = $("#crm-power-pane-fetchxml-popup");
                    $fetchPopup.fadeIn(CrmPowerPane.Constants.SlideTime);

                    var activeTabClass = "dynamics-crm-power-pane-active-tab";
                    $("#crm-power-pane-fetchxml-popup-container ul li").removeClass(activeTabClass).first().addClass(activeTabClass);
                    $(".crm-power-pane-fetchxml-tab").hide().first().show();
                });

                $("#crm-power-pane-fetchxml-popup-container ul li").click(function () {
                    var activeClass = "dynamics-crm-power-pane-active-tab";
                    $("#crm-power-pane-fetchxml-popup-container ul li").removeClass(activeClass);
                    $(this).addClass(activeClass);
                    var $tabs = $(".crm-power-pane-fetchxml-tab");
                    $tabs.hide();
                    $tabs.eq($(this).index()).show();
                });

                $("#crm-power-pane-popup-cancel-fetch").click(function () {
                    $("#crm-power-pane-fetchxml-popup").fadeOut(CrmPowerPane.Constants.SlideTime);
                    $("#crm-power-pane-popup-bg").fadeOut(CrmPowerPane.Constants.SlideTime);
                });

                $("#crm-power-pane-popup-ok-fetch").click(function () {
                    var xml = $("#crm-power-pane-tab1 textarea").val();
                    if (!xml || xml.trim() === "") {
                        return;
                    }

                    var $resultArea = $("#crm-power-pane-fetchxml-result-area");
                    var showResult = function (text, isError) {
                        $resultArea.val(text);
                        $resultArea.css("color", isError ? "red" : "#000000");
                        $("#crm-power-pane-fetchxml-popup-container ul li").eq($resultArea.parent().index()).trigger("click");
                    };

                    $resultArea.val("");
                    $resultArea.css("color", "#000000");

                    var clientUrl;
                    try {
                        clientUrl = _getClientUrl();
                    } catch (e) {
                        showResult("Unable to determine Dynamics client URL on this page.", true);
                        return;
                    }

                    // 优先尝试 Web API（现代 UCI / Dataverse 推荐，不依赖已弃用的 2011 SOAP 端点）
                    var executeViaWebApi = function () {
                        var match = /<entity\s+[^>]*name\s*=\s*["']([^"']+)["']/i.exec(xml);
                        if (!match || !match[1]) {
                            return Promise.reject(new Error("Could not find <entity name=\"...\"> in FetchXML."));
                        }
                        var logicalName = match[1];
                        var headers = {
                            "Accept": "application/json",
                            "OData-MaxVersion": "4.0",
                            "OData-Version": "4.0",
                            "Prefer": 'odata.include-annotations="*"'
                        };
                        return fetch(
                            clientUrl + "/api/data/v9.2/EntityDefinitions(LogicalName='" + encodeURIComponent(logicalName) + "')?$select=EntitySetName",
                            { method: "GET", headers: headers, credentials: "same-origin" }
                        ).then(function (r) {
                            if (!r.ok) {
                                throw new Error("EntityDefinitions HTTP " + r.status);
                            }
                            return r.json();
                        }).then(function (meta) {
                            var entitySetName = meta && meta.EntitySetName;
                            if (!entitySetName) {
                                throw new Error("EntitySetName not found for " + logicalName);
                            }
                            return fetch(
                                clientUrl + "/api/data/v9.2/" + encodeURIComponent(entitySetName) + "?fetchXml=" + encodeURIComponent(xml),
                                { method: "GET", headers: headers, credentials: "same-origin" }
                            );
                        }).then(function (r) {
                            return r.text().then(function (body) {
                                if (!r.ok) {
                                    throw new Error("HTTP " + r.status + "\n" + body);
                                }
                                try {
                                    return JSON.stringify(JSON.parse(body), null, 2);
                                } catch (e) {
                                    return body;
                                }
                            });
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
                            + CrmPowerPane.Utils.EscapeXml(xml)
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
                                return CrmPowerPane.Utils.PrettifyXml(text);
                            });
                        });
                    };

                    // 现代 UCI 环境优先 Web API，若失败回退传统 SOAP（CRM 8.2 本地部署支持）
                    if (CrmPowerPane.TargetFrame.GetApplicationType() === CrmPowerPane.ApplicationType.Dynamics365) {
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

                $("#solutions").click(function () {
                    try {
                        window.open(_getClientUrl() + "/tools/Solution/home_solution.aspx?etc=7100", "_blank", "noopener,noreferrer");
                    } catch (e) {
                        CrmPowerPane.UI.ShowNotification("Unable to open Solutions page.", "warning");
                    }
                });

                $("#go-to-create-form").click(function () {
                    try {
                        CrmPowerPane.UI.BuildInputPopup(
                            "Go to create form",
                            "Redirects you to create form of specified entity.",
                            [
                                {
                                    label: "Entity Schema Name",
                                    name: "entityname"
                                }
                            ],
                            function (popupObj) {
                                try {
                                    var params = popupObj.Parameters;
                                    if (params.entityname.value && params.entityname.value.trim()) {
                                        var linkProps = [_getClientUrl() + "/main.aspx"];
                                        linkProps.push("?etn=" + encodeURIComponent(params.entityname.value.trim().toLowerCase()));
                                        linkProps.push("&newWindow=true");
                                        linkProps.push("&pagetype=entityrecord");
                                        window.open(linkProps.join(""), "_blank", "noopener,noreferrer");
                                    } else {
                                        CrmPowerPane.UI.ShowNotification("Entity name is required. Please fill it and try again.", "warning");
                                    }
                                } catch (err) {
                                    CrmPowerPane.UI.ShowNotification("An error occurred while redirecting to specified create form.", "error");
                                }
                            }
                        );
                    } catch (e) {
                        CrmPowerPane.UI.ShowNotification("An error occurred while redirecting to specified create form.", "error");
                    }
                });
            }
        };

        CrmPowerPane.UI.SetButtonBackgrounds();
        CrmPowerPane.UI.ApplyVisibilityPreferences();
        CrmPowerPane.RegisterjQueryExtensions();
        CrmPowerPane.RegisterEvents();
    });
})(window.jQuery || window.$);
