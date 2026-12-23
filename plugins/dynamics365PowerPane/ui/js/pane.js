/**
 * Form Workbench for Dataverse - panel logic
 *
 * 本文件运行在页面的主世界(MAIN world)，因此可以直接访问 Xrm / jQuery。
 * 由后台通过 chrome.scripting.executeScript({ world: "MAIN" }) 注入，
 * 或由内容脚本插入 <script> 标签兜底加载。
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
                    $("#fw-popup").fadeOut(FormWorkbench.Constants.SlideTime);
                    $("#fw-fetchxml-popup").fadeOut(FormWorkbench.Constants.SlideTime);
                    $("#fw-solutions-popup").fadeOut(FormWorkbench.Constants.SlideTime);
                    $("#fw-popup-bg").fadeOut(FormWorkbench.Constants.SlideTime);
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
                        $popup.find("h1").html(this.Header).toggle(this.Header != null);
                        $popup.find("p").html(this.Description).toggle(this.Description != null);
                        $popup.find("ul").empty();

                        $popup.off("keyup.formworkbench").on("keyup.formworkbench", function (event) {
                            if (event.key === "Enter") {
                                $("#fw-popup-ok").trigger("click");
                            } else if (event.key === "Escape") {
                                $("#fw-popup-cancel").trigger("click");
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
                            $("<span class='fw-popup-input-text'></span>").text(p.label + ":").appendTo($li);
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
                            $("<span class='fw-popup-input-text'></span>").text(p.label + ":").appendTo($li);

                            if (Array.isArray(p.value)) {
                                if (p.value.length === 0) {
                                    $("<span class='fw-empty-list'></span>").text("(None)").appendTo($li);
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
                                            + "&pagetype=entityrecord";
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
                                $("<input type='text' />").attr("name", key).val(displayVal).appendTo($li);
                                $("<span class='fw-copy'>Copy</span>").appendTo($li);
                            }

                            $popupParameters.append($li);
                        }

                        $popup.fadeIn(FormWorkbench.Constants.SlideTime);
                        $popup.find("input").first().focus();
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
            ServiceOperations: {
                ExecuteQuery: function (query, isAsync, successCallback, errorCallback) {
                    var currentXrm = FormWorkbench.TargetFrame.GetXrm();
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
                    FormWorkbench.ServiceOperations.ExecuteQuery(
                        "EntityDefinitions?$select=LogicalName,ObjectTypeCode,DisplayName&$filter=IsValidForAdvancedFind eq true",
                        true,
                        function (data) {
                            console.log(data.value);
                        },
                        function () { }
                    );
                },
                RetrieveEntityMetadata: function (entityMetadataId) {
                    FormWorkbench.ServiceOperations.ExecuteQuery(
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

                $(".fw-item").bindFirst("click", function () {
                    Content = FormWorkbench.TargetFrame.GetContent();
                    Xrm = FormWorkbench.TargetFrame.GetXrm();
                });

                var filterWorkbenchItems = function (rawQuery) {
                    var query = String(rawQuery || "").trim().toLowerCase();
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

                var closeWorkbenchDock = function () {
                    $(".fw-dock").stop(true, true).slideUp(FormWorkbench.Constants.SlideTime);
                    $("#fw-search").val("");
                    filterWorkbenchItems("");
                };

                $(document).on("click", "#fw-trigger", function (e) {
                    var $dock = $(".fw-dock");
                    $dock.stop(true, true).slideToggle(FormWorkbench.Constants.SlideTime, function () {
                        if ($dock.is(":visible")) {
                            $("#fw-search").trigger("focus");
                        }
                    });
                    e.stopPropagation();
                });

                // Hide the pane if it is already open and the user clicked somewhere else.
                $(document).on("click", function () {
                    $(".fw-dock").delay(100).slideUp(FormWorkbench.Constants.SlideTime);
                });

                $(window).on("blur", function () {
                    $(".fw-dock").delay(100).slideUp(FormWorkbench.Constants.SlideTime);
                });

                $(".fw-dock").click(function (e) {
                    e.stopPropagation();
                });

                $("#fw-close").on("click", function (e) {
                    e.stopPropagation();
                    closeWorkbenchDock();
                });

                $("#fw-search").on("input", function () {
                    filterWorkbenchItems(this.value);
                }).on("keydown", function (e) {
                    if (e.key === "Enter") {
                        e.preventDefault();
                        var $first = $(".fw-item:not(.fw-filtered):not(.fw-dim)").first();
                        if ($first.length) {
                            $first.trigger("click");
                        }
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

                document.addEventListener("form-workbench:visibility", function (ev) {
                    if (ev && ev.detail) {
                        FormWorkbench.UI.ApplyVisibilityPreferences(ev.detail);
                    }
                });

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
                        var params = [_getClientUrl() + "/main.aspx"];
                        params.push("?etn=" + encodeURIComponent(Xrm.Page.data.entity.getEntityName()));
                        params.push("&id=" + encodeURIComponent(Xrm.Page.data.entity.getId()));
                        params.push("&pagetype=entityrecord");

                        FormWorkbench.UI.BuildOutputPopup(
                            "Record URL",
                            "Direct link to the current record.",
                            [{
                                label: "Record Url",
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
                                        var linkProps = [_getClientUrl() + "/main.aspx"];
                                        linkProps.push("?etn=" + encodeURIComponent(params.entityname.value.trim().toLowerCase()));
                                        linkProps.push("&id=" + encodeURIComponent(params.recordid.value.trim()));
                                        linkProps.push("&pagetype=entityrecord");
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

                $("#fw-action-schema-names").click(function () {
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
                            FormWorkbench.UI.ShowNotification("Labels replaced with schema names.");
                        } else if (updateStatus === "rollback") {
                            FormWorkbench.UI.ShowNotification("Original labels restored.");
                        }
                        updateStatus = null;
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-schema-names-as-desc").click(function () {
                    try {
                        var responsibleControls = ["standard", "optionset", "lookup"];
                        Xrm.Page.ui.controls.forEach(function (control) {
                            if (control.getControlType && responsibleControls.indexOf(control.getControlType()) > -1) {
                                var attributeLogicalName = control.getName();
                                var attributeLabel = control.getLabel();
                                var $label = _getLabelElement(attributeLogicalName);
                                if ($label) {
                                    $label.attr("title", attributeLogicalName);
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
                            }
                        });
                        FormWorkbench.UI.ShowNotification("Click-to-copy enabled: click any field label to copy its schema name.");
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-schema-names-in-brackets").click(function () {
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
                            FormWorkbench.UI.ShowNotification("Schema names appended in brackets.");
                        } else if (updateStatus === "rollback") {
                            FormWorkbench.UI.ShowNotification("Bracketed schema names removed.");
                        }
                        updateStatus = null;
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $("#fw-action-refresh-form").click(function () {
                    try {
                        Xrm.Page.data.refresh();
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

                $("#fw-action-show-optionset-values").click(function () {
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

                $("#fw-action-performance-center").click(function () {
                    try {
                        var performanceCenter = (typeof Mscrm !== "undefined" && Mscrm && Mscrm.Performance)
                            ? Mscrm.Performance.PerformanceCenter
                            : (Content && Content.Mscrm && Content.Mscrm.Performance ? Content.Mscrm.Performance.PerformanceCenter : null);

                        if (!performanceCenter || typeof performanceCenter.get_instance !== "function") {
                            FormWorkbench.UI.ShowNotification("Performance Center isn't available in this client.", "warning");
                            return;
                        }

                        performanceCenter.get_instance().TogglePerformanceResultsVisibility();
                    } catch (e) {
                        FormWorkbench.UI.ShowNotification("Performance Center isn't available in this client.", "warning");
                    }
                });

                $("#fw-action-show-dirty-fields").click(function () {
                    try {
                        Xrm.Page.ui.controls.forEach(function (control) {
                            var attr = (control && control.getAttribute) ? control.getAttribute() : undefined;
                            if (attr && attr.getIsDirty && attr.getIsDirty()) {
                                var name = control.getName();
                                _getAttributeContainer(name).css("background", "#FFFF00");
                            }
                        });
                        FormWorkbench.UI.ShowNotification("Modified fields highlighted.");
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
                                            if (control.getVisible && control.getVisible() === false) {
                                                hiddenMessage = "Control was <b>hidden</b>, changed to visible.";
                                                control.setVisible(true);
                                            }
                                            control.setFocus();
                                            FormWorkbench.UI.ShowNotification("Focused on <b>" + escapedName + "</b>. " + hiddenMessage);
                                            _getAttributeContainer(control.getName()).css("background", "#FFFF00");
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

                        var createUrl = _getClientUrl()
                            + "/main.aspx?etn=" + encodeURIComponent(Xrm.Page.data.entity.getEntityName())
                            + "&pagetype=entityrecord"
                            + "&extraqs=" + encodeURIComponent("?" + collectedFields.join("&"));

                        window.open(createUrl, "_blank", "location=no,menubar=no,status=no,toolbar=no,noopener,noreferrer");
                    } catch (e) {
                        FormWorkbench.Errors.WrongPageWarning();
                    }
                });

                $(".fw-item").click(function () {
                    closeWorkbenchDock();
                });

                $("#fw-root").on("click", ".fw-copy", function () {
                    var $copyBtn = $(this);
                    $(".fw-copy").removeClass("fw-copied").text("Copy");
                    var $input = $copyBtn.parent().find("input");
                    var textVal = $input.val();
                    $input.trigger("select");
                    FormWorkbench.Utils.CopyText(
                        textVal,
                        null,
                        function () {
                            $copyBtn.addClass("fw-copied").text("Copied");
                        },
                        function () {
                            $copyBtn.text("Copy failed");
                        }
                    );
                });

                $("#fw-popup-cancel").click(function () {
                    $("#fw-popup").fadeOut(FormWorkbench.Constants.SlideTime);
                    $("#fw-popup-bg").fadeOut(FormWorkbench.Constants.SlideTime);
                });

                $("#fw-popup-cancel-solutions, #fw-popup-ok-solutions").click(function () {
                    $("#fw-solutions-popup").fadeOut(FormWorkbench.Constants.SlideTime);
                    $("#fw-popup-bg").fadeOut(FormWorkbench.Constants.SlideTime);
                });

                $("#fw-solutions-popup").on("input", ".fw-table-filter input", function () {
                    var query = String(this.value || "").trim().toLowerCase();
                    $("#fw-solutions-popup tbody tr").each(function () {
                        var rowText = $(this).text().toLowerCase();
                        $(this).toggle(!query || rowText.indexOf(query) > -1);
                    });
                });

                var activateFetchXmlTab = function (index) {
                    $("#fw-fetchxml-tabs .fw-tab").removeClass("fw-tab-active").eq(index).addClass("fw-tab-active");
                    $("#fw-fetchxml-tabs .fw-fetchxml-tab").hide().eq(index).show();
                };

                var closeFetchXmlPopup = function () {
                    $("#fw-fetchxml-popup").fadeOut(FormWorkbench.Constants.SlideTime);
                    $("#fw-popup-bg").fadeOut(FormWorkbench.Constants.SlideTime);
                };

                $("#fw-action-fetch-xml").click(function () {
                    $("#fw-popup-bg").fadeIn(FormWorkbench.Constants.SlideTime);
                    $("#fw-fetchxml-popup").fadeIn(FormWorkbench.Constants.SlideTime);
                    activateFetchXmlTab(0);
                });

                $("#fw-fetchxml-tabs .fw-tab").click(function () {
                    activateFetchXmlTab($(this).index());
                });

                $("#fw-popup-cancel-fetch, #fw-fetchxml-close").click(closeFetchXmlPopup);

                $("#fw-popup-ok-fetch").click(function () {
                    var xml = $("#fw-fetchxml-tab-input textarea").val();
                    if (!xml || xml.trim() === "") {
                        return;
                    }

                    var $resultArea = $("#fw-fetchxml-result");
                    var showResult = function (text, isError) {
                        $resultArea.val(text);
                        $resultArea.css("color", isError ? "#fca5a5" : "#e2e8f0");
                        activateFetchXmlTab(1);
                    };

                    $resultArea.val("");
                    $resultArea.css("color", "#e2e8f0");

                    var clientUrl;
                    try {
                        clientUrl = _getClientUrl();
                    } catch (e) {
                        showResult("Couldn't determine the organization URL on this page.", true);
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

                $("#fw-action-solutions").click(function () {
                    try {
                        window.open(_getClientUrl() + "/tools/Solution/home_solution.aspx?etc=7100", "_blank", "noopener,noreferrer");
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
                                    var params = popupObj.Parameters;
                                    if (params.entityname.value && params.entityname.value.trim()) {
                                        var linkProps = [_getClientUrl() + "/main.aspx"];
                                        linkProps.push("?etn=" + encodeURIComponent(params.entityname.value.trim().toLowerCase()));
                                        linkProps.push("&newWindow=true");
                                        linkProps.push("&pagetype=entityrecord");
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
            }
        };

        FormWorkbench.UI.ApplyVisibilityPreferences();
        FormWorkbench.RegisterjQueryExtensions();
        FormWorkbench.RegisterEvents();
    });
})(window.jQuery || window.$);
